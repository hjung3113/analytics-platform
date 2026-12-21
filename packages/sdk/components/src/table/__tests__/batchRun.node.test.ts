import { expect, it, vi } from 'vitest';
import type { BatchAction, BatchRowOutcome } from '../BatchActionBar';
import { planRun, waitingRows } from '../batchAttempts';
import { runBatch } from '../batchRun';

it('sends no more requests when aborted during a wait', async () => {
  vi.useFakeTimers();
  try {
    const controller = new AbortController();
    const selection = new Map([['first', 'First'], ['second', 'Second']]);
    const byId = new Map([['first', 'first'], ['second', 'second']]);
    const send = vi.fn<BatchAction<string, string>['send']>()
      .mockResolvedValueOnce({ kind: 'retry-after', seconds: 3, message: 'Limited' })
      .mockResolvedValue({ kind: 'done' });
    const actions: BatchAction<string, string>[] = [{
      id: 'action', label: 'Action', reason: 'forbidden', canSend: () => null, prepare: row => row, send,
    }];
    const onWait = vi.fn();
    const run = runBatch({
      actionId: 'action', records: planRun<string>(selection, new Map(), undefined, 'new'),
      signal: controller.signal, getLive: () => ({ byId, selection, actions }),
      onWait, onResume: vi.fn(), onRowsSucceeded: vi.fn(), unexpected: 'Unexpected result',
    });
    await vi.advanceTimersByTimeAsync(500);
    expect(onWait).toHaveBeenCalledOnce();
    controller.abort();
    await run;
    await vi.advanceTimersByTimeAsync(3000);

    expect(send).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

it.each(['429 only', 'previously unknown'] as const)('uses the waiting list eligibility to resume a %s request', async history => {
  vi.useFakeTimers();
  try {
    const isConfirmation = history === 'previously unknown';
    const first = { id: 'first' };
    const second = { id: 'second' };
    const selection = new Map<string, string | undefined>([['first', 'First'], ['second', 'Second']]);
    const byId = new Map([[first.id, first], [second.id, second]]);
    const send = vi.fn<(request: typeof first, ctx: { signal: AbortSignal; resend: boolean }) => Promise<BatchRowOutcome>>()
      .mockResolvedValueOnce({ kind: 'retry-after', seconds: 3, message: 'Limited' })
      .mockResolvedValue({ kind: 'done' });
    const canSend = vi.fn(() => null);
    const actions: BatchAction<typeof first, typeof first>[] = [{
      id: 'action', label: 'Action', reason: 'forbidden', canSend, prepare: row => row,
      send: (request, { signal, attempt }) => send(request, { signal, resend: attempt !== 'first' }),
    }];
    const prior = isConfirmation ? new Map([[first.id, {
      rowId: first.id, label: 'First', reason: undefined, state: 'sent-unknown', message: 'Lost', request: first,
    } as const]]) : new Map();
    const records = planRun(selection, prior, undefined, 'new');
    const run = runBatch({
      actionId: 'action', records, signal: new AbortController().signal, getLive: () => ({ byId, selection, actions }),
      onWait: vi.fn(), onResume: vi.fn(), onRowsSucceeded: vi.fn(), unexpected: 'Unexpected result',
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(send.mock.calls[0]?.[1].resend).toBe(isConfirmation);
    byId.delete(first.id);
    selection.set(first.id, undefined);
    const visible = waitingRows(records, selection).map(row => row.rowId);
    expect(visible).toEqual(isConfirmation ? [first.id, second.id] : [second.id]);

    await vi.advanceTimersByTimeAsync(3000);
    await run;
    expect(send.mock.calls.slice(1).map(([request]) => request.id)).toEqual(visible);
    if (isConfirmation) {
      expect(send.mock.calls[1]?.[0]).toBe(first);
      expect(send.mock.calls[1]?.[1].resend).toBe(true);
    }
    expect(records.get(first.id)?.state).toBe(isConfirmation ? 'settled-ok' : 'dropped-before-send');
    expect(canSend.mock.calls).toEqual(isConfirmation ? [[second]] : [[first], [second]]);
  } finally {
    vi.useRealTimers();
  }
});

it('rechecks canSend before resuming an unapplied request', async () => {
  vi.useFakeTimers();
  try {
    const row = { id: 'row' };
    const selection = new Map([[row.id, 'Row']]);
    const byId = new Map([[row.id, row]]);
    const prepare = vi.fn(() => ({ key: 'original' }));
    const canSend = vi.fn(() => null);
    const send = vi.fn<BatchAction<typeof row, { key: string }>['send']>()
      .mockResolvedValueOnce({ kind: 'retry-after', seconds: 3, message: 'Limited' })
      .mockResolvedValue({ kind: 'done' });
    const actions = [{ id: 'action', label: 'Action', reason: 'forbidden', canSend, prepare, send }] as const;
    const signal = new AbortController().signal;
    const run = runBatch({
      actionId: 'action', records: planRun(selection, new Map(), undefined, 'new'),
      signal, getLive: () => ({ byId, selection, actions }),
      onWait: vi.fn(), onResume: vi.fn(), onRowsSucceeded: vi.fn(), unexpected: 'Unexpected result',
    });
    await vi.advanceTimersByTimeAsync(3000);
    await run;

    expect(canSend.mock.calls).toEqual([[row], [row]]);
    expect(send).toHaveBeenNthCalledWith(1, prepare.mock.results[0]?.value, { signal, attempt: 'first' });
    expect(send).toHaveBeenNthCalledWith(2, prepare.mock.results[0]?.value, { signal, attempt: 'after-unapplied' });
  } finally {
    vi.useRealTimers();
  }
});

it('confirms a queued unknown request after a rate limit without rechecking selection or canSend', async () => {
  vi.useFakeTimers();
  try {
    const row = { id: 'row' };
    const request = { key: 'original' };
    const selection = new Map([[row.id, 'Row']]);
    const byId = new Map([[row.id, row]]);
    const canSend = vi.fn(() => 'gone');
    const send = vi.fn<BatchAction<typeof row, typeof request>['send']>()
      .mockResolvedValueOnce({ kind: 'retry-after', seconds: 3, message: 'Limited' })
      .mockResolvedValue({ kind: 'done' });
    const actions = [{ id: 'action', label: 'Action', reason: 'forbidden', canSend, prepare: () => request, send }] as const;
    const previous = new Map([[row.id, {
      rowId: row.id, label: 'Row', reason: undefined, state: 'sent-unknown', message: 'Lost', request,
    } as const]]);
    const records = planRun(selection, previous, undefined, 'retry');
    const signal = new AbortController().signal;
    const run = runBatch({
      actionId: 'action', records, signal, getLive: () => ({ byId, selection, actions }),
      onWait: vi.fn(), onResume: vi.fn(), onRowsSucceeded: vi.fn(), unexpected: 'Unexpected result',
    });
    await vi.advanceTimersByTimeAsync(0);
    selection.clear();
    expect(waitingRows(records, selection)).toEqual([{ rowId: row.id, label: 'Row' }]);
    await vi.advanceTimersByTimeAsync(3000);
    await run;

    expect(canSend).not.toHaveBeenCalled();
    expect(send.mock.calls).toEqual([[request, { signal, attempt: 'after-unknown' }], [request, { signal, attempt: 'after-unknown' }]]);
  } finally {
    vi.useRealTimers();
  }
});

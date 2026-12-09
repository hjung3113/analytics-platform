import { expect, it, vi } from 'vitest';
import type { BatchAction } from '../BatchActionBar';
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
    const send = vi.fn<BatchAction<typeof first, typeof first>['send']>()
      .mockResolvedValueOnce({ kind: 'retry-after', seconds: 3, message: 'Limited' })
      .mockResolvedValue({ kind: 'done' });
    const canSend = vi.fn(() => null);
    const actions = [{ id: 'action', label: 'Action', reason: 'forbidden', canSend, prepare: (row: typeof first) => row, send }] as const;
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

import { expect, it, vi } from 'vitest';
import type { BatchAction } from '../BatchActionBar';
import { planRun } from '../batchAttempts';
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

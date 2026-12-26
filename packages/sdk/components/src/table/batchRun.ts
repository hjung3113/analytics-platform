import type { BatchAction, BatchRowOutcome } from './BatchActionBar';
import { applyOutcome, settleRefusal, waitingRow, type AttemptRecords, type BatchAttempt, type Selection } from './batchAttempts';

type LiveBatch<Row, Request> = {
  byId: ReadonlyMap<string, Row>;
  selection: Selection;
  actions: readonly BatchAction<Row, Request>[];
};

export type ReadKey =
  | { ok: true; value: string | undefined }
  | { ok: false };

export type ConfirmedSnapshot = {
  actionKey: string | undefined;
  rowKeys: ReadonlyMap<string, ReadKey>;
  changedMessage: string;
};

export function readRowConfirmKey<Row, Request>(action: BatchAction<Row, Request>, row: Row): ReadKey {
  if (!action.rowConfirmKey) return { ok: true, value: undefined };
  try {
    return { ok: true, value: action.rowConfirmKey(row) };
  } catch {
    return { ok: false };
  }
}

export function keysMatch(approved: ReadKey | undefined, live: ReadKey): boolean {
  return approved !== undefined && approved.ok && live.ok && approved.value === live.value;
}

type BatchRunOptions<Row, Request> = {
  actionId: string;
  records: Map<string, BatchAttempt<Request>>;
  signal: AbortSignal;
  getLive(): LiveBatch<Row, Request>;
  onWait(seconds: number, records: AttemptRecords<Request>): void;
  onResume(): void;
  onRowsSucceeded(ids: readonly string[]): void;
  unexpected: string;
  confirmed?: ConfirmedSnapshot;
};

const MAX_TIMER_SECONDS = 2_147_483;

function waitForRetry(seconds: number, signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, seconds * 1000);
    signal.addEventListener('abort', finish, { once: true });
  });
}

export async function runBatch<Row, Request>({
  actionId, records, signal, getLive, onWait, onResume, onRowsSucceeded, unexpected, confirmed,
}: BatchRunOptions<Row, Request>): Promise<AttemptRecords<Request> | undefined> {
  for (const [id, planned] of records) {
    if (signal.aborted) return;
    if (planned.state !== 'waiting') continue;
    let attempt = planned;
    for (;;) {
      const { selection, byId, actions } = getLive();
      const action = actions.find(item => item.id === actionId);
      if (!action) break;
      const queued = waitingRow(attempt, selection);
      if (queued.kind === 'deselected') break;
      if (queued.kind === 'gone') {
        records.set(id, settleRefusal(attempt, queued));
        break;
      }
      attempt = { ...attempt, label: queued.label };
      let request: Request;
      try {
        if (queued.attempt === 'after-unknown') {
          request = queued.request;
        } else {
          const row = byId.get(id);
          const refusal = row === undefined ? 'gone' : action.canSend(row);
          if (row === undefined || refusal === 'gone') {
            records.set(id, settleRefusal(attempt, { kind: 'gone' }));
            break;
          }
          if (refusal !== null) {
            records.set(id, settleRefusal(attempt, { kind: 'refused', message: refusal }));
            break;
          }
          if (confirmed) {
            const liveKey = readRowConfirmKey(action, row);
            if (action.confirmKey !== confirmed.actionKey || !keysMatch(confirmed.rowKeys.get(id), liveKey)) {
              records.set(id, settleRefusal(attempt, { kind: 'refused', message: confirmed.changedMessage }));
              break;
            }
          }
          request = queued.attempt === 'first' ? action.prepare(row, attempt.reason) : queued.request;
        }
      } catch {
        records.set(id, settleRefusal(attempt, { kind: 'refused', message: unexpected }));
        break;
      }

      let result: BatchRowOutcome;
      try {
        result = await action.send(request, { signal, attempt: queued.attempt });
      } catch {
        // A rejected send can follow a committed write. Keep the request for confirmation.
        result = { kind: 'unknown', message: unexpected };
      }
      if (signal.aborted) return;
      const outcome = applyOutcome({ ...attempt, request }, result);
      records.set(id, outcome.attempt);
      if (!('seconds' in outcome)) {
        if (outcome.attempt.state === 'settled-ok') onRowsSucceeded([id]);
        break;
      }

      attempt = outcome.attempt;
      onWait(outcome.seconds, records);
      const retryAt = Date.now() + outcome.seconds * 1000;
      while (!signal.aborted && Date.now() < retryAt) {
        await waitForRetry(Math.min(MAX_TIMER_SECONDS, (retryAt - Date.now()) / 1000), signal);
      }
      if (signal.aborted) return;
      onResume();
    }
    // Selection or action changes can stop a queued row before its next send.
    if (records.get(id)?.state !== 'waiting') continue;
    if (attempt.previous) records.set(id, attempt.previous);
    else records.delete(id);
  }
  return records;
}

import type { BatchActionResult, BatchActionRetry } from './BatchActionBar';

type AttemptRequest = {
  rowId: string;
  label: string;
  reason: string | undefined;
};

type FailedAttempt = AttemptRequest & { message: string } & (
  | { state: 'sent-unknown'; retry: BatchActionRetry }
  | { state: 'settled-failed'; retry?: BatchActionRetry }
);

export type WaitingAttempt = AttemptRequest & {
  state: 'waiting';
  // The consumer's replay retains the wire key and approved request.
  retry?: BatchActionRetry;
  // An earlier failure still counts until this request settles.
  previous?: FailedAttempt;
};

type SettledAttempt = FailedAttempt | (AttemptRequest & { state: 'settled-ok' | 'dropped-before-send' });
export type BatchAttempt = WaitingAttempt | SettledAttempt;
export type AttemptRecords = ReadonlyMap<string, BatchAttempt>;
type Selection = ReadonlyMap<string, string | undefined>;
export type RunMode = 'new' | 'retry';

export function settledAttempts(records: AttemptRecords): SettledAttempt[] {
  return Array.from(records.values()).flatMap(attempt => {
    if (attempt.state !== 'waiting') return [attempt];
    return attempt.previous ? [attempt.previous] : [];
  });
}

export function isConfirmation(attempt: BatchAttempt | undefined): boolean {
  return attempt?.state === 'sent-unknown' || (attempt?.state === 'waiting' && attempt.retry?.kind === 'confirm');
}

function canRetry(attempt: SettledAttempt, selection: Selection): attempt is FailedAttempt {
  if (!selection.has(attempt.rowId)) return false;
  return attempt.state === 'sent-unknown' || (attempt.state === 'settled-failed' && selection.get(attempt.rowId) !== undefined);
}

export function hasRetryableRows(records: AttemptRecords, selection: Selection): boolean {
  return settledAttempts(records).some(attempt => canRetry(attempt, selection));
}

function queue(attempt: FailedAttempt): WaitingAttempt {
  const { rowId, label, reason, retry } = attempt;
  return { rowId, label, reason, state: 'waiting', retry, previous: attempt };
}

export function planRun(
  selection: Selection, records: AttemptRecords, reason: string | undefined, mode: RunMode,
): Map<string, BatchAttempt> {
  const plan = new Map<string, BatchAttempt>();
  const settled = settledAttempts(records);
  if (mode === 'retry') {
    for (const attempt of settled) {
      if (attempt.state === 'dropped-before-send') continue;
      plan.set(attempt.rowId, canRetry(attempt, selection) ? queue(attempt) : attempt);
    }
    return plan;
  }

  const confirmations = new Map(settled.filter(attempt => attempt.state === 'sent-unknown')
    .map(attempt => [attempt.rowId, attempt]));
  for (const [rowId, label] of selection) {
    const previous = confirmations.get(rowId);
    if (previous) {
      // A confirmation already missing at press time is left for explicit retry.
      if (label !== undefined) plan.set(rowId, queue(previous));
    } else {
      plan.set(rowId, { rowId, label: label ?? rowId, reason, state: 'waiting' });
    }
  }
  for (const [rowId, attempt] of confirmations) {
    if (!plan.has(rowId)) plan.set(rowId, attempt);
  }
  return plan;
}

export type RowOutcome = BatchActionResult | { ok: false; unavailable: true };

export function applyOutcome(attempt: WaitingAttempt, outcome: RowOutcome):
  { attempt: SettledAttempt } | { attempt: WaitingAttempt; seconds: number } {
  const { rowId, label, reason } = attempt;
  const request = { rowId, label, reason };
  if (outcome.ok) return { attempt: { ...request, state: 'settled-ok' } };
  if (outcome.unavailable) return { attempt: { ...request, state: 'dropped-before-send' } };
  if (outcome.retryAfterSeconds !== undefined && Number.isFinite(outcome.retryAfterSeconds)) {
    return {
      attempt: { ...attempt, retry: outcome.retry ?? attempt.retry },
      seconds: Math.max(1, Math.ceil(outcome.retryAfterSeconds)),
    };
  }
  const { reason: message, retry } = outcome;
  if (retry?.kind === 'confirm') return { attempt: { ...request, state: 'sent-unknown', message, retry } };
  return { attempt: { ...request, state: 'settled-failed', message, retry } };
}

export function waitingRows(records: AttemptRecords, selection: Selection): { rowId: string; label: string }[] {
  return Array.from(records.values()).flatMap(attempt => {
    if (attempt.state !== 'waiting' || !selection.has(attempt.rowId)) return [];
    const label = isConfirmation(attempt) ? attempt.label : selection.get(attempt.rowId);
    return label === undefined ? [] : [{ rowId: attempt.rowId, label }];
  });
}

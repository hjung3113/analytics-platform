import type { BatchRowOutcome, BatchSendAttempt } from './BatchActionBar';

type AttemptRow = {
  rowId: string;
  label: string;
  reason: string | undefined;
  confirmKey?: string;
};

type FailedAttempt<Request> = AttemptRow & { message: string } & (
  | { state: 'sent-unknown'; request: Request }
  | { state: 'settled-failed' }
);

type UnpreparedAttempt<Request> = AttemptRow & {
  state: 'waiting';
  // An earlier failure still counts until this request settles.
  previous?: FailedAttempt<Request>;
};

export type PreparedAttempt<Request> = UnpreparedAttempt<Request> & { request: Request };
type WaitingAttempt<Request> = UnpreparedAttempt<Request> | PreparedAttempt<Request>;
type SettledAttempt<Request> = FailedAttempt<Request> | (AttemptRow & { state: 'settled-ok' | 'dropped-before-send' });
export type BatchAttempt<Request> = WaitingAttempt<Request> | SettledAttempt<Request>;
export type AttemptRecords<Request> = ReadonlyMap<string, BatchAttempt<Request>>;
type Confirmation<Request> = Extract<FailedAttempt<Request>, { state: 'sent-unknown' }>;
export type ConfirmationLedger<Request> = ReadonlyMap<string, ReadonlyMap<string, Confirmation<Request>>>;
export type Selection = ReadonlyMap<string, string | undefined>;
export type RunMode = 'new' | 'retry' | 'retry-failed' | 'confirm-unknown';
export type RetryScope = 'all' | 'failed' | 'unknown';

export function settledAttempts<Request>(records: AttemptRecords<Request>): SettledAttempt<Request>[] {
  return Array.from(records.values()).flatMap(attempt => {
    if (attempt.state !== 'waiting') return [attempt];
    return attempt.previous ? [attempt.previous] : [];
  });
}

export function rememberConfirmations<Request>(
  ledger: ConfirmationLedger<Request>, actionId: string, records: AttemptRecords<Request>,
): ConfirmationLedger<Request> {
  const pending = new Map(ledger.get(actionId));
  for (const attempt of settledAttempts(records)) {
    if (attempt.state === 'sent-unknown') pending.set(attempt.rowId, attempt);
    else pending.delete(attempt.rowId);
  }
  const next = new Map(ledger);
  if (pending.size > 0) next.set(actionId, pending);
  else next.delete(actionId);
  return next;
}

function canRetry<Request>(attempt: SettledAttempt<Request>, selection: Selection, scope: RetryScope = 'all'): attempt is FailedAttempt<Request> {
  if (!selection.has(attempt.rowId)) return false;
  if (scope === 'failed') return attempt.state === 'settled-failed' && selection.get(attempt.rowId) !== undefined;
  if (scope === 'unknown') return attempt.state === 'sent-unknown';
  return attempt.state === 'sent-unknown' || (attempt.state === 'settled-failed' && selection.get(attempt.rowId) !== undefined);
}

export function hasRetryableRows<Request>(records: AttemptRecords<Request>, selection: Selection, scope: RetryScope = 'all'): boolean {
  return settledAttempts(records).some(attempt => canRetry(attempt, selection, scope));
}

function queue<Request>(attempt: FailedAttempt<Request>, confirmKey?: string): WaitingAttempt<Request> {
  const { rowId, label, reason } = attempt;
  if (attempt.state === 'sent-unknown') {
    return { rowId, label, reason, confirmKey: attempt.confirmKey, state: 'waiting', previous: attempt, request: attempt.request };
  }
  return { rowId, label, reason, confirmKey, state: 'waiting', previous: attempt };
}

export function planRun<Request>(
  selection: Selection, records: AttemptRecords<Request>, reason: string | undefined, mode: RunMode, confirmKey?: string,
): Map<string, BatchAttempt<Request>> {
  const plan = new Map<string, BatchAttempt<Request>>();
  const settled = settledAttempts(records);
  if (mode !== 'new') {
    const scope: RetryScope = mode === 'retry-failed' ? 'failed' : mode === 'confirm-unknown' ? 'unknown' : 'all';
    for (const attempt of settled) {
      if (attempt.state === 'dropped-before-send') continue;
      if (scope !== 'failed' && attempt.state === 'sent-unknown' && !selection.has(attempt.rowId)) continue;
      plan.set(attempt.rowId, canRetry(attempt, selection, scope) ? queue(attempt, confirmKey) : attempt);
    }
    return plan;
  }

  const confirmations = new Map(settled.filter(attempt => attempt.state === 'sent-unknown')
    .map(attempt => [attempt.rowId, attempt]));
  for (const [rowId, label] of selection) {
    const previous = confirmations.get(rowId);
    if (previous) {
      // A confirmation already missing at press time is reported for explicit retry.
      if (label !== undefined) plan.set(rowId, queue(previous, confirmKey));
      else plan.set(rowId, previous);
    } else {
      plan.set(rowId, { rowId, label: label ?? rowId, reason, confirmKey, state: 'waiting' });
    }
  }
  return plan;
}

type Refusal = Extract<BatchRowOutcome, { kind: 'gone' | 'refused' }>;

export function settleRefusal<Request>({ rowId, label, reason, confirmKey }: WaitingAttempt<Request>, outcome: Refusal): SettledAttempt<Request> {
  if (outcome.kind === 'gone') return { rowId, label, reason, confirmKey, state: 'dropped-before-send' };
  return { rowId, label, reason, confirmKey, state: 'settled-failed', message: outcome.message };
}

export function applyOutcome<Request>(attempt: PreparedAttempt<Request>, outcome: BatchRowOutcome):
  { attempt: SettledAttempt<Request> } | { attempt: PreparedAttempt<Request>; seconds: number } {
  const { rowId, label, reason, confirmKey, request } = attempt;
  if (outcome.kind === 'retry-after') {
    if (Number.isFinite(outcome.seconds)) return { attempt, seconds: Math.max(1, Math.ceil(outcome.seconds)) };
    // An invalid delay cannot schedule a timer. Only an earlier unknown send needs confirmation.
    if (attempt.previous?.state !== 'sent-unknown') {
      return { attempt: settleRefusal(attempt, { kind: 'refused', message: outcome.message }) };
    }
  }
  switch (outcome.kind) {
    case 'done':
      return { attempt: { rowId, label, reason, confirmKey, state: 'settled-ok' } };
    case 'gone':
    case 'refused':
      return { attempt: settleRefusal(attempt, outcome) };
    case 'retry-after':
    case 'unknown':
      return { attempt: { rowId, label, reason, confirmKey, state: 'sent-unknown', message: outcome.message, request } };
  }
}

type WaitingRow<Request> =
  | { kind: 'deselected' }
  | { kind: 'gone' }
  | { kind: 'send'; label: string; attempt: 'first' }
  | { kind: 'send'; label: string; attempt: Exclude<BatchSendAttempt, 'first'>; request: Request };

export function waitingRow<Request>(attempt: WaitingAttempt<Request>, selection: Selection): WaitingRow<Request> {
  if (attempt.previous?.state === 'sent-unknown') {
    return { kind: 'send', label: attempt.label, attempt: 'after-unknown', request: attempt.previous.request };
  }
  if (!selection.has(attempt.rowId)) return { kind: 'deselected' };
  const label = selection.get(attempt.rowId);
  if (label === undefined) return { kind: 'gone' };
  if ('request' in attempt) return { kind: 'send', label, attempt: 'after-unapplied', request: attempt.request };
  return { kind: 'send', label, attempt: 'first' };
}

export function waitingRows<Request>(records: AttemptRecords<Request>, selection: Selection): { rowId: string; label: string }[] {
  const waiting: { rowId: string; label: string }[] = [];
  for (const attempt of records.values()) {
    if (attempt.state !== 'waiting') continue;
    const row = waitingRow(attempt, selection);
    if (row.kind === 'send') waiting.push({ rowId: attempt.rowId, label: row.label });
  }
  return waiting;
}

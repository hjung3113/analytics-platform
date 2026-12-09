import type { BatchRowOutcome } from './BatchActionBar';

type AttemptRow = {
  rowId: string;
  label: string;
  reason: string | undefined;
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
export type ConfirmationLedger<Request> = Map<string, ReadonlyMap<string, Confirmation<Request>>>;
export type Selection = ReadonlyMap<string, string | undefined>;
export type RunMode = 'new' | 'retry';

export function settledAttempts<Request>(records: AttemptRecords<Request>): SettledAttempt<Request>[] {
  return Array.from(records.values()).flatMap(attempt => {
    if (attempt.state !== 'waiting') return [attempt];
    return attempt.previous ? [attempt.previous] : [];
  });
}

export function rememberConfirmations<Request>(
  ledger: ConfirmationLedger<Request>, actionId: string, records: AttemptRecords<Request>,
): void {
  const pending = new Map<string, Confirmation<Request>>();
  for (const attempt of settledAttempts(records)) {
    if (attempt.state === 'sent-unknown') pending.set(attempt.rowId, attempt);
  }
  if (pending.size > 0) ledger.set(actionId, pending);
  else ledger.delete(actionId);
}

function canRetry<Request>(attempt: SettledAttempt<Request>, selection: Selection): attempt is FailedAttempt<Request> {
  if (!selection.has(attempt.rowId)) return false;
  return attempt.state === 'sent-unknown' || (attempt.state === 'settled-failed' && selection.get(attempt.rowId) !== undefined);
}

export function hasRetryableRows<Request>(records: AttemptRecords<Request>, selection: Selection): boolean {
  return settledAttempts(records).some(attempt => canRetry(attempt, selection));
}

function queue<Request>(attempt: FailedAttempt<Request>): WaitingAttempt<Request> {
  const { rowId, label, reason } = attempt;
  const pending = { rowId, label, reason, state: 'waiting', previous: attempt } as const;
  return attempt.state === 'sent-unknown' ? { ...pending, request: attempt.request } : pending;
}

export function planRun<Request>(
  selection: Selection, records: AttemptRecords<Request>, reason: string | undefined, mode: RunMode,
): Map<string, BatchAttempt<Request>> {
  const plan = new Map<string, BatchAttempt<Request>>();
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

type Refusal = Extract<BatchRowOutcome, { kind: 'gone' | 'refused' }>;

export function settleRefusal<Request>({ rowId, label, reason }: WaitingAttempt<Request>, outcome: Refusal): SettledAttempt<Request> {
  if (outcome.kind === 'gone') return { rowId, label, reason, state: 'dropped-before-send' };
  return { rowId, label, reason, state: 'settled-failed', message: outcome.message };
}

export function applyOutcome<Request>(attempt: PreparedAttempt<Request>, outcome: BatchRowOutcome):
  { attempt: SettledAttempt<Request> } | { attempt: PreparedAttempt<Request>; seconds: number } {
  const { rowId, label, reason, request } = attempt;
  if (outcome.kind === 'retry-after' && Number.isFinite(outcome.seconds)) {
    return { attempt, seconds: Math.max(1, Math.ceil(outcome.seconds)) };
  }
  switch (outcome.kind) {
    case 'done':
      return { attempt: { rowId, label, reason, state: 'settled-ok' } };
    case 'gone':
    case 'refused':
      return { attempt: settleRefusal(attempt, outcome) };
    // An invalid delay cannot schedule a timer. Keep the request for confirmation.
    case 'retry-after':
    case 'unknown':
      return { attempt: { rowId, label, reason, state: 'sent-unknown', message: outcome.message, request } };
  }
}

export function waitingRows<Request>(records: AttemptRecords<Request>, selection: Selection): { rowId: string; label: string }[] {
  return Array.from(records.values()).flatMap(attempt => {
    if (attempt.state !== 'waiting' || !selection.has(attempt.rowId)) return [];
    const label = attempt.previous?.state === 'sent-unknown' ? attempt.label : selection.get(attempt.rowId);
    return label === undefined ? [] : [{ rowId: attempt.rowId, label }];
  });
}

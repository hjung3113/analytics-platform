// workSources.ts — the one pure rule for panels whose rows come from several reads
// (HomeTodoPanel and DashboardScreen's own-work panel). No React imports.
//
// Each source is described from its own read (and any prerequisite read it depends on, such as /me
// or the workspace-admin check). The panel then joins sources by five rules and nothing else:
// 1. Show every source's rows, whatever the other sources did.
// 2. One failure line with retry for the failed ones; retry repeats exactly those.
// 3. Pending with no rows at all: loading.
// 4. Empty («없습니다») only when every non-refused source has answered, none has rows, and the scope check allows it.
// 5. Denial card or reporter layout only when every source is refused, or the scope check says denied for an otherwise empty panel.

export type WorkSourceOutcome = 'pending' | 'failed' | 'refused' | 'answered';

export type WorkSource<TRow = unknown> =
  | {
      id: string;
      rows: readonly TRow[];
      outcome: 'pending' | 'refused' | 'answered';
    }
  | {
      id: string;
      rows: readonly TRow[];
      outcome: 'failed';
      message: string;
      retry: () => void;
    };

export type WorkPrerequisiteInput = {
  pending: boolean;
  failed: boolean;
  refused: boolean;
  /** True while the prerequisite holds an approved/valid cached answer (including during a transient refresh failure). */
  approved: boolean;
  errorMessage?: string | undefined;
  retry: () => void;
};

export type WorkSourceInput<TRow> = {
  id: string;
  rows: readonly TRow[];
  pending: boolean;
  failed: boolean;
  refused: boolean;
  errorMessage?: string | undefined;
  retry: () => void;
  prerequisite?: WorkPrerequisiteInput | undefined;
};

export type WorkScopeCheck =
  | { state: 'unchecked' | 'allowed' | 'checking' | 'denied' }
  | { state: 'failed'; message: string; retry: () => void };

export type WorkPanelFailure = {
  message: string;
  messages: readonly string[];
  failedIds: readonly string[];
  retry: () => void;
};

export type JoinedWorkPanel<TRow> = {
  rows: readonly TRow[];
  failure: WorkPanelFailure | null;
  pending: boolean;
  loading: boolean;
  empty: boolean;
  denial: 'none' | 'all-refused' | 'scope-denied';
};

export function describeWorkSource<TRow>(input: WorkSourceInput<TRow>): WorkSource<TRow> {
  const { id, prerequisite } = input;

  if (prerequisite?.refused || input.refused) {
    return { id, rows: [], outcome: 'refused' };
  }

  if (prerequisite !== undefined) {
    if (prerequisite.failed) {
      const keptRows = prerequisite.approved ? input.rows : [];
      const retries = new Set<() => void>([prerequisite.retry]);
      if (input.failed) retries.add(input.retry);
      const retry =
        retries.size === 1
          ? prerequisite.retry
          : () => {
              for (const fn of retries) fn();
            };
      return {
        id,
        rows: keptRows,
        outcome: 'failed',
        message: prerequisite.errorMessage ?? input.errorMessage ?? '',
        retry,
      };
    }
    if (prerequisite.pending) {
      const keptRows = prerequisite.approved ? input.rows : [];
      return { id, rows: keptRows, outcome: 'pending' };
    }
    if (!prerequisite.approved) {
      return { id, rows: [], outcome: 'refused' };
    }
  }

  if (input.failed) {
    return {
      id,
      rows: input.rows,
      outcome: 'failed',
      message: input.errorMessage ?? '',
      retry: input.retry,
    };
  }
  if (input.pending) {
    return { id, rows: input.rows, outcome: 'pending' };
  }
  return { id, rows: input.rows, outcome: 'answered' };
}

export function joinWorkSources<TRow>(
  sources: readonly WorkSource<TRow>[],
  scopeCheck: WorkScopeCheck = { state: 'unchecked' },
): JoinedWorkPanel<TRow> {
  const rows: TRow[] = [];
  const failedItems: Array<{ id: string; message: string; retry: () => void }> = [];
  let anyPendingSource = false;
  let nonRefusedCount = 0;
  let nonRefusedAnsweredCount = 0;

  for (const source of sources) {
    for (const row of source.rows) rows.push(row);
    if (source.outcome === 'refused') continue;
    nonRefusedCount += 1;
    if (source.outcome === 'answered') {
      nonRefusedAnsweredCount += 1;
    } else if (source.outcome === 'pending') {
      anyPendingSource = true;
    } else if (source.outcome === 'failed') {
      failedItems.push({ id: source.id, message: source.message, retry: source.retry });
    }
  }

  const allRefused = sources.length > 0 && nonRefusedCount === 0;
  const otherwiseEmpty =
    !allRefused &&
    rows.length === 0 &&
    failedItems.length === 0 &&
    !anyPendingSource &&
    nonRefusedCount > 0 &&
    nonRefusedAnsweredCount === nonRefusedCount;

  if (otherwiseEmpty && scopeCheck.state === 'failed') {
    failedItems.push({ id: 'scope-check', message: scopeCheck.message, retry: scopeCheck.retry });
  }

  let failure: WorkPanelFailure | null = null;
  if (failedItems.length > 0) {
    const messages: string[] = [];
    const retrySet = new Set<() => void>();
    const failedIds: string[] = [];
    for (const item of failedItems) {
      failedIds.push(item.id);
      retrySet.add(item.retry);
      if (item.message.length > 0 && !messages.includes(item.message)) {
        messages.push(item.message);
      }
    }
    failure = {
      message: messages[0] ?? '',
      messages,
      failedIds,
      retry: () => {
        for (const fn of retrySet) fn();
      },
    };
  }

  const scopeChecking = otherwiseEmpty && scopeCheck.state === 'checking';
  const pending = anyPendingSource || scopeChecking;
  const loading = rows.length === 0 && pending;
  const scopeAllowsEmpty = scopeCheck.state === 'unchecked' || scopeCheck.state === 'allowed';
  const empty = otherwiseEmpty && scopeAllowsEmpty;
  const denial: JoinedWorkPanel<TRow>['denial'] = allRefused
    ? 'all-refused'
    : otherwiseEmpty && scopeCheck.state === 'denied'
      ? 'scope-denied'
      : 'none';

  return { rows, failure, pending, loading, empty, denial };
}

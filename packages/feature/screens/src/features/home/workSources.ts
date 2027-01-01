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

export type WorkFailedRead = {
  id: string;
  retry: () => void;
  retrying?: boolean;
};

export type WorkSource<TRow = unknown> =
  | {
      id: string;
      rows: readonly TRow[];
      outcome: 'pending' | 'refused' | 'answered';
      rereading?: boolean;
    }
  | {
      id: string;
      rows: readonly TRow[];
      outcome: 'failed';
      messages: readonly string[];
      failedReads: readonly WorkFailedRead[];
    };

export type WorkPrerequisiteInput = {
  id: string;
  pending: boolean;
  fetching?: boolean;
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
  fetching?: boolean;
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
  messages: readonly string[];
  failedIds: readonly string[];
  retrying: boolean;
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

  // An open question comes first: while the prerequisite is being asked again or failed, an older refusal
  // of the read says nothing about its answer.
  const asksAgain = prerequisite !== undefined && !prerequisite.refused && !prerequisite.approved
    && (prerequisite.pending || prerequisite.failed);
  if (prerequisite?.refused || (input.refused && !asksAgain)) {
    return { id, rows: [], outcome: 'refused' };
  }

  if (prerequisite !== undefined) {
    if (prerequisite.failed) {
      if (!prerequisite.approved) {
        return {
          id,
          rows: [],
          outcome: 'failed',
          messages: prerequisite.errorMessage ? [prerequisite.errorMessage] : [],
          failedReads: [{ id: prerequisite.id, retry: prerequisite.retry, retrying: prerequisite.fetching === true }],
        };
      }
      const failedReads: WorkFailedRead[] = [
        { id: prerequisite.id, retry: prerequisite.retry, retrying: prerequisite.fetching === true },
      ];
      const messages: string[] = [];
      if (prerequisite.errorMessage) messages.push(prerequisite.errorMessage);
      if (input.failed) {
        failedReads.push({ id, retry: input.retry, retrying: input.fetching === true });
        if (input.errorMessage && !messages.includes(input.errorMessage)) {
          messages.push(input.errorMessage);
        }
      }
      return {
        id,
        rows: input.rows,
        outcome: 'failed',
        messages,
        failedReads,
      };
    }
    if (prerequisite.pending) {
      const keptRows = prerequisite.approved ? input.rows : [];
      return { id, rows: keptRows, outcome: 'pending', rereading: prerequisite.approved };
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
      messages: input.errorMessage ? [input.errorMessage] : [],
      failedReads: [{ id, retry: input.retry, retrying: input.fetching === true }],
    };
  }
  if (input.pending) {
    return { id, rows: input.rows, outcome: 'pending', rereading: false };
  }
  if (input.fetching) {
    return { id, rows: input.rows, outcome: 'pending', rereading: true };
  }
  return { id, rows: input.rows, outcome: 'answered' };
}

export function joinWorkSources<TRow>(
  sources: readonly WorkSource<TRow>[],
  scopeCheck: WorkScopeCheck = { state: 'unchecked' },
): JoinedWorkPanel<TRow> {
  const rows: TRow[] = [];
  const failedReads = new Map<string, WorkFailedRead>();
  const messages: string[] = [];
  let anyFailedSource = false;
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
      anyFailedSource = true;
      for (const read of source.failedReads) {
        if (!failedReads.has(read.id)) failedReads.set(read.id, read);
      }
      for (const message of source.messages) {
        if (message.length > 0 && !messages.includes(message)) {
          messages.push(message);
        }
      }
    }
  }

  const allRefused = sources.length > 0 && nonRefusedCount === 0;
  const otherwiseEmpty =
    !allRefused &&
    rows.length === 0 &&
    !anyFailedSource &&
    !anyPendingSource &&
    nonRefusedCount > 0 &&
    nonRefusedAnsweredCount === nonRefusedCount;

  if (otherwiseEmpty && scopeCheck.state === 'failed') {
    if (!failedReads.has('scope-check')) {
      failedReads.set('scope-check', { id: 'scope-check', retry: scopeCheck.retry, retrying: false });
    }
    if (scopeCheck.message.length > 0 && !messages.includes(scopeCheck.message)) {
      messages.push(scopeCheck.message);
    }
  }

  let failure: WorkPanelFailure | null = null;
  if (failedReads.size > 0) {
    const readList = [...failedReads.values()];
    const retrying = readList.some((read) => read.retrying === true);
    failure = {
      messages,
      failedIds: [...failedReads.keys()],
      retrying,
      retry: () => {
        for (const read of readList) {
          if (!read.retrying) read.retry();
        }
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

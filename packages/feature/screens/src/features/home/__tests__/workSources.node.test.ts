import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';

import {
  describeWorkSource,
  joinWorkSources,
  type WorkScopeCheck,
  type WorkSource,
} from '../workSources';

type SourceKind = 'pending' | 'failed' | 'refused' | 'answered-empty' | 'answered-rows';
const SOURCE_KINDS: readonly SourceKind[] = [
  'pending',
  'failed',
  'refused',
  'answered-empty',
  'answered-rows',
];
const SCOPE_STATES = ['unchecked', 'allowed', 'checking', 'denied', 'failed'] as const;

function buildSource(
  id: string,
  kind: SourceKind,
  hadEarlierRows: boolean,
  retry: () => void,
): { source: WorkSource<string>; expectedRows: string[] } {
  const earlier = hadEarlierRows ? [`${id}-earlier`] : [];
  const rows =
    kind === 'answered-rows'
      ? [`${id}-fresh`]
      : kind === 'answered-empty'
        ? []
        : earlier;

  const source = describeWorkSource<string>({
    id,
    rows,
    pending: kind === 'pending',
    fetching: kind === 'pending',
    failed: kind === 'failed',
    refused: kind === 'refused',
    errorMessage: kind === 'failed' ? `${id} failed` : undefined,
    retry,
  });

  // Independent rule for rows: only refusal removes earlier rows; pending/failed keep them.
  const expectedRows =
    kind === 'refused'
      ? []
      : kind === 'answered-rows'
        ? [`${id}-fresh`]
        : kind === 'answered-empty'
          ? []
          : earlier;

  return { source, expectedRows };
}

function buildScopeCheck(
  state: (typeof SCOPE_STATES)[number],
  retry: () => void,
): WorkScopeCheck {
  if (state === 'failed') {
    return { state: 'failed', message: 'scope check failed', retry };
  }
  return { state };
}

describe('workSources — exhaustive two-source table against the five rules', () => {
  it('satisfies all five rules across every combination of two sources × 5 states × earlier rows × scope check', () => {
    let checked = 0;

    for (const kindA of SOURCE_KINDS) {
      for (const earlierA of [false, true]) {
        for (const kindB of SOURCE_KINDS) {
          for (const earlierB of [false, true]) {
            for (const scopeState of SCOPE_STATES) {
              checked += 1;
              const retryA = vi.fn();
              const retryB = vi.fn();
              const retryScope = vi.fn();

              const a = buildSource('a', kindA, earlierA, retryA);
              const b = buildSource('b', kindB, earlierB, retryB);
              const scopeCheck = buildScopeCheck(scopeState, retryScope);

              const joined = joinWorkSources([a.source, b.source], scopeCheck);

              // Independent specification of the five lines:
              const expectedRows = [...a.expectedRows, ...b.expectedRows];
              const aRefused = kindA === 'refused';
              const bRefused = kindB === 'refused';
              const allRefused = aRefused && bRefused;
              const aFailed = kindA === 'failed';
              const bFailed = kindB === 'failed';
              const aPending = kindA === 'pending';
              const bPending = kindB === 'pending';
              const aAnswered = kindA === 'answered-empty' || kindA === 'answered-rows';
              const bAnswered = kindB === 'answered-empty' || kindB === 'answered-rows';
              const everyNonRefusedAnswered =
                !allRefused && (aRefused || aAnswered) && (bRefused || bAnswered);
              const otherwiseEmpty = everyNonRefusedAnswered && expectedRows.length === 0;
              const scopeFailed = otherwiseEmpty && scopeState === 'failed';
              const scopeChecking = otherwiseEmpty && scopeState === 'checking';
              const scopeDenied = otherwiseEmpty && scopeState === 'denied';
              const scopeAllowsEmpty = scopeState === 'unchecked' || scopeState === 'allowed';

              // Line 1: show every source's rows, whatever the other sources did.
              expect(joined.rows).toEqual(expectedRows);

              // Line 2: one failure line with retry for the failed ones; retry repeats exactly those.
              const expectedFailedIds = [
                ...(aFailed ? ['a'] : []),
                ...(bFailed ? ['b'] : []),
                ...(scopeFailed ? ['scope-check'] : []),
              ];
              if (expectedFailedIds.length === 0) {
                expect(joined.failure).toBeNull();
              } else {
                expect(joined.failure).not.toBeNull();
                expect(joined.failure?.failedIds).toEqual(expectedFailedIds);
                joined.failure?.retry();
                expect(retryA).toHaveBeenCalledTimes(aFailed ? 1 : 0);
                expect(retryB).toHaveBeenCalledTimes(bFailed ? 1 : 0);
                expect(retryScope).toHaveBeenCalledTimes(scopeFailed ? 1 : 0);
              }

              // Line 3: pending with no rows at all: loading.
              const expectedPending = aPending || bPending || scopeChecking;
              expect(joined.pending).toBe(expectedPending);
              expect(joined.loading).toBe(expectedRows.length === 0 && expectedPending);

              // Line 4: «없습니다» only when every non-refused source has answered, none has rows, and scope allows it.
              expect(joined.empty).toBe(otherwiseEmpty && scopeAllowsEmpty);

              // Line 5: denial only when every source is refused, or scope check says denied for an otherwise empty panel.
              const expectedDenial = allRefused
                ? 'all-refused'
                : scopeDenied
                  ? 'scope-denied'
                  : 'none';
              expect(joined.denial).toBe(expectedDenial);
            }
          }
        }
      }
    }

    expect(checked).toBe(5 * 2 * 5 * 2 * 5);
  });
});

describe('workSources — prerequisites and property checks', () => {
  it('keeps cached rows when an already approved prerequisite fails transiently (C1), and withdraws them on refusal or reset', () => {
    const retryCheck = vi.fn();
    const retryList = vi.fn();

    // Approved check fails transiently on refresh -> rows stay, outcome is failed, retry hits check.
    const transient = describeWorkSource({
      id: 'permission-review',
      rows: ['review-1'],
      pending: false,
      fetching: false,
      failed: false,
      refused: false,
      retry: retryList,
      prerequisite: {
        id: 'workspace-admin',
        pending: false,
        fetching: false,
        failed: true,
        refused: false,
        approved: true,
        errorMessage: '불러오지 못했습니다',
        retry: retryCheck,
      },
    });
    expect(transient.rows).toEqual(['review-1']);
    expect(transient.outcome).toBe('failed');
    if (transient.outcome === 'failed') {
      expect(transient.messages).toEqual(['불러오지 못했습니다']);
      expect(transient.failedReads.map((read) => read.id)).toEqual(['workspace-admin']);
      transient.failedReads[0]?.retry?.();
      expect(retryCheck).toHaveBeenCalledTimes(1);
      expect(retryList).not.toHaveBeenCalled();
    }

    // Never-approved check fails -> no rows exposed.
    const neverApproved = describeWorkSource({
      id: 'permission-review',
      rows: ['stale-row'],
      pending: false,
      fetching: false,
      failed: false,
      refused: false,
      retry: retryList,
      prerequisite: {
        id: 'workspace-admin',
        pending: false,
        fetching: false,
        failed: true,
        refused: false,
        approved: false,
        errorMessage: '불러오지 못했습니다',
        retry: retryCheck,
      },
    });
    expect(neverApproved.rows).toEqual([]);
    expect(neverApproved.outcome).toBe('failed');

    // Reset check (pending with approved: false, e.g. held 403 / revocation notification) -> no rows exposed.
    const resetCheck = describeWorkSource({
      id: 'permission-review',
      rows: ['review-1'],
      pending: false,
      fetching: false,
      failed: false,
      refused: false,
      retry: retryList,
      prerequisite: {
        id: 'workspace-admin',
        pending: true,
        fetching: true,
        failed: false,
        refused: false,
        approved: false,
        retry: retryCheck,
      },
    });
    expect(resetCheck.rows).toEqual([]);
    expect(resetCheck.outcome).toBe('pending');

    // Confirmed denial on prerequisite -> refused, no rows.
    const denied = describeWorkSource({
      id: 'permission-review',
      rows: ['review-1'],
      pending: false,
      fetching: false,
      failed: false,
      refused: false,
      retry: retryList,
      prerequisite: {
        id: 'workspace-admin',
        pending: false,
        fetching: false,
        failed: false,
        refused: true,
        approved: false,
        retry: retryCheck,
      },
    });
    expect(denied.rows).toEqual([]);
    expect(denied.outcome).toBe('refused');
  });

  it('deduplicates a shared prerequisite retry (e.g. /me) across sources', () => {
    const retryMe = vi.fn();
    const mePrereq = {
      id: 'me',
      pending: false,
      fetching: false,
      failed: true,
      refused: false,
      approved: false,
      errorMessage: 'me failed',
      retry: retryMe,
    };
    const s1 = describeWorkSource({
      id: 'tasks',
      rows: [],
      pending: false,
      fetching: false,
      failed: false,
      refused: false,
      retry: vi.fn(),
      prerequisite: mePrereq,
    });
    const s2 = describeWorkSource({
      id: 'task-requests',
      rows: [],
      pending: false,
      fetching: false,
      failed: false,
      refused: false,
      retry: vi.fn(),
      prerequisite: mePrereq,
    });

    const joined = joinWorkSources([s1, s2]);
    expect(joined.failure?.messages).toEqual(['me failed']);
    joined.failure?.retry();
    expect(retryMe).toHaveBeenCalledTimes(1);
  });

  it('failed reads by id, closed gate: deduplicates shared prerequisite by id alongside child failure and never calls a read behind a closed gate (#4694 C9, C10)', () => {
    // Open gate: shared failed /me (passed via distinct wrappers) + failed child + answered sibling.
    const retryMeCalls = vi.fn();
    const retryRequests = vi.fn();
    const retryTasks = vi.fn();
    const requests = describeWorkSource({
      id: 'task-requests',
      rows: ['tr-1'],
      pending: false,
      fetching: false,
      failed: true,
      refused: false,
      errorMessage: '요청이 너무 많습니다. 8초 후 다시 시도해 주세요.',
      retry: retryRequests,
      prerequisite: {
        id: 'me',
        pending: false,
        fetching: false,
        failed: true,
        refused: false,
        approved: true,
        errorMessage: '불러오지 못했습니다',
        retry: () => retryMeCalls(),
      },
    });
    const tasks = describeWorkSource({
      id: 'tasks',
      rows: ['t-1'],
      pending: false,
      fetching: false,
      failed: false,
      refused: false,
      retry: retryTasks,
      prerequisite: {
        id: 'me',
        pending: false,
        fetching: false,
        failed: true,
        refused: false,
        approved: true,
        errorMessage: '불러오지 못했습니다',
        retry: () => retryMeCalls(),
      },
    });
    const openJoined = joinWorkSources([requests, tasks]);
    expect(openJoined.rows).toEqual(['tr-1', 't-1']);
    expect(openJoined.failure?.failedIds).toEqual(['me', 'task-requests']);
    expect(openJoined.failure?.messages).toEqual([
      '불러오지 못했습니다',
      '요청이 너무 많습니다. 8초 후 다시 시도해 주세요.',
    ]);
    openJoined.failure?.retry();
    expect(retryMeCalls).toHaveBeenCalledTimes(1);
    expect(retryRequests).toHaveBeenCalledTimes(1);
    expect(retryTasks).not.toHaveBeenCalled();

    // Closed gate: reset prerequisite failed (approved: false) while child still holds a stale 500.
    const retryAdmin = vi.fn();
    const retryList = vi.fn();
    const closed = describeWorkSource({
      id: 'permission-review',
      rows: ['stale-count'],
      pending: false,
      fetching: false,
      failed: true,
      refused: false,
      errorMessage: '검토할 권한 요청을 불러오지 못했습니다.',
      retry: retryList,
      prerequisite: {
        id: 'workspace-admin',
        pending: false,
        fetching: false,
        failed: true,
        refused: false,
        approved: false,
        errorMessage: '불러오지 못했습니다',
        retry: retryAdmin,
      },
    });
    const closedJoined = joinWorkSources([closed]);
    expect(closedJoined.rows).toEqual([]);
    expect(closedJoined.failure?.failedIds).toEqual(['workspace-admin']);
    expect(closedJoined.failure?.messages).toEqual(['불러오지 못했습니다']);
    closedJoined.failure?.retry();
    expect(retryAdmin).toHaveBeenCalledTimes(1);
    expect(retryList).not.toHaveBeenCalled();
  });

  it('preserves the five invariants for arbitrary source lists (fast-check)', () => {
    const sourceSpecArb = fc.record({
      kind: fc.constantFrom<SourceKind>(...SOURCE_KINDS),
      earlier: fc.boolean(),
    });
    fc.assert(
      fc.property(
        fc.array(sourceSpecArb, { minLength: 1, maxLength: 5 }),
        fc.constantFrom(...SCOPE_STATES),
        (specs, scopeState) => {
          const built = specs.map((spec, index) => {
            const retry = vi.fn();
            return { retry, ...buildSource(`s${index}`, spec.kind, spec.earlier, retry) };
          });
          const scopeRetry = vi.fn();
          const joined = joinWorkSources(
            built.map((item) => item.source),
            buildScopeCheck(scopeState, scopeRetry),
          );

          const expectedRows = built.flatMap((item) => item.expectedRows);
          expect(joined.rows).toEqual(expectedRows);

          const allRefused = specs.every((spec) => spec.kind === 'refused');
          const anyPending = specs.some((spec) => spec.kind === 'pending');
          const anyFailed = specs.some((spec) => spec.kind === 'failed');
          const otherwiseEmpty =
            !allRefused && !anyPending && !anyFailed && expectedRows.length === 0;

          if (joined.failure) {
            joined.failure.retry();
          }
          specs.forEach((spec, index) => {
            expect(built[index]?.retry).toHaveBeenCalledTimes(spec.kind === 'failed' ? 1 : 0);
          });
          expect(scopeRetry).toHaveBeenCalledTimes(
            otherwiseEmpty && scopeState === 'failed' ? 1 : 0,
          );

          expect(joined.loading).toBe(
            expectedRows.length === 0 && (anyPending || (otherwiseEmpty && scopeState === 'checking')),
          );
          expect(joined.empty).toBe(
            otherwiseEmpty && (scopeState === 'unchecked' || scopeState === 'allowed'),
          );
          expect(joined.denial).toBe(
            allRefused ? 'all-refused' : otherwiseEmpty && scopeState === 'denied' ? 'scope-denied' : 'none',
          );
        },
      ),
      { numRuns: 200 },
    );
  });
});

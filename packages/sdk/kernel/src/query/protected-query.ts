import { serializeGlobal, type ApiResponse } from '@ap/contracts';
import { screenReadRoute, useScreenRefusalPending } from '../platform/hierarchy-refresh';
import { jsonHash } from '../json-hash';
import { useHostPlatform, useQueryEngine } from '../platform/platform';
import { useActivationRead } from './activation-read';
import { useReportedRead } from './stale-declarations';
import { errorEnvelope, type PlatformQueryOptions, type QueryState } from './query';

export type ProtectedPlatformQueryOptions = PlatformQueryOptions & {
  /**
   * The menu whose endpoint `run` reads. A refusal of another menu's endpoint then leaves the screen's sidebar hierarchy
   * alone (contract §5.4). Omitted, a refusal counts as the screen's own.
   */
  endpointMenuId?: string;
};

/**
 * Protected single-read lifecycle (contract §17/§19) backed by the internal effect-based activation core
 * (ADR-0086 exception: private, never shared or reused across instances or QueryClient cache entries).
 *
 * Each activation (mount, gate reopen, input or session-generation change — including returning to earlier
 * inputs — `refreshEpoch` change, or `refetch`) starts a new activation, masks any prior answer in the
 * same render, and aborts any still-pending prior read. Prior answers, completion timestamps, and
 * `previousResult` are withheld while loading, waiting offline, or disabled. `cancel` aborts only the
 * pending activation that issued it, and late completions from retired activations are disregarded.
 * React can retain an earlier snapshot until the next render or unmount, so key the reader subtree
 * by session generation to remount it whenever the generation changes.
 *
 * `cancel` and `refetch` apply when called against the committed activation, including during a held
 * transition. A refetch uses the inputs committed at the call. A subsequent input or epoch commit
 * aborts that read if still pending and starts the current read. Transport stays in the passive effect.
 *
 * A `run` already in flight keeps the function it started with; a read waiting offline starts with the
 * latest committed `run` when its effect resumes after reconnect. If a Suspense fallback hides the
 * waiting reader, its effect starts one read on reveal. Starting during the fallback would bypass
 * React's effect ordering. An already accepted activation stays accepted on React `<Activity>` reveal.
 * If React discards the activation memo, the replacement can start one extra read. Each answer and
 * cancel still belongs to its original activation.
 */
export function useProtectedPlatformQuery<T>(
  run: (signal: AbortSignal) => Promise<ApiResponse<T>>,
  options: ProtectedPlatformQueryOptions = {},
): QueryState<T> {
  const { pageInputs = null, enabled = true, identity = 'context', refreshEpoch = 0, endpointMenuId } = options;
  const { global, route } = useHostPlatform();
  const { gen } = useQueryEngine();
  const identityHash = jsonHash([gen, identity === 'session' ? null : serializeGlobal(global), pageInputs]);

  const requestRoute = screenReadRoute(route);
  const reportedRun = useReportedRead(run);
  const read = useActivationRead({
    identityHash,
    enabled,
    refreshEpoch,
    run: async (signal): Promise<{ response: ApiResponse<T>; requestRoute: string | null; endpointMenuId?: string }> => ({ response: await reportedRun(signal), requestRoute, endpointMenuId }),
    onError: error => ({ response: errorEnvelope(error), requestRoute, endpointMenuId }),
  });

  // Classify by the menu the request was sent for: the option can change without starting a new read.
  const refusalPending = useScreenRefusalPending(read.answer?.response ?? null, read.activation, read.answer?.endpointMenuId, read.answer?.requestRoute);
  const answer = refusalPending ? null : read.answer;
  const status = read.cancelled || answer !== null ? 'done' : 'loading';

  return {
    status,
    response: answer?.response ?? null,
    missing: [],
    completedAt: refusalPending ? null : read.completedAt,
    refetch: read.restart,
    cancel: read.cancel,
    cancelled: read.cancelled || undefined,
    previousResult: undefined,
  };
}

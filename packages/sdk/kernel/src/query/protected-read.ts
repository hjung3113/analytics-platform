import { useContext } from 'react';
import type { ApiResponse, EndpointSpec } from '@ap/contracts';
import { useScreenReadRetry } from '../platform/hierarchy-refresh';
import { useHostPlatform } from '../platform/platform';
import { LentPanelQueryContext } from './lent-panel-context';
import { useProtectedPlatformQuery } from './protected-query';
import { classifyProtectedRead } from './protected-read-result';
import { projectMenuContext, useEndpointRefreshEpoch, useEndpointWatchSnapshot, useMenuFetch } from './query';

export type ProtectedReadOptions = {
  /** False sends nothing and hides the answer. Default `true`. */
  enabled?: boolean;
  /** An extra part of the read's identity: a change hides the answer and reads again. */
  readKey?: string;
  /** Other endpoints whose invalidation also reads again. `spec.id` is always watched. */
  alsoInvalidatedBy?: readonly string[];
};

export type ProtectedRead<T> = {
  /** The endpoint's request gate (Scope, period, applied conditions), apart from the caller's `enabled`. */
  requestReady: boolean;
  completedAt: number | null;
  /** The refresh epoch of the watched endpoints this read belongs to. */
  refreshEpoch: number;
  /** Reads again, also after `denied`. Does nothing while the gate or `enabled` is closed. */
  retry: () => void;
  /** Defined only while a read is pending. */
  cancel?: () => void;
  /** The pending read was cancelled: `status` stays `loading` and nothing is sent until `retry` or a new read. */
  cancelled?: true;
} & (
  | { status: 'loading' }
  | { status: 'denied'; response: ApiResponse<T> }
  | { status: 'error'; response: ApiResponse<T> }
  | { status: 'answered'; data: T | null; response: ApiResponse<T> }
);

/**
 * Reads one protected endpoint through the screen's request gate (contract §17). While `enabled` or the gate is closed, and
 * from the render that starts a new read until its answer, the result is `loading` without the earlier answer.
 */
export function useProtectedRead<P, T>(spec: EndpointSpec<P, T>, params: NoInfer<P>, options: ProtectedReadOptions = {}): ProtectedRead<T> {
  const { enabled = true, readKey, alsoInvalidatedBy = [] } = options;
  const platform = useHostPlatform();
  const lent = useContext(LentPanelQueryContext);
  const { fetch, ready } = useMenuFetch(spec);
  const watched = [...new Set([spec.id, ...alsoInvalidatedBy])];
  const refreshEpoch = useEndpointRefreshEpoch(watched);
  // Names the endpoints and their counts, so it alone starts the new read; the sum above can repeat across lists.
  const watch = useEndpointWatchSnapshot(watched);
  const gateOpen = enabled && ready;
  // The Context `fetch` sends: a Condition preset narrows it without changing the global Context.
  const projected = projectMenuContext(spec, platform, { detached: true, lent });
  const query = useProtectedPlatformQuery(signal => fetch(params, signal), {
    enabled: gateOpen, pageInputs: [spec.id, projected, lent?.instanceId ?? null, params, readKey, watch],
    endpointMenuId: spec.menuId,
  });
  const retry = useScreenReadRetry(query.refetch, gateOpen);
  const { completedAt, cancel, cancelled } = query;
  return { ...classifyProtectedRead(query, gateOpen), requestReady: ready, completedAt, refreshEpoch, retry, cancel, cancelled };
}

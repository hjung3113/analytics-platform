import { clientCorrelationId, type ApiResponse, type EndpointSpec } from '@ap/contracts';
import { useMenuFetch, useProtectedPlatformQuery } from '@ap/kernel';

/**
 * A caller-driven read on the kernel's protected single read (contract §17), which owns the abort, the identity and the
 * masking of an earlier answer. `useProtectedRead` does not fit: it reads again when a write invalidates the endpoint, and an
 * unconfirmed `evidenceHandoff` invalidates `handoffCheck`, which would block the retry of that same write.
 */
export function useSourceRead<P, T>(endpoint: EndpointSpec<P, T>, params: P | null, requested = true, snapshot?: string) {
  const { fetch, ready } = useMenuFetch(endpoint);
  const open = requested && params !== null && ready;
  const query = useProtectedPlatformQuery<T>(
    // The HTTP adapter returns envelopes. Surface an unexpected rejection as a failure without declaring it retryable.
    signal => fetch(params as P, signal).catch((): ApiResponse<T> => ({ outcome: 'error', data: null, assessments: [], trust: null, correlationId: clientCorrelationId() })),
    // These endpoints take no global Context, so a Context change is not a new read. `RoundSourceView` also reads them inside
    // another menu's screen, whose sidebar hierarchy a refusal here says nothing about.
    { enabled: open, identity: 'session', pageInputs: [endpoint.id, params, snapshot], endpointMenuId: endpoint.menuId },
  );
  const { response } = query;
  const cancelled = query.cancelled === true || response?.message === 'aborted';
  return {
    response,
    loading: open && response === null && !cancelled,
    cancelled,
    failed: response !== null && !cancelled && response.outcome !== 'ok',
    cancel: () => query.cancel?.(),
    retry: query.refetch,
  };
}

import type { Attempt, LifecycleApi, Page, ReadState, RequestDetail, RequestRow, RoundDetail } from './contracts';

/** The server's decisive attempt is Round-wide, including results from an older request. */
export function decisiveReference(round: RoundDetail): { requestId: string; attemptId: string; verdict: string | null } | null {
  const basis = round.gateAvailability.basis;
  if (!basis || typeof basis !== 'object' || !('decisiveAttemptId' in basis) || !('attempts' in basis) || !Array.isArray(basis.attempts)) return null;
  const attempt = basis.attempts.find((a: unknown) => a && typeof a === 'object' && 'attemptId' in a && a.attemptId === basis.decisiveAttemptId);
  return attempt && typeof attempt.requestId === 'string' && typeof attempt.attemptId === 'string' ? { requestId: attempt.requestId, attemptId: attempt.attemptId, verdict: typeof attempt.verdict === 'string' ? attempt.verdict : null } : null;
}
/** The attempt a request shows while none is chosen. */
export function defaultAttempt(attempts: readonly Attempt[], reference: ReturnType<typeof decisiveReference>): Attempt | undefined {
  return attempts.find(a => a.id === reference?.attemptId) ?? [...attempts].reverse().find(a => a.outcome === 'succeeded');
}
export type OwnedRequestRead = { requestId: string; read: ReadState<RequestDetail> };

export function matchesRoundRequest(detail: RequestDetail | null, round: RoundDetail, requestId: string): detail is RequestDetail {
  return detail?.id === requestId && detail.roundId === round.id && detail.projectId === round.projectId;
}

export function useRoundExecution(api: LifecycleApi, round: RoundDetail, selectedRequest = '', selectedAttempt = '', { showLatest = true } = {}) {
  const reference = decisiveReference(round);
  const knownRequest = selectedRequest || reference?.requestId;
  const latest = api.useRead<Page<RequestRow>>('requests', { roundId: round.id, page: 0, pageSize: 1 }, showLatest || !knownRequest);
  const latestId = latest.data?.rows[0]?.id ?? '';
  const requestId = knownRequest || latestId;
  const request = api.useRead<RequestDetail>('requestDetail', { requestId }, !!requestId);
  const separateLatest = showLatest && !!latestId && latestId !== requestId;
  const latestFallback = api.useRead<RequestDetail>('requestDetail', { requestId: latestId }, separateLatest);
  const latestDetail = separateLatest ? latestFallback : request;
  const sharedBasis: OwnedRequestRead | undefined = reference?.requestId === requestId
    ? { requestId, read: request }
    : separateLatest && reference?.requestId === latestId ? { requestId: latestId, read: latestFallback } : undefined;
  const attempts = matchesRoundRequest(request.data, round, requestId) ? request.data.attempts : [];
  const attempt = selectedAttempt ? attempts.find(a => a.id === selectedAttempt) : defaultAttempt(attempts, reference);
  const latestAttempt = matchesRoundRequest(latestDetail.data, round, latestId) ? latestDetail.data.attempts.at(-1) : undefined;
  return { latest, latestDetail, latestAttempt, request, requestId, attempt, sharedBasis };
}

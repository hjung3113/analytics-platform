import { ReadView, StateBadge } from './presentation';
import { IssueCount } from './Discussion';
import { STATE_TEXT, type LifecycleApi, type Page, type RequestDetail, type RequestRow, type RoundDetail } from './contracts';
import { sharedText } from './messages';
import { roundText } from './Round.messages';
import { useHostText } from '../../lib/host/host-text';

/** The server's decisive attempt is Round-wide, including results from an older request. */
export function decisiveReference(round: RoundDetail): { requestId: string; attemptId: string; verdict: string | null } | null {
  const basis = round.gateAvailability.basis;
  if (!basis || typeof basis !== 'object' || !('decisiveAttemptId' in basis) || !('attempts' in basis) || !Array.isArray(basis.attempts)) return null;
  const attempt = basis.attempts.find((a: unknown) => a && typeof a === 'object' && 'attemptId' in a && a.attemptId === basis.decisiveAttemptId);
  return attempt && typeof attempt.requestId === 'string' && typeof attempt.attemptId === 'string' ? { requestId: attempt.requestId, attemptId: attempt.attemptId, verdict: typeof attempt.verdict === 'string' ? attempt.verdict : null } : null;
}
export function useRoundExecution(api: LifecycleApi, round: RoundDetail, selectedRequest = '', selectedAttempt = '', { showLatest = true } = {}) {
  const reference = decisiveReference(round);
  const knownRequest = selectedRequest || reference?.requestId;
  const latest = api.useRead<Page<RequestRow>>('requests', { roundId: round.id, page: 0, pageSize: 1 }, showLatest || !knownRequest);
  const latestId = latest.data?.rows[0]?.id ?? '';
  const latestDetail = api.useRead<RequestDetail>('requestDetail', { requestId: latestId }, showLatest && !!latestId);
  const requestId = knownRequest || latestId;
  const request = api.useRead<RequestDetail>('requestDetail', { requestId }, !!requestId);
  const attempts = request.data?.roundId === round.id ? request.data.attempts : [];
  const attempt = selectedAttempt ? attempts.find(a => a.id === selectedAttempt) : attempts.find(a => a.id === reference?.attemptId) ?? [...attempts].reverse().find(a => a.outcome === 'succeeded');
  const latestAttempt = latestDetail.data?.roundId === round.id ? latestDetail.data.attempts.at(-1) : undefined;
  return { latest, latestDetail, latestAttempt, request, requestId, attempt };
}

export function RoundSummaryCell({ api, roundId, field }: { api: LifecycleApi; roundId: string; field: 'execution' | 'verdict' | 'counts' }) {
  const round = api.useRead<RoundDetail>('roundDetail', { roundId });
  return <ReadView query={round}>{data => <RoundSummaryValue api={api} round={data} field={field} />}</ReadView>;
}
function RoundSummaryValue({ api, round, field }: { api: LifecycleApi; round: RoundDetail; field: 'execution' | 'verdict' | 'counts' }) {
  const { tx } = useHostText();
  const { latest, latestAttempt, latestDetail, request, attempt } = useRoundExecution(api, round);
  if (field === 'execution') return <ReadView query={latest}>{data => data.rows.length ? <ReadView query={latestDetail}>{() => <span className="text-xs">{latestAttempt ? tx(roundText.attemptPrefix(latestAttempt.attemptNo)) : ''}<StateBadge value={data.rows[0]?.state} /></span>}</ReadView> : <span className="text-xs">{tx(STATE_TEXT.none ?? sharedText.noVerdict)}</span>}</ReadView>;
  return <ReadView query={latest}>{data => data.rows.length === 0 ? field === 'verdict' ? <span className="text-xs">{tx(roundText.noAttemptSummary)}</span> : <span className="text-xs">{tx(roundText.noRuleResultsSummary)} / <IssueCount /></span> : <ReadView query={request}>{() => field === 'verdict' ? attempt ? <span className="text-xs">{tx(roundText.attemptPrefix(attempt.attemptNo))}<StateBadge value={attempt.verdict} /></span> : <span className="text-xs">{tx(roundText.noAttemptSummary)}</span> : <span className="text-xs">{attempt ? tx(roundText.roundCountsSummary(attempt.attemptNo, attempt.ruleCount, attempt.counts.FAIL ?? 0, attempt.counts.NOT_CHECKED ?? 0)) : tx(roundText.noRuleResultsSummary)} / <IssueCount /></span>}</ReadView>}</ReadView>;
}

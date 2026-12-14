import { OutcomeView } from '@ap/components';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useI18n, useMenuFetch, useMenuQuery, usePlatform, type QueryState } from '@ap/kernel';
import { Button, StatusBadge } from '@ap/ui';
import { conceptMappingsEndpoint, conceptPairPlan, SPEC_PUBLISH_PERMISSION, type ConceptMappingRow, type ConceptMappingsParams, type ConceptProposeResult, type ConceptRelation, type ConceptSuggestion, type ConceptSuggestionsResult } from '../../endpoints';
import { commonMessages, specMessages } from '../../messages';
import { useSubjectPickerSpec } from '../items/useSubjectData';
import { targetBodyOf } from '../items/subjectModel';
import { canConfirm, canReject, CONCEPT_RELATION_LABEL, filterByTarget, proposedQueue, recoverConflict, reviewDraft, reviewOutcome, sortMappings, unmappedSuggestions } from './conceptModel';
import { Pager, SpecField } from './SpecControls';
import { eventsOf, eventIdentity, type Spec } from './specModel';
import { useConceptActions } from './useConceptData';
import { shortId, isAnswered, type ApiResponse, type Text } from '@ap/contracts';

type MappingsRead = (params: ConceptMappingsParams, signal?: AbortSignal) => Promise<ApiResponse<{ rows: ConceptMappingRow[]; total: number }>>;
type DecisionRequest = {
  cardId: string;
  action: 'confirm' | 'reject';
  reason: string | null;
  active: ConceptMappingRow | undefined;
  suggestion: ConceptSuggestion | undefined;
  relation: ConceptRelation;
  staged: ConceptProposeResult | null;
  materialized: ConceptMappingRow[] | null;
};
type DecisionResult =
  | { kind: 'done' }
  | { kind: 'refused' }
  | { kind: 'conflict'; staged: ConceptProposeResult | null; materialized: ConceptMappingRow[] | null; errors?: Text[] }
  | { kind: 'error'; errors: Text[]; staged: ConceptProposeResult | null; materialized: ConceptMappingRow[] | null };
type RefusalInput = {
  cardId: string;
  mappingIds: readonly string[];
  comparisonId: string | null;
  message: Text;
};
type ReviewRefusal = {
  mappingIds: readonly string[];
  comparisonIds: readonly string[];
  message: Text;
  staleMappings: ApiResponse<{ rows: ConceptMappingRow[]; total: number }> | undefined;
  staleSuggestions: ApiResponse<ConceptSuggestionsResult> | undefined;
  modelId: string;
  page: number;
  historyPage: number;
  event: string | null;
};

const suggestionCardId = (suggestion: ConceptSuggestion): string =>
  `suggestion-${suggestion.source.targetKey}-${suggestion.candidate.modelId}-${suggestion.candidate.targetKey}`;
const expectedPairIds = (saved: Pick<ConceptProposeResult, 'mappingId' | 'pairMappingId'>): string[] =>
  saved.pairMappingId && saved.pairMappingId !== saved.mappingId
    ? [saved.mappingId, saved.pairMappingId]
    : [saved.mappingId];

type DefinitionState = ReturnType<typeof useSubjectPickerSpec>;
/** One query observer per model in the section, shared by every definition card. */
function DefinitionLoader({ modelId, onLoad }: { modelId: string; onLoad: (modelId: string, state: DefinitionState) => void }) {
  const query = useSubjectPickerSpec(modelId);
  const { response, refetch } = query;
  useEffect(() => { onLoad(modelId, { response, refetch, status: response ? 'done' : 'loading', missing: [], completedAt: null }); }, [modelId, response, refetch, onLoad]);
  return null;
}
/** `rows: null` = the read failed; it is never a completed, empty comparison. */
type Membership = { rows: ConceptMappingRow[] | null; response: ApiResponse<unknown>; refetch: () => void };
function MembershipLoader({ conceptId, onLoad }: { conceptId: string; onLoad: (id: string, membership: Membership) => void }) {
  const query = useMenuQuery(conceptMappingsEndpoint, { conceptId, page: 0, pageSize: 200 });
  const { response, refetch } = query;
  useEffect(() => { if (response) onLoad(conceptId, { rows: isAnswered(response.outcome) ? response.data?.rows ?? [] : null, response, refetch }); }, [conceptId, response, refetch, onLoad]);
  return null;
}
/** A computed decision resolves only its two targets: open rows of each model, small pages, hard request ceiling. */
export const TARGET_READ_PAGE_SIZE = 50, TARGET_READ_MAX_PAGES = 2;
const OPEN_STATES = ['proposed', 'confirmed'] as const;
function Definition({ modelName, targetKey, name, spec, query }: { modelName: string; targetKey: string; name: string | null; spec: Spec | null; query?: DefinitionState | undefined }) {
  const { tx } = useI18n();
  const event = spec ? eventsOf(spec).find(e => eventIdentity(e) === targetKey) : null;
  return <div className="grid min-w-0 content-start gap-1 bg-surface-sunken p-3"><p className="text-xs text-text-secondary">{modelName}</p><p className="t-mono break-all">{targetKey}</p><p className="text-sm font-medium">{name ?? tx(commonMessages.targetGone)}</p>
    {!spec && !query?.response ? <p role="status" className="text-sm">{tx(specMessages.loadingDefinition)}</p> : query?.response && query.response.outcome !== 'ok' ? <OutcomeView compact response={query.response} onRetry={query.refetch} emptyText={tx(specMessages.noTriggerRule)}>{() => null}</OutcomeView> : <p className="text-sm">{event?.triggerRule ?? tx(specMessages.noTriggerRule)}</p>}
  </div>;
}
type CardProps = {
  modelId: string;
  current: Spec | null;
  row?: ConceptMappingRow;
  suggestion?: ConceptSuggestion;
  all: ConceptMappingRow[];
  reload: () => void;
  definitions: Map<string, DefinitionState>;
  actionsReady: boolean;
  actionsPending: boolean;
  readMappings: MappingsRead;
  onDecide: (req: DecisionRequest) => Promise<DecisionResult>;
  onRefused: (refusal: RefusalInput) => void;
  onAlreadyDecided: (message: Text) => void;
  refusalMessage?: Text;
  cardId: string;
  headingRef?: ((element: HTMLHeadingElement | null) => void) | undefined;
};
function ReviewCard({
  modelId, current, row, suggestion, all, reload, definitions, actionsReady, actionsPending, readMappings, onDecide, onRefused, onAlreadyDecided, refusalMessage, cardId, headingRef,
}: CardProps) {
  const { t, tx } = useI18n(), { can } = usePlatform(), uid = useId();
  const [rejecting, setRejecting] = useState(false), [reason, setReason] = useState(''), [errors, setErrors] = useState<Text[]>([]), [conflict, setConflict] = useState(false), [busy, setBusy] = useState(false);
  // A computed proposal is persisted once before review; retry never creates it twice.
  const [staged, setStaged] = useState<ConceptProposeResult | null>(null);
  const [materialized, setMaterialized] = useState<ConceptMappingRow[] | null>(null), [freshRow, setFreshRow] = useState<ConceptMappingRow | null>(null);
  const [recheck, setRecheck] = useState<ApiResponse<unknown> | null>(null);
  const [seenRefusal, setSeenRefusal] = useState<Text | undefined>(refusalMessage);
  if (refusalMessage !== seenRefusal) {
    setSeenRefusal(refusalMessage);
    if (refusalMessage) {
      setConflict(false);
      setRejecting(false);
      setReason('');
      setFreshRow(null);
      setMaterialized(null);
      setErrors([]);
    }
  }
  const rejectButton = useRef<HTMLButtonElement>(null);
  const active = freshRow ?? row, source = active ?? suggestion!.source, key = source.targetKey;
  const relation = active?.relationKind ?? 'equivalent', relationLabel = CONCEPT_RELATION_LABEL[relation];
  const partners = active ? all.filter(r => r.conceptId === active.conceptId && r.modelId !== modelId) : [];
  const score = active?.similarityScore ?? suggestion?.score, basis = active?.similarityBasis ?? suggestion?.basis;
  const allowed = can(SPEC_PUBLISH_PERMISSION), pending = busy || actionsPending;
  const readRefused = recheck?.outcome === 'forbidden' || recheck?.outcome === 'too_large';
  const hidden = readRefused || refusalMessage !== undefined;
  const displayedErrors = refusalMessage ? [refusalMessage] : errors;
  async function decide(action: 'confirm' | 'reject') {
    const draft = reviewDraft(action, reason);
    if (!draft.ok) { setErrors([draft.error === 'required' ? specMessages.conceptRejectionReasonRequired : specMessages.conceptRejectionReasonTooLong]); return; }
    setBusy(true); setErrors([]);
    try {
      const res = await onDecide({ cardId, action, reason: draft.reason, active, suggestion, relation, staged, materialized });
      if (res.kind === 'refused') {
        setConflict(false); setRejecting(false); setReason(''); setFreshRow(null); setMaterialized(null); setErrors([]);
      } else if (res.kind === 'conflict') {
        setStaged(res.staged); setMaterialized(res.materialized); setConflict(true);
        if (res.errors) setErrors(res.errors);
      } else if (res.kind === 'error') {
        setStaged(res.staged); setMaterialized(res.materialized); setErrors(res.errors);
      }
    } finally { setBusy(false); }
  }
  async function recover() {
    setBusy(true);
    try {
      const response = await readMappings({ ...(active ? { conceptId: active.conceptId } : staged ? { conceptId: staged.conceptId } : {}), page: 0, pageSize: 200 });
      if (response.outcome !== 'ok') {
        setRecheck(response);
        if (response.outcome === 'forbidden' || response.outcome === 'too_large') { setFreshRow(null); setMaterialized(null); }
        return;
      }
      setRecheck(null);
      if (!response.data) { setErrors([specMessages.couldNotReload]); return; }
      if (active) {
        const next = recoverConflict(active, response.data.rows);
        if (next.status === 'retry') setFreshRow(next.row);
        else if (next.status === 'already_decided') {
          setFreshRow(next.row);
          setConflict(false);
          setRejecting(false);
          setErrors([]);
          onAlreadyDecided(specMessages.proposalAlreadyReviewedOrGone);
          return;
        } else {
          onRefused({ cardId, mappingIds: [active.id], comparisonId: null, message: specMessages.proposalAlreadyReviewedOrGone });
          return;
        }
      } else if (staged) {
        const expectedIds = expectedPairIds(staged);
        const fresh = response.data.rows.filter(r => expectedIds.includes(r.id));
        const missingIds = expectedIds.filter(id => !fresh.some(r => r.id === id));
        if (missingIds.length > 0) {
          onRefused({ cardId, mappingIds: missingIds, comparisonId: cardId, message: specMessages.missingReviewTargets });
          return;
        }
        setMaterialized(fresh);
      } else { reload(); return; }
      setConflict(false); setErrors([]);
    } catch { setErrors([specMessages.couldNotReload]); }
    finally { setBusy(false); }
  }
  const waiting = !active || active.reviewState === 'proposed';
  const cardLabel = row ? shortId(row.id) : `${key} · ${suggestion!.candidate.modelName} · ${suggestion!.candidate.targetKey}`;
  const articleLabel = hidden ? tx(specMessages.review) : `${tx(specMessages.review)} ${cardLabel}`;
  let stateBadge: { tone: 'warning' | 'success' | 'neutral'; text: Text } = { tone: 'neutral', text: specMessages.rejected };
  if (waiting) stateBadge = { tone: 'warning', text: specMessages.proposalAwaitingHumanReview };
  else if (active?.reviewState === 'confirmed') stateBadge = { tone: 'success', text: specMessages.confirmed };
  return <article aria-description={hidden ? undefined : row?.id} aria-label={articleLabel} className="grid gap-3 border-b border-border-subtle py-4">
    {!hidden && <>
    <div className="flex flex-wrap items-center gap-2"><StatusBadge tone={stateBadge.tone}>{tx(stateBadge.text)}</StatusBadge><h4 ref={headingRef} tabIndex={-1} className="text-lg font-semibold">{active?.conceptLabel ?? suggestion?.source.name}</h4><span className="text-sm">{tx(relationLabel)}</span>{active?.targetState === 'target_gone' && <StatusBadge tone="warning">{tx(commonMessages.targetGone)}</StatusBadge>}</div>
    <div className="grid grid-cols-2 gap-3"><Definition modelName={active?.modelName ?? all.find(r => r.modelId === modelId)?.modelName ?? tx(specMessages.currentModel)} targetKey={key} name={active?.targetName ?? suggestion?.source.name ?? null} spec={definitions.get(modelId)?.response?.data ?? current} query={definitions.get(modelId)} />
      <div className="grid gap-2">{suggestion ? <Definition modelName={suggestion.candidate.modelName} targetKey={suggestion.candidate.targetKey} name={suggestion.candidate.name} spec={definitions.get(suggestion.candidate.modelId)?.response?.data ?? null} query={definitions.get(suggestion.candidate.modelId)} /> : partners.length ? partners.map(p => <Definition key={p.id} modelName={p.modelName} targetKey={p.targetKey} name={p.targetName} spec={definitions.get(p.modelId)?.response?.data ?? null} query={definitions.get(p.modelId)} />) : <p className="bg-surface-sunken p-3 text-sm text-text-secondary">{tx(specMessages.noTargetFromAnotherModelYet)}</p>}</div>
    </div>
    <p className="text-xs text-text-secondary">{score != null ? basis?.name_trgm === 1
      ? tx(specMessages.matchingNameSuggestion(Math.round(score * 100)))
      : tx(specMessages.similarNameSuggestion(Math.round(score * 100)))
      : tx(specMessages.humanProposalExplanation)}{basis?.field_overlap != null && ` · ${tx(specMessages.fieldOverlap)} ${Math.round(basis.field_overlap * 100)}%`}</p>
    {active?.rejectReason && <p className="text-sm">{active.rejectReason}</p>}
    </>}
    <div role="alert" aria-live="assertive" className={conflict ? 'flex flex-wrap items-center gap-2 text-sm text-text-warning-label' : 'sr-only'}><span>{conflict ? tx(specMessages.conceptWriteConflict) : ''}</span>{conflict && !recheck && <Button size="sm" variant="secondary" disabled={pending} onClick={() => void recover()}>{tx(specMessages.reloadLatest)}</Button>}</div>
    {recheck && <OutcomeView compact response={recheck} onRetry={() => { if (!pending) void recover(); }}>{() => null}</OutcomeView>}
    <p role="alert" aria-live="assertive" className={displayedErrors.length ? 'text-sm text-text-danger-label' : 'sr-only'}>{displayedErrors.map(tx).join(' ')}</p>
    {!hidden && waiting && allowed && <><div className="flex gap-2">{(!active || canConfirm(active)) && <Button size="sm" variant="secondary" disabled={pending || conflict || !actionsReady} onClick={() => void decide('confirm')}>{tx(specMessages.confirmRelation(relationLabel))}</Button>}{(!active || canReject(active)) && <Button ref={rejectButton} size="sm" variant="secondary" disabled={pending || conflict || !actionsReady} onClick={() => setRejecting(true)}>{tx(specMessages.reject)}</Button>}</div>
      {rejecting && <div className="grid gap-2"><SpecField id={`${uid}-reason`} label={tx(specMessages.rejectionReason)} value={reason} onChange={setReason} required requiredText={t('requiredMark')} multiline disabled={pending} /><div className="flex gap-2"><Button size="sm" variant="secondary" disabled={pending || conflict} onClick={() => void decide('reject')}>{tx(specMessages.rejectProposal)}</Button><Button size="sm" variant="ghost" disabled={pending} onClick={() => { setRejecting(false); rejectButton.current?.focus(); }}>{t('cancel')}</Button></div></div>}
    </>}
  </article>;
}
export function ConceptReview({ modelId, current, mappings, suggestions, reload, historyQueries, page, onPage, historyPage, onHistoryPage }: { modelId: string; current: Spec | null; mappings: QueryState<{ rows: ConceptMappingRow[]; total: number }>; suggestions: QueryState<ConceptSuggestionsResult>; reload: () => void; historyQueries: QueryState<{ rows: ConceptMappingRow[]; total: number }>[]; page: number; onPage: (page: number) => void; historyPage: number; onHistoryPage: (page: number) => void }) {
  const { tx } = useI18n(), { pageParam, setPage } = usePlatform();
  const actions = useConceptActions(), read = useMenuFetch(conceptMappingsEndpoint);
  const [members, setMembers] = useState<Map<string, Membership>>(new Map());
  const onMembers = useCallback((id: string, next: Membership) => setMembers(old => { const prev = old.get(id); return prev && prev.rows === next.rows && prev.response === next.response && prev.refetch === next.refetch ? old : new Map(old).set(id, next); }), []);
  const [definitions, setDefinitions] = useState<Map<string, DefinitionState>>(new Map());
  const onLoad = useCallback((id: string, query: DefinitionState) => setDefinitions(old => old.get(id)?.response === query.response && old.get(id)?.refetch === query.refetch ? old : new Map(old).set(id, query)), []);
  const [message, setMessage] = useState<Text | null>(null);
  const [refusal, setRefusal] = useState<ReviewRefusal | null>(null);
  const [busyCard, setBusyCard] = useState<string | null>(null);
  const event = pageParam('event'), response = mappings.response, suggest = suggestions.response;
  const [seenView, setSeenView] = useState({ modelId, page, historyPage, event });
  if (seenView.modelId !== modelId || seenView.page !== page || seenView.historyPage !== historyPage || seenView.event !== event) {
    setSeenView({ modelId, page, historyPage, event });
    if (refusal !== null) setRefusal(null);
    if (message !== null) setMessage(null);
  }
  const [lastAuthMappings, setLastAuthMappings] = useState(response && isAnswered(response.outcome) ? response : undefined);
  const currentAuthMappings = response && isAnswered(response.outcome) ? response : lastAuthMappings;
  if (currentAuthMappings !== lastAuthMappings) setLastAuthMappings(currentAuthMappings);
  const [lastAuthSuggestions, setLastAuthSuggestions] = useState(suggest && isAnswered(suggest.outcome) ? suggest : undefined);
  const currentAuthSuggestions = suggest && isAnswered(suggest.outcome) ? suggest : lastAuthSuggestions;
  if (currentAuthSuggestions !== lastAuthSuggestions) setLastAuthSuggestions(currentAuthSuggestions);

  const headings = useRef(new Map<string, HTMLHeadingElement>()), sectionHeading = useRef<HTMLHeadingElement>(null), focusAfter = useRef<{ id: string; index: number } | null>(null);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  // Keep card instances while refreshing so rejection drafts survive conflict recovery and failed reads.
  const [kept, setKept] = useState<ConceptMappingRow[]>([]);
  const live = response?.outcome === 'ok' ? response.data?.rows : undefined;
  const canKeep = !response || response.outcome === 'error' || response.outcome === 'timeout';
  const prior = canKeep ? kept : [];
  if (live && live !== kept) setKept(live);
  else if (!live && !canKeep && kept.length) setKept([]);
  const visible = (rows: ConceptMappingRow[], index: number) => rows.slice((index % 2) * 10, (index % 2 + 1) * 10);
  const own = filterByTarget((live ?? prior).filter(r => r.modelId === modelId), event), queue = visible(proposedQueue(own), page);
  const history = sortMappings([...new Map([...historyQueries.flatMap((q, index) => visible(sortMappings(filterByTarget((q.response?.outcome === 'ok' ? q.response.data?.rows ?? [] : []).filter(r => r.modelId === modelId && r.reviewState === (index === 0 ? 'confirmed' : 'rejected')), event)), historyPage)), ...queue.filter(r => r.targetState === 'target_gone')].map(r => [r.id, r])).values()]);
  const conceptIds = [...new Set([...queue, ...history].map(r => r.conceptId))];
  const all = [...new Map([...conceptIds.flatMap(id => members.get(id)?.rows ?? []), ...(live ?? prior), ...history].map(r => [r.id, r])).values()];
  const computed = unmappedSuggestions(all, suggest?.outcome === 'ok' ? suggest.data?.rows ?? [] : []).filter(s => !event || s.source.targetKey === event).slice((page % 2) * 10, (page % 2 + 1) * 10);
  const cards = [...queue.filter(r => r.targetState !== 'target_gone').map(row => ({ id: row.id, row, suggestion: undefined })), ...computed.map(suggestion => ({ id: suggestionCardId(suggestion), row: undefined, suggestion }))];

  const activeRefusal = refusal && refusal.modelId === modelId && refusal.page === page && refusal.historyPage === historyPage && refusal.event === event ? refusal : null;
  const mappingsStale = activeRefusal !== null && currentAuthMappings === activeRefusal.staleMappings;
  const suggestionsStale = activeRefusal !== null && currentAuthSuggestions === activeRefusal.staleSuggestions;
  const returnedInMappings = activeRefusal !== null && !mappingsStale && activeRefusal.mappingIds.some(id => live?.some(r => r.id === id));
  const returnedInComputed = activeRefusal !== null && !mappingsStale && !suggestionsStale && activeRefusal.comparisonIds.some(id => computed.some(s => suggestionCardId(s) === id));
  if (returnedInMappings || returnedInComputed) setRefusal(null);
  const effectiveRefusal = returnedInMappings || returnedInComputed ? null : activeRefusal;

  const rowRefusal = (row: ConceptMappingRow): Text | undefined =>
    effectiveRefusal && mappingsStale && row.reviewState === 'proposed' && effectiveRefusal.mappingIds.includes(row.id)
      ? effectiveRefusal.message
      : undefined;
  const cardRefusal = (card: { id: string; row?: ConceptMappingRow; suggestion?: ConceptSuggestion }): Text | undefined => {
    if (card.row) return rowRefusal(card.row);
    return effectiveRefusal && (mappingsStale || suggestionsStale) && effectiveRefusal.comparisonIds.includes(card.id)
      ? effectiveRefusal.message
      : undefined;
  };

  const latestRef = useRef({ currentAuthMappings, currentAuthSuggestions, modelId, page, historyPage, event, cards });
  useLayoutEffect(() => {
    latestRef.current = { currentAuthMappings, currentAuthSuggestions, modelId, page, historyPage, event, cards };
  });

  const queueTotal = Math.max(mappings.response?.data?.total ?? 0, suggest?.data?.total ?? 0);
  const historyTotal = Math.max(0, ...historyQueries.map((q, index) => {
    const data = q.response?.outcome === 'ok' ? q.response.data : null;
    return data?.total === data?.rows.length ? data?.rows.filter(r => r.modelId === modelId && r.reviewState === (index === 0 ? 'confirmed' : 'rejected')).length ?? 0 : data?.total ?? 0;
  }));
  const membershipReady = (row: ConceptMappingRow) => {
    const membership = members.get(row.conceptId);
    return membership ? membership.rows !== null : all.some(p => p.conceptId === row.conceptId && p.modelId !== modelId);
  };
  const membershipGate = (row: ConceptMappingRow, key: string) => {
    const membership = members.get(row.conceptId);
    return membership
      ? <OutcomeView key={key} compact response={membership.response} onRetry={membership.refetch}>{() => null}</OutcomeView>
      : <p key={key} role="status">{tx(specMessages.loadingDefinition)}</p>;
  };
  const historyFailures = historyQueries.flatMap((q, index) => q.response && !isAnswered(q.response.outcome)
    ? [{ index, response: q.response, refetch: q.refetch }] : []);
  const emptyHistory = historyQueries.every(q => q.response?.outcome === 'empty') ? historyQueries[0] : undefined;
  const modelIds = [...new Set([...queue, ...history].flatMap(r => [r.modelId, ...all.filter(p => p.conceptId === r.conceptId).map(p => p.modelId)]).concat(computed.flatMap(s => [s.source.modelId, s.candidate.modelId])))].filter(id => id !== modelId || !!current && 'effective' in current && current.effective);

  const onComplete = (id: string, action: 'confirm' | 'reject') => {
    const currentCards = latestRef.current.cards;
    focusAfter.current = { id, index: Math.max(0, currentCards.findIndex(c => c.id === id)) };
    setRefusal(null);
    setMessage(action === 'confirm' ? specMessages.proposalConfirmed : specMessages.proposalRejected);
  };
  const onAlreadyDecided = (notice: Text) => {
    setRefusal(null);
    setMessage(notice);
    reload();
  };
  const recordRefusal = (next: RefusalInput) => {
    const snap = latestRef.current;
    const index = snap.cards.findIndex(c => c.id === next.cardId || (c.row !== undefined && next.mappingIds.includes(c.row.id)));
    focusAfter.current = { id: next.cardId, index: Math.max(0, index) };
    setMessage(null);
    setRefusal(prev => {
      const sameView = prev !== null
        && prev.modelId === snap.modelId
        && prev.page === snap.page
        && prev.historyPage === snap.historyPage
        && prev.event === snap.event;
      const keepMappings = sameView && prev.staleMappings === snap.currentAuthMappings;
      const keepComparisons = sameView && (prev.staleMappings === snap.currentAuthMappings || prev.staleSuggestions === snap.currentAuthSuggestions);
      const mappingIds = keepMappings ? [...new Set([...prev.mappingIds, ...next.mappingIds])] : [...new Set(next.mappingIds)];
      const baseComparisons = keepComparisons ? prev.comparisonIds : [];
      const comparisonIds = next.comparisonId ? [...new Set([...baseComparisons, next.comparisonId])] : [...baseComparisons];
      return {
        mappingIds,
        comparisonIds,
        message: next.message,
        staleMappings: snap.currentAuthMappings,
        staleSuggestions: snap.currentAuthSuggestions,
        modelId: snap.modelId,
        page: snap.page,
        historyPage: snap.historyPage,
        event: snap.event,
      };
    });
    reload();
  };
  const runDecision = async (req: DecisionRequest): Promise<DecisionResult> => {
    setBusyCard(req.cardId);
    let staged = req.staged;
    let materialized = req.materialized;
    const comparisonId = req.suggestion ? req.cardId : null;
    try {
      let reviewRows = req.active ? [req.active] : materialized;
      if (!reviewRows && req.suggestion) {
        let saved = staged;
        if (!saved) {
          // Resolve just the two compared targets before materializing: earlier decisions may already own a member.
          const memberships: ConceptMappingRow[] = [];
          for (const target of [req.suggestion.source, req.suggestion.candidate]) {
            for (const reviewState of OPEN_STATES) {
              for (let p = 0; ; p++) {
                const res = await read.fetch({ modelId: target.modelId, kind: req.suggestion.kind, reviewState, page: p, pageSize: TARGET_READ_PAGE_SIZE });
                if (res.outcome !== 'ok' || !res.data) throw new Error('membership read failed');
                memberships.push(...res.data.rows.filter(r => r.targetKey === target.targetKey));
                if ((p + 1) * TARGET_READ_PAGE_SIZE >= res.data.total || !res.data.rows.length) break;
                // Past the ceiling the target's membership is unknown: refuse instead of proposing a possible duplicate.
                if (p + 1 >= TARGET_READ_MAX_PAGES) throw new Error('membership too large to verify');
              }
            }
          }
          const plan = conceptPairPlan(req.suggestion, memberships), first = plan.missing[0], second = plan.missing[1];
          if (!first) { reviewRows = plan.existing; materialized = reviewRows; }
          else {
            const proposed = await actions.propose({ modelId: first.modelId, targetKind: req.suggestion.kind, target: targetBodyOf(req.suggestion.kind, first.targetKey), ...(plan.conceptId ? { conceptId: plan.conceptId } : { canonicalLabel: req.suggestion.source.name }), relationKind: req.relation, ...(second ? { pairWith: { modelId: second.modelId, targetKind: req.suggestion.kind, target: targetBodyOf(req.suggestion.kind, second.targetKey) } } : {}) });
            const outcome = reviewOutcome(proposed);
            if (outcome.kind === 'not_found') {
              recordRefusal({ cardId: req.cardId, mappingIds: plan.existing.filter(r => r.reviewState === 'proposed').map(r => r.id), comparisonId, message: outcome.message });
              return { kind: 'refused' };
            }
            if (outcome.kind !== 'done' || !proposed.data) {
              let errs: Text[] = [specMessages.proposalWriteFailed];
              if (outcome.kind === 'invalid') errs = Object.values(outcome.fieldErrors);
              else if (outcome.kind === 'forbidden') errs = [outcome.message];
              return { kind: 'error', errors: errs, staged, materialized };
            }
            const reused = plan.existing.find(r => r.reviewState === 'proposed');
            saved = { ...proposed.data, ...(reused ? { pairMappingId: reused.id } : {}) };
            staged = saved;
          }
        }
        if (saved) {
          const expectedIds = expectedPairIds(saved);
          const loaded = await read.fetch({ conceptId: saved.conceptId, page: 0, pageSize: 200 });
          if (loaded.outcome !== 'ok' || !loaded.data) {
            return { kind: 'conflict', staged, materialized, errors: [specMessages.proposalSavedReviewStale] };
          }
          reviewRows = loaded.data.rows.filter(r => expectedIds.includes(r.id));
          materialized = reviewRows;
          const missingIds = expectedIds.filter(id => !reviewRows!.some(r => r.id === id));
          if (missingIds.length > 0) {
            recordRefusal({ cardId: req.cardId, mappingIds: missingIds, comparisonId, message: specMessages.reviewTargetNotFound });
            return { kind: 'refused' };
          }
        }
      }
      if (!reviewRows?.length) {
        recordRefusal({ cardId: req.cardId, mappingIds: req.active ? [req.active.id] : [], comparisonId, message: specMessages.reviewTargetNotFound });
        return { kind: 'refused' };
      }
      for (const r of reviewRows) {
        if (r.reviewState !== 'proposed') continue;
        const result = req.action === 'confirm' ? await actions.confirm(r.id, r.version) : await actions.reject(r.id, req.reason!, r.version);
        const outcome = reviewOutcome(result);
        switch (outcome.kind) {
          case 'done': break;
          case 'conflict': return { kind: 'conflict', staged, materialized };
          case 'not_found':
            recordRefusal({ cardId: req.cardId, mappingIds: [r.id], comparisonId, message: outcome.message });
            return { kind: 'refused' };
          case 'invalid': return { kind: 'error', errors: Object.values(outcome.fieldErrors), staged, materialized };
          case 'forbidden':
          case 'failed': return { kind: 'error', errors: [outcome.message], staged, materialized };
        }
        if (!req.active) {
          reviewRows = reviewRows.map(old => old.id === r.id ? { ...old, reviewState: req.action === 'confirm' ? 'confirmed' : 'rejected' } : old);
          materialized = reviewRows;
        }
      }
      onComplete(req.cardId, req.action);
      reload();
      return { kind: 'done' };
    } catch {
      return { kind: 'conflict', staged, materialized, errors: [specMessages.reviewResultUnknown] };
    } finally {
      if (mountedRef.current) setBusyCard(null);
    }
  };
  useEffect(() => {
    const pending = focusAfter.current;
    const stillInPlace = pending
      ? cards.some(c => c.id === pending.id && cardRefusal(c) === undefined)
      : false;
    if (!pending || stillInPlace) return;
    const eligible = cards.filter(c => cardRefusal(c) === undefined);
    const next = eligible[Math.min(Math.max(0, pending.index), eligible.length - 1)];
    const heading = next ? headings.current.get(next.id) : null;
    if (heading) heading.focus();
    else sectionHeading.current?.focus();
    focusAfter.current = null;
  });
  const suppressedCardMounted = effectiveRefusal !== null && (cards.some(c => cardRefusal(c) !== undefined) || history.some(row => rowRefusal(row) !== undefined));
  const shownMessage = message ?? (suppressedCardMounted ? null : effectiveRefusal?.message ?? null);
  const actionsPending = actions.pending || busyCard !== null;
  const clearFilter = () => { onPage(0); onHistoryPage(0); setPage({ event: null }); sectionHeading.current?.focus(); };
  const eventName = current ? eventsOf(current).find(e => eventIdentity(e) === event)?.name : null;
  const failed = response && !isAnswered(response.outcome);
  const emptyQueue = response && !failed && suggest && isAnswered(suggest.outcome) && cards.length === 0
    ? <EmptyQueue event={event} response={response.outcome === 'empty' ? response : suggest} onFilterClear={clearFilter}
      onPropose={() => setPage({ tab: 'spec', event: null, drawer: null, change: null })} onRetry={response.outcome === 'empty' ? mappings.refetch : suggestions.refetch} />
    : null;
  return <section aria-label={tx(specMessages.conceptReview)} className="grid gap-3">
    {conceptIds.map(id => <MembershipLoader key={id} conceptId={id} onLoad={onMembers} />)}
    {modelIds.map(id => <DefinitionLoader key={id} modelId={id} onLoad={onLoad} />)}
    <p role="status" aria-live="polite" aria-label={tx(specMessages.reviewResult)} className={shownMessage ? 'text-sm' : 'sr-only'}>{shownMessage && tx(shownMessage)}</p>
    <h2 ref={sectionHeading} tabIndex={-1} className="t-section-title">{tx(specMessages.conceptReview)}</h2><p className="text-sm">{tx(specMessages.conceptReviewExplanation)}</p>
    {event && <div className="flex items-center gap-2 text-sm"><StatusBadge tone="info">{tx(specMessages.event)} · {eventName ?? tx(specMessages.eventAbsentFromSpec)}</StatusBadge><Button size="icon-sm" variant="ghost" aria-label={tx(specMessages.clearFilter)} onClick={clearFilter}>×</Button></div>}
    {!response && <p role="status">{tx(specMessages.loadingConceptProposals)}</p>}
    {failed && <OutcomeView compact response={response} onRetry={mappings.refetch}>{() => null}</OutcomeView>}
    {response && !failed && <>
      {!suggest && <p role="status">{tx(specMessages.loadingAdditionalSuggestions)}</p>}
      {suggest && !isAnswered(suggest.outcome) && <OutcomeView compact response={suggest} onRetry={suggestions.refetch}>{() => null}</OutcomeView>}
      {suggest?.outcome === 'ok' && suggest.data?.truncated && <p role="status" className="text-sm text-text-secondary">{tx(specMessages.incompleteSuggestions)}</p>}
      {emptyQueue}
    </>}
    {cards.map(c => c.row && !membershipReady(c.row) ? membershipGate(c.row, c.id) : <ReviewCard key={c.id} modelId={modelId} current={current} all={all} reload={reload} definitions={definitions} actionsReady={actions.ready} actionsPending={actionsPending} readMappings={read.fetch} onDecide={runDecision} onRefused={recordRefusal} onAlreadyDecided={onAlreadyDecided} refusalMessage={cardRefusal(c)} cardId={c.id} headingRef={element => { if (element) headings.current.set(c.id, element); else headings.current.delete(c.id); }} {...(c.row ? { row: c.row } : { suggestion: c.suggestion! })} />)}
    {queueTotal > 10 && <Pager page={page} size={10} total={queueTotal} onChange={onPage} />}
    {response && !failed && <section aria-label={tx(specMessages.reviewHistory)} className="grid gap-3">
      <h3 className="mt-3 text-sm font-semibold">{tx(specMessages.reviewHistory)}</h3>
      {historyFailures.map(({ index, response, refetch }) => <OutcomeView key={index} compact response={response} onRetry={refetch}>{() => null}</OutcomeView>)}
      {history.length === 0 && historyFailures.length === 0 && (emptyHistory?.response
        ? <OutcomeView compact response={emptyHistory.response} onRetry={emptyHistory.refetch} emptyText={tx(specMessages.noReviewHistory)}>{() => null}</OutcomeView>
        : <p className="text-sm text-text-muted">{tx(specMessages.noReviewHistory)}</p>)}
      {history.map(row => !membershipReady(row) ? membershipGate(row, row.id) : <ReviewCard key={row.id} row={row} modelId={modelId} current={current} all={all} reload={reload} definitions={definitions} actionsReady={actions.ready} actionsPending={actionsPending} readMappings={read.fetch} onDecide={runDecision} onRefused={recordRefusal} onAlreadyDecided={onAlreadyDecided} refusalMessage={rowRefusal(row)} cardId={row.id} />)}
      {historyTotal > 10 && <Pager page={historyPage} size={10} total={historyTotal} onChange={onHistoryPage} />}
    </section>}
  </section>;
}

function EmptyQueue({ event, response, onFilterClear, onPropose, onRetry }: {
  event: string | null; response: ApiResponse<unknown>; onFilterClear: () => void; onPropose: () => void; onRetry: () => void;
}) {
  const { tx } = useI18n();
  const text = tx(event ? specMessages.noProposalsForThisEvent : specMessages.noConceptProposals);
  const action = event
    ? <Button size="sm" variant="secondary" onClick={onFilterClear}>{tx(specMessages.clearFilter)}</Button>
    : <Button size="sm" variant="secondary" onClick={onPropose}>{tx(specMessages.proposeFromEvent)}</Button>;
  return response.outcome === 'empty'
    ? <OutcomeView compact response={response} onRetry={onRetry} emptyText={text} emptyAction={action}>{() => null}</OutcomeView>
    : <div role="status" className="grid justify-items-start gap-2"><p>{text}</p>{action}</div>;
}

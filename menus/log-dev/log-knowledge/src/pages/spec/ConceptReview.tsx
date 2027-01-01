import { OutcomeView } from '@ap/components';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { useI18n, useMenuFetch, useMenuQuery, usePlatform, type QueryState } from '@ap/kernel';
import { Button, StatusBadge, useFormSurface } from '@ap/ui';
import { conceptMappingsEndpoint, conceptPairPlan, SPEC_PUBLISH_PERMISSION, type ConceptMappingRow, type ConceptSuggestion, type ConceptSuggestionsResult, type ConceptProposeResult } from '../../endpoints';
import { commonMessages, specMessages } from '../../messages';
import { useSubjectPickerSpec } from '../items/useSubjectData';
import { targetBodyOf } from '../items/subjectModel';
import { canConfirm, canReject, CONCEPT_RELATION_LABEL, filterByTarget, proposedQueue, recoverConflict, reviewDraft, reviewOutcome, sortMappings, unmappedSuggestions } from './conceptModel';
import { Pager, SpecField } from './SpecControls';
import { eventsOf, eventIdentity, type Spec } from './specModel';
import { useConceptActions } from './useConceptData';
import { nearbyControl, useFocusKeeper } from '../useFocusKeeper';
import { shortId, isAnswered, isLostRead, type ApiResponse, type Text } from '@ap/contracts';

/** An `error` or `timeout` whose `OutcomeView` has no Retry: the screen offers «최신 불러오기» for that read itself. A refusal gets neither. */
const lacksRetry = ({ outcome, recovery }: ApiResponse<unknown>) => (outcome === 'error' || outcome === 'timeout') && recovery?.retryable !== true;
/** How the id of a suggestion's card starts; a stored card has its mapping's id. */
const SUGGESTION_ID = '["suggestion"';
/** Which card an element marked `data-review-card` is. The id names copied content, so it stays out of the markup; a card that left the page keeps its entry. */
const cardIds = new WeakMap<Element, string>();
const holdCardId = (id: string) => (element: Element | null) => { if (element) cardIds.set(element, id); };
/** The control inside `area` that reads again what could not be read. */
const readAgain = (area: Element) => area.querySelector<HTMLElement>('[data-review-reload]:enabled, [data-outcome-retry]');
/** A failed read of the section with its way on. */
function ReadFailure({ response, onRetry }: { response: ApiResponse<unknown>; onRetry: () => void }) {
  const { tx } = useI18n();
  return <div className="grid justify-items-start gap-2">
    <OutcomeView compact response={response} onRetry={onRetry}>{() => null}</OutcomeView>
    {lacksRetry(response) && <Button data-review-reload size="sm" variant="secondary" onClick={onRetry}>{tx(specMessages.reloadLatest)}</Button>}
  </div>;
}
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
/** `refused`: the server refused this reason once, so it also outlives paging away. */
type RejectionDraft = { open: boolean; reason: string; refused: boolean };
const emptyDraft: RejectionDraft = { open: false, reason: '', refused: false };
type CardProps = { modelId: string; current: Spec | null; all: ConceptMappingRow[]; reload: () => void; definitions: Map<string, DefinitionState>; onComplete: (id: string, action: 'confirm' | 'reject') => void; cardId: string; headingRef?: ((element: HTMLHeadingElement | null) => void) | undefined; draft: RejectionDraft; onDraft: (draft: RejectionDraft) => void; onRefusal: (message: Text) => void; checking: boolean; sectionHeading: RefObject<HTMLHeadingElement | null>; onRegisterExit?: (id: string, handler: ((proceed: () => void) => void) | null) => void } & (
  | { row: ConceptMappingRow; suggestion?: undefined }
  | { row?: undefined; suggestion: ConceptSuggestion }
);
function ReviewCard({ modelId, current, row, suggestion, all, reload, definitions, onComplete, cardId, headingRef, draft: rejection, onDraft, onRefusal, checking, sectionHeading, onRegisterExit }: CardProps) {
  const { t, tx } = useI18n(), { can } = usePlatform(), uid = useId(), actions = useConceptActions(), read = useMenuFetch(conceptMappingsEndpoint);
  const [errors, setErrors] = useState<Text[]>([]), [conflict, setConflict] = useState(false), [busy, setBusy] = useState(false);
  // A computed proposal is persisted once before review; retry never creates it twice.
  const [staged, setStaged] = useState<ConceptProposeResult | null>(null);
  const [materialized, setMaterialized] = useState<ConceptMappingRow[] | null>(null), [freshRow, setFreshRow] = useState<ConceptMappingRow | null>(null);
  const [recheck, setRecheck] = useState<{ response: ApiResponse<unknown>; recovery: boolean } | null>(null);
  const [recoveryNeeded, setRecoveryNeeded] = useState(false);
  // Set by a lost read and cleared only by a readable answer: a later read that is pending or may still pass brings no copied content back.
  const [readRefused, setReadRefused] = useState(false);
  const rejectButton = useRef<HTMLButtonElement>(null);
  const returnFocusToReject = useRef(false);
  const pending = busy || actions.pending || checking;
  const mustReloadRef = useRef(false);
  const readRefusedRef = useRef(false);
  const pendingRef = useRef(false);
  const form = useFormSurface({
    values: { reason: rejection.reason },
    dirty: rejection.open && rejection.reason.trim().length > 0,
    active: rejection.open,
    modal: false,
    leaves: 'address',
    validate: ({ reason }) => {
      const draft = reviewDraft('reject', reason);
      return draft.ok ? {} : { reason: draft.error };
    },
    onSubmit: async () => {
      if (pendingRef.current || mustReloadRef.current || readRefusedRef.current) return;
      await decide('reject');
    },
    onClose: () => {
      returnFocusToReject.current = true;
      onDraft(emptyDraft);
    },
    onRouteDiscard: () => onDraft(emptyDraft),
  });
  const requestExitRef = useRef(form.requestExit);
  useLayoutEffect(() => {
    requestExitRef.current = form.requestExit;
    mustReloadRef.current = conflict || recoveryNeeded;
    readRefusedRef.current = readRefused;
    pendingRef.current = pending;
  });
  useEffect(() => {
    if (!rejection.open && returnFocusToReject.current) {
      returnFocusToReject.current = false;
      rejectButton.current?.focus();
    }
  }, [rejection.open]);
  useLayoutEffect(() => {
    if (!form.dirty) { onRegisterExit?.(cardId, null); return; }
    onRegisterExit?.(cardId, proceed => requestExitRef.current(proceed));
    return () => onRegisterExit?.(cardId, null);
  }, [cardId, form.dirty, onRegisterExit]);
  // A control that went or stays off hands focus to the way on, before a withdrawn card falls back to the section.
  const keepFocus = useFocusKeeper(pending, (area, control) => {
    if (pending) return null;
    if (returnFocusToReject.current) { returnFocusToReject.current = false; return rejectButton.current; }
    if (readRefused) return readAgain(area) ?? sectionHeading.current;
    return (control.isConnected ? readAgain(area) ?? nearbyControl(area, control) : null) ?? area.querySelector<HTMLElement>('h4');
  });
  const active = freshRow ?? row, source = active ?? suggestion?.source;
  if (!source) return null;
  const key = source.targetKey;
  const relation = active?.relationKind ?? 'equivalent', relationLabel = CONCEPT_RELATION_LABEL[relation];
  const partners = active ? all.filter(r => r.conceptId === active.conceptId && r.modelId !== modelId) : [];
  const score = active?.similarityScore ?? suggestion?.score, basis = active?.similarityBasis ?? suggestion?.basis;
  const allowed = can(SPEC_PUBLISH_PERMISSION);
  function stop(outcome: Exclude<ReturnType<typeof reviewOutcome>, { kind: 'done' }>, fallback: Text, showRefusal: (message: Text) => void) {
    switch (outcome.kind) {
      case 'conflict': setConflict(true); return;
      case 'invalid': setErrors(Object.values(outcome.fieldErrors)); return;
      case 'failed': setErrors([fallback]); return;
      case 'refresh':
        setFreshRow(null);
        setMaterialized(null);
        showRefusal(outcome.message);
    }
  }
  function failRead(response: ApiResponse<unknown>, recovery: boolean) {
    setRecheck({ response, recovery });
    if (isLostRead(response)) { setReadRefused(true); setFreshRow(null); setMaterialized(null); }
  }
  async function decide(action: 'confirm' | 'reject') {
    const draft = reviewDraft(action, rejection.reason);
    if (!draft.ok) { setErrors([draft.error === 'required' ? specMessages.conceptRejectionReasonRequired : specMessages.conceptRejectionReasonTooLong]); return; }
    const showRefusal = (message: Text) => {
      if (action === 'reject') onDraft({ ...rejection, refused: true });
      onRefusal(message);
    };
    setBusy(true); setErrors([]); setRecheck(null);
    try {
      let reviewRows = active ? [active] : materialized;
      if (!reviewRows && suggestion) {
        let saved = staged;
        if (!saved) {
          // Resolve just the two compared targets before materializing: earlier decisions may already own a member.
          const memberships: ConceptMappingRow[] = [];
          for (const target of [suggestion.source, suggestion.candidate]) {
            for (const reviewState of OPEN_STATES) {
              for (let page = 0; ; page++) {
                const response = await read.fetch({ modelId: target.modelId, kind: suggestion.kind, reviewState, page, pageSize: TARGET_READ_PAGE_SIZE });
                if (response.outcome !== 'ok') { failRead(response, false); return; }
                if (!response.data) { setErrors([specMessages.couldNotReload]); return; }
                memberships.push(...response.data.rows.filter(r => r.targetKey === target.targetKey));
                if ((page + 1) * TARGET_READ_PAGE_SIZE >= response.data.total || !response.data.rows.length) break;
                // Past the ceiling the target's membership is unknown: refuse instead of proposing a possible duplicate.
                if (page + 1 >= TARGET_READ_MAX_PAGES) { setErrors([specMessages.couldNotReload]); return; }
              }
            }
          }
          const plan = conceptPairPlan(suggestion, memberships), first = plan.missing[0], second = plan.missing[1];
          if (!first) { reviewRows = plan.existing; setMaterialized(reviewRows); }
          else {
            const proposed = await actions.propose({ modelId: first.modelId, targetKind: suggestion.kind, target: targetBodyOf(suggestion.kind, first.targetKey), ...(plan.conceptId ? { conceptId: plan.conceptId } : { canonicalLabel: suggestion.source.name }), relationKind: relation, ...(second ? { pairWith: { modelId: second.modelId, targetKind: suggestion.kind, target: targetBodyOf(suggestion.kind, second.targetKey) } } : {}) });
            const outcome = reviewOutcome(proposed);
            if (outcome.kind !== 'done') { stop(outcome, specMessages.proposalWriteFailed, showRefusal); return; }
            if (!proposed.data) { showRefusal(specMessages.conceptResultUnknown); return; }
            const reused = plan.existing.find(r => r.reviewState === 'proposed');
            saved = { ...proposed.data, ...(reused ? { pairMappingId: reused.id } : {}) }; setStaged(saved);
          }
        }
        if (saved) {
          const loaded = await read.fetch({ conceptId: saved.conceptId, page: 0, pageSize: 200 });
          if (loaded.outcome !== 'ok' || !loaded.data) { setErrors([specMessages.proposalSavedReviewStale]); setRecoveryNeeded(true); if (isLostRead(loaded)) failRead(loaded, true); return; }
          const { mappingId, pairMappingId } = saved;
          reviewRows = loaded.data.rows.filter(r => r.id === mappingId || r.id === pairMappingId); setMaterialized(reviewRows);
        }
      }
      if (!reviewRows?.length) { setErrors([specMessages.reviewTargetNotFound]); return; }
      for (const r of reviewRows) {
        if (r.reviewState !== 'proposed') continue;
        const result = draft.reason === null ? await actions.confirm(r.id, r.version) : await actions.reject(r.id, draft.reason, r.version);
        const outcome = reviewOutcome(result);
        if (outcome.kind !== 'done') { stop(outcome, specMessages.conceptResultUnknown, showRefusal); return; }
        if (!active) { reviewRows = reviewRows.map(old => old.id === r.id ? { ...old, reviewState: action === 'confirm' ? 'confirmed' : 'rejected' } : old); setMaterialized(reviewRows); }
      }
      if (action === 'reject') form.markSaved();
      onDraft(emptyDraft);
      onComplete(cardId, action); reload();
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'AbortError')) showRefusal(specMessages.reviewResultUnknown);
    }
    finally { setBusy(false); }
  }
  async function recover() {
    setBusy(true);
    try {
      const response = await read.fetch({ ...(active ? { conceptId: active.conceptId } : staged ? { conceptId: staged.conceptId } : {}), page: 0, pageSize: 200 });
      if (!isAnswered(response.outcome)) { failRead(response, true); return; }
      setRecheck(null);
      // The section says it, because reading the list again can replace this card.
      const settle = (message: Text) => { setErrors([]); onRefusal(message); };
      const rows = response.outcome === 'empty' ? [] : response.data?.rows;
      if (!rows) { setErrors([specMessages.couldNotReload]); return; }
      // Withdrawn content comes back only with the card's own rows, still open for review. Without them the list says what is left.
      if (active) { const next = recoverConflict(active, rows); if (next.status === 'retry') setFreshRow(next.row); else { settle(specMessages.proposalAlreadyReviewedOrGone); return; } }
      else if (staged) {
        const fresh = rows.filter(r => r.id === staged.mappingId || r.id === staged.pairMappingId);
        if (fresh.length !== (staged.pairMappingId ? 2 : 1)) { settle(specMessages.missingReviewTargets); return; }
        // A card that was not withdrawn may hold its own first decision of the pair and goes on with the other.
        if (readRefused && fresh.some(r => r.reviewState !== 'proposed')) { settle(specMessages.proposalAlreadyReviewedOrGone); return; }
        setMaterialized(fresh);
      }
      // A suggestion that saved nothing has no row of its own: the list it comes from is read again.
      else { setReadRefused(false); reload(); return; }
      setReadRefused(false);
      setConflict(false); setRecoveryNeeded(false); setErrors([]);
    } catch { setErrors([specMessages.couldNotReload]); }
    finally { setBusy(false); }
  }
  const waiting = !active || active.reviewState === 'proposed';
  const mustReload = conflict || recoveryNeeded;
  // A failed re-check without its own Retry leaves this control as the way on. A refusal offers neither, except after a saved proposal:
  // that one still has to be read before it can be reviewed.
  const failure = recheck?.response, canReload = failure
    ? failure.outcome === 'error' || failure.outcome === 'timeout' ? lacksRetry(failure) && (mustReload || readRefused) : recoveryNeeded
    : mustReload || readRefused;
  // What names a card is copied content too, so a withdrawn card goes without it.
  const subject = readRefused ? null : !suggestion ? shortId(row.id) : `${key} · ${suggestion.candidate.modelName} · ${suggestion.candidate.targetKey}`;
  const cardName = [tx(specMessages.review), subject].filter(Boolean).join(' ');
  const validationErrors: Text[] = form.errors.reason === 'required'
    ? [specMessages.conceptRejectionReasonRequired]
    : form.errors.reason === 'too_long'
      ? [specMessages.conceptRejectionReasonTooLong]
      : [];
  const shownErrors = errors.length ? errors : validationErrors;
  return <article {...keepFocus} ref={holdCardId(cardId)} data-review-card="" aria-description={readRefused ? undefined : row?.id} aria-label={cardName} aria-busy={pending || undefined} className="grid gap-3 border-b border-border-subtle py-4">
    {!readRefused && <>
    <div className="flex flex-wrap items-center gap-2"><StatusBadge tone={waiting ? 'warning' : active?.reviewState === 'confirmed' ? 'success' : 'neutral'}>{waiting ? tx(specMessages.proposalAwaitingHumanReview) : active?.reviewState === 'confirmed' ? tx(specMessages.confirmed) : tx(specMessages.rejected)}</StatusBadge><h4 ref={headingRef} tabIndex={-1} className="text-lg font-semibold">{active?.conceptLabel ?? suggestion?.source.name}</h4><span className="text-sm">{tx(relationLabel)}</span>{active?.targetState === 'target_gone' && <StatusBadge tone="warning">{tx(commonMessages.targetGone)}</StatusBadge>}</div>
    <div className="grid grid-cols-2 gap-3"><Definition modelName={active?.modelName ?? all.find(r => r.modelId === modelId)?.modelName ?? tx(specMessages.currentModel)} targetKey={key} name={active?.targetName ?? suggestion?.source.name ?? null} spec={definitions.get(modelId)?.response?.data ?? current} query={definitions.get(modelId)} />
      <div className="grid gap-2">{suggestion ? <Definition modelName={suggestion.candidate.modelName} targetKey={suggestion.candidate.targetKey} name={suggestion.candidate.name} spec={definitions.get(suggestion.candidate.modelId)?.response?.data ?? null} query={definitions.get(suggestion.candidate.modelId)} /> : partners.length ? partners.map(p => <Definition key={p.id} modelName={p.modelName} targetKey={p.targetKey} name={p.targetName} spec={definitions.get(p.modelId)?.response?.data ?? null} query={definitions.get(p.modelId)} />) : <p className="bg-surface-sunken p-3 text-sm text-text-secondary">{tx(specMessages.noTargetFromAnotherModelYet)}</p>}</div>
    </div>
    <p className="text-xs text-text-secondary">{score != null ? basis?.name_trgm === 1
      ? tx(specMessages.matchingNameSuggestion(Math.round(score * 100)))
      : tx(specMessages.similarNameSuggestion(Math.round(score * 100)))
      : tx(specMessages.humanProposalExplanation)}{basis?.field_overlap != null && ` · ${tx(specMessages.fieldOverlap)} ${Math.round(basis.field_overlap * 100)}%`}</p>
    {active?.rejectReason && <p className="text-sm">{active.rejectReason}</p>}
    </>}
    <div role="alert" aria-live="assertive" className={mustReload || canReload ? 'flex flex-wrap items-center gap-2 text-sm text-text-warning-label' : 'sr-only'}><span>{conflict ? tx(specMessages.conceptWriteConflict) : ''}</span>{canReload && <Button data-review-reload size="sm" variant="secondary" disabled={pending} onClick={() => void recover()}>{tx(specMessages.reloadLatest)}</Button>}</div>
    {recheck && <OutcomeView compact response={recheck.response} onRetry={() => {
      if (pending) return;
      if (recheck.recovery) void recover();
      else { setRecheck(null); reload(); }
    }}>{() => null}</OutcomeView>}
    <p role="alert" aria-live="assertive" className={shownErrors.length ? 'text-sm text-text-danger-label' : 'sr-only'}>{shownErrors.map(tx).join(' ')}</p>
    {waiting && allowed && <><div className="flex gap-2">{!readRefused && (!active || canConfirm(active)) && <Button size="sm" variant="secondary" disabled={pending || mustReload || !actions.ready} onClick={() => void decide('confirm')}>{tx(specMessages.confirmRelation(relationLabel))}</Button>}{!readRefused && (!active || canReject(active)) && <Button ref={rejectButton} size="sm" variant="secondary" disabled={pending || mustReload || !actions.ready} onClick={() => onDraft({ ...rejection, open: true })}>{tx(specMessages.reject)}</Button>}</div>
      {rejection.open && <form {...form.formProps} className="grid gap-2"><SpecField id={`${uid}-reason`} label={tx(specMessages.rejectionReason)} value={rejection.reason} onChange={reason => { onDraft({ ...rejection, reason }); form.clearError('reason'); }} required requiredText={t('requiredMark')} multiline disabled={pending} /><div className="flex gap-2"><Button type="submit" size="sm" variant="secondary" disabled={pending || mustReload || readRefused}>{tx(specMessages.rejectProposal)}</Button><Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => form.requestExit()}>{t('cancel')}</Button></div></form>}
      {form.confirmation}
    </>}
  </article>;
}
export function ConceptReview({ modelId, current, mappings, suggestions, reload, historyQueries, page, onPage, historyPage, onHistoryPage }: { modelId: string; current: Spec | null; mappings: QueryState<{ rows: ConceptMappingRow[]; total: number }>; suggestions: QueryState<ConceptSuggestionsResult>; reload: () => void; historyQueries: QueryState<{ rows: ConceptMappingRow[]; total: number }>[]; page: number; onPage: (page: number) => void; historyPage: number; onHistoryPage: (page: number) => void }) {
  const { tx } = useI18n(), { pageParam, setPage, user } = usePlatform();
  const [members, setMembers] = useState<Map<string, Membership>>(new Map());
  const onMembers = useCallback((id: string, next: Membership) => setMembers(old => { const prev = old.get(id); return prev && prev.rows === next.rows && prev.response === next.response && prev.refetch === next.refetch ? old : new Map(old).set(id, next); }), []);
  const [definitions, setDefinitions] = useState<Map<string, DefinitionState>>(new Map());
  const onLoad = useCallback((id: string, query: DefinitionState) => setDefinitions(old => old.get(id)?.response === query.response && old.get(id)?.refetch === query.refetch ? old : new Map(old).set(id, query)), []);
  const [message, setMessage] = useState<Text | null>(null);
  // The only holder of what a person types into a rejection form, so it outlives a card that a lost read takes away.
  const [drafts, setDrafts] = useState(new Map<string, RejectionDraft>());
  const exitHandlers = useRef(new Map<string, (proceed: () => void) => void>());
  const onRegisterExit = useCallback((id: string, handler: ((proceed: () => void) => void) | null) => {
    if (handler) exitHandlers.current.set(id, handler);
    else exitHandlers.current.delete(id);
  }, []);
  const guardExit = (proceed: () => void) => {
    const ask = exitHandlers.current.values().next().value;
    if (ask) ask(proceed);
    else proceed();
  };
  const dropUnrefusedDrafts = () => setDrafts(previous => new Map([...previous].filter(([, draft]) => draft.refused)));
  const turnPage = (next: number) => guardExit(() => { dropUnrefusedDrafts(); onPage(next); });
  const turnHistoryPage = (next: number) => guardExit(() => { dropUnrefusedDrafts(); onHistoryPage(next); });
  const onRefusal = (reason: Text) => { setMessage(reason); reload(); };
  const checking = mappings.status !== 'done' || responseIsUnverified(mappings.response);
  const draftProps = (id: string) => {
    const binding = JSON.stringify([user.id, modelId, id]);
    return { draft: drafts.get(binding) ?? emptyDraft, onDraft: (draft: RejectionDraft) => setDrafts(previous => {
      const next = new Map(previous);
      if (draft === emptyDraft) next.delete(binding);
      else next.set(binding, draft);
      return next;
    }) };
  };
  const headings = useRef(new Map<string, HTMLHeadingElement>()), sectionHeading = useRef<HTMLHeadingElement>(null), listFailure = useRef<HTMLDivElement>(null), suggestFailure = useRef<HTMLDivElement>(null), focusAfter = useRef<{ id: string; index: number } | null>(null);
  const event = pageParam('event'), response = mappings.response, suggest = suggestions.response;
  // Keep card instances while refreshing so conflict recovery and focus survive reads that may still pass. A lost read empties
  // `kept`, so no later pending or failed read brings the earlier rows back.
  const [kept, setKept] = useState<ConceptMappingRow[]>([]);
  const live = response?.outcome === 'ok' ? response.data?.rows : undefined;
  const canKeep = !response || ((response.outcome === 'error' || response.outcome === 'timeout') && !isLostRead(response));
  const prior = canKeep ? kept : [];
  if (live && live !== kept) setKept(live);
  else if (!live && !canKeep && kept.length) setKept([]);
  const visible = (rows: ConceptMappingRow[], index: number) => rows.slice((index % 2) * 10, (index % 2 + 1) * 10);
  const own = filterByTarget((live ?? prior).filter(r => r.modelId === modelId), event), queue = visible(proposedQueue(own), page);
  const history = sortMappings([...new Map([...historyQueries.flatMap((q, index) => visible(sortMappings(filterByTarget((q.response?.outcome === 'ok' ? q.response.data?.rows ?? [] : []).filter(r => r.modelId === modelId && r.reviewState === (index === 0 ? 'confirmed' : 'rejected')), event)), historyPage)), ...queue.filter(r => r.targetState === 'target_gone')].map(r => [r.id, r])).values()]);
  const conceptIds = [...new Set([...queue, ...history].map(r => r.conceptId))];
  const all = [...new Map([...conceptIds.flatMap(id => members.get(id)?.rows ?? []), ...(live ?? prior), ...history].map(r => [r.id, r])).values()];
  const computed = unmappedSuggestions(all, suggest?.outcome === 'ok' ? suggest.data?.rows ?? [] : []).filter(s => !event || s.source.targetKey === event).slice((page % 2) * 10, (page % 2 + 1) * 10);
  const cards = [
    ...queue.filter(r => r.targetState !== 'target_gone').map(row => ({ id: row.id, row, suggestion: undefined })),
    ...computed.map(suggestion => {
      const { kind, source, candidate } = suggestion;
      const id = JSON.stringify(['suggestion', kind, source.modelId, source.targetKey, candidate.modelId, candidate.targetKey]);
      return { id, row: undefined, suggestion };
    }),
  ];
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
      ? <div key={key} ref={holdCardId(key)} data-review-card=""><ReadFailure response={membership.response} onRetry={membership.refetch} /></div>
      : <p key={key} role="status">{tx(specMessages.loadingDefinition)}</p>;
  };
  const historyFailures = historyQueries.flatMap((q, index) => q.response && !isAnswered(q.response.outcome)
    ? [{ index, response: q.response, refetch: q.refetch }] : []);
  const emptyHistory = historyQueries.every(q => q.response?.outcome === 'empty') ? historyQueries[0] : undefined;
  const modelIds = [...new Set([...queue, ...history].flatMap(r => [r.modelId, ...all.filter(p => p.conceptId === r.conceptId).map(p => p.modelId)]).concat(computed.flatMap(s => [s.source.modelId, s.candidate.modelId])))].filter(id => id !== modelId || !!current && 'effective' in current && current.effective);
  const onComplete = (id: string, action: 'confirm' | 'reject') => {
    focusAfter.current = { id, index: cards.findIndex(c => c.id === id) };
    setMessage(action === 'confirm' ? specMessages.proposalConfirmed : specMessages.proposalRejected);
  };
  useEffect(() => {
    const pending = focusAfter.current;
    if (!pending || cards.some(c => c.id === pending.id)) return;
    const next = cards[Math.min(Math.max(0, pending.index), cards.length - 1)];
    (next ? headings.current.get(next.id) : null)?.focus();
    if (!next || !headings.current.has(next.id)) sectionHeading.current?.focus();
    focusAfter.current = null;
  });
  // A card can leave with its list or its concept's members while it holds focus. After a completed decision the effect above moves focus.
  const keepFocus = useFocusKeeper(mappings.status !== 'done', (area, control) => {
    if (focusAfter.current) return null;
    if (control.isConnected) return nearbyControl(area, control) ?? sectionHeading.current;
    const left = control.closest('[data-review-card]'), id = left ? cardIds.get(left) : undefined;
    const place = [...area.querySelectorAll('[data-review-card]')].find(card => cardIds.get(card) === id)
      ?? listFailure.current ?? (id?.startsWith(SUGGESTION_ID) ? suggestFailure.current : null);
    return (place && readAgain(place)) ?? sectionHeading.current;
  });
  const clearFilter = () => guardExit(() => { dropUnrefusedDrafts(); onPage(0); onHistoryPage(0); setPage({ event: null }); sectionHeading.current?.focus(); });
  const eventName = current ? eventsOf(current).find(e => eventIdentity(e) === event)?.name : null;
  const failed = response && !isAnswered(response.outcome);
  const emptyQueue = response && !failed && suggest && isAnswered(suggest.outcome) && cards.length === 0
    ? <EmptyQueue event={event} response={response.outcome === 'empty' ? response : suggest} onFilterClear={clearFilter}
      onPropose={() => setPage({ tab: 'spec', event: null, drawer: null, change: null }, { focus: 'page' })} onRetry={response.outcome === 'empty' ? mappings.refetch : suggestions.refetch} />
    : null;
  return <section {...keepFocus} aria-label={tx(specMessages.conceptReview)} className="grid gap-3">
    {conceptIds.map(id => <MembershipLoader key={id} conceptId={id} onLoad={onMembers} />)}
    {modelIds.map(id => <DefinitionLoader key={id} modelId={id} onLoad={onLoad} />)}
    <p role="status" aria-live="polite" aria-label={tx(specMessages.reviewResult)} className={message ? 'text-sm' : 'sr-only'}>{message && tx(message)}</p>
    <h2 ref={sectionHeading} tabIndex={-1} className="t-section-title">{tx(specMessages.conceptReview)}</h2><p className="text-sm">{tx(specMessages.conceptReviewExplanation)}</p>
    {event && <div className="flex items-center gap-2 text-sm"><StatusBadge tone="info">{tx(specMessages.event)} · {eventName ?? tx(specMessages.eventAbsentFromSpec)}</StatusBadge><Button size="icon-sm" variant="ghost" aria-label={tx(specMessages.clearFilter)} onClick={clearFilter}>×</Button></div>}
    {!response && <p role="status">{tx(specMessages.loadingConceptProposals)}</p>}
    {failed && <div ref={listFailure}><ReadFailure response={response} onRetry={mappings.refetch} /></div>}
    {response && !failed && <>
      {!suggest && <p role="status">{tx(specMessages.loadingAdditionalSuggestions)}</p>}
      {suggest && !isAnswered(suggest.outcome) && <div ref={suggestFailure}><ReadFailure response={suggest} onRetry={suggestions.refetch} /></div>}
      {suggest?.outcome === 'ok' && suggest.data?.truncated && <p role="status" className="text-sm text-text-secondary">{tx(specMessages.incompleteSuggestions)}</p>}
      {emptyQueue}
    </>}
    {cards.map(({ id, ...target }) => target.row && !membershipReady(target.row) ? membershipGate(target.row, id) :
      <ReviewCard key={id} modelId={modelId} current={current} all={all} reload={reload} definitions={definitions} onComplete={onComplete} cardId={id}
        headingRef={element => { if (element) headings.current.set(id, element); else headings.current.delete(id); }}
        onRefusal={onRefusal} checking={checking || (!!target.suggestion && suggestions.status !== 'done')} sectionHeading={sectionHeading} onRegisterExit={onRegisterExit} {...draftProps(id)} {...target} />)}
    {queueTotal > 10 && <Pager page={page} size={10} total={queueTotal} onChange={turnPage} />}
    {response && !failed && <section aria-label={tx(specMessages.reviewHistory)} className="grid gap-3">
      <h3 className="mt-3 text-sm font-semibold">{tx(specMessages.reviewHistory)}</h3>
      {historyFailures.map(({ index, response, refetch }) => <ReadFailure key={index} response={response} onRetry={refetch} />)}
      {history.length === 0 && historyFailures.length === 0 && (emptyHistory?.response
        ? <OutcomeView compact response={emptyHistory.response} onRetry={emptyHistory.refetch} emptyText={tx(specMessages.noReviewHistory)}>{() => null}</OutcomeView>
        : <p className="text-sm text-text-muted">{tx(specMessages.noReviewHistory)}</p>)}
      {history.map(row => !membershipReady(row) ? membershipGate(row, row.id) : <ReviewCard key={row.id} row={row} modelId={modelId} current={current} all={all} reload={reload} definitions={definitions} onComplete={onComplete} cardId={row.id} onRefusal={onRefusal} checking={checking} sectionHeading={sectionHeading} onRegisterExit={onRegisterExit} {...draftProps(row.id)} />)}
      {historyTotal > 10 && <Pager page={historyPage} size={10} total={historyTotal} onChange={turnHistoryPage} />}
    </section>}
  </section>;
}

function responseIsUnverified(response: ApiResponse<unknown> | null): boolean {
  return !response || !isAnswered(response.outcome);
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

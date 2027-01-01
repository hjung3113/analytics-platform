import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Inbox, Loader2 } from 'lucide-react';
import { formatListTime, formatSummaryTime, PeopleNamesScope, PlatformLink, useI18n, useMenuFetch, useMenuQuery, usePlatform, usePlatformQuery, useQueryContext, useUnsavedGuard, type PageProps } from '@ap/kernel';
import { ActorName, OutcomeView, PageKeyWarning, PlatformPage, QueryView, ReturnLink, StateMessage, usePageKeyRules } from '@ap/components';
import { Button, Checkbox, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, FieldList, FieldRow, StatusBadge, Tabs, TabsContent, TabsList, TabsTrigger } from '@ap/ui';
import { isUuid, conceptMappingsEndpoint, conceptSuggestionsEndpoint, modelProfileEndpoint, modelSpecEndpoint, modelSpecRevisionsEndpoint, softwareVersionsEndpoint, specChangesEndpoint, SPEC_PUBLISH_PERMISSION, type SoftwareRow, type SpecChangeRow } from '../../endpoints';
import { catalogMessages, commonMessages, modelsMessages, specMessages } from '../../messages';
import { Pager, SpecSelect } from './SpecControls';
import { ChangeMark, ConnectedChanges, EventDrawer, SpecBody } from './SpecViews';
import { ConceptReview } from './ConceptReview';
import { useConceptMappings, useConceptSuggestions } from './useConceptData';
import { countsByTarget, proposedQueue, unmappedSuggestions } from './conceptModel';
import { DraftEditor } from './DraftDrawer';
import { ChangeDrawer } from './ChangeDrawer';
import { ChangeComparison } from './ChangeComparison';
import { SpecCoverageBadge } from './SpecCoverageBadge';
import { shortId, isAnswered, type ApiResponse } from '@ap/contracts';
import { nearbyControl, pageHeading, useFocusKeeper } from '../useFocusKeeper';
const TABS = ['spec', 'changes', 'history', 'concept'], DRAWERS = ['event', 'draft', 'add', 'retire', 'confirm'];
const RULES = [
  { key: 'event', label: specMessages.eventKind, valid: (v: string) => v.length > 0 && v.length <= 4096 && !/[\u0000-\u001f]/u.test(v) },
  { key: 'software', label: commonMessages.swVersion, valid: (v: string) => isUuid(v) },
  { key: 'tab', label: catalogMessages.keyTab, valid: (v: string) => TABS.includes(v) },
  { key: 'drawer', label: commonMessages.drawer, valid: (v: string) => DRAWERS.includes(v) },
  { key: 'revision', label: specMessages.revision, valid: (v: string) => isUuid(v) },
  { key: 'review', label: specMessages.reviewFilter, valid: (v: string) => v === 'needed' },
  { key: 'change', label: specMessages.target, valid: (v: string) => v.length > 0 && v.length <= 4096 && !/[\u0000-\u001f]/u.test(v) },
];
/** The screen collects pages before ordering by SW release_order; the server orders each read by creation time. */
function useChanges(modelId: string, softwareId: string | null, review: boolean, epoch: number, enabled: boolean) {
  const read = useMenuFetch(specChangesEndpoint);
  const run = async (signal: AbortSignal) => {
    const rows: SpecChangeRow[] = [];
    for (let page = 0; ; page++) {
      const response = await read.fetch({ modelId, ...(softwareId ? { softwareId } : {}), ...(review ? { needsRevalidation: true } : {}), status: 'all', page, pageSize: 200 }, signal);
      if (response.outcome !== 'ok' || !response.data) return response;
      rows.push(...response.data.rows);
      if (rows.length >= response.data.total || response.data.rows.length === 0) return { ...response, data: { rows, total: response.data.total } };
    }
  };
  return usePlatformQuery(run, { pageInputs: [modelId, softwareId, review, epoch], enabled });
}
function ChangeList({ rows, software, canWrite, navigate }: { rows: SpecChangeRow[]; software: SoftwareRow[]; canWrite: boolean; navigate: (patch: Record<string, string | string[] | null>) => void }) {
  const { tx } = useI18n();
  const order = (id: string) => software.find(s => s.id === id)?.releaseOrder ?? Infinity;
  const sorted = [...rows].sort((a, b) => order(a.softwareId) - order(b.softwareId) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  // Each author's first name is the tab stop to the id; repeats point at it (one stop per person).
  return <section aria-label={tx(specMessages.changesBySoftwareOrder)} className="grid gap-3">
    {sorted.length === 0 && <p role="status" className="text-sm text-text-muted">{tx(specMessages.noMatchingChanges)}</p>}
    {sorted.map(c => <article key={c.id} className="grid gap-2 rounded-md border border-border-subtle bg-surface-card p-3">
      <div className="flex min-h-8 flex-wrap items-center gap-2 text-sm"><span>{c.softwareLabel}{tx(specMessages.onward)}{c.endsBeforeLabel && ` · ${c.endsBeforeLabel}${tx(specMessages.excluded)}`} [{c.softwareLabel}, {c.endsBeforeLabel ?? '∞'})</span><ChangeMark kind={c.changeKind} />{c.needsRevalidation && <StatusBadge tone="warning">{tx(specMessages.needsRevalidation)}</StatusBadge>}{c.retiredAt && <StatusBadge tone="neutral">{tx(specMessages.retired)}</StatusBadge>}</div>
      <ChangeComparison row={c} /><p className="text-xs text-text-muted">{formatListTime(c.createdAt)} · <ActorName id={c.createdBy} /></p>
      {c.retiredByChangeId && (canWrite
        ? <Button size="sm" variant="link" title={c.retiredByChangeId} onClick={() => navigate({ change: c.retiredByChangeId, drawer: 'retire' })}>{tx(specMessages.replacementRecord)}: {shortId(c.retiredByChangeId)}</Button>
        : <p className="text-sm" title={c.retiredByChangeId}>{tx(specMessages.replacementRecord)}: {shortId(c.retiredByChangeId)}</p>)}
      {canWrite && !c.retiredAt && <div className="flex gap-2"><Button size="sm" variant="secondary" onClick={() => navigate({ drawer: 'retire', change: c.id })}>{tx(specMessages.retireOrReplace)}</Button>{c.needsRevalidation && <Button size="sm" variant="secondary" onClick={() => navigate({ drawer: 'confirm', change: c.id })}>{tx(specMessages.confirmReview)}</Button>}</div>}
    </article>)}
  </section>;
}

/** Owner-confirmed variant A: one hidden detail route, with the timeline in a tab. One people lookup serves the whole screen (#3852). */
export default function SpecScreen(props: PageProps) {
  return <PeopleNamesScope><SpecPage {...props} /></PeopleNamesScope>;
}

function SpecPage({ params }: PageProps) {
  const { t, tx, lang } = useI18n(), { can, pageParam, setPage, linkTo } = usePlatform();
  const modelId = params.modelId ?? '', softwareId = pageParam('software'), tab = pageParam('tab') ?? 'spec', drawer = pageParam('drawer'), change = pageParam('change'), revision = pageParam('revision');
  const keys = usePageKeyRules(RULES), enabled = isUuid(modelId) && !keys.invalid;
  const [epoch, setEpoch] = useState(0), [conceptEpoch, setConceptEpoch] = useState(0), [revisionPage, setRevisionPage] = useState(0);
  const [conceptPage, setConceptPage] = useState(0), [conceptHistoryPage, setConceptHistoryPage] = useState(0);
  // Dirty editing is guarded twice, once each: the kernel guard (#1388, `leaves: 'address'`) asks for Back/Forward, shell menu moves and deep links, which
  // also change only the drawer/tab keys of this address; the in-menu dialog below asks for the screen's own drawer-replacing moves (fix C5). An in-menu
  // move is written only after the editor is clean (queued patch + effect), so the kernel never asks a second time for a move already confirmed here.
  type QueuedPageWrite = { patch: Record<string, string | string[] | null>; options?: Parameters<typeof setPage>[1] | (() => Parameters<typeof setPage>[1]) };
  const [dirty, setDirty] = useState(false), [leavePatch, setLeavePatch] = useState<{ patch: Record<string, string | string[] | null>; options?: Parameters<typeof setPage>[1] } | null>(null), [queued, setQueued] = useState<QueuedPageWrite | null>(null);
  const draftOwnsFocus = useRef<() => boolean>(() => false);
  // A confirmed discard remounts the drawers (their keys carry this) so a retained editor shows the saved state, not the discarded input, and reports clean.
  const [discardEpoch, setDiscardEpoch] = useState(0);
  const discard = () => { setDirty(false); setDiscardEpoch(n => n + 1); };
  const onDirtyChange = useCallback((value: boolean) => setDirty(value), []);
  useUnsavedGuard(dirty, { leaves: 'address', message: tx(specMessages.yourSpecificationEditsAreNotSaved), onDiscard: discard });
  useEffect(() => { if (queued && !dirty) { setQueued(null); setPage(queued.patch, typeof queued.options === 'function' ? queued.options() : queued.options); } }, [queued, dirty, setPage]);
  const writePage = (patch: Record<string, string | string[] | null>, options?: QueuedPageWrite['options']) => { setDirty(false); setQueued({ patch, options }); };
  // A move that rewrites the address to what it already is (re-selecting the open draft) leaves nothing, so it neither asks nor discards.
  const navigate = (patch: Record<string, string | string[] | null>, options?: Parameters<typeof setPage>[1]) => {
    if (Object.entries(patch).every(([key, value]) => (typeof value === 'string' ? pageParam(key) === value : value === null && pageParam(key) == null))) return;
    if (dirty) setLeavePatch({ patch, options }); else setPage(patch, options);
  };
  const discardAndLeave = () => { const pending = leavePatch; setLeavePatch(null); discard(); if (pending) writePage(pending.patch, pending.options); };
  const profile = useMenuQuery(modelProfileEndpoint, { modelId }, enabled);
  const model = profile.response?.outcome === 'ok' ? profile.response.data?.model : null;
  const modelLabel = model ? `${model.name} · ${model.code} · ${model.vendor.name}` : modelId;
  const spec = useMenuQuery(modelSpecEndpoint, { modelId, ...(softwareId ? { softwareId } : {}) }, enabled);
  const swQuery = useMenuQuery(softwareVersionsEndpoint, { q: null, page: 0, pageSize: 200, sorting: [{ id: 'releaseOrder', desc: false }], filters: [{ id: 'modelId', op: 'in', value: [modelId] }] }, enabled);
  const swMore = useMenuFetch(softwareVersionsEndpoint);
  const swAll = usePlatformQuery(async signal => {
    const rows: SoftwareRow[] = [];
    for (let page = 0; ; page++) {
      const response = await swMore.fetch({ q: null, page, pageSize: 200, sorting: [{ id: 'releaseOrder', desc: false }], filters: [{ id: 'modelId', op: 'in', value: [modelId] }] }, signal);
      if (response.outcome !== 'ok' || !response.data) return response;
      rows.push(...response.data.rows);
      if (rows.length >= response.data.total || !response.data.rows.length) return { ...response, data: { rows, total: response.data.total } };
    }
  }, { pageInputs: [modelId, epoch], enabled: enabled && (swQuery.response?.outcome === 'ok' && (swQuery.response.data?.total ?? 0) > 200) });
  const swState = swQuery.response?.outcome === 'ok' && (swQuery.response.data?.total ?? 0) > 200 ? swAll : swQuery;
  const swData = swState.response?.outcome === 'ok' ? swState.response.data : null;
  const software = swData?.rows ?? [], canWrite = can(SPEC_PUBLISH_PERMISSION);
  const history = useMenuQuery(modelSpecRevisionsEndpoint, { modelId, page: revisionPage, pageSize: 50 }, enabled);
  const changes = useChanges(modelId, softwareId, pageParam('review') === 'needed', epoch, enabled);
  const eventKey = pageParam('event') ?? change ?? '', eventOpen = drawer === 'event' || (!!pageParam('event') && tab === 'spec');
  const eventChanges = useChanges(modelId, softwareId, false, epoch, enabled && eventOpen);
  // A direct change link must resolve even when the visible SW/filter excludes it.
  const allChanges = useChanges(modelId, null, false, epoch, enabled && !!change && ['retire', 'confirm'].includes(drawer ?? ''));
  const changeRow = allChanges.response?.outcome === 'ok' ? allChanges.response.data?.rows.find(c => c.id === change) : undefined;
  // Each bounded server page supplies two ten-card pages; advancing within it needs no extra read.
  const mappings = useConceptMappings({ modelId, reviewState: 'proposed', page: Math.floor(conceptPage / 2), pageSize: 20 }, enabled && tab === 'concept', conceptEpoch);
  const confirmed = useConceptMappings({ modelId, reviewState: 'confirmed', page: Math.floor(conceptHistoryPage / 2), pageSize: 20 }, enabled && tab === 'concept', conceptEpoch);
  const rejected = useConceptMappings({ modelId, reviewState: 'rejected', page: Math.floor(conceptHistoryPage / 2), pageSize: 20 }, enabled && tab === 'concept', conceptEpoch);
  const suggestions = useConceptSuggestions(modelId, undefined, enabled && tab === 'concept', conceptEpoch, Math.floor(conceptPage / 2));
  // Counts outside the active review are bounded. The API cannot count deduplicated pairs or exclude gone
  // targets, so only complete one-row samples (without computed pairs) or a proven empty result yield a number.
  const mappingCount = useMenuQuery(conceptMappingsEndpoint, { modelId, reviewState: 'proposed', page: 0, pageSize: 1 }, enabled && tab !== 'concept');
  const suggestionCount = useMenuQuery(conceptSuggestionsEndpoint, { modelId, page: 0, pageSize: 1 }, enabled && tab !== 'concept');
  const boundedCount = useMemo(() => {
    const m = mappingCount.response, s = suggestionCount.response;
    if (m?.outcome !== 'ok' || s?.outcome !== 'ok' || !m.data || !s.data || s.data.total !== 0 || m.data.total > m.data.rows.length) return null;
    return proposedQueue(m.data.rows).filter(r => r.targetState !== 'target_gone').length;
  }, [mappingCount.response, suggestionCount.response]);
  const mappingRows = useMemo(() => mappings.response?.outcome === 'ok' ? mappings.response.data?.rows ?? [] : [], [mappings.response]);
  const ownMappings = useMemo(() => mappingRows.filter(r => r.modelId === modelId), [mappingRows, modelId]);
  const computed = useMemo(() => unmappedSuggestions(mappingRows, suggestions.response?.outcome === 'ok' ? suggestions.response.data?.rows ?? [] : []), [mappingRows, suggestions.response]);
  const conceptCounts = useMemo(() => {
    const counts = countsByTarget(ownMappings);
    for (const proposal of computed) {
      const count = counts.get(proposal.source.targetKey) ?? { proposed: 0, confirmed: 0, rejected: 0, total: 0 };
      counts.set(proposal.source.targetKey, { ...count, proposed: count.proposed + 1, total: count.total + 1 });
    }
    return counts;
  }, [ownMappings, computed]);
  const conceptReady = mappings.response?.outcome === 'ok' && suggestions.response?.outcome === 'ok' && mappings.response.data?.total === mappingRows.length && suggestions.response.data?.total === computed.length;
  const pendingCount = useMemo(() => conceptReady ? proposedQueue(ownMappings).filter(r => r.targetState !== 'target_gone').length + computed.length : tab !== 'concept' ? boundedCount ?? '–' : '–', [conceptReady, ownMappings, computed, boundedCount, tab]);
  const conceptTabLabel = tx(specMessages.conceptTab(pendingCount));
  const reloadConcepts = () => { setConceptEpoch(value => value + 1); mappingCount.refetch(); suggestionCount.refetch(); };
  const current = spec.response?.outcome === 'ok' ? spec.response.data : null;
  const editingDraft = drawer === 'draft' && canWrite && enabled;
  // The Event table reloads when a projection response ARRIVES (accepted by the query), never when a write closes the
  // drawer: the query keeps the previous response until the refetch answers, so the close moment still holds old rows.
  const [projection, setProjection] = useState(spec.response), [freshness, setFreshness] = useState(0);
  if (spec.response !== projection) { setProjection(spec.response); setFreshness(value => value + 1); }
  const revisionData = history.response?.outcome === 'ok' ? history.response.data : null;
  // The history's rows (the same answer the tab draws): each publisher's first name is the tab stop to the id.
  // The add form opens over a readable specification and then stays: a conflict re-reads that specification, and a failed answer must not take the
  // user's typed change with it (#3930). It stays for this model, software and Scope only.
  const { scopeId } = useQueryContext(), addKey = JSON.stringify([modelId, softwareId, scopeId]);
  const addAsked = drawer === 'add' && canWrite, [addOpenFor, setAddOpenFor] = useState<string | null>(null);
  if (!addAsked) { if (addOpenFor !== null) setAddOpenFor(null); }
  else if (current && addOpenFor !== addKey) setAddOpenFor(addKey);
  const addOpen = enabled && addAsked && addOpenFor === addKey;
  const [drawerFailure, setDrawerFailure] = useState<ApiResponse<unknown> | null>(null);
  const openDraft = () => navigate({ drawer: 'draft', change: null, revision: revisionData?.rows.find(r => r.state === 'draft')?.id ?? null }, { focus: 'page' });
  const close = () => { writePage({ event: null, drawer: null, change: null, revision: null }, editingDraft ? () => (draftOwnsFocus.current() ? { focus: 'page' } : undefined) : undefined); setEpoch(v => v + 1); spec.refetch(); history.refetch(); };
  const tabsList = <TabsList aria-label={tx(specMessages.modelSpecificationTabs)}><TabsTrigger value="spec">{tx(modelsMessages.spec)}</TabsTrigger><TabsTrigger value="changes">{tx(specMessages.changes)}</TabsTrigger><TabsTrigger value="concept" aria-label={conceptTabLabel}><span className="inline-block min-w-40 tabular">{conceptTabLabel}</span></TabsTrigger><TabsTrigger value="history">{tx(specMessages.revisionHistory)}</TabsTrigger></TabsList>;
  // Retry leaves with the failure it was pressed for; the heading stays. A control that stays off hands focus to one beside it.
  const keepFocus = useFocusKeeper(spec.status !== 'done', (area, control) => (control.isConnected ? nearbyControl(area, control) : null) ?? (spec.response && !isAnswered(spec.response.outcome) && spec.response !== drawerFailure ? area.querySelector<HTMLElement>('[data-outcome-retry]') : null) ?? pageHeading(area));
  let content;
  if (!enabled) content = <StateMessage icon={<AlertTriangle aria-hidden />} title={tx(specMessages.checkTheModelUrl)} />;
  else if (editingDraft) content = <Tabs value="spec" onValueChange={value => navigate({ tab: value, event: null, drawer: null, change: null, revision: null })}>
    {tabsList}<TabsContent value="spec"><DraftEditor key={`draft:${discardEpoch}`} modelLabel={modelLabel} modelId={modelId} revisionId={revision} onClose={close} onDirtyChange={onDirtyChange} ownsFocusRef={draftOwnsFocus} /></TabsContent>
  </Tabs>;
  else if (!spec.response) content = <StateMessage icon={<Loader2 aria-hidden />} title={tx(specMessages.loadingSpecification)} />;
  else if (!isAnswered(spec.response.outcome)) {
    content = <OutcomeView response={spec.response} onRetry={spec.refetch}>{() => null}</OutcomeView>;
    // The open add form shows and announces this same answer, with its Retry; the page behind keeps its look only.
    if (spec.response === drawerFailure) content = <div inert>{content}</div>;
  }
  else content = <Tabs value={tab} onValueChange={value => navigate({ tab: value, event: null, drawer: null, change: null, revision: null })}>
    {tabsList}
    {tab !== 'changes' && changes.response && changes.response.outcome !== 'ok' &&
      <QueryView query={changes} widgetName={tx(specMessages.changes)} emptyText={tx(specMessages.noMatchingChanges)} compact>{() => null}</QueryView>}
    {tab !== 'history' && history.response && history.response.outcome !== 'ok' &&
      <QueryView query={history} widgetName={tx(specMessages.revisionHistory)} emptyText={tx(specMessages.noSpecRevisions)} compact>{() => null}</QueryView>}
    {tab !== 'concept' && mappingCount.response && mappingCount.response.outcome !== 'ok' &&
      <QueryView query={mappingCount} widgetName={tx(specMessages.conceptReview)} emptyText={tx(specMessages.noProposedMappings)} compact>{() => null}</QueryView>}
    {tab !== 'concept' && suggestionCount.response && suggestionCount.response.outcome !== 'ok' &&
      <QueryView query={suggestionCount} widgetName={tx(specMessages.conceptReview)} emptyText={tx(specMessages.noAdditionalSuggestions)} compact>{() => null}</QueryView>}
    <TabsContent value="spec">{spec.response.outcome === 'empty'
      ? <OutcomeView response={spec.response} onRetry={spec.refetch} emptyText={tx(specMessages.noReleasedModelSpecification)} emptyAction={canWrite && <Button onClick={openDraft}>{tx(specMessages.createFirstSpecification)}</Button>}>{() => null}</OutcomeView>
      : current ? <SpecBody spec={current} modelId={modelId} freshness={freshness} onOpenEvent={id => navigate({ drawer: 'event', event: id, change: null })} conceptCounts={conceptReady ? conceptCounts : undefined} /> : <StateMessage icon={<Inbox aria-hidden />} title={tx(specMessages.noReleasedModelSpecification)} body={tx(specMessages.firstSpecExplanation)} action={canWrite && <Button onClick={openDraft}>{tx(specMessages.createFirstSpecification)}</Button>} />}</TabsContent>
    <TabsContent value="concept"><ConceptReview modelId={modelId} current={current} mappings={mappings} suggestions={suggestions} reload={reloadConcepts} historyQueries={[confirmed, rejected]} page={conceptPage} onPage={setConceptPage} historyPage={conceptHistoryPage} onHistoryPage={setConceptHistoryPage} /></TabsContent>
    <TabsContent value="changes"><div className="grid gap-3"><div className="flex flex-wrap items-center justify-between gap-3"><label className="flex items-center gap-2 text-sm"><Checkbox checked={pageParam('review') === 'needed'} onCheckedChange={value => setPage({ review: value === true ? 'needed' : null })} />{tx(specMessages.revalidationOnly)}</label>{canWrite && current && <Button size="sm" onClick={() => navigate({ drawer: 'add', change: null })}>{tx(specMessages.addChange)}</Button>}</div><QueryView widgetName={tx(specMessages.changes)} query={changes} emptyText={tx(specMessages.noMatchingChanges)}>{data => <ChangeList rows={data.rows} software={software} canWrite={canWrite} navigate={navigate} />}</QueryView></div></TabsContent>
    <TabsContent value="history"><QueryView widgetName={tx(specMessages.revisionHistory)} query={history} emptyText={tx(specMessages.noSpecRevisions)}>{data => <div className="grid gap-3"><ul className="grid gap-2">{data.rows.map(r => <li key={r.id} className="grid min-h-8 gap-1 border-b border-border-subtle py-2 text-sm"><div className="flex items-center gap-2">r{r.revisionNo} · {tx(specMessages.revisionState[r.state])} · {tx(specMessages.eventCount(r.eventCount))} {canWrite && r.state === 'draft' && <Button size="sm" variant="secondary" onClick={() => navigate({ drawer: 'draft', revision: r.id }, { focus: 'page' })}>{tx(specMessages.editDraft)}</Button>}</div><p><ActorName id={r.publishedBy} /> · {r.publishedAt ? formatListTime(r.publishedAt) : '—'}</p><p className="t-mono break-all">{r.contentSha256 ?? tx(specMessages.notSealed)}</p></li>)}</ul><Pager page={revisionPage} size={50} total={data.total} onChange={setRevisionPage} /></div>}</QueryView></TabsContent>
  </Tabs>;
  return <PlatformPage title={tx(specMessages.title)} crumbs={model ? [{ label: modelLabel, href: linkTo('log-knowledge-model', { params: { modelId } }) }] : []} secondaryActions={<ReturnLink />} primaryAction={enabled && canWrite && !editingDraft && history.response?.outcome === 'ok' ? <Button size="sm" onClick={openDraft}>{tx(specMessages.editDraft)}</Button> : undefined}>
    <div {...keepFocus} className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3">
      {!canWrite && <p role="status" className="text-sm text-text-muted">{tx(specMessages.specReadOnly)}</p>}
      {enabled && profile.response && profile.response.outcome !== 'ok' &&
        <QueryView query={profile} widgetName={tx(modelsMessages.profile)} compact>{() => null}</QueryView>}
      {!editingDraft && <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
        <div className="flex min-w-0 items-center gap-2 text-sm"><span className="shrink-0 text-text-secondary">{tx(commonMessages.swVersion)}</span><QueryView widgetName={tx(commonMessages.swVersion)} query={swState}>{() => <SpecSelect hideLabel width="content" label={tx(commonMessages.swVersion)} value={softwareId ?? 'model'} options={[{ value: 'model', label: tx(specMessages.modelBasis) }, ...software.map(s => ({ value: s.id, label: `${s.releaseOrder}. ${s.versionLabel}` }))]} onChange={value => navigate({ software: value === 'model' ? null : value, drawer: null, change: null })} />}</QueryView></div>
        {current && <FieldList layout="inline" className="min-w-0">
          <FieldRow label={tx(specMessages.revision)}>r{current.revision.revisionNo}</FieldRow>
          <FieldRow label={tx(specMessages.sourceDocument)}>{current.revision.sourceDocRef.docLabel}</FieldRow>
          <FieldRow label={tx(specMessages.documentVersion)}>{current.revision.sourceDocRef.docVersion}</FieldRow>
          <FieldRow label={tx(specMessages.releasedAt)}>{formatSummaryTime(current.revision.publishedAt, lang)}</FieldRow>
          <FieldRow label={tx(specMessages.releasedBy)}><ActorName id={current.revision.publishedBy} /></FieldRow>
          {softwareId && <FieldRow label={tx(modelsMessages.spec)}>{'effective' in current && current.effective ? tx(specMessages.effectiveSpecification) : tx(specMessages.sameAsModelSpecification)}</FieldRow>}
        </FieldList>}
        {current && changes.response?.outcome === 'ok' && changes.response.data?.rows.some(c => c.needsRevalidation && !c.retiredAt) && <StatusBadge tone="warning">{tx(specMessages.needsRevalidation)}</StatusBadge>}
        {enabled && <SpecCoverageBadge modelId={modelId} softwareId={softwareId} enabled={enabled} />}
        <PlatformLink href={linkTo('log-knowledge-model', { params: { modelId } })}>{tx(modelsMessages.profile)}</PlatformLink>
      </div>}
      {enabled && editingDraft && <SpecCoverageBadge modelId={modelId} softwareId={null} enabled={enabled} />}
      {keys.invalid ? <PageKeyWarning sentences={keys.sentences} onRecover={keys.recover} /> : content}
      {enabled && !editingDraft && eventOpen && current && <EventDrawer spec={current} modelId={modelId} identity={eventKey} count={conceptReady ? conceptCounts.get(eventKey)?.proposed ?? 0 : boundedCount === 0 ? 0 : null} reload={reloadConcepts} onClose={close} connectedChanges={<QueryView widgetName={tx(specMessages.connectedChanges)} query={eventChanges}>{data => <ConnectedChanges rows={data.rows} spec={current} identity={eventKey} onChange={id => navigate({ tab: 'changes', event: null, review: null, drawer: canWrite ? 'retire' : null, change: id }, canWrite ? undefined : { focus: 'page' })} />}</QueryView>} />}
      {addOpen && <ChangeDrawer key={`add:${addKey}:${discardEpoch}`} basis={spec} modelId={modelId} software={software} selectedSoftware={softwareId} mode="add" onClose={close} onDirtyChange={onDirtyChange} onFailureShown={setDrawerFailure} />}
      {enabled && (drawer === 'retire' || drawer === 'confirm') && canWrite && <QueryView widgetName={tx(specMessages.changeDetail)} query={allChanges}>{() => changeRow ? <ChangeDrawer key={`${drawer}:${change}:${discardEpoch}`} modelId={modelId} software={software} selectedSoftware={softwareId} row={changeRow} mode={drawer} onClose={close} onDirtyChange={onDirtyChange} /> : <p role="status">{tx(specMessages.changeNotFound)}</p>}</QueryView>}
      {leavePatch && <Dialog open onOpenChange={value => { if (!value) setLeavePatch(null); }}><DialogContent closeLabel={t('close')}>
        <DialogHeader><DialogTitle>{tx(specMessages.discardUnsavedInput)}</DialogTitle><DialogDescription>{tx(specMessages.navigatingAwayDiscardsYourEdits)}</DialogDescription></DialogHeader>
        <DialogFooter><Button variant="secondary" onClick={() => setLeavePatch(null)}>{tx(specMessages.keepEditing)}</Button><Button onClick={discardAndLeave}>{tx(specMessages.discardAndLeave)}</Button></DialogFooter>
      </DialogContent></Dialog>}
    </div>
  </PlatformPage>;
}

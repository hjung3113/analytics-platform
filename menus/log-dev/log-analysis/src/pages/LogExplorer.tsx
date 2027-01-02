import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Info, PanelRight } from 'lucide-react';
import { isAnswered, readQueryRecovery, type ApiResponse, type PageResult } from '@ap/contracts';
import { errorGuidance, useI18n, useMenuAction, useMenuQuery, useMessages, usePlatform, useScopeValidationId, type Lang, type PageProps } from '@ap/kernel';
import { HeaderOverflowItem, OrderedIntervalTrack, OutcomeView, PageKeyWarning, Panel, PlatformDataTable, PlatformPage, RowAction, StateMessage, useHeaderOverflowDialog, usePageKeyRules, type PlatformColumn } from '@ap/components';
import { Button, FormField, Input, Popover, PopoverContent, PopoverTrigger, Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue, SearchInput, Skeleton, StatusBadge, Tabs, TabsContent, TabsList, TabsTrigger, useImeEnterGuard } from '@ap/ui';
import { investigationCreate, investigationsEndpoint, investigationDetailEndpoint, investigationUpdate, isUuid, periodsEndpoint, recordsEndpoint, type Investigation, type InvestigationFilters, type SampleSet, type SourceRow } from '../endpoints';
import { EXPLORER_MESSAGES, msg, type ExplorerMessageKey, type MessageRef } from '../messages';
import { BasketDrawer, ExportDialog, RecordDrawer, RoundStartButton, SampleDialog, SourceNotice, useRoundInvestigationStart } from './ExplorerPanels';
import { periodSelectionOf, queryFrom, selectionOf, sequenceData, sourceReadable } from './explorerModel';
import { DEFAULT_PAGE_KEYS, PageKeysContext, type PageKeys } from './pageKeys';
import { useSourceRead } from './useSourceRead';
import { InvestigationDetailRetryContext, InvestigationDetailRetryNotice, useInvestigationDetailRetry } from './InvestigationDetailRetry';

const FILTER_KEYS = ['logType', 'module', 'event', 'contextKey', 'contextValue', 'text'] as const;
type FilterKey = typeof FILTER_KEYS[number];
const FILTER_LABEL_KEY: Record<FilterKey, ExplorerMessageKey> = {
  logType: 'filterLogType', module: 'filterModule', event: 'filterEvent',
  contextKey: 'filterContextKey', contextValue: 'filterContextValue', text: 'filterText',
};
const FILTER_BAR_KEYS = ['logType', 'module', 'event', 'contextKey', 'contextValue'] as const;
const FILTER_MAX_LENGTH: Record<FilterKey, number> = { logType: 100, module: 100, event: 100, contextKey: 100, contextValue: 200, text: 200 };
const COLUMN_WIDTHS: Record<Lang, { orderClosed: number; orderOpen: number; type: number }> = {
  ko: { orderClosed: 76, orderOpen: 60, type: 72 },
  en: { orderClosed: 76, orderOpen: 68, type: 92 },
};
const rulesFor = (keys: PageKeys) => [
  { key: keys.tab, label: { ko: '탭', en: 'Tab' }, valid: (s: string) => s === 'raw' || s === 'sequence' },
  { key: keys.focus, label: { ko: '근거 위치', en: 'Evidence location' }, valid: (s: string) => /^[1-9]\d*:[1-9]\d*$/.test(s) },
  { key: keys.drawer, label: { ko: '서랍', en: 'Drawer' }, valid: (s: string) => s === 'record' || s === 'basket' },
  ...FILTER_KEYS.map(key => ({ key: keys[key], label: EXPLORER_MESSAGES[FILTER_LABEL_KEY[key]], valid: (value: string) => value.length <= FILTER_MAX_LENGTH[key] })),
];
const media = () => window.matchMedia('(max-width: 1280px)');
const subscribeNarrow = (notify: () => void) => { const mq = media(); mq.addEventListener('change', notify); return () => mq.removeEventListener('change', notify); };
const narrowSnapshot = () => media().matches;
function ExportEntry({ set, summary }: { set: SampleSet; summary: string }) {
  const show = useHeaderOverflowDialog();
  const t = useMessages(EXPLORER_MESSAGES);
  return <HeaderOverflowItem label={t('exportMenuLabel')} onSelect={() => show?.(control => <ExportDialog open onOpenChange={open => { if (!open) control.close(); }} onCloseAutoFocus={control.onCloseAutoFocus} set={set} querySummary={summary} />)} />;
}
function Loading({ onCancel }: { onCancel?: () => void }) {
  const t = useMessages(EXPLORER_MESSAGES);
  const { t: kt } = useI18n();
  return <Panel><div aria-busy="true" className="flex flex-col gap-3"><p role="status" className="text-sm text-text-secondary">{kt('loading')}</p><Skeleton className="h-20" />{onCancel && <Button variant="secondary" size="toolbar" onClick={onCancel}>{t('cancelQuery')}</Button>}</div></Panel>;
}
export default function LogExplorer({ params }: PageProps) {
  const { navigate, linkTo, user, session, adapter, revision, global, can } = usePlatform();
  const scopeValidation = useScopeValidationId();
  const t = useMessages(EXPLORER_MESSAGES);
  const [sampleRequest, setSampleRequest] = useState<{ id: string | undefined; needsDetail: boolean } | null>(null);
  const list = useMenuQuery(investigationsEndpoint, { status: 'open', page: 0, pageSize: 200 });
  const recent = list.response;
  const recentRefusal = recent && !isAnswered(recent.outcome) ? recent : null;
  const id = params.investigationId ?? (recentRefusal ? undefined : recent?.data?.rows[0]?.id);
  const valid = id === undefined || isUuid(id);
  const detail = useMenuQuery(investigationDetailEndpoint, { investigationId: id ?? '' }, { enabled: !!id && valid });
  const { status: detailStatus, refetch: refetchDetail, response: selected } = detail;
  const screenIdentity = JSON.stringify([user.id, revision, global.scopeId, scopeValidation]);
  const current = selected?.outcome === 'ok' && selected.data && selected.data.id === id ? selected : null;
  const [accepted, setAccepted] = useState({ screenIdentity, id, session, adapter, generation: 0, response: current });
  const sameScreen = accepted.screenIdentity === screenIdentity && accepted.session === session && accepted.adapter === adapter;
  const sameIdentity = sameScreen && accepted.id === id;
  const generation = sameIdentity ? accepted.generation : accepted.generation + 1;
  // The detail endpoint is Scope-independent. The screen still binds its held result and drafts to the active Scope.
  // Match the last accepted response so a missing or refused row cannot reappear on a subsequent failure.
  const prior = detail.previousResult?.response;
  const transient = selected
    && (selected.outcome === 'timeout' || (selected.outcome === 'error' && readQueryRecovery(selected.recovery)?.retryable === true))
    && !errorGuidance(selected.message).blocked;
  const retained = transient && sameIdentity && prior && prior === accepted.response ? prior : null;
  const acceptedResponse = current ?? retained;
  if (!sameIdentity || accepted.response !== acceptedResponse) {
    setAccepted({ screenIdentity, id, session, adapter, generation, response: acceptedResponse });
  }
  const investigation = acceptedResponse?.data;
  const retry = retained && selected ? {
    // An explicit timeout is retryable for this detail read even when the adapter omits recovery metadata.
    response: selected.outcome === 'timeout' ? { ...selected, recovery: { retryable: true } } : selected,
    refetch: refetchDetail, refreshing: detailStatus === 'refreshing',
  } : null;

  const [refreshAfterCurrent, setRefreshAfterCurrent] = useState<number | null>(null);
  const needsFollowUp = refreshAfterCurrent === generation && !!investigation;
  if (refreshAfterCurrent !== null && !needsFollowUp) setRefreshAfterCurrent(null);
  useEffect(() => {
    if (!needsFollowUp || detailStatus !== 'done') return;
    refetchDetail();
    setRefreshAfterCurrent(null);
  }, [detailStatus, needsFollowUp, refetchDetail]);
  function refreshDetailOnDraftOpen() {
    // A refresh already underway may have read the basket before the dialog was reopened.
    if (detailStatus === 'refreshing') setRefreshAfterCurrent(generation);
    else refetchDetail();
  }

  const sampleOpen = !!sampleRequest && sameScreen && (sampleRequest.id === undefined || sampleRequest.id === id)
    && (!sampleRequest.needsDetail || !!investigation);
  if (sampleRequest && !sampleOpen) setSampleRequest(null);
  const setSampleOpen = (open: boolean) => setSampleRequest(open ? { id, needsDetail: !!investigation } : null);
  const canCreate = can(investigationCreate.permission);
  const create = canCreate ? <Button variant="secondary" size="toolbar" onClick={() => setSampleOpen(true)}>{t('createInvestigation')}</Button> : undefined;
  // One line with the tags and basket beside it (#2305): the select shrinks, the button never wraps.
  const picker = <div className="flex min-w-0 items-center gap-2 break-keep">
    {recentRefusal ? <OutcomeView response={recentRefusal} onRetry={list.refetch} compact>{() => null}</OutcomeView> : <Select value={id ?? ''} onValueChange={investigationId => navigate(linkTo('log-explorer-view', { params: { investigationId } }))}><SelectTrigger density="compact" aria-label={t('sampleSetAria')} className="w-64 min-w-0"><SelectValue placeholder={t('selectInvestigationPlaceholder')} /></SelectTrigger><SelectContent><SelectGroup>{list.response?.data?.rows.map(row => <SelectItem key={row.id} value={row.id}>{row.title}</SelectItem>)}</SelectGroup></SelectContent></Select>}
    {canCreate && <Button variant="secondary" size="toolbar" className="shrink-0 whitespace-nowrap" onClick={() => setSampleOpen(true)}>{t('createInvestigation')}</Button>}
    {list.response?.data && list.response.data.total > 200 && <p className="max-w-48 min-w-0 truncate whitespace-nowrap text-xs text-text-secondary">{t('recentInvestigationsCap')}</p>}
  </div>;
  let detailState;
  if (list.status === 'loading' || (!!id && detail.status === 'loading')) detailState = <Loading />;
  else if (selected && !isAnswered(selected.outcome)) detailState = <OutcomeView response={selected} onRetry={detail.refetch}>{() => null}</OutcomeView>;
  else if (!recentRefusal) detailState = <StateMessage icon={<Info className="size-4" aria-hidden />} title={id ? t('investigationNotFound') : t('noSavedInvestigations')} body={t(canCreate ? 'noInvestigationBody' : 'noInvestigationBodyReadOnly')} action={create} />;
  if (!valid) return <PlatformPage><StateMessage icon={<Info className="size-4" aria-hidden />} title={t('invalidInvestigationUrl')} /></PlatformPage>;
  return <InvestigationDetailRetryContext.Provider value={retry}>
    {investigation ? <InvestigationScreen key={generation} investigation={investigation} picker={picker} refreshDetail={refreshDetailOnDraftOpen} detailRefreshing={needsFollowUp || detailStatus === 'refreshing'} /> : <PlatformPage layout="fill">
      <div className="flex flex-col gap-3">{picker}{detailState}</div>
    </PlatformPage>}
    <SampleDialog open={sampleOpen && canCreate} onOpenChange={setSampleOpen} />
  </InvestigationDetailRetryContext.Provider>;
}

type FrameProps = { children: React.ReactNode };
/**
 * The investigation body: conditions, 원본/시퀀스 tabs, the record drawer. `embedded` is a read-only host (the Round detail tab, #1475):
 * no saved-conditions write, no evidence basket, no add-to-basket; the conditions stay local. `frame` replaces the page frame when a host
 * already owns one.
 */
export function InvestigationScreen({ investigation, picker, embedded = false, pageKeys = DEFAULT_PAGE_KEYS, frame, refreshDetail, detailRefreshing }: { investigation: Investigation; picker: React.ReactNode; embedded?: boolean; pageKeys?: PageKeys; frame?: (props: FrameProps) => React.ReactNode; refreshDetail?: () => void; detailRefreshing?: boolean }) {
  const { pageParam, setPage, user, revision, global } = usePlatform();
  const scopeValidation = useScopeValidationId();
  const detailRetry = useInvestigationDetailRetry();
  const drawerIdentity = JSON.stringify([investigation.id, user.id, revision, global.scopeId, scopeValidation, investigation.canInvestigate, investigation.handoff?.knowledgeDraft]);
  const { lang, t: kt } = useI18n();
  const t = useMessages(EXPLORER_MESSAGES);
  const set = investigation.sampleSet;
  const roundStart = useRoundInvestigationStart(investigation);
  const keys = usePageKeyRules(rulesFor(pageKeys).map(rule => rule.key === pageKeys.focus && set ? { ...rule, valid: (value: string) => selectionOf(value, set) !== null } : rule));
  const tab = pageParam(pageKeys.tab) ?? 'raw';
  const focus = pageParam(pageKeys.focus);
  const drawer = pageParam(pageKeys.drawer);
  const urlFilterValues = Object.fromEntries(FILTER_KEYS.map(key => [key, pageParam(pageKeys[key])])) as Record<FilterKey, string | null>;
  const writeIdentity = JSON.stringify([drawerIdentity, investigation.version]);
  const [writeVersion, setWriteVersion] = useState({ source: writeIdentity, current: investigation.version });
  if (writeVersion.source !== writeIdentity) setWriteVersion({ source: writeIdentity, current: investigation.version });
  const currentInvestigation = { ...investigation, version: writeVersion.source === writeIdentity ? writeVersion.current : investigation.version };
  const acceptVersion = (version: string) => setWriteVersion(v => ({ ...v, current: version }));
  const savedKey = JSON.stringify(investigation.filters);
  const seedFilters = () => {
    const draft = { ...investigation.filters };
    const applied = { ...investigation.filters };
    const partialContext = (urlFilterValues.contextKey !== null) !== (urlFilterValues.contextValue !== null);
    for (const key of FILTER_KEYS) {
      const value = urlFilterValues[key];
      if (value === null) continue;
      if (partialContext && (key === 'contextKey' || key === 'contextValue')) continue;
      draft[key] = value;
      applied[key] = value;
    }
    if (partialContext) {
      draft.contextKey = urlFilterValues.contextKey ?? '';
      draft.contextValue = urlFilterValues.contextValue ?? '';
    }
    return { draft, applied };
  };
  const detailRetained = detailRetry !== null;
  const conditionsBlocked = detailRefreshing || detailRetained;
  const [filters, setFilters] = useState(() => ({ savedKey, detailRetained, ...seedFilters() }));
  if (filters.savedKey !== savedKey) {
    const next = seedFilters();
    if (filters.detailRetained) {
      // Rebase pending edits on the accepted investigation, keeping the two parts of a Context filter together.
      const edited = (key: FilterKey) => !Object.is(filters.draft[key], filters.applied[key]);
      const editedContext = edited('contextKey') || edited('contextValue');
      for (const key of FILTER_KEYS) {
        if (!(edited(key) || (editedContext && (key === 'contextKey' || key === 'contextValue')))) continue;
        const value = filters.draft[key];
        if (value === undefined) delete next.draft[key];
        else next.draft[key] = value;
      }
    }
    setFilters({ savedKey, detailRetained, ...next });
  } else if (filters.detailRetained !== detailRetained) {
    setFilters({ ...filters, detailRetained });
  }
  const query = queryFrom(filters.applied);
  const filterKey = JSON.stringify(query);
  const [paging, setPaging] = useState<{ key: string; cursors: (string | null)[]; index: number }>({ key: filterKey, cursors: [null], index: 0 });
  if (paging.key !== filterKey) setPaging({ key: filterKey, cursors: [null], index: 0 });
  const cursor = paging.key === filterKey ? paging.cursors[paging.index] ?? null : null;
  const [periodPaging, setPeriodPaging] = useState<{ key: string; cursors: (string | null)[]; index: number }>({ key: filterKey, cursors: [null], index: 0 });
  if (periodPaging.key !== filterKey) setPeriodPaging({ key: filterKey, cursors: [null], index: 0 });
  const periodCursor = periodPaging.key === filterKey ? periodPaging.cursors[periodPaging.index] ?? null : null;
  const [accessDenied, setAccessDenied] = useState(false);
  const canReadSource = !keys.invalid && !accessDenied;
  const records = useSourceRead(recordsEndpoint, set ? { sampleSet: set, query, cursor, limit: 200 } : null, canReadSource && tab === 'raw');
  const periods = useSourceRead(periodsEndpoint, set ? { sampleSet: set, query, cursor: periodCursor, limit: 200 } : null, canReadSource && tab === 'sequence');
  const update = useMenuAction(investigationUpdate);
  const [noticeState, setNoticeState] = useState<{ source: string; notice: MessageRef | null }>({ source: drawerIdentity, notice: null });
  if (noticeState.source !== drawerIdentity) setNoticeState({ source: drawerIdentity, notice: null });
  const writeNotice = noticeState.source === drawerIdentity ? noticeState.notice : null;
  const setWriteNotice = (notice: MessageRef | null) => setNoticeState({ source: drawerIdentity, notice });
  const [filterOpen, setFilterOpen] = useState(false);
  const firstFilterRef = useRef<HTMLInputElement>(null);
  const narrow = useSyncExternalStore(subscribeNarrow, narrowSnapshot, () => false);
  const filterIme = useImeEnterGuard();
  const selection = set ? selectionOf(focus, set) : null;
  const drawerOpen = drawer === 'basket' || !!selection;
  const compactColumns = narrow && drawerOpen;
  const columns = useMemo<PlatformColumn<SourceRow>[]>(() => {
    const compact = compactColumns;
    const widths = COLUMN_WIDTHS[lang];
    const column: PlatformColumn<SourceRow>[] = [{ id: 'order', header: t('colOrder'), size: drawerOpen ? widths.orderOpen : widths.orderClosed, cell: r => <span className="whitespace-nowrap t-mono">{r.fileOrder}:{r.line}</span> }];
    if (!compact) column.push({ id: 'fileRef', header: t('colFile'), size: drawerOpen ? 88 : 140, cell: r => <span className="block truncate" title={r.fileRef}>{r.fileRef}</span> });
    column.push({ id: 'line', header: t('colLine'), size: drawerOpen ? 60 : 64, cell: r => <span className="t-mono">{r.line}</span> }, { id: 'timestamp', header: t('colTime'), size: drawerOpen ? 96 : 116, cell: r => <span className="block truncate t-mono" title={r.timestamp ?? undefined}>{r.timestamp?.split('T')[1] ?? '—'}{r.timeReversal ? ' ↶' : ''}</span> });
    // SourceRow has no type field; only a parsed response may assert a log type. Do not infer one from the source text.
    if (!compact) column.push({ id: 'type', header: t('colType'), size: widths.type, cell: () => <span className="whitespace-nowrap break-keep">{t('colTypeUnknown')}</span> });
    column.push({ id: 'text', header: t('colSummary'), size: compactColumns ? 140 : drawerOpen ? 160 : 360, cell: r => <span className="block truncate" title={r.text}>{r.text}</span> });
    return column.map(c => ({ ...c, sortable: false }));
  }, [compactColumns, drawerOpen, lang, t]);
  const data = records.response?.data;
  const periodData = periods.response?.data;
  if ((data?.state === 'permission_denied' || periodData?.state === 'permission_denied') && !accessDenied) setAccessDenied(true);
  const synthetic = (tab === 'raw' ? data : periodData)?.synthetic;
  const active = tab === 'raw' ? records : periods;
  const contextInvalid = !!filters.draft.contextKey !== !!filters.draft.contextValue;
  const pending = JSON.stringify(filters.draft) !== JSON.stringify(filters.applied);
  const filterAddress = (values: InvestigationFilters) => Object.fromEntries(FILTER_KEYS.map(key => [pageKeys[key], typeof values[key] === 'string' && values[key] !== '' ? values[key] : null]));
  const applyFilters = () => {
    if (conditionsBlocked || contextInvalid) return;
    setFilters(f => ({ ...f, applied: f.draft }));
    setPage(filterAddress(filters.draft));
    setFilterOpen(false);
  };
  const clearFilters = () => {
    setFilters(f => ({ ...f, draft: {}, applied: {} }));
    setPage(Object.fromEntries(FILTER_KEYS.map(key => [pageKeys[key], null])));
    setFilterOpen(false);
  };
  const summaryItems = [...FILTER_BAR_KEYS.map(key => ({ key, label: t(FILTER_LABEL_KEY[key]), value: String(filters.applied[key] || t('filterAll')) })), { key: 'text', label: t('filterText'), value: String(filters.applied.text || t('filterNone')) }];
  const summary = summaryItems.map(i => `${i.label} ${i.value}`).join(' · ');
  const appliedPairs = FILTER_KEYS.flatMap(key => {
    const value = filters.applied[key];
    return typeof value === 'string' && value !== '' ? [`${t(FILTER_LABEL_KEY[key])} ${value}`] : [];
  });
  const appliedSummary = appliedPairs.length ? appliedPairs.join(' · ') : t('noAppliedConditions');
  const track = set ? sequenceData(set, periodData?.rows ?? [], t('fileBoundary')) : null;
  const sequenceStates = useMemo(() => ({
    period: { label: t('sequencePeriodState'), colorToken: 'chart-blue' as const },
    incomplete: { label: t('sequenceIncompleteState'), colorToken: 'chart-series-3' as const },
  }), [t]);
  const closeDrawer = () => setPage({ [pageKeys.focus]: null, [pageKeys.drawer]: null });
  const conditions = <Popover open={filterOpen} onOpenChange={setFilterOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="secondary" size="toolbar" className="shrink min-w-0 max-w-[min(24rem,28vw)] justify-start whitespace-nowrap">
          <span className="shrink-0">{t('queryConditions')}</span>
          <span className="min-w-0 truncate text-xs text-text-secondary">{appliedSummary}</span>
          {pending && <span className="shrink-0 text-xs text-text-warning-label">{t('unappliedChanges')}</span>}
        </Button>
      </PopoverTrigger>
      <PopoverContent aria-label={t('queryConditions')} align="start" collisionPadding={8} padding="default" className="max-h-[min(var(--radix-popper-available-height),calc(100dvh-1rem))] w-[min(24rem,calc(100vw-1rem))] overflow-y-auto" onOpenAutoFocus={event => { event.preventDefault(); firstFilterRef.current?.focus(); }}>
        <div className="grid gap-3 break-keep" onCompositionStart={filterIme.onCompositionStart} onCompositionEnd={filterIme.onCompositionEnd} onKeyDownCapture={event => {
        const target = event.target;
        if (!(target instanceof HTMLInputElement) || !FILTER_BAR_KEYS.includes(target.dataset.testid as typeof FILTER_BAR_KEYS[number])) return;
        if (filterIme.isComposingEnter(event)) { event.preventDefault(); return; }
        if (event.key === 'Enter') { event.preventDefault(); applyFilters(); }
      }}>
        {FILTER_BAR_KEYS.map((key, index) => <FormField key={key} id={`log-explorer-${key}`} label={t(FILTER_LABEL_KEY[key])}>
          {control => <Input {...control} ref={index === 0 ? firstFilterRef : undefined} data-testid={key} disabled={conditionsBlocked} maxLength={FILTER_MAX_LENGTH[key]} value={String(filters.draft[key] ?? '')} onChange={event => { const value = event.currentTarget.value.slice(0, FILTER_MAX_LENGTH[key]); setFilters(f => ({ ...f, draft: { ...f.draft, [key]: value } })); }} />}
        </FormField>)}
        <p className="text-xs text-text-secondary">{t('periodRangeUnsupported')}</p>
        {contextInvalid && <p role="alert" className="text-xs text-text-danger-label">{t('contextPairRequired')}</p>}
        <div className="flex flex-wrap justify-end gap-2 border-t border-border-subtle pt-3">
          <Button size="toolbar" disabled={conditionsBlocked || !pending || contextInvalid} onClick={applyFilters}>{t('apply')}</Button>
          <Button variant="ghost" size="toolbar" disabled={conditionsBlocked} onClick={clearFilters}>{t('reset')}</Button>
          {!embedded && <Button variant="secondary" size="toolbar" disabled={conditionsBlocked || update.pending || !investigation.canInvestigate || investigation.status !== 'open' || pending || contextInvalid} onClick={() => { void update.run({ id: investigation.id, filters: filters.applied }, { expectedVersion: currentInvestigation.version }).then(r => { if (r.outcome === 'ok' && r.version) acceptVersion(r.version); setWriteNotice(msg(r.outcome === 'ok' ? 'conditionsSaved' : r.outcome === 'conflict' ? 'investigationConflict' : r.outcome === 'unknown' ? 'saveOutcomeUnknown' : 'conditionsSaveFailed')); }).catch(() => undefined); }}>{t('saveConditions')}</Button>}
        </div>
      </div>
    </PopoverContent>
  </Popover>;
  const summarySearch = <fieldset disabled={conditionsBlocked} className="min-w-0">
    <SearchInput placeholder={t('searchSummaryPlaceholder')} value={String(filters.draft.text ?? '')} onValueChange={text => {
      if (conditionsBlocked) return;
      setFilters(f => ({ ...f, draft: { ...f.draft, text: text.slice(0, FILTER_MAX_LENGTH.text) } }));
    }} onCommit={() => {
      if (conditionsBlocked) return;
      const text = String(filters.draft.text ?? '');
      setFilters(f => ({ ...f, applied: { ...f.applied, text } }));
      setPage({ [pageKeys.text]: text || null });
    }} />
  </fieldset>;
  const rawCount = data?.rows.length ?? 0;
  const periodCount = periodData?.rows.length ?? 0;
  const fileCount = set?.files.length ?? 0;
  const inner = (
    <div className="flex min-h-0 flex-1 flex-col gap-3 break-keep">
      <div className="flex min-w-0 shrink-0 flex-nowrap items-center gap-2">{picker}{conditions}{synthetic && <StatusBadge tone="info">{t('syntheticData')}</StatusBadge>}{embedded && <RoundStartButton action={roundStart} location="toolbar" />}{!embedded && <Button variant="secondary" size="toolbar" className="shrink-0 whitespace-nowrap" onClick={() => setPage({ [pageKeys.drawer]: 'basket' })}>{t('evidenceBasketCount', { count: investigation.evidence.length })}</Button>}</div>
      <InvestigationDetailRetryNotice />
      {writeNotice && <p role="status" className="text-xs text-text-secondary">{t(writeNotice.key, writeNotice.params)}</p>}
      {keys.invalid ? <PageKeyWarning sentences={keys.sentences} onRecover={keys.recover} /> : !set ? <StateMessage icon={<Info className="size-4" aria-hidden />} title={t('sourceAbsentTitle')} body={t('roundSampleUnavailable')} /> : <Tabs className="flex min-h-0 flex-1 flex-col" value={tab} onValueChange={value => setPage({ [pageKeys.tab]: value })}>
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <TabsList aria-label={t('logViewTabsAria')}><TabsTrigger value="raw">{t('tabSource')}</TabsTrigger><TabsTrigger value="sequence">{t('tabSequence')}</TabsTrigger></TabsList>
            {!frame && <span className="text-xs text-text-secondary">{t(fileCount === 1 ? 'sourceInfoOne' : 'sourceInfo', { count: fileCount })}</span>}
          </div>
          {selection && <span className="text-xs text-text-secondary">{t('selectedLocation', { location: `${selection.fileRef}:${selection.line}` })}</span>}
        </div>
        {(['raw', 'sequence'] as const).map(value => <TabsContent key={value} value={value} tabIndex={-1} className="mt-3 flex min-h-0 flex-1 flex-col gap-3 data-[state=inactive]:hidden">
          {tab === value && (active.loading ? <Loading onCancel={active.cancel} /> : active.cancelled ? <StateMessage icon={<Info className="size-4" aria-hidden />} title={t('queryCancelled')} action={<Button variant="secondary" size="toolbar" onClick={active.retry}>{t('requery')}</Button>} /> : active.failed ? (active.response ? <OutcomeView<unknown> response={active.response} onRetry={active.retry} compact>{() => null}</OutcomeView> : <StateMessage icon={<Info className="size-4" aria-hidden />} title={t('sourceReadFailed')} action={<Button variant="secondary" size="toolbar" onClick={active.retry}>{kt('retry')}</Button>} />) : <>
          <SourceNotice answer={accessDenied ? { state: 'permission_denied', reason: null, synthetic: false, label: null } : tab === 'raw' ? data : periodData} />
          {accessDenied && <Button variant="secondary" size="toolbar" onClick={() => { closeDrawer(); setAccessDenied(false); records.retry(); periods.retry(); }}>{t('recheckAccess')}</Button>}
          {tab === 'raw' && !accessDenied && data && sourceReadable(data.state) && <>
            {/* The read range is the table's result line and the keyset cursor buttons its footer (#2305). */}
            <div className="flex min-h-0 flex-1 flex-col"><PlatformDataTable<SourceRow> fill externalPagination={{ summary: <span className="whitespace-normal">{t(rawCount === 1 ? 'rawRangeSummaryOne' : 'rawRangeSummary', { count: rawCount })}</span>, controls: <><Button variant="secondary" size="toolbar" disabled={paging.index === 0} onClick={() => setPaging(p => ({ ...p, index: p.index - 1 }))}>{t('previousRange')}</Button><Button variant="secondary" size="toolbar" disabled={!data.nextCursor} onClick={() => { if (data.nextCursor) setPaging(p => ({ ...p, cursors: [...p.cursors.slice(0, p.index + 1), data.nextCursor], index: p.index + 1 })); }}>{t('nextRange')}</Button></> }} search={summarySearch} title={t('sourceEventListTitle')} ariaLabel={t('sourceEventListTitle')} columns={columns} getRowId={r => `${r.fileOrder}:${r.line}`} preferenceKey="log-explorer-records:v1" pageSize={200} filterKey={JSON.stringify([filterKey, cursor, records.response?.correlationId])} activeRowId={focus} loadPage={async (): Promise<ApiResponse<PageResult<SourceRow>>> => ({ outcome: 'ok', data: { rows: data.rows, total: data.rows.length }, assessments: [], trust: null, correlationId: records.response?.correlationId ?? 'source' })} rowAction={row => <RowAction compact icon={PanelRight} label={t('rowDetailAria', { location: `${row.fileRef}:${row.line}` })} text={t('rowDetailText')} onClick={() => setPage({ [pageKeys.focus]: `${row.fileOrder}:${row.line}`, [pageKeys.drawer]: 'record' })} />} /></div>
          </>}
          {tab === 'sequence' && !accessDenied && track && periodData && <><div className="flex shrink-0 items-center justify-between gap-2 text-xs text-text-secondary"><span>{t(periodCount === 1 ? 'periodRangeSummaryOne' : 'periodRangeSummary', { count: periodCount })}</span><div className="flex gap-2"><Button variant="ghost" size="toolbar" disabled={periodPaging.index === 0} onClick={() => setPeriodPaging(p => ({ ...p, index: p.index - 1 }))}>{t('previousPeriodRange')}</Button><Button variant="ghost" size="toolbar" disabled={!periodData.nextCursor} onClick={() => { if (periodData.nextCursor) setPeriodPaging(p => ({ ...p, cursors: [...p.cursors.slice(0, p.index + 1), periodData.nextCursor], index: p.index + 1 })); }}>{t('nextPeriodRange')}</Button></div></div><OrderedIntervalTrack ariaLabel={t('tabSequence')} description={t('sequenceDescription')} {...track} height={Math.min(288, track.lanes.length * 28 + 56)} states={sequenceStates} axisLabel={t('sequenceAxisLabel')} selectedId={set ? periodSelectionOf(set, periodData.rows, focus) : null} onSelect={item => setPage({ [pageKeys.focus]: item?.id ?? null, [pageKeys.drawer]: item ? 'record' : null })} state={!sourceReadable(periodData.state) ? { kind: periodData.state === 'permission_denied' ? 'forbidden' : 'unsupported', title: t('sequenceUnsupportedTitle'), body: t('sequenceUnsupportedBody') } : periodData.nextCursor || periodData.state === 'partial' ? { kind: 'partial', title: t('sequencePartialTitle') } : undefined} /></>}
          </>)}
        </TabsContent>)}
      </Tabs>}
      {!keys.invalid && !embedded && drawer === 'basket' && <BasketDrawer key={drawerIdentity} onVersion={acceptVersion} onDenied={() => setAccessDenied(true)} investigation={currentInvestigation} onClose={closeDrawer} />}
      {!keys.invalid && (embedded || drawer !== 'basket') && selection && set && <RecordDrawer onVersion={acceptVersion} embedded={embedded} roundStart={roundStart} key={JSON.stringify([drawerIdentity, selection.fileRef, selection.line])} investigation={investigation} writeVersion={currentInvestigation.version} refreshDetail={refreshDetail} detailRefreshing={detailRefreshing} blocked={accessDenied} onDenied={() => setAccessDenied(true)} set={set} selection={selection} onClose={closeDrawer} />}
    </div>
  );
  const framed = frame ? frame({ children: inner }) : <PlatformPage layout="fill" secondaryActions={set && <ExportEntry set={set} summary={summary} />}>{inner}</PlatformPage>;
  return <PageKeysContext.Provider value={pageKeys}>{framed}</PageKeysContext.Provider>;
}

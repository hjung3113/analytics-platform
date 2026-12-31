import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type Dispatch, type ReactNode, type Ref, type SetStateAction } from 'react';
import { flushSync } from 'react-dom';
import { ChevronDown, ChevronLeft, ChevronRight, CircleHelp, Highlighter, Inbox, TriangleAlert } from 'lucide-react';
import { formatDateTime, formatNumber, formatPeriodLength, isAnswered, wallClockEpochMs, type ApiResponse, type ColumnarRows } from '@ap/contracts';
import {
  DataTrustIndicator, DeclaredWorkspace, LoadingBlock, OutcomeView, PageKeyWarning, PlatformPage, QueryView, StateMessage, Timeline,
  declaredWorkspace, panelSlots, tabs, usePageKeyRules, useTimelineView, useWorkspacePanels, TIMELINE_NO_ROW,
  type ChartMenuItem, type FloatingArea, type FloatingGeometry, type TimelineChunk, type TimelineProps, type TimelineView,
} from '@ap/components';
import { useI18n, useMenuQuery, useMessages, usePageParam, usePlatformSelector, useProtectedChunks, useQueryContext, type QueryState } from '@ap/kernel';
import { Button, DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger, Popover, PopoverContent, PopoverTrigger, isFocusUnclaimed, useFocusHome } from '@ap/ui';
import { DEFAULT_MCC_BASIS, MCC_BASES, MCC_BASIS_KEY, isMccScreenBasis, type MccScreenBasis } from './basis';
import { mccKindRowId } from './rowBases';
import type { CompareBarInput } from './compare/rows';
import { mcc, type MccSummaryRow } from './endpoints';
import { MCC_COMPARE_MESSAGES, MCC_MESSAGES } from './messages';
import { decodeMccBars, readMccSummary, type MccSummary, type MccSummaryPeriod } from './summary';
import { useWaferReadIdentity, useWaferRows, useWaferStart, waferTimeTouches } from './useWaferRows';
import { waferAway, waferRowId, waferWords, type WaferLinkState } from './waferRows';
import { describeFailures, differingQuality, useTimelineLayers, type MccChunkPart } from './timelineLayers';
import type { CompareState } from './compare/ComparePanel';
import { useCompareLot, useCompareSource, useCompareVisits, type CompareSource } from './compare/useCompareReads';
import { highlightUsesWaferData, linkedVisits, paintHighlights, waferTargetId, type HighlightTarget, type PaintHighlightLine } from './barHighlight';
import { MAX_HIGHLIGHT_LINES } from './highlightList';
import {
  projectHighlightLineContent, projectHighlightLineWalk,
  type BarLineProjectionData, type HighlightLineContent, type HighlightLineView, type WaferLineProjectionData,
} from './highlightLineView';
import { useHighlightList, useHighlightMatcher } from './useHighlightList';
import { INITIAL_WAFER_ACCESS, reduceWaferAccess, waferAccessRecovery, type WaferAccessEvent, type WaferAccessState } from './waferAccess';
import {
  buildHighlightCandidates, chooseHighlightWindowGeometry, HIGHLIGHT_WINDOW_DEFAULT, type HighlightBarRect,
} from './highlightSearch';
import { EMPTY_HIGHLIGHT_DRAFT, HighlightWindow, type HighlightSearchDraft } from './HighlightWindow';
import { MCC_LINK_STATE } from './waferLinks';

const BASIS_RULES = [{ key: MCC_BASIS_KEY, label: MCC_MESSAGES.basis, valid: isMccScreenBasis }];
const UNREAD_CHUNK: ColumnarRows = { count: 0, columns: {} };
const WAFER_NOTE = {
  above: 'waferAwayAbove', below: 'waferAwayBelow', none: 'waferAwayNone', unknown: 'waferAwayUnknown', empty: 'waferAwayEmpty',
} as const;
const LAST_TWENTY_MINUTES = 20 * 60_000;
const ComparePanel = lazy(() => import('./compare/ComparePanel'));
const MCC_PANELS = panelSlots({ source: { role: 'timeline', saved: 'always' }, keep: { query: 'pinned' }, panels: { compare: {} } });
const initialCompare = (): CompareState => ({
  lots: [], out: new Set(), chosen: null, count: 'same-place', sort: null, align: false, minMax: false, mode: 'lot',
});

function withCompareLots(state: CompareState, lots: CompareState['lots']): CompareState {
  const { chosen } = state;
  if (!chosen || !('lotSeed' in chosen) || lots.includes(chosen.lotSeed)) return { ...state, lots };
  return { ...state, lots, chosen: chosen.place ? { place: chosen.place } : null };
}

type QueryPeriod = MccSummaryPeriod & { fromMs: number; toMs: number };
type SummaryReply = ApiResponse<readonly MccSummaryRow[]>;
type RecoveredSummary = { summary: MccSummary; count: number; generation: number };

export default function MccPage() {
  return <PlatformPage layout="fill"><MccBody /></PlatformPage>;
}

function MccBody() {
  const m = useMessages(MCC_MESSAGES);
  const { from, to, selection, scopeId } = useQueryContext();
  const revision = usePlatformSelector(platform => platform.revision);
  const user = usePlatformSelector(platform => platform.session.user.id);
  const equipment = selection?.length === 1 ? selection[0] : undefined;
  const { invalid, sentences, recover } = usePageKeyRules(BASIS_RULES);
  const period = useMemo(() => {
    const fromMs = from && wallClockEpochMs(from), toMs = to && wallClockEpochMs(to);
    return from && to && typeof fromMs === 'number' && typeof toMs === 'number' && fromMs < toMs ? { from, to, fromMs, toMs } : null;
  }, [from, to]);

  if (invalid) return <PageKeyWarning sentences={sentences} onRecover={recover} />;
  if (!equipment) return <StateMessage icon={<CircleHelp className="size-4" aria-hidden />} title={m('chooseEquipment')} />;
  const owner = JSON.stringify([user, equipment, from, to, scopeId, revision]);
  return <MccRead key={owner} owner={owner} period={period} />;
}

function MccRead({ owner, period }: { owner: string; period: QueryPeriod | null }) {
  const query = useMenuQuery(mcc.summary, {});
  const resultHome = useFocusHome<HTMLDivElement>();
  return <div className="flex min-h-0 flex-1 flex-col" {...resultHome}>
    {period && query.response?.outcome !== 'forbidden'
      ? <MccQuery owner={owner} period={period} query={query} />
      : <QueryView query={query} fill>{() => null}</QueryView>}
  </div>;
}

function SummaryUnavailable({ refresh, busy }: { refresh: () => void; busy: boolean }) {
  const m = useMessages(MCC_MESSAGES);
  return <StateMessage icon={<TriangleAlert className="size-4" aria-hidden />} tone="warning" title={m('malformedSummary')}
    action={<Button type="button" variant="outline" size="toolbar" aria-disabled={busy || undefined}
      className="aria-disabled:pointer-events-none aria-disabled:opacity-50"
      onClick={() => { if (!busy) refresh(); }}>{m('refreshSummary')}</Button>} />;
}

function MccQuery({ owner, period, query }: { owner: string; period: QueryPeriod; query: QueryState<readonly MccSummaryRow[]> }) {
  const domain = useMemo<[number, number]>(() => [period.fromMs, period.toMs], [period]);
  const initialTime = useMemo(() => [Math.max(domain[0], domain[1] - LAST_TWENTY_MINUTES), domain[1]] as const, [domain]);
  const [first, setFirst] = useState<readonly [string, string]>(() => [timeText(initialTime[0]), timeText(initialTime[1])]);
  const asked = useRef(first);
  const response = query.response;
  const rows = response && isAnswered(response.outcome) ? response.data : null;
  const [parsed, setParsed] = useState<{ rows: readonly MccSummaryRow[]; current: boolean; accepted: RecoveredSummary | null } | null>(null);
  if (rows !== null && parsed?.rows !== rows) {
    let accepted: RecoveredSummary | null = null;
    try {
      const summary = readMccSummary(rows, { period, previous: parsed?.accepted?.summary ?? null });
      accepted = { summary, count: rows.reduce((total, row) => total + row.started, 0), generation: (parsed?.accepted?.generation ?? 0) + 1 };
    } catch { /* An invalid reply cannot replace the accepted summary or be drawn. */ }
    setParsed({ rows, current: accepted !== null, accepted: accepted ?? parsed?.accepted ?? null });
  }
  const accepted = parsed?.accepted;
  const chunks = useProtectedChunks(mcc.bars, {
    chunks: accepted?.summary.chunks ?? [],
    first,
    decode: (data, params) => {
      if (!accepted || data === UNREAD_CHUNK) throw new Error('MCC chunk answer has no versioned columnar body');
      return decodeMccBars(data, params, accepted.summary);
    },
    empty: UNREAD_CHUNK,
  });
  const setVisibleTime = useCallback((time: TimelineViewState['time']) => {
    const [from, to] = time ?? domain;
    const next = [timeText(from), timeText(to)] as const;
    // React keeps an update that changes nothing until the next render, so a repeated notice must not ask for one.
    if (asked.current[0] === next[0] && asked.current[1] === next[1]) return;
    asked.current = next;
    setFirst(next);
  }, [domain]);
  if (chunks.status === 'denied') return <OutcomeView response={chunks.response} onRetry={chunks.retry}>{() => null}</OutcomeView>;
  // Every answered summary goes through the same content slot, including a body the parser cannot use.
  const result = response?.outcome === 'empty' ? { ...query, response: { ...response, outcome: 'ok' as const } } : query;
  return <MccPlace owner={owner} period={period} domain={domain} initialTime={initialTime} onVisibleTime={setVisibleTime}
    query={result} accepted={rows !== null && parsed?.current ? accepted : undefined}
    first={first} parts={chunks.status === 'open' ? chunks.parts : undefined} retry={chunks.retry} />;
}

type TimelineViewState = ReturnType<TimelineView['get']>;

function MccPlace({ initialTime, onVisibleTime, query, accepted, ...timeline }: {
  initialTime: readonly [number, number];
  onVisibleTime: (time: TimelineViewState['time']) => void;
  query: QueryState<readonly MccSummaryRow[]>;
  accepted: RecoveredSummary | null | undefined;
  owner: string;
  period: QueryPeriod;
  domain: [number, number];
  first: readonly [string, string];
  parts: ReadonlyMap<string, MccChunkPart> | undefined;
  retry: (key: string) => void;
}) {
  // This view, selection, wafer access and highlight list live with the authorized applied query, across every summary outcome.
  const view = useTimelineView({ initial: { time: initialTime } });
  const [barChoice, setBarChoice] = useState<BarChoiceState>(EMPTY_BAR_CHOICE);
  const [waferAccess, dispatchWaferAccess] = useReducer(reduceWaferAccess, INITIAL_WAFER_ACCESS);
  const [compare, setCompare] = useState(initialCompare);
  const highlights = useHighlightList(view);
  const [highlightOpen, setHighlightOpen] = useState(false);
  const [highlightGeometry, setHighlightGeometry] = useState<FloatingGeometry>({ x: 212, y: 76, ...HIGHLIGHT_WINDOW_DEFAULT });
  const [highlightPlaced, setHighlightPlaced] = useState(false);
  const [focusHighlightSearch, setFocusHighlightSearch] = useState(false);
  const [highlightDraft, setHighlightDraft] = useState<HighlightSearchDraft>(EMPTY_HIGHLIGHT_DRAFT);
  const prevGenerationRef = useRef<number | undefined>(accepted?.generation);
  useLayoutEffect(() => {
    const nextGen = accepted?.generation;
    if (nextGen !== undefined && prevGenerationRef.current !== undefined && nextGen !== prevGenerationRef.current) {
      dispatchWaferAccess({ type: 'ask', kind: 'refresh' });
    }
    if (nextGen !== undefined) prevGenerationRef.current = nextGen;
  }, [accepted?.generation]);
  useEffect(() => view.subscribe((_saved, range) => onVisibleTime(range), { when: 'settled' }), [view, onVisibleTime]);
  return <QueryView query={query} fill>{(_rows, response) => accepted
    ? <MccTimeline {...timeline} {...accepted} response={response} view={view}
        barChoice={barChoice} setBarChoice={setBarChoice}
        waferAccess={waferAccess} dispatchWaferAccess={dispatchWaferAccess}
        compare={compare} setCompare={setCompare}
        highlights={highlights}
        highlightOpen={highlightOpen} setHighlightOpen={setHighlightOpen}
        highlightGeometry={highlightGeometry} setHighlightGeometry={setHighlightGeometry}
        highlightPlaced={highlightPlaced} setHighlightPlaced={setHighlightPlaced}
        focusHighlightSearch={focusHighlightSearch} setFocusHighlightSearch={setFocusHighlightSearch}
        highlightDraft={highlightDraft} setHighlightDraft={setHighlightDraft}
        refresh={query.refetch} summaryRefreshing={query.status === 'refreshing'} />
    : <SummaryUnavailable refresh={query.refetch} busy={query.status === 'refreshing'} />}</QueryView>;
}

type BarSelection = { id: string; revision: string; start?: number; visitId?: string };
type BarChoiceState = { readonly bar: BarSelection | null; readonly lineStarts: ReadonlyMap<string, string> };
const EMPTY_BAR_CHOICE: BarChoiceState = { bar: null, lineStarts: new Map() };
type LotNotice = 'duplicate' | { kind: 'select' | 'add'; id: string; revision: string } | null;

const timeText = (ms: number) => formatDateTime(new Date(ms));
const statusTime = (ms: number) => new Date(ms).toISOString().replace('T', ' ').replace(/(?:\.000)?Z$/u, '').replace(/:00$/u, '');

function statusTimes(from: number, to: number) {
  const start = statusTime(from), end = statusTime(to);
  return { from: start, to: start.slice(0, 4) === end.slice(0, 4) ? end.slice(5) : end };
}

function WindowDisclosure({ label, buttonLabel = label, accessibleName = label, children }: {
  label: string; buttonLabel?: string; accessibleName?: string; children: ReactNode;
}) {
  return <Popover>
    <PopoverTrigger asChild><Button type="button" size="toolbar" variant="link" padding="compact" aria-label={accessibleName}>
      {buttonLabel}
    </Button></PopoverTrigger>
    <PopoverContent aria-label={label} align="start" className="max-h-64 w-max max-w-(--radix-popover-content-available-width) overflow-y-auto break-words">
      <ul className="space-y-1">{children}</ul>
    </PopoverContent>
  </Popover>;
}

function BasisControl({ basis }: { basis: MccScreenBasis }) {
  const m = useMessages(MCC_MESSAGES);
  const setPage = usePlatformSelector(platform => platform.setPage);
  return <DropdownMenu modal={false}>
    <DropdownMenuTrigger asChild>
      <Button type="button" variant="ghost" size="toolbar" padding="compact" spacing="compact" aria-label={m('basisChoice', { value: m(basis) })}>
        <span className="t-caption">{m('row')}</span><span className="t-chart-tool">{m(basis)}</span><ChevronDown className="size-3" aria-hidden />
      </Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="start" aria-label={m('basis')}>
      <DropdownMenuRadioGroup value={basis} onValueChange={value => setPage({ [MCC_BASIS_KEY]: value })}>
        {MCC_BASES.map(value => <DropdownMenuRadioItem key={value} value={value}>{m(value)}</DropdownMenuRadioItem>)}
      </DropdownMenuRadioGroup>
    </DropdownMenuContent>
  </DropdownMenu>;
}

function MccTimeline({
  owner, period, domain, summary, count, generation, response, first, parts, retry, view,
  barChoice, setBarChoice, waferAccess, dispatchWaferAccess, compare, setCompare, highlights,
  highlightOpen, setHighlightOpen, highlightGeometry, setHighlightGeometry, highlightPlaced, setHighlightPlaced,
  focusHighlightSearch, setFocusHighlightSearch, highlightDraft, setHighlightDraft, refresh, summaryRefreshing,
}: {
  owner: string; period: QueryPeriod; domain: [number, number]; refresh: () => void; summaryRefreshing: boolean;
  response: SummaryReply;
  first: readonly [string, string];
  parts: ReadonlyMap<string, MccChunkPart> | undefined; retry: (key: string) => void;
  view: TimelineView; barChoice: BarChoiceState; setBarChoice: Dispatch<SetStateAction<BarChoiceState>>;
  waferAccess: WaferAccessState; dispatchWaferAccess: (event: WaferAccessEvent) => void;
  compare: CompareState; setCompare: Dispatch<SetStateAction<CompareState>>;
  highlights: ReturnType<typeof useHighlightList>;
  highlightOpen: boolean; setHighlightOpen: Dispatch<SetStateAction<boolean>>;
  highlightGeometry: FloatingGeometry; setHighlightGeometry: Dispatch<SetStateAction<FloatingGeometry>>;
  highlightPlaced: boolean; setHighlightPlaced: Dispatch<SetStateAction<boolean>>;
  focusHighlightSearch: boolean; setFocusHighlightSearch: Dispatch<SetStateAction<boolean>>;
  highlightDraft: HighlightSearchDraft; setHighlightDraft: Dispatch<SetStateAction<HighlightSearchDraft>>;
} & RecoveredSummary) {
  const selected = barChoice.bar;
  const m = useMessages(MCC_MESSAGES);
  const c = useMessages(MCC_COMPARE_MESSAGES);
  const { lang, t } = useI18n();
  const rawBasis = usePageParam(MCC_BASIS_KEY);
  const basis = rawBasis && isMccScreenBasis(rawBasis) ? rawBasis : DEFAULT_MCC_BASIS;
  const waferOn = basis === 'wafer';
  const [anchor, setAnchor] = useState<BarSelection | null>(null);
  const [refused, setRefused] = useState(false);
  const [lotNotice, setLotNotice] = useState<LotNotice>(null);
  const retireLotNotice = () => setLotNotice(null);
  const panels = useWorkspacePanels(MCC_PANELS, {
    onClosed: panel => {
      if (panel.panel !== 'compare') return;
      setCompare(initialCompare());
      setAnchor(null);
      setRefused(false);
      retireLotNotice();
    },
  });
  const compareOpen = panels.open.some(panel => panel.panel === 'compare');
  const [wasOpen, setWasOpen] = useState(compareOpen);
  if (wasOpen !== compareOpen) {
    setWasOpen(compareOpen);
    if (compareOpen) setAnchor(selected);
  }
  const byBar = useMemo(() => {
    // Search each loaded chunk once per selected id, preferring the chunk where the bar starts.
    const ids = new Set([selected?.id, anchor?.id].filter((id): id is string => id !== undefined));
    const found = new Map<string, CompareSource>();
    if (!ids.size) return found;
    const [from, to] = view.get().time ?? domain;
    const visible: CompareSource['chunk'][] = [];
    const rest: CompareSource['chunk'][] = [];
    for (const { key } of summary.chunks) {
      const part = parts?.get(key);
      if (part?.status !== 'ready') continue;
      const { chunk } = part.data;
      (chunk.from < to && chunk.to > from ? visible : rest).push(chunk);
    }
    for (const chunk of [...visible, ...rest]) {
      for (let index = 0; index < chunk.start.length; index++) {
        const id = chunk.barId(index);
        if (!ids.has(id)) continue;
        if (!found.has(id) || index >= chunk.carried) found.set(id, { id, chunk, index });
        if (index >= chunk.carried) ids.delete(id);
        if (!ids.size) return found;
      }
    }
    return found;
  }, [selected?.id, anchor?.id, summary.chunks, parts, view, domain]);
  const chosen = selected ? byBar.get(selected.id) : undefined;
  const candidate = refused ? undefined : chosen;
  const opening = anchor && !refused ? byBar.get(anchor.id) : undefined;
  const readKey = JSON.stringify([generation, summary.revision]);
  const waferIdentity = useWaferReadIdentity(readKey);
  const [askedLineId, setAskedLineId] = useState<string>();
  const [waferNoticeChunk, setWaferNoticeChunk] = useState<string>();
  const [menuRead, setMenuRead] = useState<string>();
  const [menuOwner, setMenuOwner] = useState(waferIdentity);
  if (menuOwner !== waferIdentity) {
    setMenuOwner(waferIdentity); setWaferNoticeChunk(undefined); setMenuRead(undefined);
  }
  const highlightUsesLinks = highlights.list.lines.some(line => !line.off && highlightUsesWaferData(line.target.field));
  const visitsOwed = waferAccess.status === 'refused' && waferAccess.visits && waferAccess.awaiting;
  const visits = useCompareVisits(visitsOwed || waferOn || highlightOpen || !!menuRead || !!waferNoticeChunk || highlightUsesLinks ||
    (!refused && !!(selected || opening || (compareOpen && compare.lots.length))), readKey, waferIdentity);
  const wafer = useWaferRows(waferOn, summary, first, parts, visits, lang, waferIdentity, domain,
    waferAccess, dispatchWaferAccess,
    candidate?.chunk.key, opening?.chunk.key, menuRead ?? waferNoticeChunk, highlightUsesLinks);
  const source = useCompareSource(candidate, visits, wafer);
  const original = useCompareSource(opening?.id === candidate?.id ? undefined : opening, visits, wafer);
  const { chunks: waferChunks, denied: waferDenied } = wafer;
  const selectedId = selected?.id;
  const words = useCallback((id: string, chunk: CompareSource['chunk'], index: number) => {
    if (!waferOn && id !== selectedId) return;
    const key = waferOn ? chunk.key : candidate?.chunk.key;
    const result: WaferLinkState = waferDenied || refused ? { status: 'denied' }
      : (key ? waferChunks.get(key) : undefined) ?? { status: 'loading' };
    return waferWords(result, waferOn ? index : candidate?.index ?? index, visits.visits, lang);
  }, [waferOn, selectedId, candidate, waferDenied, waferChunks, refused, visits.visits, lang]);
  const layers = useTimelineLayers(parts, summary, domain, owner, basis, lang, { rows: wafer.rows, words });
  const visibleFrom = wallClockEpochMs(first[0]), visibleTo = wallClockEpochMs(first[1]);
  const awaitingVisible = waferOn && !wafer.denied && visibleFrom !== null && visibleTo !== null && summary.chunks.some(({ key, params }) =>
    waferTimeTouches(params, [visibleFrom, visibleTo]) &&
    parts?.get(key)?.status !== 'failed' && (!wafer.chunks.has(key) || wafer.chunks.get(key)?.status === 'loading'));

  const firstSource = opening?.id === candidate?.id ? source : original;
  const linked = firstSource.status === 'linked' ? firstSource : null;
  const seed = linked?.visit.visitId;
  const firstLot = useCompareLot(compare.lots[0] ?? (compareOpen ? seed : undefined), summary, !refused);
  const secondSeed = compare.lots[1];
  const inFirst = !!secondSeed && firstLot.all.some(visit => visit.visitId === secondSeed);
  const secondLot = useCompareLot(secondSeed, summary, !refused && !inFirst);
  const duplicate = inFirst || (!!compare.lots[0] && secondLot.all.some(visit => visit.visitId === compare.lots[0]));
  const comparisonLots = useMemo(() => duplicate ? [firstLot] : [firstLot, secondLot], [duplicate, firstLot, secondLot]);
  const lotDenied = !!firstLot.denied || !!secondLot.denied;
  const denied = !!wafer.denied || lotDenied;
  const barsChanged = layers.failures.some(({ response }) => response.message === 'chunk_version_changed');
  const linkBlocked = !!wafer.denied || wafer.versionChanged.size > 0;
  if (menuRead && linkBlocked && !waferNoticeChunk) setWaferNoticeChunk(menuRead);
  else if (waferNoticeChunk && !linkBlocked && waferChunks.get(waferNoticeChunk)?.status === 'ready') setWaferNoticeChunk(undefined);
  const focusedControl = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const focused = focusedControl.current;
    if (!focused) return;
    if (!isFocusUnclaimed(focused.ownerDocument) && focused.ownerDocument.activeElement !== focused) { focusedControl.current = null; return; }
    if (!focused.isConnected || focused.matches(':disabled')) { focusedControl.current = null; timelinePlot()?.focus({ preventScroll: true }); }
  });
  const model = waferOn && !refused && !denied ? wafer.model : null;
  const placements = wafer.rows.placements;
  const plotNote = useCallback<NonNullable<TimelineProps['plotNote']>>(({ time, rowIds }) => {
    if (!model) return null;
    const away = waferAway(model, layers.data.chunks, placements, time, rowIds);
    const text = m(WAFER_NOTE[away.kind]);
    if (away.kind === 'empty') return { text };
    return { text, action: { label: m('waferAwayGo'), rowId: away.rowId } };
  }, [model, layers.data.chunks, placements, m]);

  const hasLot = (id: string) => compare.lots.includes(id) ||
    comparisonLots.some(lot => lot.all.some(visit => visit.visitId === id));
  // Only the current action can receive an answer. A settled notice cannot be recomputed by a read.
  if (lotNotice && (denied || refused)) retireLotNotice();
  else if (lotNotice && lotNotice !== 'duplicate') {
    const lotsLoading = firstLot.loading || secondLot.loading;
    if (lotNotice.revision !== summary.revision) retireLotNotice();
    else if (lotNotice.kind === 'add') {
      if (lotNotice.id === secondSeed && duplicate) setLotNotice('duplicate');
      else if (lotNotice.id !== secondSeed || !lotsLoading) retireLotNotice();
    } else if (source.status === 'linked' && source.barId === lotNotice.id) {
      if (hasLot(source.visit.visitId)) setLotNotice('duplicate');
      else if (!lotsLoading) retireLotNotice();
    } else if (source.status !== 'loading' && source.status !== 'choose') retireLotNotice();
  }
  useEffect(() => {
    if (!compareOpen || !denied || refused || wafer.retryingAccess) return;
    setCompare(initialCompare());
    setAnchor(null);
    if (lotDenied) setRefused(true);
  }, [compareOpen, denied, lotDenied, refused, wafer.retryingAccess, setCompare]);
  useEffect(() => {
    if (!compareOpen || denied || refused || !linked || !anchor) return;
    setCompare(current => current.lots.length ? current : {
      ...current, lots: [linked.visit.visitId], chosen: { visitId: linked.visit.visitId, barId: linked.barId, lotSeed: linked.visit.visitId },
    });
    setAnchor(null);
  }, [compareOpen, denied, refused, linked, anchor, setCompare]);
  useEffect(() => {
    if (anchor && selected?.id !== anchor.id && firstSource.status !== 'loading' && firstSource.status !== 'linked') setAnchor(null);
  }, [anchor, selected?.id, firstSource.status]);
  useEffect(() => {
    if (!duplicate || !secondSeed || denied) return;
    setCompare(current => current.lots[1] === secondSeed ? withCompareLots(current, current.lots.slice(0, 1)) : current);
  }, [duplicate, secondSeed, setCompare, denied]);

  const chartHome = useRef<HTMLDivElement | null>(null);
  const areaObserver = useRef<ResizeObserver | null>(null);
  const highlightTriggerRef = useRef<HTMLButtonElement>(null);
  const [panelArea, setPanelArea] = useState<FloatingArea>({ left: 0, top: 0, width: 800, height: 480 });
  const measureArea = useCallback((node: HTMLDivElement) => {
    const rect = node.getBoundingClientRect();
    const width = node.clientWidth || rect.width;
    const height = node.clientHeight || rect.height;
    if (width > 0 && height > 0) {
      setPanelArea(last => last.width === width && last.height === height
        ? last : { left: 0, top: 0, width, height });
    }
  }, []);
  const setChartHome = useCallback((node: HTMLDivElement | null) => {
    areaObserver.current?.disconnect();
    areaObserver.current = null;
    chartHome.current = node;
    if (!node) return;
    measureArea(node);
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(entries => {
        const box = entries[0]?.contentRect;
        if (box && box.width > 0 && box.height > 0) {
          setPanelArea(last => last.width === box.width && last.height === box.height
            ? last : { left: 0, top: 0, width: box.width, height: box.height });
        } else {
          measureArea(node);
        }
      });
      observer.observe(node);
      areaObserver.current = observer;
    }
  }, [measureArea]);
  useEffect(() => () => { areaObserver.current?.disconnect(); areaObserver.current = null; }, []);
  const isWaferDenied = !!wafer.denied;
  const prevWaferDenied = useRef(isWaferDenied);
  useEffect(() => {
    if (prevWaferDenied.current !== isWaferDenied) {
      prevWaferDenied.current = isWaferDenied;
      setHighlightDraft(prev => prev.picked.size ? { ...prev, picked: new Set() } : prev);
    }
  }, [isWaferDenied, setHighlightDraft]);
  const timelinePlot = () => chartHome.current?.querySelector<HTMLElement>('section[tabindex="0"]');
  const { rows } = layers.timeline;
  const rowIds = useMemo(() => new Set(rows.rows.map(row => row.id)), [rows.rows]);
  const modules = useMemo(() => new Map(summary.modules.map(module => [module.id, module])), [summary.modules]);
  const getLineMatch = useHighlightMatcher(layers.data.chunks, parts, summary.kinds, visits.visits, waferChunks, isWaferDenied);
  const formatWaferDetail = useCallback((visit: { lotId: string | null; enteredAt: number | null }) =>
    `${visit.lotId === null ? m('waferLotUnknown') : `Lot ${visit.lotId}`} · ${visit.enteredAt === null
      ? m('waferEntryUnknown') : m('highlightEntered', { time: timeText(visit.enteredAt).slice(11) })}`, [m]);
  const highlightCandidates = useMemo(
    () => buildHighlightCandidates(summary, visits.visits, !!wafer.denied, formatWaferDetail),
    [summary, visits.visits, wafer.denied, formatWaferDetail],
  );
  const waferDetailByValue = useMemo(() => {
    const map = new Map<string, string>();
    if (wafer.denied || !visits.visits) return map;
    for (const visit of visits.visits.visits) {
      if (visit.waferName === null) continue;
      const value = waferTargetId(visit);
      if (!map.has(value)) map.set(value, formatWaferDetail(visit));
    }
    return map;
  }, [wafer.denied, visits.visits, formatWaferDetail]);
  const barKind = ({ chunk, index }: { chunk: TimelineChunk; index: number }) => {
    const part = parts?.get(chunk.key);
    return part?.status === 'ready' ? summary.kinds[part.data.columns.kind[index] ?? -1] : undefined;
  };
  const moduleName = (id: string) => modules.get(id)?.name ?? id;
  const barActions: TimelineProps['barActions'] = !barsChanged ? {
    label: m('highlight'), revision: JSON.stringify([waferIdentity, basis]),
    onOpen: ({ chunk }) => {
      // Each opening asks anew: a read that failed for an earlier one is not its answer.
      wafer.retryWindow(chunk.key);
      setMenuRead(chunk.key);
    },
    onClose: () => setMenuRead(undefined),
    title: (id, location) => { const kind = barKind(location); return kind ? `${moduleName(kind.moduleId)} · ${kind.motion}` : id; },
    items: (id, location) => {
      const { chunk, index } = location;
      const kind = barKind(location);
      if (!kind) return [];
      const atLimit = highlights.list.lines.length >= MAX_HIGHLIGHT_LINES;
      const limitReason = m('highlightLimitReached', { max: formatNumber(MAX_HIGHLIGHT_LINES, lang) });
      const inList = (target: HighlightTarget) =>
        highlights.list.lines.some(line => line.target.field === target.field && line.target.value === target.value);
      const action = (target: HighlightTarget, disabledReason?: string) => {
        const effectiveReason = disabledReason ?? (atLimit && !inList(target) ? limitReason : undefined);
        return {
          id: target.field, label: target.name ? m('highlightValue', target) : m('highlightField', target),
          disabledReason: effectiveReason, onSelect: () => {
            if (effectiveReason || (highlightUsesWaferData(target.field) && linkBlocked)) return;
            const result = highlights.add(target);
            if (result.line) {
              const lineId = result.line.id;
              setAskedLineId(lineId);
              setBarChoice(current => {
                const nextStarts = new Map(current.lineStarts);
                nextStarts.set(lineId, id);
                return { ...current, lineStarts: nextStarts };
              });
            }
          },
        };
      };
      const link = !linkBlocked ? waferChunks.get(chunk.key) : undefined;
      const related = link?.status === 'ready' ? linkedVisits(link.links, index, visits.visits) : [];
      const reason = wafer.denied ? m('waferDenied') : wafer.versionChanged.size ? m('waferLinksFailed')
        : link?.status === 'ready' ? m(link.links.state[index] === MCC_LINK_STATE.none ? 'waferNone' : 'waferLinkUnknown')
        : m(!link || link.status === 'loading' ? 'waferLoading' : 'waferLinksFailed');
      const wafers = new Map(related.filter(visit => visit.waferName !== null).map(visit => [waferTargetId(visit), visit]));
      const lots = new Set(related.flatMap(visit => visit.lotId === null ? [] : [visit.lotId]));
      const linkedAction = (field: 'wafer' | 'Lot', choices: readonly { value: string; name: string; note?: string }[],
        missing: string): ChartMenuItem => {
        const [first] = choices;
        if (!first) return action({ field, value: '', name: '' }, related.length ? missing : reason);
        if (choices.length === 1) return action({ field, ...first });
        return {
          id: field, label: m('highlightField', { field }), title: m('highlightChoose', { field }),
          items: choices.map(({ value, name, note }) => ({
            ...action({ field, value, name }), id: value, label: `${field} ${name}`, note,
          })),
        };
      };
      return [
        linkedAction('wafer', [...wafers].map(([value, visit]) => ({
          value, name: visit.waferName ?? '',
          note: formatWaferDetail(visit),
        })), m('waferNameUnknown')),
        linkedAction('Lot', [...lots].map(name => ({ value: name, name })), m('waferLotUnknown')),
        action({ field: 'Module', value: kind.moduleId, name: moduleName(kind.moduleId) }),
        action({ field: 'Motion', value: kind.motion, name: kind.motion }),
      ];
    },
  } : undefined;
  const jumpRow = (bar: CompareBarInput, visitId: string) => {
    const mod = modules.get(bar.moduleId);
    const id = basis === 'wafer' ? waferRowId(visitId) : mod && mccKindRowId(basis, mod, bar.motion,
      modules.get(bar.fromId ?? '')?.type, modules.get(bar.toId ?? '')?.type);
    return id && rowIds.has(id) ? id : undefined;
  };
  const visitRow = waferOn && selected?.visitId ? waferRowId(selected.visitId) : undefined;
  const visitIndex = visitRow === undefined ? undefined : rows.rows.findIndex(row => row.id === visitRow);
  const placed = useMemo(() => selected?.start !== undefined && layers.data.chunks.some(chunk => {
    const placement = rows.placements.get(chunk.key);
    if (!placement) return false;
    const bar = chunk.start.findIndex((_start, i) => chunk.barId(i) === selected.id);
    if (bar < 0) return false;
    if ('bar' in placement) {
      return placement.bar.some((index, copy) => index === bar && (visitIndex === undefined || placement.row[copy] === visitIndex));
    }
    const row = placement.row[bar] ?? TIMELINE_NO_ROW;
    return visitIndex === undefined ? row < rows.rows.length : row === visitIndex;
  }), [selected, layers.data.chunks, rows, visitIndex]);
  const start = selected?.start;
  const targetChunk = start === undefined || placed || denied || refused ? undefined : summary.chunks.find(({ params }) => {
    const from = wallClockEpochMs(params.from), to = wallClockEpochMs(params.to);
    return from !== null && to !== null && from <= start && start < to;
  });
  const targetBars = targetChunk && parts?.get(targetChunk.key);
  const targetLinks = targetChunk && waferOn ? waferChunks.get(targetChunk.key) : undefined;
  const finding = !targetBars || targetBars.status === 'waiting' || targetBars.status === 'reading'
    || targetBars.status === 'ready' && targetLinks?.status === 'loading' &&
      targetBars.data.chunk.start.some((_start, i) => targetBars.data.chunk.barId(i) === selected?.id);
  const jumpNotice = targetChunk ? finding ? 'jumpPending' : 'jumpMissing' : undefined;
  const failures = useMemo(() => describeFailures(layers.failures), [layers.failures]);
  const chunkQuality = useMemo(() => differingQuality(response, layers.quality), [response, layers.quality]);
  const complete = layers.data.chunks.length === summary.chunks.length;
  const chooseBar = (id: string | null) => {
    if (compareOpen && id !== null) setLotNotice({ kind: 'select', id, revision: summary.revision });
    else retireLotNotice();
    setBarChoice({ bar: id === null ? null : { id, revision: summary.revision }, lineStarts: new Map() });
  };
  const stepHighlightLine = (lineId: string, barId: string | undefined) => {
    if (!barId || !view.revealBar(barId)) return;
    setAskedLineId(lineId);
    chooseBar(barId);
  };
  const chunkKeys = useMemo(() => summary.chunks.map(chunk => chunk.key), [summary.chunks]);
  const waferLinkStatuses = useMemo(() => {
    const map = new Map<string, 'waiting' | 'reading' | 'ready' | 'failed'>();
    for (const [key, part] of wafer.linkParts) map.set(key, part.status);
    return map;
  }, [wafer.linkParts]);
  const chosenStart = chosen ? chosen.chunk.start[chosen.index] : undefined;
  const barLineData = useMemo<BarLineProjectionData>(() => ({
    chunkKeys,
    modules,
    parts,
    barsFailed: layers.failures.length > 0,
  }), [chunkKeys, modules, parts, layers.failures.length]);
  const waferLineData = useMemo<WaferLineProjectionData>(() => ({
    visits: visits.visits,
    visitsStatus: visits.status,
    waferDenied: isWaferDenied,
    waferChunks,
    waferLinkStatuses,
    waferLost: wafer.lost,
    waferNeedsSummary: wafer.needsSummary,
    waferDetailByValue,
  }), [
    visits.visits, visits.status, isWaferDenied, waferChunks, waferLinkStatuses,
    wafer.lost, wafer.needsSummary, waferDetailByValue,
  ]);
  const lineContentCacheRef = useRef<{
    byId: Map<string, {
      line: HighlightLineContent['line'];
      match: HighlightLineContent['match'] | undefined;
      barData: BarLineProjectionData;
      waferData: WaferLineProjectionData | undefined;
      content: HighlightLineContent;
    }>;
    list: readonly HighlightLineContent[];
  }>({ byId: new Map(), list: [] });
  const lineContents = useMemo<readonly HighlightLineContent[]>(() => {
    const prev = lineContentCacheRef.current;
    const nextById = new Map<string, {
      line: HighlightLineContent['line'];
      match: HighlightLineContent['match'] | undefined;
      barData: BarLineProjectionData;
      waferData: WaferLineProjectionData | undefined;
      content: HighlightLineContent;
    }>();
    let unchanged = prev.list.length === highlights.list.lines.length;
    const nextList: HighlightLineContent[] = highlights.list.lines.map((line, index) => {
      const usesWafer = highlightUsesWaferData(line.target.field);
      const refused = usesWafer && isWaferDenied;
      const match = refused ? undefined : getLineMatch(line);
      const lineWaferData = usesWafer ? waferLineData : undefined;
      const cached = prev.byId.get(line.id);
      const content = cached
        && cached.line === line
        && cached.match === match
        && cached.barData === barLineData
        && cached.waferData === lineWaferData
        ? cached.content
        : projectHighlightLineContent(line, match, barLineData, lineWaferData);
      nextById.set(line.id, { line, match, barData: barLineData, waferData: lineWaferData, content });
      if (unchanged && prev.list[index] !== content) unchanged = false;
      return content;
    });
    const list = unchanged ? prev.list : nextList;
    lineContentCacheRef.current = { byId: nextById, list };
    return list;
  }, [highlights.list.lines, isWaferDenied, getLineMatch, barLineData, waferLineData]);
  const painted = useMemo(() => {
    if (!lineContents.length && !highlights.list.grey) return undefined;
    const paintLines: PaintHighlightLine[] = [];
    for (const item of lineContents) {
      if (item.status === 'refused' || item.label === null) continue;
      paintLines.push({
        id: item.id,
        label: item.label,
        color: item.line.color,
        off: item.line.off,
        match: item.match,
      });
    }
    if (!paintLines.some(line => !line.off) && !highlights.list.grey) return undefined;
    return paintHighlights(layers.timeline.paint, paintLines, highlights.list.grey, m('highlightAll'));
  }, [lineContents, highlights.list.grey, layers.timeline.paint, m]);
  const summaryByLineId = useMemo(
    () => new Map(painted?.lines.map(entry => [entry.id, entry]) ?? []),
    [painted],
  );
  const highlightLineViews = useMemo<HighlightLineView[]>(
    () => lineContents.map(content => projectHighlightLineWalk(
      content,
      {
        placements: rows.placements,
        selectedBarId: barChoice.lineStarts.get(content.id) ?? selected?.id ?? null,
        chosenStart,
      },
      summaryByLineId.get(content.id),
    )),
    [lineContents, rows.placements, barChoice.lineStarts, selected?.id, chosenStart, summaryByLineId],
  );
  const currentLineView = (askedLineId ? highlightLineViews.find(item => item.id === askedLineId) : undefined)
    ?? highlightLineViews.find(item => !item.line.off);
  const currentLineUsesLinks = !!currentLineView && highlightUsesWaferData(currentLineView.field);
  const onHighlightCount = highlights.list.lines.filter(line => !line.off).length;
  const computeInitialHighlightGeometry = (): FloatingGeometry => {
    const box = chartHome.current?.getBoundingClientRect();
    const canvasRect = chartHome.current?.querySelector('canvas[role="img"]')?.getBoundingClientRect();
    const gutter = 208;
    const rightInset = 12;
    const hasBox = !!box && box.width > 0 && box.height > 0;
    const area: FloatingArea = hasBox ? { left: 0, top: 0, width: box.width, height: box.height } : panelArea;
    const hasCanvas = hasBox && !!canvasRect && canvasRect.width > gutter + rightInset && canvasRect.height > 0;
    const plotRect = hasCanvas
      ? {
        left: canvasRect.left - box.left + gutter,
        top: canvasRect.top - box.top,
        width: canvasRect.width - gutter - rightInset,
        height: canvasRect.height,
      }
      : { left: gutter, top: 72, width: Math.max(320, area.width - gutter - rightInset), height: Math.max(240, area.height - 112) };

    const barRects: HighlightBarRect[] = [];
    const { time, topRowId, rowHeight } = view.get();
    const [from, to] = time ?? domain;
    const span = to - from;
    if (span > 0 && rows.rows.length > 0) {
      const high = rowHeight === 'all' ? Math.max(1.5, Math.min(24, plotRect.height / rows.rows.length)) : rowHeight;
      const topIdx = Math.max(0, topRowId ? rows.rows.findIndex(r => r.id === topRowId) : 0);
      const activeIds = new Set<string>();
      for (const item of highlightLineViews) {
        if (item.line.off || item.status === 'refused') continue;
        for (const bar of item.matches) activeIds.add(bar.id);
      }
      for (const chunk of layers.data.chunks) {
        if (chunk.to <= from || chunk.from >= to) continue;
        const placement = rows.placements.get(chunk.key);
        if (!placement) continue;
        const addRect = (barIdx: number, rowIdx: number) => {
          const id = chunk.barId(barIdx);
          const isChosen = id === selected?.id;
          if (!isChosen && !activeIds.has(id)) return;
          const s = chunk.start[barIdx] ?? 0, e = chunk.end[barIdx] ?? 0;
          if (e <= from || s >= to) return;
          const y = plotRect.top + (rowIdx - topIdx) * high;
          if (y + high <= plotRect.top || y >= plotRect.top + plotRect.height) return;
          barRects.push({
            x: plotRect.left + ((s - from) / span) * plotRect.width,
            to: plotRect.left + ((e - from) / span) * plotRect.width,
            y,
            bottom: y + high,
            chosen: isChosen,
          });
        };
        if ('bar' in placement) {
          for (let i = 0; i < placement.bar.length; i++) addRect(placement.bar[i] ?? 0, placement.row[i] ?? -1);
        } else {
          for (let i = 0; i < chunk.start.length; i++) {
            const r = placement.row[i] ?? TIMELINE_NO_ROW;
            if (r < rows.rows.length) addRect(i, r);
          }
        }
      }
    }
    return chooseHighlightWindowGeometry(area, plotRect, barRects);
  };
  const closeHighlightWindow = () => {
    setHighlightOpen(false);
    setFocusHighlightSearch(false);
    setHighlightDraft(EMPTY_HIGHLIGHT_DRAFT);
    highlightTriggerRef.current?.focus({ preventScroll: true });
  };
  const toggleHighlightWindow = () => {
    if (highlightOpen) {
      closeHighlightWindow();
      return;
    }
    if (!highlightPlaced) setHighlightGeometry(computeInitialHighlightGeometry());
    if (visits.status === 'visits-failed' && !(visits.read.status === 'error' && visits.read.response.outcome === 'too_large')) {
      visits.read.retry();
    }
    setFocusHighlightSearch(true);
    setHighlightOpen(true);
  };
  const undoFromHighlightWindow = () => {
    view.undo?.();
  };
  const highlightTrigger = <Button ref={highlightTriggerRef} type="button" size="toolbar" variant="toggle"
    data-highlight-trigger=""
    aria-pressed={highlightOpen} aria-expanded={highlightOpen}
    onClick={toggleHighlightWindow}>
    <Highlighter className="size-3.5" aria-hidden />
    <span>{m('highlight')}</span>
    {onHighlightCount > 0 && <span className="tabular-nums">{formatNumber(onHighlightCount, lang)}</span>}
  </Button>;
  const retryAction = (action: () => void, label = m('retryWafer'), disabled = false) =>
    <Button type="button" variant="outline" size="toolbar" disabled={disabled} onClick={action}>{label}</Button>;
  // Each Retry asks again for what its own question needs: the comparison for the chosen bar's window, the timeline for its windows.
  // The wafer links are one shared access, so a refusal of them is the one thing that both ask for again.
  const retryWaferAccess = () => {
    if (compareOpen && !refused) setAnchor(selected);
    wafer.retryAccess();
  };
  const retryComparison = () => {
    if (compareOpen) setAnchor(selected);
    setRefused(false);
    if (!wafer.denied) {
      if (chosen) wafer.retryWindow(chosen.chunk.key);
      return;
    }
    setWaferNoticeChunk(undefined);
    wafer.retryAccess();
  };
  const refreshFromComparison = () => {
    if (compareOpen) setAnchor(selected);
    setRefused(false);
    setWaferNoticeChunk(undefined);
    refresh();
  };
  const timelineAccessRecovery = waferAccessRecovery(wafer.access, {
    message: m('waferDenied'),
    retryLabel: m('retryWafer'),
    refreshLabel: m('refreshSummary'),
    onRetry: retryWaferAccess,
    onRefreshSummary: refresh,
    summaryRefreshing,
  });
  const compareAccessRecovery = waferAccessRecovery(wafer.access, {
    message: c('forbidden'),
    retryLabel: m('retryWafer'),
    refreshLabel: m('refreshSummary'),
    onRetry: retryComparison,
    onRefreshSummary: refreshFromComparison,
    summaryRefreshing,
  });
  const accessNotice = compareAccessRecovery
    ? <p role="alert" aria-busy={compareAccessRecovery.busy || undefined} className="p-3 text-text-warning-label">
        {compareAccessRecovery.message}{' '}
        {retryAction(compareAccessRecovery.onRetry, compareAccessRecovery.retryLabel, compareAccessRecovery.busy)}
        {compareAccessRecovery.onRefreshSummary && compareAccessRecovery.refreshLabel && (
          <> {retryAction(compareAccessRecovery.onRefreshSummary, compareAccessRecovery.refreshLabel, compareAccessRecovery.busy)}</>
        )}
      </p>
    : <p role="alert" className="p-3 text-text-warning-label">{c('forbidden')} {retryAction(retryComparison)}</p>;
  const linkRefused = !!timelineAccessRecovery;
  const linkChanged = wafer.needsSummary || wafer.versionChanged.size > 0;
  const linkFailed = visits.status === 'visits-failed' || wafer.lost.length > 0;
  const showWaferNotice = waferOn || highlightUsesLinks || waferNoticeChunk !== undefined;
  const waferNotice = !showWaferNotice ? null : timelineAccessRecovery ? timelineAccessRecovery.message
    : visits.status === 'visits-failed' ? m('waferVisitsFailed')
    : linkChanged || linkFailed ? m('waferLinksFailed') : null;
  const retryLinks = visits.status === 'visits-failed' ? visits.read.retry : () => wafer.retry(wafer.lost);
  const waferRecovery = timelineAccessRecovery ? <>
    {retryAction(timelineAccessRecovery.onRetry, timelineAccessRecovery.retryLabel, timelineAccessRecovery.busy)}
    {timelineAccessRecovery.onRefreshSummary && timelineAccessRecovery.refreshLabel
      && retryAction(timelineAccessRecovery.onRefreshSummary, timelineAccessRecovery.refreshLabel, timelineAccessRecovery.busy)}
  </> : <>
    {linkFailed && retryAction(retryLinks, highlightUsesLinks ? c('retry') : m('retryWafer'))}
    {linkChanged && retryAction(refresh, m('refreshSummary'))}
  </>;
  const highlightLine = currentLineView && <span className="flex flex-wrap items-center gap-1"
    onFocus={e => { if (e.target instanceof HTMLElement) focusedControl.current = e.target; }}
    onBlur={e => {
      // A window switch keeps the control active, and a control that went away did not lose focus to the person.
      const left = e.relatedTarget instanceof Node ? !e.currentTarget.contains(e.relatedTarget)
        : e.target.isConnected && !e.target.matches(':disabled') && e.target.ownerDocument.activeElement !== e.target;
      if (left) focusedControl.current = null;
    }}>
    {currentLineView.status === 'refused' ? (
      <span role="status" aria-busy={wafer.retryingAccess || undefined}>{m('highlightField', { field: currentLineView.field })} · {m('waferDenied')}{currentLineView.line.off && <> · {m('highlightOff')}</>}</span>
    ) : currentLineView.count === 0 ? (
      <span role="status">{m('highlightValue', { field: currentLineView.field, name: currentLineView.name ?? '' })} · {
        currentLineView.status === 'reading' ? m('highlightLoading')
          : currentLineView.status === 'failed' || currentLineView.status === 'partial' ? m('highlightPartial')
          : m('highlightNoMatch')
      }{currentLineView.line.off && <> · {m('highlightOff')}</>}</span>
    ) : <>
      <span role="status">{m('highlightValue', { field: currentLineView.field, name: currentLineView.name ?? '' })} · {m('highlightCount', { count: formatNumber(currentLineView.count, lang) })}
        {currentLineView.status === 'reading' && <> · {m('highlightLoading')}</>}
        {(currentLineView.status === 'failed' || currentLineView.status === 'partial') && <> · {m('highlightPartial')}</>}
        {currentLineView.line.off && <> · {m('highlightOff')}</>}</span>
      <Button type="button" variant="ghost" size="toolbar" aria-label={m('highlightPrevious')} disabled={!currentLineView.previousBarId}
        onClick={() => stepHighlightLine(currentLineView.id, currentLineView.previousBarId)}><ChevronLeft className="size-3.5" aria-hidden /></Button>
      {currentLineView.position !== null
        && <span>{formatNumber(currentLineView.position, lang)}/{formatNumber(currentLineView.count, lang)}</span>}
      <Button type="button" variant="ghost" size="toolbar" aria-label={m('highlightNext')} disabled={!currentLineView.nextBarId}
        onClick={() => stepHighlightLine(currentLineView.id, currentLineView.nextBarId)}><ChevronRight className="size-3.5" aria-hidden /></Button>
    </>}
    <Button type="button" variant="ghost" size="toolbar" onClick={() => highlights.remove(currentLineView.id)}>{m('highlightRemove')}</Button>
    {currentLineUsesLinks && waferNotice && waferRecovery}
  </span>;
  useEffect(() => {
    if (!complete || !selected || selected.revision === summary.revision) return;
    // A changed version may remove the chosen bar. Only a complete read proves absence.
    const exists = layers.data.chunks.some(chunk => chunk.start.some((_start, index) => chunk.barId(index) === selected.id));
    const reconciled = exists ? { ...selected, revision: summary.revision } : null;
    setBarChoice(current => current.bar === selected ? { ...current, bar: reconciled } : current);
  }, [complete, selected, summary.revision, layers.data.chunks, setBarChoice]);
  const empty = complete && layers.data.chunks.every(chunk => chunk.start.length === 0) && !layers.gaps.length;
  const describeGap = (gap: (typeof layers.gaps)[number]) => m('gapDetail', {
    module: gap.module ?? m('allModules'), ...statusTimes(gap.from, gap.to),
  });
  const describeWindow = ({ from, to }: { from: number; to: number }) => m('chunkPeriod', statusTimes(from, to));
  const [firstGap] = layers.gaps;
  const moreGaps = m('moreGaps', { count: formatNumber(layers.gaps.length - 1, lang) });
  const duration = formatPeriodLength(period, lang) ?? '';
  const status = <div role="status" className="mb-2 flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 text-xs text-text-secondary">
    <span>{m('period', { ...statusTimes(period.fromMs, period.toMs), duration })}</span>
    <span>{m(count === 1 ? 'oneMotion' : 'count', { count: formatNumber(count, lang) })}</span>
    <DataTrustIndicator trust={response.trust} assessments={response.assessments} showWithoutTrust />
    {firstGap && <span className="inline-flex min-w-0 flex-wrap items-center gap-x-1 text-text-warning-label">
      <span>{m('gap')} · {describeGap(firstGap)}</span>
      {layers.gaps.length > 1 && <> · <WindowDisclosure label={m('gap')} buttonLabel={moreGaps} accessibleName={`${m('gap')} · ${moreGaps}`}>
        {layers.gaps.map(gap => <li key={gap.id}>{describeGap(gap)}</li>)}
      </WindowDisclosure></>}
    </span>}
    {chunkQuality.length > 0 && <WindowDisclosure label={m('windowQuality')}>
      {chunkQuality.map(window => <li key={window.key} className="flex flex-wrap items-center gap-x-1">
        <span>{describeWindow(window)}</span>
        <DataTrustIndicator trust={window.response.trust} assessments={window.response.assessments}
          subjectLabel={describeWindow(window)} showWithoutTrust />
      </li>)}
    </WindowDisclosure>}
  </div>;
  const loading = !(waferOn && wafer.denied) && (!parts || (!layers.data.chunks.length && !layers.failures.length));
  if (loading && !compareOpen) return <>{status}<LoadingBlock /></>;
  const chart = <MccChart home={setChartHome} start={[waferOn, wafer.model, wafer.rows.placements, parts, view, domain, !awaitingVisible, undefined, placed ? visitRow : undefined]}
    renderTimeline={pending => loading ? <LoadingBlock /> : empty && !waferOn
      ? <StateMessage icon={<Inbox className="size-4" aria-hidden />} title={m('empty')} />
      : <Timeline ariaLabel={m('timeline')} {...layers.timeline} view={view} timeMark plotNote={model && !pending ? plotNote : undefined} selectedBarId={selected?.id ?? null}
          paint={painted?.paint ?? layers.timeline.paint} toolbarStart={highlightTrigger} barActions={barActions} selectionActions={highlightLine}
          onSelectBar={chooseBar}
          keepSelectedRowOnResize={compareOpen} fill showBarTable={false} leastSpan={1_000} rowHeader={<BasisControl basis={basis} />} />}>
    {highlightOpen && <HighlightWindow
      area={panelArea}
      geometry={highlightGeometry}
      onGeometryChange={next => { setHighlightGeometry(next); setHighlightPlaced(true); }}
      onClose={closeHighlightWindow}
      onUndo={undoFromHighlightWindow}
      focusSearchOnOpen={focusHighlightSearch}
      onFocusedSearch={() => setFocusHighlightSearch(false)}
      draft={highlightDraft}
      onDraftChange={setHighlightDraft}
      lines={highlightLineViews}
      grey={highlights.list.grey}
      candidates={highlightCandidates}
      waferDenied={isWaferDenied}
      accessRecovery={timelineAccessRecovery}
      visitsStatus={visits.status}
      visitsTooLarge={visits.read.status === 'error' && visits.read.response.outcome === 'too_large'}
      linksFailed={wafer.lost.length > 0}
      linksVersionChanged={linkChanged}
      onRetryVisits={visits.read.retry}
      onRetryLinks={() => wafer.retry(wafer.lost)}
      onRefreshSummary={refresh}
      onAddMany={targets => {
        const result = highlights.addMany(targets);
        if (result.lines[0]) setAskedLineId(result.lines[0].id);
        return result;
      }}
      onMove={highlights.move}
      onRecolor={highlights.recolor}
      onSetOff={highlights.setOff}
      onRemove={highlights.remove}
      onSetGrey={highlights.setGrey}
      onStep={stepHighlightLine}
    />}
    {jumpNotice === 'jumpPending' && <p role="status">{c('jumpPending')}</p>}
    {jumpNotice === 'jumpMissing' && <p role="status">{c('jumpMissing')} <Button type="button" variant="link" size="toolbar" onClick={refresh}>{m('refreshSummary')}</Button></p>}
    {failures.map(({ id, windows }) => {
      const first = windows[0];
      return <div key={id}>
        {first.response.message === 'chunk_version_changed'
          ? <StateMessage compact tone="warning" icon={<TriangleAlert className="size-4" aria-hidden />}
              title={m('changedChunk')} action={<Button type="button" variant="outline" size="toolbar" onClick={refresh}>{m('refreshSummary')}</Button>} />
          : <OutcomeView compact response={first.response} onRetry={() => windows.forEach(({ key }) => retry(key))}>
              {() => null}
            </OutcomeView>}
        <WindowDisclosure label={m('failedWindows')} accessibleName={`${m('failedWindows')} · ${describeWindow(first)}`}>
          {windows.map(window => <li key={window.key}>
            {describeWindow(window)}
            {window.response.correlationId && <span className="block">{t('correlationId')} {window.response.correlationId}</span>}
          </li>)}
        </WindowDisclosure>
      </div>;
    })}
    {waferNotice && !(currentLineUsesLinks && highlightLine) && <StateMessage compact tone="warning"
      icon={<TriangleAlert className="size-4" aria-hidden />} title={waferNotice} action={waferRecovery} />}
  </MccChart>;
  return <>
    {status}
    <DeclaredWorkspace {...declaredWorkspace({
      key: 'mcc-timeline', label: MCC_MESSAGES.timeline, mode: 'fit',
      primary: 'timeline', roles: { timeline: { title: MCC_MESSAGES.timeline, render: () => chart } },
      layout: tabs('timeline'),
      panels, add: true,
      bodies: { compare: {
        title: MCC_COMPARE_MESSAGES.title, placement: { below: 60 },
        render: () => refused || denied
          ? accessNotice
          : !visits.read.requestReady ? <LoadingBlock /> : <Suspense fallback={<LoadingBlock />}>
              <ComparePanel state={compare} setState={setCompare} lots={comparisonLots} knownVisits={visits.visits?.visits ?? []}
                source={anchor ? firstSource : source} opening={!!anchor && firstSource.status === 'loading'}
                sameLot={lotNotice === 'duplicate'}
                summary={summary} owner={owner} domain={domain} onReloadSummary={refresh} accessNotice={accessNotice}
                onChoose={retireLotNotice}
                onCompareAction={retireLotNotice}
                onRemoveLot={seed => {
                  retireLotNotice();
                  setCompare(current => withCompareLots(current, current.lots.filter(id => id !== seed)));
                }}
                onAdd={(id, barId) => {
                  setAnchor(null);
                  if (hasLot(id)) {
                    setLotNotice('duplicate');
                    return;
                  }
                  if (compare.lots.length) setLotNotice({ kind: 'add', id, revision: summary.revision });
                  else retireLotNotice();
                  setCompare(current => {
                    if (current.lots.includes(id)) return current;
                    const next = withCompareLots(current, [...current.lots.slice(0, 1), id]);
                    return current.lots.length || !barId ? next : {
                      ...next, chosen: { visitId: id, barId, lotSeed: id },
                    };
                  });
                }}
                jumpRow={jumpRow}
                missingRowReason={waferOn && visits.status !== 'ready'
                  ? (visits.status === 'visits-failed' ? m('waferVisitsFailed') : c('loading')) : c('jumpMissing')}
                onJump={(bar, visitId, row) => {
                  retireLotNotice();
                  const focusIsInTimeline = timelinePlot() && chartHome.current?.contains(document.activeElement);
                  // A focused reveal supersedes the saved stack scroll. If focus is already here, skip its tab handoff.
                  flushSync(() => panels.show('timeline', {
                    ...(!focusIsInTimeline && { focus: true }),
                    restoreHidden: true, exitMaximize: true,
                  }));
                  if (!view.revealBar(bar.id, { by: 'person', step: true, row })) {
                    const [from, to] = view.get().time ?? domain;
                    const half = (to - from) / 2;
                    const middle = (bar.start + bar.end) / 2;
                    // Match Timeline's reveal threshold for a bar whose placement is still unread.
                    const inView = Math.min(bar.end, to) - Math.max(bar.start, from) >= Math.min(bar.end - bar.start, (to - from) / 50);
                    view.set({ topRowId: row, ...(inView ? {} : { time: [middle - half, middle + half] as const }) }, { by: 'person' });
                  }
                  setBarChoice({ bar: { id: bar.id, revision: summary.revision, start: Math.max(bar.start, domain[0]), visitId }, lineStarts: new Map() });
                  timelinePlot()?.focus();
                }} />
            </Suspense>,
      } },
    })} />
  </>;
}

function MccChart({ home, start, children, renderTimeline }: {
  home: Ref<HTMLDivElement>; start: Parameters<typeof useWaferStart>; children: ReactNode; renderTimeline: (pending: boolean) => ReactNode;
}) {
  // The dock commits its chart independently. Start after the renderer has received the new rows.
  const [pending, setPending] = useState(true);
  const [enabled, model, placements, parts, view, domain, ready, , preferredRow] = start;
  const cancel = useWaferStart(enabled, model, placements, parts, view, domain, ready, setPending, preferredRow);
  return <div ref={home} className="relative flex h-full min-h-0 flex-col" onWheelCapture={cancel} onPointerDownCapture={cancel} onKeyDownCapture={cancel}>
    {children}
    {renderTimeline(pending)}
  </div>;
}

import { Fragment, lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type ReactNode, type Ref, type SetStateAction } from 'react';
import { flushSync } from 'react-dom';
import { ChevronDown, ChevronLeft, ChevronRight, CircleHelp, Highlighter, Inbox, TriangleAlert } from 'lucide-react';
import { formatDateTime, formatNumber, formatPeriodLength, isAnswered, wallClockEpochMs, type ApiResponse, type ColumnarRows } from '@ap/contracts';
import {
  DataTrustIndicator, DeclaredWorkspace, LoadingBlock, OutcomeView, PageKeyWarning, PlatformPage, QueryView, StateMessage, Timeline,
  declaredWorkspace, panelSlots, tabs, timelinePaletteRgb, usePageKeyRules, useTimelineViewWithState, useWorkspacePanels, TIMELINE_NO_ROW,
  type AxisRange, type ChartMenuItem, type FloatingArea, type FloatingGeometry, type TimelineChunk, type TimelineProps, type TimelineView,
} from '@ap/components';
import { useI18n, useMenuQuery, useMessages, usePageParam, usePlatformSelector, useProtectedChunks, useQueryContext, type QueryState } from '@ap/kernel';
import { Button, DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger, Popover, PopoverContent, PopoverTrigger, isFocusUnclaimed, useFocusHome } from '@ap/ui';
import { oklab, readColorToken } from '@ap/ui/theme';
import { DEFAULT_MCC_BASIS, MCC_BASES, MCC_BASIS_KEY, isMccScreenBasis, type MccScreenBasis } from './basis';
import { MCC_RANGE_KEY, formatMccRange, parseMccRange } from './range';
import { RangeControl } from './RangeControl';
import { BarListPanel } from './BarListPanel';
import { BarScatterPanel } from './BarScatterPanel';
import { resolveExtraSelectedBar, selectRangeBars } from './rangeBars';
import { mccKindRowId } from './rowBases';
import type { CompareBarInput } from './compare/rows';
import { mcc, type MccSummaryRow } from './endpoints';
import { MCC_COMPARE_MESSAGES, MCC_MESSAGES } from './messages';
import { decodeMccBars, readMccSummary, type MccSummary, type MccSummaryPeriod } from './summary';
import {
  EMPTY_WAFER_SURFACE_READ, useStableWaferChunks, useWaferReadIdentity, useWaferRows, useWaferStart, waferTimeTouches,
  type WaferSurfaceRead,
} from './useWaferRows';
import { waferAway, waferRowId, waferWords, type WaferLinkState } from './waferRows';
import { describeFailures, differingQuality, useTimelineLayers, type MccChunkPart } from './timelineLayers';
import type { CompareState } from './compare/ComparePanel';
import { useCompareLot, useCompareSource, useCompareVisits, type CompareSource } from './compare/useCompareReads';
import { highlightUsesWaferData, linkedVisits, paintHighlights, waferTargetId, type HighlightTarget, type PaintHighlightLine } from './barHighlight';
import { MAX_HIGHLIGHT_LINES } from './highlightList';
import {
  projectHighlightLineContent, projectHighlightLineWalk, WAFER_CAUSES, waferProblems,
  type BarLineProjectionData, type HighlightLineContent, type HighlightLineView, type WaferLineProjectionData,
} from './highlightLineView';
import type { HighlightColor } from './highlightColors';
import { useHighlightColors } from './useHighlightColors';
import { createHighlightState, useHighlightList, useHighlightMatcher } from './useHighlightList';
import {
  buildHighlightCandidates, chooseHighlightWindowGeometry, HIGHLIGHT_WINDOW_DEFAULT, type HighlightBarRect,
} from './highlightSearch';
import { EMPTY_HIGHLIGHT_DRAFT, HighlightWindow, type HighlightSearchDraft } from './HighlightWindow';
import type { ChosenBarTarget } from './HighlightCandidateBrowser';
import { MCC_LINK_STATE } from './waferLinks';

const UNREAD_CHUNK: ColumnarRows = { count: 0, columns: {} };
const EMPTY_WAFER_CHUNKS: ReadonlyMap<string, WaferLinkState> = new Map();
const WAFER_NOTE = {
  above: 'waferAwayAbove', below: 'waferAwayBelow', none: 'waferAwayNone', unknown: 'waferAwayUnknown', empty: 'waferAwayEmpty',
} as const;
const LAST_TWENTY_MINUTES = 20 * 60_000;
const ComparePanel = lazy(() => import('./compare/ComparePanel'));
const MCC_PANELS = panelSlots({ source: { role: 'timeline', saved: 'always' }, keep: { query: 'pinned' }, panels: { compare: {}, bars: {}, scatter: {} } });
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
  const period = useMemo(() => {
    const fromMs = from && wallClockEpochMs(from), toMs = to && wallClockEpochMs(to);
    return from && to && typeof fromMs === 'number' && typeof toMs === 'number' && fromMs < toMs ? { from, to, fromMs, toMs } : null;
  }, [from, to]);
  const pageKeyRules = useMemo(() => [
    { key: MCC_BASIS_KEY, label: MCC_MESSAGES.basis, valid: isMccScreenBasis },
    {
      key: MCC_RANGE_KEY,
      label: MCC_MESSAGES.range,
      valid: (raw: string) => {
        const parsed = parseMccRange(raw);
        if (!parsed) return false;
        return !period || (parsed[0] >= period.fromMs && parsed[1] <= period.toMs);
      },
    },
  ], [period]);
  const { invalid, sentences, recover } = usePageKeyRules(pageKeyRules);

  if (invalid) return <PageKeyWarning sentences={sentences} onRecover={recover} />;
  if (!equipment) return <><ClearMccView /><StateMessage icon={<CircleHelp className="size-4" aria-hidden />} title={m('chooseEquipment')} /></>;
  const owner = JSON.stringify([user, equipment, from, to, scopeId, revision]);
  return <MccRead key={owner} owner={owner} period={period} />;
}

const MCC_VIEW_TAB_KEY = 'mcc';

function ClearMccView() {
  useTimelineViewWithState({ tabKey: MCC_VIEW_TAB_KEY, tabRevision: null }, createHighlightState);
  return null;
}

function MccRead({ owner, period }: { owner: string; period: QueryPeriod | null }) {
  const query = useMenuQuery(mcc.summary, {});
  const resultHome = useFocusHome<HTMLDivElement>();
  return <div className="flex min-h-0 flex-1 flex-col" {...resultHome}>
    {period
      ? <MccQuery owner={owner} period={period} query={query} />
      : <><ClearMccView /><QueryView query={query} fill>{() => null}</QueryView></>}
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
  const summaryDenied = response?.outcome === 'forbidden';
  const chunks = useProtectedChunks(mcc.bars, {
    chunks: summaryDenied ? [] : accepted?.summary.chunks ?? [],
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
  const denied = summaryDenied || chunks.status === 'denied';
  const { view, state: highlightState } = useTimelineViewWithState({
    initial: { time: initialTime }, tabKey: MCC_VIEW_TAB_KEY, tabRevision: denied ? null : owner,
  }, createHighlightState);
  if (summaryDenied) return <QueryView query={query} fill>{() => null}</QueryView>;
  if (chunks.status === 'denied') return <OutcomeView response={chunks.response} onRetry={chunks.retry}>{() => null}</OutcomeView>;
  // Every answered summary goes through the same content slot, including a body the parser cannot use.
  const result = response?.outcome === 'empty' ? { ...query, response: { ...response, outcome: 'ok' as const } } : query;
  return <MccPlace owner={owner} period={period} domain={domain} view={view} highlightState={highlightState} onVisibleTime={setVisibleTime}
    query={result} accepted={rows !== null && parsed?.current ? accepted : undefined}
    first={first} parts={chunks.status === 'open' ? chunks.parts : undefined} retry={chunks.retry} />;
}

type TimelineViewState = ReturnType<TimelineView['get']>;

function MccPlace({ view, highlightState, onVisibleTime, query, accepted, ...timeline }: {
  view: TimelineView;
  highlightState: ReturnType<typeof createHighlightState>;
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
  // This view, selection and highlight list live with the authorized applied query, across every summary outcome.
  const [barChoice, setBarChoice] = useState<BarChoiceState>(EMPTY_BAR_CHOICE);
  const [compare, setCompare] = useState(initialCompare);
  const highlights = useHighlightList(view, highlightState);
  const [highlightOpen, setHighlightOpen] = useState(false);
  const [highlightGeometry, setHighlightGeometry] = useState<FloatingGeometry>({ x: 212, y: 76, ...HIGHLIGHT_WINDOW_DEFAULT });
  const [highlightPlaced, setHighlightPlaced] = useState(false);
  const [focusHighlightSearch, setFocusHighlightSearch] = useState(false);
  const [highlightDraft, setHighlightDraft] = useState<HighlightSearchDraft>(EMPTY_HIGHLIGHT_DRAFT);
  useEffect(() => {
    onVisibleTime(view.get().time);
    return view.subscribe((_saved, range) => onVisibleTime(range), { when: 'settled' });
  }, [view, onVisibleTime]);
  return <QueryView query={query} fill>{(_rows, response) => accepted
    ? <MccTimeline {...timeline} {...accepted} response={response} view={view}
        barChoice={barChoice} setBarChoice={setBarChoice}
        compare={compare} setCompare={setCompare}
        highlights={highlights}
        highlightOpen={highlightOpen} setHighlightOpen={setHighlightOpen}
        highlightGeometry={highlightGeometry} setHighlightGeometry={setHighlightGeometry}
        highlightPlaced={highlightPlaced} setHighlightPlaced={setHighlightPlaced}
        focusHighlightSearch={focusHighlightSearch} setFocusHighlightSearch={setFocusHighlightSearch}
        highlightDraft={highlightDraft} setHighlightDraft={setHighlightDraft}
        refresh={query.refetch} />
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
  barChoice, setBarChoice, compare, setCompare, highlights,
  highlightOpen, setHighlightOpen, highlightGeometry, setHighlightGeometry, highlightPlaced, setHighlightPlaced,
  focusHighlightSearch, setFocusHighlightSearch, highlightDraft, setHighlightDraft, refresh,
}: {
  owner: string; period: QueryPeriod; domain: [number, number]; refresh: () => void;
  response: SummaryReply;
  first: readonly [string, string];
  parts: ReadonlyMap<string, MccChunkPart> | undefined; retry: (key: string) => void;
  view: TimelineView; barChoice: BarChoiceState; setBarChoice: Dispatch<SetStateAction<BarChoiceState>>;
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
  const setPage = usePlatformSelector(platform => platform.setPage);
  const rawRange = usePageParam(MCC_RANGE_KEY);
  const settledRange = useMemo(() => (rawRange ? parseMccRange(rawRange) : null), [rawRange]);
  const commitRange = useCallback((next: AxisRange | null) => {
    const encoded = next ? formatMccRange(next) : null;
    if ((next && encoded === null) || encoded === rawRange) return;
    setPage({ [MCC_RANGE_KEY]: encoded });
  }, [rawRange, setPage]);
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
  const listOpen = panels.open.some(panel => panel.panel === 'bars');
  const scatterOpen = panels.open.some(panel => panel.panel === 'scatter');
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
    const hinted: CompareSource['chunk'][] = [];
    const visible: CompareSource['chunk'][] = [];
    const rest: CompareSource['chunk'][] = [];
    const starts = [selected?.start, anchor?.start].filter((s): s is number => s !== undefined);
    for (const { key } of summary.chunks) {
      const part = parts?.get(key);
      if (part?.status !== 'ready') continue;
      const { chunk } = part.data;
      if (starts.some(s => chunk.from <= s && s < chunk.to)) hinted.push(chunk);
      else if (chunk.from < to && chunk.to > from) visible.push(chunk);
      else rest.push(chunk);
    }
    for (const chunk of [...hinted, ...visible, ...rest]) {
      for (let index = 0; index < chunk.start.length; index++) {
        const id = chunk.barId(index);
        if (!ids.has(id)) continue;
        if (!found.has(id) || index >= chunk.carried) found.set(id, { id, chunk, index });
        if (index >= chunk.carried) ids.delete(id);
        if (!ids.size) return found;
      }
    }
    return found;
  }, [selected?.id, selected?.start, anchor?.id, anchor?.start, summary.chunks, parts, view, domain]);
  const chosen = selected ? byBar.get(selected.id) : undefined;
  const candidate = refused ? undefined : chosen;
  const opening = anchor && !refused ? byBar.get(anchor.id) : undefined;
  const readKey = JSON.stringify([generation, summary.revision]);
  const waferIdentity = useWaferReadIdentity(readKey);
  const { askedLineId, select: setAskedLineId } = highlights;
  const colors = useHighlightColors();
  const [waferNoticeChunk, setWaferNoticeChunk] = useState<string>();
  const [menuRead, setMenuRead] = useState<string>();
  const [menuOwner, setMenuOwner] = useState(waferIdentity);
  if (menuOwner !== waferIdentity) {
    setMenuOwner(waferIdentity); setWaferNoticeChunk(undefined); setMenuRead(undefined);
  }
  const highlightUsesLinks = highlights.list.lines.some(line => !line.off && highlightUsesWaferData(line.target.field));
  const rangeBars = useMemo(
    () => (listOpen || scatterOpen
      ? selectRangeBars(summary, parts, settledRange ?? domain, {
        domainEnd: domain[1],
        collectList: listOpen,
        collectScatter: scatterOpen,
      })
      : null),
    [listOpen, scatterOpen, summary, parts, settledRange, domain],
  );
  const extraSelected = useMemo(
    () => (listOpen && rangeBars ? resolveExtraSelectedBar(rangeBars, parts, chosen) : null),
    [listOpen, rangeBars, parts, chosen],
  );
  const listChunkKeys = useMemo(() => {
    if (!listOpen || !rangeBars) return undefined;
    if (!extraSelected || rangeBars.listChunkKeys.includes(extraSelected.chunkKey)) return rangeBars.listChunkKeys;
    return [...rangeBars.listChunkKeys, extraSelected.chunkKey];
  }, [listOpen, rangeBars, extraSelected]);
  const visits = useCompareVisits(waferOn || highlightOpen || !!menuRead || !!waferNoticeChunk || highlightUsesLinks ||
    (listOpen && (listChunkKeys?.length ?? 0) > 0) ||
    (!refused && !!(selected || opening || (compareOpen && compare.lots.length))), readKey, waferIdentity);
  const wafer = useWaferRows(waferOn, summary, first, parts, visits, lang, waferIdentity, domain,
    candidate?.chunk.key, opening?.chunk.key, menuRead ?? waferNoticeChunk, highlightUsesLinks, listChunkKeys);
  const source = useCompareSource(candidate, visits, wafer);
  const original = useCompareSource(opening?.id === candidate?.id ? undefined : opening, visits, wafer);
  const { chunks: waferChunks, denied: waferDenied, readOf: readWaferSurface } = wafer;
  const selectedId = selected?.id;
  const words = useCallback((id: string, chunk: CompareSource['chunk'], index: number) => {
    if (!waferOn && id !== selectedId) return;
    const key = waferOn ? chunk.key : candidate?.chunk.key;
    const result: WaferLinkState = waferDenied || refused ? { status: 'denied' }
      : (key ? waferChunks.get(key) : undefined) ?? { status: 'loading' };
    return waferWords(result, waferOn ? index : candidate?.index ?? index, visits.visits, lang);
  }, [waferOn, selectedId, candidate, waferDenied, waferChunks, refused, visits.visits, lang]);
  const layers = useTimelineLayers(parts, summary, domain, owner, basis, lang, { rows: wafer.rows, words });
  const [previewColor, setPreviewColor] = useState<{ id: string; color: HighlightColor } | null>(null);
  const legendColors = () => layers.timeline.paint.palette.map(entry => {
    const rgb = timelinePaletteRgb(entry, token => readColorToken(token, chartHome.current ?? undefined));
    const [r = 0, g = 0, b = 0] = rgb.slice(4, -1).split(',').map(Number);
    return oklab([r, g, b]);
  });
  const previewLineColor = (id: string, color: HighlightColor | null) => {
    setPreviewColor(current => {
      if (color === null) return current?.id === id ? null : current;
      return current?.id === id && current.color === color ? current : { id, color };
    });
  };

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
  const chunkKeys = useMemo(() => summary.chunks.map(chunk => chunk.key), [summary.chunks]);
  // A wafer or Lot highlight reads every window of the period, so the bar menu's surface spans all period windows for version changes.
  const periodRead = useMemo(() => readWaferSurface(chunkKeys), [readWaferSurface, chunkKeys]);
  const barsChanged = layers.failures.some(({ response }) => response.message === 'chunk_version_changed');
  const linkBlocked = !!wafer.denied || periodRead.changed;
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
    if (!compareOpen || !denied || refused) return;
    setCompare(initialCompare());
    setAnchor(null);
    if (lotDenied) setRefused(true);
  }, [compareOpen, denied, lotDenied, refused, setCompare]);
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
  const timelinePlot = () => chartHome.current?.querySelector<HTMLElement>('section[tabindex="0"]');
  const { rows } = layers.timeline;
  const rowIds = useMemo(() => new Set(rows.rows.map(row => row.id)), [rows.rows]);
  const modules = useMemo(() => new Map(summary.modules.map(module => [module.id, module])), [summary.modules]);
  const hasWaferLine = highlights.list.lines.some(line => highlightUsesWaferData(line.target.field));
  const waferLineDenied = hasWaferLine && isWaferDenied;
  const getLineMatch = useHighlightMatcher(
    layers.data.chunks,
    parts,
    summary.kinds,
    hasWaferLine ? visits.visits : null,
    hasWaferLine ? waferChunks : EMPTY_WAFER_CHUNKS,
    waferLineDenied,
  );
  // The day is said unless it is the one day of the period: a wafer can have entered before it.
  const onlyDay = timeText(domain[0]).slice(0, 10) === timeText(domain[1] - 1).slice(0, 10) ? timeText(domain[0]).slice(0, 10) : null;
  const formatWaferDetail = useCallback((visit: { lotId: string | null; enteredAt: number | null }) => {
    const entered = visit.enteredAt === null ? null : timeText(visit.enteredAt);
    return `${visit.lotId === null ? m('waferLotUnknown') : `Lot ${visit.lotId}`} · ${entered === null
      ? m('waferEntryUnknown') : m('highlightEntered', { time: entered.slice(entered.slice(0, 10) === onlyDay ? 11 : 5).replace('T', ' ') })}`;
  }, [m, onlyDay]);
  const formatWaferShortDetail = useCallback((visit: { lotId: string | null; enteredAt: number | null }) => {
    const entered = visit.enteredAt === null ? null : timeText(visit.enteredAt);
    const shortTime = entered === null
      ? m('waferEntryUnknownShort')
      : entered.slice(entered.slice(0, 10) === onlyDay ? 11 : 5, 16).replace('T', ' ');
    return `${visit.lotId ?? m('waferLotUnknown')} · ${shortTime}`;
  }, [m, onlyDay]);
  const highlightCandidates = useMemo(
    () => buildHighlightCandidates(summary, visits.visits, !!wafer.denied, formatWaferDetail, formatWaferShortDetail),
    [summary, visits.visits, wafer.denied, formatWaferDetail, formatWaferShortDetail],
  );
  const waferDetailByValue = useMemo(() => new Map(highlightCandidates.flatMap(({ target, detail }) =>
    target.field === 'wafer' && detail !== undefined ? [[target.value, detail] as const] : [])), [highlightCandidates]);
  const waferShortDetailByValue = useMemo(() => new Map(highlightCandidates.flatMap(({ target, shortDetail }) =>
    target.field === 'wafer' && shortDetail !== undefined ? [[target.value, shortDetail] as const] : [])), [highlightCandidates]);
  const waferDisambiguatorByValue = useMemo(() => new Map(highlightCandidates.flatMap(({ target, disambiguator }) =>
    target.field === 'wafer' && disambiguator !== undefined ? [[target.value, disambiguator] as const] : [])), [highlightCandidates]);
  const barKind = ({ chunk, index }: { chunk: TimelineChunk; index: number }) => {
    const part = parts?.get(chunk.key);
    return part?.status === 'ready' ? summary.kinds[part.data.columns.kind[index] ?? -1] : undefined;
  };
  const moduleName = (id: string) => modules.get(id)?.name ?? id;
  const retryWaferAccess = () => {
    if (compareOpen && !refused) setAnchor(selected);
    wafer.retryAccess();
  };
  const visitsTooLarge = visits.read.status === 'error' && visits.read.response.outcome === 'too_large';
  const visitsProblem = visits.status !== 'visits-failed' ? 'ok' : visitsTooLarge ? 'too-large' : 'failed';
  const noticesOf = (read: WaferSurfaceRead) => {
    const retryFailed = () => {
      visits.retry?.();
      if (read.retryable.length > 0) wafer.retry(read.retryable);
    };
    const canRetryFailed = Boolean(visits.retry) || read.retryable.length > 0;
    const actionOf = {
      denied: { label: m('retryWafer'), run: retryWaferAccess },
      failed: canRetryFailed ? { label: m('retryWafer'), run: retryFailed } : null,
      'too-large': null,
      changed: { label: m('refreshSummary'), run: refresh },
    };
    return waferProblems({
      denied: isWaferDenied,
      visits: visitsProblem,
      linksFailed: read.lost.length > read.tooLarge.length,
      linksTooLarge: read.tooLarge.length > 0,
      linksChanged: read.changed,
    }).map(({ kind, names }) => ({
      kind, names,
      action: actionOf[kind],
      text: names.map(name => m(name)).join(' '),
    }));
  };
  /** One cause-preserving projection of a bar's link read: notices (text + action) shared by picker and bar menu (C2 / C17). */
  const barHighlightAction = (barId: string, location: { chunk: TimelineChunk; index: number }) => {
    const { chunk, index } = location;
    if (index < 0 || index >= chunk.start.length || chunk.barId(index) !== barId) return null;
    const kind = barKind(location);
    if (!kind) return null;
    const rawSurface = readWaferSurface([chunk.key]);
    const surface = linkBlocked && !isWaferDenied && !rawSurface.changed
      ? { ...rawSurface, changed: true }
      : rawSurface;
    const linkNotices = noticesOf(surface);
    const link = !linkBlocked ? waferChunks.get(chunk.key) : undefined;
    const related = link?.status === 'ready' ? linkedVisits(link.links, index, visits.visits) : [];
    const linkNoticeText = linkNotices.length > 0 ? linkNotices.map(({ text }) => text).join(' ') : null;
    const linksLoading = !isWaferDenied && link?.status !== 'ready' && linkNotices.length === 0;
    const unavailableReason = isWaferDenied
      ? linkNoticeText ?? m('waferDenied')
      : link?.status === 'ready'
        ? link.links.state[index] === MCC_LINK_STATE.none
          ? m('waferNone')
          : link.links.state[index] === MCC_LINK_STATE.unknown
            ? m('waferLinkUnknown')
            : linkNoticeText ?? (visits.status === 'loading' ? m('waferLoading') : m('waferLinkUnknown'))
        : linkNoticeText ?? m('waferLoading');

    const wafers: ChosenBarTarget[] = [...new Map(related.filter(visit => visit.waferName !== null).map(visit => [waferTargetId(visit), visit]))]
      .map(([value, visit]) => {
        const disambiguator = waferDisambiguatorByValue.get(value);
        return {
          target: { field: 'wafer' as const, value, name: visit.waferName ?? '' },
          detail: waferDetailByValue.get(value) ?? formatWaferDetail(visit),
          shortDetail: disambiguator === (waferDetailByValue.get(value) ?? formatWaferDetail(visit))
            ? undefined
            : (waferShortDetailByValue.get(value) ?? formatWaferShortDetail(visit)),
          disambiguator,
        };
      });
    const lots: ChosenBarTarget[] = [...new Set(related.flatMap(visit => visit.lotId === null ? [] : [visit.lotId]))]
      .map(name => ({ target: { field: 'Lot' as const, value: name, name } }));
    const module: ChosenBarTarget = { target: { field: 'Module', value: kind.moduleId, name: moduleName(kind.moduleId) } };
    const motion: ChosenBarTarget = { target: { field: 'Motion', value: kind.motion, name: kind.motion } };
    return {
      barId,
      module,
      motion,
      lots,
      wafers,
      targets: [module, motion, ...(wafer.denied ? [] : [...lots, ...wafers])],
      hasRelated: related.length > 0,
      linksLoading,
      linkNotices,
      unavailableReason,
    };
  };
  /** Shared bar-ID highlight action used by both the bar right-click menu and the picker's chosen-bar rows (Rule 2 / C2). */
  const applyBarHighlight = (barId: string, target: HighlightTarget) => {
    const result = highlights.addMany([target], legendColors());
    const line = result.lines[0];
    if (line) {
      const lineId = line.id;
      setAskedLineId(lineId);
      setBarChoice(current => {
        const nextStarts = new Map(current.lineStarts);
        nextStarts.set(lineId, barId);
        return { ...current, lineStarts: nextStarts };
      });
    }
    return result;
  };
  const chosenBar = chosen && !barsChanged && selected ? barHighlightAction(selected.id, chosen) : null;
  const barActions: TimelineProps['barActions'] = !barsChanged ? {
    label: m('highlight'), revision: JSON.stringify([waferIdentity, basis]), summaryButton: false,
    onOpen: ({ chunk }) => {
      // Each opening asks anew: a read that failed for an earlier one is not its answer.
      wafer.retryWindow(chunk.key);
      setMenuRead(chunk.key);
    },
    onClose: () => setMenuRead(undefined),
    title: (id, location) => { const kind = barKind(location); return kind ? `${moduleName(kind.moduleId)} · ${kind.motion}` : id; },
    items: (id, location) => {
      const info = barHighlightAction(id, location);
      if (!info) return [];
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
            applyBarHighlight(id, target);
          },
        };
      };
      const linkedAction = (field: 'wafer' | 'Lot', choices: readonly { target: HighlightTarget; detail?: string }[],
        missing: string): ChartMenuItem => {
        const [first] = choices;
        if (!first) return action({ field, value: '', name: '' }, info.hasRelated ? missing : info.unavailableReason);
        if (choices.length === 1) return action(first.target);
        return {
          id: field, label: m('highlightField', { field }), title: m('highlightChoose', { field }),
          items: choices.map(({ target, detail }) => ({
            ...action(target), id: target.value, label: `${field} ${target.name}`, note: detail,
          })),
        };
      };
      return [
        linkedAction('wafer', info.wafers, m('waferNameUnknown')),
        linkedAction('Lot', info.lots, m('waferLotUnknown')),
        action(info.module.target),
        action(info.motion.target),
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
  const chooseBar = useCallback((id: string | null) => {
    if (compareOpen && id !== null) setLotNotice({ kind: 'select', id, revision: summary.revision });
    else setLotNotice(null);
    setBarChoice({ bar: id === null ? null : { id, revision: summary.revision }, lineStarts: new Map() });
  }, [compareOpen, summary.revision, setBarChoice]);
  const stepHighlightLine = (lineId: string, barId: string | undefined) => {
    if (!barId || !view.revealBar(barId)) return;
    setAskedLineId(lineId);
    chooseBar(barId);
  };
  const highlightRead = highlightUsesLinks ? periodRead : EMPTY_WAFER_SURFACE_READ;
  const menuKeys = useMemo(() => [menuRead, waferNoticeChunk].filter((key): key is string => key !== undefined), [menuRead, waferNoticeChunk]);
  const menuReadSurface = useMemo(() => readWaferSurface(menuKeys), [readWaferSurface, menuKeys]);
  const timelineRead = waferOn || highlightUsesLinks
    ? periodRead
    : waferNoticeChunk && periodRead.changed && !menuReadSurface.changed
      ? { ...menuReadSurface, changed: true }
      : menuReadSurface;
  const listRead = useMemo(
    () => (listChunkKeys?.length ? readWaferSurface(listChunkKeys) : EMPTY_WAFER_SURFACE_READ),
    [listChunkKeys, readWaferSurface],
  );
  const stableListChunks = useStableWaferChunks(listRead.chunks);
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
    waferLost: highlightRead.lost,
    waferNeedsSummary: highlightRead.changed,
    waferDetailByValue,
    unknownWaferLabel: m('waferNameUnknown'),
  }), [
    visits.visits, visits.status, isWaferDenied, waferChunks, waferLinkStatuses,
    highlightRead.lost, highlightRead.changed, waferDetailByValue, m,
  ]);
  const activeWaferLineData = hasWaferLine ? waferLineData : undefined;
  const lineContents = useMemo<readonly HighlightLineContent[]>(() => highlights.list.lines.map(line => {
    const usesWafer = highlightUsesWaferData(line.target.field);
    const refused = usesWafer && waferLineDenied;
    const match = refused ? undefined : getLineMatch(line);
    return projectHighlightLineContent(line, match, barLineData, usesWafer ? activeWaferLineData : undefined);
  }), [highlights.list.lines, waferLineDenied, getLineMatch, barLineData, activeWaferLineData]);
  const painted = useMemo(() => {
    if (!lineContents.length && !highlights.list.grey) return undefined;
    const paintLines: PaintHighlightLine[] = [];
    for (const item of lineContents) {
      if (item.status === 'refused' || item.label === null) continue;
      paintLines.push({
        id: item.id,
        label: item.label,
        color: previewColor?.id === item.id ? previewColor.color : item.line.color,
        off: item.line.off,
        match: item.match,
      });
    }
    if (!paintLines.some(line => !line.off) && !highlights.list.grey) return undefined;
    return paintHighlights(layers.timeline.paint, paintLines, highlights.list.grey, m('highlightAll'));
  }, [lineContents, previewColor, highlights.list.grey, layers.timeline.paint, m]);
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
    visits.retry?.();
    if (chosen && !barsChanged && !isWaferDenied) wafer.retryWindow(chosen.chunk.key);
    setFocusHighlightSearch(true);
    setHighlightOpen(true);
  };
  const highlightTrigger = <Button ref={highlightTriggerRef} type="button" size="toolbar" variant="toggle"
    data-highlight-trigger=""
    aria-pressed={highlightOpen} aria-expanded={highlightOpen}
    onClick={toggleHighlightWindow}>
    <Highlighter className="size-3.5" aria-hidden />
    <span>{m('highlight')}</span>
    {onHighlightCount > 0 && <span className="tabular-nums">{formatNumber(onHighlightCount, lang)}</span>}
  </Button>;
  const toolbarStart = <>
    {highlightTrigger}
    <RangeControl
      range={settledRange}
      domain={domain}
      onRange={(next, show) => {
        commitRange(next);
        if (next && show) view.showRange?.(next);
      }}
    />
  </>;
  const retryAction = (action: () => void, label = m('retryWafer')) =>
    <Button type="button" variant="outline" size="toolbar" onClick={action}>{label}</Button>;
  // Each Retry asks again for what its own question needs: the comparison for the chosen bar's window, the timeline for its windows.
  // The wafer links are one shared access, so a refusal of them is the one thing that both ask for again.
  const retryComparison = () => {
    if (compareOpen) setAnchor(selected);
    setRefused(false);
    if (!wafer.denied) {
      if (chosen) wafer.retryWindow(chosen.chunk.key);
      return;
    }
    // The window a closed highlight menu asked for is the timeline's question: the comparison does not wait for it.
    setWaferNoticeChunk(undefined);
    wafer.retryAccess();
  };
  const accessNotice = <p role="alert" className="p-3 text-text-warning-label">{c('forbidden')} {retryAction(retryComparison)}</p>;
  const showWaferNotice = waferOn || highlightUsesLinks || waferNoticeChunk !== undefined;
  const timelineNotices = noticesOf(timelineRead);
  const highlightNotices = highlightUsesLinks ? noticesOf(periodRead) : (chosenBar?.linkNotices ?? noticesOf(EMPTY_WAFER_SURFACE_READ));
  const empty = complete && layers.data.chunks.every(chunk => chunk.start.length === 0) && !layers.gaps.length;
  const loading = !(waferOn && wafer.denied) && (!parts || (!layers.data.chunks.length && !layers.failures.length));
  const noMotions = empty && !waferOn;
  // The current line stands on the timeline, and its notices beside it: otherwise they stand above the chart, with those of the bar windows.
  const besideLine = currentLineUsesLinks && !loading && !noMotions;
  // On the chart the failed bar windows already say that the data changed, with the same button.
  const chartNotices = showWaferNotice ? timelineNotices.filter(({ kind }) => kind !== 'changed' || !barsChanged) : [];
  const listNotices = listChunkKeys?.length ? noticesOf(listRead) : undefined;
  // The one voice of these causes, whatever shows them: a maximized panel hides the others, and several can show the same one.
  // Each cause is its own node in a fixed place and the region is not atomic, so a change of another cause or of the surface does not say it again.
  const causes = new Set([...(showWaferNotice ? timelineNotices : []), ...(highlightOpen ? highlightNotices : []), ...(listNotices ?? [])]
    .flatMap(({ names }) => names));
  if (barsChanged) causes.add('changedChunk');
  if (currentLineView?.status === 'refused') causes.add('waferDenied');
  const announcer = <div role="status" aria-atomic="false" className="sr-only">{WAFER_CAUSES.filter(name => causes.has(name)).map(name => <p key={name}>{m(name)}</p>)}</div>;
  const noticeAction = (action: (typeof chartNotices)[number]['action']) => action && retryAction(action.run, action.label);
  const refreshOffered = barsChanged || chartNotices.some(({ kind }) => kind === 'changed');
  const currentLineLabel = currentLineView && m('highlightField', { field: currentLineView.label ?? currentLineView.field });
  const highlightLine = currentLineView && <span className="flex flex-wrap items-center gap-1"
    onFocus={e => { if (e.target instanceof HTMLElement) focusedControl.current = e.target; }}
    onBlur={e => {
      // A window switch keeps the control active, and a control that went away did not lose focus to the person.
      const left = e.relatedTarget instanceof Node ? !e.currentTarget.contains(e.relatedTarget)
        : e.target.isConnected && !e.target.matches(':disabled') && e.target.ownerDocument.activeElement !== e.target;
      if (left) focusedControl.current = null;
    }}>
    {currentLineView.status === 'refused' ? (
      <span>{m('highlightField', { field: currentLineView.field })} · {m('waferDenied')}{currentLineView.line.off && <> · {m('highlightOff')}</>}</span>
    ) : currentLineView.count === 0 ? (
      <span role="status">{currentLineLabel} · {
        currentLineView.status === 'reading' ? m('highlightLoading')
          : currentLineView.status === 'failed' || currentLineView.status === 'partial' ? m('highlightPartial')
          : m('highlightNoMatch')
      }{currentLineView.line.off && <> · {m('highlightOff')}</>}</span>
    ) : <>
      <span role="status">{currentLineLabel} · {m('highlightCount', { count: formatNumber(currentLineView.count, lang) })}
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
    {besideLine && chartNotices.map(({ kind, text, action }) => <Fragment key={kind}>
      {/* A refused line says so itself. */}
      {currentLineView.status !== 'refused' && <span>{text}</span>}
      {noticeAction(action)}
    </Fragment>)}
  </span>;
  useEffect(() => {
    if (!complete || !selected || selected.revision === summary.revision) return;
    // A changed version may remove the chosen bar. Only a complete read proves absence.
    const exists = layers.data.chunks.some(chunk => chunk.start.some((_start, index) => chunk.barId(index) === selected.id));
    const reconciled = exists ? { ...selected, revision: summary.revision } : null;
    setBarChoice(current => current.bar === selected ? { ...current, bar: reconciled } : current);
  }, [complete, selected, summary.revision, layers.data.chunks, setBarChoice]);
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
        {window.response.correlationId && <span className="basis-full">{t('correlationId')} {window.response.correlationId}</span>}
      </li>)}
    </WindowDisclosure>}
  </div>;
  const jumpToBar = useCallback((
    bar: { id: string; start: number; end: number },
    options?: { visitId?: string; row?: string; focusTimeline?: boolean },
  ) => {
    retireLotNotice();
    const focusTimeline = options?.focusTimeline ?? true;
    const focusIsInTimeline = timelinePlot() && chartHome.current?.contains(document.activeElement);
    // A focused reveal supersedes the saved stack scroll. If focus is already here, skip its tab handoff.
    flushSync(() => panels.show('timeline', {
      ...(focusTimeline && !focusIsInTimeline && { focus: true }),
      restoreHidden: true, exitMaximize: true,
    }));
    const row = options?.row;
    if (!view.revealBar(bar.id, { by: 'person', step: true, ...(row !== undefined && { row }) })) {
      const [from, to] = view.get().time ?? domain;
      const half = (to - from) / 2;
      const middle = (bar.start + bar.end) / 2;
      // Match Timeline's reveal threshold for a bar whose placement is still unread.
      const inView = Math.min(bar.end, to) - Math.max(bar.start, from) >= Math.min(bar.end - bar.start, (to - from) / 50);
      view.set({ ...(row !== undefined && { topRowId: row }), ...(inView ? {} : { time: [middle - half, middle + half] as const }) }, { by: 'person' });
    }
    setBarChoice({
      bar: {
        id: bar.id,
        revision: summary.revision,
        start: Math.max(bar.start, domain[0]),
        ...(options?.visitId !== undefined && { visitId: options.visitId }),
      },
      lineStarts: new Map(),
    });
    if (focusTimeline) timelinePlot()?.focus();
  }, [panels, view, domain, summary.revision, setBarChoice]);
  const selectBarFromPanel = useCallback(
    (bar: { id: string; start: number; end: number } | null) => {
      if (bar === null) {
        chooseBar(null);
        return;
      }
      jumpToBar(bar, { focusTimeline: false });
    },
    [chooseBar, jumpToBar],
  );
  const clearPanelRange = useCallback(() => commitRange(null), [commitRange]);
  if (loading && !compareOpen && !listOpen && !scatterOpen) return <>{status}{announcer}<LoadingBlock /></>;
  const chart = <MccChart home={setChartHome} start={[waferOn, wafer.model, wafer.rows.placements, parts, view, domain, !awaitingVisible, undefined, placed ? visitRow : undefined]}
    renderTimeline={pending => loading ? <LoadingBlock /> : noMotions
      ? <StateMessage icon={<Inbox className="size-4" aria-hidden />} title={m('empty')} />
      : <Timeline ariaLabel={m('timeline')} {...layers.timeline} view={view} timeMark plotNote={model && !pending ? plotNote : undefined} selectedBarId={selected?.id ?? null}
          paint={painted?.paint ?? layers.timeline.paint} toolbarStart={toolbarStart} barActions={barActions} selectionActions={highlightLine}
          range={settledRange} onRangeSettle={commitRange} rangeSnap="bars"
          onSelectBar={chooseBar}
          keepSelectedRowOnResize={compareOpen || listOpen || scatterOpen} fill showBarTable={false} leastSpan={1_000} rowHeader={<BasisControl basis={basis} />} />}>
    {highlightOpen && <HighlightWindow
      area={panelArea}
      geometry={highlightGeometry}
      onGeometryChange={next => { setHighlightGeometry(next); setHighlightPlaced(true); }}
      onClose={closeHighlightWindow}
      view={view}
      focusSearchOnOpen={focusHighlightSearch}
      onFocusedSearch={() => setFocusHighlightSearch(false)}
      draft={highlightDraft}
      onDraftChange={setHighlightDraft}
      lines={highlightLineViews}
      grey={highlights.list.grey}
      candidates={highlightCandidates}
      namesKnown={visits.status === 'ready' && !isWaferDenied}
      waferDenied={isWaferDenied}
      waferVisitsStatus={visits.status}
      chosenBar={chosenBar}
      notices={visits.status === 'loading'
        ? [...highlightNotices, { kind: 'reading', text: m('highlightVisitsLoading'), action: null }]
        : highlightNotices}
      onAddMany={targets => {
        const result = highlights.addMany(targets, legendColors());
        if (result.lines[0]) setAskedLineId(result.lines[0].id);
        return result;
      }}
      onAddChosenBarTarget={target => (
        chosenBar ? applyBarHighlight(chosenBar.barId, target) : highlights.addMany([target], legendColors())
      )}
      onMove={highlights.move}
      onRecolor={highlights.recolor} colors={colors} onPreviewColor={previewLineColor}
      onSetOff={highlights.setOff}
      onRemove={highlights.remove}
      onRemoveMany={highlights.removeMany}
      onSetGrey={highlights.setGrey}
      onStep={stepHighlightLine}
    />}
    {jumpNotice === 'jumpPending' && <p role="status" className="px-4 pt-2 t-caption text-text-secondary">{c('jumpPending')}</p>}
    {jumpNotice === 'jumpMissing' && <p role="status" className="px-4 pt-2 t-caption text-text-secondary">{c('jumpMissing')}{!refreshOffered && <> <Button type="button" variant="link" size="toolbar" onClick={refresh}>{m('refreshSummary')}</Button></>}</p>}
    {failures.map(({ id, windows }) => {
      const first = windows[0];
      return <div key={id}>
        {first.response.message === 'chunk_version_changed'
          ? <StateMessage compact tone="warning" live={false} icon={<TriangleAlert className="size-4" aria-hidden />}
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
    {!besideLine && chartNotices.map(({ kind, text, action }) => <StateMessage key={kind} compact tone="warning" live={false}
      icon={<TriangleAlert className="size-4" aria-hidden />} title={text} action={noticeAction(action)} />)}
  </MccChart>;
  return <>
    {status}
    {announcer}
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
                onJump={(bar, visitId, row) => jumpToBar(bar, { visitId, row, focusTimeline: true })} />
            </Suspense>,
      },
      bars: {
        title: MCC_MESSAGES.barListTitle, placement: { row: 'range', as: 'tabs', below: 45 },
        render: () => rangeBars && <BarListPanel
          result={rangeBars}
          extraSelected={extraSelected}
          hasRange={settledRange !== null}
          domain={domain}
          summary={summary}
          modules={modules}
          waferChunks={stableListChunks}
          waferDenied={denied || refused}
          visits={visits.visits}
          visitsStatus={visits.status}
          waferNotices={listNotices}
          selectedBarId={selected?.id ?? null}
          ownerKey={`${owner}:${readKey}`}
          onSelectBar={selectBarFromPanel}
          onClearRange={clearPanelRange}
        />,
      },
      scatter: {
        title: MCC_MESSAGES.scatterTitle, placement: { row: 'range', as: 'tabs', below: 45 },
        render: () => rangeBars && <BarScatterPanel
          result={rangeBars}
          hasRange={settledRange !== null}
          domain={domain}
          summary={summary}
          modules={modules}
          paint={layers.timeline.paint}
          view={view}
          selectedBarId={selected?.id ?? null}
          onSelectBar={selectBarFromPanel}
        />,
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

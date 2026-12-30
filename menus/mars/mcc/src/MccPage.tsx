import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type ReactNode, type Ref, type SetStateAction } from 'react';
import { ChevronDown, CircleHelp, Inbox, TriangleAlert } from 'lucide-react';
import { formatDateTime, formatNumber, formatPeriodLength, isAnswered, wallClockEpochMs, type ApiResponse, type ColumnarRows } from '@ap/contracts';
import {
  DataTrustIndicator, DeclaredWorkspace, LoadingBlock, OutcomeView, PageKeyWarning, PlatformPage, QueryView, StateMessage, Timeline,
  declaredWorkspace, panelSlots, tabs, usePageKeyRules, useTimelineView, useWorkspacePanels, type TimelineView,
} from '@ap/components';
import { useI18n, useMenuQuery, useMessages, usePageParam, usePlatformSelector, useProtectedChunks, useQueryContext, type QueryState } from '@ap/kernel';
import { Button, DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger, isFocusUnclaimed, Popover, PopoverContent, PopoverTrigger, useFocusHome } from '@ap/ui';
import { DEFAULT_MCC_BASIS, MCC_BASES, MCC_BASIS_KEY, isMccScreenBasis, type MccScreenBasis } from './basis';
import { mcc, type MccSummaryRow } from './endpoints';
import { MCC_COMPARE_MESSAGES, MCC_MESSAGES } from './messages';
import { decodeMccBars, readMccSummary, type MccSummary, type MccSummaryPeriod } from './summary';
import { useWaferReadIdentity, useWaferRows, useWaferStart, waferTimeTouches } from './useWaferRows';
import { waferWords, type WaferLinkState } from './waferRows';
import { describeFailures, differingQuality, useTimelineLayers, type MccChunkPart } from './timelineLayers';
import type { CompareState } from './compare/ComparePanel';
import { useCompareLot, useCompareSource, useCompareVisits, type CompareSource } from './compare/useCompareReads';

const BASIS_RULES = [{ key: MCC_BASIS_KEY, label: MCC_MESSAGES.basis, valid: isMccScreenBasis }];
const UNREAD_CHUNK: ColumnarRows = { count: 0, columns: {} };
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
  // This view and selection live with the authorized applied query, across every summary outcome.
  const view = useTimelineView({ initial: { time: initialTime } });
  const [selected, setSelected] = useState<BarSelection | null>(null);
  const [compare, setCompare] = useState(initialCompare);
  useEffect(() => view.subscribe((_saved, range) => onVisibleTime(range), { when: 'settled' }), [view, onVisibleTime]);
  return <QueryView query={query} fill>{(_rows, response) => accepted
    ? <MccTimeline {...timeline} {...accepted} response={response} view={view}
        selected={selected} setSelected={setSelected} compare={compare} setCompare={setCompare} refresh={query.refetch} />
    : <SummaryUnavailable refresh={query.refetch} busy={query.status === 'refreshing'} />}</QueryView>;
}

type BarSelection = { id: string; revision: string };
type Jump = { id: string; lotSeed: string; start: number; end: number; trigger: HTMLElement };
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

function MccTimeline({ owner, period, domain, summary, count, generation, response, first, parts, retry, view, selected, setSelected, compare, setCompare, refresh }: {
  owner: string; period: QueryPeriod; domain: [number, number]; refresh: () => void;
  response: SummaryReply;
  first: readonly [string, string];
  parts: ReadonlyMap<string, MccChunkPart> | undefined; retry: (key: string) => void;
  view: TimelineView; selected: BarSelection | null; setSelected: Dispatch<SetStateAction<BarSelection | null>>;
  compare: CompareState; setCompare: Dispatch<SetStateAction<CompareState>>;
} & RecoveredSummary) {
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
  const [jump, setJump] = useState<Jump | null>(null);
  const currentJump = useRef<typeof jump>(null);
  const [jumpFailed, setJumpFailed] = useState(false);
  const retireJump = useCallback(() => {
    currentJump.current = null;
    setJump(null);
    setJumpFailed(false);
  }, []);
  const panels = useWorkspacePanels(MCC_PANELS, {
    onClosed: panel => {
      if (panel.panel !== 'compare') return;
      retireJump();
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
  const candidate = selected && !refused ? byBar.get(selected.id) : undefined;
  const opening = anchor && !refused ? byBar.get(anchor.id) : undefined;
  const readKey = JSON.stringify([generation, summary.revision]);
  const waferIdentity = useWaferReadIdentity(readKey);
  const visits = useCompareVisits(waferOn || !refused && !!(selected || opening || (compareOpen && compare.lots.length)),
    readKey, waferIdentity);
  const wafer = useWaferRows(waferOn, summary, first, parts, visits, lang, waferIdentity, domain, candidate?.chunk.key, opening?.chunk.key);
  const source = useCompareSource(candidate, visits, wafer);
  const original = useCompareSource(opening?.id === candidate?.id ? undefined : opening, visits, wafer);
  const { chunks: waferChunks, linkParts, denied: waferDenied } = wafer;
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

  const chartHome = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    retireJump();
    return () => { currentJump.current = null; };
  }, [retireJump, owner, response, compareOpen]);
  useLayoutEffect(() => view.onMove(move => {
    if (move.phase === 'start' && move.by === 'person') retireJump();
  }), [view, retireJump]);
  const { placements, rows } = layers.timeline.rows;
  const settleJump = useCallback((intent: Jump, by: 'code' | 'person' = 'code') => {
    const plot = visiblePlot(chartHome.current);
    if (plot && view.revealBar(intent.id, { by })) {
      const active = plot.ownerDocument.activeElement;
      if (active === intent.trigger || isFocusUnclaimed(plot.ownerDocument) ||
          active?.closest('[role="tab"]')?.textContent?.trim() === m('timeline')) plot.focus({ preventScroll: true });
      setSelected({ id: intent.id, revision: summary.revision });
      retireJump();
      return 'settled';
    }

    // The bar contract includes a copy at a chunk boundary where the bar ends.
    const windows = summary.chunks.filter(({ params }) => waferTimeTouches(params, [intent.start, intent.end + 1]));
    const placed = windows.some(({ key }) => {
      const part = parts?.get(key), placement = placements.get(key);
      if (part?.status !== 'ready' || !placement) return false;
      const { chunk } = part.data;
      return placement.row.some((row, index) => {
        const bar = 'bar' in placement ? placement.bar[index] : index;
        return row < rows.length && bar !== undefined && chunk.barId(bar) === intent.id;
      });
    });
    if (placed) return 'waiting-for-plot';
    if (!denied && !refused && windows.some(({ key }) => {
      const part = parts?.get(key);
      if (!part || part.status === 'waiting' || part.status === 'reading') return true;
      if (!waferOn || part.status !== 'ready') return false;
      const link = linkParts.get(key);
      return !link || link.status === 'waiting' || link.status === 'reading' || waferChunks.get(key)?.status === 'loading';
    })) return 'waiting-for-reads';

    retireJump();
    setJumpFailed(true);
    return 'settled';
  }, [view, m, setSelected, summary, retireJump, parts, placements, rows.length, denied, refused, waferOn, waferChunks, linkParts]);
  useLayoutEffect(() => {
    if (!jump) return;
    // A refusal also empties the compared Lots, and that one ends with its notice.
    if (!denied && !refused && !compare.lots.includes(jump.lotSeed)) {
      retireJump();
      return;
    }
    let frame: number;
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (currentJump.current === jump) settleJump(jump);
      });
    };
    // A retained dock panel can become visible without another read or page render.
    const visibility = new MutationObserver(schedule);
    for (let node = chartHome.current?.parentElement; node; node = node.parentElement) {
      visibility.observe(node, { attributes: true, attributeFilter: ['aria-hidden', 'hidden'] });
    }
    schedule();
    return () => { cancelAnimationFrame(frame); visibility.disconnect(); };
  }, [jump, settleJump, retireJump, compare.lots, denied, refused]);
  const failures = useMemo(() => describeFailures(layers.failures), [layers.failures]);
  const chunkQuality = useMemo(() => differingQuality(response, layers.quality), [response, layers.quality]);
  const complete = layers.data.chunks.length === summary.chunks.length;
  useEffect(() => {
    if (!complete || !selected || selected.revision === summary.revision) return;
    // A changed version may remove the chosen bar. Only a complete read proves absence.
    const exists = layers.data.chunks.some(chunk => chunk.start.some((_start, index) => chunk.barId(index) === selected.id));
    const reconciled = exists ? { id: selected.id, revision: summary.revision } : null;
    setSelected(current => current === selected ? reconciled : current);
  }, [complete, selected, summary.revision, layers.data.chunks, setSelected]);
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
  const retryAction = (action: () => void, label = m('retryWafer')) =>
    <Button type="button" variant="outline" size="toolbar" onClick={action}>{label}</Button>;
  const retryAccess = () => {
    if (compareOpen) setAnchor(selected);
    setRefused(false);
    wafer.retryAccess();
  };
  const accessNotice = <p role="alert" className="p-3 text-text-warning-label">{c('forbidden')} {retryAction(retryAccess)}</p>;
  const waferNotice = !waferOn ? null : wafer.denied ? m('waferDenied')
    : visits.status === 'visits-failed' ? m('waferVisitsFailed')
    : wafer.lost.length || wafer.needsSummary ? m('waferLinksFailed') : null;
  const chart = <MccChart home={chartHome} start={[waferOn, wafer.model, wafer.rows.placements, parts, view, domain, !awaitingVisible]}>
    {jump && <p role="status">{c('jumpPending')}</p>}
    {jumpFailed && <p role="status">{c('jumpMissing')} <Button type="button" variant="link" size="toolbar" onClick={refresh}>{m('refreshSummary')}</Button></p>}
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
    {waferNotice && <StateMessage compact tone="warning" icon={<TriangleAlert className="size-4" aria-hidden />}
      title={waferNotice} action={wafer.denied ? retryAction(retryAccess)
        : <>{visits.status === 'visits-failed' ? retryAction(visits.read.retry)
          : wafer.lost.length > 0 && retryAction(() => wafer.retry(wafer.lost))}
          {wafer.needsSummary && retryAction(refresh, m('refreshSummary'))}</>} />}
    {loading ? <LoadingBlock /> : empty && !waferOn
      ? <StateMessage icon={<Inbox className="size-4" aria-hidden />} title={m('empty')} />
      : <Timeline ariaLabel={m('timeline')} {...layers.timeline} view={view} timeMark selectedBarId={selected?.id ?? null}
          onSelectBar={id => {
            retireJump();
            if (compareOpen && id !== null) setLotNotice({ kind: 'select', id, revision: summary.revision });
            else retireLotNotice();
            setSelected(id === null ? null : { id, revision: summary.revision });
          }}
          keepSelectedRowOnResize={compareOpen} fill showBarTable={false} leastSpan={1_000} rowHeader={<BasisControl basis={basis} />} />}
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
                onChoose={() => { retireLotNotice(); retireJump(); }}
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
                onJump={(bar, trigger) => {
                  if (!compare.chosen || !('lotSeed' in compare.chosen)) return;
                  if (bar.end < domain[0] || bar.start >= domain[1]) return;
                  retireLotNotice();
                  // The plot receives focus when revealed. A dock tab focus request could override it later.
                  panels.show('timeline', { restoreHidden: true, exitMaximize: true });
                  retireJump();
                  const intent = { id: bar.id, lotSeed: compare.chosen.lotSeed, start: bar.start, end: bar.end, trigger };
                  const result = settleJump(intent, 'person');
                  if (result === 'settled') return;
                  if (result === 'waiting-for-reads') {
                    const [from, to] = view.get().time ?? domain;
                    const half = (to - from) / 2;
                    const target = Math.max(bar.start, domain[0]);
                    view.set({ time: [target - half, target + half] }, { by: 'person' });
                  }
                  currentJump.current = intent;
                  setJump(intent);
                }} />
            </Suspense>,
      } },
    })} />
  </>;
}

function visiblePlot(home: HTMLDivElement | null) {
  const plot = home?.querySelector<HTMLElement>('section[tabindex="0"]');
  return plot?.closest('[hidden],[aria-hidden="true"]') ? undefined : plot;
}

function MccChart({ home, start, children }: { home: Ref<HTMLDivElement>; start: Parameters<typeof useWaferStart>; children: ReactNode }) {
  // The dock commits its chart independently. Start after the renderer has received the new rows.
  const cancel = useWaferStart(...start);
  return <div ref={home} className="flex h-full min-h-0 flex-col" onWheelCapture={cancel} onPointerDownCapture={cancel} onKeyDownCapture={cancel}>
    {children}
  </div>;
}

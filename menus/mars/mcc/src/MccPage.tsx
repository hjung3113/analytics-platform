import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type ReactNode, type Ref, type SetStateAction } from 'react';
import { flushSync } from 'react-dom';
import { ChevronDown, ChevronLeft, ChevronRight, CircleHelp, Inbox, TriangleAlert } from 'lucide-react';
import { formatDateTime, formatNumber, formatPeriodLength, isAnswered, wallClockEpochMs, type ApiResponse, type ColumnarRows } from '@ap/contracts';
import {
  DataTrustIndicator, DeclaredWorkspace, LoadingBlock, OutcomeView, PageKeyWarning, PlatformPage, QueryView, StateMessage, Timeline,
  declaredWorkspace, panelSlots, tabs, usePageKeyRules, useTimelineView, useWorkspacePanels, TIMELINE_NO_ROW, type ChartMenuItem, type TimelineChunk, type TimelineProps, type TimelineView,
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
import { highlightChunks, highlightUsesWaferData, linkedVisits, waferTargetId, type HighlightTarget } from './barHighlight';
import { MCC_LINK_STATE } from './waferLinks';

type ActiveHighlight = { id: symbol; target: HighlightTarget; at: string; sourceChunk: string };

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

type BarSelection = { id: string; revision: string; start?: number; visitId?: string };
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
  const [highlight, setHighlight] = useState<ActiveHighlight>();
  const [waferNoticeChunk, setWaferNoticeChunk] = useState<string>();
  const [menuRead, setMenuRead] = useState<string>();
  const [highlightOwner, setHighlightOwner] = useState(waferIdentity);
  if (highlightOwner !== waferIdentity) {
    setHighlightOwner(waferIdentity); setHighlight(undefined); setWaferNoticeChunk(undefined); setMenuRead(undefined);
  }
  const highlightUsesLinks = !!highlight && highlightUsesWaferData(highlight.target.field);
  const visits = useCompareVisits(waferOn || !!menuRead || !!waferNoticeChunk || highlightUsesLinks ||
    (!refused && !!(selected || opening || (compareOpen && compare.lots.length))), readKey, waferIdentity);
  const wafer = useWaferRows(waferOn, summary, first, parts, visits, lang, waferIdentity, domain,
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
  const canHighlight = (field: HighlightTarget['field']) => !barsChanged && (!highlightUsesWaferData(field) || !linkBlocked);
  if (highlight && !canHighlight(highlight.target.field)) {
    if (highlightUsesWaferData(highlight.target.field) && linkBlocked) setWaferNoticeChunk(highlight.sourceChunk);
    setHighlight(undefined);
  } else if (menuRead && linkBlocked && !waferNoticeChunk) setWaferNoticeChunk(menuRead);
  else if (waferNoticeChunk && !linkBlocked && waferChunks.get(waferNoticeChunk)?.status === 'ready') setWaferNoticeChunk(undefined);
  const liveSteps = useRef(new Map<symbol, { field: HighlightTarget['field']; controller: AbortController }>());
  const currentHighlight = useRef<ActiveHighlight | undefined>(undefined);
  const focusedControl = useRef<HTMLElement | null>(null);
  const dropSteps = (drop: (field: HighlightTarget['field']) => boolean) => {
    for (const [id, step] of liveSteps.current) if (drop(step.field)) { step.controller.abort(); liveSteps.current.delete(id); }
  };
  useLayoutEffect(() => {
    currentHighlight.current = highlight;
    dropSteps(field => !highlight || !canHighlight(field));
    const focused = focusedControl.current;
    if (!focused) return;
    if (!isFocusUnclaimed(focused.ownerDocument) && focused.ownerDocument.activeElement !== focused) { focusedControl.current = null; return; }
    if (!focused.isConnected || focused.matches(':disabled')) { focusedControl.current = null; timelinePlot()?.focus({ preventScroll: true }); }
  });
  useLayoutEffect(() => () => dropSteps(() => true), [waferIdentity]);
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

  const chartHome = useRef<HTMLDivElement>(null);
  const timelinePlot = () => chartHome.current?.querySelector<HTMLElement>('section[tabindex="0"]');
  const { rows } = layers.timeline;
  const rowIds = useMemo(() => new Set(rows.rows.map(row => row.id)), [rows.rows]);
  const modules = useMemo(() => new Map(summary.modules.map(module => [module.id, module])), [summary.modules]);
  const restoreHighlight = (id: symbol, before?: ActiveHighlight) => {
    if (currentHighlight.current?.id !== id) return;
    liveSteps.current.delete(id);
    const next = before && liveSteps.current.has(before.id) ? before : undefined;
    currentHighlight.current = next;
    setHighlight(next);
  };
  const activeTarget = highlight && canHighlight(highlight.target.field) ? highlight.target : undefined;
  const highlighted = useMemo(() => {
    if (!activeTarget) return;
    const { field, value } = activeTarget;
    const matchingVisits = new Set<number>();
    visits.visits?.visits.forEach((visit, i) => {
      if ((field === 'wafer' ? waferTargetId(visit) : visit.lotId) === value) matchingVisits.add(i);
    });
    return highlightChunks(layers.data.chunks, layers.timeline.paint, `${field} ${activeTarget.name}`, (chunk, index) => {
      if (highlightUsesWaferData(field)) {
        const part = waferChunks.get(chunk.key);
        if (part?.status !== 'ready') return false;
        const { links } = part;
        for (let i = links.visitOffset[index] ?? 0; i < (links.visitOffset[index + 1] ?? 0); i++) {
          if (matchingVisits.has(links.visitOf[i] ?? -1)) return true;
        }
        return false;
      }
      const part = parts?.get(chunk.key);
      const kind = part?.status === 'ready' && summary.kinds[part.data.columns.kind[index] ?? -1];
      return !!kind && (field === 'Module' ? kind.moduleId : kind.motion) === value;
    });
  }, [activeTarget, layers.data.chunks, layers.timeline.paint, parts, summary.kinds, visits.visits, waferChunks]);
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
      const action = (target: HighlightTarget, disabledReason?: string) => ({
        id: target.field, label: target.name ? m('highlightValue', target) : m('highlightField', target),
        disabledReason, onSelect: () => {
          const before = currentHighlight.current;
          if (!canHighlight(target.field) || disabledReason || (before?.target.field === target.field && before.target.value === target.value)) return;
          const next: ActiveHighlight = { id: Symbol(), target, at: id, sourceChunk: chunk.key };
          const controller = new AbortController();
          liveSteps.current.set(next.id, { field: target.field, controller });
          view.recordUndo?.(() => restoreHighlight(next.id, before), controller.signal, next.id);
          currentHighlight.current = next;
          setHighlight(next);
        },
      });
      const link = canHighlight('wafer') ? waferChunks.get(chunk.key) : undefined;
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
          note: `${visit.lotId === null ? m('waferLotUnknown') : `Lot ${visit.lotId}`} · ${visit.enteredAt === null
            ? m('waferEntryUnknown') : m('highlightEntered', { time: timeText(visit.enteredAt).slice(11) })}`,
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
  const matches = highlighted?.bars ?? [];
  const matchIndex = Math.max(0, highlight ? matches.findIndex(({ id }) => id === highlight.at) : 0);
  const matchPending = !!activeTarget && summary.chunks.some(({ key }) => {
    const status = parts?.get(key)?.status;
    if (status !== 'ready') return status !== 'failed';
    return highlightUsesLinks && (waferChunks.get(key)?.status ?? 'loading') === 'loading';
  });
  const matchFailed = layers.failures.length > 0 || (highlightUsesLinks &&
    (wafer.lost.length > 0 || wafer.needsSummary || visits.status === 'visits-failed'));
  // Wafer rows place no bar of a window whose links are missing: the walk goes on to the nearest bar that has a place.
  const nearestPlaced = (step: 1 | -1) => {
    for (let i = matchIndex + step; matches[i]; i += step) {
      if (matches[i]?.chunks.some(key => rows.placements.has(key))) return matches[i]?.id;
    }
    return undefined;
  };
  const previousMatch = highlight && nearestPlaced(-1), nextMatch = highlight && nearestPlaced(1);
  const chooseBar = (id: string | null) => {
    if (compareOpen && id !== null) setLotNotice({ kind: 'select', id, revision: summary.revision });
    else retireLotNotice();
    setSelected(id === null ? null : { id, revision: summary.revision });
  };
  const walk = (id: string | undefined) => {
    if (!highlight || !id || !view.revealBar(id)) return;
    setHighlight({ ...highlight, at: id });
    chooseBar(id);
  };
  const retryAction = (action: () => void, label = m('retryWafer')) =>
    <Button type="button" variant="outline" size="toolbar" onClick={action}>{label}</Button>;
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
    // The window a closed highlight menu asked for is the timeline's question: the comparison does not wait for it.
    setWaferNoticeChunk(undefined);
    wafer.retryAccess();
  };
  const accessNotice = <p role="alert" className="p-3 text-text-warning-label">{c('forbidden')} {retryAction(retryComparison)}</p>;
  const linkRefused = !!wafer.denied;
  const linkChanged = wafer.needsSummary || wafer.versionChanged.size > 0;
  const linkFailed = visits.status === 'visits-failed' || wafer.lost.length > 0;
  const showWaferNotice = waferOn || highlightUsesLinks || waferNoticeChunk !== undefined;
  const waferNotice = !showWaferNotice ? null : linkRefused ? m('waferDenied')
    : visits.status === 'visits-failed' ? m('waferVisitsFailed')
    : linkChanged || linkFailed ? m('waferLinksFailed') : null;
  const retryLinks = visits.status === 'visits-failed' ? visits.read.retry : () => wafer.retry(wafer.lost);
  const waferRecovery = linkRefused ? retryAction(retryWaferAccess) : <>
    {linkFailed && retryAction(retryLinks, highlightUsesLinks ? c('retry') : m('retryWafer'))}
    {linkChanged && retryAction(refresh, m('refreshSummary'))}
  </>;
  const highlightLine = activeTarget && highlight && <span className="flex flex-wrap items-center gap-1"
    onFocus={e => { if (e.target instanceof HTMLElement) focusedControl.current = e.target; }}
    onBlur={e => {
      // A window switch keeps the control active, and a control that went away did not lose focus to the person.
      const left = e.relatedTarget instanceof Node ? !e.currentTarget.contains(e.relatedTarget)
        : e.target.isConnected && !e.target.matches(':disabled') && e.target.ownerDocument.activeElement !== e.target;
      if (left) focusedControl.current = null;
    }}>
    <span role="status">{m('highlightValue', activeTarget)} · {m('highlightCount', { count: formatNumber(matches.length, lang) })}
      {matchPending && <> · {m('highlightLoading')}</>}
      {matchFailed && <> · {m('highlightPartial')}</>}</span>
    <Button type="button" variant="ghost" size="toolbar" aria-label={m('highlightPrevious')} disabled={!previousMatch} onClick={() => walk(previousMatch)}><ChevronLeft className="size-3.5" aria-hidden /></Button>
    <span>{formatNumber(matches.length ? matchIndex + 1 : 0, lang)}/{formatNumber(matches.length, lang)}</span>
    <Button type="button" variant="ghost" size="toolbar" aria-label={m('highlightNext')} disabled={!nextMatch} onClick={() => walk(nextMatch)}><ChevronRight className="size-3.5" aria-hidden /></Button>
    <Button type="button" variant="ghost" size="toolbar" onClick={() => {
      if (currentHighlight.current?.id !== highlight.id) return;
      if (!view.undoRecorded?.(highlight.id)) restoreHighlight(highlight.id);
    }}>{m('highlightUndo')}</Button>
    {highlightUsesLinks && waferNotice && waferRecovery}
  </span>;
  useEffect(() => {
    if (!complete || !selected || selected.revision === summary.revision) return;
    // A changed version may remove the chosen bar. Only a complete read proves absence.
    const exists = layers.data.chunks.some(chunk => chunk.start.some((_start, index) => chunk.barId(index) === selected.id));
    const reconciled = exists ? { ...selected, revision: summary.revision } : null;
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
  const chart = <MccChart home={chartHome} start={[waferOn, wafer.model, wafer.rows.placements, parts, view, domain, !awaitingVisible, undefined, placed ? visitRow : undefined]}
    renderTimeline={pending => loading ? <LoadingBlock /> : empty && !waferOn
      ? <StateMessage icon={<Inbox className="size-4" aria-hidden />} title={m('empty')} />
      : <Timeline ariaLabel={m('timeline')} {...layers.timeline} view={view} timeMark plotNote={model && !pending ? plotNote : undefined} selectedBarId={selected?.id ?? null}
          paint={highlighted?.paint ?? layers.timeline.paint} barActions={barActions} selectionActions={highlightLine}
          onSelectBar={chooseBar}
          keepSelectedRowOnResize={compareOpen} fill showBarTable={false} leastSpan={1_000} rowHeader={<BasisControl basis={basis} />} />}>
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
    {waferNotice && !(highlightUsesLinks && highlightLine) && <StateMessage compact tone="warning"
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
                  setSelected({ id: bar.id, revision: summary.revision, start: Math.max(bar.start, domain[0]), visitId });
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
  return <div ref={home} className="flex h-full min-h-0 flex-col" onWheelCapture={cancel} onPointerDownCapture={cancel} onKeyDownCapture={cancel}>
    {children}
    {renderTimeline(pending)}
  </div>;
}

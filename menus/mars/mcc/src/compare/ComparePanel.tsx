import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Search } from 'lucide-react';
import { LoadingBlock, PanelOptions, SegmentedRadio, Timeline, useTimelineView, type PanelOption, type TimelineProps } from '@ap/components';
import { formatDateTime, formatNumber } from '@ap/contracts';
import { useI18n, useMessages } from '@ap/kernel';
import {
  Button, Combobox, DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem,
  DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger,
  IconButton, Popover, PopoverContent, PopoverTrigger, useFocusHome,
} from '@ap/ui';
import { MCC_COMPARE_MESSAGES, MCC_MESSAGES } from '../messages';
import type { MccWaferVisitRow } from '../endpoints';
import type { MccSummary } from '../summary';
import { barSeconds } from '../barLength';
import { motionPalette } from '../timelineLayers';
import { buildCompareLayers, compareOverlays, compareTimelineId, compareTimelineRowId, compareValueColumn, readCompareTimelineId, withRouteGroups,
  type CompareBarRef, type CompareLayerRow } from './layers';
import { placeKey, type ComparePlace, type CompareRow } from './rows';
import type { useCompareLot, useCompareSource } from './useCompareReads';
import { compareValueOfRow, sortCompareRows, summarizeCompare, summarizeVisitTimes, type CompareCellValue, type CompareSortBy, type CompareValueMode } from './values';

export type CompareChoice = (CompareBarRef & { lotSeed: string; place?: ComparePlace }) | { place: ComparePlace };
export type CompareState = {
  lots: readonly string[];
  out: ReadonlySet<string>;
  chosen: CompareChoice | null;
  count: CompareValueMode;
  sort: CompareSortBy | null;
  align: boolean;
  minMax: boolean;
  mode: 'wafer' | 'lot';
};

type Lot = ReturnType<typeof useCompareLot>;
type Source = ReturnType<typeof useCompareSource>;
type JumpBar = CompareRow['bars'][number];
type Props = {
  state: CompareState;
  setState: Dispatch<SetStateAction<CompareState>>;
  lots: readonly Lot[];
  source: Source;
  knownVisits: readonly MccWaferVisitRow[];
  sameLot: boolean;
  onChoose: () => void;
  onCompareAction: () => void;
  onRemoveLot: (seed: string) => void;
  onAdd: (visitId: string, barId?: string) => void;
  jumpRow: (bar: JumpBar, visitId: string) => string | undefined;
  missingRowReason: string;
  onJump: (bar: JumpBar, visitId: string, row: string) => void;
  onReloadSummary: () => void;
  accessNotice: ReactNode;
  summary: MccSummary;
  owner: string;
  domain: readonly [number, number];
  opening: boolean;
};

const labels = MCC_COMPARE_MESSAGES;
const sortOptions: PanelOption[] = [{
  id: 'sort', pageKey: 'sort', kind: 'choice', label: labels.sort, default: 'entry',
  choices: (['entry', 'route', 'total', 'value'] as const).map(value => ({ value, label: labels[value] })),
}];
const viewOptions: PanelOption[] = [
  { id: 'minMax', pageKey: 'minMax', kind: 'toggle', label: labels.minMax, on: labels.on, off: labels.off },
];
const steps = { prevMotion: ChevronLeft, nextMotion: ChevronRight, prevWafer: ChevronUp, nextWafer: ChevronDown };
const groupId = (seed: string) => `pass:${seed}`;
const sortFor = (mode: CompareState['mode']) => mode === 'lot' ? 'route' : 'entry';
const toRow = (row: CompareLayerRow): CompareRow[] => row.row ? [row.row] : [];
const stayKey = ({ moduleType, visit }: Pick<ComparePlace, 'moduleType' | 'visit'>) => JSON.stringify([moduleType, visit]);

export default function ComparePanel({
  state, setState, lots, source, knownVisits, sameLot, onChoose, onCompareAction, onRemoveLot, onAdd, jumpRow, missingRowReason, onJump, onReloadSummary, accessNotice, summary, owner, domain, opening,
}: Props) {
  const m = useMessages(MCC_COMPARE_MESSAGES);
  const mainText = useMessages(MCC_MESSAGES);
  const { lang } = useI18n();
  const { align, count, chosen, minMax, mode, out, sort } = state;
  const elapsedLot = useTimelineView({ initial: { rowHeight: 10 } });
  const alignedLot = useTimelineView({ initial: { rowHeight: 10 } });
  const elapsedWafer = useTimelineView({ initial: { rowHeight: 40 }, timeOf: elapsedLot });
  const alignedWafer = useTimelineView({ initial: { rowHeight: 40 }, timeOf: alignedLot });
  const views = { elapsed: { lot: elapsedLot, wafer: elapsedWafer }, aligned: { lot: alignedLot, wafer: alignedWafer } };
  const axisViews = views[align ? 'aligned' : 'elapsed'];
  const view = axisViews[mode];
  const focusHome = useFocusHome<HTMLDivElement>();
  const chips = useRef<HTMLDivElement>(null);
  const addField = useRef<HTMLButtonElement>(null);
  const chipToFocus = useRef<string | null>(null);
  const [search, setSearch] = useState('');
  const [findOpen, setFindOpen] = useState(false);
  const visibleSeeds = state.lots;
  const cards = useMemo(() => visibleSeeds.flatMap((seed, index) => {
    const lot = lots[index];
    if (!lot) return [];
    const seedVisit = lot.all.find(visit => visit.visitId === seed) ?? knownVisits.find(visit => visit.visitId === seed);
    const name = seedVisit ? seedVisit.lotId ?? m('lotUnknown') :
      m(lot.loading ? 'loading' : lot.empty ? 'lot' : 'readMissing');
    const duplicates = seedVisit?.lotId && lots.some((other, i) => i !== index && other.all.some(visit => visit.lotId === name));
    const entry = seedVisit?.enteredAt;
    const letter = index === 0 ? 'A' : 'B';
    const named = visibleSeeds.length === 2 ? m('letteredLot', { letter, name }) : name;
    const label = duplicates ? m('lotPass', { lot: named, entry: entry == null
      ? m('entryUnknown') : formatDateTime(new Date(entry)).replace('T', ' ') }) : named;
    const group = groupId(seed);
    const rows = lot.visits.map((visit, i): CompareLayerRow => ({
      id: visit.visitId, label: visit.waferName ?? m('waferUnknown'), group, ...lot.rows?.[i],
    }));
    return [{ seed, group, letter, name, label, lot, rows }];
  }), [visibleSeeds, lots, knownVisits, m]);
  const all = useMemo(() => cards.flatMap(card => card.rows), [cards]);
  const tableRowLabels = useMemo(() => cards.length === 2 ? new Map(cards.flatMap(card =>
    card.rows.map(row => [compareTimelineRowId(row.id), m('waferInLot', { lot: card.label, wafer: row.label })] as const),
  )) : undefined, [cards, m]);
  const byId = useMemo(() => new Map(all.map(row => [row.id, row])), [all]);
  const activeLot = chosen && 'lotSeed' in chosen ? cards.find(card => card.seed === chosen.lotSeed) : undefined;
  const selectedRow = chosen && 'visitId' in chosen ? activeLot?.rows.find(row => row.id === chosen.visitId) : undefined;
  const selectedBar = chosen && 'barId' in chosen ? selectedRow?.row?.bars.find(bar => bar.id === chosen.barId) : undefined;
  const jumpTarget = selectedBar && selectedRow ? jumpRow(selectedBar, selectedRow.id) : undefined;
  const place = selectedBar ? selectedBar.place : chosen?.place ?? null;

  // Keep the last verified place for a refresh that retires the exact bar. A present bar owns its current place.
  useEffect(() => {
    if (!chosen || !('barId' in chosen) || !selectedBar || selectedBar.place === (chosen.place ?? null)) return;
    setState(current => {
      if (current.chosen !== chosen) return current;
      return { ...current, chosen: { ...chosen, place: selectedBar.place ?? undefined } };
    });
  }, [chosen, selectedBar, setState]);

  const visible = useMemo(() => all.filter(row => !out.has(row.id)), [all, out]);
  const stats = useMemo(() => place ? summarizeCompare(visible.flatMap(toRow), place, count,
    row => mode === 'lot' ? byId.get(row.input.visitId)?.group ?? null : null) : null, [visible, place, count, byId, mode]);
  const order = sort ?? sortFor(mode);
  const orderedStats = order === 'value' ? stats : undefined;
  const rows = useMemo(() => {
    const display = (list: readonly CompareLayerRow[]) => [
      ...sortCompareRows(list.flatMap(toRow), order, orderedStats ?? undefined).flatMap(row => byId.get(row.input.visitId) ?? []),
      ...list.filter(row => !row.row),
    ];
    const readable = visible.filter(row => !cards.some(card => card.group === row.group && (card.lot.failed || card.lot.limited)));
    if (mode === 'wafer') return display(readable).map(row => ({ ...row, group: undefined }));
    const lots = cards.map(card => ({
      group: card.group, members: readable.filter(row => row.group === card.group),
    })).filter(({ members }) => members.length > 0);
    return lots.flatMap(({ group, members }, index) => {
      const arranged = order === 'route' ? withRouteGroups(members, (types, count, routes) => {
        if (!types) return m('routeUnknown', { count });
        const countOf = (route: readonly string[], type: string) => route.filter(item => item === type).length;
        const pm = countOf(types, 'PM');
        const other = [...new Set(routes.flat())].filter(type => type !== 'PM' && routes.some(route => countOf(route, type) !== countOf(types, type)));
        const ambiguous = routes.some(route => route !== types && ['PM', ...other].every(type => countOf(route, type) === countOf(types, type)));
        const pmName = pm ? m(pm === 1 ? 'routeOnce' : pm === 2 ? 'routeTwice' : pm === 3 ? 'routeThrice' : 'routeMany', { type: 'PM', count: pm }) : '';
        const additions = other.flatMap(type => {
          const n = countOf(types, type);
          return n > 1 ? [m('routeMany', { type, count: n })] : n === 1 ? [type] : [];
        });
        const route = (!ambiguous && [pmName, ...additions].filter(Boolean).join(' + ')) || types.join(' › ') || m('unknown');
        return m('routeGroup', { route, count });
      }) : display(members);
      return [
        ...(index > 0 ? [{ id: JSON.stringify(['lot-space', group]), label: '', spacer: true }] : []),
        { id: JSON.stringify(['heading-space', group]), group, label: '', spacer: true }, ...arranged,
      ];
    });
  }, [order, mode, orderedStats, byId, visible, cards, m]);

  const palette = useMemo(() => motionPalette(summary, lang), [summary, lang]);
  const pendingLetter = cards.find(({ lot }) => lot.loading)?.letter;
  const waferCountLabel = m('waferCount', { count: visible.length });
  const groups = useMemo(() => mode === 'lot' ? cards.map(({ group: id, label }) => ({ id, label })) : [], [cards, mode]);
  const layers = useMemo(() => buildCompareLayers(rows, {
    revision: owner, align, groups, palette, kinds: summary.kinds, other: m('other'),
    modules: mode === 'wafer' ? summary.modules : undefined,
  }), [rows, owner, summary.kinds, summary.modules, align, groups, palette, m, mode]);
  const overlays = useMemo(() => compareOverlays(rows, place, count, stats, minMax, align),
    [rows, place, count, stats, minMax, align]);
  const hasMaximum = overlays.some(overlay => overlay.id === 'largest');
  const hasMinimum = overlays.some(overlay => overlay.id === 'smallest');
  const axis = layers.data.domain;
  const ready = rows.some(row => row.row || row.missing);
  const [lastDomain, setLastDomain] = useState<{ align: boolean; axis: [number, number] } | null>(null);
  if (ready && (!lastDomain || lastDomain.align !== align ||
      lastDomain.axis[0] !== axis[0] || lastDomain.axis[1] !== axis[1])) {
    setLastDomain({ align, axis });
  }
  // Names arrive before Motion data. Keep the last axis while painting the SDK's loading state.
  const data = useMemo(() => ready ? layers.data : {
    ...layers.data, domain: lastDomain?.align === align ? lastDomain.axis : axis, chunks: [],
  }, [ready, layers.data, lastDomain, align, axis]);
  useLayoutEffect(() => {
    const target = chipToFocus.current;
    if (target === null) return;
    chipToFocus.current = null;
    const next = Array.from(chips.current?.querySelectorAll<HTMLButtonElement>('[data-compare-chip]') ?? [])
      .find(button => button.dataset.compareChip === target);
    (next ?? addField.current)?.focus();
  }, [cards, out]);

  const field = <K extends keyof CompareState>(name: K, value: CompareState[K]) => {
    onCompareAction();
    setState(current => ({ ...current, [name]: value }));
  };
  const changeMode = (next: CompareState['mode']) => {
    if (next === mode) return;
    field('mode', next);
  };
  const changeAxis = (next: boolean) => {
    if (next === align) return;
    const target = views[next ? 'aligned' : 'elapsed'];
    for (const kind of ['lot', 'wafer'] as const) {
      target[kind].set({ rowHeight: axisViews[kind].get().rowHeight });
    }
    field('align', next);
  };
  const choose = (ref: CompareBarRef | null, reveal = false) => {
    const row = ref && byId.get(ref.visitId);
    const lot = cards.find(card => card.group === row?.group);
    const bar = ref && row?.row?.bars.find(item => item.id === ref.barId);
    if (ref && (!lot || !bar)) return;
    onChoose();
    setState(current => ({ ...current, chosen: ref && lot && bar
      ? { ...ref, lotSeed: lot.seed, place: bar.place ?? undefined } : null }));
    if (ref && reveal) view.revealBar(compareTimelineId(ref));
  };
  const seconds = useCallback((ms: number, digits?: number) => m('seconds', { seconds: barSeconds(ms, lang, digits) }), [m, lang]);
  const rowPresentation = useMemo((): TimelineProps['rowPresentation'] => {
    // eslint-disable-next-line shadcn/no-raw-colors -- Timeline resolves the scoped neutral on its canvas.
    const base = { tickLines: true, thinSegments: true, selectedOutline: 'text-primary' } as const;
    if (mode === 'wafer') return { ...base, nameNotes: new Map(rows.flatMap(({ id, row }) =>
      row?.totalMs == null ? [] : [[compareTimelineRowId(id), seconds(row.totalMs)]])) };
    const restingNames = new Map(rows.flatMap(row => row.gutterLabel ? [[compareTimelineRowId(row.id), row.gutterLabel]] : []));
    const plotNotes = new Map<string, string>();
    for (const { group } of cards) {
      const members = rows.filter(row => row.group === group && !row.spacer);
      const { count, middle, min, max } = summarizeVisitTimes(members.flatMap(toRow));
      if (middle === null || min === undefined || max === undefined) continue;
      const number = (ms: number) => formatNumber(ms / 1_000, lang, { maximumFractionDigits: 1 });
      plotNotes.set(`group:${group}`, m(count === members.length ? 'lotElapsed' : 'lotElapsedPartial',
        { count, total: members.length, time: seconds(middle), min: number(min), max: number(max) }));
    }
    return { ...base, restingNames, plotNotes, groupCountsInPlot: cards.length === 2 };
  }, [mode, rows, cards, lang, m, seconds]);
  const differenceText = useCallback((ms: number, signed: boolean, withUnits = true) => {
    const number = formatNumber(Math.abs(ms) / 1_000, lang, { maximumFractionDigits: 1 });
    const sign = !signed ? '' : ms > 0 ? '+' : '−';
    return ms !== 0 && Math.abs(ms) < 50
      ? m('underTenth', { time: m('seconds', { seconds: sign + formatNumber(0.1, lang) }) })
      : withUnits ? m('seconds', { seconds: sign + number }) : sign + number;
  }, [lang, m]);
  const valueText = useCallback((value: CompareCellValue | undefined) => value?.kind === 'value'
    ? count === 'all-occurrences' ? m('countTime', { time: seconds(value.ms), count: value.count }) : seconds(value.ms)
    : m(value?.kind ?? 'unknown'), [m, count, seconds]);
  const placeText = (position: ComparePlace) => m('place', {
    type: position.moduleType, motion: position.motion, visit: position.visit, occurrence: position.occurrence,
  });
  const statFor = (group: string | undefined) => stats?.lotMedians.find(lot => lot.lotId === group);
  const { of, max } = useMemo(() => compareValueColumn(rows, stats, layers.outOfOrder, {
    value: valueText, loading: m('loading'), missing: m('readMissing'),
    entryUnknown: m('entryUnknown'), entryUnknownShort: m('entryUnknownShort'), otherOrder: m('otherOrderRow'),
    median: (ms, sample) => sample
      ? m('medianWithCount', { time: seconds(ms), count: sample.valueCount, total: sample.rowCount })
      : m('medianInColumn', { time: seconds(ms) }),
    annotation: ms => ms === 0 ? undefined : {
      text: differenceText(ms, true, false),
      warning: ms > 0,
    },
  }, mode === 'lot'), [rows, stats, layers.outOfOrder, valueText, seconds, differenceText, m, mode]);
  const valueName = place ? mode === 'lot' ? `0–${seconds(max)}` : m('timeAndDifference') : m('selectedMotion');
  const rowValues = useMemo((): TimelineProps['rowValues'] => of.size ? { name: valueName, of } : undefined, [valueName, of]);
  const mark = chosen && 'visitId' in chosen ? compareTimelineId(chosen) : null;
  const [firstCard, secondCard] = cards;
  const a = firstCard && statFor(firstCard.group)?.medianMs, b = secondCard && statFor(secondCard.group)?.medianMs;
  const activeValue = selectedRow?.row && place
    ? stats?.values.get(selectedRow.id) ?? compareValueOfRow(selectedRow.row, place, count) : undefined;
  const waferMedian = mode === 'wafer' ? stats?.lotMedians[0] : undefined;
  const activeMedian = mode === 'wafer' ? waferMedian?.medianMs : statFor(activeLot?.group)?.medianMs;
  const candidateRow = selectedRow?.row && !out.has(selectedRow.id) ? selectedRow : rows.find(row => row.row);
  const candidateBars = candidateRow?.row?.bars.filter(bar => !align || bar.place) ?? [];
  const currentBar = selectedBar ? candidateBars.indexOf(selectedBar) : -1;
  const motionStep = (direction: number) => {
    const bar = candidateBars[currentBar + direction];
    return bar && candidateRow ? { visitId: candidateRow.id, barId: bar.id } : undefined;
  };
  const waferStep = (direction: number) => {
    if (!place) return;
    const key = placeKey(place);
    const ordered = direction > 0 ? rows : [...rows].reverse();
    const after = ordered.findIndex(row => row.id === selectedRow?.id);
    for (const item of ordered.slice(after + 1)) {
      const bar = item.row?.barByPlace.get(key);
      if (bar) return { visitId: item.id, barId: bar.id };
    }
  };
  const onChip = (id: string, remove: () => void) => {
    const buttons = Array.from(chips.current?.querySelectorAll<HTMLButtonElement>('[data-compare-chip]') ?? []);
    const at = buttons.findIndex(button => button.dataset.compareChip === id);
    chipToFocus.current = buttons[at + 1]?.dataset.compareChip ?? '';
    remove();
  };
  const ticks = useMemo<TimelineProps['ticks']>(() => {
    if (!align) return undefined;
    const transfers = new Set(rows.flatMap(toRow).flatMap(row => row.stays.filter(stay => stay.transfer).map(stayKey)));
    const seen = new Set<string>();
    const labels = layers.lanes.flatMap(({ place, startMs }) => {
      const key = stayKey(place);
      if (transfers.has(key) || seen.has(key)) return [];
      seen.add(key);
      return [{ time: startMs, text: m('lane', { type: place.moduleType, visit: place.visit }) }];
    });
    return () => labels;
  }, [align, layers.lanes, m, rows]);

  const denied = source.status === 'denied' || lots.some(lot => lot.denied);
  if (denied) return accessNotice;

  const knownSource = source.status === 'linked';
  const addLotKey = state.lots.length === 0 ? 'addFirstLot' : state.lots.length === 1 ? 'addLot' : 'replaceLot';
  const inLots = knownSource && (state.lots.includes(source.visit.visitId) || lots.some(lot => lot.all.some(visit => visit.visitId === source.visit.visitId)));
  const canAddSelection = knownSource && !inLots && !opening;
  const names = [];
  const needle = search.trim().toLocaleLowerCase(lang);
  if (needle) for (const visit of knownVisits) {
    if (!visit.waferName?.toLocaleLowerCase(lang).includes(needle)) continue;
    names.push({ value: visit.visitId, label: visit.lotId ? `${visit.waferName} · ${visit.lotId}` : visit.waferName });
    if (names.length > 30) break;
  }
  const sourceMessage = {
    choose: 'chooseBar', loading: 'linkLoading', failed: 'linkFailed', none: 'linkNone', unknown: 'linkUnknown',
  } as const;
  const stepButtons = [
    { id: 'prevMotion', target: motionStep(-1) },
    { id: 'nextMotion', target: motionStep(1) },
    { id: 'prevWafer', target: waferStep(-1) },
    { id: 'nextWafer', target: waferStep(1) },
  ] as const;
  const outside = selectedBar && (selectedBar.end < domain[0] || selectedBar.start >= domain[1]);
  const firstOnly = rows.some(row => row.row) && !rows.some(row => row.row?.originIsEntry);
  const setWaferIncluded = (id: string, included: boolean) => {
    onCompareAction();
    setState(current => {
      const next = new Set(current.out);
      if (included) next.delete(id);
      else next.add(id);
      return { ...current, out: next };
    });
  };
  const difference = !firstCard || !secondCard || a == null || b == null ? null : a === b ? m('equalLots')
    : m('medianDiff', { lot: (b > a ? secondCard : firstCard).letter, time: differenceText(b - a, false) });
  const waferDelta = activeValue?.kind === 'value' && activeMedian != null ? activeValue.ms - activeMedian : undefined;
  const waferResult = selectedRow && selectedBar && [
    m('waferValue', { wafer: selectedRow.label, time: place ? valueText(activeValue) : seconds(selectedBar.durationMs) }),
    waferDelta === 0 ? m('equalMedian') : waferDelta !== undefined && m('waferDiff', { delta: differenceText(waferDelta, true) }),
  ].filter(Boolean).join(' · ');
  const extremes = minMax && stats ? ([
    { name: m('maximum'), ids: stats.maxVisitIds, ms: stats.maxMs },
    { name: m('minimum'), ids: stats.minVisitIds, ms: stats.minMs },
  ]).flatMap(({ name, ids, ms }) => {
    const first = byId.get(ids[0] ?? '');
    if (!first || ms === null) return [];
    const wafer = ids.length === 1 ? first.label : m('extremeTies', { wafer: first.label, count: ids.length - 1 });
    return [{ text: m('extremeResult', { extreme: name, wafer, time: seconds(ms) }),
      chosen: selectedRow && ids.includes(selectedRow.id) ? name : null }];
  }) : [];
  const median = waferMedian?.medianMs != null && m('medianWithCount', {
    time: seconds(waferMedian.medianMs), count: waferMedian.valueCount, total: visible.length,
  });
  const chosenExtreme = waferResult && extremes.find(extreme => extreme.chosen)?.chosen;
  const entryNote = waferResult && selectedRow?.row && !selectedRow.row.originIsEntry && m('entryUnknown');
  const leadResult = difference || median;
  const primaryResult = [leadResult, waferResult].filter(Boolean).join(' · ');
  const trailingResult = [entryNote, chosenExtreme, ...extremes.map(extreme => extreme.text)].filter(Boolean).join(' · ');
  const fullResult = [primaryResult, trailingResult].filter(Boolean).join(' · ');
  return <div className="@container flex h-full min-h-0 flex-col" {...focusHome}>
    <div data-compare-controls className="flex min-h-8 shrink-0 items-center gap-1 overflow-x-auto border-b border-border-subtle px-2 @max-[1100px]:flex-wrap @max-[1100px]:overflow-visible">
      <SegmentedRadio label={m('title')} value={mode} onChange={changeMode}
        options={(['wafer', 'lot'] as const).map(value => ({ value, label: m(value) }))} />
      <PanelOptions options={sortOptions} values={{ sort: order }} onChange={(_, value) => field('sort', value as CompareSortBy)} collapsed={false} />
      <SegmentedRadio label={m('timeBasis')} value={align ? 'align' : 'elapsed'} onChange={value => changeAxis(value === 'align')}
        options={(['elapsed', 'align'] as const).map(value => ({ value, label: m(value) }))} />
      <PanelOptions options={viewOptions} values={{ minMax }} onChange={(_, value) => field('minMax', value === true)} collapsed />
      <div ref={chips} className="ms-auto flex min-w-0 items-center gap-1 @max-[1100px]:ms-0 @max-[1100px]:max-w-full @max-[1100px]:flex-wrap">
        {mode === 'lot' ? cards.map(({ seed, label, rows: lotRows, lot }) => <Button key={seed} data-compare-chip={seed}
          type="button" size="toolbar" variant="outline" className="min-w-0 shrink @max-[1100px]:max-w-full"
          aria-label={m('remove', { name: label })} aria-description={lot.loading ? m('loading') : undefined}
          title={label} onClick={() => onChip(seed, () => onRemoveLot(seed))}>
          <span className="truncate @max-[1100px]:whitespace-normal @max-[1100px]:break-words">{lot.loading ? `${label} · ${m('loading')}` : lot.failed || lot.limited ? label :
            m('lotCount', { lot: label, count: lotRows.filter(row => !out.has(row.id)).length })}</span> ×
        </Button>) : <>
          {visible.slice(0, 2).map(({ id, label, missing }) => <Button key={id} data-compare-chip={compareTimelineRowId(id)}
            type="button" size="toolbar" variant="outline" className="min-w-0 shrink @max-[1100px]:max-w-full"
            aria-label={m('remove', { name: label })} title={label} aria-description={missing ? m('readMissing') : undefined}
            onClick={() => onChip(compareTimelineRowId(id), () => setWaferIncluded(id, false))}>
            <span className="truncate">{label}{missing && <> · {m('readMissing')}</>}</span> ×
          </Button>)}
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild><Button ref={addField} type="button" size="toolbar" variant="outline"
              aria-label={pendingLetter ? m('waferLotLoading', { letter: pendingLetter }) : waferCountLabel}>
              <span className="grid grid-cols-[max-content]">
                <span className={`col-start-1 row-start-1 ${pendingLetter ? 'invisible' : ''}`} aria-hidden={!!pendingLetter}>{waferCountLabel}</span>
                {['A', 'B'].map(letter => <span key={letter}
                  className={`col-start-1 row-start-1 ${pendingLetter === letter ? '' : 'invisible'}`}
                  aria-hidden={pendingLetter !== letter}>{m('waferLotLoading', { letter })}</span>)}
              </span>
              <ChevronDown className="size-3.5" aria-hidden />
            </Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="max-h-64 overflow-y-auto">
              {all.map(({ id, label, missing }) => <DropdownMenuCheckboxItem key={id} checked={!out.has(id)}
                onSelect={event => event.preventDefault()} onCheckedChange={included => setWaferIncluded(id, included)}>
                {label}{missing && <> · {m('readMissing')}</>}
              </DropdownMenuCheckboxItem>)}
              {!all.length && <DropdownMenuItem disabled>{m('chooseBar')}</DropdownMenuItem>}
            </DropdownMenuContent>
          </DropdownMenu>
        </>}
        {canAddSelection && <Button ref={mode === 'lot' ? addField : undefined} type="button" variant="outline"
          size="toolbar" onClick={() => onAdd(source.visit.visitId, source.barId)}>{m(addLotKey)}</Button>}
        {knownVisits.length > 0 && <Popover open={findOpen} onOpenChange={setFindOpen}>
          <PopoverTrigger asChild>{mode === 'lot' && !canAddSelection
            ? <Button ref={addField} type="button" variant="outline" size="toolbar">{m(addLotKey)}</Button>
            : <IconButton label={m('findLot')} variant="ghost" size="icon-sm"><Search className="size-4" aria-hidden /></IconButton>}
          </PopoverTrigger>
          <PopoverContent align="end" aria-label={m('findLot')}>
            <Combobox density="compact" value={null} filterOptions={false} options={names.slice(0, 30)}
              onSearchChange={setSearch} onChange={id => { onAdd(id); setSearch(''); setFindOpen(false); }}
              placeholder={m('findLot')} searchLabel={m('findLot')}
              emptyText={needle ? m('none') : m('findLot')} footerText={names.length > 30 ? m('fewerNames') : undefined} />
          </PopoverContent>
        </Popover>}
      </div>
    </div>
    <div aria-live="polite" className="shrink-0 border-b border-border-subtle px-2 text-xs">
      <div data-compare-motion className="flex min-h-8 items-center gap-1 overflow-x-auto @max-[1100px]:flex-wrap @max-[1100px]:overflow-visible">
        <strong className="shrink-0 @max-[1100px]:max-w-full @max-[1100px]:break-words">{place ? placeText(place) : selectedBar ? m('unknownPlace', { motion: selectedBar.motion }) : m('chooseMotion')}</strong>
        {place && <SegmentedRadio label={m('countBasis')} value={count} onChange={value => field('count', value)}
          options={(['same-place', 'all-occurrences'] as const).map(value => ({ value, label: m(value) }))} />}
        {stepButtons.map(({ id, target }) => {
          const Icon = steps[id];
          return <IconButton key={id} type="button" label={m(id)} variant="ghost" size="icon-xs"
            disabledReason={target ? undefined : m('endOfChoices')} onClick={() => target && choose(target, true)}>
            <Icon className="size-4" aria-hidden />
          </IconButton>;
        })}
        {rows.some(row => row.row?.bars.length) && <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild><Button type="button" variant="ghost" size="toolbar">{m('candidate')}</Button></DropdownMenuTrigger>
          <DropdownMenuContent className="max-h-64 overflow-y-auto" align="start">
            {rows.map(row => row.row?.bars.some(bar => !align || bar.place) && <DropdownMenuSub key={row.id}>
              <DropdownMenuSubTrigger>{row.label}</DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="max-h-64 overflow-y-auto">
                {row.row.bars.filter(bar => !align || bar.place).map(bar =>
                  <DropdownMenuItem key={bar.id} onSelect={() => choose({ visitId: row.id, barId: bar.id }, true)}>
                    {bar.place ? placeText(bar.place) : m('unknownPlace', { motion: bar.motion })} · {seconds(bar.durationMs)}
                  </DropdownMenuItem>)}
              </DropdownMenuSubContent>
            </DropdownMenuSub>)}
          </DropdownMenuContent>
        </DropdownMenu>}
        {(fullResult || selectedBar || outside) && <div className="flex min-w-min flex-1 items-center gap-1 @max-[1100px]:min-w-0 @max-[1100px]:basis-full">
          {fullResult && <div data-compare-result className="min-w-min flex-1 @max-[1100px]:min-w-0">
            <Popover>
              <PopoverTrigger asChild>
                <Button type="button" variant="ghost" size="toolbar" className="w-full justify-start"
                  title={fullResult} aria-label={fullResult}>
                  <span className="flex min-w-0 flex-1 items-center">
                    {primaryResult && <span className="shrink-0 whitespace-nowrap text-xs @max-[1100px]:max-w-full @max-[1100px]:truncate @max-[1100px]:text-start">
                      {leadResult && <strong>{leadResult}</strong>}
                      {leadResult && waferResult && ' · '}{waferResult}
                    </span>}
                    {trailingResult && <span className="@container min-w-0 flex-1">
                      <span className="hidden truncate ps-1 text-start text-xs @min-[2rem]:block">
                        {primaryResult && ' · '}{trailingResult}
                      </span>
                    </span>}
                  </span>
                </Button>
              </PopoverTrigger>
              <PopoverContent align="start" aria-label={m('fullResult')}><p className="break-words text-xs">{fullResult}</p></PopoverContent>
            </Popover>
          </div>}
          {selectedBar && (outside
            ? <span className="ms-auto">{m('outside')}</span>
            : <Button type="button" className="ms-auto shrink-0" variant="link" size="toolbar"
                {...(!jumpTarget && { disabled: true, disabledReason: missingRowReason })}
                onClick={() => { if (jumpTarget && selectedRow) onJump(selectedBar, selectedRow.id, jumpTarget); }}>{m('jump')}</Button>)}
        </div>}
      </div>
      {(opening || !cards.length || (!knownSource && source.status !== 'choose')) && !knownSource && <span>{source.status === 'version-changed' ? mainText('changedChunk') : source.status === 'limited' ? mainText(source.kind === 'visits' ? 'waferVisitsTooLarge' : 'waferLinksTooLarge') : m(sourceMessage[source.status])}
        {source.status === 'failed' && source.retry && <> <Button type="button" variant="link" size="toolbar" onClick={source.retry}>{m('retry')}</Button></>}
        {source.status === 'version-changed' && <> <Button type="button" variant="link" size="toolbar"
          onClick={onReloadSummary}>{mainText('refreshSummary')}</Button></>}
        {(source.status === 'none' || source.status === 'unknown') && <> · {m('chooseAnotherBar')}</>}
      </span>}
      {sameLot && <span>{m('sameLot')}</span>}
      {cards.map(({ seed, label, lot }) => (lot.failed || lot.limited || lot.empty || lot.all.length > lot.visits.length) && <div key={seed}>
        {lot.empty && <span role="status">{m('lotEmpty', { lot: label })}</span>}
        {lot.limited && <span role="status">{m('lotLimited', { lot: label })}</span>}
        {lot.failed && <span role="alert">{m('lotFailed', { lot: label })}{(lot.needsSummary || lot.retry) && <> <Button type="button" size="toolbar"
          variant="link" onClick={lot.needsSummary ? onReloadSummary : lot.retry}>
          {lot.needsSummary ? mainText('refreshSummary') : m('retry')}
        </Button></>}</span>}
        {lot.all.length > lot.visits.length && <span>{m('lotLimit', { lot: label, count: lot.all.length - lot.visits.length })}</span>}
      </div>)}
    </div>
    {rows.length > 0 && <div className="flex min-h-0 flex-1 flex-col">
      <Timeline ariaLabel={m('title')} data={data} rows={layers.rows} paint={layers.paint} rowKey={layers.rowKey}
        barLabels={mode === 'wafer' ? layers.barLabels : undefined}
        rowValues={rowValues}
        overlays={overlays} rowPresentation={rowPresentation}
        gapName={m('unknown')} view={view} selectedBarId={mark} rowStretches={layers.rowStretches}
        legendNote={ready && <>
          {m(align ? 'alignment' : 'waiting')}
          {hasMaximum && <> · <span aria-hidden className="inline-block w-3 border-t-2 border-accent-danger align-middle" /> {m('maximumSolid')}</>}
          {hasMinimum && <> · <span aria-hidden className="inline-block w-3 border-t border-dashed border-accent-primary align-middle" /> {m('minimumDashed')}</>}
          {layers.outOfOrder.size > 0 && <> · {m('otherOrder', { count: layers.outOfOrder.size })}</>}
          {layers.omitted > 0 && <> · {m('omittedBars', { count: layers.omitted })}</>}
        </>}
        onSelectBar={id => choose(id === null ? null : readCompareTimelineId(id))}
        formatTick={seconds} formatTimes={align ? () => '' : (from, to) => `${seconds(from)} – ${seconds(to)}`}
        ticks={ticks} rowHeader={!align && m(firstOnly ? 'fromFirst' : 'fromEntry')}
        describeBar={id => {
          const ref = readCompareTimelineId(id);
          const row = byId.get(ref.visitId);
          const bar = row?.row?.bars.find(bar => bar.id === ref.barId);
          if (!bar) return;
          const module = summary.modules.find(module => module.id === bar.moduleId)?.name;
          const name = bar.place ? placeText(bar.place) : m('unknownPlace', { motion: bar.motion });
          const rowValueRepeatsDuration = count === 'same-place' && place && bar.place &&
            placeKey(place) === placeKey(bar.place) && stats?.values.get(ref.visitId)?.kind === 'value';
          const time = seconds(bar.durationMs);
          const exact = seconds(bar.durationMs, 3);
          return [row?.label, module, name, !rowValueRepeatsDuration && time, exact !== time && m('exactDuration', { time: exact })]
            .filter(Boolean).join(' · ');
        }} describeBarAsName leastSpan={1_000} fill
        showBarTable={place ? { rowValuesHeading: placeText(place), rowHeading: m('waferHeading'), rowLabels: tableRowLabels } : false} showSelectionSummary={false} />
    </div>}
    {!rows.length && lots.some(lot => lot.loading) && <LoadingBlock />}
  </div>;
}

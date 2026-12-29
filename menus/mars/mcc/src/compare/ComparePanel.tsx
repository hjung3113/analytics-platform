import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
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
import { motionPalette } from '../timelineLayers';
import { buildCompareLayers, compareOverlays, compareTimelineId, compareTimelineRowId, compareValueColumn, readCompareTimelineId,
  type CompareBarRef, type CompareLayerRow } from './layers';
import { placeKey, type ComparePlace, type CompareRow } from './rows';
import type { useCompareLot, useCompareSource } from './useCompareReads';
import { compareValueOfRow, sortCompareRows, summarizeCompare, type CompareCellValue, type CompareSortBy, type CompareValueMode } from './values';

export type CompareChoice = (CompareBarRef & { place?: ComparePlace }) | { place: ComparePlace };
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
  onAdd: (visitId: string, barId?: string) => void;
  onJump: (bar: JumpBar, trigger: HTMLButtonElement) => void;
  onReloadSummary: () => void;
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
  { id: 'zoom', pageKey: 'zoom', kind: 'choice', label: labels.zoomLabel, default: '1',
    choices: [{ value: '1', label: labels.zoom1 }, { value: '2', label: labels.zoom2 }, { value: '4', label: labels.zoom4 }] },
];
const steps = { prevMotion: ChevronLeft, nextMotion: ChevronRight, prevWafer: ChevronUp, nextWafer: ChevronDown };
const groupId = (seed: string) => `pass:${seed}`;
const sortFor = (mode: CompareState['mode']) => mode === 'lot' ? 'route' : 'entry';
const toRow = (row: CompareLayerRow): CompareRow[] => row.row ? [row.row] : [];
const stayKey = ({ moduleType, visit }: Pick<ComparePlace, 'moduleType' | 'visit'>) => JSON.stringify([moduleType, visit]);

export default function ComparePanel({
  state, setState, lots, source, knownVisits, sameLot, onAdd, onJump, onReloadSummary, summary, owner, domain, opening,
}: Props) {
  const m = useMessages(MCC_COMPARE_MESSAGES);
  const mainText = useMessages(MCC_MESSAGES);
  const { lang } = useI18n();
  const { align, count, chosen, minMax, mode, out, sort } = state;
  const lotView = useTimelineView({ initial: { rowHeight: 8 } });
  const waferView = useTimelineView({ initial: { rowHeight: 32 } });
  const view = mode === 'lot' ? lotView : waferView;
  const [zoomTime, setZoomTime] = useState(view.get().time);
  useEffect(() => view.subscribe(({ time }) => setZoomTime(current =>
    current?.[0] === time?.[0] && current?.[1] === time?.[1] ? current : time), { when: 'settled' }), [view]);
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
    const label = duplicates ? m('lotPass', { lot: name, pass: index === 0 ? 'A' : 'B', entry: entry === null || entry === undefined
      ? m('entryUnknown') : formatDateTime(new Date(entry)).replace('T', ' ') }) : name;
    const group = groupId(seed);
    const rows = lot.visits.map((visit, i): CompareLayerRow => ({
      id: visit.visitId, label: visit.waferName ?? m('waferUnknown'), group, ...lot.rows?.[i],
    }));
    return [{ seed, group, name, label, lot, rows }];
  }), [visibleSeeds, lots, knownVisits, m]);
  const all = useMemo(() => cards.flatMap(card => card.rows), [cards]);
  const byId = useMemo(() => new Map(all.map(row => [row.id, row])), [all]);
  const selectedRow = chosen && 'visitId' in chosen ? byId.get(chosen.visitId) : undefined;
  const selectedBar = chosen && 'barId' in chosen ? selectedRow?.row?.bars.find(bar => bar.id === chosen.barId) : undefined;
  const place = selectedBar ? selectedBar.place : chosen?.place ?? null;

  // Keep the last verified place for a refresh that retires the exact bar. A present bar owns its current place.
  useEffect(() => {
    if (!chosen || !('barId' in chosen) || !selectedBar || selectedBar.place === (chosen.place ?? null)) return;
    setState(current => {
      if (current.chosen !== chosen) return current;
      return { ...current, chosen: { visitId: chosen.visitId, barId: chosen.barId, place: selectedBar.place ?? undefined } };
    });
  }, [chosen, selectedBar, setState]);

  const visible = useMemo(() => all.filter(row => !out.has(row.id)), [all, out]);
  const stats = useMemo(() => place ? summarizeCompare(visible.flatMap(toRow), place, count,
    row => byId.get(row.input.visitId)?.group ?? null) : null, [visible, place, count, byId]);
  const order = sort ?? sortFor(mode);
  const orderedStats = order === 'value' ? stats : undefined;
  const rows = useMemo(() => {
    const display = (list: readonly CompareLayerRow[]) => [
      ...sortCompareRows(list.flatMap(toRow), order, orderedStats ?? undefined).flatMap(row => byId.get(row.input.visitId) ?? []),
      ...list.filter(row => !row.row),
    ];
    const readable = visible.filter(row => !cards.some(card => card.group === row.group && (card.lot.failed || card.lot.limited)));
    return mode === 'lot' ? cards.flatMap(card => display(readable.filter(row => row.group === card.group))) : display(readable)
      .map(row => ({ ...row, group: undefined }));
  }, [order, mode, orderedStats, byId, visible, cards]);

  const palette = useMemo(() => motionPalette(summary, lang), [summary, lang]);
  const groups = useMemo(() => mode === 'lot' ? cards.map(({ group: id, label }) => ({ id, label })) : [], [cards, mode]);
  const layers = useMemo(() => buildCompareLayers(rows, {
    revision: owner, align, groups, palette, kinds: summary.kinds, other: m('other'),
    modules: mode === 'wafer' ? summary.modules : undefined,
  }), [rows, owner, summary.kinds, summary.modules, align, groups, palette, m, mode]);
  const overlays = useMemo(() => compareOverlays(rows, place, count, stats, minMax, align),
    [rows, place, count, stats, minMax, align]);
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

  const field = <K extends keyof CompareState>(name: K, value: CompareState[K]) =>
    setState(current => ({ ...current, [name]: value }));
  const changeMode = (next: CompareState['mode']) => {
    if (next === mode) return;
    const target = next === 'lot' ? lotView : waferView;
    target.set({ time: view.get().time });
    field('mode', next);
  };
  const choose = (ref: CompareBarRef | null, reveal = false) => {
    const bar = ref && byId.get(ref.visitId)?.row?.bars.find(item => item.id === ref.barId);
    setState(current => ({ ...current, chosen: ref && { ...ref, place: bar?.place ?? undefined } }));
    if (ref && reveal) view.revealBar(compareTimelineId(ref));
  };
  const seconds = useCallback((ms: number, maximumFractionDigits = Math.abs(ms) < 1_000 ? 3 : 1) => m('seconds', {
    seconds: formatNumber(ms / 1_000, lang, { maximumFractionDigits }),
  }), [m, lang]);
  const deltaText = (ms: number) => {
    const magnitude = formatNumber(Math.abs(ms) / 1_000, lang, { maximumFractionDigits: 1 });
    return magnitude === '0' ? null : m('seconds', { seconds: `${ms > 0 ? '+' : '-'}${magnitude}` });
  };
  const valueText = useCallback((value: CompareCellValue | undefined) => value?.kind === 'value'
    ? count === 'all-occurrences' ? m('countTime', { time: seconds(value.ms), count: value.count }) : seconds(value.ms)
    : m(value?.kind ?? 'unknown'), [m, count, seconds]);
  const placeText = (position: ComparePlace) => m('place', {
    type: position.moduleType, motion: position.motion, visit: position.visit, occurrence: position.occurrence,
  });
  const statFor = (group: string | undefined) => stats?.lotMedians.find(lot => lot.lotId === group);
  const medianText = (card: (typeof cards)[number]) => {
    const stat = statFor(card.group);
    const shown = card.rows.filter(row => !out.has(row.id));
    const unknown = shown.some(row => row.missing || stats?.values.get(row.id)?.kind === 'unknown');
    const time = stat?.medianMs != null ? seconds(stat.medianMs) :
      m(card.lot.loading ? 'loading' : card.lot.failed ? 'readMissing' : unknown ? 'unknown' : 'none');
    return m('median', { lot: card.label, time, count: stat?.valueCount ?? 0, total: shown.length });
  };
  const { of, max } = useMemo(() => compareValueColumn(rows, stats, layers.outOfOrder, {
    value: valueText, seconds, loading: m('loading'), missing: m('readMissing'),
    entryUnknown: m('entryUnknown'), otherOrder: m('otherOrderRow'),
  }), [rows, stats, layers.outOfOrder, valueText, seconds, m]);
  const mark = chosen && 'visitId' in chosen ? compareTimelineId(chosen) : null;
  const a = cards[0] && statFor(cards[0].group)?.medianMs, b = cards[1] && statFor(cards[1].group)?.medianMs;
  const activeValue = selectedRow?.row && place
    ? stats?.values.get(selectedRow.id) ?? compareValueOfRow(selectedRow.row, place, count) : undefined;
  const activeLot = cards.find(card => card.group === selectedRow?.group);
  const activeMedian = statFor(activeLot?.group)?.medianMs;
  const moduleName = summary.modules.find(module => module.id === selectedBar?.moduleId)?.name ?? '';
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
  if (denied) return <p role="alert" className="p-3 text-text-warning-label">{m('forbidden')}</p>;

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
    empty: 'linkEmpty', limited: 'linkLimited',
  } as const;
  const stepButtons = [
    { id: 'prevMotion', target: motionStep(-1) },
    { id: 'nextMotion', target: motionStep(1) },
    { id: 'prevWafer', target: waferStep(-1) },
    { id: 'nextWafer', target: waferStep(1) },
  ] as const;
  const outside = selectedBar && (selectedBar.end < domain[0] || selectedBar.start >= domain[1]);
  const firstOnly = rows.some(row => row.row) && !rows.some(row => row.row?.originIsEntry);
  const zoomScale = zoomTime ? (axis[1] - axis[0]) / (zoomTime[1] - zoomTime[0]) : 1;
  const zoom = (value: string | boolean) => {
    const scale = Number(value);
    const [start, end] = axis;
    const width = Math.max(1_000, (end - start) / scale);
    const [left, right] = view.get().time ?? axis;
    const from = Math.max(start, Math.min((left + right - width) / 2, end - width));
    view.set({ time: scale === 1 ? null : [from, from + width] }, { by: 'person' });
  };
  const removeLot = (seed: string) => setState(current => ({
    ...current, lots: current.lots.filter(id => id !== seed),
    chosen: activeLot?.seed === seed ? (place ? { place } : null) : current.chosen,
  }));
  const setWaferIncluded = (id: string, included: boolean) => setState(current => {
    const next = new Set(current.out);
    if (included) next.delete(id);
    else next.add(id);
    return { ...current, out: next };
  });
  const lotDelta = a != null && b != null ? deltaText(b - a) : undefined;
  const difference = lotDelta === undefined ? null : lotDelta === null ? m('equalLots') : m('medianDiff', { delta: lotDelta });
  const waferDelta = activeValue?.kind === 'value' && activeMedian != null ? deltaText(activeValue.ms - activeMedian) : undefined;
  const waferResult = selectedRow && selectedBar && (waferDelta && activeLot
    ? m('waferDiff', { wafer: selectedRow.label, module: moduleName, time: valueText(activeValue), lot: activeLot.label, delta: waferDelta })
    : [m('waferValue', { wafer: selectedRow.label, module: moduleName, time: place ? valueText(activeValue) : seconds(selectedBar.durationMs) }),
      waferDelta === null && m('equalMedian')].filter(Boolean).join(' · '));
  return <div className="flex h-full min-h-0 flex-col" {...focusHome}>
    <div data-compare-controls className="flex shrink-0 flex-wrap items-center gap-1 border-b border-border-subtle px-2">
      <SegmentedRadio label={m('title')} value={mode} onChange={changeMode}
        options={(['wafer', 'lot'] as const).map(value => ({ value, label: m(value) }))} />
      <PanelOptions options={sortOptions} values={{ sort: order }} onChange={(_, value) => field('sort', value as CompareSortBy)} collapsed={false} />
      <SegmentedRadio label={m('timeBasis')} value={align ? 'align' : 'elapsed'} onChange={value => field('align', value === 'align')}
        options={(['elapsed', 'align'] as const).map(value => ({ value, label: m(value) }))} />
      <PanelOptions options={viewOptions} values={{ minMax, zoom: String(zoomScale) }}
        onChange={(id, value) => id === 'minMax' ? field('minMax', value === true) : zoom(value)} collapsed />
      <div ref={chips} className="ms-auto flex min-w-0 items-center gap-1">
        {mode === 'lot' ? cards.map(({ seed, label, rows: lotRows, lot }) => <Button key={seed} data-compare-chip={seed}
          type="button" size="toolbar" variant="outline" className="min-w-0 shrink"
          aria-label={m('remove', { name: label })} title={label} onClick={() => onChip(seed, () => removeLot(seed))}>
          <span className="truncate">{lot.loading && !lotRows.length ? `${label} · ${m('loading')}` : lot.failed || lot.limited ? label :
            m('lotCount', { lot: label, count: lotRows.filter(row => !out.has(row.id)).length })}</span> ×
        </Button>) : <>
          {visible.slice(0, 2).map(({ id, label, missing }) => <Button key={id} data-compare-chip={compareTimelineRowId(id)}
            type="button" size="toolbar" variant="outline" className="min-w-0 shrink"
            aria-label={m('remove', { name: label })} title={label} aria-description={missing ? m('readMissing') : undefined}
            onClick={() => onChip(compareTimelineRowId(id), () => setWaferIncluded(id, false))}>
            <span className="truncate">{label}{missing && <> · {m('readMissing')}</>}</span> ×
          </Button>)}
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild><Button ref={addField} type="button" size="toolbar" variant="outline">
              {m('waferCount', { count: visible.length })}<ChevronDown className="size-3.5" aria-hidden />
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
    <div aria-live="polite" className="shrink-0 border-b border-border-subtle bg-surface-sunken px-2 text-xs">
      <div data-compare-motion className="flex min-h-7 flex-wrap items-center gap-1">
        <strong>{place ? placeText(place) : selectedBar ? m('unknownPlace', { motion: selectedBar.motion }) : m('chooseMotion')}</strong>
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
        {selectedBar && !outside && <Button type="button" className="ms-auto self-stretch" variant="link" size="toolbar"
          onClick={event => onJump(selectedBar, event.currentTarget)}>{m('jump')}</Button>}
        {outside && <span className="ms-auto">{m('outside')}</span>}
      </div>
      {(place && cards.length > 0 || waferResult) && <div data-compare-result className="flex min-h-5 flex-wrap items-center gap-x-2">
        {difference && <strong>{difference}</strong>}
        {place && cards.map(card => <span key={card.seed}>{medianText(card)}</span>)}
        {waferResult && <span>{waferResult}{selectedRow?.row && !selectedRow.row.originIsEntry && <> · {m('entryUnknown')}</>}</span>}
      </div>}
      {(opening || !cards.length || (!knownSource && source.status !== 'choose')) && !knownSource && <span>{m(sourceMessage[source.status])}
        {source.status === 'failed' && <> <Button type="button" variant="link" size="toolbar" onClick={source.retry}>{m('retry')}</Button></>}
        {(source.status === 'none' || source.status === 'unknown') && <> · {m('chooseAnotherBar')}</>}
      </span>}
      {sameLot && <span>{m('sameLot')}</span>}
      {cards.map(({ seed, label, lot }) => (lot.failed || lot.limited || lot.empty || lot.all.length > lot.visits.length) && <div key={seed}>
        {lot.empty && <span role="status">{m('lotEmpty')}</span>}
        {lot.limited && <span role="status">{m('lotLimited')}</span>}
        {lot.failed && <span role="alert">{m('lotFailed', { lot: label })} <Button type="button" size="toolbar"
          variant="link" onClick={lot.needsSummary ? onReloadSummary : lot.failed}>
          {lot.needsSummary ? mainText('refreshSummary') : m('retry')}
        </Button></span>}
        {lot.all.length > lot.visits.length && <span>{m('lotLimit', { lot: label, count: lot.all.length - lot.visits.length })}</span>}
      </div>)}
    </div>
    {rows.length > 0 && <div className="flex min-h-0 flex-1 flex-col">
      <Timeline ariaLabel={m('title')} data={data} rows={layers.rows} paint={layers.paint} rowKey={layers.rowKey}
        rowValues={of.size ? { name: place ? `0–${seconds(max)}` : m('selectedMotion'), of } : undefined} overlays={overlays}
        gapName={m('unknown')} view={view} selectedBarId={mark} rowStretches={layers.rowStretches}
        legendNote={ready && <>
          {m(align ? 'alignment' : 'waiting')}
          {minMax && place && <> · {m('extrema')}</>}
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
        }} describeBarAsName leastSpan={1_000} fill showBarTable={false} showSelectionSummary={false} />
    </div>}
    {!rows.length && lots.some(lot => lot.loading) && <LoadingBlock />}
  </div>;
}

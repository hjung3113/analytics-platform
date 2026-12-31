import { memo, useCallback, useMemo } from 'react';
import { X } from 'lucide-react';
import { formatNumber } from '@ap/contracts';
import { PlatformDataTable, type PlatformColumn } from '@ap/components';
import { useI18n, useMessages } from '@ap/kernel';
import { Button } from '@ap/ui';
import { MCC_MESSAGES } from './messages';
import { BAR_LIST_LIMIT, type RangeBarRef, type RangeBarsResult } from './rangeBars';
import { rangeBarTime } from './rangeBarTime';
import type { MccSummary } from './summary';
import { useStableWaferChunks } from './useWaferRows';
import { MCC_LINK_STATE, type MccWaferVisits } from './waferLinks';
import type { WaferLinkState } from './waferRows';

type BarListRow = {
  readonly id: string;
  readonly startMs: number;
  readonly startText: string;
  readonly module: string;
  readonly motion: string;
  readonly durationMs: number;
  readonly durationText: string;
  readonly wafer: string;
  readonly waferEmpty: boolean;
  readonly lot: string;
  readonly lotEmpty: boolean;
  readonly ref: RangeBarRef;
};

export type BarListWaferNotice = {
  readonly kind: string;
  readonly text: string;
  readonly action: { readonly label: string; readonly run: () => void } | null;
  readonly announce?: boolean;
};

export type BarListPanelProps = {
  readonly result: RangeBarsResult;
  readonly extraSelected: RangeBarRef | null;
  readonly hasRange: boolean;
  readonly domain: readonly [number, number];
  readonly summary: MccSummary;
  readonly modules: ReadonlyMap<string, MccSummary['modules'][number]>;
  readonly waferChunks: ReadonlyMap<string, WaferLinkState>;
  readonly waferDenied: boolean;
  readonly visits: MccWaferVisits | null;
  readonly visitsStatus: 'denied' | 'loading' | 'ready' | 'visits-failed';
  readonly waferNotices?: readonly BarListWaferNotice[];
  readonly selectedBarId: string | null;
  readonly ownerKey: string;
  readonly onSelectBar: (bar: RangeBarRef) => void;
  readonly onClearRange?: () => void;
};

type MccMessageFn = ReturnType<typeof useMessages<keyof typeof MCC_MESSAGES>>;

function formatDuration(ms: number, m: MccMessageFn, lang: 'ko' | 'en'): string {
  if (ms >= 60_000) {
    const minutes = Math.floor(ms / 60_000);
    const seconds = Math.round((ms % 60_000) / 1000);
    return m('durationMinutesSeconds', { minutes: formatNumber(minutes, lang), seconds: formatNumber(seconds, lang) });
  }
  const sec = ms / 1000;
  const text = ms > 0 && ms < 1000 ? sec.toFixed(1) : formatNumber(Math.round(sec), lang);
  return m('durationSeconds', { value: text });
}

function resolveWaferCells(
  ref: RangeBarRef,
  waferChunks: ReadonlyMap<string, WaferLinkState>,
  waferDenied: boolean,
  visits: MccWaferVisits | null,
  visitsStatus: 'denied' | 'loading' | 'ready' | 'visits-failed',
  m: MccMessageFn,
): { wafer: string; lot: string; waferEmpty: boolean; lotEmpty: boolean } {
  if (waferDenied) {
    const text = m('barCellRefused');
    return { wafer: text, lot: text, waferEmpty: false, lotEmpty: false };
  }
  const state = waferChunks.get(ref.chunkKey);
  if (state?.status === 'denied') {
    const text = m('barCellRefused');
    return { wafer: text, lot: text, waferEmpty: false, lotEmpty: false };
  }
  if (!state || state.status === 'loading') {
    const text = m('barCellLoading');
    return { wafer: text, lot: text, waferEmpty: false, lotEmpty: false };
  }
  if (state.status !== 'ready') {
    const text = m('barCellFailed');
    return { wafer: text, lot: text, waferEmpty: false, lotEmpty: false };
  }
  const { links } = state;
  const code = links.state[ref.index];
  if (code === MCC_LINK_STATE.none) {
    const text = m('barCellNone');
    return { wafer: text, lot: text, waferEmpty: true, lotEmpty: true };
  }
  if (code === MCC_LINK_STATE.unknown) {
    const text = m('barCellUnknown');
    return { wafer: text, lot: text, waferEmpty: false, lotEmpty: false };
  }
  if (!visits) {
    const text = visitsStatus === 'visits-failed' ? m('barCellFailed') : m('barCellLoading');
    return { wafer: text, lot: text, waferEmpty: false, lotEmpty: false };
  }
  const start = links.visitOffset[ref.index] ?? 0;
  const end = links.visitOffset[ref.index + 1] ?? start;
  const waferNames = new Set<string>();
  const lotIds = new Set<string>();
  let hasUnknownName = false;
  let hasUnknownLot = false;
  for (let i = start; i < end; i++) {
    const visit = visits.visits[links.visitOf[i] ?? -1];
    if (!visit) continue;
    if (visit.waferName !== null) waferNames.add(visit.waferName);
    else hasUnknownName = true;
    if (visit.lotId !== null) lotIds.add(visit.lotId);
    else hasUnknownLot = true;
  }
  const waferParts = [...waferNames];
  if (hasUnknownName) waferParts.push(m('barCellNameUnknown'));
  const lotParts = [...lotIds];
  if (hasUnknownLot) lotParts.push(m('waferLotUnknown'));
  return {
    wafer: waferParts.join(', ') || m('barCellNone'),
    lot: lotParts.join(', ') || m('barCellNone'),
    waferEmpty: waferParts.length === 0,
    lotEmpty: lotParts.length === 0,
  };
}

export const BarListPanel = memo(function BarListPanel({
  result,
  extraSelected,
  hasRange,
  domain,
  summary,
  modules,
  waferChunks,
  waferDenied,
  visits,
  visitsStatus,
  waferNotices,
  selectedBarId,
  ownerKey,
  onSelectBar,
  onClearRange,
}: BarListPanelProps) {
  const m = useMessages(MCC_MESSAGES);
  const { lang } = useI18n();

  const columns = useMemo<PlatformColumn<BarListRow>[]>(() => [
    { id: 'start', header: m('barListColStart'), size: 128, cellKind: 'instant-seconds', value: row => row.startMs, cell: row => row.startText },
    { id: 'module', header: m('barListColModule'), size: 104, cellKind: 'longText' },
    { id: 'motion', header: m('barListColMotion'), size: 148, cellKind: 'longText' },
    { id: 'length', header: m('barListColLength'), size: 120, align: 'right', value: row => row.durationMs, cell: row => <span className="min-w-0 truncate tabular">{row.durationText}</span> },
    { id: 'wafer', header: m('barListColWafer'), size: 120, cellKind: 'longText', isCellEmpty: row => row.waferEmpty, cell: row => <span className="min-w-0 truncate">{row.wafer}</span> },
    { id: 'lot', header: m('barListColLot'), size: 100, cellKind: 'longText', isCellEmpty: row => row.lotEmpty, cell: row => <span className="min-w-0 truncate">{row.lot}</span> },
  ], [m]);

  const baseChunks = useStableWaferChunks(useMemo(() => {
    if (!extraSelected || result.listChunkKeys.includes(extraSelected.chunkKey)) return waferChunks;
    const subset = new Map<string, WaferLinkState>();
    for (const key of result.listChunkKeys) {
      const state = waferChunks.get(key);
      if (state) subset.set(key, state);
    }
    return subset;
  }, [waferChunks, extraSelected, result.listChunkKeys]));

  const projectRow = useCallback((ref: RangeBarRef, chunks: ReadonlyMap<string, WaferLinkState>): BarListRow => {
    const modName = (id: string) => modules.get(id)?.name ?? id;
    const kind = summary.kinds[ref.kind];
    const moduleText = kind ? modName(kind.moduleId) : '';
    const motionText = kind
      ? kind.route
        ? `${kind.motion} (${modName(kind.route.fromId)} → ${modName(kind.route.toId)})`
        : kind.motion
      : '';
    const durationMs = Math.max(0, ref.end - ref.start);
    const linked = resolveWaferCells(ref, chunks, waferDenied, visits, visitsStatus, m);
    return {
      id: ref.id,
      startMs: ref.start,
      startText: rangeBarTime(ref.start, domain, 'milliseconds'),
      module: moduleText,
      motion: motionText,
      durationMs,
      durationText: formatDuration(durationMs, m, lang),
      wafer: linked.wafer,
      waferEmpty: linked.waferEmpty,
      lot: linked.lot,
      lotEmpty: linked.lotEmpty,
      ref,
    };
  }, [summary.kinds, modules, waferDenied, visits, visitsStatus, domain, m, lang]);

  const baseRows = useMemo<BarListRow[]>(
    () => result.listBars.map(ref => projectRow(ref, baseChunks)),
    [result.listBars, projectRow, baseChunks],
  );
  const rows = useMemo<BarListRow[]>(
    () => (extraSelected ? [...baseRows, projectRow(extraSelected, waferChunks)] : baseRows),
    [baseRows, extraSelected, projectRow, waferChunks],
  );

  const countText = useMemo(() => {
    const count = formatNumber(result.total, lang);
    if (hasRange) {
      const from = rangeBarTime(result.range[0], domain, 'seconds');
      const to = rangeBarTime(result.range[1], domain, 'seconds');
      return m(result.partial ? 'barPanelRangePartialCount' : 'barPanelRangeCount', { from, to, count });
    }
    return m(result.partial ? 'barPanelWholePeriodPartial' : 'barPanelWholePeriod', { count });
  }, [result.total, result.partial, result.range, hasRange, domain, m, lang]);

  const notes: string[] = [];
  if (result.readingChunks > 0) notes.push(m('barPanelReadingShort'));
  if (result.failedChunks > 0) notes.push(m('barPanelFailedShort'));
  if (result.hasGap) notes.push(m('barPanelHasGap'));
  if (result.listTruncated) {
    const limit = formatNumber(BAR_LIST_LIMIT, lang);
    notes.push(m(extraSelected ? 'barListLimitWithSelected' : 'barListLimitNote', { limit }));
  }

  const emptyText = result.readingChunks > 0
      ? m('barPanelReading')
      : result.failedChunks > 0
        ? m('barPanelFailed')
        : result.hasGap
          ? m('barPanelGapEmpty')
          : m('barPanelEmpty');

  return (
    <div data-mcc-list-panel="" className="flex h-full min-h-0 flex-col">
      <div role="status" className="flex min-h-7 shrink-0 flex-wrap items-center gap-x-1 border-b border-border-subtle px-2.5 text-xs text-text-secondary">
        <span className="tabular-nums">{countText}</span>
        {hasRange && onClearRange && (
          <Button type="button" variant="ghost" size="icon-xs" aria-label={m('rangeClear')} onClick={onClearRange}>
            <X className="size-3" aria-hidden />
          </Button>
        )}
        {notes.length > 0 && <span>· {notes.join(' · ')}</span>}
      </div>
      {waferNotices?.map(({ kind, text, action, announce }) => (
        <div key={kind} className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border-subtle bg-surface-sunken px-2.5 py-1 text-xs text-text-warning-label">
          <span role={announce === false ? undefined : 'alert'} className="min-w-0 break-words">{text}</span>
          {action && <Button type="button" variant="outline" size="toolbar" className="shrink-0" onClick={action.run}>{action.label}</Button>}
        </div>
      ))}
      <div className="min-h-0 flex-1">
        <PlatformDataTable
          key={ownerKey}
          title={m('barListTitle')}
          hideTitle
          compact
          ariaLabel={m('barListTitle')}
          columns={columns}
          rows={rows}
          getRowId={row => row.id}
          preferenceKey="mcc-range-bars"
          pageSize={BAR_LIST_LIMIT + 1}
          fill
          pageOwnedToolbar={{}}
          activeRowId={selectedBarId}
          revealRowId={selectedBarId}
          onRowOpen={row => onSelectBar(row.ref)}
          emptyText={emptyText}
        />
      </div>
    </div>
  );
});

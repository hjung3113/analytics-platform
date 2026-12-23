import { DetailDrawer, QueryView } from '@ap/components';
import { useI18n, useMessages } from '@ap/kernel';
import { Button } from '@ap/ui';
import { isThemeColorToken, readColorToken, useThemeRevision } from '@ap/ui/theme';
import { isHwTimeTrendId, type HwTimeBlock, type HwTimeLevelData, type HwTimeRow, type HwTimeSeries } from '../../endpoints';
import { HW_TIME_MESSAGES } from '../../messages';
import { useHwTimeTrend, type useHwTimeLevel } from '../../shared/data';
import { formatSeconds, missingText, rowIdLabel } from '../../shared/format';
import { StackPanel } from '../../shared/panels/StackPanel';
import { TrendPanel } from '../../shared/panels/TrendPanel';
import { frameTarget, useFrameMarks } from '../../shared/useFrameMarks';
import { unitOf, type TableLevel } from './tableData';

/** One line per series of the row: colour swatch (the series' theme token), name and value with unit; a missing value reads 미측정. */
function SeriesLegend({ series, values, lang }: { series: readonly HwTimeSeries[]; values: Record<string, number | null>; lang: 'ko' | 'en' }) {
  const m = useMessages(HW_TIME_MESSAGES);
  useThemeRevision(); // swatches read token colours while rendering, as in LegendTree
  return <ul aria-label={m('tablePageBreakdownLegend')} className="flex flex-col gap-1 text-xs text-text-secondary">
    {series.map(item => {
      const value = values[item.id] ?? null;
      return <li key={item.id} className="flex items-center gap-2">
        {/* eslint-disable-next-line shadcn/no-inline-styles -- swatch color is the series' theme token resolved at runtime (as in LegendTree) */}
        <span data-legend-swatch aria-hidden className="inline-block size-3 shrink-0 rounded-sm" style={{ backgroundColor: isThemeColorToken(item.color) ? readColorToken(item.color) : undefined }} />
        <span className="min-w-0 flex-1 truncate">{item.name}</span>
        <span className="tabular text-text-primary">{value === null ? missingText(lang) : `${formatSeconds(value, lang)} ${unitOf(lang)}`}</span>
      </li>;
    })}
  </ul>;
}

function TableRowDetailBody({ block, row, level }: { block: HwTimeBlock; row: HwTimeRow; level: TableLevel }) {
  const m = useMessages(HW_TIME_MESSAGES);
  const { lang } = useI18n();
  const trendable = isHwTimeTrendId(row.id);
  const trend = useHwTimeTrend(trendable ? [row.id] : [], trendable);
  const breakdownMarks = useFrameMarks(frameTarget('drawerBreakdown', row.id));
  const dailyMarks = useFrameMarks(frameTarget('drawerTrend', row.id));
  const description = level === 0 ? m('tablePageEquipmentDailyTotal') : m('tablePageSubItemDailyTotalOverAllModules');
  return <div className="flex flex-col gap-3">
    <div className="flex h-40 flex-col">
      <StackPanel chartId="hw-time-table-drawer-stack" title={m('tablePageOperationTimeBreakdown')} block={block}
        visibleSeriesIds={block.series.map(item => item.id)} markSelection={breakdownMarks} />
    </div>
    <SeriesLegend series={block.series} values={row.values} lang={lang} />
    <div className="flex flex-col"><TrendPanel chartId="hw-time-table-drawer-trend" title={m('tablePageDailyTrend')} rowIds={[row.id]} query={trend} level={level}
      description={description} markSelection={dailyMarks} /></div>
  </div>;
}

export function TableRowMissing({ onClose }: { onClose: () => void }) {
  const m = useMessages(HW_TIME_MESSAGES);
  return <div role="status" className="text-sm">
    <p>{m('tablePageRowNotInThisLevel')}</p>
    <Button variant="secondary" size="sm" onClick={onClose}>{m('tablePageClearRowSelection')}</Button>
  </div>;
}

export type TableRowDetail =
  | { kind: 'query'; query: ReturnType<typeof useHwTimeLevel> }
  | { kind: 'missing' }
  | { kind: 'row'; data: HwTimeLevelData; row: HwTimeRow };

export function TableRowDetailDrawer({ focus, level, detail, subtitle, reveal, onClose }: {
  focus: string;
  level: TableLevel;
  detail: TableRowDetail;
  subtitle?: string;
  /** Changes on each user open: brings the detail in front again when another drawer (panel settings) holds the slot (#3662). */
  reveal?: number;
  onClose: () => void;
}) {
  const m = useMessages(HW_TIME_MESSAGES);
  let content;
  if (detail.kind === 'query') {
    content = <QueryView query={detail.query} widgetName={m('tablePageRowDetails')} compact>{() => null}</QueryView>;
  } else if (detail.kind === 'missing') {
    content = <TableRowMissing onClose={onClose} />;
  } else {
    const { data, row } = detail;
    const block: HwTimeBlock = {
      series: (data.level === 2 ? data.detail?.series : data.series) ?? [],
      rows: [row], totals: { values: row.values, total: row.total },
    };
    content = <TableRowDetailBody block={block} row={row} level={level} />;
  }
  return <DetailDrawer id={rowIdLabel(focus)} subtitle={subtitle ?? m('tablePageRowDetailsSyntheticData')} reveal={reveal} onClose={onClose}
    tabs={[{ id: 'summary', label: m('tablePageBreakdown'), content }]} />;
}

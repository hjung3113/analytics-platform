import type { useMessages } from '@ap/kernel';
import { Button } from '@ap/ui';
import type { COMPONENTS_MESSAGES } from '../messages';
import type { AnalysisChartFrameProps, ChartSeries } from './AnalysisChartFrame';
import type { BoundProjection } from './chartBounds';
import { rowGroup, type ChartRowGroups } from './chartRowGroups';
import { partialTotalText } from './chartNumbers';
import { chartPointKey, statusText, type ChartStatus } from './chartStatus';
import type { RowTotal } from './chartValueLabels';
import type { useFramePointSelection } from './useFramePoints';
import { addsToSelection } from '../selectionGesture';
import type { useCategoryVisibility } from './projectCategoryVisibility';
import { withUnit } from './chartUnit';
import { fillPart, fittedTable, type PanelShown } from './usePanelFit';
import { itemAt } from '../itemAt';

type TableProjection = ReturnType<typeof useCategoryVisibility>['table'];
export function FrameTable({
  rows, titleId, rowGroups, xType, fmt, visible, columnName, totals, totalName, unit, bounds, statusEnabled,
  categoryValueMarks, rowLabels, categoryTableLabel, tableFormat, emptyLabels, absentText, formatTotal, formatBound, missingText, statusParts, formatMark, m, pointSelection, fit,
}: {
  fit: PanelShown | null;
  rows: readonly (readonly [string, readonly (number | string | null)[]])[];
  titleId: string;
  rowGroups: ChartRowGroups | undefined;
  fmt: (value: string) => string;
  xType: NonNullable<AnalysisChartFrameProps['xType']>;
  visible: ChartSeries[];
  columnName: (series: ChartSeries) => string;
  totals: TableProjection['totals'];
  totalName: string;
  /** The unit of the value axis, for the columns that are no series. */
  unit: string;
  bounds: BoundProjection | undefined;
  statusEnabled: boolean;
  categoryValueMarks: TableProjection['categoryValueMarks'];
  rowLabels: TableProjection['rowLabels'];
  categoryTableLabel: (x: string) => string;
  tableFormat: (series: ChartSeries) => (value: number) => string;
  emptyLabels: TableProjection['emptyLabels'];
  /** What stands for a value the series does not have at `x`. */
  absentText: (seriesId: string, x: string) => string;
  /** Writes a row total, without the marker of a partial one. */
  formatTotal: (total: RowTotal) => string;
  /** Writes a declared bound. */
  formatBound: (value: number) => string;
  missingText: (missing: readonly string[]) => string;
  statusParts: (x: string) => readonly { id: string; name: string; status: ChartStatus }[];
  formatMark: (value: number | undefined) => string;
  m: ReturnType<typeof useMessages<keyof typeof COMPONENTS_MESSAGES>>;
  pointSelection?: Pick<ReturnType<typeof useFramePointSelection>, 'pointKeys' | 'selectedPointKeys' | 'choosePoint'>;
}) {
  // eslint-disable-next-line shadcn/no-inline-styles -- the height a filled panel has left at runtime
  return <div {...fillPart('table')} style={fittedTable(fit)} className="mx-4 mb-2 max-h-56 overflow-auto rounded-md border border-border-subtle">
    <table aria-labelledby={titleId} className="t-body w-full tabular">
      <thead className="sticky top-0 bg-surface-sunken"><tr>{rowGroups && <th className="t-table-header px-3 py-1.5 text-left text-text-secondary">{rowGroups.header}</th>}<th className="t-table-header px-3 py-1.5 text-left text-text-secondary">{xType === 'time' ? m('chartAxisTime') : m('chartAxisCategory')}</th>{visible.map(s => <th key={s.id} className="t-table-header px-3 py-1.5 text-right text-text-secondary">{columnName(s)}</th>)}{totals && totals.size > 0 && <th className="t-table-header px-3 py-1.5 text-right text-text-secondary">{withUnit(totalName, unit)}</th>}{bounds && [bounds.labels.lower, bounds.labels.upper].map((label, index) => <th key={`bound-${index}`} className="t-table-header px-3 py-1.5 text-right text-text-secondary">{withUnit(label, unit)}</th>)}{statusEnabled && <th className="t-table-header px-3 py-1.5 text-left text-text-secondary">{m('chartHeaderStatus')}</th>}
        {categoryValueMarks && <th scope="col" className="t-table-header px-3 py-1.5 text-right text-text-secondary">{withUnit(categoryValueMarks.label, unit)}</th>}
        {rowLabels && <th scope="col" className="t-table-header px-3 py-1.5 text-right text-text-secondary">{rowLabels.name}</th>}
      </tr></thead>
      <tbody>{rows.map(([x, values]) => <tr key={x} className="border-t border-border-subtle">
        <>{rowGroups && <td className="px-3 py-1">{rowGroup(rowGroups, x)}</td>}<td className="px-3 py-1">{xType === 'time' ? fmt(x) : categoryTableLabel(x)}</td></>
        {values.map((v, i) => {
          const series = itemAt(visible, i);
          const text = typeof v === 'number' ? tableFormat(series)(v) : v ?? emptyLabels?.get(x) ?? absentText(series.id, x);
          const point = { seriesId: series.id, x, value: typeof v === 'number' ? v : null };
          const key = chartPointKey(point);
          const selectable = pointSelection?.pointKeys.has(key);
          return <td key={series.id} className="px-3 py-1 text-right">{selectable && pointSelection
            ? <Button type="button" variant="toggle" size="toolbar" aria-label={`${xType === 'time' ? fmt(x) : categoryTableLabel(x)} · ${series.name} · ${text}`}
              aria-pressed={pointSelection.selectedPointKeys.includes(key)} onClick={event => pointSelection.choosePoint(point, { add: addsToSelection(event) })}>{text}</Button>
            : text}</td>;
        })}
        {totals && totals.size > 0 && <td className="px-3 py-1 text-right">{(() => { const t = totals.get(x); return t ? (t.partial ? `${partialTotalText(formatTotal(t))} (${missingText(t.missing)})` : formatTotal(t)) : '—'; })()}</td>}
        {bounds && [bounds.at(x).lower, bounds.at(x).upper].map((value, index) => <td key={`bound-${index}`} className="px-3 py-1 text-right">{value === undefined ? '' : formatBound(value)}</td>)}
        {statusEnabled && <td className="px-3 py-1">{statusParts(x).map(({ id, name, status }) => <div key={id}>{name}: {statusText(status)}</div>)}</td>}
        {categoryValueMarks && <td className="px-3 py-1 text-right">{formatMark(categoryValueMarks.byCategory.get(x))}</td>}
        {rowLabels && <td className="px-3 py-1 text-right">{rowLabels.byCategory.get(x)}</td>}
      </tr>)}</tbody>
    </table>
  </div>;
}

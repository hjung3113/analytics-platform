import type { useMessages } from '@ap/kernel';
import type { COMPONENTS_MESSAGES } from '../messages';
import type { AnalysisChartFrameProps, ChartSeries } from './AnalysisChartFrame';
import type { BoundProjection } from './chartBounds';
import { rowGroup, type ChartRowGroups } from './chartRowGroups';
import { statusText, type ChartStatus } from './chartStatus';
import type { useCategoryVisibility } from './projectCategoryVisibility';
import { itemAt } from '../itemAt';

type TableProjection = ReturnType<typeof useCategoryVisibility>['table'];
export function FrameTable({
  rows, titleId, rowGroups, xType, fmt, visible, columnName, totals, totalName, bounds, statusEnabled,
  categoryValueMarks, rowLabels, categoryTableLabel, tableFormat, emptyLabels, format, missingText, statusParts, formatMark, m,
}: {
  rows: readonly (readonly [string, readonly (number | string | null)[]])[];
  titleId: string;
  rowGroups: ChartRowGroups | undefined;
  fmt: (value: string) => string;
  xType: NonNullable<AnalysisChartFrameProps['xType']>;
  visible: ChartSeries[];
  columnName: (series: ChartSeries) => string;
  totals: TableProjection['totals'];
  totalName: string;
  bounds: BoundProjection | undefined;
  statusEnabled: boolean;
  categoryValueMarks: TableProjection['categoryValueMarks'];
  rowLabels: TableProjection['rowLabels'];
  categoryTableLabel: (x: string) => string;
  tableFormat: (series: ChartSeries) => (value: number) => string;
  emptyLabels: TableProjection['emptyLabels'];
  format: (value: number) => string;
  missingText: (missing: readonly string[]) => string;
  statusParts: (x: string) => readonly { id: string; name: string; status: ChartStatus }[];
  formatMark: (value: number | undefined) => string;
  m: ReturnType<typeof useMessages<keyof typeof COMPONENTS_MESSAGES>>;
}) {
  return <div className="mx-4 mb-2 max-h-56 overflow-auto rounded-md border border-border-subtle">
    <table aria-labelledby={titleId} className="t-body w-full tabular">
      <thead className="sticky top-0 bg-surface-sunken"><tr>{rowGroups && <th className="t-table-header px-3 py-1.5 text-left text-text-secondary">{rowGroups.header}</th>}<th className="t-table-header px-3 py-1.5 text-left text-text-secondary">{xType === 'time' ? m('chartAxisTime') : m('chartAxisCategory')}</th>{visible.map(s => <th key={s.id} className="t-table-header px-3 py-1.5 text-right text-text-secondary">{columnName(s)}</th>)}{totals && totals.size > 0 && <th className="t-table-header px-3 py-1.5 text-right text-text-secondary">{totalName}</th>}{bounds && [bounds.labels.lower, bounds.labels.upper].map((label, index) => <th key={`bound-${index}`} className="t-table-header px-3 py-1.5 text-right text-text-secondary">{label}</th>)}{statusEnabled && <th className="t-table-header px-3 py-1.5 text-left text-text-secondary">{m('chartHeaderStatus')}</th>}
        {categoryValueMarks && <th scope="col" className="t-table-header px-3 py-1.5 text-right text-text-secondary">{categoryValueMarks.label}</th>}
        {rowLabels && <th scope="col" className="t-table-header px-3 py-1.5 text-right text-text-secondary">{rowLabels.name}</th>}
      </tr></thead>
      <tbody>{rows.map(([x, values]) => <tr key={x} className="border-t border-border-subtle">
        <>{rowGroups && <td className="px-3 py-1">{rowGroup(rowGroups, x)}</td>}<td className="px-3 py-1">{xType === 'time' ? fmt(x) : categoryTableLabel(x)}</td></>
        {values.map((v, i) => <td key={itemAt(visible, i).id} className="px-3 py-1 text-right">{typeof v === 'number' ? tableFormat(itemAt(visible, i))(v) : v ?? emptyLabels?.get(x) ?? '—'}</td>)}
        {totals && totals.size > 0 && <td className="px-3 py-1 text-right">{(() => { const t = totals.get(x); return t ? (t.partial ? `≥ ${format(t.value)} (${missingText(t.missing)})` : format(t.value)) : '—'; })()}</td>}
        {bounds && [bounds.at(x).lower, bounds.at(x).upper].map((value, index) => <td key={`bound-${index}`} className="px-3 py-1 text-right">{value === undefined ? '' : format(value)}</td>)}
        {statusEnabled && <td className="px-3 py-1">{statusParts(x).map(({ id, name, status }) => <div key={id}>{name}: {statusText(status)}</div>)}</td>}
        {categoryValueMarks && <td className="px-3 py-1 text-right">{formatMark(categoryValueMarks.byCategory.get(x))}</td>}
        {rowLabels && <td className="px-3 py-1 text-right">{rowLabels.byCategory.get(x)}</td>}
      </tr>)}</tbody>
    </table>
  </div>;
}

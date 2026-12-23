import { memo, useMemo } from 'react';
import { useMessages } from '@ap/kernel';
import { COMPONENTS_MESSAGES } from '../messages';
import type { ChartRow } from './analysisChartData';
import { useSameValue } from './chartDrawing';
import type { HeatmapSpec } from './heatmapOption';

const CELL_CLASS = 'whitespace-nowrap px-3';

/** The declared names no accepted cell carries. The set keeps a name declared twice to one line: cells are matched by name. */
function useNamesWithoutCell(labels: readonly string[], rows: readonly ChartRow[], axis: 'x' | 'y') {
  return useSameValue(useMemo(() => {
    const used = new Set(rows.map(row => row[axis]));
    return [...new Set(labels)].filter(label => !used.has(label));
  }, [labels, rows, axis]));
}

/** Memoized: a sparse heatmap has hundreds of lines, and the chart around them renders on every selection. */
const NameGroup = memo(function NameGroup({ names, axis, heading, missing, columnCount }: {
  names: readonly string[]; axis: 'x' | 'y'; heading: string; missing: string; columnCount: number;
}) {
  const rest = Array.from({ length: columnCount - 3 }, (_, i) => <td key={i} className={CELL_CLASS} />);
  return <tbody>
    <tr><th scope="rowgroup" colSpan={columnCount} className={`t-table-header text-left ${CELL_CLASS}`}>{heading}</th></tr>
    {names.map(name => <tr key={name}>
      <td className={CELL_CLASS}>{axis === 'x' && name}</td><td className={CELL_CLASS}>{axis === 'y' && name}</td><td className={CELL_CLASS}>{missing}</td>{rest}
    </tr>)}
  </tbody>;
});

/**
 * The row groups of a heatmap's declared columns and rows without a cell (#4618): the axis may shorten or skip their names and no cell
 * carries them. One line per name, not per empty pair, which the summary counts. The heading tells what the lines are and of which axis,
 * so neither depends on the value word, which a menu's `nullLabel` may repeat, nor on a name, which may be blank. A line is no `ChartRow`,
 * so it is not selected, counted or exported. Mount it only in an open table, after the cells' row group.
 */
export function HeatmapEmptyNames({ spec, rows, columnCount }: { spec: HeatmapSpec; rows: readonly ChartRow[]; columnCount: number }) {
  const m = useMessages(COMPONENTS_MESSAGES);
  const columns = useNamesWithoutCell(spec.xLabels, rows, 'x');
  const rowNames = useNamesWithoutCell(spec.yLabels, rows, 'y');
  const shared = { missing: m('chartHeatmapEmpty'), columnCount };
  return <>
    {columns.length > 0 && <NameGroup axis="x" names={columns} heading={m('chartHeatmapEmptyColumns', { count: columns.length })} {...shared} />}
    {rowNames.length > 0 && <NameGroup axis="y" names={rowNames} heading={m('chartHeatmapEmptyRows', { count: rowNames.length })} {...shared} />}
  </>;
}

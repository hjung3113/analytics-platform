import { useMemo } from 'react';
import { useMessages } from '@ap/kernel';
import { COMPONENTS_MESSAGES } from '../messages';
import type { ChartRow } from './analysisChartData';
import type { HeatmapSpec } from './heatmapOption';

const CELL_CLASS = 'whitespace-nowrap px-3';

/**
 * The table lines of a heatmap's declared columns and rows without a cell (#4618): the axis may shorten or skip their names and no cell
 * carries them. One line per name, not per empty pair, which the summary counts. A line is no `ChartRow`, so it is not selected,
 * counted or exported. Mount it only in an open table, after the cells' rows.
 */
export function HeatmapEmptyNames({ spec, rows, columnCount }: { spec: HeatmapSpec; rows: readonly ChartRow[]; columnCount: number }) {
  const m = useMessages(COMPONENTS_MESSAGES);
  const { xLabels, yLabels } = spec;
  const lines = useMemo(() => {
    // The set also keeps a name declared twice to one line: cells are matched by name.
    const without = (labels: readonly string[], used: ReadonlySet<string | undefined>) => [...new Set(labels)].filter(label => !used.has(label));
    return [
      ...without(xLabels, new Set(rows.map(row => row.x))).map(name => ({ key: `x:${name}`, x: name, y: '' })),
      ...without(yLabels, new Set(rows.map(row => row.y))).map(name => ({ key: `y:${name}`, x: '', y: name })),
    ];
  }, [xLabels, yLabels, rows]);
  const rest = Array.from({ length: columnCount - 3 }, (_, i) => <td key={i} className={CELL_CLASS} />);
  return <>{lines.map(({ key, x, y }) => <tr key={key}>
    <td className={CELL_CLASS}>{x}</td><td className={CELL_CLASS}>{y}</td><td className={CELL_CLASS}>{m('chartHeatmapEmpty')}</td>{rest}
  </tr>)}</>;
}

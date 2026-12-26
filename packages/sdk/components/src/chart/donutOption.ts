import type { EChartsCoreOption } from 'echarts/core';
import { chartColors as colors } from './analysisChartData';
import type { ChartRow } from './chartRows';
import { CHART_MARKS, selectionRing } from './chartMarks';
import { token } from './EChart';
import { kindItemTooltip } from './kindItemTooltip';

/** The hole of the ring, in percent of the shorter side of the plot. */
export const DONUT_HOLE = 55;

export function buildDonutOption({ rows, activeSet, valueText, share }: {
  rows: readonly ChartRow[]; activeSet: ReadonlySet<string>; valueText: (value: number | null) => string; share: (row: ChartRow) => string;
}): EChartsCoreOption {
  return {
    tooltip: kindItemTooltip<{ dataIndex: number }>(params => {
      const row = rows[params.dataIndex];
      return row && [`${row.groupLabel ?? row.label}: ${valueText(row.value)}`, share(row)];
    }),
    series: [{ type: 'pie', sdkMark: 'donut', radius: [`${DONUT_HOLE}%`, '80%'], itemStyle: { borderRadius: CHART_MARKS.donutRadius }, selectedMode: false, emphasis: { focus: 'none', scale: false }, label: { show: false }, data: rows.map(row => ({ name: row.label, value: row.value, itemStyle: { color: row.color === undefined ? undefined : token(row.color), borderColor: token(colors.selection), borderWidth: selectionRing(activeSet.has(row.key)) } })) }],
  };
}

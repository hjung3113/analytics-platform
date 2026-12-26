import type { EChartsCoreOption } from 'echarts/core';
import { chartColors as colors } from './analysisChartData';
import type { ChartRow } from './chartRows';
import { DONUT_RING } from './chartTextFit';
import { CHART_MARKS, selectionRing } from './chartMarks';
import { token } from './EChart';
import { kindItemTooltip } from './kindItemTooltip';

export function buildDonutOption({ rows, activeSet, valueText, share, low = false }: {
  rows: readonly ChartRow[]; activeSet: ReadonlySet<string>; valueText: (value: number | null) => string; share: (row: ChartRow) => string; /** In a panel it fills: the ring grows into the room around it where the plot is low. */ low?: boolean;
}): EChartsCoreOption {
  return {
    tooltip: kindItemTooltip<{ dataIndex: number }>(params => {
      const row = rows[params.dataIndex];
      return row && [`${row.groupLabel ?? row.label}: ${valueText(row.value)}`, share(row)];
    }),
    series: [{ type: 'pie', sdkMark: 'donut', ...(low && { lowRing: true }), radius: DONUT_RING.map(part => `${part}%`), itemStyle: { borderRadius: CHART_MARKS.donutRadius }, selectedMode: false, emphasis: { focus: 'none', scale: false }, label: { show: false }, data: rows.map(row => ({ name: row.label, value: row.value, itemStyle: { color: row.color === undefined ? undefined : token(row.color), borderColor: token(colors.selection), borderWidth: selectionRing(activeSet.has(row.key)) } })) }],
  };
}

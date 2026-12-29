// @vitest-environment node
import * as echarts from 'echarts/core';
import { CustomChart, ScatterChart } from 'echarts/charts';
import { BrushComponent, GridComponent, MarkAreaComponent, MarkLineComponent, ToolboxComponent, TooltipComponent } from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';
import { expect, it } from 'vitest';
import type { ScatterSpec } from '../AnalysisChart';
import { scatterData } from '../scatterOption';

echarts.use([CustomChart, ScatterChart, BrushComponent, GridComponent, MarkAreaComponent, MarkLineComponent, ToolboxComponent, TooltipComponent, SVGRenderer]);

// A scatter without `xType` keeps its picture, table, tooltip and CSV (#4934). The snapshot was recorded before the time axis was added.
const base: ScatterSpec = {
  kind: 'scatter', xUnit: 'mm', xLabel: 'Distance', yLabel: 'Duration',
  groups: [{ id: 'g1', label: 'First' }, { id: 'g2', label: 'Second' }],
  points: [
    { id: 'a', label: 'Run A', x: 8.125, y: 2.3, group: 'g1', category: 'c1' }, { id: 'b', x: 12, y: 4.75, group: 'g2', category: 'c2' },
    { id: 'c', x: 20.5, y: 3, group: 'g1', category: 'c2' }, { id: 'unmeasured', x: null, y: 1, group: 'g2', category: 'c1' }, { id: 'no-value', x: 3, y: null, category: 'c1' },
  ],
};
const cases: Record<string, ScatterSpec> = {
  numeric: base,
  quiet: { ...base, density: 'quiet' },
  // As large as a time, and still a number: nothing guesses a time from it.
  'large numbers': { ...base, points: [{ id: 'a', x: 1_798_441_200_000, y: 1 }, { id: 'b', x: 1_798_444_800_000, y: 2 }] },
  'reference marks': { ...base, referenceMarks: [{ type: 'line', axis: 'x', value: 25, label: 'Limit' }, { type: 'band', axis: 'y', from: 1, to: 2, label: 'Usual' }] },
  status: { ...base, points: base.points.map(point => point.id === 'a' ? { ...point, status: { tone: 'warning', label: 'Late', reason: 'Example' } } : point) },
  categories: { ...base, xCategories: { order: ['c1', 'c2'], bounds: new Map([['c1', { lower: 1, upper: 4 }]]) } },
};

it.each(Object.entries(cases))('keeps the scatter as it was: %s', (_, spec) => {
  const projection = scatterData(spec, 'en', 's');
  const option = projection.option(['["scatter","row","a"]']);
  const { formatter } = option.tooltip as { formatter: (params: { seriesIndex: number; dataIndex: number }) => string };
  const chart = echarts.init(null, null, { renderer: 'svg', ssr: true, width: 640, height: 320 });
  try {
    chart.setOption({ ...option, animation: false, useUTC: true });
    expect({
      // The engine numbers its clip paths and styles across charts.
      picture: chart.renderToSVGString().replace(/zr\d+-/g, 'zr-').replace(/></g, '>\n<').split('\n'),
      tooltip: formatter({ seriesIndex: 0, dataIndex: 0 }), unitAxes: projection.unitAxes?.(), summary: projection.summary, rows: projection.rows.map(({ key, label, value }) => ({ key, label, value })),
      headers: projection.headers, table: projection.tableValues, csvHeaders: projection.csvHeaders, csv: projection.csvValues,
    }).toMatchSnapshot();
  } finally { chart.dispose(); }
});

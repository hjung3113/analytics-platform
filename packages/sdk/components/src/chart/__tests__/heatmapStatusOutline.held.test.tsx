import { act, cleanup, render, screen } from '@testing-library/react';
import * as echarts from 'echarts/core';
import { CustomChart, ScatterChart } from 'echarts/charts';
import { GridComponent, TooltipComponent } from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';
import { useContext } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { DeclaredQueryPanelContext } from '../../workspace/panelContext';
import { AnalysisChart } from '../AnalysisChart';
import type { ChartStatus } from '../chartStatus';
import { heatmapStatusOutlines } from '../chartStatus';
import { token } from '../chartTheme';
import type { EChartProps } from '../EChart';
import { HeatmapGridContext, heatmapSizeByGrid, type HeatmapGridSpec } from '../heatmapGridContext';
import type { HeatmapSpec } from '../heatmapOption';

echarts.use([ScatterChart, CustomChart, GridComponent, TooltipComponent, SVGRenderer]);

let plot: EChartProps;
let gridSpec: HeatmapGridSpec | null;
vi.mock('../EChartImpl', () => ({ default: function Plot(props: EChartProps) {
  gridSpec = useContext(HeatmapGridContext);
  plot = props;
  return <div role="img" aria-label={props.ariaLabel} />;
} }));
const root = document.documentElement;
afterEach(() => {
  cleanup();
  root.removeAttribute('data-theme');
  root.style.removeProperty('--chart-no-data-pattern');
});

const danger: ChartStatus = { tone: 'danger', label: 'Judged' };
const spec = (status: ChartStatus = danger): HeatmapSpec => ({
  kind: 'heatmap', statusDisplay: 'border', xLabels: ['A', 'B'], yLabels: ['R1'],
  categories: [{ id: 'one', label: { ko: '하나', en: 'One' }, tone: 'success' }],
  cells: [{ x: 'A', y: 'R1', value: 3, category: 'one', status }, { x: 'B', y: 'R1', value: null }],
});
/** A declared panel keeps an equal drawing. */
const inPanel = (next: HeatmapSpec) => <I18nProvider><DeclaredQueryPanelContext.Provider value={{ trust: null, lang: 'ko' }}>
  <AnalysisChart chartId="held" title="Held" unit="s" spec={next} />
</DeclaredQueryPanelContext.Provider></I18nProvider>;
/** The strokes that the held option paints for a helper series. */
function strokes(id: string) {
  heatmapSizeByGrid.set(gridSpec!, [48, 18]);
  const engine = echarts.init(null, null, { renderer: 'svg', ssr: true, width: 300, height: 120 });
  try {
    engine.setOption({ ...plot.option, animation: false });
    const at = (plot.option.series as { id?: string }[]).findIndex(series => series.id === id);
    const view = (engine as unknown as { _chartsViews: { __model: { id: string }; group: { traverse: (visit: (element: { type: string; style?: { stroke?: string } }) => void) => void } }[] })._chartsViews.find(({ __model }) => __model.id === id);
    const found: (string | undefined)[] = [];
    if (at >= 0) view?.group.traverse(element => { if (element.type === 'rect') found.push(element.style?.stroke); });
    return found;
  } finally { engine.dispose(); }
}

it('redraws the outline when only the status of a cell changes, and holds an equal drawing', async () => {
  const { rerender } = render(inPanel(spec()));
  await screen.findByRole('img');
  const before = plot.option;
  expect(strokes('__statusOutline')).toEqual([token('chart-status-critical')]);
  rerender(inPanel(spec({ ...danger })));
  expect(plot.option).toBe(before);
  rerender(inPanel(spec({ ...danger, tone: 'warning' })));
  expect(strokes('__statusOutline')).toEqual([token('chart-status-warn')]);
});

it('redraws the ring of a missing cell when a theme changes only its colour', async () => {
  render(inPanel({ ...spec(), cells: [{ x: 'A', y: 'R1', value: 3, category: 'one' }, { x: 'B', y: 'R1', value: null }] }));
  await screen.findByRole('img');
  act(() => { root.style.setProperty('--chart-no-data-pattern', '90 0 0'); root.setAttribute('data-theme', 'violet'); });
  await act(() => Promise.resolve());
  expect(strokes('__missingOutline')).toEqual(['rgb(90,0,0)']);
});

it('holds the colour of the outline and of its backing ring as data', () => {
  const data = (stroke: string, backing: string) => heatmapStatusOutlines([{ value: [0, 0, 3], status: danger, fill: 'red' }], [40, 40], new Set(), () => ({ stroke, backing }))
    .map(({ data }) => JSON.stringify(data));
  const [backing, outline] = data('one', 'two');
  expect(data('one', 'two')).toEqual([backing, outline]);
  expect(data('one', 'three')).toEqual([expect.not.stringMatching(/two/), outline]);
  expect(data('one', 'three')[0]).not.toBe(backing);
  expect(data('four', 'two')).toEqual([backing, expect.stringContaining('four')]);
});

// @vitest-environment node
import * as echarts from 'echarts/core';
import { BarChart } from 'echarts/charts';
import { BrushComponent, GridComponent } from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';
import { expect, it, vi } from 'vitest';

echarts.use([BarChart, BrushComponent, GridComponent, SVGRenderer]);

// #3630: pins the event name the real engine emits for the cursor action, so the handler and a double cannot drift together.
const chartWithBrush = () => {
  const chart = echarts.init(null, null, { renderer: 'svg', ssr: true, width: 640, height: 320 });
  chart.setOption({ animation: false, xAxis: { data: ['a', 'b'] }, yAxis: {}, series: [{ type: 'bar', data: [1, 2] }] });
  return chart;
};
const grabRect = { type: 'takeGlobalCursor', key: 'brush', brushOption: { brushType: 'rect' } } as const;

it('the real engine emits globalcursortaken with the brush key for an outside cursor grab, and nothing for the silent form (#3630)', () => {
  const chart = chartWithBrush();
  try {
    const taken = vi.fn();
    chart.on('globalcursortaken', taken);
    chart.dispatchAction(grabRect);
    expect(taken).toHaveBeenCalledTimes(1);
    expect(taken.mock.calls[0]?.[0]).toMatchObject({ key: 'brush', brushOption: { brushType: 'rect' } });
    taken.mockClear();
    chart.dispatchAction({ type: 'takeGlobalCursor', key: 'brush', brushOption: { brushType: false } }, { silent: true });
    expect(taken).not.toHaveBeenCalled();
  } finally {
    chart.dispose();
  }
});

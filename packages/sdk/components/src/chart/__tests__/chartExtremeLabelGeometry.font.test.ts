// @vitest-environment node
import * as echarts from 'echarts/core';
import { BarChart } from 'echarts/charts';
import { GridComponent, MarkLineComponent } from 'echarts/components';
import { LabelLayout } from 'echarts/features';
import { SVGRenderer } from 'echarts/renderers';
import { expect, it } from 'vitest';
import { buildChartOption, resolveChartPalette } from '../buildChartOption';
import { measureExtremeLabelSteps } from '../chartExtremeLabelGeometry';
import { chartPointKey } from '../chartStatus';
import { baselineInput } from '../__fixtures__/baselineInput';

echarts.use([BarChart, GridComponent, MarkLineComponent, LabelLayout, SVGRenderer]);

// Deterministic metrics: the chart font is narrow, the renderer's sans-serif fallback is very wide. In its own file because the platform API is global.
const fonts: string[] = [];
echarts.setPlatformAPI({
  measureText: (text: string, font?: string) => {
    fonts.push(font ?? '');
    return { width: [...(text ?? '')].length * (font?.includes('ChartFont') ? 4 : 200) } as TextMetrics;
  },
});

it('measures a status glyph inside a min/max label in the chart font, as the renderer draws it (#3198)', () => {
  const baseline = baselineInput({ pointStatus: point => (point.seriesId === 'a' && point.x === 'R1' ? { tone: 'warning', label: 'High' } : undefined) });
  const input = { ...baseline, palette: resolveChartPalette(baseline.displayed) };
  const chart = echarts.init(null, null, { renderer: 'svg', ssr: true, width: 800, height: 260 });
  try {
    chart.setOption({ ...buildChartOption(input), textStyle: { fontFamily: 'ChartFont' }, animation: false });
    fonts.length = 0;
    const steps = measureExtremeLabelSteps(chart, input);
    expect(fonts.length).toBeGreaterThan(0);
    expect(fonts.filter(font => !font.includes('ChartFont'))).toEqual([]);
    // a's maximum (R1, 800) is a wide segment: the full «◆ 800 최대» fits in the chart font.
    expect(steps.get(chartPointKey({ seriesId: 'a', x: 'R1' }))).toBeUndefined();
  } finally { chart.dispose(); }
});

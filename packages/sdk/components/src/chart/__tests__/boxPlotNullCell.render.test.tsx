// @vitest-environment node
import * as echarts from 'echarts/core';
import { BoxplotChart, CustomChart, ScatterChart } from 'echarts/charts';
import { GridComponent, MarkAreaComponent, MarkLineComponent, TooltipComponent } from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';
import { describe, expect, it } from 'vitest';
import { boxPlotData } from '../boxPlotOption';
import { CHART_ECHARTS_THEME, CHART_MARKS, columnSlotWidth } from '../chartMarks';
import { token } from '../EChart';
import '../chartTextLayout';

echarts.use([BoxplotChart, CustomChart, ScatterChart, GridComponent, MarkAreaComponent, MarkLineComponent, TooltipComponent, SVGRenderer]);

type El = {
  type?: string;
  ignore?: boolean;
  invisible?: boolean;
  silent?: boolean;
  shape?: { x?: number; y?: number; width?: number; height?: number; r?: number };
  style?: { fill?: string; stroke?: string; lineWidth?: number; lineDash?: number[]; text?: string };
  extra?: { boxNullCell?: boolean };
  getBoundingRect?: () => { x: number; y: number; width: number; height: number };
};

function renderBoxPlot(
  groups: { id: string; label: string; stats: { min: number; q1: number; median: number; q3: number; max: number } | null }[],
  width: number,
  height: number,
  lang: 'ko' | 'en' = 'ko',
) {
  const data = boxPlotData({ kind: 'boxPlot', whisker: 'minMax', groups }, lang, 's');
  const option = data.option([], undefined, ['s']);
  const chart = echarts.init(null, CHART_ECHARTS_THEME, { renderer: 'svg', ssr: true, width, height });
  chart.setOption({ ...option, animation: false });
  const zr = (chart as unknown as { getZr: () => { storage: { getDisplayList: (u: boolean) => El[] } } }).getZr();
  const list = zr.storage.getDisplayList(true);
  const model = (chart as unknown as { getModel: () => { getComponent: (t: string, i?: number) => { axis?: { getBandWidth?: () => number } } } }).getModel();
  const band = model.getComponent('xAxis', 0)?.axis?.getBandWidth?.() ?? 0;
  return { chart, option, data, list, band };
}

describe('FIX6-3: box plot null slot draws dashed cell matching ChartLegendSample', () => {
  const sampleStats = { min: 10, q1: 20, median: 30, q3: 40, max: 50 };

  it('draws a silent dashed cell of box width around the word «미측정» with CHART_MARKS.nullBoxDash and sample paint', () => {
    const { chart, data, list, band } = renderBoxPlot([
      { id: 'a', label: 'A', stats: sampleStats },
      { id: 'b', label: 'B', stats: null },
      { id: 'c', label: 'C', stats: sampleStats },
    ], 550, 320);
    try {
      const cells = list.filter(el => el.extra?.boxNullCell && !el.ignore && !el.invisible);
      expect(cells).toHaveLength(1);
      const cell = cells[0]!;
      expect(cell.silent).toBe(true);
      expect(cell.style?.lineDash).toEqual([...CHART_MARKS.nullBoxDash]);
      expect(cell.style?.fill).toBe(token('chart-no-data'));
      expect(cell.style?.stroke).toBe(token('chart-no-data-pattern'));
      expect(cell.style?.lineWidth).toBe(1);
      // Width equals the box width in that slot (inset by 0.5px each side for the 1px stroke).
      const expectedW = columnSlotWidth(band) - 1;
      expect(cell.shape?.width).toBeCloseTo(expectedW, 1);
      // The word «미측정» is visible and stands inside/centered with the dashed cell.
      const word = list.find(el => el.style?.text === '미측정' && !el.ignore && !el.invisible);
      expect(word).toBeDefined();
      // No selection key for the null slot.
      expect(data.seriesKeys[0]?.[1]).toBeUndefined();
    } finally {
      chart.dispose();
    }
  });

  it('keeps the dashed cell alone when the slot is too narrow for the word «미측정»', () => {
    const many = Array.from({ length: 16 }, (_, i) => ({
      id: `g${i}`, label: `G${i}`, stats: i === 5 ? null : sampleStats,
    }));
    const { chart, list } = renderBoxPlot(many, 240, 170);
    try {
      const cells = list.filter(el => el.extra?.boxNullCell && !el.ignore && !el.invisible);
      expect(cells).toHaveLength(1);
      expect(cells[0]!.shape?.width).toBeGreaterThan(0);
      const word = list.find(el => (el.style?.text?.includes('미측정') || el.style?.text?.includes('…')) && !el.ignore && !el.invisible && el.type === 'tspan');
      expect(word).toBeUndefined();
    } finally {
      chart.dispose();
    }
  });

  it.each(['ko', 'en'] as const)('F4: at a ~48px slot (%s), any painted caption lies inside its dashed cell', lang => {
    const groups = Array.from({ length: 6 }, (_, i) => ({
      id: `g${i}`, label: `G${i}`, stats: i === 2 ? null : sampleStats,
    }));
    const { chart, list, band } = renderBoxPlot(groups, 360, 240, lang);
    try {
      expect(band).toBeGreaterThanOrEqual(40);
      expect(band).toBeLessThanOrEqual(56);
      const cells = list.filter(el => el.extra?.boxNullCell && !el.ignore && !el.invisible);
      expect(cells).toHaveLength(1);
      const cellRect = cells[0]!.getBoundingRect!();
      const expectedWord = lang === 'ko' ? '미측정' : 'Not measured';
      const word = list.find(el => {
        const text = el.style?.text ?? '';
        return !el.ignore && !el.invisible && (text === expectedWord || (text.endsWith('…') && expectedWord.startsWith(text.slice(0, -1))));
      });
      if (word) {
        const wordRect = word.getBoundingRect!();
        // Transform into global coordinates if the element has a transform.
        const m = (word as unknown as { transform?: number[] }).transform;
        const wx = m ? wordRect.x * m[0]! + m[4]! : wordRect.x;
        const wy = m ? wordRect.y * m[3]! + m[5]! : wordRect.y;
        expect(wx).toBeGreaterThanOrEqual(cellRect.x - 0.1);
        expect(wx + wordRect.width).toBeLessThanOrEqual(cellRect.x + cellRect.width + 0.1);
        expect(wy).toBeGreaterThanOrEqual(cellRect.y - 0.1);
        expect(wy + wordRect.height).toBeLessThanOrEqual(cellRect.y + cellRect.height + 0.1);
      }
    } finally {
      chart.dispose();
    }
  });
});

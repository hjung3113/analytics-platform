import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import * as echarts from 'echarts/core';
import { CustomChart, ScatterChart } from 'echarts/charts';
import { BrushComponent, DataZoomComponent, GridComponent, TooltipComponent } from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';
import { useContext } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { DeclaredQueryPanelContext } from '../../workspace/panelContext';
import { AnalysisChart } from '../AnalysisChart';
import type { EChartProps } from '../EChart';
import { HEATMAP_CATEGORY_TOKENS } from '../heatmapCategories';
import { chartColorContrast, heatmapOutlineColors } from '../chartStatus';
import { token } from '../chartTheme';
import { HeatmapGridContext, heatmapSizeByGrid, type HeatmapGridSpec } from '../heatmapGridContext';
import type { HeatmapCell, HeatmapSpec } from '../heatmapOption';

echarts.use([ScatterChart, CustomChart, GridComponent, TooltipComponent, BrushComponent, DataZoomComponent, SVGRenderer]);

let plot: EChartProps;
let gridSpec: HeatmapGridSpec | null;
vi.mock('../EChartImpl', () => ({ default: function Plot(props: EChartProps) {
  gridSpec = useContext(HeatmapGridContext);
  plot = props;
  return <div role="img" aria-label={props.ariaLabel} />;
} }));

const exported = vi.hoisted(() => ({ rows: [] as unknown[][] }));
vi.mock('../analysisChartCsv', async importOriginal => ({ ...await importOriginal<object>(), downloadChartCsv: (_: unknown, headers: unknown[], rows: unknown[][]) => { exported.rows = [headers, ...rows]; } }));

let engine: ReturnType<typeof echarts.init> | undefined;
beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ measureText: (text: string) => ({ width: [...text].reduce((sum, letter) => sum + (letter.charCodeAt(0) > 255 ? 12 : 7), 0) }) } as never);
});
afterEach(() => { cleanup(); engine?.dispose(); engine = undefined; vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const over = { tone: 'danger', label: 'HTM 상한 초과', reason: '상한 4' } as const;
const under = { tone: 'warning', label: 'HTM 하한 미달' } as const;
const categories: HeatmapSpec['categories'] = [
  { id: 'normal', label: { ko: '정상', en: 'Normal' }, tone: 'success' },
  { id: 'over', label: { ko: '상한 초과', en: 'Over' }, tone: 'danger', statusEdge: 'top', coversStatus: { ko: 'HTM 상한 초과', en: 'Above HTM upper' } },
  { id: 'under', label: { ko: '하한 미달', en: 'Under' }, tone: 'warning', statusEdge: 'bottom', coversStatus: { ko: 'HTM 하한 미달', en: 'Below HTM lower' } },
];
const both: HeatmapCell[] = [
  { x: 'A', y: 'R1', value: 9.1, category: 'over', status: over },
  { x: 'B', y: 'R1', value: 1.2, category: 'under', status: under },
  { x: 'C', y: 'R1', value: 3, category: 'normal' },
];
const spec = (cells: HeatmapCell[] = both, more: Partial<HeatmapSpec> = {}): HeatmapSpec => ({
  kind: 'heatmap', statusDisplay: 'border', xLabels: ['A', 'B', 'C'], yLabels: ['R1', 'R2'], categories, cells, ...more,
});
async function mount(next = spec()) {
  const view = render(<I18nProvider><AnalysisChart chartId="edge" title="Edge" unit="s" spec={next} exportActions={{ exportAllowed: true }} /></I18nProvider>);
  await screen.findByRole('img');
  await act(async () => {});
  return view;
}

type Box = { x: number; y: number; width: number; height: number };
type Drawn = { type: string; shape: Box; style: { fill?: string; lineWidth: number; lineDash?: unknown; text?: string }; z: number; getBoundingRect(): Box; getComputedTransform(): number[] | null; __clipPaths?: { shape: Box }[] };
/** The pitch that leaves a cell of this side after the gap between cells. */
const pitchOf = (side: number) => side + Math.min(8, side / 3);
/** Draws the chart's own option in the engine, with every cell `width` x `height`. */
function draw([width, height]: readonly [number, number], more: Record<string, unknown> = {}) {
  heatmapSizeByGrid.set(gridSpec!, [width, height]);
  const [pitchX, pitchY] = [pitchOf(width), pitchOf(height)];
  const [scatter, ...marks] = plot.option.series as Record<string, unknown>[];
  engine?.dispose();
  engine = echarts.init(null, null, { renderer: 'svg', ssr: true, width: 600, height: 300 });
  engine.setOption({ ...plot.option, animation: false, grid: { left: 40, top: 40, width: 3 * pitchX, height: 2 * pitchY }, series: [{ ...scatter, symbolSize: [width, height] }, ...marks], ...more });
  const list = (engine.getZr().storage as unknown as { getDisplayList(update: boolean): Drawn[] }).getDisplayList(true);
  const cell = (column: number, line = 0): Box => ({ x: 40 + (column + 0.5) * pitchX - width / 2, y: 40 + (1.5 - line) * pitchY - height / 2, width, height });
  return { list, cell };
}
const inside = (box: Box, cell: Box) => box.x >= cell.x - 1 && box.x + box.width <= cell.x + cell.width + 1 && box.y >= cell.y - 1 && box.y + box.height <= cell.y + cell.height + 1;
function textMiddle(text: Drawn) {
  const { x, y, width, height } = text.getBoundingRect();
  const at = text.getComputedTransform();
  return { x: x + width / 2 + (at?.[4] ?? 0), y: y + height / 2 + (at?.[5] ?? 0) };
}
/** The marks drawn in a cell above its fill. */
const marksIn = (list: Drawn[], cell: Box) => list.filter(item => item.type === 'rect' && item.shape.width > 0 && item.z === 4 && inside(item.shape, cell));
/** How deep the marks reach into the cell from its four edges, whatever their colour. */
function depths(list: Drawn[], cell: Box) {
  const reach = { top: 0, bottom: 0, left: 0, right: 0 };
  for (const { shape, style } of marksIn(list, cell)) {
    if (style.fill === 'none') for (const side of ['top', 'bottom', 'left', 'right'] as const) reach[side] = Math.max(reach[side], style.lineWidth);
    else if (shape.y + shape.height / 2 < cell.y + cell.height / 2) reach.top = Math.max(reach.top, shape.height);
    else reach.bottom = Math.max(reach.bottom, shape.height);
  }
  return reach;
}

describe('the edge a category marks', () => {
  it.each([
    { size: [48, 18] as const, band: 3, ring: 1 }, { size: [32, 15] as const, band: 3, ring: 1 },
    { size: [6, 18] as const, band: 3, ring: 1 }, { size: [5, 5] as const, band: 5 / 4, ring: 5 / 12 },
  ])('tells over from under in a $size px cell by where the band is, not by its colour', async ({ size, band, ring }) => {
    await mount();
    const { list, cell } = draw(size);
    const [top, bottom] = [depths(list, cell(0)), depths(list, cell(1))];
    expect(top.top).toBeCloseTo(band);
    for (const side of ['bottom', 'left', 'right'] as const) expect(top[side]).toBeCloseTo(ring);
    expect(bottom.bottom).toBeCloseTo(band);
    for (const side of ['top', 'left', 'right'] as const) expect(bottom[side]).toBeCloseTo(ring);
    expect(marksIn(list, cell(2))).toEqual([]);
  });

  it('draws the ring and band on whole device pixels wherever the cell falls', async () => {
    await mount();
    const { list } = draw([33.3, 17.4]);
    const edges = list.filter(item => item.type === 'rect' && item.z === 4).flatMap(({ shape, style }) => {
      const half = style.fill === 'none' ? style.lineWidth / 2 : 0;
      return [shape.x - half, shape.y - half, shape.x + shape.width + half, shape.y + shape.height + half];
    });
    expect(edges.length).toBeGreaterThan(0);
    for (const edge of edges) expect(edge).toBeCloseTo(Math.round(edge));
  });

  /** The four outer and four inner sides of the ring, and the two horizontal sides of the band, in device pixels. */
  const deviceEdges = (list: Drawn[], ratio: number) => list.filter(item => item.type === 'rect' && item.z === 4).flatMap(({ shape, style }) => {
    const sides = (by: number) => [shape.x - by, shape.y - by, shape.x + shape.width + by, shape.y + shape.height + by];
    return (style.fill === 'none' ? [...sides(style.lineWidth / 2), ...sides(-style.lineWidth / 2)] : sides(0)).map(at => at * ratio);
  });
  it.each([
    { ratio: 1, ring: 1, band: 3 }, { ratio: 1.25, ring: 1, band: 4 }, { ratio: 1.5, ring: 2, band: 5 }, { ratio: 2, ring: 2, band: 6 }, { ratio: 0.33, ring: 1, band: 2 },
  ])('puts both sides of ring and band on whole device pixels at $ratio: $ring and $band of them', async ({ ratio, ring, band }) => {
    vi.stubGlobal('devicePixelRatio', ratio);
    await mount();
    const { list } = draw([33.3, 17.4]);
    const edges = deviceEdges(list, ratio);
    expect(edges).toHaveLength(2 * (8 + 4));
    for (const edge of edges) expect(edge).toBeCloseTo(Math.round(edge));
    const marks = list.filter(item => item.type === 'rect' && item.z === 4);
    expect(marks.map(({ shape, style }) => Math.round((style.fill === 'none' ? style.lineWidth : shape.height) * ratio * 1000) / 1000)).toEqual([ring, band, ring, band]);
  });

  it.each([1.25, 1.5])('thins the marks of a low cell in proportion at %s, and draws them all', async ratio => {
    vi.stubGlobal('devicePixelRatio', ratio);
    await mount();
    const { list } = draw([5, 5]);
    const marks = list.filter(item => item.type === 'rect' && item.z === 4);
    expect(marks).toHaveLength(4);
    for (const { shape, style } of marks) expect(style.fill === 'none' ? style.lineWidth : shape.height).toBeCloseTo(style.fill === 'none' ? 5 / 12 : 5 / 4);
  });

  it('snaps the band but keeps the ring in proportion to the width in a cell narrower than 4px', async () => {
    vi.stubGlobal('devicePixelRatio', 1.5);
    await mount();
    const { list } = draw([3, 18]);
    const marks = list.filter(item => item.type === 'rect' && item.z === 4);
    expect(marks).toHaveLength(4);
    const [rings, bands] = [marks.filter(({ style }) => style.fill === 'none'), marks.filter(({ style }) => style.fill !== 'none')];
    expect(rings.map(({ style }) => style.lineWidth)).toEqual([3 / 4, 3 / 4]);
    for (const { shape } of bands) {
      expect(shape.height * 1.5).toBeCloseTo(5);
      for (const edge of [shape.x, shape.y, shape.x + shape.width, shape.y + shape.height]) expect(edge * 1.5).toBeCloseTo(Math.round(edge * 1.5));
    }
  });

  it.each([
    { size: [48, 18] as const, value: 1234, shown: true }, { size: [32, 15] as const, value: 1234, shown: true },
    { size: [32, 15] as const, value: 12345, shown: false }, { size: [48, 14] as const, value: 1234, shown: false },
    { size: [6, 18] as const, value: 1234, shown: false }, { size: [5, 5] as const, value: 1234, shown: false },
  ])('writes $value in a $size px cell only between the band and the ring opposite: $shown', async ({ size, value, shown }) => {
    await mount(spec(both.map(item => item.category === 'normal' ? item : { ...item, value }), { valueFormat: String }));
    const { list, cell } = draw(size);
    for (const [column, edge] of [[0, 'top'], [1, 'bottom']] as const) {
      const box = cell(column);
      const text = list.find(item => item.style.text === String(value) && Math.abs(textMiddle(item).x - (box.x + box.width / 2)) < 1);
      expect(!!text, edge).toBe(shown);
      if (!text) continue;
      const middle = textMiddle(text).y;
      expect(middle - (box.y + box.height / 2)).toBeCloseTo(edge === 'top' ? 1 : -1);
      const [from, to] = edge === 'top' ? [box.y + 3, box.y + box.height - 1] : [box.y + 1, box.y + box.height - 3];
      // Digits of 12px stand 9px high.
      expect(middle - 4.5).toBeGreaterThanOrEqual(from);
      expect(middle + 4.5).toBeLessThanOrEqual(to);
    }
  });

  it('keeps a value with letters out of a cell its full line does not fit', async () => {
    await mount(spec(both, { valueFormat: value => `${value}초` }));
    draw([48, 15]);
    const labels = (plot.option.series as { data: { label: { formatter: () => string } }[] }[])[0]!.data.map(item => item.label.formatter());
    expect(labels).toEqual(['', '', '3초']);
  });

  it.each([
    { name: 'two lines', text: () => '12\nms', height: 30 }, { name: 'a grouped number', text: () => '1,234', height: 18 }, { name: 'a plain number', text: () => '1234', height: 15 },
  ])('writes $name in a banded cell from $height px on, and not a pixel lower', async ({ text, height }) => {
    await mount(spec(both, { valueFormat: text }));
    const written = () => (plot.option.series as { data: { label: { formatter: () => string } }[] }[])[0]!.data.slice(0, 2).map(item => item.label.formatter());
    draw([48, height]);
    expect(written()).toEqual([text(), text()]);
    draw([48, height - 1]);
    expect(written()).toEqual(['', '']);
  });

  it('gives a missing word of two lines the room of both', async () => {
    await mount(spec([{ x: 'A', y: 'R1', value: null, category: 'over', status: over }], { nullLabel: '미\n측정' }));
    const written = () => (plot.option.series as { data: { label: { formatter: () => string } }[] }[])[0]!.data[0]!.label.formatter();
    draw([48, 30]);
    expect(written()).toBe('미\n측정');
    draw([48, 29]);
    expect(written()).toBe('');
  });

  it('draws the selection outline outside and over the band', async () => {
    await mount(spec(both, { selectedCell: { x: 'A', y: 'R1' } }));
    const { list, cell } = draw([48, 18]);
    const selection = list.filter(item => item.z === 5);
    expect(selection).toHaveLength(1);
    const { shape, style } = selection[0]!;
    expect(shape.x + style.lineWidth / 2).toBeLessThanOrEqual(cell(0).x - 1);
    expect(shape.y + style.lineWidth / 2).toBeLessThanOrEqual(cell(0).y - 1);
    expect(depths(list, cell(0)).top).toBe(3);
  });

  it('keeps the dash of a missing reading beside the band of its judgement', async () => {
    await mount(spec([{ x: 'A', y: 'R1', value: null, category: 'over', status: over }, { x: 'B', y: 'R1', value: null }, both[2]!]));
    const { list, cell } = draw([48, 18]);
    expect(depths(list, cell(0))).toEqual({ top: 3, bottom: 1, left: 1, right: 1 });
    expect(marksIn(list, cell(0)).map(item => !!item.style.lineDash)).toEqual([true, false]);
    expect(list.filter(item => item.style.text === '미측정')).toHaveLength(2);
    expect(marksIn(list, cell(1))).toEqual([]);
  });

  it('follows the cell when the plot is zoomed and is cut at the plot edge', async () => {
    await mount();
    const pitch = pitchOf(18);
    const { list } = draw([48, 18], { dataZoom: [{ type: 'inside', yAxisIndex: 0, startValue: 0, endValue: 0 }] });
    const marks = list.filter(item => item.z === 4);
    const box = { x: 40 + pitchOf(48) / 2 - 24, y: 40 + (2 * pitch - (2 * pitch - 8)) / 2, width: 48, height: 2 * pitch - 8 };
    expect(marksIn(list, box).length).toBe(2);
    expect(depths(list, box)).toEqual({ top: 3, bottom: 1, left: 1, right: 1 });
    for (const mark of marks) {
      const clips = mark.__clipPaths ?? [];
      expect(clips.some(({ shape }) => shape.y >= 39 && shape.y + shape.height <= 41 + 2 * pitch)).toBe(true);
    }
  });

  it('replaces the cell badge as well when the chart keeps its default marks', async () => {
    await mount(spec(both, { statusDisplay: undefined }));
    // Before the engine has measured a cell, the label is the whole text.
    expect((plot.option.series as { data: { label: { formatter: () => string } }[] }[])[0]!.data[0]!.label.formatter()).toBe('9.1');
    const { list, cell } = draw([48, 40]);
    expect(depths(list, cell(0))).toEqual({ top: 3, bottom: 1, left: 1, right: 1 });
    expect(list.flatMap(item => item.style.text ?? []).join('')).not.toMatch(/[■◆]/);
  });

  it('holds the declared edge as data, so a panel that keeps an equal drawing sees it change', async () => {
    const same = (edge: 'top' | 'bottom') => spec(both, { categories: categories.map(item => item.id === 'over' ? { ...item, statusEdge: edge } : item) });
    await mount(same('top'));
    const before = JSON.stringify(plot.option.series);
    cleanup();
    await mount(same('bottom'));
    expect(JSON.stringify(plot.option.series)).not.toBe(before);
  });

  describe('in a declared panel, which keeps an equal drawing', () => {
    const inPanel = (next: HeatmapSpec) => <I18nProvider><DeclaredQueryPanelContext.Provider value={{ trust: null, lang: 'ko' }}>
      <AnalysisChart chartId="edge" title="Edge" unit="s" spec={next} />
    </DeclaredQueryPanelContext.Provider></I18nProvider>;
    const strokes = () => { const { list, cell } = draw([48, 18]); return marksIn(list, cell(0)).map(({ style }) => style.fill === 'none' ? (style as unknown as { stroke: string }).stroke : style.fill); };
    const root = document.documentElement;
    afterEach(() => { root.removeAttribute('data-theme'); root.style.removeProperty('--chart-status-critical'); });

    it('redraws the band when only the tone of the judgement changes, and holds an equal one', async () => {
      const { rerender } = render(inPanel(spec()));
      await screen.findByRole('img');
      const before = plot.option;
      const danger = strokes();
      rerender(inPanel(spec(both.map(cell => ({ ...cell })))));
      expect(plot.option).toBe(before);
      rerender(inPanel(spec(both.map(cell => cell.category === 'over' ? { ...cell, status: { ...over, tone: 'warning' } } : cell))));
      expect(strokes()).toEqual([token('chart-status-warn'), token('chart-status-warn')]);
      expect(strokes()).not.toEqual(danger);
    });

    it('redraws the band when a theme changes only its colour', async () => {
      render(inPanel(spec()));
      await screen.findByRole('img');
      act(() => { root.style.setProperty('--chart-status-critical', '90 0 0'); root.setAttribute('data-theme', 'violet'); });
      await act(() => Promise.resolve());
      expect(strokes()).toEqual(['rgb(90,0,0)', 'rgb(90,0,0)']);
    });
  });

  it.each(['danger', 'warning', 'neutral'] as const)('keeps a %s band at 3:1 or more on every category fill', tone => {
    const paint = heatmapOutlineColors(token, token('text-primary'));
    for (const { fill } of Object.values(HEATMAP_CATEGORY_TOKENS)) {
      expect(chartColorContrast(paint.status({ tone, label: 'S' }, token(fill)).stroke, token(fill)), fill).toBeGreaterThanOrEqual(3);
    }
  });
});

describe('the words beside the edge', () => {
  const swatches = (container: HTMLElement) => Object.fromEntries(['정상', '상한 초과', '하한 미달'].map(name => {
    const item = [...container.querySelectorAll('span')].find(span => span.textContent === name && span.querySelector('[aria-hidden]'))!;
    return [name, item.querySelector<HTMLElement>('[aria-hidden]')!.style.borderWidth];
  }));

  it.each(['full', 'standard'] as const)('shows ring and band on the legend swatch of a drawn judgement, listed once (%s)', async chrome => {
    const show = async (cells: HeatmapCell[]) => {
      cleanup();
      const { container } = render(<I18nProvider><AnalysisChart chartId="edge" title="Edge" unit="s" chrome={chrome} spec={spec(cells)} /></I18nProvider>);
      await screen.findByRole('img');
      return container;
    };
    let container = await show(both);
    expect(swatches(container)).toEqual({ 정상: '', '상한 초과': '3px 1px 1px', '하한 미달': '1px 1px 3px' });
    expect(container.querySelectorAll('[data-chart-status-legend]')).toHaveLength(0);
    // One judgement emphasised: the other cells keep their category and lose their status.
    container = await show(both.map(({ status, ...cell }) => cell.category === 'over' ? { ...cell, status } : cell));
    expect(swatches(container)).toEqual({ 정상: '', '상한 초과': '3px 1px 1px', '하한 미달': '' });
  });

  describe('when the category does not cover the judgement', () => {
    const equipment: HeatmapSpec['categories'] = [{ id: 'eq', label: { ko: '설비', en: 'Equipment' }, tone: 'danger', statusEdge: 'top' }];
    const judged = (...statuses: HeatmapCell['status'][]): HeatmapSpec => spec(statuses.map((status, index) => ({ x: 'ABC'[index]!, y: 'R1', value: 1, category: 'eq', status })), { categories: equipment });
    /** Each marked or plain swatch of the category legend with its name and its colour. */
    const entries = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>('span[aria-hidden]')]
      .filter(swatch => swatch.style.backgroundColor && !swatch.style.border.includes('dashed'))
      .map(swatch => [swatch.parentElement!.textContent, swatch.style.borderWidth, swatch.style.borderColor]);
    const [danger, warning] = [token('chart-status-critical'), token('chart-status-warn')].map(color => { const probe = document.createElement('i'); probe.style.borderColor = color; return probe.style.borderColor; });
    const mark = '3px 1px 1px';

    it.each(['full', 'standard'] as const)('names both, each judgement on its own paint (%s)', async chrome => {
      const { container } = render(<I18nProvider><AnalysisChart chartId="edge" title="Edge" unit="s" chrome={chrome}
        spec={judged({ tone: 'danger', label: '상한 초과' }, { tone: 'warning', label: '상한 근접' }, { tone: 'danger', label: '상한 초과' })} /></I18nProvider>);
      await screen.findByRole('img');
      expect(entries(container)).toEqual([['설비', '', ''], ['상한 초과', mark, danger], ['상한 근접', mark, warning]]);
    });

    it('lists a judgement of the same name once, and another beside it', async () => {
      const { container } = await mount(judged({ tone: 'danger', label: '설비' }, { tone: 'warning', label: '상한 근접' }));
      expect(entries(container)).toEqual([['설비', mark, danger], ['상한 근접', mark, warning]]);
    });

    describe.each([
      { lang: 'ko', category: '설비', covered: '상한 초과', other: '센서 불일치', third: '상한 근접' },
      { lang: 'en', category: 'Equipment', covered: 'Above limit', other: 'Sensor disagreement', third: 'Near limit' },
    ])('and declares which judgement it covers ($lang)', ({ lang, category, covered, other, third }) => {
      beforeEach(() => localStorage.setItem('platform:lang', lang));
      afterEach(() => localStorage.removeItem('platform:lang'));
      const covering = equipment.map(item => ({ ...item, coversStatus: { ko: '상한 초과', en: 'Above limit' } }));
      const [isCovered, isOther, isThird] = [{ tone: 'danger', label: covered }, { tone: 'warning', label: other }, { tone: 'danger', label: third }] as const;
      const covers = (...statuses: HeatmapCell['status'][]) => ({ ...judged(...statuses), categories: covering });

      it('names a different judgement by its own name when the covered one goes away', async () => {
        const { container, rerender } = await mount(covers(isCovered, isOther));
        expect(entries(container)).toEqual([[category, mark, danger], [other, mark, warning]]);
        rerender(<I18nProvider><AnalysisChart chartId="edge" title="Edge" unit="s" spec={covers(isOther)} /></I18nProvider>);
        expect(entries(container)).toEqual([[category, '', ''], [other, mark, warning]]);
      });

      it('covers that judgement alone however many there are', async () => {
        const { container } = await mount(covers(isOther, isCovered, isThird));
        expect(entries(container)).toEqual([[category, mark, danger], [other, mark, warning], [third, mark, danger]]);
      });

      it('marks the one name with each colour the covered judgement has', async () => {
        const { container } = await mount(covers(isCovered, { ...isCovered, tone: 'warning' }));
        const [first, second, ...rest] = [...container.querySelectorAll<HTMLElement>('span[aria-hidden]')].filter(swatch => swatch.style.borderWidth === mark);
        expect(rest).toEqual([]);
        expect([first, second].map(swatch => swatch!.style.borderColor)).toEqual([danger, warning]);
        expect(second!.parentElement).toBe(first!.parentElement);
        expect(first!.parentElement!.textContent).toBe(category);
      });

      it.each((['full', 'standard'] as const).flatMap(chrome => [
        { chrome, name: category, status: isCovered }, { chrome, name: other, status: isOther },
      ]))('names a judgement of banded and unbanded cells once as $name, beside both marks ($chrome)', async ({ chrome, name, status }) => {
        const next = covers(status);
        const plain = { id: 'plain', label: { ko: '그 밖', en: 'Rest' }, tone: 'neutral' } as const;
        const { container } = render(<I18nProvider><AnalysisChart chartId="edge" title="Edge" unit="s" chrome={chrome}
          spec={{ ...next, categories: [...covering, plain], cells: [...next.cells, { x: 'B', y: 'R1', value: 2, category: 'plain', status }] }} /></I18nProvider>);
        await screen.findByRole('img');
        const glyphs = [...container.querySelectorAll('svg[aria-hidden] text')];
        expect(glyphs).toHaveLength(1);
        const entry = glyphs[0]!.closest('span')!;
        expect(entry.querySelector<HTMLElement>('span[aria-hidden]')!.style.borderWidth).toBe(mark);
        expect(entry.textContent).toBe(`${glyphs[0]!.textContent}${name}`);
        expect(container.querySelectorAll('[data-chart-status-legend]')).toHaveLength(0);
      });
    });

    it('names the judgement in the checkbox of a cell without a reading, once', async () => {
      await mount(judged({ tone: 'danger', label: '상한 초과', reason: '상한 4' }, { tone: 'danger', label: '설비', reason: '상한 5' }, undefined));
      fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
      expect(screen.getAllByRole('checkbox').map(box => box.getAttribute('aria-label'))).toEqual([
        '선택 R1 · A · 설비 · 상한 초과 · 상한 4', '선택 R1 · B · 설비 · 상한 5', '선택 R1 · C · 설비',
      ]);
    });
  });

  it('still lists a status that no edge marks', async () => {
    const { container } = await mount(spec([...both, { x: 'A', y: 'R2', value: 2, category: 'normal', status: { tone: 'neutral', label: '기준 없음' } }]));
    expect([...container.querySelectorAll('[data-chart-status-legend]')].map(item => item.textContent)).toEqual(['○기준 없음']);
  });

  it('names the judgement without a sign in the tooltip, the summary, the table and the CSV alike', async () => {
    await mount(spec([...both, { x: 'A', y: 'R2', value: 2, category: 'normal', status: { tone: 'neutral', label: '기준 없음' } }]));
    const tooltip = (dataIndex: number) => (plot.option.tooltip as { formatter: (params: { dataIndex: number }) => string }).formatter({ dataIndex });
    expect(tooltip(0)).toContain('HTM 상한 초과 · 상한 4');
    expect(tooltip(1)).toContain('HTM 하한 미달');
    expect(tooltip(0) + tooltip(1)).not.toMatch(/[■◆]/);
    expect(tooltip(3)).toContain('○ 기준 없음');

    act(() => plot.onEvents?.click?.({ componentType: 'series', seriesIndex: 0, dataIndex: 0 }, {} as never));
    const summary = screen.getByRole('region', { name: '선택 요약' });
    expect(summary).toHaveTextContent('HTM 상한 초과 · 상한 4');
    expect(summary).not.toHaveTextContent('■');

    fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
    const table = within(screen.getByRole('table'));
    expect(table.getByRole('cell', { name: 'HTM 상한 초과 · 상한 4' })).toBeVisible();
    expect(table.getByRole('cell', { name: 'HTM 하한 미달' })).toBeVisible();
    expect(table.getByRole('cell', { name: '○ 기준 없음' })).toBeVisible();
    expect(table.getByRole('checkbox', { name: /R1 · A · 상한 초과/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '내보내기' }));
    fireEvent.click(screen.getByRole('button', { name: '내보내기 CSV' }));
    expect(exported.rows.slice(1).map(row => row.slice(3))).toEqual([
      ['상한 초과', 'HTM 상한 초과', '상한 4'], ['하한 미달', 'HTM 하한 미달', ''], ['정상', '', ''], ['정상', '기준 없음', ''],
    ]);
  });
});

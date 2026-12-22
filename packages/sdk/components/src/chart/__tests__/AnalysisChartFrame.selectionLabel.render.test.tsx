import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import * as echarts from 'echarts/core';
import { SVGRenderer } from 'echarts/renderers';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { DeclaredQueryPanelContext } from '../../workspace/panelContext';
import { AnalysisChartFrame, type ChartSeries } from '../AnalysisChartFrame';
import { setChartTextMeasurer } from '../chartTextMeasure';

// Own file: `setPlatformAPI` replaces zrender's measurer for the whole module and cannot be undone.
echarts.use([SVGRenderer]);
await import('../EChartImpl');

const box = { width: 340, height: 240 };
vi.mock('echarts/core', async importOriginal => {
  const actual = await importOriginal<typeof import('echarts/core')>();
  return {
    ...actual,
    init: (el: HTMLElement, theme: string | object) => actual.init(el, theme, { renderer: 'svg', ...box }),
  };
});

/**
 * One font for the SDK and the renderer: a glyph is half the font size wide, wider once a web font arrived, and a wide glyph the whole size.
 * zrender keeps widths per font string for the whole file, so the width depends on the string alone.
 */
const widthOf = (text: string, font = '12px') => {
  const share = font.includes('font-generation') ? 0.6 : 0.5;
  const size = Number.parseFloat(/([\d.]+)px/.exec(font)![1]!);
  return [...text].reduce((sum, glyph) => sum + size * (glyph.charCodeAt(0) > 255 ? 1 : share), 0);
};
echarts.setPlatformAPI({ measureText: (text: string, font?: string) => ({ width: widthOf(text, font) }) });

let sheet: HTMLStyleElement;
const originalFonts = Object.getOwnPropertyDescriptor(document, 'fonts');
beforeEach(() => {
  Object.assign(box, { width: 340, height: 240 });
  setChartTextMeasurer(widthOf);
  sheet = document.head.appendChild(document.createElement('style'));
});
afterEach(() => {
  cleanup();
  sheet.remove();
  setChartTextMeasurer(undefined);
  if (originalFonts) Object.defineProperty(document, 'fonts', originalFonts);
  else Reflect.deleteProperty(document, 'fonts');
});
/** The host sets the caption size on the chart's own element; the document root keeps 12px. */
const chartCaption = (size: number) => { sheet.textContent = `:root { --text-caption: 12px } [role="img"] { --text-caption: ${size}px }`; };

const UNIT = 'Elapsed time\nper completed batch';

async function mount({ rows = 4, to = rows, unit = UNIT, declared = false }: { rows?: number; to?: number; unit?: string; declared?: boolean } = {}) {
  const names = Array.from({ length: rows }, (_, n) => `R${n + 1}`);
  const series: ChartSeries[] = [{ id: 'a', name: 'A', unit, color: 'chart-blue', kind: 'bar', points: names.map(x => [x, 80] as [string, number]) }];
  const range = { from: 'R1', to: `R${to}` };
  render(<I18nProvider><DeclaredQueryPanelContext.Provider value={declared ? { trust: null, lang: 'ko' } : null}>
    <AnalysisChartFrame chartId="chip" title="Chip" series={series} xType="category" orientation="horizontal" unit={unit}
      markSelection={{ range, onChange: () => {} }} />
  </DeclaredQueryPanelContext.Provider></I18nProvider>);
  await act(() => vi.dynamicImportSettled());
  await waitFor(() => expect(echarts.getInstanceByDom(screen.getByRole('img', { name: /^Chip/ }))?.getOption()).toBeDefined());
  return echarts.getInstanceByDom(screen.getByRole('img', { name: /^Chip/ }))!;
}

type Rect = { x: number; y: number; width: number; height: number };
type Mark = { style?: { text?: string; font?: string }; parent?: Mark; getBoundingRect: () => Rect; getComputedTransform: () => number[] | null };
/** Boxes of the drawn text: the whole chip with its padding, and each drawn line of the axis name. */
function drawn(chart: echarts.ECharts, unit = UNIT) {
  const marks = chart.getZr().storage.getDisplayList(true) as unknown as Mark[];
  const place = (mark: Mark) => {
    const { x, y, width, height } = mark.getBoundingRect();
    const move = mark.getComputedTransform();
    return { x: x + (move?.[4] ?? 0), y: y + (move?.[5] ?? 0), width, height };
  };
  // zrender gives every line of a text the width of its widest line. The name is right-aligned, so each line ends at that box's right edge.
  const placeLine = (mark: Mark) => {
    const at = place(mark);
    const width = widthOf(mark.style!.text!, mark.style!.font);
    return { ...at, x: at.x + at.width - width, width, font: mark.style!.font! };
  };
  const label = marks.find(mark => mark.style?.text === '선택');
  return {
    chip: label && place(label.parent!),
    name: marks.filter(mark => mark.style?.text && unit.split('\n').includes(mark.style.text)).map(placeLine),
  };
}
function expectClear({ chip, name }: ReturnType<typeof drawn>, lines = 2) {
  expect(chip, 'the label is drawn').toBeDefined();
  expect(name).toHaveLength(lines);
  for (const line of name) {
    const apart = chip!.x + chip!.width <= line.x || chip!.y + chip!.height <= line.y || line.y + line.height <= chip!.y;
    expect(apart, JSON.stringify({ chip, line })).toBe(true);
  }
}

// #4522 C3: the axis name is drawn in the caption size of the chart's element, not of the document root.
it.each([
  { name: 'the root size', size: 12, declared: false },
  { name: 'a chart-local size', size: 14, declared: false },
  // A declared panel holds an equal drawing, and functions compare equal.
  { name: 'a chart-local size in a declared panel', size: 14, declared: true },
])('keeps the selection label clear of an axis name in $name', async ({ size, declared }) => {
  chartCaption(size);
  const scene = drawn(await mount({ declared }));
  expect(scene.name[0]!.font).toContain(`${size}px`);
  expectClear(scene);
});

it('keeps the selection label clear of the axis name in a web font that arrives after the first draw', async () => {
  const face = { status: 'loading' };
  const fonts = Object.assign(new EventTarget(), {
    status: 'loading', ready: new Promise(() => {}), forEach: (visit: (entry: typeof face) => void) => visit(face),
  });
  Object.defineProperty(document, 'fonts', { configurable: true, value: fonts });
  const chart = await mount();
  const before = drawn(chart);
  expectClear(before);
  await act(async () => {
    face.status = fonts.status = 'loaded';
    fonts.dispatchEvent(new Event('loadingdone'));
  });
  await act(async () => { await new Promise(requestAnimationFrame); });
  const after = drawn(chart);
  expectClear(after);
  // The arrived face is wider, so the name now starts further left and the label moved with it.
  const left = (scene: typeof after) => Math.min(...scene.name.map(line => line.x));
  expect(left(after)).toBeLessThan(left(before));
  expect(after.chip!.x).toBeLessThan(before.chip!.x);
});

// The name stands on the plot's bottom edge and reaches up by its lines, past the boundary above the last row of a dense chart.
it.each([
  { name: 'a two-line name', size: 12, unit: UNIT, lines: 2 },
  { name: 'a one-line name in a large chart-local size', size: 20, unit: 'Milliseconds', lines: 1 },
])('keeps the selection label on the boundary above the bottom edge clear of $name', async ({ size, unit, lines }) => {
  chartCaption(size);
  box.height = 256;
  expectClear(drawn(await mount({ rows: 7, to: 6, unit }), unit), lines);
});

it('keeps the selection label at the plot end beside the short line of a name whose long line is lower', async () => {
  chartCaption(12);
  box.height = 256;
  const end = async (unit: string) => {
    const { chip } = drawn(await mount({ rows: 7, to: 6, unit }), unit);
    cleanup();
    return chip && chip.x + chip.width;
  };
  const alone = await end('i');
  expect(alone, 'the label is drawn').toBeDefined();
  expect(await end(`i\n${'X'.repeat(46)}`)).toBe(alone);
});

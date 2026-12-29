import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { commitDockPanelGeometry } from '../../dock/panelGeometry';
import { WorkspacePanelVisibleContext } from '../../workspace/panelContext';
import { AnalysisChart } from '../AnalysisChart';
import { setChartTextMeasurer } from '../chartTextMeasure';
import type { EChartProps } from '../EChart';
import type { SankeySpec } from '../sankeySpec';

let plot: EChartProps;
vi.mock('../EChartImpl', () => ({
  loadSankeySeries: () => import('../sankeySeries'),
  default: (props: EChartProps) => { plot = props; return <div role="img" aria-label={props.ariaLabel} />; },
}));

/** The size of the plot's box, as the browser would lay it out. A report reaches the chart only through `resize` or a dock's release. */
const box = { width: 0, height: 0 };
const observers = new Set<{ report: () => void }>();
class SizeObserver {
  private targets = new Set<Element>();
  private entry: { report: () => void };
  constructor(callback: ResizeObserverCallback) {
    this.entry = { report: () => { this.targets.forEach(target => { if (target.getAttribute('role') === 'group') callback([{ target, contentRect: { ...box } } as unknown as ResizeObserverEntry], this as unknown as ResizeObserver); }); } };
    observers.add(this.entry);
  }
  observe(target: Element) { this.targets.add(target); }
  unobserve(target: Element) { this.targets.delete(target); }
  disconnect() { this.targets.clear(); observers.delete(this.entry); }
}
const place = (width: number, height: number) => { box.width = width; box.height = height; };
const resize = (width: number, height: number) => { place(width, height); act(() => { observers.forEach(observer => { observer.report(); }); }); };

let letter = 7;
let measured = 0;
let rects = 0;
beforeEach(() => {
  letter = 7; measured = 0; rects = 0; observers.clear();
  setChartTextMeasurer(text => { measured += 1; return [...text].reduce((sum, ch) => sum + (ch.charCodeAt(0) > 0x1100 && ch !== '…' ? 11 : letter), 0); });
  vi.stubGlobal('ResizeObserver', SizeObserver);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    rects += 1;
    const { width, height } = this.getAttribute('role') === 'group' ? box : { width: 0, height: 0 };
    return { width, height, x: 0, y: 0, left: 0, top: 0, right: width, bottom: height, toJSON: () => ({}) };
  });
});
afterEach(() => { cleanup(); setChartTextMeasurer(undefined); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const steps = ['Receiving inspection', 'Surface preparation', 'Precision assembly', 'Final verification', 'Outbound packaging'];
const items = [...steps.map((label, i) => ({ id: `s${i}`, label })), ...Array.from({ length: 8 }, (_, i) => ({ id: `r${i}`, label: `Rework station number ${i + 1}` }))];
/** Five steps, and nine items in the second one. */
const spec: SankeySpec = {
  kind: 'sankey', items, minShare: 0, maxItemsPerStep: 9, parts: { label: 'Slot' },
  paths: [
    { steps: ['s0', { item: 's1', part: 'North' }, 's2', 's3', 's4'], value: 12_345 },
    { steps: ['s0', { item: 's1', part: 'South' }, 's2', 's3', 's4'], value: 9_876 },
    ...Array.from({ length: 8 }, (_, i) => ({ steps: ['s0', `r${i}`, 's2'], value: 1_000 + i })),
  ],
};
const split: SankeySpec = { ...spec, parts: { label: 'Slot', split: [{ item: 's1' }] } };

type Data = { name: string; value: number; depth: number; localX: number; localY: number; label: { formatter: string } };
type Drawing = { graphic: { type: string; id: string; name?: string; style: { text: string } }[]; series: [{ left: number; top: number; width: number; height: number; nodeWidth: number; data: Data[]; links: unknown[] }]; tooltip: { formatter: (params: object) => string } };
const drawing = () => plot.option as unknown as Drawing;
const words = (label: string) => label.replace(/\{\w+\|([^}]*)\}/g, '$1');
const labels = () => drawing().series[0].data.map(({ label }) => words(label.formatter));
const plotBox = () => screen.getByRole('group', { name: /방향키/ });

/** The menu writes the unit in its own format, so each drawn value ends in it and is as wide as this file expects (#4605). One spec keeps one format. */
const written = new WeakMap<SankeySpec, SankeySpec>();
const inWords = (given: SankeySpec) => {
  const known = written.get(given) ?? { ...given, valueFormat: (value: number) => `${given.valueFormat?.(value) ?? value.toLocaleString('en-US')} 건` };
  written.set(given, known);
  return known;
};
const chart = (next: SankeySpec = spec) => <AnalysisChart chartId="flow" title="흐름" unit="" size="fill" chrome="standard" spec={inWords(next)} />;
async function mount(width: number, height: number, next?: SankeySpec, wrap: (chart: ReactNode) => ReactNode = node => node) {
  place(width, height);
  const view = (more: typeof wrap) => <I18nProvider>{more(chart(next))}</I18nProvider>;
  const { rerender } = render(view(wrap));
  await screen.findByRole('img');
  return { rerender: (more: typeof wrap) => { rerender(view(more)); } };
}

/** The plot's own box at the panel sizes of #4576: 340x320, 550x320 and 550x170 less the tools, the legend and the summary. */
const SIZES = [[340, 230], [550, 230], [550, 80]] as const;

describe.each(SIZES)('a Sankey in a %sx%s plot', (width, height) => {
  it.each([['joined', spec], ['split', split]] as const)('draws every value whole, inside its column and the canvas (%s)', async (_, next) => {
    await mount(width, height, next);
    const { left, width: span, nodeWidth, data } = drawing().series[0];
    const starts = [...new Set(data.map(({ localX }) => left + localX * span))].sort((a, b) => a - b);
    const canvas = plotBox().firstElementChild as HTMLElement;
    const canvasWidth = Number.parseFloat(canvas.style.width) || width;
    let values = 0;
    for (const { localX, value, label } of data) {
      const start = left + localX * span;
      const text = words(label.formatter);
      const end = start + nodeWidth + 6 + [...text].reduce((sum, ch) => sum + (ch === '건' ? 11 : 7), 0);
      expect(end, text).toBeLessThanOrEqual((starts.find(next => next > start + 1) ?? canvasWidth) + 1e-6);
      const [, drawn] = text.split('  ');
      if (drawn === undefined) continue;
      values += 1;
      expect(drawn.split(' · ')[0]).toBe(`${value.toLocaleString('en-US')} 건`);
    }
    expect(values).toBeGreaterThanOrEqual(5);
  });

  it('cuts no item at the bottom edge', async () => {
    await mount(width, height);
    const { top, height: tall, data } = drawing().series[0];
    expect(plot.height).toBe(height);
    const all = data.map(({ localY }) => top + localY * tall);
    expect(Math.min(...all)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...all)).toBeLessThan(height);
  });

  it('stops its sideways scroll at whole columns', async () => {
    await mount(width, height);
    const { left, width: span, nodeWidth, data } = drawing().series[0];
    const starts = [...new Set(data.map(({ localX }) => Math.round((left + localX * span) * 100) / 100))].sort((a, b) => a - b);
    const stops = [...plotBox().querySelectorAll<HTMLElement>('[data-column-stop]')].map(stop => Number.parseFloat(stop.style.left));
    expect(stops.length).toBeGreaterThan(1);
    const canvas = Number.parseFloat((plotBox().firstElementChild as HTMLElement).style.width);
    expect((stops.at(-1) ?? 0) + width).toBeCloseTo(canvas);
    for (const stop of stops) for (const start of starts) {
      const [near, far] = [start - stop, start + nodeWidth - stop];
      expect((near >= 0 && far <= width) || far <= 0 || near >= width - 0.01, `column at ${start}, scrolled to ${stop}`).toBe(true);
    }
  });
});

describe('what a small Sankey shortens or leaves out', () => {
  const full = (value: number) => `${value.toLocaleString('en-US')} 건`;
  const picked = () => {
    const { data } = drawing().series[0];
    const cut = data.findIndex(({ label }) => words(label.formatter).includes('…'));
    const hidden = data.findIndex(({ label }) => words(label.formatter) === '');
    expect(cut).toBeGreaterThanOrEqual(0); expect(hidden).toBeGreaterThanOrEqual(0);
    return [cut, hidden].map(index => ({ index, data: data[index]!, name: items.find(({ id }) => data[index]!.name.includes(`"${id}"`))!.label }));
  };

  it('is whole in the tooltip under the pointer', async () => {
    await mount(550, 80);
    for (const { index, data, name } of picked()) {
      const tip = drawing().tooltip.formatter({ componentType: 'series', dataType: 'node', dataIndex: index });
      expect(tip).toContain(name); expect(tip).toContain(full(data.value));
    }
  });

  it('is whole where the keyboard reads it', async () => {
    await mount(550, 80);
    const wanted = picked();
    act(() => { plotBox().focus(); });
    const read = new Set<string>();
    const reading = () => screen.getByTestId('sankey-reading').textContent ?? '';
    for (let column = 0; column < 5; column += 1) {
      for (let i = 0; i < 10; i += 1) { read.add(reading()); fireEvent.keyDown(plotBox(), { key: 'ArrowDown' }); }
      for (let i = 0; i < 20; i += 1) { read.add(reading()); fireEvent.keyDown(plotBox(), { key: 'ArrowUp' }); }
      fireEvent.keyDown(plotBox(), { key: 'ArrowRight' });
    }
    for (const { data, name } of wanted) expect([...read].some(text => text.includes(name) && text.includes(full(data.value))), name).toBe(true);
  });

  it('is whole in the table', async () => {
    await mount(550, 80);
    const wanted = picked();
    fireEvent.click(screen.getByRole('button', { name: /표로 보기/ }));
    const rows = screen.getAllByRole('table').flatMap(table => within(table).getAllByRole('row')).map(row => row.textContent ?? '');
    for (const { data, name } of wanted) expect(rows.some(row => row.includes(name) && row.includes(data.value.toLocaleString('en-US'))), name).toBe(true);
  });

  it('is whole for the name over the parts of a split item too, by pointer and keyboard', async () => {
    await mount(340, 230, split);
    const heading = drawing().graphic.find(({ id }) => id.startsWith('name-'))!;
    expect(words(heading.style.text)).toContain('…');
    const said = drawing().tooltip.formatter({ componentType: 'graphic', name: heading.name });
    expect(said).toContain('Surface preparation'); expect(said).toContain(full(22_221));
    act(() => { plotBox().focus(); });
    fireEvent.keyDown(plotBox(), { key: 'ArrowRight' });
    for (let i = 0; i < 10; i += 1) fireEvent.keyDown(plotBox(), { key: 'ArrowUp' });
    expect(screen.getByTestId('sankey-reading')).toHaveTextContent(`Surface preparation ${full(22_221)}`);
    act(() => { plot.onEvents?.click?.({ componentType: 'graphic', name: heading.name }, {} as never); });
    expect(screen.getByRole('region', { name: '선택 요약' })).toHaveTextContent('Surface preparation');
  });
});

describe('when a Sankey fits its text again', () => {
  it('fits on a resize, both ways', async () => {
    letter = 5;
    await mount(1600, 400);
    const wide = labels();
    expect(wide.some(label => label.includes('…'))).toBe(false);
    resize(340, 230);
    expect(labels().some(label => label.includes('…'))).toBe(true);
    resize(1600, 400);
    expect(labels()).toEqual(wide);
  });

  it('measures nothing in a panel that was never shown, and fits when it is', async () => {
    const inPanel = (visible: boolean) => (node: ReactNode) => <WorkspacePanelVisibleContext.Provider value={visible}>{node}</WorkspacePanelVisibleContext.Provider>;
    const { rerender } = await mount(0, 0, spec, inPanel(false));
    expect(measured).toBe(0);
    rerender(inPanel(true));
    resize(340, 230);
    const shown = labels();
    expect(shown.some(label => label.includes('…'))).toBe(true);
    cleanup();
    await mount(340, 230);
    expect(labels()).toEqual(shown);
  });

  it('keeps the fitted text while its panel is hidden', async () => {
    await mount(340, 230);
    const before = labels();
    measured = 0;
    resize(0, 0);
    resize(340, 230);
    expect(labels()).toEqual(before);
    expect(measured).toBe(0);
  });

  it('fits when the font arrives', async () => {
    const fonts = Object.assign(new EventTarget(), { status: 'loading' as FontFaceSetLoadStatus, ready: new Promise(() => {}) });
    Object.defineProperty(document, 'fonts', { configurable: true, value: fonts });
    try {
      await mount(700, 400);
      const before = labels();
      letter = 12;
      act(() => { fonts.status = 'loaded'; fonts.dispatchEvent(new Event('loadingdone')); });
      const after = labels();
      expect(after).not.toEqual(before);
      cleanup();
      await mount(700, 400);
      expect(after).toEqual(labels());
    } finally { cleanup(); Reflect.deleteProperty(document, 'fonts'); }
  });

  it('keeps its text while a dock drag holds the panel, and fits at the release', async () => {
    await mount(1600, 400, spec, node => <div data-dock-panel>{node}</div>);
    const before = plot.option;
    measured = 0;
    // The panel is already narrow, and nothing tells the chart until the release.
    place(340, 230);
    fireEvent.mouseMove(plotBox());
    expect(plot.option).toBe(before);
    expect(measured).toBe(0);
    act(() => { commitDockPanelGeometry([document.querySelector('[data-dock-panel]')!]); });
    const released = labels();
    expect(released.some(label => label.includes('…'))).toBe(true);
    cleanup();
    await mount(340, 230);
    expect(labels()).toEqual(released);
  });

  it('measures no text and reads no box when only the lit flow changes', async () => {
    await mount(340, 230);
    const before = plot.option;
    measured = 0; rects = 0;
    act(() => { plot.onEvents?.mouseover?.({ componentType: 'series', dataType: 'node', dataIndex: 1 }, {} as never); });
    expect(plot.option).not.toBe(before);
    expect([measured, rects]).toEqual([0, 0]);
  });
});

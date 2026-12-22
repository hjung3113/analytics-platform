import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import type { ReactNode } from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import * as echarts from 'echarts/core';
import { SankeyChart } from 'echarts/charts';
import { GraphicComponent, TooltipComponent } from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { DeclaredQueryPanelContext, WorkspacePanelVisibleContext } from '../../workspace/panelContext';
import { AnalysisChart } from '../AnalysisChart';
import { setChartTextMeasurer } from '../chartTextMeasure';
import type { EChartProps } from '../EChart';
import type { SankeySpec } from '../sankeySpec';

echarts.use([SankeyChart, GraphicComponent, TooltipComponent, SVGRenderer]);

// What the engine draws and what it answers to the pointer: the option alone does not say either. ECharts registers no pointer listeners and
// no tooltip in a Node process (zrender `env.node`), so the flag is off while a chart is drawn.
const require = createRequire(import.meta.url);
const env = (await import(pathToFileURL(require.resolve('zrender/lib/core/env.js', { paths: [require.resolve('echarts')] })).href)).default as { node: boolean };

let plot: EChartProps;
vi.mock('../EChartImpl', () => ({
  loadSankeySeries: () => import('../sankeySeries'),
  default: (props: EChartProps) => { plot = props; return <div role="img" aria-label={props.ariaLabel} />; },
}));

/** The plot's box as the browser would lay it out. A report reaches the chart through `resize`. */
const box = { width: 0, height: 0 };
const observers = new Set<() => void>();
class SizeObserver {
  private targets = new Set<Element>();
  private report = () => { for (const target of this.targets) if (target.getAttribute('role') === 'group') this.callback([{ target, contentRect: { ...box } } as unknown as ResizeObserverEntry], this as unknown as ResizeObserver); };
  constructor(private callback: ResizeObserverCallback) { observers.add(this.report); }
  observe(target: Element) { this.targets.add(target); }
  unobserve(target: Element) { this.targets.delete(target); }
  disconnect() { observers.delete(this.report); }
}
const place = (width: number, height: number) => { box.width = width; box.height = height; };
const resize = (width: number, height: number) => { place(width, height); act(() => { observers.forEach(report => { report(); }); }); };

let latin = 7;
let measured = 0;
const widthOf = (text: string) => [...text].reduce((sum, ch) => sum + (ch.charCodeAt(0) > 0x1100 && ch !== '…' ? 11 : latin), 0);
let node: boolean;
const drawn: { chart: echarts.ECharts; root: HTMLElement }[] = [];
beforeEach(() => {
  node = env.node; env.node = false; latin = 7; measured = 0; observers.clear();
  setChartTextMeasurer(text => { measured += 1; return widthOf(text); });
  // The engine lays its text out with the same letters as the chart.
  echarts.setPlatformAPI({ measureText: text => ({ width: widthOf(text) }) });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  vi.stubGlobal('ResizeObserver', SizeObserver);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return this.getAttribute('role') === 'group' ? new DOMRect(0, 0, box.width, box.height) : new DOMRect();
  });
});
afterEach(() => {
  cleanup(); localStorage.clear();
  for (const { chart, root } of drawn.splice(0)) { chart.dispose(); root.remove(); }
  setChartTextMeasurer(undefined);
  env.node = node; vi.restoreAllMocks(); vi.unstubAllGlobals();
});

const plotBox = () => screen.getByRole('group', { name: /방향키|arrow keys/ });
async function mount(width: number, height: number, spec: SankeySpec, unit = '건', wrap: (chart: ReactNode) => ReactNode = chart => chart) {
  place(width, height);
  const view = (more: typeof wrap, next = spec) => <I18nProvider>{more(<AnalysisChart chartId="flow" title="흐름" unit={unit} size="fill" chrome="standard" spec={next} />)}</I18nProvider>;
  const { rerender } = render(view(wrap));
  await screen.findByRole('img');
  return (more: typeof wrap, next = spec) => { rerender(view(more, next)); };
}

type Drawn = { type: string; style: { text?: string }; parent?: Drawn & { name?: string }; transform?: number[]; getBoundingRect: () => { clone: () => Rect } };
type Rect = { x: number; y: number; width: number; height: number; applyTransform: (transform: number[] | undefined) => void };
/** One text the engine drew: the pieces of a label in one. */
type Words = { text: string; left: number; right: number; middle: number };

/** Draws the chart's last option in the engine, at the size the chart gives its canvas. */
function engine() {
  const root = document.createElement('div');
  document.body.appendChild(root);
  const width = Number.parseFloat((plotBox().firstElementChild as HTMLElement).style.width) || box.width;
  const chart = echarts.init(root, null, { renderer: 'svg', width, height: plot.height });
  drawn.push({ chart, root });
  chart.setOption(plot.option);
  const marks = (chart.getZr().storage as unknown as { getDisplayList: (update: boolean) => Drawn[] }).getDisplayList(true);
  const pieces = new Map<unknown, Words>();
  for (const mark of marks) {
    if (!mark.style.text) continue;
    const rect = mark.getBoundingRect().clone();
    rect.applyTransform(mark.transform);
    const [left, right, middle] = [rect.x, rect.x + rect.width, rect.y + rect.height / 2];
    const before = pieces.get(mark.parent ?? mark);
    pieces.set(mark.parent ?? mark, before ? { text: before.text + mark.style.text, left: Math.min(before.left, left), right: Math.max(before.right, right), middle } : { text: mark.style.text, left, right, middle });
  }
  const { left: start, top, width: span, height, nodeWidth, data } = (plot.option as unknown as { series: [{ left: number; top: number; width: number; height: number; nodeWidth: number; data: { name: string; value: number; localX: number; localY: number }[] }] }).series[0];
  const scale = height / Math.max(...[...new Set(data.map(({ localX }) => localX))].map(x => data.filter(({ localX }) => localX === x).reduce((sum, { value }) => sum + value, 0)));
  const all = [...pieces.values()];
  const headings = all.filter(({ middle }) => middle < top);
  const bars = data.map(({ name, value, localX, localY }) => {
    const [x, y] = [start + localX * span + nodeWidth / 2, top + localY * height + value * scale / 2];
    const right = x + nodeWidth / 2;
    const label = all.find(words => !headings.includes(words) && Math.abs(words.middle - y) < 0.6 && Math.abs(words.left - right - 6) < 0.6);
    return { name, value, x, y, label };
  });
  const said = (x: number, y: number) => {
    chart.getZr().handler.dispatch('mousemove', { zrX: x, zrY: y, offsetX: x, offsetY: y } as never);
    const tip = [...root.children].at(-1) as HTMLElement;
    return tip.style.visibility === 'hidden' || tip.style.display === 'none' ? '' : tip.textContent ?? '';
  };
  return { width, all, headings, bars, starts: [...new Set(bars.map(({ x }) => x - nodeWidth / 2))].sort((a, b) => a - b), said };
}

/** The plot's own box at the panel sizes of #4576: 340x320, 550x320 and 550x170 less the tools, the legend and the summary. */
const SIZES = [[340, 230], [550, 230], [550, 80]] as const;
const labelled = (labels: Record<string, string>) => Object.entries(labels).map(([id, label]) => ({ id, label }));

const steps = ['Receiving inspection', 'Surface preparation', 'Precision assembly', 'Final verification', 'Outbound packaging'];
/** Five steps, and nine items in the second one, one of them split. */
const split: SankeySpec = {
  kind: 'sankey', minShare: 0, maxItemsPerStep: 9, parts: { label: 'Slot', split: [{ item: 's1' }] },
  items: [...steps.map((label, i) => ({ id: `s${i}`, label })), ...Array.from({ length: 8 }, (_, i) => ({ id: `r${i}`, label: `Rework station number ${i + 1}` }))],
  paths: [
    { steps: ['s0', { item: 's1', part: 'North' }, 's2', 's3', 's4'], value: 12_345 },
    { steps: ['s0', { item: 's1', part: 'South' }, 's2', 's3', 's4'], value: 9_876 },
    ...Array.from({ length: 8 }, (_, i) => ({ steps: ['s0', `r${i}`, 's2'], value: 1_000 + i })),
  ],
};

describe('what the pointer reads in a drawn Sankey', () => {
  it('reads a shortened name over the parts of a split item in full, and not its key', async () => {
    await mount(340, 230, split);
    const { all, said } = engine();
    const heading = all.find(({ text }) => text.startsWith('Surf'))!;
    expect(heading.text).toContain('…');
    const tip = said(heading.left + 4, heading.middle);
    expect(tip).toContain('Surface preparation');
    expect(tip).toContain('22,221 건');
    expect(tip).not.toContain('["');
  });

  it('reads the latest name over the parts while the panel holds an equal drawing', async () => {
    const declared = (chart: ReactNode) => <DeclaredQueryPanelContext.Provider value={{ trust: null, lang: 'ko' }}>{chart}</DeclaredQueryPanelContext.Provider>;
    const show = await mount(340, 230, split, '건', declared);
    const before = plot.option;
    show(declared, { ...split, items: split.items.map(item => item.id === 's1' ? { ...item, label: 'Surface preparation two' } : item) });
    expect(plot.option).toBe(before);
    const { all, said } = engine();
    const heading = all.find(({ text }) => text.startsWith('Surf'))!;
    expect(said(heading.left + 4, heading.middle)).toContain('Surface preparation two');
  });

  const crowd: SankeySpec = { kind: 'sankey', minShare: 0, maxItemsPerStep: 70, items: Array.from({ length: 70 }, (_, i) => ({ id: `i${i}`, label: `Item ${i + 1}.` })), paths: Array.from({ length: 70 }, (_, i) => ({ steps: [`i${i}`], value: 10 })) };
  it('reads the item itself at the bar of a hidden name and at every drawn name, and draws nothing for a hidden one', async () => {
    await mount(550, 80, crowd);
    const { bars, said } = engine();
    const own = (name: string) => crowd.items.find(({ id }) => name.includes(`"${id}"`))!.label;
    const hidden = bars.filter(({ label }) => !label);
    for (const { name, label } of bars) if (label) expect(said(label.left + 2, label.middle), `at the words «${label.text}»`).toContain(own(name));
    expect(hidden.length).toBeGreaterThan(0);
    for (const { name, x, y } of hidden) expect(said(x, y), 'at the bar').toContain(own(name));
  });

  it('reads the total of a split item from its parts when the name over them has no room', async () => {
    const twin = (side: string) => `Production processing line ${side} production processing line`;
    const spec: SankeySpec = { kind: 'sankey', minShare: 0, parts: { label: 'Slot', split: [{ item: 'a' }] }, items: labelled({ a: twin('north'), b: twin('south'), c: 'Next', d: 'Then', e: 'Last' }),
      paths: [{ steps: [{ item: 'a', part: '1' }, 'c', 'd', 'e'], value: 60 }, { steps: [{ item: 'a', part: '2' }, 'c', 'd', 'e'], value: 30 }, { steps: ['b', 'c', 'd', 'e'], value: 20 }] };
    await mount(340, 230, spec);
    const { all, bars, said } = engine();
    expect(all.filter(({ text }) => text.startsWith('Prod'))).toEqual([]);
    const part = bars.find(({ value }) => value === 60)!;
    expect(said(part.x, part.y)).toContain(`${twin('north')} 90 건`);
  });
});

describe.each(SIZES)('the words of a Sankey drawn in a %sx%s plot', (width, height) => {
  it('keeps every step heading in its column and the canvas, and its full name at the items', async () => {
    const first = 1_000_000_000_000_000;
    await mount(width, height, { kind: 'sankey', items: labelled({ a: 'AAA', b: 'BBB' }), totals: Array.from({ length: 5 }, (_, i) => ({ from: i % 2 ? 'b' : 'a', to: i % 2 ? 'a' : 'b', step: first + i, value: 1 })) });
    const { width: canvas, headings, starts, bars, said } = engine();
    expect(headings.length).toBeGreaterThan(1);
    for (const { text, left, right } of headings) expect(right, text).toBeLessThanOrEqual(starts.find(start => start > left + 1) ?? canvas);
    expect(new Set(headings.map(({ text }) => text)).size).toBe(headings.length);
    bars.forEach(({ x, y }) => { expect(said(x, y)).toContain(`${first + starts.findIndex(start => Math.abs(start + 6 - x) < 1)}단계`); });
  });

  it('never writes two visits the same', async () => {
    localStorage.setItem('platform:lang', 'en');
    await mount(width, height, { kind: 'sankey', maxSteps: 7, items: labelled({ prep: 'Prep', other: 'Other', ship: 'Ship', store: 'Store', end: 'End' }), paths: [{ steps: ['prep', 'other', 'prep', 'ship', 'prep', 'store', 'end'], value: 1 }] }, 'ea');
    const { bars } = engine();
    const visits = bars.filter(({ name }) => name.includes('"prep"')).map(({ label }) => label?.text.split('  ')[0]);
    expect(visits).toHaveLength(3);
    const written = visits.filter(text => text !== undefined);
    expect(written.length).toBeGreaterThan(1);
    expect(new Set(written).size, written.join(' | ')).toBe(written.length);
  });

  it('writes the names of the largest items of a crowded column', async () => {
    await mount(width, height, split);
    const { bars, starts } = engine();
    const second = bars.filter(({ x }) => Math.abs(x - 6 - starts[1]!) < 1);
    const named = ({ label }: { label?: Words }) => label !== undefined && label.text !== '·';
    const kept = second.filter(named);
    for (const { value, y } of second.filter(bar => !named(bar))) expect(kept.some(other => other.value >= value && Math.abs(other.y - y) < 15), `${value} is hidden without a larger one beside it`).toBe(true);
    // In the lowest plot the two parts stand closer together than one line of text.
    for (const large of height < 100 ? [12_345] : [12_345, 9_876]) expect(second.find(({ value }) => value === large)!.label?.text, `${large}`).toMatch(new RegExp(`(orth|outh)  ${large.toLocaleString('en-US')} 건`));
  });
});

describe('what gives way in a drawn Sankey', () => {
  it('shows no share on a part whose sibling is hidden', async () => {
    const parts = (['a', 'b', 'c'] as const).flatMap(item => [40, 30, 20, 10].map((value, i) => ({ steps: [{ item, part: `${i + 1}` }], value })));
    await mount(550, 80, { kind: 'sankey', minShare: 0, items: labelled({ a: 'Long station 0', b: 'Long station 1', c: 'Long station 2' }), parts: { label: 'Slot', split: [{ item: 'a' }, { item: 'b' }, { item: 'c' }] }, paths: parts });
    const { bars } = engine();
    const of = (item: string) => bars.filter(({ name }) => name.includes(`"${item}"`)).map(({ label }) => label?.text ?? '');
    for (const item of ['a', 'b', 'c']) expect(new Set(of(item).map(text => text.includes('%'))).size, of(item).join(' | ')).toBe(1);
    expect(['a', 'b', 'c'].some(item => of(item).includes('') && of(item).some(Boolean))).toBe(true);
  });

  it('lets a label use all the room of its column', async () => {
    const value = '1'.repeat(25);
    await mount(550, 230, { kind: 'sankey', items: labelled({ a: 'Foundry' }), paths: [{ steps: ['a'], value: 1 }], valueFormat: () => value });
    expect(engine().bars[0]!.label?.text).toContain(`Foundry  ${value} 건`);
  });

  it('widens a column for a value up to 200px beside three letters of the name', async () => {
    const value = '1'.repeat(25);
    await mount(550, 230, { kind: 'sankey', items: labelled({ a: 'Foundry line', b: 'Packing line' }), paths: [{ steps: ['a', 'b'], value: 1 }], valueFormat: () => value });
    for (const { label } of engine().bars) expect(label?.text).toMatch(new RegExp(`^(Fou|Pac).*…  ${value} 건$`));
  });

  it('writes the id of a part beside its value before it drops the value', async () => {
    latin = 5;
    const paths = split.paths!.map(({ steps: [first, second, ...rest], value }) => ({ value, steps: [first!, typeof second === 'object' ? { item: 's1', part: second.part === 'North' ? '북쪽 구역' : '남쪽 구역' } : second!, ...rest] }));
    await mount(550, 230, { ...split, paths, parts: { label: '위치', split: [{ item: 's1' }] } } as SankeySpec);
    const { bars } = engine();
    expect([12_345, 9_876].map(value => bars.find(bar => bar.value === value && bar.name.includes('구역'))!.label?.text)).toEqual(['북쪽 구역  12,345 건', '남쪽 구역  9,876 건']);
  });
});

describe('a Sankey in a hidden dock tab, which keeps its layout box', () => {
  const inPanel = (visible: boolean) => (chart: ReactNode) => <WorkspacePanelVisibleContext.Provider value={visible}>{chart}</WorkspacePanelVisibleContext.Provider>;
  const words = () => engine().all.map(({ text }) => text);

  it('measures no text before its first show, then fits the box it is shown in', async () => {
    const show = await mount(340, 230, split, '건', inPanel(false));
    expect(measured).toBe(0);
    resize(550, 230);
    expect(measured).toBe(0);
    act(() => { show(inPanel(true)); });
    const shown = words();
    cleanup();
    await mount(550, 230, split);
    expect(shown).toEqual(words());
  });

  it('keeps its text when it is resized behind another tab, and fits when it is shown again', async () => {
    const show = await mount(340, 230, split, '건', inPanel(true));
    act(() => { show(inPanel(false)); });
    const before = plot.option;
    measured = 0;
    resize(550, 230);
    expect([measured, plot.option === before]).toEqual([0, true]);
    act(() => { show(inPanel(true)); });
    const again = words();
    cleanup();
    await mount(550, 230, split);
    expect(again).toEqual(words());
  });
});

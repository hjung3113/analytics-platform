import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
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
/** The menu writes the unit in its own format, so each drawn value ends in it and is as wide as this file expects (#4605). One spec keeps one format. */
const written = new WeakMap<SankeySpec, SankeySpec>();
const inWords = (given: SankeySpec, unit = '건') => {
  const known = written.get(given) ?? { ...given, valueFormat: (value: number) => `${given.valueFormat?.(value) ?? value.toLocaleString('en-US')} ${unit}` };
  written.set(given, known);
  return known;
};
async function mount(width: number, height: number, spec: SankeySpec, unit = '건', wrap: (chart: ReactNode) => ReactNode = chart => chart, chrome: 'standard' | 'full' = 'standard') {
  place(width, height);
  const view = (more: typeof wrap, next = spec) => <I18nProvider>{more(<AnalysisChart chartId="flow" title="흐름" unit="" size="fill" chrome={chrome} spec={unit ? inWords(next, unit) : next} />)}</I18nProvider>;
  const { rerender } = render(view(wrap));
  await screen.findByRole('img');
  return (more: typeof wrap, next = spec) => { rerender(view(more, next)); };
}

type Drawn = { type: string; style: { text?: string }; parent?: Drawn & { name?: string }; transform?: number[]; getBoundingRect: () => { clone: () => Rect } };
type Rect = { x: number; y: number; width: number; height: number; applyTransform: (transform: number[] | undefined) => void };
/** One text the engine drew: the pieces of a label in one. */
type Words = { text: string; left: number; right: number; middle: number };

/** Draws the chart's last option in the engine, at the size the chart gives its canvas. `mouse`: the pointer is one point; jsdom passes for a touch screen, where ECharts looks for the nearest mark. */
function engine(option = plot.option, { mouse = false } = {}) {
  const root = document.createElement('div');
  document.body.appendChild(root);
  const width = Number.parseFloat((plotBox().firstElementChild as HTMLElement).style.width) || box.width;
  const chart = echarts.init(root, null, { renderer: 'svg', width, height: plot.height, ...(mouse && { useCoarsePointer: false }) });
  drawn.push({ chart, root });
  chart.setOption(option);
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
  /** The same, and nothing where no mark is: the tooltip itself stays a moment after the pointer left. */
  const reads = (x: number, y: number) => {
    const { target } = (chart.getZr().handler as unknown as { findHover: (x: number, y: number) => { target?: unknown } }).findHover(x, y);
    return target ? said(x, y) : '';
  };
  /** The browser's own order of one press. */
  const press = (x: number, y: number) => {
    chart.on('click', params => { act(() => { plot.onEvents?.click?.(params as never, chart); }); });
    for (const type of ['mousemove', 'mousedown', 'mouseup', 'click'] as const) chart.getZr().handler.dispatch(type, { zrX: x, zrY: y, offsetX: x, offsetY: y, which: 1 } as never);
  };
  return { width, press, reads, all, headings, bars, starts: [...new Set(bars.map(({ x }) => x - nodeWidth / 2))].sort((a, b) => a - b), said };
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

describe('the pointer area of a thin bar', () => {
  const uneven: SankeySpec = { kind: 'sankey', minShare: 0, maxItemsPerStep: 15, items: Array.from({ length: 15 }, (_, i) => ({ id: `i${i}`, label: `Item ${i + 1}.` })), paths: Array.from({ length: 15 }, (_, i) => ({ steps: [`i${i}`], value: i === 7 ? 1_000_000 : 1 })) };
  const label = (name: string) => uneven.items.find(({ id }) => name.includes(`"${id}"`))!.label;

  it('gives every item whole CSS pixels of its own, and leads to the same item on a press', async () => {
    await mount(550, 80, uneven);
    const { bars, reads, press } = engine(plot.option, { mouse: true });
    const x = Math.round(bars[0]!.x);
    const read = Array.from({ length: plot.height! }, (_, y) => reads(x, y));
    const at = bars.map(({ name }) => read.flatMap((tip, y) => tip.includes(label(name)) ? [y] : []));
    bars.forEach(({ name, y }, i) => {
      expect(at[i]!.length, label(name)).toBeGreaterThanOrEqual(2);
      // Its pixels lie together, around its own bar.
      expect(at[i]!.at(-1)! - at[i]![0]!, label(name)).toBe(at[i]!.length - 1);
      expect(at[i]![0]! - 1, label(name)).toBeLessThan(y); expect(at[i]!.at(-1)! + 1, label(name)).toBeGreaterThan(y);
    });
    const hidden = bars.findIndex(bar => !bar.label);
    expect(hidden).toBeGreaterThanOrEqual(0);
    press(x, at[hidden]![0]!);
    expect(screen.getByRole('region', { name: '선택 요약' })).toHaveTextContent(label(bars[hidden]!.name));
  });

  it.each([
    ['equal bars', { ...uneven, paths: uneven.paths!.map(path => ({ ...path, value: 1 })) } as SankeySpec, {}],
    ['ribbons that pass a column', { kind: 'sankey', minShare: 0, items: labelled({ a: 'Aaa', b: 'Bbb', c: 'Ccc', d: 'Ddd' }), totals: [{ from: 'a', to: 'b', value: 1 }, { from: 'b', to: 'c', value: 1 }, { from: 'a', to: 'c', value: 500 }, { from: 'c', to: 'd', value: 300 }, { from: 'a', to: 'd', value: 400 }] } as SankeySpec, { '149,16': 'Bbb' }],
  ] as [string, SankeySpec, Record<string, string>][])('covers nothing that is drawn but one pixel row of a bar under a ribbon (%s)', async (_, spec, rows) => {
    await mount(550, 80, spec);
    const marks = plot.option as { graphic: { type: string }[] };
    const [withAreas, drawnOnly] = [engine(plot.option, { mouse: true }), engine({ ...plot.option, graphic: marks.graphic.filter(({ type }) => type === 'text') }, { mouse: true })];
    let added = 0;
    for (const x of new Set(withAreas.bars.map(bar => Math.round(bar.x)))) for (let y = 0; y < plot.height!; y += 1) {
      const [tip, before] = [withAreas.reads(x, y), drawnOnly.reads(x, y)];
      const own = rows[`${x},${y}`];
      if (own) { expect(before).toContain('→'); expect(tip).toContain(own); }
      else if (before) expect(tip, `${x},${y}`).toBe(before); else if (tip) added += 1;
    }
    expect(added).toBeGreaterThan(0);
  });
});

describe('a whole CSS pixel for every bar, whatever is outlined', () => {
  const values = Array.from({ length: 12 }, (_, i) => i === 3 ? 1_000_000 : i === 5 ? 2_000_000 : 1);
  const stations = values.map((_, i) => ({ id: `i${i}`, label: `Station ${i}.` }));
  const alone: SankeySpec = { kind: 'sankey', minShare: 0, maxItemsPerStep: 12, items: stations, paths: values.map((value, i) => ({ steps: [`i${i}`], value })) };
  const flows: SankeySpec = { ...alone, items: [...stations, { id: 'end', label: 'Out' }], paths: values.map((value, i) => ({ steps: [`i${i}`, 'end'], value })) };
  const parts: SankeySpec = { ...alone, items: [{ id: 'hub', label: 'Hub' }, ...stations.slice(0, 3)], parts: { label: 'Slot', split: [{ item: 'hub' }] },
    paths: [...values.slice(0, 9).map((value, i) => ({ steps: [{ item: 'hub', part: `${i}` }], value })), ...[0, 1, 2].map(i => ({ steps: [`i${i}`], value: 1 }))] };
  const data = () => (plot.option as unknown as { series: [{ data: { name: string }[] }] }).series[0].data;
  /** Each bar of the first column answers at some whole pixel of its width as it does by itself. */
  const allReached = (state: string) => {
    const { bars, reads } = engine(plot.option, { mouse: true });
    const tooltip = (plot.option as unknown as { tooltip: { formatter: (params: object) => string } }).tooltip;
    const x = Math.round(bars[0]!.x);
    const read = new Set(Array.from({ length: plot.height! }, (_, y) => reads(x, y)));
    const own = document.createElement('div');
    bars.forEach((bar, dataIndex) => {
      if (Math.abs(bar.x - bars[0]!.x) > 1) return;
      own.innerHTML = tooltip.formatter({ componentType: 'series', dataType: 'node', dataIndex });
      expect(read.has(own.textContent!), `${state}: ${own.textContent}`).toBe(true);
    });
  };
  const click = (dataType: 'node' | 'edge', dataIndex: number) => { act(() => { plot.onEvents?.click?.({ componentType: 'series', dataType, dataIndex }, {} as never); }); };

  describe.each([['items', alone], ['items with ribbons', flows], ['the parts of a split item', parts]] as const)('%s', (_, spec) => {
    const count = () => data().filter(({ name }) => !name.includes('"end"')).length;
    it('at rest, and with each bar selected', async () => {
      await mount(550, 70, spec);
      allReached('rest');
      for (let i = 0; i < count(); i += 1) { click('node', i); allReached(`${i} selected`); click('node', i); }
    });
    it('with each bar focused by the keyboard', async () => {
      await mount(550, 70, spec);
      act(() => { plotBox().focus(); });
      for (let i = 0; i < count(); i += 1) { allReached(`${i} focused`); fireEvent.keyDown(plotBox(), { key: 'ArrowDown' }); }
    });
  });

  /** A linear congruential sequence, so that each run draws the same graphs. */
  const random = (seed: number) => () => (seed = (seed * 48_271) % 2_147_483_647) / 2_147_483_647;
  it.each([0, 1, 2, 3])('where ribbons pass between the bars of random graphs (%s)', async group => {
    let [thin, seen] = [0, 0];
    for (let graph = group * 15 + 1; graph <= group * 15 + 15; graph += 1) {
      const next = random(graph * 7_919);
      const count = 5 + Math.floor(next() * 4);
      const totals = Array.from({ length: count }, (_, from) => Array.from({ length: count - from - 1 }, (_, i) => ({ from: `i${from}`, to: `i${from + i + 1}`, value: Math.ceil(10 ** (next() * 6)) }))).flat().filter(() => next() < 0.6);
      await mount(550, 80 + Math.floor(next() * 80), { kind: 'sankey', minShare: 0, maxItemsPerStep: 12, items: stations.slice(0, count), totals });
      const { bars, reads } = engine(plot.option, { mouse: true });
      const { tooltip, series: [{ data: nodes, height }] } = plot.option as unknown as { tooltip: { formatter: (params: object) => string }; series: [{ data: { value: number; depth: number }[]; height: number }] };
      const fullest = Math.max(...nodes.map(({ depth }) => nodes.filter(other => other.depth === depth).reduce((sum, { value }) => sum + value, 0)));
      const own = document.createElement('div');
      bars.forEach((bar, dataIndex) => {
        if (bars.some(other => other !== bar && Math.abs(other.x - bar.x) < 1 && Math.abs(other.y - bar.y) < 1)) return;
        own.innerHTML = tooltip.formatter({ componentType: 'series', dataType: 'node', dataIndex });
        // Its own pixel lies on the bar or, for a thin one, in the area of 16px around it.
        expect(Array.from({ length: 19 }, (_, i) => Math.round(bar.y) + (i % 2 ? -1 : 1) * Math.ceil(i / 2)).some(y => reads(Math.round(bar.x), y) === own.textContent), `graph ${graph}: ${own.textContent}`).toBe(true);
        seen += 1;
        if (bar.value * height / fullest < 1) thin += 1;
      });
      cleanup();
      for (const { chart, root } of drawn.splice(0)) { chart.dispose(); root.remove(); }
    }
    expect(seen).toBeGreaterThan(60);
    expect(thin).toBeGreaterThan(5);
  });

  it('with a split item selected as a whole', async () => {
    await mount(550, 70, parts);
    const { name } = (plot.option as unknown as { graphic: { id: string; name: string }[] }).graphic.find(({ id }) => id.startsWith('name-'))!;
    act(() => { plot.onEvents?.click?.({ componentType: 'graphic', name }, {} as never); });
    allReached('split item selected');
  });

  it('with each flow selected', async () => {
    await mount(550, 70, flows);
    for (let i = 0; i < values.length; i += 1) { click('edge', i); allReached(`flow ${i} selected`); click('edge', i); }
  });

  it('outlines a bar and a flow in the place, colour and strength of the mark itself', async () => {
    await mount(550, 230, { ...flows, paths: flows.paths!.slice(0, 5).map(path => ({ ...path, value: 10 })) });
    type Mark = { type: string; silent: boolean; shape: object; style: { stroke?: string; lineWidth: number; opacity: number; fill?: string }; z2: number; parent?: { parent?: { silent: boolean } } };
    for (const [kind, colour] of [['node', 'selected'], ['edge', 'selected'], ['node', 'focused']] as const) {
      if (colour === 'focused') act(() => { plotBox().focus(); }); else click(kind, 0);
      engine(plot.option, { mouse: true });
      const marks = (drawn.at(-1)!.chart.getZr().storage as unknown as { getDisplayList: (update: boolean) => Mark[] }).getDisplayList(true);
      const ringed = marks.filter(({ style }) => style.stroke && style.lineWidth === 1.5);
      expect(ringed, `${kind} ${colour}`).toHaveLength(1);
      const [ring] = ringed;
      const [mark] = marks.filter(other => other !== ring && other.style.fill !== 'transparent' && JSON.stringify(other.shape) === JSON.stringify(ring!.shape));
      expect(mark, `${kind} ${colour}: the mark under its outline`).toBeDefined();
      expect({ z2: ring!.z2, opacity: ring!.style.opacity }).toEqual({ z2: mark!.z2, opacity: mark!.style.opacity });
      expect(marks.indexOf(ring!)).toBeGreaterThan(marks.indexOf(mark!));
      if (colour === 'selected') click(kind, 0);
    }
  });
});

describe('the room a Sankey gives its text', () => {
  const ones = '1'.repeat(31);
  const line = 'production processing line for wafers '.repeat(3);
  /** Two of these start and end the same at every width used here. */
  const twin = (side: string) => `${line}${side} ${line}`;
  const scrolls = () => plotBox().querySelectorAll('[data-column-stop]').length > 0;

  it('writes a small name that fits where a larger one beside it cannot be written', async () => {
    const names = ['First label', twin('north'), ...Array.from({ length: 13 }, (_, i) => `S${i}`), twin('south')];
    await mount(550, 80, { kind: 'sankey', minShare: 0, maxItemsPerStep: 16, items: names.map((label, i) => ({ id: `i${i}`, label })), paths: names.map((_, i) => ({ steps: [`i${i}`], value: i === 1 ? 4 : i === 15 ? 3 : 1 })) });
    const { bars } = engine();
    expect([bars[1]!.label, bars[15]!.label]).toEqual([undefined, undefined]);
    expect(bars[0]!.label?.text).toContain('First label  1 건');
    const kept = bars.filter(({ label }) => label);
    kept.slice(1).forEach(({ y }, i) => { expect(y - kept[i]!.y).toBeGreaterThanOrEqual(15 - 1e-6); });
  });

  it('asks for no width for the value of an item whose name cannot be written', async () => {
    const spec: SankeySpec = { kind: 'sankey', minShare: 0, items: labelled({ a: twin('north'), b: twin('south'), c: 'Cut', d: 'Dry', e: 'End' }), valueFormat: value => value > 5 ? '1'.repeat(20) : `${value}`,
      paths: [{ steps: ['a'], value: 9 }, { steps: ['b'], value: 8 }, { steps: ['c', 'd', 'e'], value: 1 }] };
    await mount(340, 230, spec);
    const { bars } = engine();
    expect(bars.map(({ label }) => label?.text.split(' 건')[0])).toEqual([undefined, undefined, 'Cut  1', 'Dry  1', 'End  1']);
    expect(scrolls()).toBe(false);
  });

  it('shows a long value in the last column where its equal share holds it', async () => {
    await mount(600, 230, { kind: 'sankey', items: labelled({ a: 'ABC', b: 'DEF' }), paths: [{ steps: ['a', 'b'], value: 1 }], valueFormat: () => ones });
    const { bars, width } = engine();
    expect(bars.map(({ label }) => label?.text)).toEqual([expect.stringContaining(`ABC  ${ones} 건`), expect.stringContaining(`DEF  ${ones} 건`)]);
    expect(bars[0]!.label!.right).toBeLessThanOrEqual(bars[1]!.x - 6);
    expect(bars[1]!.label!.right).toBeLessThanOrEqual(width - 8 + 1e-6);
  });

  it('gives the room a short last label does not need to the ribbons, and keeps the step name over it whole', async () => {
    await mount(550, 230, { kind: 'sankey', items: labelled({ a: 'A', b: 'B' }), paths: [{ steps: ['a', 'b'], value: 1 }] });
    expect(engine().bars[1]!.label!.right).toBeCloseTo(550 - 8);
    cleanup();
    const step = 10_000_000_000;
    await mount(550, 230, { kind: 'sankey', items: labelled({ a: 'A', b: 'B' }), totals: [{ from: 'a', to: 'b', step, value: 1 }] });
    const { headings } = engine();
    expect(headings.at(-1)!.text).toBe(`${step + 1}단계`);
    expect(headings.at(-1)!.right).toBeLessThanOrEqual(550 - 8 + 1e-6);
  });

  it('does not scroll for a value that is drawn neither way', async () => {
    await mount(340, 230, { kind: 'sankey', minShare: 0, items: labelled({ a: 'ABC', b: 'DEF', c: 'XYZ' }), valueFormat: value => value === 2 ? '1'.repeat(100) : `${value}`, paths: [{ steps: ['a', 'b'], value: 1 }, { steps: ['c'], value: 2 }] });
    const { bars, width } = engine();
    expect(bars.map(({ label }) => label?.text)).toEqual([expect.stringMatching(/^ABC  1 건/), 'XYZ', expect.stringMatching(/^DEF  1 건/)]);
    expect([width, scrolls()]).toEqual([340, false]);
  });

  it('shortens the last label before it scrolls', async () => {
    // «Alp…», the gap and the 151px value take 193px. The last label, 179px whole, leaves them 174 of the 400, and more once it is short.
    await mount(400, 230, { kind: 'sankey', items: labelled({ a: 'Alphabet line', b: 'Outbound packaging 1', c: 'End' }), paths: [{ steps: ['a', 'b'], value: 1 }, { steps: ['a', 'c'], value: 1 }], valueFormat: value => value === 2 ? '1'.repeat(19) : `${value}` });
    const { bars, width } = engine();
    expect([width, scrolls()]).toEqual([400, false]);
    expect(bars.map(({ label }) => label?.text)).toEqual([expect.stringContaining(`${'1'.repeat(19)} 건`), expect.stringMatching(/^Out.*…  1 건$/), expect.stringMatching(/^End  1 건/)]);
    expect(bars[0]!.label!.right).toBeLessThanOrEqual(bars[1]!.x - 6);
  });

  it('scrolls for a value that only the wider columns of a scrolled plot hold', async () => {
    const spec = (digits: number): SankeySpec => ({ kind: 'sankey', items: labelled({ a: 'Foundry line', b: 'Packing line' }), paths: [{ steps: ['a', 'b'], value: 1 }], valueFormat: () => '1'.repeat(digits) });
    // «Fou…», the gap, the digits and the unit take 60 + 7 a digit; half the plot leaves 140, and one column at a time 306.
    await mount(340, 230, spec(11));
    expect([engine().bars.every(({ label }) => label!.text.includes('1'.repeat(11))), scrolls()]).toEqual([true, false]);
    cleanup();
    await mount(340, 230, spec(12));
    expect([engine().bars.every(({ label }) => label!.text.includes('1'.repeat(12))), scrolls()]).toEqual([true, true]);
  });

  // Four times 12 + 6 + «Rec…  22,221 건» 102 + 4, the last column without the 4, and the padding of a full card on both sides.
  it.each([['fit', 648, false], ['do not fit', 647, true]] as const)('scrolls five steps only where they %s', async (_, width, scrolled) => {
    await mount(width, 400, { ...split, paths: split.paths!.slice(0, 2) }, '건', chart => chart, 'full');
    const { bars, starts, width: canvas } = engine();
    expect(scrolls()).toBe(scrolled);
    expect(canvas > width).toBe(scrolled);
    for (const { x, value, label } of bars) {
      expect(label?.text).toContain(`${value.toLocaleString('en-US')} 건`);
      expect(label!.right).toBeLessThanOrEqual((starts.find(start => start > x) ?? canvas - 16) + 1e-6);
    }
  });
});

describe('the work of a resize', () => {
  it('grows with the items and not with their square', async () => {
    const visits = async (count: number) => {
      // So high that every name is drawn.
      await mount(550, 12_000, { kind: 'sankey', minShare: 0, maxItemsPerStep: count, items: Array.from({ length: count }, (_, i) => ({ id: `i${i}`, label: `Rework station number ${i + 1}` })), paths: Array.from({ length: count }, (_, i) => ({ steps: [`i${i}`], value: 1 })) });
      let seen = 0;
      const lists = (['filter', 'some', 'find', 'includes', 'map', 'flatMap'] as const).map(method => {
        const original = Array.prototype[method] as (...args: unknown[]) => unknown;
        return vi.spyOn(Array.prototype, method as 'map').mockImplementation(function (this: unknown[], ...args: unknown[]) { seen += this.length; return original.apply(this, args) as never; });
      });
      const { startsWith } = String.prototype;
      const starts = vi.spyOn(String.prototype, 'startsWith').mockImplementation(function (this: string, ...args) { seen += 1; return startsWith.apply(this, args); });
      resize(551, 12_000);
      for (const spy of [...lists, starts]) spy.mockRestore();
      cleanup();
      return seen;
    };
    const [few, more, most] = [await visits(150), await visits(300), await visits(600)];
    expect(few).toBeGreaterThan(150);
    expect(more / few, `${few}, ${more}, ${most}`).toBeLessThan(2.6);
    expect(most / more, `${few}, ${more}, ${most}`).toBeLessThan(2.6);
  });

  it('keeps the pointer areas and measures no text where only what is lit changes', async () => {
    await mount(550, 70, { kind: 'sankey', minShare: 0, items: Array.from({ length: 8 }, (_, i) => ({ id: `i${i}`, label: `Station ${i}` })), paths: Array.from({ length: 8 }, (_, i) => ({ steps: [`i${i}`], value: 1 })) });
    const areas = () => (plot.option as unknown as { graphic: { id: string; shape: object }[] }).graphic.filter(({ id }) => id.startsWith('area-')).map(({ shape }) => shape);
    const [before, option] = [areas(), plot.option];
    expect(before).toHaveLength(8);
    measured = 0;
    act(() => { plot.onEvents?.click?.({ componentType: 'series', dataType: 'node', dataIndex: 3 }, {} as never); });
    expect(plot.option).not.toBe(option);
    expect(areas().every((shape, i) => shape === before[i])).toBe(true);
    expect(measured).toBe(0);
  });
});

describe('the work of a pointer redraw beside a pinned item', () => {
  type Shape = { style: { stroke?: string; lineWidth: number }; shape: { y: number; height: number } };
  const shapes = (chart: echarts.ECharts) => (chart.getZr().storage as unknown as { getDisplayList: (update: boolean) => Shape[] }).getDisplayList(true);
  const ringed = (chart: echarts.ECharts) => shapes(chart).filter(({ style }) => style.stroke && style.lineWidth === 1.5);
  type Laid = { setLayout: (layout: object, merge?: boolean) => void };
  /** How often the engine lays each bar out while `redraw` runs: a layout starts with the value of every node. */
  const layouts = (chart: echarts.ECharts, redraw: () => void) => {
    const node = (chart as unknown as { getModel: () => { getSeries: () => [{ getGraph: () => { nodes: Laid[] } }] } }).getModel().getSeries()[0].getGraph().nodes[0]!;
    const spy = vi.spyOn(Object.getPrototypeOf(node) as Laid, 'setLayout');
    redraw();
    const laid = spy.mock.calls.filter(([layout]) => 'value' in layout).length;
    spy.mockRestore();
    return laid / (plot.option as unknown as { series: [{ data: unknown[] }] }).series[0].data.length;
  };
  const fire = (event: string, dataType: 'node' | 'edge', dataIndex: number) => { act(() => { plot.onEvents?.[event]?.({ componentType: 'series', dataType, dataIndex }, {} as never); }); };

  it.each(['node', 'edge'] as const)('lays out one Sankey, adds one outline and keeps its shape (%s)', async kind => {
    const count = 30;
    await mount(550, 700, { kind: 'sankey', minShare: 0, maxItemsPerStep: count * 2, items: Array.from({ length: count * 2 }, (_, i) => ({ id: `i${i}`, label: `S${i}` })), paths: Array.from({ length: count }, (_, i) => ({ steps: [`i${i}`, `i${count + i}`], value: 1 })) });
    engine();
    const { chart } = drawn.at(-1)!;
    const rest = shapes(chart).length;
    fire('click', kind, 0);
    fire('mouseover', 'node', 3);
    chart.setOption(plot.option, true);
    const [ring, ...more] = ringed(chart);
    expect([ring !== undefined, more.length]).toEqual([true, 0]);
    for (const [event, index] of [['mouseout', 3], ['mouseover', 5], ['mouseout', 5], ['mouseover', 3]] as const) {
      const last = plot.option;
      fire(event, 'node', index);
      expect(plot.option).not.toBe(last);
      expect([layouts(chart, () => { chart.setOption(plot.option, true); }), shapes(chart).length]).toEqual([1, rest + 1]);
      expect(ringed(chart)[0]).toBe(ring);
    }
    fire('click', kind, 0);
    chart.setOption(plot.option, true);
    expect([ringed(chart).length, shapes(chart).length]).toEqual([0, rest]);
  });

  it('moves the outline with its mark, and leaves none where the mark is gone', async () => {
    await mount(550, 230, { kind: 'sankey', minShare: 0, items: labelled({ a: 'Aaa', b: 'Bbb', c: 'Ccc' }), paths: [{ steps: ['a', 'c'], value: 3 }, { steps: ['b', 'c'], value: 1 }] });
    engine();
    const { chart } = drawn.at(-1)!;
    const top = () => { const { height, data } = (plot.option as unknown as { series: [{ height: number; data: { localY: number }[] }] }).series[0]; return data[1]!.localY * height; };
    fire('click', 'node', 1);
    chart.setOption(plot.option, true);
    const { y, height } = { ...ringed(chart)[0]!.shape };
    expect(y).toBeCloseTo(top());
    resize(550, 400);
    chart.setOption(plot.option, true);
    expect(ringed(chart)[0]!.shape.y).toBeCloseTo(top());
    expect(ringed(chart)[0]!.shape.height).toBeGreaterThan(height);
    chart.setOption({ series: [] }, { replaceMerge: ['series'] });
    expect(ringed(chart)).toEqual([]);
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

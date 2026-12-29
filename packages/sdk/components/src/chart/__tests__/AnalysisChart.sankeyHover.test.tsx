import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { Profiler } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import * as echarts from 'echarts/core';
import { SVGRenderer } from 'echarts/renderers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { AnalysisChart } from '../AnalysisChart';
import type { SankeySpec } from '../sankeySpec';

echarts.use([SVGRenderer]);

// The real engine, pointer handler included: which event it sends on the way back is what these tests are about.
// ECharts registers no pointer listeners in a Node process (zrender `env.node`), so the flag is off while a chart is mounted.
const require = createRequire(import.meta.url);
const env = (await import(pathToFileURL(require.resolve('zrender/lib/core/env.js', { paths: [require.resolve('echarts')] })).href)).default as { node: boolean };

type Series = { left: number; top: number; width: number; height: number; nodeWidth: number; data: { localX: number; localY: number; label: { formatter: string } }[]; links: { value: number; lineStyle: { opacity: number } }[] };
const state = vi.hoisted(() => ({ charts: [] as unknown[], drawn: [] as unknown[], painted: 0, tip: false }));
vi.mock('echarts/core', async importOriginal => {
  const actual = await importOriginal<typeof import('echarts/core')>();
  return {
    ...actual,
    init: (el: HTMLElement | null, theme?: string | object | null) => {
      const instance = actual.init(el, theme, { renderer: 'svg', width: 900, height: 420, useCoarsePointer: false });
      const setOption = instance.setOption.bind(instance);
      instance.setOption = ((option: { series?: Partial<Series>[] }, mode?: object) => {
        if (option.series?.[0]?.data?.length) state.drawn.push(option.series[0]);
        return setOption(option as never, mode);
      }) as typeof instance.setOption;
      // Registered before the chart's own listener, so a timer started after this count runs after the one the chart starts.
      instance.on('rendered', () => { state.painted += 1; });
      // ECharts closes the box a moment after `hidetip`, so its text alone does not say that it is open.
      instance.on('showtip', () => { state.tip = true; });
      instance.on('hidetip', () => { state.tip = false; });
      state.charts.push(instance);
      return instance;
    },
  };
});

let node: boolean;
beforeEach(() => {
  node = env.node; env.node = false; state.charts.length = 0; state.drawn.length = 0; state.painted = 0; state.tip = false;
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});
afterEach(() => { cleanup(); env.node = node; vi.restoreAllMocks(); });

const branches = (first: number, second: number) => [{ steps: ['a', 'hub', 'out'], value: first }, { steps: ['b', 'hub', 'out'], value: second }];
const spec: SankeySpec = {
  kind: 'sankey',
  items: [{ id: 'a', label: '가람' }, { id: 'b', label: '나루' }, { id: 'hub', label: '허브' }, { id: 'out', label: '출하' }],
  paths: branches(180, 95),
};
const series = () => state.drawn.at(-1) as Series;
const lit = () => series().links.filter(link => link.lineStyle.opacity > 0.4).map(link => link.value);

const chart = () => state.charts.at(-1) as echarts.ECharts;
const tooltip = () => state.tip ? document.querySelector('[data-chart-tooltip]')?.textContent : 'closed';

/** Runs a step. When it draws, waits for the engine to paint that drawing and for the timer the chart starts on that paint. */
async function settled(step: () => void) {
  const [drawings, paints] = [state.drawn.length, state.painted];
  act(step);
  if (state.drawn.length === drawings) return;
  await waitFor(() => { expect(state.painted).toBeGreaterThan(paints); });
  await act(async () => { await new Promise(resolve => { setTimeout(resolve); }); });
}

async function mount(patch: Partial<SankeySpec> = {}) {
  const renders = vi.fn();
  const view = (next: Partial<SankeySpec>) => <I18nProvider><Profiler id="chart" onRender={renders}><AnalysisChart chartId="flow" title="흐름" unit="건" spec={{ ...spec, ...next } as SankeySpec} /></Profiler></I18nProvider>;
  const { rerender } = render(view(patch));
  await screen.findByRole('img');
  await waitFor(() => { expect(state.painted).toBeGreaterThan(0); });
  const send = (type: 'mousemove' | 'mouseout', x: number, y: number) =>
    settled(() => { chart().getZr().handler.dispatch(type, { zrX: x, zrY: y, offsetX: x, offsetY: y } as never); });
  /** A point `down` pixels below the top of a node. */
  const inside = (label: string, down: number): [number, number] => {
    const { left, top, width, height, nodeWidth, data } = series();
    const own = data.find(({ label: { formatter } }) => formatter.includes(label));
    if (!own) throw new Error(`no node «${label}»`);
    return [left + own.localX * width + nodeWidth / 2, top + own.localY * height + down];
  };
  return {
    renders, inside,
    move: (label: string, down = 8) => send('mousemove', ...inside(label, down)),
    moveTo: (x: number, y: number) => send('mousemove', x, y),
    leave: () => send('mouseout', -1, -1),
    refresh: (first: number, second: number) => settled(() => { rerender(view({ ...patch, paths: branches(first, second) } as Partial<SankeySpec>)); }),
    empty: () => { rerender(view({ paths: [] } as Partial<SankeySpec>)); },
  };
}

it('lights the flow again when the pointer leaves the chart from a node and returns to it', async () => {
  const pointer = await mount();
  for (let i = 0; i < 3; i += 1) {
    await pointer.move('나루');
    expect(lit(), `entry ${i + 1}`).toEqual([95, 95]);
    await pointer.leave();
    expect(lit(), `exit ${i + 1}`).toEqual([]);
  }
});

it('lights the other flow when the pointer goes from one node to the next', async () => {
  const pointer = await mount();
  await pointer.move('나루');
  await pointer.move('가람');
  expect(lit()).toEqual([180, 180]);
});

it('renders and draws nothing again while the pointer moves inside one node', async () => {
  const pointer = await mount();
  await pointer.move('나루');
  const drawings = state.drawn.length;
  pointer.renders.mockClear();
  for (const down of [10, 12, 14, 16]) await pointer.move('나루', down);
  expect(pointer.renders).not.toHaveBeenCalled();
  expect(state.drawn).toHaveLength(drawings);
});

it('leaves the flow the keyboard reached lit while the pointer moves inside the node it was on', async () => {
  const pointer = await mount();
  await pointer.move('나루');
  const plot = screen.getByRole('group', { name: /방향키/ });
  act(() => { plot.focus(); });
  fireEvent.keyDown(plot, { key: 'Home' });
  expect(lit()).toEqual([180, 180]);
  await pointer.move('나루', 12);
  expect(lit()).toEqual([180, 180]);
});

it('waits for the pointer itself to move when a redraw puts another node under it', async () => {
  const pointer = await mount({ maxSteps: 2 });
  await pointer.move('이후');
  const plot = screen.getByRole('group', { name: /방향키/ });
  act(() => { plot.focus(); });
  fireEvent.keyDown(plot, { key: 'End' });
  await settled(() => { fireEvent.keyDown(plot, { key: 'Enter' }); });
  // «출하» now stands where «이후» did.
  expect(lit()).toEqual([]);
  await pointer.move('출하', 12);
  expect(lit()).toEqual([180, 275, 95]);
});

describe('a refresh under a resting pointer', () => {
  it('reopens the tooltip where the pointer is now, not where it entered the node', async () => {
    const pointer = await mount();
    await pointer.move('나루');
    expect(tooltip()).toContain('95 건');
    await pointer.move('나루', 84);
    await pointer.refresh(240, 35);
    expect(tooltip()).toContain('나루');
    expect(tooltip()).toContain('35 건');
  });

  it('keeps the flow lit that the pointer lit', async () => {
    const pointer = await mount();
    await pointer.move('나루');
    await pointer.move('나루', 84);
    await pointer.refresh(240, 35);
    expect(lit()).toEqual([35, 35]);
  });

  it('puts the flow out when its node moved away and the pointer moves where nothing is', async () => {
    const pointer = await mount();
    const [x, y] = pointer.inside('나루', 8);
    await pointer.moveTo(x, y);
    await pointer.refresh(193, 82);
    expect(chart().getZr().handler.findHover(x, y).target, 'the gap between the two nodes').toBeUndefined();
    expect(lit()).toEqual([82, 82]);
    await pointer.moveTo(x, y + 1);
    expect(lit()).toEqual([]);
  });

  it('forgets the pointer with the plot: rows that come back are unlit until it moves', async () => {
    const pointer = await mount();
    await pointer.move('나루');
    pointer.empty();
    expect(screen.queryByRole('img')).toBeNull();
    const paints = state.painted;
    await pointer.refresh(180, 95);
    await waitFor(() => { expect(state.painted).toBeGreaterThan(paints); });
    expect(state.charts).toHaveLength(2);
    expect(lit()).toEqual([]);
    await pointer.move('나루');
    expect(lit()).toEqual([95, 95]);
  });
});

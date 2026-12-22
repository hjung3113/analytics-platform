import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { Profiler } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import * as echarts from 'echarts/core';
import { SVGRenderer } from 'echarts/renderers';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { AnalysisChart } from '../AnalysisChart';
import type { SankeySpec } from '../sankeySpec';

echarts.use([SVGRenderer]);

// The real engine, pointer handler included: which event it sends on the way back is what these tests are about.
// ECharts registers no pointer listeners in a Node process (zrender `env.node`), so the flag is off while a chart is mounted.
const require = createRequire(import.meta.url);
const env = (await import(pathToFileURL(require.resolve('zrender/lib/core/env.js', { paths: [require.resolve('echarts')] })).href)).default as { node: boolean };

type Series = { left: number; top: number; width: number; height: number; nodeWidth: number; data: { localX: number; localY: number; label: { formatter: string } }[]; links: { value: number; lineStyle: { opacity: number } }[] };
const state = vi.hoisted(() => ({ charts: [] as unknown[], drawn: [] as unknown[] }));
vi.mock('echarts/core', async importOriginal => {
  const actual = await importOriginal<typeof import('echarts/core')>();
  return {
    ...actual,
    init: (el: HTMLElement | null, theme?: string | object | null) => {
      const instance = actual.init(el, theme, { renderer: 'svg', width: 900, height: 420 });
      const setOption = instance.setOption.bind(instance);
      instance.setOption = ((option: { series?: Partial<Series>[] }, mode?: object) => {
        if (option.series?.[0]?.data?.length) state.drawn.push(option.series[0]);
        return setOption(option as never, mode);
      }) as typeof instance.setOption;
      state.charts.push(instance);
      return instance;
    },
  };
});

let node: boolean;
beforeEach(() => {
  node = env.node; env.node = false; state.charts.length = 0; state.drawn.length = 0;
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});
afterEach(() => { cleanup(); env.node = node; vi.restoreAllMocks(); });

const spec: SankeySpec = {
  kind: 'sankey',
  items: [{ id: 'a', label: '가람' }, { id: 'b', label: '나루' }, { id: 'hub', label: '허브' }, { id: 'out', label: '출하' }],
  paths: [{ steps: ['a', 'hub', 'out'], value: 180 }, { steps: ['b', 'hub', 'out'], value: 95 }],
};
const series = () => state.drawn.at(-1) as Series;
const lit = () => series().links.filter(link => link.lineStyle.opacity > 0.4).map(link => link.value);

async function mount(patch: Partial<SankeySpec> = {}) {
  const renders = vi.fn();
  render(<I18nProvider><Profiler id="chart" onRender={renders}><AnalysisChart chartId="flow" title="흐름" unit="건" spec={{ ...spec, ...patch } as SankeySpec} /></Profiler></I18nProvider>);
  await screen.findByRole('img');
  await waitFor(() => { expect(state.drawn.length).toBeGreaterThan(0); });
  const zr = (state.charts[0] as echarts.ECharts).getZr();
  const send = async (type: 'mousemove' | 'mouseout', x: number, y: number) => {
    act(() => { zr.handler.dispatch(type, { zrX: x, zrY: y, offsetX: x, offsetY: y } as never); });
    // The redraw, and the timer that repeats the pointer's place after it.
    await act(async () => { await new Promise(resolve => { setTimeout(resolve, 30); }); });
  };
  /** A point `down` pixels below the top of a node. */
  const inside = (label: string, down: number): [number, number] => {
    const { left, top, width, height, nodeWidth, data } = series();
    const own = data.find(({ label: { formatter } }) => formatter.includes(label));
    if (!own) throw new Error(`no node «${label}»`);
    return [left + own.localX * width + nodeWidth / 2, top + own.localY * height + down];
  };
  return {
    renders,
    move: (label: string, down = 8) => send('mousemove', ...inside(label, down)),
    leave: () => send('mouseout', -1, -1),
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
  fireEvent.keyDown(plot, { key: 'Enter' });
  await act(async () => { await new Promise(resolve => { setTimeout(resolve, 30); }); });
  // «출하» now stands where «이후» did.
  expect(lit()).toEqual([]);
  await pointer.move('출하', 12);
  expect(lit()).toEqual([180, 275, 95]);
});

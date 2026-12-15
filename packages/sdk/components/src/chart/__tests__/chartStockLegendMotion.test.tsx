import { act, cleanup, render } from '@testing-library/react';
import { LegendComponent } from 'echarts/components';
import * as echarts from 'echarts/core';
import type { SeriesModel } from 'echarts/core';
import { SVGRenderer } from 'echarts/renderers';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { applyMotionPreference } from '@ap/ui';
import EChartImpl from '../EChartImpl';

// A raw consumer can register native Legend. The SDK's Frame legend has its own real-engine fixture.
echarts.use([LegendComponent, SVGRenderer]);
const WIDTH = 640;
const HEIGHT = 360;
vi.mock('echarts/core', async importOriginal => {
  const actual = await importOriginal<typeof import('echarts/core')>();
  return {
    ...actual,
    init: (element: HTMLElement, theme: string | object | null) =>
      actual.init(element, theme, { renderer: 'svg', width: WIDTH, height: HEIGHT }),
  };
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    measureText: (value: string) => ({ width: value.length * 7 }),
  } as CanvasRenderingContext2D);
  applyMotionPreference('on');
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.documentElement.removeAttribute('data-motion');
});

const FIRST = ['a', 'b', 'c'];
const CHANGED = ['a', 'd'];
const DURATION = 400;
const frame = () => act(async () => { await new Promise(requestAnimationFrame); });

it.each(['bar', 'scatter', 'pie', 'pie datum'] as const)(
  'immediately hides a native legend %s target and shows only current marks after a data update',
  async kind => {
    const type = kind === 'pie datum' ? 'pie' : kind;
    const target = kind === 'pie datum' ? 'b' : 'Series';
    const droppedIndex = FIRST.indexOf('b');
    const tree = (names: string[]) => <EChartImpl ariaLabel="Legend" markContinuity option={{
      legend: { data: [target] },
      xAxis: type === 'scatter' ? { type: 'value' } : { type: 'category', data: names },
      yAxis: { type: 'value' },
      dataZoom: [],
      series: [{
        id: 's', name: 'Series', type, animationDurationUpdate: DURATION,
        data: names.map((name, index) => ({ name, value: type === 'scatter' ? [index + 1, index + 2] : index + 2 })),
      }],
    }} />;
    const view = render(tree(FIRST));
    const chart = echarts.getInstanceByDom(view.getByRole('img', { name: 'Legend' }))!;
    const data = () => (chart as unknown as { getModel(): { getSeriesByIndex(index: number): SeriesModel } })
      .getModel().getSeriesByIndex(0).getData();
    const mark = data().getItemGraphicEl(droppedIndex);
    const path = type === 'scatter' ? (mark as typeof mark & { getSymbolPath(): typeof mark }).getSymbolPath() : mark;
    const displayList = () => chart.getZr().storage.getDisplayList(true);
    expect(displayList().some(el => el === path)).toBe(true);

    chart.dispatchAction({ type: 'legendUnSelect', name: target });
    expect.soft(displayList().some(el => el === path)).toBe(false);
    view.rerender(tree(CHANGED));
    await frame();
    expect.soft(displayList().some(el => el === path)).toBe(false);

    chart.dispatchAction({ type: 'legendSelect', name: target });
    const current = data();
    expect(Array.from({ length: current.count() }, (_, index) => current.getName(index))).toEqual(CHANGED);
    for (let index = 0; index < current.count(); index++) {
      const el = current.getItemGraphicEl(index);
      const currentPath = type === 'scatter' ? (el as typeof el & { getSymbolPath(): typeof el }).getSymbolPath() : el;
      expect(displayList().some(item => item === currentPath)).toBe(true);
    }
    expect(displayList().some(el => el === path)).toBe(false);
  },
);

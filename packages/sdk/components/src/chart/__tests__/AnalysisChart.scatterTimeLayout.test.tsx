import { act, cleanup, render, waitFor } from '@testing-library/react';
import * as echarts from 'echarts/core';
import { ScatterChart } from 'echarts/charts';
import { BrushComponent, GridComponent, MarkAreaComponent, MarkLineComponent, ToolboxComponent, TooltipComponent } from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { AnalysisChart, type TimeScatterSpec } from '../AnalysisChart';
import { getChartFontGeneration } from '../chartTextMeasure';
import { scatterTimeAxis } from '../scatterTimeAxis';
import { TimelineViewStore, type TimelineView } from '../timeline/timelineView';

// Own file: `setPlatformAPI` replaces zrender's measurer for the whole module and cannot be undone.
echarts.use([ScatterChart, BrushComponent, GridComponent, MarkAreaComponent, MarkLineComponent, ToolboxComponent, TooltipComponent, SVGRenderer]);
await import('../EChartImpl');

const state = vi.hoisted(() => ({
  width: 800,
  height: 240,
  instances: [] as { dom: HTMLElement; instance: echarts.ECharts; options: Record<string, unknown>[] }[],
}));

vi.mock('echarts/core', async importOriginal => {
  const actual = await importOriginal<typeof import('echarts/core')>();
  return {
    ...actual,
    init: vi.fn((el: HTMLElement | null, theme?: string | object | null, opts?: { width?: number; height?: number }) => {
      const instance = actual.init(el, theme, { renderer: 'svg', width: opts?.width ?? state.width, height: opts?.height ?? state.height });
      const record = { dom: el!, instance, options: [] as Record<string, unknown>[] };
      state.instances.push(record);
      const setOption = instance.setOption.bind(instance);
      instance.setOption = ((option: Parameters<typeof setOption>[0], opts?: Parameters<typeof setOption>[1]) => {
        record.options.push(option as unknown as Record<string, unknown>);
        return setOption(option, opts);
      }) as typeof instance.setOption;
      return instance;
    }),
  };
});

/** Per-font-generation character width in px, or a fixed width when `fixedCharWidth` is set. */
const genWidths = new Map<number, number>();
let fixedCharWidth: number | null = null;
echarts.setPlatformAPI({
  measureText: (text: string, font = '12px') => {
    if (fixedCharWidth !== null) return { width: [...text].length * fixedCharWidth };
    const gen = Number(/font-generation-(\d+)/.exec(font)?.[1] ?? 0);
    return { width: [...text].length * (genWidths.get(gen) ?? 6) };
  },
});

class StillObserver { observe() {} unobserve() {} disconnect() {} }

const T0 = Date.UTC(2026, 11, 28, 0, 0, 0);
const HOUR = 3_600_000;
const points = [
  { id: 'p0', x: T0, y: 10, group: 'g1', label: 'First' },
  { id: 'p1', x: T0 + 2 * HOUR, y: 50, group: 'g1', label: 'Middle' },
  { id: 'p2', x: T0 + 6 * HOUR, y: 200, group: 'g2', label: 'Last' },
];
const groups = [{ id: 'g1', label: 'Group A' }, { id: 'g2', label: 'Group B' }];

function makeSpec(timeView?: TimelineView, more: Partial<TimeScatterSpec> = {}): TimeScatterSpec {
  return { kind: 'scatter', xType: 'time', xLabel: 'Time', yLabel: 'Value', points, groups, timeView, ...more };
}

function liveGrid(instance: echarts.ECharts) {
  const model = (instance as unknown as {
    getModel: () => { getComponent: (name: string) => { coordinateSystem: { getRect: () => { x: number; y: number; width: number; height: number } } } };
  }).getModel();
  return model.getComponent('grid').coordinateSystem.getRect();
}

function liveAxisTicks(instance: echarts.ECharts): number[] {
  const model = (instance as unknown as {
    getModel: () => { getComponent: (name: string) => { option: { axisLabel?: { customValues?: number[] } } } };
  }).getModel();
  return model.getComponent('xAxis').option.axisLabel?.customValues ?? [];
}

const waitSettle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 200)); });

beforeEach(() => {
  state.width = 800;
  state.height = 240;
  state.instances = [];
  fixedCharWidth = null;
  vi.stubGlobal('ResizeObserver', StillObserver);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('re-measures margins on late font after timeView is removed, matching a scatter that never had one (C4)', async () => {
  const originalFonts = Object.getOwnPropertyDescriptor(document, 'fonts');
  const faces: { status: string }[] = [];
  const fonts = Object.assign(new EventTarget(), {
    status: 'loaded',
    ready: Promise.resolve(),
    forEach: (visit: (face: { status: string }) => void) => faces.forEach(visit),
  });
  Object.defineProperty(document, 'fonts', { configurable: true, value: fonts });
  try {
    const plainSpec = (timeView?: TimelineView) => makeSpec(timeView, {
      xLabel: '',
      yLabel: '',
      points: points.map((p, i) => ({ ...p, y: (i + 1) * 100_000 })),
    });
    const view = new TimelineViewStore({ time: [T0, T0 + 6 * HOUR] });
    const renderBoth = (followed?: TimelineView) => (
      <I18nProvider>
        <AnalysisChart chartId="tv-c4-plain" title="Plain" unit="" spec={plainSpec(undefined)} />
        <AnalysisChart chartId="tv-c4-dropped" title="Dropped" unit="" spec={plainSpec(followed)} />
      </I18nProvider>
    );
    const app = render(renderBoth(view));
    await act(() => vi.dynamicImportSettled());
    await waitFor(() => { expect(state.instances).toHaveLength(2); });
    const plain = state.instances[0]!.instance;
    const dropped = state.instances[1]!.instance;

    app.rerender(renderBoth(undefined));
    const widthBefore = liveGrid(dropped).width;
    expect(widthBefore).toBeCloseTo(liveGrid(plain).width, 1);

    genWidths.set(getChartFontGeneration() + 1, 18);
    await act(async () => {
      faces.push({ status: 'loaded' });
      fonts.dispatchEvent(new Event('loadingdone'));
      await new Promise(resolve => setTimeout(resolve, 50));
      await new Promise(requestAnimationFrame);
    });
    const plainAfter = liveGrid(plain).width;
    const droppedAfter = liveGrid(dropped).width;
    expect(plainAfter).toBeLessThan(widthBefore - 20);
    expect(droppedAfter).toBeCloseTo(plainAfter, 1);
  } finally {
    if (originalFonts) Object.defineProperty(document, 'fonts', originalFonts);
    else Reflect.deleteProperty(document, 'fonts');
  }
});

it('never leaves more ticks than the final plot width takes across host widths and periods (C5)', async () => {
  fixedCharWidth = 10;
  const widePoints = points.map((p, i) => ({ ...p, y: i * 123_456_789_012 }));
  const mediumPoints = points.map((p, i) => ({ ...p, y: i * 100_000 }));
  const periods: readonly (readonly [number, number])[] = [
    [T0 + 20 * 60_000, T0 + 3 * HOUR],
    [T0 + 10_000, T0 + 40_000],
    [T0, T0 + 12 * HOUR],
  ];
  const widths = [376, 387, ...Array.from({ length: 20 }, (_, i) => 408 + i * 2), ...Array.from({ length: 25 }, (_, i) => 200 + i * 14)];
  const view = new TimelineViewStore({ time: periods[0] });
  const app = render(
    <I18nProvider>
      <AnalysisChart chartId="tv-c5" title="Runs" unit="ms" spec={makeSpec(view, { points: widePoints })} />
    </I18nProvider>,
  );
  await act(() => vi.dynamicImportSettled());
  await waitFor(() => { expect(state.instances).toHaveLength(1); });
  const { instance } = state.instances[0]!;

  const tooMany: string[] = [];
  const unjustifiedFewer: string[] = [];
  let fewerAfterFailedMore = 0;

  for (const dataPoints of [widePoints, mediumPoints]) {
    app.rerender(
      <I18nProvider>
        <AnalysisChart chartId="tv-c5" title="Runs" unit="ms" spec={makeSpec(view, { points: dataPoints })} />
      </I18nProvider>,
    );
    for (const period of periods) {
      act(() => { view.set({ time: period }); });
      await waitSettle();
      for (const width of widths) {
        act(() => { instance.resize({ width, height: 240 }); });
        const finalWidth = liveGrid(instance).width;
        const finalTicks = liveAxisTicks(instance);
        const wanted = scatterTimeAxis([], finalWidth, period).axisLabel?.customValues ?? [];
        if (finalTicks.length > wanted.length) {
          tooMany.push(`${width}px@${period[1] - period[0]}: got ${finalTicks.length} > wanted ${wanted.length} (plot ${finalWidth.toFixed(1)})`);
        } else if (finalTicks.length < wanted.length) {
          const probe = echarts.init(document.createElement('div'), undefined, { renderer: 'svg', width, height: 240 });
          try {
            const base = state.instances[0]!.options.at(-1)!;
            const wantedAxis = scatterTimeAxis([], finalWidth, period);
            probe.setOption({
              ...base,
              xAxis: {
                ...(base.xAxis as Record<string, unknown>),
                min: period[0],
                max: period[1],
                axisTick: wantedAxis.axisTick,
                axisLabel: { ...((base.xAxis as { axisLabel?: Record<string, unknown> }).axisLabel), fitTime: undefined, ...wantedAxis.axisLabel },
              },
            });
            const probeWidth = liveGrid(probe).width;
            const probeWanted = scatterTimeAxis([], probeWidth, period).axisLabel?.customValues ?? [];
            if (probeWanted.length >= wanted.length) {
              unjustifiedFewer.push(`${width}px@${period[1] - period[0]}: got ${finalTicks.length} < wanted ${wanted.length}, probeWidth=${probeWidth.toFixed(1)} still takes ${probeWanted.length}`);
            } else {
              fewerAfterFailedMore++;
            }
          } finally {
            probe.dispose();
          }
        }
      }
    }
  }
  expect(tooMany).toEqual([]);
  expect(unjustifiedFewer).toEqual([]);
  expect(fewerAfterFailedMore).toBeGreaterThan(0);
});

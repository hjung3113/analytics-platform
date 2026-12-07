import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import * as echarts from 'echarts/core';
import { SVGRenderer } from 'echarts/renderers';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { AnalysisChart, type ScatterSpec } from '../AnalysisChart';
import { scatterData } from '../analysisChartKinds';
import { DeclaredQueryPanelContext } from '../../workspace/panelContext';

// The chunk behind `EChart` is loaded with the file, outside any test's wait (#3597).
await import('../EChartImpl');

echarts.use([SVGRenderer]);

/**
 * The one mount that still suspends on the chunk (see `beforeEach`). React holds a suspended boundary 300 ms after its fallback shows, and that
 * wait stretched to 2.1 s beside another vitest run on the 16-core WSL2 host (#3597). Under 2× the slowest measured.
 */
const FIRST_CHART_MOUNT_WAIT = { timeout: 4000 } as const;
/** The warm-up mount's wait plus the test's own: the default 5 s was reached (5.4 s) beside another vitest run and a saturated CPU (#3597). */
const CHART_TEST_TIMEOUT = 10_000;

type ChartLike = {
  setOption: (option: object, opts?: unknown) => void;
  renderToSVGString: () => string;
  convertToPixel: (finder: string, value: number[]) => number[];
  getZr: () => { flush: () => void; handler: { dispatch: (name: string, event: object) => void } };
  dispose: () => void;
};

const require = createRequire(import.meta.url);
const env = (await import(pathToFileURL(require.resolve('zrender/lib/core/env.js', { paths: [require.resolve('echarts')] })).href)).default as { node: boolean };

const state = vi.hoisted(() => ({
  charts: [] as ChartLike[],
  setOptionCalls: 0,
}));

vi.mock('echarts/core', async importOriginal => {
  const actual = await importOriginal<typeof import('echarts/core')>();
  return {
    ...actual,
    init: vi.fn((el: HTMLElement | null, theme?: string | object | null) => {
      const instance = actual.init(el, theme, { renderer: 'svg', width: 640, height: 320 });
      const origSetOption = instance.setOption.bind(instance);
      instance.setOption = ((option: Parameters<typeof origSetOption>[0], opts?: Parameters<typeof origSetOption>[1]) => {
        state.setOptionCalls += 1;
        return origSetOption(option, opts);
      }) as typeof instance.setOption;
      state.charts.push(instance as unknown as ChartLike);
      return instance;
    }),
  };
});

const specOf = (header: string, firstGroup = 'EQ-0103'): ScatterSpec => ({
  kind: 'scatter',
  xLabel: '모듈',
  xUnit: 'unused',
  yLabel: '소요 시간',
  groups: [{ id: 'g', label: 'G' }],
  points: [
    { id: 'p1', category: 'c1', x: null, y: 4, group: 'g' },
    { id: 'p2', category: 'c2', x: null, y: 6, group: 'g' },
    { id: 'p3', category: 'c3', x: null, y: 8, group: 'g' },
  ],
  xCategories: {
    order: ['c1', 'c2', 'c3'],
    jitter: 0,
    groups: {
      header,
      byCategory: new Map([
        ['c1', { group: firstGroup, label: 'PM1' }],
        ['c2', { group: firstGroup, label: 'PM2' }],
        ['c3', { group: 'EQ-0104', label: 'PM1' }],
      ]),
    },
  },
});

const declared = (spec: ScatterSpec) => (
  <I18nProvider>
    <DeclaredQueryPanelContext.Provider value={{ trust: null, lang: 'ko' }}>
      <AnalysisChart chartId="scatter-groups" title="Scatter" unit="s" spec={spec} />
    </DeclaredQueryPanelContext.Provider>
  </I18nProvider>
);

const drawnTexts = (root: HTMLElement) =>
  [...root.querySelectorAll('svg text')].map(node => (node.textContent ?? '').trim());

const tooltipText = (plot: HTMLElement) => {
  const tip = plot.nextElementSibling?.lastElementChild as HTMLElement | undefined;
  if (!tip || tip.style.visibility === 'hidden' || tip.style.display === 'none') return '';
  return (tip.textContent ?? '').trim();
};

const hoverPoint = (chart: ChartLike, coord: number[]) => {
  const [x, y] = chart.convertToPixel('grid', coord);
  chart.getZr().handler.dispatch('mousemove', { zrX: x, zrY: y, offsetX: x, offsetY: y });
};

let prevNode = env.node;
let chartChunkMounted = false;

beforeEach(async () => {
  prevNode = env.node;
  env.node = false;
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  // The first chart mount of a file suspends on the chunk and waits out React's fallback throttle (300 ms): 0.75–2.1 s to the plot beside
  // another vitest run on this host, over Testing Library's 1 s default (#3597). Mount once here, so a test's own chart draws in its first commit.
  if (!chartChunkMounted) {
    render(declared(specOf('Rack')));
    await screen.findByRole('img', { name: 'Scatter' }, FIRST_CHART_MOUNT_WAIT);
    cleanup();
    chartChunkMounted = true;
  }
  state.charts = [];
  state.setOptionCalls = 0;
});

afterEach(() => {
  cleanup();
  env.node = prevNode;
  vi.restoreAllMocks();
});

describe('scatter category groups keep tooltips and labels current after renames (#3487)', () => {
  it('updates the held drawing, axis group label and hovered point tooltip when a group or header is renamed', async () => {
    const view = render(declared(specOf('설비', 'EQ-0103')));
    const plot = await screen.findByRole('img', { name: 'Scatter' });
    await waitFor(() => expect(state.setOptionCalls).toBeGreaterThan(0));
    const chart = state.charts[0]!;
    // A chart drawn in its first commit is not hit-testable until its display list is updated (as `EChartImpl` does after a redraw).
    chart.getZr().flush();

    expect(drawnTexts(plot)).toEqual(expect.arrayContaining(['EQ-0103', 'EQ-0104', 'PM1', 'PM2']));
    act(() => hoverPoint(chart, [0, 4]));
    expect(tooltipText(plot)).toBe('ID: p1 · 이름: p1 · 그룹: G · 설비: EQ-0103 · 모듈: PM1 · 소요 시간 (s): 4 s');

    const callsBeforeGroupRename = state.setOptionCalls;
    await act(async () => { view.rerender(declared(specOf('설비', 'EQ-0999'))); });
    expect(state.setOptionCalls).toBeGreaterThan(callsBeforeGroupRename);
    expect(drawnTexts(plot)).toContain('EQ-0999');
    expect(drawnTexts(plot)).not.toContain('EQ-0103');
    act(() => hoverPoint(chart, [0, 4]));
    expect(tooltipText(plot)).toBe('ID: p1 · 이름: p1 · 그룹: G · 설비: EQ-0999 · 모듈: PM1 · 소요 시간 (s): 4 s');

    const callsBeforeHeaderRename = state.setOptionCalls;
    await act(async () => { view.rerender(declared(specOf('장비', 'EQ-0999'))); });
    expect(state.setOptionCalls).toBeGreaterThan(callsBeforeHeaderRename);
    act(() => hoverPoint(chart, [0, 4]));
    expect(tooltipText(plot)).toBe('ID: p1 · 이름: p1 · 그룹: G · 장비: EQ-0999 · 모듈: PM1 · 소요 시간 (s): 4 s');

    const callsBeforeEqual = state.setOptionCalls;
    await act(async () => { view.rerender(declared(specOf('장비', 'EQ-0999'))); });
    expect(state.setOptionCalls).toBe(callsBeforeEqual);
  }, CHART_TEST_TIMEOUT);

  it('reads hovered point tooltip and axis group text from option data rather than stale closures', () => {
    type Datum = { value: number[]; tooltipText?: string; name?: string; header?: string };
    type Series = { id?: string; data: Datum[]; renderItem?: (p: { dataIndex: number; coordSys: unknown }, api: unknown) => { children: { type: string; style?: { text?: string } }[] } };
    type Option = { series: Series[]; tooltip: { formatter: (p: { seriesIndex?: number; dataIndex?: number; data?: Datum }) => string } };

    const before = scatterData(specOf('Rack', 'R1'), 'en', 's').option([]) as Option;
    const after = scatterData(specOf('Tool', 'R9'), 'en', 's').option([]) as Option;

    // Point tooltip formatter must read the hovered datum rather than closed-over headers/tableValues.
    expect(before.tooltip.formatter({ seriesIndex: 0, dataIndex: 0, data: after.series[0]!.data[0] })).toBe(
      'ID: p1 · Name: p1 · Group: G · Tool: R9 · 모듈: PM1 · 소요 시간 (s): 4 s',
    );

    // __scatterGroups custom series must store name/header on its data and render from that datum.
    const groupsSeries = before.series.find(s => s.id === '__scatterGroups')!;
    expect(groupsSeries.data.map(d => [d.value, d.name, d.header])).toEqual([
      [[0, 1], 'R1', 'Rack'],
      [[2, 2], 'EQ-0104', 'Rack'],
    ]);
    groupsSeries.data[0]!.name = 'Mutated';
    const item = groupsSeries.renderItem!(
      { dataIndex: 0, coordSys: { x: 48, y: 32, width: 500, height: 200 } },
      { coord: ([x, y]: [number, number]) => [48 + x * 100, 232 - y], size: () => [100, 20] },
    );
    expect(item.children).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'text', style: expect.objectContaining({ text: 'Mutated' }) }),
    ]));
  });
});

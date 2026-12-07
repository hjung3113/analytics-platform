import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import * as echarts from 'echarts/core';
import { SVGRenderer } from 'echarts/renderers';
import type { ECharts } from 'echarts/core';
import { House } from 'lucide-react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { groupId, spaceId } from '@ap/contracts';
import { AnalysisChartFrame, type ChartSeries } from '../AnalysisChartFrame';
import { DeclaredQueryPanelContext } from '../../workspace/panelContext';
import { setChartTextMeasurer } from '../chartTextMeasure';

echarts.use([SVGRenderer]);

// Load the renderer with the test file so chart mount does not pay for the cold import.
await import('../EChartImpl');

const CHART_WIDTH = 640;
const CHART_HEIGHT = 240;
// Real SVG rendering and pointer dispatch can exceed Vitest's 5 s budget when runners share CPUs.
const CHART_TEST_TIMEOUT = 20_000;

// Real ECharts engine with SVG renderer at fixed size so BrushController handles real pointer drags in jsdom.
vi.mock('echarts/core', async importOriginal => {
  const actual = await importOriginal<typeof import('echarts/core')>();
  return {
    ...actual,
    init: vi.fn((el: HTMLElement | null, theme?: string | object | null) => (
      actual.init(el, theme, { renderer: 'svg', width: CHART_WIDTH, height: CHART_HEIGHT })
    )),
  };
});

const registry = createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [{
    id: 'home', group: groupId('overview'), primary: true,
    label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' }, path: '/',
    icon: House, permission: 'platform:view', requiresScope: false, context: noContext,
    pageType: 'analysis', query: { mode: 'live' as const },
    features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [],
  }],
});
const session = testSession(['platform:view']);
const adapter = testAdapter({ session: () => session });

const ROWS = ['R1', 'R2', 'R3', 'R4'];
const series: ChartSeries[] = [
  { id: 'a', name: 'A', unit: 's', color: 'chart-blue', kind: 'bar', points: ROWS.map(x => [x, 86400] as [string, number]) },
];
const rowGroups = {
  header: '설비',
  byCategory: new Map(ROWS.map(row => [row, { group: 'MEM-PHOTO-0103', label: 'PM1' }])),
};

const pointer = (chart: ECharts, type: 'mousedown' | 'mousemove' | 'mouseup', x: number, y: number) => {
  act(() => chart.getZr().handler.dispatch(type, Object.assign(new MouseEvent(type), { zrX: x, zrY: y })));
};

const gridLeftOf = (chart: ECharts) => ((chart.getOption().grid as { left: number }[])[0]!).left;

afterEach(() => {
  // Restore spies first so a throwing cleanup cannot leave the canvas stub for later tests.
  vi.restoreAllMocks();
  cleanup();
  setChartTextMeasurer(undefined);
});

describe('AnalysisChartFrame rowPitch Brush drag survives web font arrival (#3669)', () => {
  it('completes an in-progress lineY Brush drag once with the original row range when fonts arrive mid-drag', async () => {
    // Keep zrender's text-width fallback without jsdom logging a canvas error for each measurement.
    const canvasContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    const originalFonts = Object.getOwnPropertyDescriptor(document, 'fonts');
    const fonts = Object.assign(new EventTarget(), { status: 'loaded', ready: Promise.resolve() });
    Object.defineProperty(document, 'fonts', { configurable: true, value: fonts });
    let measuredWidth = 30;
    setChartTextMeasurer(() => measuredWidth);

    try {
      window.history.replaceState(null, '', '/?v=1');
      render(
        <I18nProvider>
          <PlatformProvider adapter={adapter} registry={registry}>
            <DeclaredQueryPanelContext.Provider value={{ trust: null, lang: 'ko' }}>
              <AnalysisChartFrame
                chartId="row-pitch-brush"
                title="Grouped"
                series={series}
                xType="category"
                orientation="horizontal"
                stacked
                unit="s"
                horizontal={{ rowPitch: 26, rowGroups }}
              />
            </DeclaredQueryPanelContext.Provider>
          </PlatformProvider>
        </I18nProvider>,
      );

      // Flush the lazy reveal and the engine's mount effects before using the image.
      await act(() => vi.dynamicImportSettled());
      const img = screen.getByRole('img');
      const chart = echarts.getInstanceByDom(img)!;
      expect(chart).toBeDefined();

      // Turn Brush mode on through the Frame's own control.
      const brushButton = screen.getByRole('button', { name: '구간 선택' });
      fireEvent.click(brushButton);
      expect(brushButton).toHaveAttribute('aria-pressed', 'true');

      const brushEnd = vi.fn();
      chart.on('brushend', brushEnd);

      const gridLeftBefore = gridLeftOf(chart);
      const [x, startY] = chart.convertToPixel({ gridIndex: 0 }, [43200, 0]) as [number, number];
      const [, middleY] = chart.convertToPixel({ gridIndex: 0 }, [43200, 1]) as [number, number];
      const [, endY] = chart.convertToPixel({ gridIndex: 0 }, [43200, 2]) as [number, number];

      pointer(chart, 'mousedown', x, startY);
      pointer(chart, 'mousemove', x, middleY);

      // Web font finishes loading mid-drag, widening measured row labels and shifting grid.left.
      measuredWidth = 55;
      act(() => { fonts.dispatchEvent(new Event('loadingdone')); });

      expect(gridLeftOf(chart)).toBeGreaterThan(gridLeftBefore);
      expect(brushEnd).not.toHaveBeenCalled();

      pointer(chart, 'mousemove', x, endY);
      pointer(chart, 'mouseup', x, endY);

      expect(brushEnd).toHaveBeenCalledTimes(1);
      expect(brushEnd).toHaveBeenCalledWith(expect.objectContaining({
        areas: [expect.objectContaining({ coordRange: [0, 2] })],
      }));
    } finally {
      canvasContext.mockRestore();
      cleanup();
      if (originalFonts) Object.defineProperty(document, 'fonts', originalFonts);
      else Reflect.deleteProperty(document, 'fonts');
      setChartTextMeasurer(undefined);
    }
  }, CHART_TEST_TIMEOUT);
});

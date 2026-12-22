import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { groupId, spaceId } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider, usePlatform } from '@ap/kernel';
import { testAdapter, testMenu, testSession, testSpace } from '@ap/kernel/testing';
import * as echarts from 'echarts/core';
import { SVGRenderer } from 'echarts/renderers';
import { House } from 'lucide-react';
import { afterEach, assert, expect, it, vi } from 'vitest';
import { DeclaredQueryPanelContext } from '../../workspace/panelContext';
import { AnalysisChart, type ChartSpec } from '../AnalysisChart';
import type { HeatmapSpec } from '../heatmapOption';
import { CHART_MARKS } from '../chartMarks';

// Keep ECharts and its BrushController real. jsdom needs a renderer without a canvas context.
vi.mock('echarts/core', async importOriginal => {
  const actual = await importOriginal<typeof import('echarts/core')>();
  return {
    ...actual,
    init: (el: HTMLElement | null, theme?: string | object | null) =>
      actual.init(el, theme, { renderer: 'svg', width: 420, height: 260 }),
  };
});
echarts.use(SVGRenderer);

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

const spec: ChartSpec = {
  kind: 'scatter', xUnit: 's', xLabel: 'X', yLabel: 'Y',
  points: [{ id: 'a', label: 'Alpha', x: 2, y: 2 }, { id: 'b', label: 'Beta', x: 8, y: 8 }],
};

it('keeps the Back-restored mark on the recovery press and clears it on a fresh empty Brush', async () => {
  vi.stubGlobal('PointerEvent', MouseEvent);
  echarts.setPlatformAPI({ measureText: text => ({ width: text.length * 7 }) });
  const registry = createRegistry({
    spaces: [testSpace()],
    groups: [{ id: groupId('overview'), label: { ko: 'G', en: 'G' }, icon: House, space: spaceId('mars') }],
    menus: [testMenu({ pageKeys: ['mark', 'sort'] })],
  });
  const session = testSession(['platform:view']);
  const adapter = testAdapter({ session: () => session });
  const onChange = vi.fn();
  function Plot() {
    const { pageParam, setPage } = usePlatform();
    const mark = pageParam('mark');
    return <>
      <button type="button" onClick={() => setPage({ sort: 'desc' })}>Sort</button>
      <DeclaredQueryPanelContext.Provider value={{ trust: null, lang: 'ko' }}>
        <AnalysisChart chartId="scatter" title="Scatter" unit="s" spec={spec}
          markSelection={{ keys: mark ? [mark] : [], onChange: keys => {
            onChange(keys);
            setPage({ mark: keys[0] ?? null });
          } }} />
      </DeclaredQueryPanelContext.Provider>
    </>;
  }
  window.history.replaceState(null, '', '/?v=1&' + new URLSearchParams({ mark: JSON.stringify(['scatter', 'row', 'a']) }));
  render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter}><Plot /></PlatformProvider></I18nProvider>);
  const image = await screen.findByRole('img', { name: 'Scatter' });
  const chart = await waitFor(() => {
    const instance = echarts.getInstanceByDom(image);
    assert.isDefined(instance, 'Scatter chart instance is ready');
    expect(instance.getOption()?.series).toBeDefined();
    return instance;
  });
  const summary = screen.getByRole('region', { name: '선택 요약' });
  expect(summary).toHaveTextContent('Alpha · 1개 선택');
  const button = screen.getByRole('button', { name: '구간 선택' });
  const pointer = (type: 'mousedown' | 'mousemove' | 'mouseup', x: number, y: number) => {
    const [zrX, zrY] = chart.convertToPixel({ gridIndex: 0 }, [x, y]) as [number, number];
    // React captures pointerdown before zrender receives the matching mousedown.
    if (type === 'mousedown') fireEvent.pointerDown(image, { button: 0, clientX: zrX, clientY: zrY });
    act(() => chart.getZr().handler.dispatch(type, Object.assign(new MouseEvent(type), { zrX, zrY })));
  };
  fireEvent.click(screen.getByRole('button', { name: 'Sort' }));
  expect(window.location.search).toContain('sort=desc');
  fireEvent.click(button);
  pointer('mousedown', 2.5, 2.5);
  pointer('mousemove', 3.5, 3.5);
  act(() => window.history.back());
  await waitFor(() => expect(window.location.search).not.toContain('sort=desc'));
  fireEvent.click(button);
  pointer('mouseup', 3.5, 3.5);
  fireEvent.click(button);

  pointer('mousedown', 4, 4);
  expect(onChange).not.toHaveBeenCalled();
  expect(summary).toHaveTextContent('Alpha · 1개 선택');
  pointer('mousemove', 6, 6);
  pointer('mouseup', 6, 6);
  expect(onChange).toHaveBeenCalledExactlyOnceWith([]);
  expect(summary).toHaveTextContent('선택 없음');
});

const heatmapSpec: HeatmapSpec = {
  kind: 'heatmap', xLabels: ['X1', 'X2'], yLabels: ['Y1'],
  cells: [{ x: 'X1', y: 'Y1', value: 10 }, { x: 'X2', y: 'Y1', value: 20 }],
};

it('keeps transparent dashed brushStyle, inBrush.liftZ: 0 and visible cell labels on a heatmap after mid-drag URL invalidation', async () => {
  vi.stubGlobal('PointerEvent', MouseEvent);
  echarts.setPlatformAPI({ measureText: text => ({ width: text.length * 7 }) });
  const registry = createRegistry({
    spaces: [testSpace()],
    groups: [{ id: groupId('overview'), label: { ko: 'G', en: 'G' }, icon: House, space: spaceId('mars') }],
    menus: [testMenu({ pageKeys: ['mark', 'sort'] })],
  });
  const session = testSession(['platform:view']);
  const adapter = testAdapter({ session: () => session });
  function Plot() {
    const { pageParam, setPage } = usePlatform();
    const mark = pageParam('mark');
    return <>
      <button type="button" onClick={() => setPage({ sort: 'desc' })}>Sort</button>
      <DeclaredQueryPanelContext.Provider value={{ trust: null, lang: 'ko' }}>
        <AnalysisChart chartId="heat" title="Heat" unit="s" spec={heatmapSpec}
          markSelection={{ keys: mark ? [mark] : [], onChange: keys => setPage({ mark: keys[0] ?? null }) }} />
      </DeclaredQueryPanelContext.Provider>
    </>;
  }
  render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter}><Plot /></PlatformProvider></I18nProvider>);
  const image = await screen.findByRole('img', { name: 'Heat' });
  const chart = await waitFor(() => {
    const instance = echarts.getInstanceByDom(image);
    assert.isDefined(instance, 'Heatmap chart instance is ready');
    expect(instance.getOption()?.series).toBeDefined();
    return instance;
  });
  const button = screen.getByRole('button', { name: '구간 선택' });
  const pointer = (type: 'mousedown' | 'mousemove' | 'mouseup', x: number, y: number) => {
    const [zrX, zrY] = chart.convertToPixel({ gridIndex: 0 }, [x, y]) as [number, number];
    if (type === 'mousedown') fireEvent.pointerDown(image, { button: 0, clientX: zrX, clientY: zrY });
    act(() => chart.getZr().handler.dispatch(type, Object.assign(new MouseEvent(type), { zrX, zrY })));
  };

  fireEvent.click(screen.getByRole('button', { name: 'Sort' }));
  expect(window.location.search).toContain('sort=desc');
  fireEvent.click(button);
  pointer('mousedown', -0.2, -0.2);
  pointer('mousemove', 0.2, 0.2);
  act(() => window.history.back());
  await waitFor(() => expect(window.location.search).not.toContain('sort=desc'));

  // Release the interrupted drag, re-arm brush mode, and drag across the first cell.
  fireEvent.click(button);
  pointer('mouseup', 0.2, 0.2);
  fireEvent.click(button);

  const brush = (chart.getOption() as {
    brush?: { inBrush?: { liftZ?: number }; brushStyle?: { color?: string; borderType?: string; borderWidth?: number } }[];
  }).brush?.[0];
  expect(brush?.inBrush?.liftZ).toBe(0);
  expect(brush?.brushStyle).toMatchObject({
    color: 'transparent',
    borderType: 'dashed',
    borderWidth: CHART_MARKS.heatmapBrushWidth,
  });

  pointer('mousedown', -0.2, -0.2);
  pointer('mousemove', 0.2, 0.2);
  const labels = [...image.querySelectorAll('svg text')].map(node => node.textContent);
  expect(labels).toContain('10 s');
  expect(labels).toContain('20 s');
  pointer('mouseup', 0.2, 0.2);
});

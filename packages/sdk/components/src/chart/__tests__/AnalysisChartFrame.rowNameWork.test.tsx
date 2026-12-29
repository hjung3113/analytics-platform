import type { ReactNode } from 'react';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { getInstanceByDom } from 'echarts/core';
import { I18nProvider } from '@ap/kernel';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkspacePanelVisibleContext } from '../../workspace/panelContext';
import { AnalysisChart } from '../AnalysisChart';
import { AnalysisChartFrame, type AnalysisChartFrameProps } from '../AnalysisChartFrame';
import { setChartTextMeasurer } from '../chartTextMeasure';

const measured: string[] = [];
const widthOf = (text: string) => [...text].length * 7;
beforeEach(() => {
  measured.length = 0;
  Object.defineProperty(document, 'fonts', { configurable: true, value: Object.assign(new EventTarget(), { status: 'loaded', ready: Promise.resolve(), forEach: () => undefined }) });
  setChartTextMeasurer(text => { measured.push(text); return widthOf(text); });
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => 600);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(() => 400);
  // jsdom supplies the DOM. The engine lays out its real scene.
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    return new Proxy({ canvas: this, measureText: (text: string) => ({ width: widthOf(text) }) }, { get: (target, key) => Reflect.get(target, key) ?? (() => undefined) }) as unknown as CanvasRenderingContext2D;
  });
});
afterEach(() => { cleanup(); setChartTextMeasurer(undefined); vi.restoreAllMocks(); Reflect.deleteProperty(document, 'fonts'); });

const ROWS = Array.from({ length: 600 }, (_, i) => `Station number ${i + 1}`);
const groups = { header: 'Hall', byCategory: new Map(ROWS.map((row, i) => [row, { group: `Group ${Math.floor(i / 20)}` }])) };
const series: AnalysisChartFrameProps['series'] = [{ id: 'a', name: 'A', unit: 's', color: 'chart-blue', kind: 'bar', points: ROWS.map((x, i) => [x, i + 1]) }];
type Horizontal = AnalysisChartFrameProps['horizontal'];
const frame = (horizontal: Horizontal) => (
  <AnalysisChartFrame chartId="rows" title="Synthetic rows" series={series} xType="category" orientation="horizontal" unit="s" horizontal={horizontal} />);
const frames = () => act(async () => { for (let i = 0; i < 3; i += 1) await new Promise(requestAnimationFrame); });
const inPanel = (visible: boolean, node: ReactNode) => <I18nProvider><WorkspacePanelVisibleContext.Provider value={visible}>{node}</WorkspacePanelVisibleContext.Provider></I18nProvider>;
const engine = () => getInstanceByDom(screen.getByRole('img'));
const texts = () => (engine()?.getZr().storage.getDisplayList(true) ?? []).flatMap(mark => {
  const { style, ignore } = mark as unknown as { style: { text?: string }; ignore?: boolean };
  return mark.type === 'tspan' && !ignore && style.text ? [style.text] : [];
});
const drawnRows = () => waitFor(() => { expect(texts().some(text => text.startsWith('Station'))).toBe(true); });
const kinds: [string, Horizontal][] = [
  ['grouped rows', { rowPitch: 24, rowGroups: groups }],
  ['an auto column', { rowPitch: 24, rowLabelWidth: 'auto' }],
  ['a free height', {}],
  ['grouped rows of a free height', { rowGroups: groups }],
];

describe.each(kinds)('600 rows of a Frame: %s', (_, horizontal) => {
  it('measure nothing when only the emphasis moves', async () => {
    const view = render(inPanel(true, frame({ ...horizontal, activeCategory: null })));
    await drawnRows();
    await frames();
    expect(measured.length).toBeGreaterThan(0);
    measured.length = 0;
    for (const activeCategory of [ROWS[0], ROWS[599], null]) {
      view.rerender(inPanel(true, frame({ ...horizontal, activeCategory })));
      await frames();
      expect(measured, String(activeCategory)).toEqual([]);
    }
  });
  it('measure nothing in a pane that was never shown, and draw when it is', async () => {
    const view = render(inPanel(false, frame({ ...horizontal, activeCategory: null })));
    await frames();
    await frames();
    expect(measured).toEqual([]);
    view.rerender(inPanel(true, frame({ ...horizontal, activeCategory: null })));
    await drawnRows();
    expect(measured.length).toBeGreaterThan(0);
    measured.length = 0;
    view.rerender(inPanel(false, frame({ ...horizontal, activeCategory: null })));
    await frames();
    view.rerender(inPanel(true, frame({ ...horizontal, activeCategory: null })));
    await frames();
    expect(measured).toEqual([]);
  });
});

it('groups of a scatter in a pane that was never shown measure nothing', async () => {
  const order = ['P1', 'P2', 'P3'];
  const byCategory = new Map(order.map((category, i) => [category, { group: `Hall ${i < 2 ? 1 : 2}`, label: category }]));
  const chart = <AnalysisChart chartId="points" title="Synthetic points" unit="s" spec={{
    kind: 'scatter', xLabel: 'Place', xUnit: '', yLabel: 'Time', groups: [{ id: 'g', label: 'G' }], xCategories: { order, groups: { header: 'Hall', byCategory } },
    points: order.map((xCategory, i) => ({ id: `p${i}`, category: xCategory, x: null, y: i + 1, group: 'g' })),
  }} />;
  const view = render(inPanel(false, chart));
  await frames();
  expect(measured).toEqual([]);
  view.rerender(inPanel(true, chart));
  await waitFor(() => { expect(texts()).toContain('Hall 1'); });
  expect(measured.length).toBeGreaterThan(0);
});

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { getInstanceByDom, type ECharts } from 'echarts/core';
import { I18nProvider } from '@ap/kernel';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { commitDockPanelGeometry } from '../../dock/panelGeometry';
import { WorkspacePanelVisibleContext } from '../../workspace/panelContext';
import { itemAt } from '../../itemAt';
import { AnalysisChart } from '../AnalysisChart';
import { setChartTextMeasurer } from '../chartTextMeasure';

/** The size of the panel, as the browser would lay it out. The chart hears of it from `resize`, or at the release of a dock. */
const box = { width: 0, height: 0 };
const observers = new Set<() => void>();
class SizeObserver {
  private readonly targets = new Set<Element>();
  private readonly report: () => void;
  constructor(callback: ResizeObserverCallback) {
    this.report = () => { this.targets.forEach(target => { callback([{ target, contentRect: { ...box } } as unknown as ResizeObserverEntry], this as unknown as ResizeObserver); }); };
    observers.add(this.report);
  }
  observe(target: Element) { this.targets.add(target); }
  unobserve(target: Element) { this.targets.delete(target); }
  disconnect() { observers.delete(this.report); }
}
const frames = () => act(async () => { for (let i = 0; i < 3; i += 1) await new Promise(requestAnimationFrame); });
const place = (width: number, height: number) => { Object.assign(box, { width, height }); };
async function resize(width: number, height: number) {
  place(width, height);
  act(() => { observers.forEach(report => { report(); }); });
  await frames();
}

let letter = 7;
let measured = 0;
/** `国` gives the height of a line and is as wide in every face. */
const widthOf = (text: string) => [...text].reduce((sum, each) => sum + (each === '·' ? 3 : each === '国' ? 12 : letter), 0);
beforeEach(() => {
  letter = 7; measured = 0; observers.clear();
  setChartTextMeasurer(text => { measured += 1; return widthOf(text); });
  vi.stubGlobal('ResizeObserver', SizeObserver);
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => box.width);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(() => box.height);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({ ...box, x: 0, y: 0, left: 0, top: 0, right: box.width, bottom: box.height, toJSON: () => ({}) }));
  // jsdom supplies the DOM. The engine lays out its real scene.
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    return new Proxy({ canvas: this, measureText: (text: string) => ({ width: widthOf(text) }) }, { get: (target, key) => Reflect.get(target, key) ?? (() => undefined) }) as unknown as CanvasRenderingContext2D;
  });
});
afterEach(() => { cleanup(); setChartTextMeasurer(undefined); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const STEPS = ['Etch chamber alpha', 'Deposition unit', 'Lithography cell', 'Wet clean bench', 'Implant line', 'Metrology', 'Polish', 'Anneal furnace', 'Probe', 'Packing'];
const VALUES = [98.4, 71.2, 33.9, 21.5, 12.7, 9.3, 5.1, 2.2, 0.4, 0];
const chart = (labels = STEPS) => <AnalysisChart chartId="top" title="Synthetic" unit="%" height={420} spec={{
  kind: 'topNBar', defaultExpanded: true, topN: 10, items: labels.map((label, i) => ({ id: String(i), label, value: itemAt(VALUES, i), colorToken: 'chart-series-1' as const })),
}} />;
const engine = () => getInstanceByDom(screen.getByRole('img'));
/** All the texts on the canvas. */
const texts = (instance: ECharts | undefined = engine()) => (instance?.getZr().storage.getDisplayList(true) ?? []).flatMap(mark => {
  const { style, ignore } = mark as unknown as { style: { text?: string }; ignore?: boolean };
  return mark.type === 'tspan' && !ignore && style.text ? [style.text] : [];
});
/** How many steps are named: a name, whole or cut, starts as its step does. */
const namesIn = (drawn: string[]) => STEPS.filter(step => drawn.some(text => text.startsWith(step.slice(0, 3)))).length;
async function mount(width: number, height: number, wrap: (node: ReactNode) => ReactNode = node => node, labels?: string[]) {
  place(width, height);
  const view = (more: typeof wrap, next = labels) => <I18nProvider>{more(chart(next))}</I18nProvider>;
  const { rerender } = render(view(wrap));
  await screen.findByRole('img');
  await waitFor(() => { expect(engine()).toBeDefined(); });
  await frames();
  return { rerender: async (more: typeof wrap, next?: string[]) => { rerender(view(more, next)); await frames(); } };
}
/** What a chart that starts in this size draws. */
async function fresh(width: number, height: number, labels?: string[]) {
  cleanup();
  await mount(width, height, undefined, labels);
  return texts();
}

describe('when a Top N fits its text again', () => {
  it('follows a resize both ways', async () => {
    await mount(900, 420);
    const wide = texts();
    expect(wide.filter(text => /[·…]/.test(text))).toEqual([]);
    await resize(340, 170);
    const low = texts();
    expect([namesIn(wide), namesIn(low)]).toEqual([10, 5]);
    await resize(900, 420);
    expect(texts()).toEqual(wide);
    expect(low).toEqual(await fresh(340, 170));
  });

  it('measures nothing in a panel that was never shown, and fits when it is', async () => {
    const inPanel = (visible: boolean) => (node: ReactNode) => <WorkspacePanelVisibleContext.Provider value={visible}>{node}</WorkspacePanelVisibleContext.Provider>;
    const { rerender } = await mount(340, 170, inPanel(false));
    expect(measured).toBe(0);
    await rerender(inPanel(true));
    const shown = texts();
    expect(namesIn(shown)).toBe(5);
    measured = 0;
    await rerender(inPanel(false));
    await rerender(inPanel(true));
    expect(measured).toBe(0);
    expect(texts()).toEqual(shown);
    expect(shown).toEqual(await fresh(340, 170));
  });

  it('keeps its text while a dock drag holds the panel, and fits at the release', async () => {
    await mount(900, 420, node => <div data-dock-panel>{node}</div>);
    const before = texts();
    measured = 0;
    // The panel is already small, and nothing tells the chart until the release.
    place(340, 170);
    fireEvent.mouseMove(screen.getByRole('img'));
    await frames();
    expect(texts()).toEqual(before);
    expect(measured).toBe(0);
    act(() => { commitDockPanelGeometry([document.querySelector('[data-dock-panel]')!]); });
    await frames();
    const released = texts();
    expect(released).not.toEqual(before);
    expect(released).toEqual(await fresh(340, 170));
  });

  it('fits the names of another language, and measures them once', async () => {
    const other = STEPS.map((_, i) => `Station number ${i + 1} of the second hall`);
    const { rerender } = await mount(340, 320);
    await rerender(node => node, other);
    const translated = texts();
    measured = 0;
    await rerender(node => node, [...other]);
    expect(measured).toBe(0);
    expect(translated).toEqual(await fresh(340, 320, other));
  });

  it('fits when the font arrives', async () => {
    const fonts = Object.assign(new EventTarget(), { status: 'loading', ready: new Promise(() => {}) });
    Object.defineProperty(document, 'fonts', { configurable: true, value: fonts });
    try {
      await mount(340, 320);
      const before = texts();
      letter = 9;
      act(() => { fonts.status = 'loaded'; fonts.dispatchEvent(new Event('loadingdone')); });
      await frames();
      const after = texts();
      expect(after).not.toEqual(before);
      expect(after).toEqual(await fresh(340, 320));
    } finally { cleanup(); Reflect.deleteProperty(document, 'fonts'); }
  });
});

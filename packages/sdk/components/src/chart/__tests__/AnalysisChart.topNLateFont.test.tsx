import { act, cleanup, render, waitFor } from '@testing-library/react';
import { getInstanceByDom, type ECharts } from 'echarts/core';
import { I18nProvider } from '@ap/kernel';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WorkspacePanelVisibleContext } from '../../workspace/panelContext';
import { AnalysisChart } from '../AnalysisChart';

// Own file: the renderer keeps the width of a glyph for good, and these ticks depend on the figures' width too.
const HEIGHT = 320;
let width: number;
/** The names' glyphs are 9px wide in the fallback face and 6px in the arrived one. */
let wide: { glyph: string; width: number; arrived: number };
let arrive: () => Promise<void>;

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(HEIGHT);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    const measureText = (text: string) => ({ width: [...text].reduce((sum, glyph) => sum + (glyph === wide.glyph ? wide.width : /\d/.test(glyph) ? 8 : 5), 0) });
    return new Proxy({ canvas: this, measureText }, { get: (target, key) => Reflect.get(target, key) ?? (() => undefined) }) as unknown as CanvasRenderingContext2D;
  });
  const face = { status: 'loading' };
  const fonts = Object.assign(new EventTarget(), { status: 'loading', ready: new Promise(() => {}), forEach: (visit: (entry: { status: string }) => void) => { visit(face); } });
  Object.defineProperty(document, 'fonts', { configurable: true, value: fonts });
  arrive = () => act(async () => {
    wide.width = wide.arrived;
    face.status = fonts.status = 'loaded';
    fonts.dispatchEvent(new Event('loadingdone'));
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); Reflect.deleteProperty(document, 'fonts'); });

const frames = () => act(async () => { for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame); });
const chart = (visible: boolean, valueFormat?: (value: number) => string) => (
  <I18nProvider><WorkspacePanelVisibleContext value={visible}><AnalysisChart chartId="synthetic" title="Synthetic" unit="s" spec={{
    kind: 'topNBar', defaultExpanded: true, valueFormat,
    items: [4e10, 3e10, 2e10, 1e10].map((value, index) => ({ id: String(index), label: `${wide.glyph.repeat(6)}${index}`, value, colorToken: 'chart-series-1' })),
  }} /></WorkspacePanelVisibleContext></I18nProvider>
);
const reformat = (value: number) => `value ${value}`;
const splitOf = (engine: ECharts) => (engine.getOption() as { xAxis: { splitNumber?: number }[] }).xAxis[0]?.splitNumber;
async function mount(node: React.ReactElement) {
  const view = render(node);
  const main = await waitFor(() => {
    const engine = getInstanceByDom(view.container.querySelector<HTMLElement>('[role="img"]')!);
    expect(engine?.getOption()).toBeDefined();
    return engine!;
  });
  await frames();
  return { ...view, main };
}

// The fallback face tried the count that fits the arrived one, and settled on another.
it.each([['visible', 'W'], ['hidden', 'M']])('takes a count again that the fallback face had given up, in a %s chart (#4973)', async (state, glyph) => {
  width = 280;
  wide = { glyph, width: 9, arrived: 6 };
  const { main, rerender, unmount } = await mount(chart(true));
  expect(splitOf(main)).toBe(1);
  if (state === 'hidden') rerender(chart(false));
  await arrive();
  rerender(chart(true, reformat));
  await frames();
  const kept = splitOf(main);
  unmount();
  const anew = splitOf((await mount(chart(true, reformat))).main);
  expect(anew).toBe(2);
  expect(kept).toBe(anew);
});

// A face that measures the same moves nothing, so the ticks, and with them an open tooltip, stay as they are.
it.each([['visible', 'Q'], ['hidden', 'O']])('draws no other ticks for a font of the same widths, in a %s chart (#4973)', async (state, glyph) => {
  width = 452;
  wide = { glyph, width: 9, arrived: 9 };
  const { main, rerender } = await mount(chart(true));
  const ticks = splitOf(main);
  if (state === 'hidden') rerender(chart(false));
  await arrive();
  const apply = vi.spyOn(main, 'setOption');
  rerender(chart(true));
  // As a pointer move does: the engine ends another drawing of the same option.
  act(() => { main.resize(); });
  await frames();
  expect(apply).not.toHaveBeenCalled();
  expect(splitOf(main)).toBe(ticks);
});

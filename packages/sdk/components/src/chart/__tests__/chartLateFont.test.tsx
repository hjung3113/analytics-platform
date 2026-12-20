import { act, cleanup, render, waitFor } from '@testing-library/react';
import { getInstanceByDom, type ECharts, type EChartsCoreOption } from 'echarts/core';
import { I18nProvider } from '@ap/kernel';
import { applyMotionPreference } from '@ap/ui';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkspacePanelVisibleContext } from '../../workspace/panelContext';
import { AnalysisChart, type HeatmapSpec } from '../AnalysisChart';
import { EChart } from '../EChart';

const WIDTH = 640;
const HEIGHT = 360;
const VIEWPORT = 210;

/** Text each canvas painted since the last reset. jsdom supplies the DOM; the engine lays out and paints its real canvas scene. */
const painted = new Map<HTMLCanvasElement, string[]>();
let arrive: () => Promise<void>;
let face: { status: string };

beforeEach(() => {
  applyMotionPreference('reduce');
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const height = (element: HTMLElement) => (element.getAttribute('role') === 'img'
    ? Number.parseFloat(element.parentElement?.parentElement?.style.height || String(HEIGHT)) : VIEWPORT);
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(WIDTH);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) { return height(this); });
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) { return height(this); });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    return new Proxy({
      canvas: this,
      fillText: (text: string) => { painted.set(this, [...(painted.get(this) ?? []), text]); },
      measureText: (text: string) => ({ width: text.length * 7 }),
    }, { get: (target, key) => Reflect.get(target, key) ?? (() => undefined) }) as unknown as CanvasRenderingContext2D;
  });

  // A font subset the browser starts to load when a chart first draws one of its glyphs.
  face = { status: 'loading' };
  const fonts = Object.assign(new EventTarget(), {
    status: 'loading', ready: new Promise(() => {}), forEach: (visit: (entry: typeof face) => void) => visit(face),
  });
  // jsdom has no font set.
  Object.defineProperty(document, 'fonts', { configurable: true, value: fonts });
  arrive = () => act(async () => {
    face.status = fonts.status = 'loaded';
    fonts.dispatchEvent(new Event('loadingdone'));
  });
});

afterEach(() => {
  cleanup();
  painted.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(document, 'fonts');
  document.documentElement.removeAttribute('data-motion');
});

const frames = () => act(async () => { for (let i = 0; i < 2; i++) await new Promise(requestAnimationFrame); });
const option: EChartsCoreOption = {
  xAxis: { type: 'category', data: ['a', 'b'] }, yAxis: { type: 'value' },
  series: [{ id: 's', type: 'line', data: [1, 2], markLine: { symbol: 'none', data: [{ xAxis: 'a', label: { formatter: '◆' } }] } }],
};
const text = (chart: ECharts) => [...chart.getDom().querySelectorAll('canvas')].flatMap(canvas => painted.get(canvas) ?? []);

async function open(chart: React.ReactNode) {
  const view = render(<I18nProvider>{chart}</I18nProvider>);
  const instance = await waitFor(() => {
    const found = getInstanceByDom(view.container.querySelector<HTMLElement>('[role="img"]')!);
    expect(found?.getOption()).toBeDefined();
    return found!;
  });
  await frames();
  return { ...view, instance };
}

describe('a font that arrives after a chart drew its text (#4442)', () => {
  it('paints the same text again without applying the option or moving anything', async () => {
    const { instance } = await open(<EChart option={option} ariaLabel="late" />);
    const first = text(instance);
    expect(first).toContain('◆');
    const setOption = vi.spyOn(instance, 'setOption');
    const resize = vi.spyOn(instance, 'resize');
    painted.clear();

    await arrive();
    await frames();

    expect(text(instance)).toEqual(first);
    expect(setOption).not.toHaveBeenCalled();
    expect(resize).not.toHaveBeenCalled();
  });

  it('waits until a hidden panel is shown', async () => {
    const panel = (visible: boolean) => (
      <I18nProvider><WorkspacePanelVisibleContext value={visible}><EChart option={option} ariaLabel="hidden" /></WorkspacePanelVisibleContext></I18nProvider>
    );
    const { instance, rerender } = await open(<WorkspacePanelVisibleContext value><EChart option={option} ariaLabel="hidden" /></WorkspacePanelVisibleContext>);
    const first = text(instance);
    rerender(panel(false));
    await frames();
    painted.clear();

    await arrive();
    await frames();
    expect(text(instance)).toEqual([]);

    rerender(panel(true));
    await frames();
    expect(text(instance)).toEqual(first);
  });

  // Each of these drops or delays paint work that still waits for a frame, so the text must be on screen before them.
  it.each<[string, (chart: ECharts) => void]>([
    ['a copied image', chart => { chart.getDataURL({ type: 'png', pixelRatio: 2 }); }],
    ['an export through the engine', chart => { chart.renderToCanvas({ pixelRatio: 2 }); }],
    ['an immediate hover refresh', chart => { chart.getZr().refreshHoverImmediately(); }],
  ])('is on the screen before %s in the same frame', async (_, next) => {
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,');
    const { instance } = await open(<EChart option={option} ariaLabel="same-frame" />);
    const first = text(instance);
    painted.clear();

    await arrive();
    next(instance);
    await frames();
    expect(text(instance)).toEqual(first);
  });

  it('leaves nothing to paint for an export when the panel hides in the same frame', async () => {
    const panel = (visible: boolean) => (
      <I18nProvider><WorkspacePanelVisibleContext value={visible}><EChart option={option} ariaLabel="hiding" /></WorkspacePanelVisibleContext></I18nProvider>
    );
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,');
    const { instance, rerender } = await open(<WorkspacePanelVisibleContext value><EChart option={option} ariaLabel="hiding" /></WorkspacePanelVisibleContext>);
    const first = text(instance);
    painted.clear();

    await arrive();
    rerender(panel(false));
    await frames();
    const rendered = vi.fn();
    instance.on('rendered', rendered);
    instance.getDataURL({ type: 'png', pixelRatio: 2 });
    expect(rendered).not.toHaveBeenCalled();

    rerender(panel(true));
    await frames();
    expect(text(instance)).toEqual(first);
  });

  it('reaches a hidden chart when it is shown, also after an export through the engine', async () => {
    const panel = (visible: boolean) => (
      <I18nProvider><WorkspacePanelVisibleContext value={visible}><EChart option={option} ariaLabel="sibling" /></WorkspacePanelVisibleContext></I18nProvider>
    );
    const { instance, rerender } = await open(<WorkspacePanelVisibleContext value><EChart option={option} ariaLabel="sibling" /></WorkspacePanelVisibleContext>);
    const first = text(instance);
    rerender(panel(false));
    await frames();
    painted.clear();

    await arrive();
    await frames();
    // At another pixel ratio than the screen's, the engine draws the live marks into the export and then takes them as painted.
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,');
    const rendered = vi.fn();
    instance.on('rendered', rendered);
    instance.renderToCanvas({ pixelRatio: 2 });
    instance.getDataURL({ type: 'png', pixelRatio: 2 });
    await frames();
    expect(text(instance)).toEqual([]);
    expect(rendered).not.toHaveBeenCalled();

    rerender(panel(true));
    await frames();
    expect(text(instance)).toEqual(first);
  });

  it('paints once when the font was there before the first draw', async () => {
    face.status = 'loaded';
    const { instance } = await open(<EChart option={option} ariaLabel="ready" />);
    expect(text(instance).filter(label => label === '◆')).toHaveLength(1);
  });

  it('paints the pinned column axis of a heatmap again', async () => {
    const xLabels = Array.from({ length: 10 }, (_, n) => `Col ${n + 1}`);
    const yLabels = Array.from({ length: 28 }, (_, n) => `Row ${n + 1}`);
    const spec: HeatmapSpec = { kind: 'heatmap', minRowHeight: 32, xLabels, yLabels, cells: yLabels.flatMap(y => xLabels.map(x => ({ x, y, value: 1 }))) };
    const { container } = await open(<AnalysisChart chartId="synthetic-late-font" title="Synthetic heatmap" unit="s" size="fill" height={VIEWPORT} spec={spec} />);
    const canvas = await waitFor(() => {
      const found = container.querySelector<HTMLCanvasElement>('[data-heatmap-column-axis] canvas');
      expect(painted.get(found!)).toContain('Col 1');
      return found!;
    });
    const first = painted.get(canvas);
    painted.clear();

    await arrive();
    await frames();
    expect(painted.get(canvas)).toEqual(first);
  });
});

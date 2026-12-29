import { act, cleanup, render, waitFor } from '@testing-library/react';
import { getInstanceByDom, type ECharts, type EChartsCoreOption } from 'echarts/core';
import { I18nProvider } from '@ap/kernel';
import { applyMotionPreference } from '@ap/ui';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { commitDockPanelGeometry, deferDockPanelReveal } from '../../dock/panelGeometry';
import { WorkspacePanelVisibleContext } from '../../workspace/panelContext';
import { AnalysisChart } from '../AnalysisChart';
import type { HeatmapSpec } from '../heatmapOption';
import { EChart } from '../EChart';
import { chartChunk } from '../engineChunk';

// zrender keeps the frame function it finds when it loads, so the frames are held from the start. A frame comes only from `frames()`:
// a slow machine cannot put one between the font and what a test does in the same frame.
const held = vi.hoisted(() => {
  const waiting = new Map<number, FrameRequestCallback>();
  let last = 0;
  window.requestAnimationFrame = globalThis.requestAnimationFrame = callback => { waiting.set(++last, callback); return last; };
  window.cancelAnimationFrame = globalThis.cancelAnimationFrame = id => { waiting.delete(id); };
  return {
    waiting,
    /** Runs what waits now, as one frame of the browser. */
    run() {
      const now = [...waiting.values()];
      waiting.clear();
      for (const callback of now) callback(performance.now());
    },
  };
});

const WIDTH = 640;
const HEIGHT = 360;
const VIEWPORT = 210;

/** Text each canvas painted since the last reset. jsdom supplies the DOM; the engine lays out and paints its real canvas scene. */
const painted = new Map<HTMLCanvasElement, string[]>();
let arrive: () => Promise<void>;
let face: { status: string };
const resized = new Set<(width: number) => void>();

// The public `EChart` loads its code on first use. Loaded here, it draws in its first commit.
beforeAll(() => chartChunk.preload());
beforeEach(() => {
  held.waiting.clear();
  applyMotionPreference('reduce');
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: ResizeObserverCallback) {
      resized.add(width => callback([{ contentRect: { width, height: HEIGHT } } as ResizeObserverEntry], this as unknown as ResizeObserver));
    }
    observe() {} unobserve() {} disconnect() {}
  });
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
  resized.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(document, 'fonts');
  document.documentElement.removeAttribute('data-motion');
});

const frames = async () => { for (let i = 0; i < 2; i++) await act(async () => { held.run(); }); };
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
    // The engine tells consumers about a changed chart. New glyphs on an idle chart change nothing they read.
    const notified = vi.fn();
    const { instance } = await open(<EChart option={option} ariaLabel="late" onEvents={{ rendered: notified, finished: notified }} />);
    const first = text(instance);
    expect(first).toContain('◆');
    const setOption = vi.spyOn(instance, 'setOption');
    const resize = vi.spyOn(instance, 'resize');
    notified.mockClear();
    painted.clear();

    await arrive();
    await frames();

    expect(text(instance)).toEqual(first);
    expect(setOption).not.toHaveBeenCalled();
    expect(resize).not.toHaveBeenCalled();
    expect(notified).not.toHaveBeenCalled();
  });

  it('leaves a paint that was already waiting, and its render events, to the next frame', async () => {
    const { instance } = await open(<EChart option={option} ariaLabel="waiting" />);
    const first = text(instance);
    const rendered = vi.fn();
    instance.on('rendered', rendered);
    painted.clear();
    instance.getZr().refresh();
    await arrive();
    expect(text(instance)).toEqual(first);
    expect(rendered).not.toHaveBeenCalled();
    await frames();
    expect(rendered).toHaveBeenCalledTimes(1);
  });

  it('reports a pointer move once, with its emphasis drawn', async () => {
    const { instance } = await open(<EChart option={{ ...option, tooltip: { trigger: 'axis' } }} ariaLabel="pointer" />);
    const emphasized: number[] = [];
    instance.on('finished', () => {
      emphasized.push(instance.getZr().storage.getDisplayList(true).filter(mark => mark.currentStates?.includes('emphasis')).length);
    });
    const [x, y] = instance.convertToPixel('grid', ['b', 1.5]);
    const move = new MouseEvent('mousemove', { bubbles: true, clientX: x, clientY: y });
    Object.defineProperties(move, { offsetX: { value: x }, offsetY: { value: y } });
    act(() => { instance.getDom().firstElementChild!.dispatchEvent(move); });
    await arrive();
    await frames();
    expect(emphasized).toHaveLength(1);
    expect(emphasized[0]).toBeGreaterThan(0);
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

  describe('while the chart still has to draw its latest scene', () => {
    const latest: EChartsCoreOption = { ...option, xAxis: { type: 'category', data: ['Latest A', 'Latest B'] } };
    const panel = (visible: boolean, next: EChartsCoreOption) => (
      <I18nProvider><div data-dock-panel=""><WorkspacePanelVisibleContext value={visible}><EChart option={next} ariaLabel="scene" /></WorkspacePanelVisibleContext></div></I18nProvider>
    );
    async function hidden() {
      const view = await open(<div data-dock-panel=""><WorkspacePanelVisibleContext value><EChart option={option} ariaLabel="scene" /></WorkspacePanelVisibleContext></div>);
      view.rerender(panel(false, option));
      await frames();
      painted.clear();
      const seen: string[][] = [];
      for (const event of ['rendered', 'finished']) view.instance.on(event, () => { seen.push(text(view.instance)); });
      return { ...view, seen };
    }

    it('publishes only the latest option when the panel is shown as the font arrives', async () => {
      const { rerender, seen } = await hidden();
      await act(async () => {
        rerender(panel(true, latest));
        await arrive();
      });
      await frames();
      expect(seen[0]).toContain('Latest A');
      expect(seen.flat()).not.toContain('a');
    });

    it('waits for a dock panel whose reveal is held until its box is measured', async () => {
      const { container, rerender, instance, seen } = await hidden();
      const dock = container.querySelector('[data-dock-panel]')!;
      deferDockPanelReveal(dock, true);
      rerender(panel(true, latest));
      await arrive();
      await frames();
      expect(text(instance)).toEqual([]);

      deferDockPanelReveal(dock, false);
      act(() => commitDockPanelGeometry([dock]));
      await frames();
      expect(seen[0]).toContain('Latest A');
      expect(seen.flat()).not.toContain('a');
    });

    it('paints at the new width when a resize waits for its frame', async () => {
      const { instance } = await open(<EChart option={option} ariaLabel="resizing" />);
      const widths: number[] = [];
      instance.on('rendered', () => { widths.push(instance.getWidth()); });
      painted.clear();
      act(() => { for (const resize of resized) resize(720); });
      await arrive();
      await frames();
      expect(widths[0]).toBe(720);
      expect(text(instance)).toContain('◆');
    });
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
    // A consumer that reads the chart in its own render event sees both canvases in the same state.
    const strips: (string[] | undefined)[] = [];
    const main = getInstanceByDom(container.querySelector<HTMLElement>('[role="img"]')!)!;
    main.on('rendered', () => { strips.push(painted.get(canvas)); });
    main.getZr().refresh();

    await arrive();
    await frames();
    expect(painted.get(canvas)).toEqual(first);
    expect(strips[0]).toEqual(first);
  });
});

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { getInstanceByDom, getInstanceById, type ECharts } from 'echarts/core';
import { I18nProvider } from '@ap/kernel';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AnalysisChart } from '../AnalysisChart';
import type { HeatmapSpec } from '../heatmapOption';

const axisSelector = '[data-heatmap-column-axis]';
const initialViewportHeight = 210;
let viewportHeight: number;
let panelWidth: number;
const observers = new Map<Element, ResizeObserverCallback>();
const paintedText = new Map<HTMLCanvasElement, string[]>();
/** The same, with the px across the canvas where each line was painted. */
const paintedLines = new Map<HTMLCanvasElement, PaintedLine[]>();
type PaintedLine = { text: string; x: number };
let letter: number;

function dimensions(element: HTMLElement) {
  const height = element.getAttribute('role') === 'img'
    ? Number.parseFloat(element.parentElement?.parentElement?.style.height || '960')
    : viewportHeight;
  return { width: panelWidth, height };
}

beforeEach(() => {
  viewportHeight = initialViewportHeight;
  panelWidth = 496;
  letter = 7;
  vi.stubGlobal('ResizeObserver', class {
    constructor(private notify: ResizeObserverCallback) {}
    observe(element: Element) { observers.set(element, this.notify); }
    disconnect() {}
  });
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return dimensions(this).width;
  });
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return dimensions(this).height;
  });
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return Number.parseFloat(this.style.height) || dimensions(this).height;
  });
  // jsdom supplies the DOM. ECharts and ZRender still lay out and paint their real Canvas scenes.
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    let shift = 0;
    return new Proxy({
      canvas: this,
      setTransform: (...matrix: number[]) => { shift = matrix[4] ?? 0; },
      fillText: (label: string, x: number) => {
        paintedLines.set(this, [...paintedLines.get(this) ?? [], { text: label, x: shift + x }]);
        const text = paintedText.get(this) ?? [];
        text.push(label);
        paintedText.set(this, text);
      },
      measureText: (label: string) => ({ width: label.length * letter }),
    }, {
      get: (target, prop) => Reflect.get(target, prop) ?? (() => undefined),
    }) as unknown as CanvasRenderingContext2D;
  });
});

afterEach(() => {
  cleanup();
  observers.clear();
  paintedText.clear();
  paintedLines.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function heatmap(columns: number, { prefix = 'Before', count = 28 }: { prefix?: string; count?: number } = {}): HeatmapSpec {
  const xLabels = Array.from({ length: columns }, (_, n) => `${prefix} ${n + 1}`);
  const yLabels = Array.from({ length: count }, (_, n) => `Row ${n + 1}`);
  return {
    kind: 'heatmap', minRowHeight: 32, xLabels, yLabels,
    cells: yLabels.flatMap(y => xLabels.map(x => ({ x, y, value: 1 }))),
  };
}

async function mount(spec: HeatmapSpec) {
  const onChange = vi.fn();
  const wrap = (next: HeatmapSpec) => <I18nProvider><AnalysisChart
    chartId="synthetic-pinned-axis" title="Synthetic heatmap" unit="s" size="fill" height={initialViewportHeight}
    spec={next} markSelection={{ keys: [], onChange }} /></I18nProvider>;
  const view = render(wrap(spec));
  const plot = await screen.findByRole('img', { name: 'Synthetic heatmap' });
  const main = await waitFor(() => {
    const engine = getInstanceByDom(plot);
    expect(engine?.getOption()).toBeDefined();
    return engine!;
  });
  return {
    ...view, main, plot, onChange,
    axis: () => view.container.querySelector<HTMLElement>(axisSelector),
    update: (next: HeatmapSpec) => view.rerender(wrap(next)),
  };
}

it('reveals a named heatmap row at its drawn position without moving focus or selecting cells', async () => {
  const spec = heatmap(4);
  const revealRow = 'Row 4';
  const view = await mount({ ...spec, revealRow });
  const axis = await waitFor(() => {
    const element = view.axis();
    expect(Boolean(element?.parentElement)).toBe(true);
    return element!;
  });
  const viewport = axis.parentElement!;
  const center = Number(view.main.convertToPixel('yAxis', revealRow));
  expect(viewport.scrollTop).toBeGreaterThan(0);
  expect(center).toBeGreaterThan(viewport.scrollTop);
  expect(center).toBeLessThan(viewport.scrollTop + viewport.clientHeight - axis.offsetHeight);
  expect(document.activeElement === viewport).toBe(false);
  expect(view.onChange).not.toHaveBeenCalled();

  viewport.scrollTop = 0;
  view.update({ ...spec, revealRow });
  expect(viewport.scrollTop).toBe(0);
});

type DisplayText = { style: { text: string; font: string; fill: string }; transform?: number[] };
/** The column names drawn, by the two letters every short form of them keeps. */
function labels(chart: ECharts, prefix: string) {
  return chart.getZr().storage.getDisplayList(true).flatMap(element => {
    const text = element as unknown as DisplayText;
    if (element.type !== 'tspan' || !text.style.text.startsWith(prefix.slice(0, 2))) return [];
    return [{ text: text.style.text, font: text.style.font, color: text.style.fill, x: text.transform?.[4] }];
  });
}

/** Each line of every column name and dot, in the order it is painted, and where. */
function columnLines(chart: ECharts): PaintedLine[] {
  type Line = { type: string; ignore?: boolean; style: { text?: string; x?: number }; transform?: number[]; parent?: { anid?: string; style: { text?: string } } };
  return (chart.getZr().storage.getDisplayList(true) as unknown as Line[]).flatMap(({ type, ignore, style, transform, parent }) =>
    type === 'tspan' && !ignore && style.text && parent?.anid?.startsWith('label_') && !parent.style.text?.startsWith('Row')
      ? [{ text: style.text, x: (transform?.[4] ?? 0) + (style.x ?? 0) }] : []);
}

async function axisOf(view: Awaited<ReturnType<typeof mount>>) {
  return waitFor(() => {
    const host = view.axis();
    expect(host?.hidden).toBe(false);
    const engine = getInstanceByDom(host!.querySelector('canvas')!);
    expect(engine).toBeDefined();
    return engine!;
  });
}

describe('overflowing heatmap column axis', () => {
  it.each([[10, 218], [10, 700], [130, 218], [130, 700]])('matches the main labels, font and x positions with %i columns at %ipx', async (columns, width) => {
    panelWidth = width;
    const view = await mount(heatmap(columns));
    const axis = await axisOf(view);
    expect(labels(axis, 'Before')).not.toHaveLength(0);
    expect(labels(axis, 'Before')).toEqual(labels(view.main, 'Before'));
    expect(columnLines(axis)).toEqual(columnLines(view.main));
    expect(paintedLines.get(view.axis()!.querySelector('canvas')!)).toEqual(columnLines(view.main));
  });

  it('paints renamed columns by the first progressive rendered frame', async () => {
    const view = await mount(heatmap(130));
    const axis = await axisOf(view);
    const canvas = view.axis()!.querySelector('canvas')!;
    expect(paintedText.get(canvas)).toEqual(expect.arrayContaining(labels(axis, 'Before').map(label => label.text)));
    paintedText.delete(canvas);
    paintedLines.delete(canvas);
    const firstPaint: { strip: PaintedLine[]; main: PaintedLine[] }[] = [];
    const finished = vi.fn();
    const snapshots: { strip: string[]; finished: number }[] = [];
    view.main.on('finished', finished);
    view.main.on('rendered', () => {
      if (!snapshots.length && labels(view.main, 'After').length) {
        // A name on two lines paints its number apart, and `labels` reads the first line.
        snapshots.push({ strip: (paintedText.get(canvas) ?? []).filter(text => text.startsWith('Af')), finished: finished.mock.calls.length });
        firstPaint.push({ strip: [...paintedLines.get(canvas) ?? []], main: columnLines(view.main) });
      }
    });
    view.update(heatmap(130, { prefix: 'After' }));
    expect(snapshots).toEqual([{ strip: labels(view.main, 'After').map(label => label.text), finished: 0 }]);
    expect(snapshots[0]?.strip).not.toHaveLength(0);
    expect(firstPaint[0]?.strip, 'every line and dot, at its place').toEqual(firstPaint[0]?.main);
  });

  it.each([true, false])('paints only the names fitted to the font that arrived, wider=%s', async wider => {
    letter = wider ? 7 : 9;
    const fonts = Object.assign(new EventTarget(), { status: 'loading', ready: new Promise(() => {}) });
    Object.defineProperty(document, 'fonts', { configurable: true, value: fonts });
    try {
      const xLabels = Array.from({ length: 14 }, (_, i) => `Chamber inspection ${i + 101}`);
      const yLabels = Array.from({ length: 28 }, (_, i) => `Row ${i + 1}`);
      const view = await mount({ kind: 'heatmap', minRowHeight: 32, xLabels, yLabels, cells: yLabels.flatMap(y => xLabels.map(x => ({ x, y, value: 1 }))) });
      await axisOf(view);
      const canvas = view.axis()!.querySelector('canvas')!;
      const before = columnLines(view.main);
      paintedLines.delete(canvas);
      letter = wider ? 9 : 7;
      act(() => { fonts.status = 'loaded'; fonts.dispatchEvent(new Event('loadingdone')); });
      await act(async () => { for (let i = 0; i < 3; i += 1) await new Promise(requestAnimationFrame); });
      const after = columnLines(view.main);
      expect(after.map(({ text }) => text)).not.toEqual(before.map(({ text }) => text));
      expect(paintedLines.get(canvas)).toEqual(after);
    } finally { cleanup(); Reflect.deleteProperty(document, 'fonts'); }
  });

  it('does no strip work when the viewport scrolls or the main plot hovers', async () => {
    const view = await mount(heatmap(10));
    const axis = await axisOf(view);
    const canvas = view.axis()!.querySelector('canvas')!;
    const before = paintedText.get(canvas)?.length ?? 0;
    expect(before).toBeGreaterThan(0);
    const setOption = vi.spyOn(axis, 'setOption');
    const repaint = vi.fn();
    axis.on('rendered', repaint);
    const hover = vi.fn();
    view.main.on('mousemove', hover);
    const viewport = view.axis()!.parentElement!;
    viewport.scrollTop = 75;
    fireEvent.scroll(viewport);
    const clientX = view.main.convertToPixel('xAxis', 'Before 1');
    const clientY = view.main.convertToPixel('yAxis', 'Row 23');
    fireEvent.mouseMove(view.plot.querySelector('canvas')!, { clientX, clientY });
    expect(hover).toHaveBeenCalledWith(expect.objectContaining({ componentType: 'series', dataIndex: 220 }));
    view.main.getZr().flush();
    axis.getZr().flush();
    expect(setOption).not.toHaveBeenCalled();
    expect(repaint).not.toHaveBeenCalled();
    expect(paintedText.get(canvas)).toHaveLength(before);
  });

  it('lays out the same axis again on panel resize', async () => {
    const view = await mount(heatmap(31));
    const axis = await axisOf(view);
    const before = labels(axis, 'Before');
    panelWidth = 318;
    act(() => observers.get(view.plot)?.([{ contentRect: dimensions(view.plot) } as ResizeObserverEntry], {} as ResizeObserver));
    await waitFor(() => expect(axis.getWidth()).toBe(panelWidth));
    expect(labels(axis, 'Before')).toEqual(labels(view.main, 'Before'));
    expect(labels(axis, 'Before')).not.toEqual(before);
    expect(columnLines(axis)).toEqual(columnLines(view.main));
  });

  it('updates the strip typography when the theme changes', async () => {
    const style = document.createElement('style');
    style.textContent = '[role=img] { --text-caption: 12px; } [data-theme=axis-test] [role=img] { --text-caption: 18px; }';
    document.head.append(style);
    const root = document.documentElement;
    try {
      const view = await mount(heatmap(10));
      const axis = await axisOf(view);
      expect(labels(axis, 'Before')[0]?.font).toContain('12px');
      act(() => root.setAttribute('data-theme', 'axis-test'));
      await waitFor(() => expect(labels(axis, 'Before')[0]?.font).toContain('18px'));
      expect(labels(axis, 'Before')).toEqual(labels(view.main, 'Before'));
    } finally {
      root.removeAttribute('data-theme');
      style.remove();
    }
  });

  it('commits only Brush row centers in the scroll window and reaches the last row', async () => {
    const view = await mount(heatmap(1));
    await axisOf(view);
    const viewport = view.axis()!.parentElement!;
    const trigger = (view.main as ECharts & { trigger(name: string, event: unknown): void }).trigger.bind(view.main);
    const commit = () => act(() => {
      trigger('brushselected', { batch: [{ selected: [{ seriesIndex: 0, dataIndex: [0, 27] }] }] });
      trigger('brushend', {});
    });
    commit();
    expect(view.onChange).toHaveBeenLastCalledWith([JSON.stringify(['Before 1', 'Row 28'])]);
    viewport.scrollTop = view.main.getHeight() - viewportHeight;
    commit();
    expect(view.onChange).toHaveBeenLastCalledWith([JSON.stringify(['Before 1', 'Row 1'])]);
  });

  it('replaces the axis drawing for a same-size data update', async () => {
    const view = await mount(heatmap(10));
    const axis = await axisOf(view);
    const canvas = view.axis()!.querySelector('canvas')!;
    paintedText.delete(canvas);
    view.update(heatmap(10, { prefix: 'Updated' }));
    axis.getZr().flush();
    const expected = labels(view.main, 'Updated').map(label => label.text);
    const drawn = paintedText.get(canvas) ?? [];
    expect(expected).not.toHaveLength(0);
    expect(drawn.some(label => label.startsWith('Before'))).toBe(false);
    expect(drawn).toEqual(expected);
    expect(drawn).toEqual(columnLines(view.main).map(({ text }) => text));
    expect(columnLines(axis)).toEqual(columnLines(view.main));
    expect(labels(axis, 'Before')).toHaveLength(0);
    expect(labels(axis, 'Updated')).toEqual(labels(view.main, 'Updated'));
    expect(labels(axis, 'Updated')).not.toHaveLength(0);
  });

  it('disposes the strip on fit, recreates it on overflow, and disposes on empty and unmount', async () => {
    const many = heatmap(10);
    const view = await mount(many);
    let axis = await axisOf(view);
    let host = view.axis()!;
    view.update(heatmap(10, { count: 2 }));
    act(() => observers.get(view.plot)?.([{ contentRect: dimensions(view.plot) } as ResizeObserverEntry], {} as ResizeObserver));
    await waitFor(() => expect(host.hidden).toBe(true));
    expect.soft(getInstanceById(axis.id), 'fit releases the axis engine').toBeUndefined();
    expect.soft(host.querySelector('canvas'), 'fit removes the axis canvas').toBeNull();
    expect(view.plot.style.clipPath).toBe('');
    await waitFor(() => expect(axis.isDisposed()).toBe(true));

    view.update(many);
    act(() => observers.get(view.plot)?.([{ contentRect: dimensions(view.plot) } as ResizeObserverEntry], {} as ResizeObserver));
    axis = await axisOf(view);
    host = view.axis()!;
    view.update({ ...many, cells: [] });
    expect.soft(getInstanceById(axis.id), 'empty data release the axis engine').toBeUndefined();
    expect.soft(host.querySelector('canvas'), 'empty data remove the axis canvas').toBeNull();
    expect(view.container.querySelector(axisSelector)).toBeNull();
    expect(axis.isDisposed()).toBe(true);

    view.update(many);
    axis = await axisOf(view);
    view.unmount();
    expect(getInstanceById(axis.id), 'unmount releases the axis engine').toBeUndefined();
    expect(axis.isDisposed()).toBe(true);
  });

  it('toggles the strip when only the scroll viewport height crosses overflow', async () => {
    const view = await mount(heatmap(10));
    const first = await axisOf(view);
    const viewport = view.axis()!.parentElement!;
    const mainSize = [view.main.getWidth(), view.main.getHeight()];
    const resizeMain = vi.spyOn(view.main, 'resize');
    const resizeViewport = (height: number) => {
      viewportHeight = height;
      const notify = observers.get(viewport);
      expect(notify).toBeDefined();
      act(() => notify!([{ contentRect: dimensions(viewport) } as ResizeObserverEntry], {} as ResizeObserver));
    };

    resizeViewport(mainSize[1]! + 1);
    expect(getInstanceById(first.id)).toBeUndefined();
    expect(view.axis()?.hidden).toBe(true);
    expect(view.plot.style.clipPath).toBe('');
    expect(labels(view.main, 'Before')).not.toHaveLength(0);

    resizeViewport(initialViewportHeight);
    const second = await axisOf(view);
    expect(second).not.toBe(first);
    expect(view.plot.style.clipPath).toMatch(/^inset/);
    expect(getInstanceByDom(view.plot)).toBe(view.main);
    expect([view.main.getWidth(), view.main.getHeight()]).toEqual(mainSize);
    expect(resizeMain).not.toHaveBeenCalled();
  });

  it('keeps the original axis and scroll window when the strip canvas has no 2D context', async () => {
    const getContext = vi.mocked(HTMLCanvasElement.prototype.getContext).getMockImplementation()!;
    const setAttribute = Element.prototype.setAttribute;
    const stripIds: string[] = [];
    let failedContexts = 0;
    vi.spyOn(Element.prototype, 'setAttribute').mockImplementation(function (this: Element, name, value) {
      if (name === '_echarts_instance_' && value && this.closest(axisSelector)) stripIds.push(value);
      setAttribute.call(this, name, value);
    });
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
      if (this.closest(axisSelector)) {
        failedContexts += 1;
        return null;
      }
      return getContext.call(this, '2d');
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const view = await mount(heatmap(1));
    view.update(heatmap(1, { prefix: 'Updated' }));
    view.update(heatmap(1, { prefix: 'Newest' }));
    expect.soft(stripIds.filter(id => getInstanceById(id))).toEqual([]);
    expect.soft(failedContexts).toBe(1);
    expect(view.axis()?.hidden).toBe(true);
    expect(view.axis()?.childElementCount).toBe(0);
    expect(view.plot.style.clipPath).toBe('');
    expect(view.plot.parentElement?.parentElement?.style.marginBottom).toBe('');
    expect(labels(view.main, 'Newest').map(label => label.text)).toEqual(['Newest 1']);

    const viewport = view.axis()!.parentElement!;
    const trigger = (view.main as ECharts & { trigger(name: string, event: unknown): void }).trigger.bind(view.main);
    const center = Number(view.main.convertToPixel('yAxis', 'Row 28'));
    viewport.scrollTop = Math.ceil(center + 1 - viewportHeight);
    act(() => {
      trigger('brushselected', { batch: [{ selected: [{ seriesIndex: 0, dataIndex: [0, 27] }] }] });
      trigger('brushend', {});
    });
    expect.soft(view.onChange).toHaveBeenLastCalledWith([JSON.stringify(['Newest 1', 'Row 28'])]);
    const tooltip = (view.main.getOption().tooltip as { position: (...args: unknown[]) => number[] | undefined }[])[0]!;
    expect(tooltip.position([90, center], null, null, null, {
      viewSize: [panelWidth, view.main.getHeight()], contentSize: [160, 83],
    })?.[1]).toBeGreaterThanOrEqual(viewport.scrollTop);
  });

  it('hides an open cell tooltip on scroll without repainting or applying strip options', async () => {
    const view = await mount(heatmap(10));
    const axis = await axisOf(view);
    const setOption = vi.spyOn(axis, 'setOption');
    const repaint = vi.fn();
    axis.on('rendered', repaint);
    const host = view.plot.parentElement!.querySelector<HTMLElement>('[data-chart-tooltip]')!;
    view.main.dispatchAction({ type: 'showTip', seriesIndex: 0, dataIndex: 270 });
    const tip = await waitFor(() => {
      const element = host.querySelector<HTMLElement>('div');
      expect(element?.textContent).toContain('Row 28');
      expect(Array.from(host.children).find(child => child instanceof HTMLElement
        && child.style.display !== 'none' && child.style.visibility !== 'hidden' && child.style.opacity !== '0')).toBe(element);
      return element!;
    });
    expect(tip.style.display).not.toBe('none');
    view.main.dispatchAction({ type: 'showTip', seriesIndex: 0, dataIndex: 220 });
    expect(tip.textContent).toContain('Row 23');
    expect(tip.style.display).not.toBe('none');
    expect(tip.style.visibility).not.toBe('hidden');
    expect(tip.style.opacity).not.toBe('0');
    expect.soft(tip.style.transition).not.toMatch(/opacity|visibility/);

    const viewport = view.axis()!.parentElement!;
    viewport.scrollTop = 75;
    fireEvent.scroll(viewport);
    expect.soft(tip.style.display).toBe('none');
    expect.soft(Array.from(host.children).find(child => child instanceof HTMLElement
      && child.style.display !== 'none' && child.style.visibility !== 'hidden' && child.style.opacity !== '0')).toBeUndefined();
    view.main.dispatchAction({ type: 'showTip', seriesIndex: 0, dataIndex: 210 });
    expect(tip.style.display).not.toBe('none');
    expect(tip.textContent).toContain('Row 22');
    expect(Array.from(host.children).find(child => child instanceof HTMLElement
      && child.style.display !== 'none' && child.style.visibility !== 'hidden' && child.style.opacity !== '0')).toBe(tip);
    axis.getZr().flush();
    expect(setOption).not.toHaveBeenCalled();
    expect(repaint).not.toHaveBeenCalled();
  });

  it('leaves the full plot unclipped when the first main canvas draw fails', async () => {
    const getContext = vi.mocked(HTMLCanvasElement.prototype.getContext).getMockImplementation()!;
    let plot: HTMLElement | null = null;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
      const context = getContext.call(this, '2d');
      if (!context) return context;
      return new Proxy(context, {
        get: (target, prop) => {
          if (prop === 'clearRect') return () => {
            plot = document.querySelector<HTMLElement>('[role=img][aria-label="Synthetic failed heatmap"]');
            throw new Error('Synthetic first canvas draw failure');
          };
          return Reflect.get(target, prop);
        },
      });
    });
    const view = render(<I18nProvider><AnalysisChart
      chartId="synthetic-failed-axis" title="Synthetic failed heatmap" unit="s" size="fill" height={viewportHeight}
      spec={heatmap(10)} /></I18nProvider>);
    await waitFor(() => expect(plot).not.toBeNull());
    expect(plot!.style.clipPath).toBe('');
    expect(view.container.querySelector(axisSelector)).toBeNull();
    expect(getInstanceByDom(plot!)).toBeUndefined();
  });

  it('fits the wrapped tooltip at both scroll limits without clipping its host', async () => {
    const view = await mount(heatmap(10));
    const tooltip = (view.main.getOption().tooltip as { position?: (...args: unknown[]) => number[] | undefined }[])[0]!;
    expect(tooltip.position).toBeTypeOf('function');
    await axisOf(view);
    const viewport = view.axis()!.parentElement!;
    const height = view.main.getHeight();
    const details = { viewSize: [panelWidth, height], contentSize: [160, 83] };
    for (const top of [0, height - viewportHeight]) {
      viewport.scrollTop = top;
      const position = tooltip.position!([90, top + viewportHeight - 32], null, null, null, details);
      expect(position?.[1]).toBeGreaterThanOrEqual(top);
      expect(position![1]! + details.contentSize[1]!).toBeLessThanOrEqual(top + viewportHeight);
    }
    expect(view.plot.style.clipPath).toMatch(/^inset/);
    const host = view.plot.parentElement!.querySelector<HTMLElement>('[data-chart-tooltip]')!;
    expect(host.style.clipPath).toBe('');
    expect(host.parentElement).toBe(view.plot.parentElement);

    view.update(heatmap(10, { count: 2 }));
    act(() => observers.get(view.plot)?.([{ contentRect: dimensions(view.plot) } as ResizeObserverEntry], {} as ResizeObserver));
    await waitFor(() => expect(view.plot.style.clipPath).toBe(''));
    expect(tooltip.position!([90, 50], null, null, null, details)).toBeUndefined();
  });
});

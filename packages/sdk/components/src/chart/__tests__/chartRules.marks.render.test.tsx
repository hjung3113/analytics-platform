import * as echarts from 'echarts/core';
import type { EChartsCoreOption } from 'echarts/core';
import { BarChart, CustomChart, HeatmapChart, LineChart, ScatterChart } from 'echarts/charts';
import { GridComponent, TooltipComponent, VisualMapComponent } from 'echarts/components';
import { LabelLayout } from 'echarts/features';
import { SVGRenderer } from 'echarts/renderers';
import { Profiler } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { readColorToken } from '@ap/ui/theme';
import { baselineInput } from '../__fixtures__/baselineInput';
import { buildChartOption } from '../buildChartOption';
import { CHART_ECHARTS_THEME, CHART_MARKS, paintDensityStrip } from '../chartMarks';
import { heatmapStatusLabelSize, statusColor, type ChartStatus } from '../chartStatus';
import { buildHeatmapOption } from '../heatmapOption';
import { histogramData } from '../histogram';
import { LaneTimeline } from '../LaneTimeline';
import { OrderedIntervalTrack } from '../OrderedIntervalTrack';
import { scatterData } from '../scatterOption';
import { installTestMeasure, rooted } from './drawnText';

installTestMeasure();
echarts.use([BarChart, CustomChart, HeatmapChart, LineChart, ScatterChart, GridComponent, TooltipComponent, VisualMapComponent, LabelLayout, SVGRenderer]);

type DrawOp =
  | { op: 'fillRect'; x: number; y: number; w: number; h: number; fill: string }
  | { op: 'strokeRect'; x: number; y: number; w: number; h: number; stroke: string; lineWidth: number }
  | { op: 'roundRect'; x: number; y: number; w: number; h: number }
  | { op: 'stroke'; stroke: string; lineWidth: number }
  | { op: 'fillText'; text: string; x: number; y: number };

function makeCanvasRecorder() {
  const opsByCanvas = new Map<HTMLCanvasElement, DrawOp[]>();
  const getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    let list = opsByCanvas.get(this);
    if (!list) {
      list = [];
      opsByCanvas.set(this, list);
    }
    const ctx = {
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      globalAlpha: 1,
      font: '',
      textBaseline: 'alphabetic',
      setTransform: vi.fn(),
      clearRect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      closePath: vi.fn(),
      rect: vi.fn(),
      clip: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      setLineDash: vi.fn(),
      measureText: (text: string) => ({ width: text.length * 7 }),
      fill: vi.fn(),
      fillRect(x: number, y: number, w: number, h: number) {
        list!.push({ op: 'fillRect', x, y, w, h, fill: String(ctx.fillStyle) });
      },
      strokeRect(x: number, y: number, w: number, h: number) {
        list!.push({ op: 'strokeRect', x, y, w, h, stroke: String(ctx.strokeStyle), lineWidth: ctx.lineWidth });
      },
      roundRect(x: number, y: number, w: number, h: number) {
        list!.push({ op: 'roundRect', x, y, w, h });
      },
      stroke() {
        list!.push({ op: 'stroke', stroke: String(ctx.strokeStyle), lineWidth: ctx.lineWidth });
      },
      fillText(text: string, x: number, y: number) {
        list!.push({ op: 'fillText', text, x, y });
      },
    };
    return ctx as unknown as CanvasRenderingContext2D;
  });
  return { opsByCanvas, restore: () => getContext.mockRestore() };
}

function renderSvg(option: EChartsCoreOption, width = 560, height = 280): string {
  const chart = echarts.init(null, CHART_ECHARTS_THEME, { renderer: 'svg', ssr: true, width, height });
  try {
    chart.setOption(rooted(option));
    return chart.renderToSVGString();
  } finally {
    chart.dispose();
  }
}

describe('#4560 rule 11 — marks without a meaning (D1, D2, D3)', () => {
  const originalResizeObserver = globalThis.ResizeObserver;
  const originalRaf = window.requestAnimationFrame;
  const originalCaf = window.cancelAnimationFrame;
  let rafQueue: FrameRequestCallback[] = [];
  let recorder: ReturnType<typeof makeCanvasRecorder>;

  beforeEach(() => {
    rafQueue = [];
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      disconnect() {}
    });
    window.requestAnimationFrame = cb => {
      rafQueue.push(cb);
      return rafQueue.length;
    };
    window.cancelAnimationFrame = vi.fn();
    recorder = makeCanvasRecorder();
  });

  afterEach(() => {
    recorder.restore();
    cleanup();
    globalThis.ResizeObserver = originalResizeObserver;
    window.requestAnimationFrame = originalRaf;
    window.cancelAnimationFrame = originalCaf;
  });

  const flushRaf = () => {
    act(() => {
      while (rafQueue.length) {
        const next = rafQueue.shift();
        next?.(0);
      }
    });
  };

  describe('D1. Event counts above lanes and ordered track (pick 5)', () => {
    const lanes = [
      { id: 'l1', label: 'Lane 1', segments: [{ id: 's1', start: 0, end: 100 }] },
    ];
    const orderedBase = {
      ariaLabel: 'Ordered',
      domain: [0, 100] as [number, number],
      lanes: [{ laneKey: 'l1', label: 'Lane 1' }],
      states: { ok: { label: '정상', colorToken: 'chart-series-1' as const } },
    };

    it('LaneTimeline draws event counts in neutral text-muted (never series colour) with 1px gap between touching bars, and shows the key iff counts exist', () => {
      const neutral = readColorToken('text-muted');
      const seriesBlue = readColorToken('chart-series-1');

      const { container, rerender } = render(
        <I18nProvider>
          <LaneTimeline ariaLabel="Lanes" lanes={lanes} densityInstants={[1, 2, 10, 11, 20]} />
        </I18nProvider>,
      );
      flushRaf();

      const axisCanvas = container.querySelector('canvas[aria-hidden]') as HTMLCanvasElement;
      const axisFills = (recorder.opsByCanvas.get(axisCanvas) ?? []).filter(
        (op): op is Extract<DrawOp, { op: 'fillRect' }> => op.op === 'fillRect' && op.h > 0,
      );
      expect(axisFills.length).toBeGreaterThan(0);
      expect(axisFills.every(op => op.fill === neutral)).toBe(true);
      expect(axisFills.some(op => op.fill === seriesBlue)).toBe(false);

      // Legend key «사건 수» with ChartLegendSample kind="event-count"
      expect(screen.getByText('사건 수')).toBeInTheDocument();
      expect(container.querySelector('[data-legend-sample="event-count"]')).not.toBeNull();

      // Zooming in does not drop the key (consistent with slice A)
      fireEvent.click(screen.getByRole('button', { name: '확대' }));
      flushRaf();
      expect(screen.getByText('사건 수')).toBeInTheDocument();

      // Without densityInstants: no strip and no key
      rerender(
        <I18nProvider>
          <LaneTimeline ariaLabel="Lanes" lanes={lanes} />
        </I18nProvider>,
      );
      flushRaf();
      expect(screen.queryByText('사건 수')).toBeNull();
      expect(container.querySelector('[data-legend-sample="event-count"]')).toBeNull();
    });

    it('paintDensityStrip applies 1px gap for bins >= 6px and omits the gap below 6px', () => {
      const drawn: [number, number, number, number][] = [];
      const ctx = {
        fillStyle: '',
        fillRect: (x: number, y: number, w: number, h: number) => drawn.push([x, y, w, h]),
      } as unknown as CanvasRenderingContext2D;

      paintDensityStrip(ctx, [2, 4, 0, 1], { left: 10, bottom: 20, width: 32, height: 8, fill: 'rgb(91,102,120)' });
      // step = 8 >= 6: bar 0 touches bar 1 -> width 7 (1px gap), bar 1 does not touch bar 2 -> width 8, bar 2 skipped, bar 3 -> width 8
      expect(drawn).toEqual([
        [10, 16, 7, 4],
        [18, 12, 8, 8],
        [34, 18, 8, 2],
      ]);

      drawn.length = 0;
      paintDensityStrip(ctx, [2, 4], { left: 10, bottom: 20, width: 10, height: 8, fill: 'rgb(91,102,120)' });
      // step = 5 < 6: no gap
      expect(drawn).toEqual([
        [10, 16, 5, 4],
        [15, 12, 5, 8],
      ]);

      drawn.length = 0;
      paintDensityStrip(ctx, [0, 0], { left: 10, bottom: 20, width: 16, height: 8, fill: 'rgb(91,102,120)' });
      expect(drawn).toEqual([]);
    });

    it('LaneTimeline puts a 1px gap between touching bars when bin width >= 6px', () => {
      const { container } = render(
        <I18nProvider>
          <LaneTimeline ariaLabel="Lanes" lanes={lanes} densityInstants={[0, 2, 4, 6, 8, 10]} />
        </I18nProvider>,
      );
      flushRaf();

      const axisCanvas = container.querySelector('canvas[aria-hidden]') as HTMLCanvasElement;
      const bars = (recorder.opsByCanvas.get(axisCanvas) ?? [])
        .filter((op): op is Extract<DrawOp, { op: 'fillRect' }> => op.op === 'fillRect' && op.h > 0)
        .sort((a, b) => a.x - b.x);
      // Adjacent non-empty bars have a 1px gap between them
      const touchingPairs = bars.slice(0, -1).filter((bar, i) => {
        const next = bars[i + 1]!;
        return next.x - (bar.x + bar.w) < 4;
      });
      expect(touchingPairs.length).toBeGreaterThan(0);
      for (const bar of touchingPairs) {
        const next = bars[bars.indexOf(bar) + 1]!;
        expect(next.x - (bar.x + bar.w)).toBeCloseTo(CHART_MARKS.pieceGap, 5);
      }
    });

    it('OrderedIntervalTrack draws point event counts in neutral text-muted with 1px gap, shows the key iff points exist, and uses «사건 수» in help text', () => {
      const neutral = readColorToken('text-muted');
      const seriesBlue = readColorToken('chart-series-1');
      const pointItems = [
        { id: 'p1', laneKey: 'l1', label: 'P1', kind: 'point' as const, state: 'ok', orderStart: 1 },
        { id: 'p2', laneKey: 'l1', label: 'P2', kind: 'point' as const, state: 'ok', orderStart: 3 },
        { id: 'p3', laneKey: 'l1', label: 'P3', kind: 'point' as const, state: 'ok', orderStart: 100 },
      ];

      const { container, rerender } = render(
        <I18nProvider>
          <OrderedIntervalTrack {...orderedBase} items={pointItems} />
        </I18nProvider>,
      );

      const axisCanvas = container.querySelector('canvas[aria-hidden]') as HTMLCanvasElement;
      const axisFills = (recorder.opsByCanvas.get(axisCanvas) ?? []).filter(
        (op): op is Extract<DrawOp, { op: 'fillRect' }> => op.op === 'fillRect' && op.h > 0,
      );
      expect(axisFills.length).toBeGreaterThan(0);
      expect(axisFills.every(op => op.fill === neutral)).toBe(true);
      expect(axisFills.some(op => op.fill === seriesBlue)).toBe(false);

      // Legend key «사건 수» + sample
      expect(screen.getByText('사건 수')).toBeInTheDocument();
      expect(container.querySelector('[data-legend-sample="event-count"]')).not.toBeNull();

      // Help text uses «사건 수», not «밀도로 표시»
      const helpNode = container.querySelector('p.sr-only');
      expect(helpNode?.textContent).toContain('사건 수');
      expect(helpNode?.textContent).not.toContain('밀도로 표시');

      // Intervals only (no points): no strip and no «사건 수» key
      rerender(
        <I18nProvider>
          <OrderedIntervalTrack
            {...orderedBase}
            items={[{ id: 'i1', laneKey: 'l1', label: 'I1', kind: 'interval', state: 'ok', orderStart: 10, orderEnd: 40 }]}
          />
        </I18nProvider>,
      );
      expect(screen.queryByText('사건 수')).toBeNull();
      expect(container.querySelector('[data-legend-sample="event-count"]')).toBeNull();
    });

    it('C14: OrderedIntervalTrack hides «사건 수» in table view and makes it invisible/aria-hidden when zoomed to a window without points', () => {
      const pointItems = [
        { id: 'p1', laneKey: 'l1', label: 'P1', kind: 'point' as const, state: 'ok', orderStart: 5 },
      ];
      const tree = (items: typeof pointItems) => <I18nProvider><OrderedIntervalTrack {...orderedBase} items={items} /></I18nProvider>;
      const { container, rerender } = render(tree(pointItems));

      // Visible initially
      const keyInitial = screen.getByText('사건 수');
      expect(keyInitial).not.toHaveClass('invisible');
      expect(keyInitial).not.toHaveAttribute('aria-hidden', 'true');

      // Table view removes the strip -> no key
      fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
      expect(screen.queryByText('사건 수')).toBeNull();
      expect(container.querySelector('[data-legend-sample="event-count"]')).toBeNull();

      // Closing table restores the strip and the key
      fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
      expect(screen.getByText('사건 수')).not.toHaveClass('invisible');

      // Zooming in once moves view from [0, 100] to [10, 90], excluding point at 5:
      // key becomes invisible & aria-hidden while keeping its line height
      fireEvent.click(screen.getByRole('button', { name: '확대' }));
      const keyEmpty = screen.getByText('사건 수');
      expect(keyEmpty).toHaveClass('invisible');
      expect(keyEmpty).toHaveAttribute('aria-hidden', 'true');

      // New data outside the same window draws no strip either
      rerender(tree([...pointItems, { id: 'p2', laneKey: 'l1', label: 'P2', kind: 'point' as const, state: 'ok', orderStart: 6 }]));
      expect(screen.getByText('사건 수')).toHaveClass('invisible');

      // Zoom reset restores the visible key
      fireEvent.click(screen.getByRole('button', { name: '확대 초기화' }));
      const keyRestored = screen.getByText('사건 수');
      expect(keyRestored).not.toHaveClass('invisible');
      expect(keyRestored).not.toHaveAttribute('aria-hidden', 'true');
    });

    it('C14: LaneTimeline hides «사건 수» with invisible+aria-hidden in an empty zoom window and only re-renders on some<->none transitions', () => {
      let renders = 0;
      render(
        <I18nProvider>
          <Profiler id="lane" onRender={() => { renders += 1; }}>
            <LaneTimeline ariaLabel="Lanes" lanes={lanes} densityInstants={[1, 2, 18]} />
          </Profiler>
        </I18nProvider>,
      );
      flushRaf();
      const keyEl = () => screen.getByText('사건 수');
      expect(keyEl()).not.toHaveClass('invisible');
      expect(keyEl()).not.toHaveAttribute('aria-hidden', 'true');

      const zoomIn = screen.getByRole('button', { name: '확대' });
      const reset = screen.getByRole('button', { name: '확대 초기화' });

      // 1st zoom -> [10, 90]: still contains 18 (some -> some): 0 extra React renders
      const beforeFirstZoom = renders;
      fireEvent.click(zoomIn);
      flushRaf();
      expect(keyEl()).not.toHaveClass('invisible');
      expect(renders).toBe(beforeFirstZoom);

      // 2nd zoom -> [18, 82]: still contains 18 (some -> some): 0 extra React renders
      fireEvent.click(zoomIn);
      flushRaf();
      expect(keyEl()).not.toHaveClass('invisible');
      expect(renders).toBe(beforeFirstZoom);

      // 3rd zoom -> [24.4, 75.6]: 0 counts in window (some -> none): invisible + aria-hidden
      fireEvent.click(zoomIn);
      flushRaf();
      expect(keyEl()).toHaveClass('invisible');
      expect(keyEl()).toHaveAttribute('aria-hidden', 'true');

      // 4th zoom -> still empty (none -> none): 0 extra React renders
      const afterEmpty = renders;
      fireEvent.click(zoomIn);
      flushRaf();
      expect(keyEl()).toHaveClass('invisible');
      expect(renders).toBe(afterEmpty);

      // Reset -> [0, 100]: counts return (none -> some): visible again
      fireEvent.click(reset);
      flushRaf();
      expect(keyEl()).not.toHaveClass('invisible');
      expect(keyEl()).not.toHaveAttribute('aria-hidden', 'true');
    });

    it('quiet LaneTimeline draws no density strip and shows no «사건 수» key', () => {
      const { container } = render(
        <I18nProvider>
          <LaneTimeline ariaLabel="Quiet Lanes" lanes={lanes} densityInstants={[1, 2, 10, 20]} quiet />
        </I18nProvider>,
      );
      flushRaf();

      const axisCanvas = container.querySelector('canvas[aria-hidden]') as HTMLCanvasElement;
      const axisFills = (recorder.opsByCanvas.get(axisCanvas) ?? []).filter(
        (op): op is Extract<DrawOp, { op: 'fillRect' }> => op.op === 'fillRect' && op.h > 0,
      );
      expect(axisFills).toHaveLength(0);
      expect(screen.queryByText('사건 수')).toBeNull();
      expect(container.querySelector('[data-legend-sample="event-count"]')).toBeNull();
    });

    it('OrderedIntervalTrack does not re-sort items or point orders on zoom steps', () => {
      const pointItems = [
        { id: 'p3', laneKey: 'l1', label: 'P3', kind: 'point' as const, state: 'ok', orderStart: 90 },
        { id: 'p1', laneKey: 'l1', label: 'P1', kind: 'point' as const, state: 'ok', orderStart: 10 },
        { id: 'p2', laneKey: 'l1', label: 'P2', kind: 'point' as const, state: 'ok', orderStart: 50 },
      ];
      render(
        <I18nProvider>
          <OrderedIntervalTrack {...orderedBase} items={pointItems} />
        </I18nProvider>,
      );

      const sortSpy = vi.spyOn(Array.prototype, 'sort');
      try {
        const zoomIn = screen.getByRole('button', { name: '확대' });
        fireEvent.click(zoomIn);
        fireEvent.click(zoomIn);
        fireEvent.click(zoomIn);
        expect(sortSpy).toHaveBeenCalledTimes(0);
      } finally {
        sortSpy.mockRestore();
      }
    });
  });

  describe('D2. Focus look in OrderedIntervalTrack replaces ▾', () => {
    const orderedBase = {
      ariaLabel: 'Ordered',
      domain: [0, 100] as [number, number],
      lanes: [{ laneKey: 'l1', label: 'Lane 1' }],
      states: { ok: { label: '정상', colorToken: 'chart-series-1' as const } },
      items: [
        { id: 'i1', laneKey: 'l1', label: 'Interval 1', kind: 'interval' as const, state: 'ok', orderStart: 10, orderEnd: 40 },
        { id: 'p1', laneKey: 'l1', label: 'Point 1', kind: 'point' as const, state: 'ok', orderStart: 60 },
      ],
    };

    it('never draws ▾, draws no focus ring when unfocused, and draws a 2px focus-ring outline only while keyboard-focused (intervals and points)', () => {
      const focusRing = readColorToken('focus-ring');
      const cardSurface = readColorToken('surface-card');

      const { container } = render(
        <I18nProvider>
          <OrderedIntervalTrack {...orderedBase} />
        </I18nProvider>,
      );

      const plotCanvas = container.querySelector('canvas[role="img"]') as HTMLCanvasElement;
      const ops = () => recorder.opsByCanvas.get(plotCanvas) ?? [];

      // Unfocused: never draws ▾ and never draws focus-ring
      expect(ops().some(op => op.op === 'fillText' && op.text === '▾')).toBe(false);
      expect(ops().some(op => (op.op === 'stroke' || op.op === 'strokeRect') && op.stroke === focusRing && op.lineWidth === 2)).toBe(false);
      // Summary line naming the item stays as it is
      expect(container.querySelector('output')?.textContent).toContain('Interval 1');

      // Keyboard focus on the track region -> draws card gap + 2px focus-ring outline around interval
      const region = screen.getByRole('region', { name: 'Ordered' });
      recorder.opsByCanvas.set(plotCanvas, []);
      fireEvent.focus(region);
      const intervalOps = ops();
      expect(intervalOps.some(op => op.op === 'fillText' && op.text === '▾')).toBe(false);
      const focusStrokes = intervalOps.filter(
        (op): op is Extract<DrawOp, { op: 'stroke' | 'strokeRect' }> => (op.op === 'stroke' || op.op === 'strokeRect'),
      );
      const ringIdx = focusStrokes.findIndex(op => op.stroke === focusRing && op.lineWidth === 2);
      expect(ringIdx).toBeGreaterThan(0);
      expect(focusStrokes[ringIdx - 1]).toEqual(expect.objectContaining({ stroke: cardSurface, lineWidth: 4 }));

      // ArrowRight moves focus to the point -> draws card gap + 2px focus-ring outline around point
      recorder.opsByCanvas.set(plotCanvas, []);
      fireEvent.keyDown(region, { key: 'ArrowRight' });
      const pointOps = ops();
      expect(pointOps.some(op => op.op === 'fillText' && op.text === '▾')).toBe(false);
      const pointStrokes = pointOps.filter(
        (op): op is Extract<DrawOp, { op: 'stroke' | 'strokeRect' }> => (op.op === 'stroke' || op.op === 'strokeRect'),
      );
      const pointRingIdx = pointStrokes.findIndex(op => op.stroke === focusRing && op.lineWidth === 2);
      expect(pointRingIdx).toBeGreaterThan(0);
      expect(pointStrokes[pointRingIdx - 1]).toEqual(expect.objectContaining({ stroke: cardSurface, lineWidth: 4 }));

      // Blur removes the focus ring
      recorder.opsByCanvas.set(plotCanvas, []);
      fireEvent.blur(region);
      expect(ops().some(op => (op.op === 'stroke' || op.op === 'strokeRect') && op.stroke === focusRing && op.lineWidth === 2)).toBe(false);
    });

    it('C13: toolbar click does not suppress Shift+Tab focus ring, and pointer press on plot clears ring until next key', () => {
      const focusRing = readColorToken('focus-ring');
      const { container } = render(
        <I18nProvider>
          <OrderedIntervalTrack {...orderedBase} />
        </I18nProvider>,
      );

      const region = screen.getByRole('region', { name: 'Ordered' });
      const plotCanvas = container.querySelector('canvas[role="img"]') as HTMLCanvasElement;
      const hasFocusRing = () =>
        (recorder.opsByCanvas.get(plotCanvas) ?? []).some(
          op => (op.op === 'stroke' || op.op === 'strokeRect') && op.stroke === focusRing && op.lineWidth === 2,
        );

      // 1. Tab into the track -> ring
      recorder.opsByCanvas.set(plotCanvas, []);
      fireEvent.keyDown(document, { key: 'Tab' });
      fireEvent.focus(region);
      expect(hasFocusRing()).toBe(true);

      // 2. Focus toolbar button, click that already-focused button, Shift+Tab back -> ring
      const helpBtn = screen.getByRole('button', { name: '조작 방법' });
      fireEvent.blur(region);
      fireEvent.focus(helpBtn);
      fireEvent.pointerDown(helpBtn);
      fireEvent.click(helpBtn);
      recorder.opsByCanvas.set(plotCanvas, []);
      fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
      fireEvent.focus(region);
      expect(hasFocusRing()).toBe(true);

      // 3. Click an empty place of the plot while track keeps focus -> repaints with no ring
      recorder.opsByCanvas.set(plotCanvas, []);
      fireEvent.pointerDown(plotCanvas, { button: 0, clientX: 300, clientY: 12, pointerId: 1 });
      expect((recorder.opsByCanvas.get(plotCanvas) ?? []).length).toBeGreaterThan(0);
      expect(hasFocusRing()).toBe(false);

      // 4. Arrow key restores ring
      recorder.opsByCanvas.set(plotCanvas, []);
      fireEvent.keyDown(region, { key: 'ArrowRight' });
      expect(hasFocusRing()).toBe(true);
    });
  });

  describe('D3. Status glyph on a chart equals the glyph in its key (no 1px status-coloured frame)', () => {
    const warn: ChartStatus = { tone: 'warning', label: '주의', reason: 'PM' };
    const danger: ChartStatus = { tone: 'danger', label: '경고', reason: 'Limit' };

    function statusGlyphFramePaths(svg: string, status: ChartStatus): string[] {
      const color = statusColor(status);
      const surface = readColorToken('surface-card');
      // ZRender exports a rich text background box as a <path> with fill=surface-card and (when framed) stroke=statusColor
      return [...svg.matchAll(/<path[^>]*>/g)]
        .map(m => m[0])
        .filter(tag => tag.includes(`fill="${surface}"`) && tag.includes(`stroke="${color}"`));
    }

    function statusGlyphBackings(svg: string): string[] {
      const surface = readColorToken('surface-card');
      return [...svg.matchAll(/<path[^>]*>/g)]
        .map(m => m[0])
        .filter(tag => tag.includes(`fill="${surface}"`) && !tag.includes('fill="none"'));
    }

    it('drops the 1px status-coloured frame while keeping the card-coloured backing in Frame bar, Frame line, heatmap, histogram and scatter SVGs', () => {
      const cases: [string, EChartsCoreOption, ChartStatus][] = [
        [
          'Frame bar',
          buildChartOption(baselineInput({
            displayed: [{ id: 's1', name: 'S1', color: 'chart-series-1', kind: 'bar', points: [['A', 10], ['B', 20]] }],
            categories: ['A', 'B'],
            pointStatus: ({ x }) => (x === 'A' ? danger : undefined),
          })),
          danger,
        ],
        [
          'Frame line',
          buildChartOption(baselineInput({
            displayed: [{ id: 's1', name: 'S1', color: 'chart-series-1', kind: 'line', points: [['A', 10], ['B', 20]] }],
            categories: ['A', 'B'],
            pointStatus: ({ x }) => (x === 'A' ? warn : undefined),
          })),
          warn,
        ],
        [
          'Heatmap',
          buildHeatmapOption({
            spec: {
              kind: 'heatmap',
              xLabels: ['X1', 'X2'],
              yLabels: ['Y1'],
              cells: [{ x: 'X1', y: 'Y1', value: 10, status: danger }, { x: 'X2', y: 'Y1', value: 20 }],
            },
            cells: [{ x: 'X1', y: 'Y1', value: 10, status: danger }, { x: 'X2', y: 'Y1', value: 20 }],
            rows: [],
            scale: undefined,
            validThreshold: true,
            ramp: undefined,
            plotSize: { width: 560, height: 280 },
            heatmapGrid: null,
            rowFloor: undefined,
            effectiveControlledKey: null,
            isOutlinedKey: () => false,
            valueText: v => (v === null ? '' : String(v)),
            unit: 'ea',
          }),
          danger,
        ],
        [
          'Histogram',
          histogramData({
            kind: 'histogram',
            xLabel: 'Value',
            xUnit: 'ms',
            bins: [{ start: 0, end: 10, count: 5 }, { start: 10, end: 20, count: 8 }],
            binStatus: bin => (bin.start === 0 ? warn : undefined),
          }, 'ko').option([]),
          warn,
        ],
        [
          'Scatter',
          scatterData({
            kind: 'scatter',
            xLabel: 'X',
            xUnit: 's',
            yLabel: 'Y',
            points: [{ id: 'p1', x: 1, y: 2, status: danger }, { id: 'p2', x: 2, y: 4 }],
          }, 'ko', 'ms').option([]),
          danger,
        ],
      ];

      for (const [name, option, status] of cases) {
        const svg = renderSvg(option);
        expect(statusGlyphFramePaths(svg, status), `${name} must not draw a status-coloured frame around the glyph`).toEqual([]);
        expect(statusGlyphBackings(svg).length, `${name} must keep the card-coloured backing`).toBeGreaterThan(0);
      }
    });

    it('heatmapStatusLabelSize reserves padding without the removed 1px border', () => {
      const font = { fontSize: 12, fontFamily: 'sans-serif', fontWeight: 400 };
      const size = heatmapStatusLabelSize(undefined, danger, font, () => 12);
      // 12px glyph + 2 * 2px horizontal padding, height = lineHeight (no +2px border)
      expect(size.width).toBe(16);
      expect(size.height).toBe(12);
    });
  });
});

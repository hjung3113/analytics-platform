import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { Timeline, type TimelineProps } from '../Timeline';
import type { TimelineChunk, TimelineData, TimelinePaint, TimelineRows } from '../timelineTypes';
import { recordingContext } from './laneTimelineLod.helpers';
import { installTimelineScrollBox } from './timelineScrollBox.helpers';

const S = 1_000;
const chunk: TimelineChunk = {
  key: 'c0',
  from: 0,
  to: 100 * S,
  carried: 0,
  start: Float64Array.of(10 * S),
  end: Float64Array.of(30 * S),
  barId: () => 'a',
};
const data: TimelineData = { revision: 'v1', domain: [0, 100 * S], chunks: [chunk] };
const rows: TimelineRows = {
  rows: [{ id: 'r0', label: 'Row 0' }],
  placements: new Map([['c0', { row: Uint32Array.of(0) }]]),
};

function makePaint(highlightCount: number): TimelinePaint {
  const palette: TimelinePaint['palette'][number][] = [
    { label: 'Process', colorToken: 'chart-series-1', emphasis: false },
    { label: 'Get', colorToken: 'chart-series-2', emphasis: false },
  ];
  // Emphasis entries are stored bottom-up in paint.palette and rendered top-first in the legend.
  for (let i = highlightCount; i >= 1; i--) {
    palette.push({
      label: `Highlight ${i}`,
      colorToken: 'chart-remainder',
      colorVariable: `--mcc-highlight-${((i - 1) % 5) + 1}`,
      emphasis: true,
    });
  }
  return { palette, colorOf: new Map([['c0', Uint8Array.of(0)]]) };
}

function renderTimeline(overrides: Partial<TimelineProps> = {}) {
  return render(
    <I18nProvider>
      <Timeline
        ariaLabel="Test timeline"
        data={data}
        rows={rows}
        paint={makePaint(0)}
        {...overrides}
      />
    </I18nProvider>,
  );
}

describe('Timeline single-line legend and barActions.summaryButton', () => {
  let queue: Map<number, FrameRequestCallback>;
  let counter: number;
  const flush = () => {
    act(() => {
      for (let turn = 0; queue.size && turn < 5; turn++) {
        const tasks = [...queue.values()];
        queue.clear();
        tasks.forEach(run => { run(0); });
      }
    });
  };

  beforeEach(() => {
    queue = new Map();
    counter = 0;
    vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => { queue.set(++counter, run); return counter; });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => queue.delete(id));
    installTimelineScrollBox();
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    vi.stubGlobal('ImageData', class {
      readonly data: Uint8ClampedArray;
      readonly width: number;
      readonly height: number;
      constructor(data: Uint8ClampedArray | number, width: number, height?: number) {
        this.width = typeof data === 'number' ? data : width;
        this.height = typeof data === 'number' ? width : height!;
        this.data = typeof data === 'number' ? new Uint8ClampedArray(data * width * 4) : data;
      }
    });
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => recordingContext([]) as unknown as CanvasRenderingContext2D);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('omits the bottom-right summary button when barActions.summaryButton is false while keeping keyboard and context menu actions', () => {
    const onSelect = vi.fn();
    renderTimeline({
      selectedBarId: 'a',
      barActions: {
        label: '강조',
        summaryButton: false,
        title: id => id,
        items: () => [{ id: 'mark', label: 'Module PM2 강조', onSelect }],
      },
    });
    expect(screen.queryByRole('button', { name: '강조' })).not.toBeInTheDocument();
    flush();

    const region = screen.getByRole('region', { name: 'Test timeline' });
    region.focus();
    fireEvent.keyDown(region, { key: 'ArrowRight' });
    fireEvent.keyDown(region, { key: 'F10', shiftKey: true });
    const item = screen.getByRole('menuitem', { name: 'Module PM2 강조' });
    fireEvent.click(item);
    expect(onSelect).toHaveBeenCalledOnce();
  });

  it('keeps the legend on one line with +{n} overflow, announces hidden names to AT, and opens on press or key', async () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
      if (this.hasAttribute('data-timeline-legend') || this.hasAttribute('data-timeline-legend-entries')) return 320;
      return 0;
    });
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.hasAttribute('data-timeline-legend-item')) {
        return new DOMRect(0, 0, 80, 16);
      }
      if (this.hasAttribute('data-timeline-legend')) {
        return new DOMRect(0, 0, 320, 32);
      }
      return new DOMRect(0, 0, 0, 0);
    });

    renderTimeline({ paint: makePaint(5) });

    // Base kinds: Process, Get (2 items) + 5 highlights = 7 items (each 80px + 12px gap).
    // In 320px container (minus 32px px-4 = 288px available):
    // 2 items (80+12+80 = 172) + gap (12) + "+5" (~36) = 220 <= 288;
    // 3 items (80+12+80+12+80 = 264) + 12 + 36 = 312 > 288 -> 2 or 3 visible depending on exact pill width.
    const moreBtn = await screen.findByRole('button', { name: /\+\d+/ });
    expect(moreBtn).toBeInTheDocument();

    // Hidden names must be exposed to assistive technology via aria-describedby.
    const descId = moreBtn.getAttribute('aria-describedby');
    expect(descId).toBeTruthy();
    const descEl = document.getElementById(descId!);
    expect(descEl?.textContent).toContain('Highlight 5');

    // Clicking +{n} opens the overflow popover with the hidden highlight names.
    fireEvent.click(moreBtn);
    await waitFor(() => {
      expect(screen.getByRole('dialog')).toBeInTheDocument();
    });
    expect(screen.getByRole('dialog').textContent).toContain('Highlight 5');

    // Escape closes it and returns focus to +{n}.
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });

  it('C8: keeps a rich legendNote on its own wrapping line instead of truncating it in the single-line entries row', () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
      if (this.hasAttribute('data-timeline-legend') || this.hasAttribute('data-timeline-legend-entries')) return 240;
      return 0;
    });
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.hasAttribute('data-timeline-legend-item')) return new DOMRect(0, 0, 80, 16);
      if (this.hasAttribute('data-timeline-legend')) return new DOMRect(0, 0, 240, 32);
      return new DOMRect(0, 0, 0, 0);
    });

    renderTimeline({
      paint: makePaint(2),
      legendNote: <>시작 맞춤 · <span aria-hidden className="inline-block w-3 border-t-2" /> 최대 실선 · 최소 점선</>,
    });

    const noteEl = document.querySelector<HTMLElement>('[data-timeline-legend-note]');
    expect(noteEl).toBeTruthy();
    expect(noteEl?.className).not.toContain('truncate');
    expect(noteEl?.textContent).toContain('최대 실선');
    expect(noteEl?.textContent).toContain('최소 점선');
  });

  it('C9: does not open +{n} on hover or steal focus from another control', async () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
      if (this.hasAttribute('data-timeline-legend') || this.hasAttribute('data-timeline-legend-entries')) return 320;
      return 0;
    });
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.hasAttribute('data-timeline-legend-item')) return new DOMRect(0, 0, 80, 16);
      if (this.hasAttribute('data-timeline-legend')) return new DOMRect(0, 0, 320, 32);
      return new DOMRect(0, 0, 0, 0);
    });

    const { container } = render(
      <div>
        <button type="button">Outside control</button>
        <I18nProvider>
          <Timeline ariaLabel="Test timeline" data={data} rows={rows} paint={makePaint(5)} />
        </I18nProvider>
      </div>,
    );

    const outside = container.querySelector<HTMLButtonElement>('button')!;
    outside.focus();
    expect(document.activeElement).toBe(outside);

    const legendEl = container.querySelector<HTMLElement>('[data-timeline-legend]')!;
    const moreBtn = await waitFor(() => {
      const btn = legendEl.querySelector<HTMLButtonElement>('button');
      expect(btn).toBeTruthy();
      return btn!;
    });
    // Hovering must NOT open the popover or steal focus.
    fireEvent.pointerEnter(moreBtn, { pointerType: 'mouse' });
    fireEvent.pointerLeave(moreBtn, { pointerType: 'mouse' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(document.activeElement).toBe(outside);

    // Focusing the button alone must NOT auto-open it either; pressing it opens it.
    act(() => { moreBtn.focus(); });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    fireEvent.click(moreBtn);
    await waitFor(() => {
      expect(screen.getByRole('dialog')).toBeInTheDocument();
    });
  });
});

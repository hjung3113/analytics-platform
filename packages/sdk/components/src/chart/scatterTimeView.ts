import type { ECharts } from 'echarts/core';
import { prefersReducedMotion } from '@ap/ui';
import { observeDockPanelGeometry, RESIZE_END } from '../dock/panelGeometry';
import { chartAxisFontSize, rowAxisFont } from './chartMarks';
import { engineClosing } from './engineClose';
import { chartGridRect } from './heatmapGridContext';
import { actionOf, chartKeymap, readChartKeys, type ChartKeymap } from './input/chartKeymap';
import { createHeldKeys } from './input/heldKeys';
import { SCATTER_DEFAULT_GRID } from './scatterOption';
import { FIRST_WIDTH, scatterTimeAxis, scatterTimeRange } from './scatterTimeAxis';
import { SETTLED_MS, storeOf, type TimelinePlotBox, type TimelineView } from './timeline/timelineView';
import { clampTimeRange, panTimeRange, wheelTurn, wheelZoomFactor, zoomTimeRange } from './timeline/timelineWheel';

/** Alignment tolerance in CSS px between the scatter box and the timeline outer box. */
const ALIGN_TOLERANCE_PX = 1;

/** Opacity applied directly to the chart element while the scatter still shows an older period. */
const BEHIND_OPACITY = '0.4';
/** Longer than the rest: after a single wheel notch the scatter is drawn anew first, so it never fades. */
const BEHIND_DELAY_MS = SETTLED_MS + 10;
const FADE_IN_TRANSITION = 'opacity var(--motion-duration-base) var(--motion-ease-standard)';
const FADE_OUT_TRANSITION = 'opacity var(--motion-duration-fast) var(--motion-ease-standard)';

/**
 * Point-count threshold from which a time scatter follows `when: 'settled'` instead of `when: 'frame'`.
 * Beside the 56-row 24 h timeline, `when: 'frame'` misses the 8 ms (1x) / 16 ms (4x) p95 zoom-frame goal
 * even at 500 points (49.4 / 110.4 ms without GPU, 14.9 / 65.9 ms on RTX 4080; see ADR-0145), so all sizes
 * follow `when: 'settled'` (0+).
 */
export const SCATTER_VIEW_SETTLED_FROM = 0;

type AlignedGrid = { left: number; right: number; plotWidth: number };

function sameTime(a: readonly [number, number] | null | undefined, b: readonly [number, number] | null | undefined): boolean {
  if (a == null && b == null) return true;
  return a != null && b != null && a[0] === b[0] && a[1] === b[1];
}

function sameAligned(a: AlignedGrid | null, b: AlignedGrid | null): boolean {
  if (a === null && b === null) return true;
  return a !== null && b !== null && a.left === b.left && a.right === b.right && a.plotWidth === b.plotWidth;
}

function readDrawnExtent(instance: ECharts): readonly [number, number] | null {
  try {
    const opt = instance.getOption() as { xAxis?: { min?: unknown; max?: unknown }[] } | undefined;
    const x = opt?.xAxis?.[0];
    if (typeof x?.min === 'number' && typeof x?.max === 'number') return [x.min, x.max];
  } catch { /* disposed or uninitialized */ }
  return null;
}

function computeAlignedGrid(dom: HTMLElement, plot: TimelinePlotBox | null): AlignedGrid | null {
  if (!plot || !dom.isConnected) return null;
  const box = dom.getBoundingClientRect();
  if (box.width <= 0) return null;
  if (Math.abs(box.left - plot.boxLeft) > ALIGN_TOLERANCE_PX || Math.abs(box.width - plot.boxWidth) > ALIGN_TOLERANCE_PX) return null;
  return {
    left: Math.max(0, Math.round(plot.plotLeft - box.left)),
    right: Math.max(0, Math.round((box.left + box.width) - (plot.plotLeft + plot.plotWidth))),
    plotWidth: plot.plotWidth,
  };
}

export type ScatterTimeViewBinding = {
  /** Re-checks alignment, ticks and settled period; `afterOption` refreshes drawn state after a React option rebuild. */
  sync: (afterOption?: boolean) => void;
  /** Updates the plotted point times without tearing down listeners or fade state. */
  setData: (nextTimes: readonly number[]) => void;
  /** Updates the resolved chart keymap without tearing down listeners. */
  setKeymap: (next: ChartKeymap) => void;
  destroy: () => void;
};

const DEFAULT_KEYMAP = chartKeymap(readChartKeys(undefined));

/**
 * Synchronizes a time scatter's x-axis period, behind-state opacity, wheel zoom/pan and (when aligned) plot grid
 * with a `TimelineView` outside React. Zooming or panning never triggers a React render on the scatter.
 */
export function bindScatterTimeView(
  instance: ECharts,
  view: TimelineView,
  drawnTimes: readonly number[],
  pointCount: number,
  options?: { when?: 'frame' | 'settled'; keymap?: ChartKeymap },
): ScatterTimeViewBinding {
  const store = storeOf(view);
  const dom = instance.getDom();
  const closing = engineClosing(instance);
  const when = options?.when ?? (pointCount >= SCATTER_VIEW_SETTLED_FROM ? 'settled' : 'frame');

  let times = drawnTimes;
  let keymap = options?.keymap ?? DEFAULT_KEYMAP;
  let drawnExtent: readonly [number, number] | null = readDrawnExtent(instance);
  let drawnTickWidth: number = FIRST_WIDTH;
  let lastAligned: AlignedGrid | null = null;
  let behind = false;
  let faded = false;
  let fadeTimer: ReturnType<typeof setTimeout> | null = null;
  let destroyed = false;

  const targetTime = () => (when === 'settled' ? store.settledTime : store.movingTime);

  function cancelFadeTimer() {
    if (fadeTimer !== null) { clearTimeout(fadeTimer); fadeTimer = null; }
  }

  function onTransitionEnd(event: TransitionEvent) {
    if (event.propertyName === 'opacity' && !faded && !behind) dom.style.transition = '';
  }

  function updateBehind() {
    if (destroyed || instance.isDisposed?.()) return;
    const movingExtent = scatterTimeRange(times, store.movingTime);
    const next = when === 'settled' && !sameTime(movingExtent, drawnExtent);
    if (next === behind) return;
    behind = next;
    if (next) {
      cancelFadeTimer();
      fadeTimer = setTimeout(() => {
        fadeTimer = null;
        if (destroyed || !behind) return;
        faded = true;
        dom.style.transition = prefersReducedMotion() ? '' : FADE_IN_TRANSITION;
        dom.style.opacity = BEHIND_OPACITY;
      }, BEHIND_DELAY_MS);
    } else {
      cancelFadeTimer();
      if (faded) {
        faded = false;
        dom.style.transition = prefersReducedMotion() ? '' : FADE_OUT_TRANSITION;
        dom.style.opacity = '';
      }
    }
  }

  function apply(time: readonly [number, number] | null, aligned: AlignedGrid | null, gridChanged: boolean, width: number | undefined) {
    if (destroyed || instance.isDisposed?.()) return;
    const rightEdgeFont = aligned?.right === 0 ? rowAxisFont(chartAxisFontSize(dom)) : undefined;
    const axis = scatterTimeAxis(times, width, time, rightEdgeFont);
    const patch: Record<string, unknown> = {
      animation: false,
      xAxis: {
        min: axis.min,
        max: axis.max,
        axisTick: axis.axisTick,
        axisLabel: axis.axisLabel,
      },
    };
    if (gridChanged) {
      patch.grid = aligned
        ? { top: SCATTER_DEFAULT_GRID.top, bottom: SCATTER_DEFAULT_GRID.bottom, left: aligned.left, right: aligned.right, containLabel: false, outerBoundsMode: 'none' }
        : { ...SCATTER_DEFAULT_GRID, outerBoundsMode: 'auto' };
    }
    instance.setOption(patch);
    drawnExtent = typeof axis.min === 'number' && typeof axis.max === 'number' ? [axis.min, axis.max] : null;
    drawnTickWidth = width !== undefined ? Math.round(width) : FIRST_WIDTH;
  }

  function sync(afterOption = false) {
    if (destroyed || instance.isDisposed?.()) return;
    if (afterOption) {
      drawnExtent = readDrawnExtent(instance);
      drawnTickWidth = FIRST_WIDTH;
    }
    const time = targetTime();
    const desiredExtent = scatterTimeRange(times, time);
    const aligned = computeAlignedGrid(dom, store.plot);
    const rawWidth = aligned?.plotWidth ?? chartGridRect(instance)?.width;
    const tickWidth = rawWidth !== undefined && rawWidth > 0 ? Math.round(rawWidth) : undefined;
    const timeChanged = !sameTime(drawnExtent, desiredExtent);
    const gridChanged = !sameAligned(lastAligned, aligned) || (afterOption && aligned !== null);
    const ticksChanged = tickWidth !== undefined && tickWidth !== drawnTickWidth;
    if (timeChanged || gridChanged || ticksChanged) {
      lastAligned = aligned;
      apply(time, aligned, gridChanged, tickWidth);
    }
    updateBehind();
  }

  const heldKeys = createHeldKeys();
  const stopHeldKeys = heldKeys.listen();

  function onWheel(event: WheelEvent) {
    if (destroyed || instance.isDisposed?.()) return;
    const limits = store.limits;
    if (!limits) return;
    const rect = chartGridRect(instance);
    if (!rect || rect.width <= 0 || rect.height <= 0) return;
    const bounds = dom.getBoundingClientRect();
    const px = event.clientX - bounds.left;
    const py = event.clientY - bounds.top;
    if (px < rect.x || px > rect.x + rect.width || py < rect.y || py > rect.y + rect.height) return;

    const action = actionOf(keymap, {
      kind: 'wheel',
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      shiftKey: event.shiftKey,
      altKey: event.altKey,
    }, heldKeys.get().held);
    if (action !== 'time.zoom' && action !== 'both.zoom' && action !== 'time.pan') return;

    const turn = wheelTurn(event, true);
    if (!turn) return;
    event.preventDefault();

    const current = store.movingTime ?? limits.domain;
    let next: [number, number];
    if (action === 'time.pan') {
      next = clampTimeRange(panTimeRange(current, turn, rect.width), limits.domain, limits.leastSpan ?? 0);
    } else {
      const ratio = Math.max(0, Math.min(1, (px - rect.x) / rect.width));
      const anchorTime = current[0] + (current[1] - current[0]) * ratio;
      next = zoomTimeRange(current, wheelZoomFactor(turn), ratio, limits.domain, limits.leastSpan, anchorTime);
    }
    store.set({ time: next }, { by: 'person', run: 'wheel' });
  }

  const unsubFrame = when === 'settled' ? store.subscribe(() => { updateBehind(); }, { when: 'frame' }) : null;
  const unsubView = when === 'settled'
    ? store.subscribeSettled(() => { sync(false); })
    : store.subscribe(() => { sync(false); }, { when: 'frame' });
  const unsubPlot = store.subscribePlot(() => { sync(false); });
  dom.addEventListener('wheel', onWheel, { passive: false });
  dom.addEventListener('transitionend', onTransitionEnd);
  const unobserveDock = observeDockPanelGeometry(dom, { measure: () => { sync(false); } });
  const dockRoot = dom.closest('[data-dock-layout]');
  const onDockResizeEnd = () => { sync(false); };
  dockRoot?.addEventListener(RESIZE_END, onDockResizeEnd);
  const onWindowResize = () => { sync(false); };
  window.addEventListener('resize', onWindowResize);
  closing.addEventListener('abort', destroy);

  // Align and reconcile drawn extent / ticks with the settled period immediately.
  sync(false);

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    closing.removeEventListener('abort', destroy);
    cancelFadeTimer();
    dom.style.opacity = '';
    dom.style.transition = '';
    dom.removeEventListener('transitionend', onTransitionEnd);
    unsubFrame?.();
    unsubView();
    unsubPlot();
    dom.removeEventListener('wheel', onWheel);
    stopHeldKeys();
    unobserveDock?.();
    dockRoot?.removeEventListener(RESIZE_END, onDockResizeEnd);
    window.removeEventListener('resize', onWindowResize);
  }

  return {
    sync,
    setData(nextTimes: readonly number[]) { if (!destroyed) times = nextTimes; },
    setKeymap(next: ChartKeymap) { if (!destroyed) keymap = next; },
    destroy,
  };
}

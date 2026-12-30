import type { ECharts } from 'echarts/core';
import { prefersReducedMotion } from '@ap/ui';
import { observeDockPanelGeometry, RESIZE_END } from '../dock/panelGeometry';
import { engineClosing } from './engineClose';
import { chartGridRect } from './heatmapGridContext';
import { timeWheelAction } from './input/chartActions';
import { actionOf, chartKeymap, readChartKeys, type ChartKeymap } from './input/chartKeymap';
import { createHeldKeys } from './input/heldKeys';
import { alignedGrid, drawnTimes, PLOT_EPSILON, type AlignedGrid } from './scatterTimeAxis';
import { markColumn, type MarkGeometry } from './timeline/timelineMark';
import { SETTLED_MS, storeOf, type TimelineView } from './timeline/timelineView';
import { clampTimeRange, panTimeRange, wheelTurn, wheelZoomFactor, zoomTimeRange } from './timeline/timelineWheel';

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

function sameTime(a: readonly [number, number] | null, b: readonly [number, number] | null): boolean {
  return a === b || (a !== null && b !== null && a[0] === b[0] && a[1] === b[1]);
}

function sameGrid(a: AlignedGrid | null, b: AlignedGrid | null): boolean {
  return a === b || (a !== null && b !== null && a.width === b.width
    && Math.abs(a.left - b.left) <= PLOT_EPSILON && Math.abs(a.right - b.right) <= PLOT_EPSILON);
}

export type ScatterTimeViewBinding = {
  /** Re-checks alignment and settled period against the last pass. */
  sync: () => void;
  /** Updates the resolved chart keymap without tearing down listeners. */
  setKeymap: (next: ChartKeymap) => void;
  setMarkVisible: (visible: boolean) => void;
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
  options?: { keymap?: ChartKeymap },
): ScatterTimeViewBinding {
  const store = storeOf(view);
  const dom = instance.getDom();
  const closing = engineClosing(instance);

  let keymap = options?.keymap ?? DEFAULT_KEYMAP;
  let behind = false;
  let faded = false;
  let fadeTimer: ReturnType<typeof setTimeout> | null = null;
  let destroyed = false;
  let line: HTMLDivElement | undefined;
  let markVisible = true;
  let markFrame: number | null = null;
  let drawn: ReturnType<typeof drawnTimes.get>;
  let grid: ReturnType<typeof chartGridRect>;
  let ownRaster: MarkGeometry | undefined;

  function paintMark() {
    const time = drawn?.time, plot = store.plot;
    const aligned = drawn?.aligned;
    const raster = aligned && plot && aligned.width === plot.plotWidth ? plot.raster ?? ownRaster : ownRaster;
    const column = time && raster ? markColumn(store.mark, time, raster) : null;
    if (!markVisible || !grid || grid.height <= 0 || !store.limits || column === null || !raster) {
      if (line) line.style.visibility = 'hidden';
      return;
    }
    if (!line) {
      line = dom.ownerDocument.createElement('div');
      line.dataset.scatterTimeMark = '';
      line.setAttribute('aria-hidden', 'true');
      line.className = 'pointer-events-none absolute left-0 top-0 bg-chart-selection-outline';
      dom.append(line);
    }
    const x = grid.x + column / raster.ratio;
    line.style.width = `${1 / raster.ratio}px`;
    line.style.transform = `translate(${x}px, ${grid.y}px)`;
    line.style.height = `${grid.height}px`;
    line.style.visibility = 'inherit';
  }

  function afterDraw() {
    const picture = drawnTimes.get(dom);
    if (drawn === picture) return;
    drawn = picture;
    grid = drawn?.time ? chartGridRect(instance) : undefined;
    const ratio = instance.getDevicePixelRatio?.() ?? 1;
    ownRaster = grid ? { ratio, columns: Math.floor(grid.width * ratio) } : undefined;
    paintMark();
  }

  const unsubMark = store.subscribeMark(() => {
    markFrame ??= requestAnimationFrame(() => {
      markFrame = null;
      paintMark();
    });
  });
  instance.on?.('rendered', afterDraw);

  function cancelFadeTimer() {
    if (fadeTimer !== null) { clearTimeout(fadeTimer); fadeTimer = null; }
  }

  function onTransitionEnd(event: TransitionEvent) {
    if (event.propertyName === 'opacity' && !faded && !behind) dom.style.transition = '';
  }

  function updateBehind() {
    if (destroyed || instance.isDisposed?.()) return;
    const next = !sameTime(store.movingTime, store.settledTime);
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

  /** Asks the engine for a pass when the last one drew another period or stood elsewhere. */
  function sync() {
    if (destroyed || instance.isDisposed?.()) return;
    const drawn = drawnTimes.get(dom), aligned = alignedGrid(dom, store.plot);
    if (!drawn || !sameTime(drawn.time, store.settledTime) || !sameGrid(drawn.aligned, aligned)) {
      instance.resize({ width: instance.getWidth(), height: instance.getHeight() });
      instance.getZr().flush();
    }
    afterDraw();
    paintMark();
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

    const action = timeWheelAction(actionOf(keymap, {
      kind: 'wheel',
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      shiftKey: event.shiftKey,
      altKey: event.altKey,
    }, heldKeys.get().held));
    if (!action) return;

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
    store.setShown({ time: next }, { by: 'person', run: 'wheel' });
  }

  const unsubFrame = store.subscribe(() => { updateBehind(); }, { when: 'frame' });
  const unsubView = store.subscribeSettled(() => { sync(); });
  const unsubPlot = store.subscribePlot(() => { sync(); });
  dom.addEventListener('wheel', onWheel, { passive: false });
  dom.addEventListener('transitionend', onTransitionEnd);
  const unobserveDock = observeDockPanelGeometry(dom, { measure: () => { sync(); } });
  const dockRoot = dom.closest('[data-dock-layout]');
  const onDockResizeEnd = () => { sync(); };
  dockRoot?.addEventListener(RESIZE_END, onDockResizeEnd);
  const onWindowResize = () => { sync(); };
  window.addEventListener('resize', onWindowResize);
  closing.addEventListener('abort', destroy);

  // Align and reconcile drawn extent / ticks with the settled period immediately.
  sync();

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    closing.removeEventListener('abort', destroy);
    cancelFadeTimer();
    dom.style.opacity = '';
    dom.style.transition = '';
    dom.removeEventListener('transitionend', onTransitionEnd);
    instance.off?.('rendered', afterDraw);
    unsubMark();
    if (markFrame !== null) cancelAnimationFrame(markFrame);
    line?.remove();
    unsubFrame();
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
    setKeymap(next: ChartKeymap) { if (!destroyed) keymap = next; },
    setMarkVisible(visible) {
      if (destroyed || markVisible === visible) return;
      markVisible = visible;
      paintMark();
    },
    destroy,
  };
}

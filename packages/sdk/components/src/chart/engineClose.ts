import type { ECharts } from 'echarts/core';

const lives = new WeakMap<ECharts, AbortController>();
function lifeOf(instance: ECharts) {
  let life = lives.get(instance);
  if (!life) lives.set(instance, life = new AbortController());
  return life;
}

/** Aborted when the engine starts to close. Whatever a chart leaves outside its own element, such as a listener on the window, ends with it. */
export const engineClosing = (instance: ECharts) => lifeOf(instance).signal;

/**
 * Whether a part of a paint can be waiting. Only the canvas painter splits a paint, and only for progressive marks. The list is the one it
 * painted last: a closed scene is not laid out again.
 */
function paintsInParts(zr: ReturnType<ECharts['getZr']>) {
  return zr.painter?.type === 'canvas' && zr.storage.getDisplayList().some(mark => mark.incremental);
}

/**
 * The one way to close an engine (#4573). Nothing of it is left to run: no queued paint, and no listener that follows `engineClosing`.
 *
 * zrender paints progressive marks in parts, one per frame, and its `dispose` leaves the next part queued for a painter that is gone.
 * A newer paint is what makes it drop that part, so the emptied scene is painted once first. `refreshImmediately` sends no `rendered`
 * event, and without the clear before it, it would paint the marks and queue a part of its own.
 */
export function closeEngine(instance: ECharts) {
  lifeOf(instance).abort();
  if (instance.isDisposed?.()) return;
  const zr = instance.getZr?.();
  try {
    if (zr && paintsInParts(zr)) {
      zr.clear();
      zr.refreshImmediately(true);
    }
  } finally {
    try {
      instance.dispose();
    } catch (cause) {
      // An engine whose canvas context was never acquired throws inside zrender, after it has stopped its loop but before it removes
      // the DOM listeners of its handler: remove those here so nothing stays registered on the detached node.
      zr?.handler?.dispose();
      throw cause;
    }
  }
}

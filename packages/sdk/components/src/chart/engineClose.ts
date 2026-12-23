import { init, type ECharts } from 'echarts/core';

const lives = new WeakMap<ECharts, AbortController>();
function lifeOf(instance: ECharts) {
  let life = lives.get(instance);
  if (!life) lives.set(instance, life = new AbortController());
  return life;
}

/** Aborted when the engine starts to close. Whatever a chart leaves outside its own element, such as a listener on the window, ends with it. */
export const engineClosing = (instance: ECharts) => lifeOf(instance).signal;

/** Creates an engine whose own `dispose` leaves nothing to run, whoever calls it: this folder, a consumer of `onReady` or `echarts.dispose` (#4573). */
export function createEngine(...args: Parameters<typeof init>) {
  const instance = init(...args);
  // zrender 6.1.0 leaves the next part of a progressive paint queued for a painter that is gone; the part runs only while this private id
  // is its own. The public way, painting the emptied scene once, misses a part whose marks have already left the display list. Set on the
  // painter, because ECharts' native disposer, which a consumer can hold, passes the wrapper below by but still ends here.
  const painter = instance.getZr?.()?.painter as unknown as { _redrawId?: unknown; dispose?: () => void } | undefined;
  const disposePainter = painter?.dispose;
  if (painter && disposePainter) painter.dispose = () => { painter._redrawId = null; disposePainter.call(painter); };
  const dispose = instance.dispose;
  instance.dispose = function () {
    const life = lifeOf(instance);
    if (life.signal.aborted) return;
    life.abort();
    const zr = instance.getZr?.();
    try {
      dispose.call(instance);
    } catch (cause) {
      // An engine whose canvas context was never acquired throws inside zrender, after it has stopped its loop but before it removes
      // the DOM listeners of its handler: remove those here so nothing stays registered on the detached node.
      zr?.handler?.dispose();
      throw cause;
    }
  };
  return instance;
}

/** Whether ECharts 6.1 is inside its own update, where it refuses `setOption` and `resize` without throwing. */
export function inEnginePass(instance: ECharts): boolean {
  return !!(instance as unknown as { __flagInMainProcess?: boolean }).__flagInMainProcess;
}

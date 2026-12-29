import type { ECharts } from 'echarts/core';

/**
 * Keeps a moving pointer from repainting the data (#4426). On one canvas, a guide line that moves by a pixel redraws every line and
 * point of the chart. From the first hover on, the marks from the first hover mark to the front go to a second canvas.
 *
 * The engine's own painting order is cut once and not rearranged, so what covers what stays the same. A mark with its own `zlevel`
 * stays where its option put it. A series in front of the cut moves too, and then repaints as it did on one canvas. A scene that the
 * cut would change on screen is not split.
 */

/** The SDK draws its data up to this `z`, and its guide line, Brush, mark labels and outlines in front of it. */
const DATA_Z = 3;
/** The lowest layer in front of 0, so that it stays behind every other layer an option can declare. */
const FRONT_ZLEVEL = Number.MIN_VALUE;

type ZRender = ReturnType<ECharts['getZr']>;
type Mark = ReturnType<ZRender['storage']['getDisplayList']>[number];

/** `__temp` is how the engine's line view marks a dot that exists only while it is hovered. The dot shares its `z` with the line. */
const isInFront = (mark: Mark) => mark.z > DATA_Z || (mark.parent as { __temp?: boolean } | null)?.__temp === true;

/** Such a mark needs what is behind it on its own canvas. */
const blends = ({ style }: Mark) => !!style?.blend && style.blend !== 'source-over';

/** The engine spreads a layer with progressive marks over canvases of its own, by where those marks are in the list. */
const isTaken = (mark: Mark) => !!mark.incremental || mark.zlevel === FRONT_ZLEVEL;

/**
 * From now on, what lies in front of the data paints on a canvas of its own. The cut is made in the list the engine builds for each
 * paint, because every hover and every option changes which marks there are, and a second list would slow a chart with many points.
 */
export function splitHover(instance: ECharts) {
  const storage = instance.getZr?.()?.storage;
  if (!storage || Object.hasOwn(storage, 'getDisplayList')) return;
  const list = storage.getDisplayList;
  let moved: Mark[] = [];
  storage.getDisplayList = function (update, includeIgnore) {
    if (!update) return list.call(this, update, includeIgnore);
    // Back to the declared layers first, also for a mark that is hidden now. An option that was applied since has set its own.
    for (const mark of moved) if (mark.zlevel === FRONT_ZLEVEL) mark.zlevel = 0;
    moved = [];
    const order = list.call(this, update, includeIgnore);
    const cut = order.findIndex(mark => mark.zlevel === 0 && isInFront(mark));
    if (cut < 0 || order.some(isTaken)) return order;
    const front = order.slice(cut).filter(mark => mark.zlevel === 0);
    if (front.some(blends)) return order;
    moved = front;
    // The front layer sorts right behind 0, so the list is still in order.
    for (const mark of moved) mark.zlevel = FRONT_ZLEVEL;
    return order;
  };
}

/** The engine reports a hover through these, on the hovered chart and on the charts connected to it, before it paints the marks. */
export function onFirstHover(instance: ECharts, hovered: () => void) {
  for (const event of ['updateAxisPointer', 'highlight']) instance.on?.(event, hovered);
}

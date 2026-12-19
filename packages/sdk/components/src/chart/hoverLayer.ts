import type { ECharts } from 'echarts/core';

/**
 * Keeps a moving pointer from repainting the data (#4426). On one canvas, a guide line that moves by a pixel redraws every line and
 * point of the chart. From the first hover on, everything the chart draws in front of its data goes to a second canvas.
 *
 * The cut is by `z`, so the order on screen does not change: the guide line, the dots a line shows only on hover and the heatmap's hover
 * outline move together with the Brush, the mark labels and the outlines that can lie over them. A mark with its own `zlevel` stays
 * where its option put it. A series declared in front of the cut moves too, and then repaints as it did on one canvas.
 */
const DATA_Z = 3;
const FRONT_ZLEVEL = 1;

type ZRender = ReturnType<ECharts['getZr']>;
type SceneElement = ReturnType<ZRender['storage']['getRoots']>[number];
/** `__temp` is how the engine's line view marks a dot that exists only while it is hovered. The dot shares its `z` with the line. */
type SceneNode = SceneElement & { __temp?: boolean; z?: number; zlevel?: number; childrenRef?(): SceneElement[]; getDecalElement?(): SceneElement };

function lift(element: SceneNode | null | undefined, hoverDot: boolean) {
  if (!element) return;
  const front = hoverDot || element.__temp === true;
  if (element.zlevel === 0 && (front || (element.z ?? 0) > DATA_Z)) element.zlevel = FRONT_ZLEVEL;
  lift(element.getTextContent(), front);
  lift(element.getTextGuideLine(), front);
  lift(element.getDecalElement?.(), front);
  for (const child of element.childrenRef?.() ?? []) lift(child, front);
}

/** Runs before a paint: the engine puts every mark back on its declared layer when it applies an option. */
export function liftInFrontOfData({ storage }: ZRender) {
  for (const root of storage.getRoots()) lift(root, false);
}

/** The engine reports a hover through these, on the hovered chart and on the charts connected to it, before it paints the marks. */
export function onFirstHover(instance: ECharts, hovered: () => void) {
  for (const event of ['updateAxisPointer', 'highlight']) instance.on?.(event, hovered);
}

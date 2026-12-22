/** Shared coordinates and constraints for drawing and editing the layout. */
import { drawPx } from './engine/draw';
import type { Layout } from './engine/tree';

export function engineGroupLimits(minimum: { width: number; height: number }, active?: { minWidth?: number; minHeight?: number }) {
  return {
    width: { minimum: active?.minWidth ?? minimum.width, maximum: Infinity },
    height: { minimum: active?.minHeight ?? minimum.height, maximum: Infinity },
  };
}

type EnginePanel = { id: string; title: string; minWidth?: number; minHeight?: number };
type EngineBox = { width: number; height: number };

export function drawEngineLayout(
  layout: Layout,
  panels: readonly EnginePanel[],
  minimum: EngineBox,
  box: EngineBox,
  gap: number,
) {
  const byId = new Map(panels.map(panel => [panel.id, panel]));
  return drawPx(layout, box, group => engineGroupLimits(minimum, byId.get(group.active)), gap);
}

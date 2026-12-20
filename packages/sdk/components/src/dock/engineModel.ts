/** Shared coordinates and constraints for drawing and editing the layout. */
import { drawPx } from './engine/draw';
import type { Layout } from './engine/tree';

export type LayoutAddress = { row: number; path: readonly number[] };
type PathSpace = 'screen' | 'drawing';

/** The screen unwraps a lone Stack row; the drawing keeps its row index. */
export function layoutAddress(layout: Layout, path: readonly number[], space: PathSpace = 'screen'): LayoutAddress | undefined {
  if (layout.mode === 'fit' || (space === 'screen' && layout.rows.length === 1)) return { row: 0, path };
  const [row, ...branch] = path;
  return row === undefined ? undefined : { row, path: branch };
}

export function layoutPath(layout: Layout, address: LayoutAddress, space: PathSpace = 'screen'): number[] {
  return layout.mode === 'fit' || (space === 'screen' && layout.rows.length === 1)
    ? [...address.path]
    : [address.row, ...address.path];
}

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

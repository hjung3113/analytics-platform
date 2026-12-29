import { CAP, sumWeights } from '../../dock/engine/shares';
import { normalizeTree } from '../../dock/engine/normalize';
import { locate, locatePanel, type FreeGroup, type FreeNode, type Layout } from '../../dock/engine/tree';
import { weightFromPercent } from '../../dock/schema';
import { validPreferred } from '../../dock/workspaceGeometry';
import type { WorkspacePreset, WorkspaceSpec } from './types';

export const singleGroup = (id: string): FreeGroup => ({ type: 'group', panels: [id], active: id });

function declaredWeights(branch: Record<string, unknown>, count: number): number[] | undefined {
  const { sizes } = branch;
  if (!Array.isArray(sizes) || sizes.length !== count) return undefined;
  let largest = 0;
  for (const size of sizes) {
    if (!validPreferred(size)) return undefined;
    largest = Math.max(largest, size);
  }
  const scaled = sizes.map(size => size / largest);
  const total = scaled.reduce((sum, size) => sum + size, 0);
  for (const [index, size] of scaled.entries()) {
    const share = size / total * 100;
    if (share === 0) return undefined;
    scaled[index] = weightFromPercent(share);
  }
  return sumWeights(scaled) <= CAP ? scaled : undefined;
}

export function presetRoot(preset: WorkspacePreset | undefined, ids: readonly string[], fallback: string): FreeNode {
  try {
    return normalizeTree(preset?.layout, new Set(ids), declaredWeights) ?? singleGroup(fallback);
  } catch {
    // A malformed preset falls back to the primary group. The stage places the other panels.
    return singleGroup(fallback);
  }
}

export function presetOf(spec: WorkspaceSpec, id: string): WorkspacePreset | undefined {
  return spec.presets.find((preset) => preset.id === id)
    ?? spec.presets.find((preset) => preset.id === spec.initialPreset)
    ?? spec.presets[0];
}

/** The first panel of `id`'s group in the preset that the layout holds. A panel that arrives or is shown again joins it, wherever the user moved it. */
export function presetNeighbour(layout: Layout, preset: FreeNode, id: string): string | undefined {
  return locate(preset, id)?.group.panels.find(sibling => sibling !== id && locatePanel(layout, sibling));
}

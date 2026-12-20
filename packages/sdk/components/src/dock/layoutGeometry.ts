import type { CSSProperties } from 'react';
import type { DockPanel } from './dockTypes';
import { splitLimits } from './engine/draw';
import { sumWeights } from './engine/shares';
import type { FreeGroup, FreeNode, Layout } from './engine/tree';
import { engineGroupLimits } from './engineModel';
import type { DockFloatingPanel } from './schema';

export const DOCK_GAP = 8;

type Length = string;
const px = (value: number) => `${value}px`;
const add = (left: Length, right: Length): Length => `calc(${left} + ${right})`;
const subtract = (left: Length, right: Length): Length => `calc(${left} - ${right})`;
const multiply = (length: Length, value: number): Length => `calc(${length} * ${value})`;

type Box = { left: Length; top: Length; width: Length; height: Length };
const whole: Box = { left: '0px', top: '0px', width: '100%', height: '100%' };

export type DrawnGroup = { key: string; group: FreeGroup; box: CSSProperties; float?: DockFloatingPanel; hidden?: boolean };
export type DrawnSeparator = { box: Box; path: number[]; index: number };
const HIT = 12;

export function drawDock(
  layout: Layout,
  panels: ReadonlyMap<string, DockPanel>,
  minimum: { width: number; height: number },
  maximized: string | null,
  floating: readonly DockFloatingPanel[],
  peekId?: string,
): { groups: DrawnGroup[]; separators: DrawnSeparator[] } {
  const groups: DrawnGroup[] = [];
  const separators: DrawnSeparator[] = [];
  function walk(node: FreeNode, box: Box, path: string, address: number[]) {
    if (node.type === 'group') {
      const hidden = maximized !== null && !node.panels.includes(maximized);
      groups.push({ key: JSON.stringify([path, node.panels]), group: node, box: maximized && !hidden ? whole : box, hidden });
      return;
    }
    const horizontal = node.dir === 'row';
    const axis = horizontal ? 'width' : 'height';
    const start = horizontal ? 'left' : 'top';
    const limits = splitLimits(node, group => engineGroupLimits(minimum, panels.get(group.active)));
    const total = sumWeights(node.sizes);
    const reduction = DOCK_GAP * (node.children.length - 1) / node.children.length;
    const tracks = node.sizes.map((size, index) => {
      const proportional = multiply(box[axis], size / total);
      return `max(${px(limits[index]?.minimum ?? 0)}, round(${proportional}, 1px))`;
    });
    const prefixes = tracks.map((_, index) => tracks.slice(0, index).reduce(add, '0px'));
    // A minimum can use room from the tracks after it. Start at the end, so
    // rounding and minimums consume the same end of the split as drawTracks.
    const trailingMinimum = limits.map((_, index) => limits.slice(index + 1).reduce((sum, limit) => sum + limit.minimum, 0));
    const edge = (index: number) => {
      if (index === 0) return '0px';
      const end = index === tracks.length;
      const min = limits.slice(0, index).reduce((sum, limit) => sum + limit.minimum, 0);
      if (end) return `max(${box[axis]}, ${px(min)})`;
      return `clamp(${px(min)}, ${prefixes[index]}, ${subtract(box[axis], px(trailingMinimum[index - 1] ?? 0))})`;
    };
    node.children.forEach((child, index) => {
      const offset = edge(index);
      if (index !== 0) {
        const centre = add(box[start], add(offset, px(DOCK_GAP * (index - 0.5) / node.children.length - reduction / 2 - HIT / 2)));
        separators.push({ box: { ...box, [start]: centre, [axis]: px(HIT) }, path: address, index: index - 1 });
      }
      walk(child, {
        ...box,
        [start]: add(box[start], add(offset, px(DOCK_GAP * index / node.children.length))),
        [axis]: subtract(subtract(edge(index + 1), offset), px(reduction)),
      }, `${path}/${node.dir}/${index}`, [...address, index]);
    });
  }
  if (layout.mode === 'fit') walk(layout.root, whole, 'root', []);
  else {
    let top = 0;
    layout.rows.forEach((row, index) => {
      walk(row.node, { ...whole, top: px(top), height: row.px === undefined ? whole.height : px(row.px) }, `row/${index}`, layout.rows.length === 1 ? [] : [index]);
      top += (row.px ?? 0) + DOCK_GAP;
    });
  }
  for (const float of floating) {
    const { panelId, x, y, width, height } = float;
    groups.push({
      key: `float/${panelId}`, group: { type: 'group', panels: [panelId], active: panelId }, float,
      box: {
        left: `clamp(0px, ${x}px, calc(100% - ${width}px))`,
        top: panelId === peekId ? `min(100%, ${y}px)` : `clamp(0px, ${y}px, calc(100% - ${height}px))`,
        width: `min(100%, ${width}px)`,
        height: panelId === peekId ? `min(calc(100% - ${y}px), ${height}px)` : `min(100%, ${height}px)`,
      },
    });
  }
  return { groups, separators };
}

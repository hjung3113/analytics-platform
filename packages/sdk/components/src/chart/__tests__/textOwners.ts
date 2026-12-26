import type { ECharts } from 'echarts/core';
import type { Box } from './drawnText';

/**
 * Who painted a text: N name on a category axis, T tick, U unit, G row group, L lane name, P value of Top N, V selected value of a plain bar,
 * S segment value, I selected segment in its piece, C the same on a chip, O total, D declared row end, E empty row, K status glyph on a bar,
 * M text of a line point, R reference line, B reference band, A note, Q range selection, X unknown box, H heatmap cell.
 */
export type Role = 'N' | 'T' | 'U' | 'G' | 'L' | 'P' | 'V' | 'S' | 'I' | 'C' | 'O' | 'D' | 'E' | 'K' | 'M' | 'R' | 'B' | 'A' | 'Q' | 'X' | 'H';
export type Owner = { role: Role; text: string; box: Box };

type Rect = Box & { clone: () => Box & { applyTransform: (matrix: number[]) => void } };
type Element = {
  type: string; anid?: string; id: number; ignore?: boolean; invisible?: boolean; parent?: Element; __hostTarget?: Element; __position?: string; __clipPaths?: Element[]; childrenRef?: () => Element[];
  style: { text?: string; fill?: string; opacity?: number; fontSize?: number; stroke?: string; lineWidth?: number }; shape?: Partial<Box> & { r?: unknown; symbolType?: string; x1?: number; y1?: number }; getTextContent?: () => Element | undefined; strokeContainThreshold?: number; contain?: (x: number, y: number) => boolean; childOfName?: (name: string) => Element | undefined; transform?: number[] | null; getBoundingRect: () => Rect;
};
type Model = { type: string; subType: string; id: string; option: Record<string, unknown> };
type View = { group: Element; __model: Model };
type Engine = { _chartsViews: View[]; _componentsViews: View[] };

const DOT = '·';
const DOT_INK = 3;
/** The notes of the fixtures start so; a note and a reference band share a painter. */
export const NOTE = 'ABC';

function boxOf(element: Element): Box | undefined {
  const rect = element.getBoundingRect().clone();
  if (element.transform) rect.applyTransform(element.transform);
  let { x, y } = rect;
  let [right, bottom] = [x + rect.width, y + rect.height];
  for (const clip of element.__clipPaths ?? []) {
    const { x: left = 0, y: top = 0, width = 0, height = 0 } = clip.shape ?? {};
    [x, y, right, bottom] = [Math.max(x, left), Math.max(y, top), Math.min(right, left + width), Math.min(bottom, top + height)];
  }
  return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : undefined;
}
const union = (a: Box, b: Box): Box => {
  const [x, y] = [Math.min(a.x, b.x), Math.min(a.y, b.y)];
  return { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x, height: Math.max(a.y + a.height, b.y + b.height) - y };
};
const painted = ({ fill, opacity }: Element['style']) => fill !== undefined && fill !== 'none' && fill !== 'transparent' && opacity !== 0;

function seriesRole({ subType, id, option }: Model, owner: Element, text: string): Role | undefined {
  if (subType === 'bar') {
    if (owner.style.text?.startsWith('{status|')) return 'K';
    if (option.labelLayout) return 'S';
    return (option.data as { labelText?: string }[]).some(item => item?.labelText !== undefined) ? 'P' : 'V';
  }
  if (subType === 'line') return 'M';
  if (subType === 'scatter') {
    if (id.startsWith('__line-status')) return 'M';
    if (id.startsWith('__total')) return 'O';
    if (id.startsWith('__rowLabel')) return 'D';
    if (option.fitText === 'caption' || text === 'Not measured') return 'X';
    return (option.data as { labelText?: string }[]).some(item => item?.labelText !== undefined) ? 'H' : undefined;
  }
  if (subType !== 'custom') return undefined;
  if (id.startsWith('__statusBarBacking')) return owner.style.fill === 'tt' ? 'C' : 'I';
  if (id.startsWith('__rowGroups')) return 'G';
  if (text === 'Selection') return 'Q';
  // The series of empty rows leaves its id to the engine.
  return id.startsWith('\0') ? 'E' : undefined;
}
function componentRole({ type, option }: Model, owner: Element, text: string): Role | undefined {
  if (type === 'xAxis' || type === 'yAxis' || /^[xy]Axis/.test(type)) {
    if (owner.anid?.startsWith('label_')) return option.type === 'category' ? 'N' : 'T';
    return owner.anid === 'name' ? 'U' : undefined;
  }
  if (type === 'markLine') return owner.__position === 'start' ? 'L' : 'R';
  if (type === 'markArea') return text.startsWith(NOTE) ? 'A' : text === 'Selection' ? 'Q' : 'B';
  return undefined;
}

const viewsOf = (chart: ECharts) => {
  const engine = chart as unknown as Engine;
  return new Map<Element, readonly [View, boolean]>([
    ...engine._componentsViews.map(view => [view.group, [view, false]] as const), ...engine._chartsViews.map(view => [view.group, [view, true]] as const),
  ]);
};
/** Every text that can be seen, one entry for each element that owns it, in the box that is drawn: all its lines, its chip and its swatch. */
export const textOwners = (chart: ECharts): Owner[] => textElements(chart).map(({ role, text, box }) => ({ role, text, box }));
function textElements(chart: ECharts): (Owner & { element: Element })[] {
  const views = viewsOf(chart);
  const found = new Map<Element, { lines: string[]; box: Box }>();
  const add = (owner: Element, element: Element, line?: string) => {
    let box = boxOf(element);
    if (!box) return;
    if (line === DOT) box = { ...box, y: box.y + (box.height - DOT_INK) / 2, height: DOT_INK };
    const known = found.get(owner);
    if (known) { known.box = union(known.box, box); if (line !== undefined) known.lines.push(line); }
    else found.set(owner, { box, lines: line === undefined ? [] : [line] });
  };
  for (const element of chart.getZr().storage.getDisplayList(true) as unknown as Element[]) {
    if (element.ignore || element.invisible || !painted(element.style)) continue;
    const owner = element.parent?.type === 'text' ? element.parent : element;
    if (owner.style.fontSize === 0) continue;
    if (element.type === 'tspan' && element.style.text) add(owner, element, element.style.text);
    // The background of a text is a rect of its own.
    else if (element.type === 'rect' && owner !== element) add(owner, element);
  }
  return [...found].flatMap(([owner, { lines, box }]) => {
    if (!lines.length) return [];
    let root: Element | undefined = owner;
    while (root && !views.has(root)) root = root.__hostTarget ?? root.parent;
    const found = root && views.get(root);
    if (!found) throw new Error(`Nobody owns the text ${lines.join(' ')}`);
    const [view, series] = found;
    const text = lines.join('\n');
    const role = (series ? seriesRole : componentRole)(view.__model, owner, text);
    if (!role) throw new Error(`Unknown painter of the text ${text}: ${view.__model.type} ${view.__model.id}`);
    // The chip of a selected segment stands beside its text.
    const chip = role === 'C' ? owner.parent?.childrenRef?.().find(({ type, shape, style }) => type === 'rect' && shape?.r === 2 && style.fill === 'surface') : undefined;
    return [{ role, text, box: (chip && boxOf(chip)) ?? box, element: owner }];
  });
}

/** The marks a value keeps off: each diamond, and each symbol whose text is drawn. */
export function markBoxes(chart: ECharts): Box[] {
  return (chart.getZr().storage.getDisplayList(true) as unknown as Element[]).flatMap(element => {
    const label = element.getTextContent?.();
    const { fill, stroke, opacity } = element.style;
    if (element.shape?.symbolType === undefined || element.invisible || ![fill, stroke].some(paint => painted({ fill: paint, opacity }))) return [];
    return element.shape.symbolType === 'diamond' || (label && !label.ignore) ? boxOf(element) ?? [] : [];
  });
}

/** The px at which each reference line of the chart starts, across the axis it stands on. */
export function lineStarts(chart: ECharts): { x: number; y: number }[] {
  return (chart as unknown as Engine)._componentsViews.filter(view => view.__model.type === 'markLine').flatMap(({ group }) => {
    const found: { x: number; y: number }[] = [];
    const visit = (element: Element) => {
      const line = element.childOfName?.('line')?.shape;
      if (line) found.push({ x: line.x1 ?? NaN, y: line.y1 ?? NaN });
      else element.childrenRef?.().forEach(visit);
    };
    visit(group);
    return found;
  });
}

/** One painted leaf: a text with its owner, or a shape. `covers` answers for a point of the canvas. */
export type Leaf = { name: string; owner?: Owner; covers: (x: number, y: number) => boolean; /** Whether it is painted by the thing that `text` is written on or is a part of. */ holds: (text: Leaf) => boolean; element: Element };
const BACKGROUND = /^(grid|[xy]Axis.*|markArea|dataZoom.*|brush)$/;
/**
 * All that is painted, asked point by point from the engine's own hit test, and so without any box or list of the product. Background by the
 * name of its painter: the axes and their grid, the areas of bands and notes, the wash of a range and what is nearly see-through.
 */
export function paintedLeaves(chart: ECharts): Leaf[] {
  const views = viewsOf(chart);
  const texts = textElements(chart).map(({ element, ...owner }): Leaf => {
    const { x, y, width, height } = owner.box;
    return { name: `${owner.role} ${owner.text}`, owner, element, holds: () => false, covers: (px, py) => px > x && px < x + width && py > y && py < y + height };
  });
  const shapes = (chart.getZr().storage.getDisplayList(true) as unknown as Element[]).flatMap((element): Leaf[] => {
    const { fill, opacity = 1 } = element.style;
    const stroke = element.style.stroke && element.style.lineWidth !== 0 ? element.style.stroke : undefined;
    if (element.type === 'tspan' || element.parent?.type === 'text' || element.ignore || element.invisible || opacity < 0.5 || ![fill, stroke].some(paint => painted({ fill: paint, opacity }))) return [];
    let root: Element | undefined = element;
    while (root && !views.has(root)) root = root.parent;
    const model = root && views.get(root)?.[0].__model;
    if (!model || BACKGROUND.test(model.type) || model.id.startsWith('__selectionBand')) return [];
    const clips = (element.__clipPaths ?? []).map(({ shape: { x = 0, y = 0, width = 0, height = 0 } = {} }) => ({ x, y, width, height }));
    // The engine widens a line for the pointer; here only its paint counts.
    element.strokeContainThreshold = 0;
    return [{
      name: `${model.type} ${model.id} ${element.type}`, element,
      holds: text => {
        const box = text.owner?.box;
        // The value of a selected segment is drawn apart from its bar, and its chip is a group of shapes.
        return text.element.__hostTarget === element || (text.owner?.role === 'C' && text.element.parent === element.parent)
          || (text.owner?.role === 'I' && box !== undefined && model.subType === 'bar' && element.contain?.(box.x + box.width / 2, box.y + box.height / 2) === true);
      },
      covers: (px, py) => clips.every(({ x, y, width, height }) => px > x && px < x + width && py > y && py < y + height) && element.contain?.(px, py) === true,
    }];
  });
  return [...texts, ...shapes];
}

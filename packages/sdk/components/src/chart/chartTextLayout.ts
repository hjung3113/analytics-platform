import * as echarts from 'echarts/core';
import type { ECharts } from 'echarts/core';
import { ACTIVE_ROW_FONT_WEIGHT, BAR_STATUS_OUTLINE } from './chartMarks';
import { chartTextLineHeight, getChartFontGeneration, measureChartText, type ChartTextFont } from './chartTextMeasure';
import type { StackValue } from './barSelectionPaint';
import { CANVAS_INSET, clears, firstGap, fitAxisNames, fitTitle, labelFitsSegment, nameGutter, nameStrip, placeValues, TICK_CLEARANCE, VALUE_DISTANCE, type FitTitle, type ValueBar, type ValueObstacle, type WidthScan } from './chartTextFit';

/**
 * Asks `chartTextFit` inside the engine's own pass, where the drawn size, the zoom window and the layout of the bars are known. An option
 * declares what may be written (`fitNames` on the `axisLabel` of a category axis, `fitValue` on the `label` of a bar); every first draw, resize
 * and zoom then takes the text from here. What was measured is kept per chart, so a pass over equal names, values and room measures nothing.
 */
export type FitNames = {
  /** The names as drawn, where the axis holds keys. */
  names?: readonly string[];
  /** Px the widest row name may take. */
  room?: number;
  /** The grid already leaves the names the `width` of the label, for rows, or its `height`, for columns. */
  reserved?: boolean;
  /** One row can be drawn bold; `row` is its key. Each name is fitted in both weights at once, so moving that row measures nothing. */
  bold?: { row: string | null };
  /** The height of a row is declared: no name is thinned while a row holds a line. */
  all?: boolean;
  /** Names another chart has fitted; they are drawn as they are. */
  texts?: readonly string[];
};
type LabelPaint = { color?: string; backgroundColor?: string; borderRadius?: number; padding?: number };
export type FitValue = {
  text: string;
  /** The paint in the bar, and past its end; without `outside` the value is written only in the bar. */
  inside: LabelPaint;
  outside?: LabelPaint;
  /** The place to try first; in the bar unless told otherwise. */
  first?: 'outside';
  /** Px of a selection ring past the end of the bar. */
  bleed?: number;
};

/**
 * How the SDK marks a text of its own that is placed here: `segment` on a series whose labels are values of segments, `status` on the label of a
 * bar with a status glyph, `reference` on a `markLine` or `markArea`. A label without a mark belongs to the consumer: it is never moved, hidden or
 * shortened, and the values keep off it.
 */
export type FitText = 'segment' | 'status' | 'reference';

type Rect = { x: number; y: number; width: number; height: number };
type Axis = { getExtent: () => [number, number]; scale: { getExtent: () => [number, number] }; toGlobalCoord: (at: number) => number; dataToCoord: (value: number) => number; isHorizontal: () => boolean; inverse?: boolean; position: string; grid: { getRect: () => Rect }; getViewLabels: () => { formattedLabel: string; tick: { value: number } }[] };
type Model = { get: (path: string | string[]) => unknown; getShallow: (key: string) => unknown; getModel: (path: string) => Model };
type GridModel = { option: Record<string, unknown>; coordinateSystem?: { update: (...args: unknown[]) => unknown } };
type AxisModel = Model & { axis: Axis; componentIndex: number; option: { axisLabel?: Record<string, unknown>; fitTitle?: FitTitle }; getCategories: () => readonly string[] | undefined; getCoordSysModel?: () => GridModel | undefined };
type BarItem = { label?: { fitValue?: FitValue; fitText?: FitText } };
/** What this file reads of an element of the engine. */
type Element = {
  type: string; id: number; name?: string; /** `name`: the name of an axis. */ anid?: string; ignore?: boolean; invisible?: boolean; parent?: Element; __hostTarget?: Element; __position?: string; __clipPaths?: Element[]; transform?: number[] | null;
  x: number; y: number; z?: number; path?: { data: ArrayLike<number>; len: () => number }; shape?: Partial<Rect> & { symbolType?: string; x1?: number; x2?: number; y1?: number; y2?: number };
  style: { fill?: unknown; stroke?: unknown; lineWidth?: number; opacity?: number; fontSize?: number; width?: number; text?: string }; extra?: { stackValue?: StackValue };
  textConfig?: { position?: unknown };
  getBoundingRect: () => Rect & { clone: () => Rect & { applyTransform: (matrix: number[]) => void } };
  getTextContent: () => Element | undefined; setTextConfig: (config: object) => void; setStyle: (style: object) => void; markRedraw: () => void;
  childOfName?: (name: string) => Element | undefined; childrenRef?: () => Element[]; traverse?: (visit: (element: Element) => void) => void;
};
type SeriesModel = Model & {
  subType: string;
  option: { stackValues?: boolean; fitText?: FitText; markLine?: { fitText?: FitText }; markArea?: { fitText?: FitText } };
  id: string;
  coordinateSystem?: { type: string; getArea: () => Rect; getBaseAxis: () => Axis };
  getData: () => { each: (visit: (index: number) => void) => void; getRawDataItem: (index: number) => unknown; getItemLayout: (index: number) => Rect | undefined; getItemGraphicEl: (index: number) => Element | undefined };
};
type GlobalModel = Model & { eachComponent: ((type: string, visit: (model: AxisModel) => void) => void) & ((visit: (type: string, model: Model) => void) => void); eachSeries: (visit: (series: SeriesModel) => void) => void };
type Api = { getZr: () => object & { storage: { getDisplayList: (update: boolean) => unknown[] } }; getViewOfSeriesModel: (model: object) => { group: Element } | undefined; getViewOfComponentModel: (model: object) => { group: Element; markerGroupMap?: { get: (seriesId: string) => { group: Element } | undefined } } | undefined; getWidth: () => number; getHeight: () => number };

type Fit = { from: number; to: number; pitch: number; canvas: number; before: number; size: number; lineHeight: number; texts: readonly string[]; /** The same places in the weight of the bold row. */ bold: readonly string[] };
type NameMemo = { key: string; names: readonly string[]; gutter: WidthScan; strip: WidthScan; fits: Fit[]; /** The one asked for last. */ drawn?: Fit };
type ChartMemo = { names: Map<string, NameMemo>; widthKey: string; widths: Map<string, number>; /** By axis. */ titles: Map<string, { key: string; text: string; shift: number }> };
/** Kept beside the engine: an applied option rebuilds its axis models. */
const memos = new WeakMap<object, ChartMemo>();
/** One pass fits an axis twice, before and after the names take their room; two sizes stay known. */
const KEPT_FITS = 4;
/** Px of a panel whose columns have one line for their names. Half of what a panel is higher goes to the second, so the plot grows with it. */
const LOW_PANEL = 160;
/** About the height of digits and of status glyphs, as a part of the font size: what of a single line of text must lie on its bar to be read there. */
const VALUE_INK = 0.7;

function memoOf(owner: object): ChartMemo {
  let memo = memos.get(owner);
  if (!memo) memos.set(owner, memo = { names: new Map(), widthKey: '', widths: new Map(), titles: new Map() });
  return memo;
}
const sameNames = (a: readonly string[], b: readonly string[]) => a === b || (a.length === b.length && a.every((name, i) => name === b[i]));

function fontOf(label: Model, ecModel: Model): ChartTextFont {
  const base = ecModel.getModel('textStyle');
  const read = (key: string) => label.getShallow(key) ?? base.getShallow(key);
  const weight = read('fontWeight');
  const style = read('fontStyle');
  return {
    fontFamily: String(read('fontFamily') ?? 'sans-serif'), fontSize: Number(read('fontSize') ?? 12),
    fontWeight: weight === 'bold' ? 'bold' : Number(weight) || 400,
    ...(style === 'italic' || style === 'oblique' ? { fontStyle: style } : {}),
  };
}
/** A font that arrives keeps its CSS name, so the count of arrivals belongs to the key. */
const fontKey = (font: ChartTextFont) => JSON.stringify([font, getChartFontGeneration()]);

/** Hands an axis the functions that answer for each place whether it is written, and what. Both read the size the engine has at that moment. */
function fitAxis(axisModel: AxisModel, column: boolean, ecModel: GlobalModel, api: Api) {
  const label = axisModel.option.axisLabel;
  const settings = label?.fitNames as FitNames | undefined;
  if (!label || !settings) return;
  const keys = axisModel.getCategories() ?? [];
  const first = () => axisModel.axis.scale.getExtent()[0];
  let written: (index: number) => string;
  if (settings.texts) {
    const { texts } = settings;
    written = index => texts[index] ?? '';
  } else {
    const names = settings.names ?? keys;
    const font = fontOf(axisModel.getModel('axisLabel'), ecModel);
    const boldFont: ChartTextFont | undefined = settings.bold && { ...font, fontWeight: ACTIVE_ROW_FONT_WEIGHT };
    const reserved = settings.reserved ? Number(label[column ? 'height' : 'width']) || 0 : undefined;
    const key = JSON.stringify([fontKey(font), settings.room, reserved, settings.all, !!boldFont]);
    const known = memoOf(api.getZr()).names;
    const place = `${column ? 'x' : 'y'}${axisModel.componentIndex}`;
    let memo = known.get(place);
    if (memo?.key !== key || !sameNames(memo.names, names)) {
      known.set(place, memo = { key, names: [...names], gutter: { width: 0, next: 0 }, strip: { width: 0, next: 0 }, fits: [] });
    }
    const held = memo;
    const { gutter, strip, fits } = held;
    const fitted = (): Fit => {
      const [from, to] = axisModel.axis.scale.getExtent();
      const [start, end] = axisModel.axis.getExtent();
      const pitch = Math.abs(end - start) / (to - from + 1);
      const canvas = column ? api.getHeight() : api.getWidth();
      // From the edge of the canvas to the first column.
      const before = column ? axisModel.axis.toGlobalCoord(Math.min(start, end)) : 0;
      let fit = fits.find(each => each.from === from && each.to === to && each.pitch === pitch && each.canvas === canvas && each.before === before);
      if (fit) return held.drawn = fit;
      const size = reserved ?? (column ? nameStrip(strip, names, pitch, (canvas - LOW_PANEL) / 2, font) : nameGutter(gutter, names, Math.min(settings.room ?? Infinity, canvas / 3), boldFont ?? font));
      const shown = from === 0 && to === names.length - 1 ? names : names.slice(from, to + 1);
      const lineHeight = Math.max(chartTextLineHeight(font), boldFont ? chartTextLineHeight(boldFont) : 0);
      const textsIn = (weight: ChartTextFont) => fitAxisNames(shown, column ? { axis: 'column', width: pitch, height: size } : { axis: 'row', width: size, height: pitch }, weight, {
        others: names, all: settings.all, lineHeight, ...(column ? { margin: [before, api.getWidth() - before - Math.abs(end - start)] as const } : {}),
      });
      const texts = textsIn(font);
      fit = { from, to, pitch, canvas, before, size, lineHeight, texts, bold: boldFont ? textsIn(boldFont) : texts };
      fits.push(fit);
      if (fits.length > KEPT_FITS) fits.shift();
      return held.drawn = fit;
    };
    const active = settings.bold ? keys.indexOf(settings.bold.row ?? '') : -1;
    written = index => {
      const { from, size, lineHeight, texts, bold } = fitted();
      // The engine reads the box of a label after its text, so the room of an axis is the same whichever names it draws. Without a line
      // height of its own a label has no box, only its letters.
      if (reserved === undefined) Object.assign(label, { [column ? 'height' : 'width']: size, lineHeight });
      const text = (index === active ? bold : texts)[index - from] ?? '';
      return text && index === active ? text.split('\n').map(line => `{active|${line}}`).join('\n') : text;
    };
  }
  // The engine makes a label and a tick for each place this answers for, and nothing for the others.
  label.interval = (index: number) => written(index) !== '';
  label.formatter = (_name: string, index: number) => written(first() + index);
}

/**
 * The engine shrinks a `containLabel` grid until its labels lie in it. Of rows from top to bottom lower than a line, it divides what the first
 * and the last name reach past the grid by nearly nothing, and leaves no plot. So half a line above and below the rows counts as room while it
 * lays the grid out; the labels of the value axis take the lower one away again, so the plot ends where it did. It is lent inside the
 * grid's own layout call alone, which belongs to this chart and this pass, so it is given back however that call ends.
 */
function lendRowEnds(axisModel: AxisModel, ecModel: GlobalModel, api: Api) {
  if (!axisModel.option.axisLabel?.fitNames || !axisModel.get('inverse')) return;
  // Read from the font size, a little more than a line is high: this runs in every pass and measures nothing.
  const line = fontOf(axisModel.getModel('axisLabel'), ecModel).fontSize + 2;
  const grid = axisModel.getCoordSysModel?.();
  const system = grid?.coordinateSystem;
  if (!grid?.option.containLabel || !system || Object.hasOwn(system, 'update') || (axisModel.getCategories() ?? []).length * line < api.getHeight() / 2) return;
  const { option } = grid;
  const { left, right, top, bottom } = option;
  if (typeof top !== 'number' || typeof bottom !== 'number') return;
  const { update } = system;
  system.update = (...args) => {
    // The engine's defaults hold each of these keys, so all of them were declared before.
    const declared = { ...option };
    Object.assign(option, {
      containLabel: false, bottom: bottom + line / 2, outerBoundsMode: 'auto', outerBounds: { left, right, top: Math.max(0, top - line / 2), bottom },
      outerBoundsContain: 'axisLabel', outerBoundsClampWidth: 0, outerBoundsClampHeight: 0,
    });
    try {
      return update.apply(system, args);
    } finally {
      Object.assign(option, declared);
      Reflect.deleteProperty(system, 'update');
    }
  };
}

/** Whether the chart has names or values that were fitted to a font here. */
export const hasFittedText = (chart: ECharts) => memos.has(chart.getZr?.());

/** The names the chart drew last on its only column axis, one for each place. */
export function drawnColumnNames(chart: ECharts): readonly string[] | undefined {
  return memos.get(chart.getZr())?.names.get('x0')?.drawn?.texts;
}

/** Whether an axis of this draw has names that are fitted here. What is kept beside the engine may stem from an earlier option. */
function hasFittedNames(ecModel: GlobalModel) {
  let found = false;
  for (const type of ['xAxis', 'yAxis']) ecModel.eachComponent(type, axis => { found ||= !!axis.option.axisLabel?.fitNames; });
  return found;
}

/** The size of a text as the engine draws it: a block of its lines, as wide as the widest. */
type Block = { width: number; height: number };

/** Px that a span has to move to lie in a room at least as long. */
const intoRoom = (from: number, to: number, low: number, high: number) => from < low ? low - from : Math.min(0, high - to);

/** The part of a box that no clip of its element takes away; undefined when nothing of it is seen. */
function clipped({ __clipPaths: clips }: Element, { x, y, width, height }: Rect): Rect | undefined {
  let [right, bottom] = [x + width, y + height];
  for (const { shape } of clips ?? []) {
    if (shape?.width === undefined || shape.height === undefined) continue;
    const { x: left = 0, y: top = 0 } = shape;
    [x, y, right, bottom] = [Math.max(x, left), Math.max(y, top), Math.min(right, left + shape.width), Math.min(bottom, top + shape.height)];
  }
  return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : undefined;
}
/** The box an element takes on the canvas, with its border. */
function drawnBox(element: Element): Rect | undefined {
  const rect = element.getBoundingRect().clone();
  if (element.transform) rect.applyTransform(element.transform);
  return clipped(element, rect);
}
const joined = (a: Rect | undefined, b: Rect): Rect => {
  if (!a) return b;
  const [x, y] = [Math.min(a.x, b.x), Math.min(a.y, b.y)];
  return { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x, height: Math.max(a.y + a.height, b.y + b.height) - y };
};
const inked = (paint: unknown) => !!paint && paint !== 'none' && paint !== 'transparent';

const isSymbol = ({ shape }: Element) => shape?.symbolType !== undefined;

/** The px of a slope that one box may cover. */
const SLOPE_STEP = 2;
/** The strokes of a path in boxes: one for a level or an upright line, and a row of small ones along a slope. */
function strokeBoxes(element: Element): Rect[] {
  // Builds the path as well, where nothing has painted it yet.
  element.getBoundingRect();
  const { path, transform, style: { lineWidth = 1 } } = element;
  if (!path) return [];
  const boxes: Rect[] = [];
  const { data } = path;
  const [a = 1, b = 0, c = 0, d = 1, e = 0, f = 0] = transform ?? [];
  const read = (at: number) => data[at] ?? NaN;
  let [fromX, fromY, startX, startY] = [NaN, NaN, NaN, NaN];
  const move = (x: number, y: number) => { [fromX, fromY] = [x, y]; };
  const line = (x: number, y: number) => {
    const [x1, y1, x2, y2] = [a * fromX + c * fromY + e, b * fromX + d * fromY + f, a * x + c * y + e, b * x + d * y + f];
    move(x, y);
    const steps = Math.max(1, Math.ceil(Math.min(Math.abs(x2 - x1), Math.abs(y2 - y1)) / SLOPE_STEP));
    if (!Number.isFinite(steps)) return;
    const [width, height] = [(x2 - x1) / steps, (y2 - y1) / steps];
    for (let i = 0; i < steps; i += 1) {
      const box = clipped(element, { x: Math.min(x1 + i * width, x1 + (i + 1) * width) - lineWidth / 2, y: Math.min(y1 + i * height, y1 + (i + 1) * height) - lineWidth / 2, width: Math.abs(width) + lineWidth, height: Math.abs(height) + lineWidth });
      if (box) boxes.push(box);
    }
  };
  // The commands of a ZRender path, by number: move, line, cubic, quadratic, arc, close, rect. A curve counts as its chord.
  for (let at = 0; at < path.len();) {
    const command = read(at);
    const next = at + ([0, 3, 3, 7, 5, 9, 1, 5][command] ?? Infinity);
    if (command === 1) { move(read(at + 1), read(at + 2)); [startX, startY] = [fromX, fromY]; }
    else if (command === 5) {
      const point = (angle: number) => [read(at + 1) + read(at + 3) * Math.cos(angle), read(at + 2) + read(at + 4) * Math.sin(angle)] as const;
      line(...point(read(at + 5)));
      line(...point(read(at + 5) + read(at + 6)));
    } else if (command === 6) line(startX, startY);
    else if (command === 7) {
      const [x, y, width, height] = [read(at + 1), read(at + 2), read(at + 3), read(at + 4)];
      move(x, y);
      line(x + width, y); line(x + width, y + height); line(x, y + height); line(x, y);
    } else line(read(next - 2), read(next - 1));
    at = next;
  }
  return boxes;
}

/** What one owner paints, in boxes: a text with its chip and border, a filled shape, or a stroke. */
type Paint = { boxes: Rect[]; kind: 'text' | 'fill' | 'line' };
/** The layer of the bars and points. */
const MARK_LAYER = 2;
/**
 * Everything that is painted, by owner, read from the engine's own display list, so a new painter takes part without being named here. Left out
 * is what is background: paint that is no text and lies under the marks (the grid, washes and bands), lets more than half through (the area
 * under a line), or belongs to no part of the chart but to the pointer (a crosshair, a dragged Brush).
 */
function paintedOwners(ecModel: GlobalModel, api: Api): Map<Element, Paint> {
  /** The engine gives the elements of a series their layer after this step. */
  const layers = new Map<Element, number | undefined>();
  ecModel.eachComponent((type, model) => {
    const view = type === 'series' ? api.getViewOfSeriesModel(model) : api.getViewOfComponentModel(model);
    if (view) layers.set(view.group, type === 'series' ? Number(model.get('z')) || 0 : undefined);
  });
  const layerOf = (element: Element) => {
    let root: Element | undefined = element;
    while (root && !layers.has(root)) root = root.parent;
    return root ? layers.get(root) ?? element.z ?? 0 : -1;
  };
  const found = new Map<Element, Paint>();
  for (const element of api.getZr().storage.getDisplayList(true) as Element[]) {
    const { fill, stroke, lineWidth = 1, opacity = 1 } = element.style;
    const filled = inked(fill);
    if (element.ignore || element.invisible || opacity === 0 || !(filled || (inked(stroke) && lineWidth > 0))) continue;
    const owner = element.parent?.type === 'text' ? element.parent : element;
    if (owner !== element || element.type === 'tspan') {
      // A label that found no room in its segment is written in letters of 0px.
      const box = owner.style.fontSize === 0 ? undefined : drawnBox(element);
      if (box) found.set(owner, { boxes: [joined(found.get(owner)?.boxes[0], box)], kind: 'text' });
    } else if (opacity >= 0.5 && layerOf(element) >= MARK_LAYER) {
      const whole = filled || isSymbol(element);
      const boxes = whole ? [drawnBox(element) ?? []].flat() : strokeBoxes(element);
      if (boxes.length) found.set(element, { boxes, kind: whole ? 'fill' : 'line' });
    }
  }
  return found;
}

const shared = (a: Rect, b: Rect) => Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
/**
 * The places of the texts that are moved. A move is allowed when the text then covers no other owner more than where the engine drew both, or,
 * to a `clear` place, when it covers nothing at all.
 */
function movesOver(painted: Map<Element, Paint>, yields: ReadonlySet<Element>) {
  const drawn = new Map(painted);
  const cover = (box: Rect, boxes: readonly Rect[] = []) => boxes.reduce((sum, each) => sum + shared(box, each), 0);
  return {
    allows(text: Element, box: Rect, clear = false) {
      const engine = drawn.get(text)?.boxes[0];
      if (!engine) return false;
      for (const [owner, { boxes }] of painted) {
        if (owner === text || owner === text.__hostTarget || yields.has(owner)) continue;
        const now = cover(box, boxes);
        if (now > 0.01 && (clear || now > cover(engine, drawn.get(owner)?.boxes) + 0.01)) return false;
      }
      return true;
    },
    accept(text: Element, box: Rect) { painted.set(text, { boxes: [box], kind: 'text' }); },
  };
}
type Moves = ReturnType<typeof movesOver>;

/** The hosts of the labels of reference lines and bands, each label back where the engine puts it: one that is drawn again keeps what it was given. */
function referenceHosts(ecModel: GlobalModel, api: Api): Element[] {
  const hosts: Element[] = [];
  const add = (host: Element) => {
    const text = host.getTextContent();
    if (!text || text.ignore) return;
    const line = !!host.childOfName?.('line');
    if (!(line ? text.__position?.startsWith('inside') : ['insideTop', 'insideTopLeft'].includes(String(host.textConfig?.position)))) return;
    if (!line) host.setTextConfig({ offset: [0, 0] });
    text.setStyle({ width: undefined });
    hosts.push(host);
  };
  for (const type of ['markLine', 'markArea'] as const) ecModel.eachComponent(type, model => {
    const drawn = api.getViewOfComponentModel(model)?.markerGroupMap;
    ecModel.eachSeries(({ id, option }) => { if (option[type]?.fitText === 'reference') drawn?.get(id)?.group.traverse?.(add); });
  });
  return hosts;
}

/**
 * Keeps the label of a reference line or band beside the names of the axes. That of a line is shortened to its line, in its place. That of a
 * band that hangs over an edge of the plot moves in from that edge, up to as wide as the plot; where the move is not allowed, it keeps
 * its place and ends at the edge. One that would keep no letter stays whole where the engine drew it.
 */
function containReferences(hosts: readonly Element[], painted: ReadonlyMap<Element, Paint>, moves: Moves, area: Rect) {
  const shorten = (text: Element, room: number) => {
    text.setStyle({ width: undefined });
    if (text.getBoundingRect().width > room) text.setStyle({ width: Math.max(0, room), overflow: 'truncate', ellipsis: '…' });
    // The engine writes the lines of a text when it is measured.
    if (!text.getBoundingRect().width || !text.childrenRef?.().some(line => line.style.text?.trim())) text.setStyle({ width: undefined });
  };
  for (const host of hosts) {
    const text = host.getTextContent();
    const drawn = text && painted.get(text)?.boxes[0];
    if (!drawn) continue;
    const line = host.childOfName?.('line')?.shape;
    if (line) {
      const { x1 = 0, x2 = 0, y1 = 0, y2 = 0 } = line;
      shorten(text, Math.hypot(x2 - x1, y2 - y1) - 2 * VALUE_DISTANCE);
      const box = drawnBox(text);
      if (box) moves.accept(text, box);
      continue;
    }
    const [low, high] = [area.x, area.x + area.width];
    if (!intoRoom(drawn.x, drawn.x + drawn.width, low, high)) continue;
    const anchor = drawn.x - text.getBoundingRect().x;
    const placeIn = (from: number, to: number) => {
      shorten(text, to - from);
      const { x, width } = text.getBoundingRect();
      const shift = width > to - from ? 0 : intoRoom(anchor + x, anchor + x + width, from, to);
      return { shift, box: { ...drawn, x: anchor + x + shift, width } };
    };
    let place = placeIn(low, high);
    if (!moves.allows(text, place.box)) place = placeIn(Math.max(low, drawn.x), Math.min(high, drawn.x + drawn.width));
    host.setTextConfig({ offset: [place.shift, 0] });
    moves.accept(text, place.box);
  }
}

type PlacedValue = { host: Element; text: Element; fit: FitValue; bar: number };
/** Measures the values of plain bars. What the last pass measured is known. */
function measureValues(values: readonly PlacedValue[], bars: ValueBar[], font: ChartTextFont, vertical: boolean, api: Api) {
  const memo = memoOf(api.getZr());
  const key = fontKey(font);
  const before = memo.widthKey === key ? memo.widths : undefined;
  const widths = new Map<string, number>();
  const widthOf = (text: string, style: ChartTextFont) => {
    const width = widths.get(text) ?? before?.get(text) ?? measureChartText(text, style);
    widths.set(text, width);
    return width;
  };
  const lineHeight = chartTextLineHeight(font, widthOf);
  const blockOf = (text: string): Block => {
    const lines = text.split('\n');
    return { width: Math.max(...lines.map(line => widthOf(line, font))), height: lines.length * lineHeight };
  };
  /** The free part of the first and of the last line of a text. */
  const free = lineHeight - VALUE_INK * font.fontSize;
  for (const { fit, bar } of values) {
    const { width, height } = blockOf(fit.text);
    const of = bars[bar];
    if (of) of.text = { along: vertical ? height : width, across: vertical ? width : height, ink: vertical ? width : height - free, first: fit.first ?? 'inside', outside: !!fit.outside, bleed: fit.bleed ?? 0 };
  }
  Object.assign(memo, { widthKey: key, widths });
}

/** A status glyph on the bar it belongs to. `id`: of its series. */
type Glyph = { text: Element; bar: ValueBar; id: string };
/** What one side of the chart is along the bars: px that run with the value, as in a `ValueBar`, so upright bars count upwards. */
type Along = (box: Rect) => { from: number; to: number };
const lengthOf = ({ from, to }: ValueBar) => Math.abs(to - from);
/** One order for the glyphs of a chart whatever the order they are drawn in: by their place, and by series where two share it. */
const byPlace = (a: Glyph, b: Glyph) => a.bar.to - b.bar.to || a.bar.from - b.bar.from || a.bar.center - b.bar.center || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
/** The status outline of a bar piece: the box it goes round, and its strokes. */
type Outline = { round: Rect; strokes: readonly Rect[] };
/** The letter of a glyph without its chip: an outline may touch the chip, which leaves the letter whole. */
function letterOf(text: Element): Rect | undefined {
  const line = text.childrenRef?.().find(({ type }) => type === 'tspan');
  const box = line && drawnBox(line);
  if (!box) return undefined;
  const height = Math.min(box.height, VALUE_INK * (text.style.fontSize ?? box.height));
  return { ...box, y: box.y + (box.height - height) / 2, height };
}
/** Whether two boxes meet by more than an error of rounding. */
const meets = (a: Rect, b: Rect) => shared(a, b) > 0.01;
/** Px that a box has to move to lie in the plot, by which an error of rounding is none. */
const intoPlot = (from: number, size: number, low: number, length: number) => {
  const shift = intoRoom(from, from + size, low, low + length);
  return Math.abs(shift) > 0.01 ? shift : 0;
};

/**
 * How far along its row a status may go and still be read as that of its own bar: up to the next piece that has room for a status of its
 * own.
 */
function rowEnd({ text, bar: own }: Glyph, size: number, direction: number, bars: readonly ValueBar[], hosts: ReadonlyMap<Element, number>, plot: { from: number; to: number }) {
  let limit = direction > 0 ? plot.to : -plot.from;
  for (const [element, index] of hosts) {
    const { from, to, center, thickness } = bars[index] ?? own;
    const [near, far] = [direction * from, direction * to].sort((a, b) => a - b) as [number, number];
    if (element === text.__hostTarget || Math.abs(center - own.center) >= thickness / 2 || far <= Math.max(direction * own.from, direction * own.to)) continue;
    if (inked(element.style.fill) && far - near >= size) limit = Math.min(limit, near);
  }
  return limit;
}

/** A status without room where the engine drew it: which way it may go along its bar, from where and how far. */
type Homeless = { text: Element; box: Rect; /** It has to move along the bar. */ leaning: boolean; direction: number; start: number; limit: number };
const hideGlyph = (text: Element, painted: Map<Element, Paint>) => {
  text.ignore = true;
  text.markRedraw();
  painted.delete(text);
};
/**
 * Moves the statuses without room one after another along their bars, each to the first clear place; two that moved together would cover each
 * other as before. A place that a later move leaves is offered again. One without such a place is left out, and what is placed later may use its room.
 */
function placeStatuses(homeless: readonly Homeless[], painted: Map<Element, Paint>, moves: Moves, along: Along, vertical: boolean) {
  let waiting = homeless;
  for (let before = Infinity; waiting.length < before;) {
    before = waiting.length;
    waiting = waiting.filter(({ text, box, leaning, direction, start, limit }) => {
      const spanOf = (other: Rect) => { const { from, to } = along(other); return direction > 0 ? { near: from, far: to } : { near: -to, far: -from }; };
      const { near, far } = spanOf(box);
      const starts = [start];
      for (const [owner, { boxes }] of painted) if (owner !== text) for (const other of boxes) {
        if (vertical ? other.x < box.x + box.width && box.x < other.x + other.width : other.y < box.y + box.height && box.y < other.y + other.height) starts.push(spanOf(other).far + VALUE_DISTANCE);
      }
      const free = starts.filter(at => at >= start && at + far - near <= limit).sort((a, b) => a - b);
      const place = (leaning ? free : [near, ...free]).map(at => {
        const shift = direction * (at - near);
        return vertical ? { ...box, y: box.y - shift } : { ...box, x: box.x + shift };
      }).find(each => moves.allows(text, each, true));
      if (!place) return true;
      const drawn = painted.get(text)?.boxes[0] ?? box;
      text.__hostTarget?.setTextConfig({ offset: [place.x - drawn.x, place.y - drawn.y] });
      moves.accept(text, place);
      return false;
    });
  }
  for (const { text } of waiting) hideGlyph(text, painted);
}

/**
 * Leaves each glyph that has room where the engine drew it, and answers with the others: those that hang over an edge of the plot, those
 * whose letter the status outline of another piece would cut, because the outlines are painted over the glyphs, and, of glyphs that meet inside the
 * plot, those on the shorter pieces, because a glyph is read best on a piece that holds it.
 */
function homelessStatuses(glyphs: readonly Glyph[], outlines: readonly Outline[], painted: ReadonlyMap<Element, Paint>, along: Along, area: Rect, vertical: boolean, limitOf: (glyph: Glyph, size: number, direction: number) => number): Homeless[] {
  const moved = new Set(glyphs.map(({ text }) => text));
  // The glyphs on the points of a line keep their place.
  const settled = [...painted].flatMap(([owner, { boxes }]) => !moved.has(owner) && owner.style.text?.startsWith('{status|') ? boxes : []);
  const leaning: Homeless[] = [];
  const met: Homeless[] = [];
  const plot = along(area);
  const isCut = ({ text, bar }: Glyph) => {
    const letter = letterOf(text);
    return !!letter && outlines.some(({ round, strokes }) => {
      if (!meets(round, letter)) return false;
      const { from, to } = along(round);
      const [middle, center] = [(from + to) / 2, vertical ? round.x + round.width / 2 : round.y + round.height / 2];
      const own = Math.abs(middle - (bar.from + bar.to) / 2) <= lengthOf(bar) / 2 && Math.abs(center - bar.center) <= bar.thickness / 2;
      return !own && strokes.some(stroke => meets(stroke, letter));
    });
  };
  for (const glyph of [...glyphs].sort((a, b) => lengthOf(b.bar) - lengthOf(a.bar) || byPlace(a, b))) {
    const { text, bar } = glyph;
    const box = painted.get(text)?.boxes[0];
    if (!box) continue;
    const [x, y] = [intoPlot(box.x, box.width, area.x, area.width), intoPlot(box.y, box.height, area.y, area.height)];
    // Across the bars a glyph only comes back over the edge.
    const inside = vertical ? { ...box, x: box.x + x } : { ...box, y: box.y + y };
    const size = vertical ? box.height : box.width;
    const lean = Math.sign(vertical ? -y : x);
    if (!x && !y && !settled.some(other => meets(other, box)) && !isCut(glyph)) { settled.push(box); continue; }
    const direction = lean || (bar.to < bar.from ? -1 : 1);
    const start = lean ? (direction > 0 ? plot.from : -plot.to) : Math.max(direction * bar.from, direction > 0 ? plot.from : -plot.to);
    (lean ? leaning : met).push({ text, box: inside, leaning: lean !== 0, direction, start, limit: limitOf(glyph, size, direction) });
  }
  const order = new Map([...glyphs].sort(byPlace).map(({ text }, i) => [text, i]));
  const inOrder = (a: Homeless, b: Homeless) => a.direction - b.direction || a.direction * ((order.get(a.text) ?? 0) - (order.get(b.text) ?? 0));
  return [...leaning.sort(inOrder), ...met.sort(inOrder)];
}

/** Writes the value of a plain bar in its place, or hides it. The engine sets all of this again in its next pass. */
function writeValue({ host, text, fit }: PlacedValue, place: 'inside' | 'outside' | undefined, up: boolean, vertical: boolean) {
  text.ignore = !place;
  text.markRedraw();
  if (!place) return;
  const side = vertical ? (up ? 'Top' : 'Bottom') : up ? 'Right' : 'Left';
  host.setTextConfig({ position: place === 'inside' ? `inside${side}` : side.toLowerCase(), distance: VALUE_DISTANCE + (place === 'outside' ? fit.bleed ?? 0 : 0) });
  const { color, backgroundColor, borderRadius, padding } = (place === 'inside' ? fit.inside : fit.outside) ?? {};
  text.setStyle({ fill: color, backgroundColor, borderRadius, padding });
}

/** Keeps the value of each selected segment in its piece, or puts it on the first of its chips that has room past the stack. */
function placeStackValues(pieces: readonly Element[][], occupied: ValueObstacle[], obstacleOf: (box: Rect) => ValueObstacle) {
  const rows = new Map<string, Element[][]>();
  for (const piece of pieces) {
    const [first] = piece;
    const inside = first?.extra?.stackValue?.chip ? undefined : first;
    if (inside) {
      const spot = obstacleOf(inside.getBoundingRect());
      if (clears(spot, occupied)) { occupied.push(spot); continue; }
      inside.ignore = true;
      inside.markRedraw();
    }
    const row = first?.extra?.stackValue?.row ?? '';
    const waiting = rows.get(row);
    const chips = piece.filter(each => each !== inside);
    if (waiting) waiting.push(chips); else rows.set(row, [chips]);
  }
  for (const waiting of rows.values()) waiting.forEach((chips, slot) => {
    for (const element of chips) {
      const chip = element.extra?.stackValue?.chip;
      if (!chip) continue;
      const { width, height, horizontal, direction, start, limit, center, band, border, across: [low, high] } = chip;
      // Selected segments of one row share its height evenly.
      const share = band / waiting.length;
      const across = { center: center - band / 2 + (slot + 0.5) * share, thickness: horizontal ? height : width };
      if (across.thickness > share - 2 * border || across.center - across.thickness / 2 < low || across.center + across.thickness / 2 > high) continue;
      const length = horizontal ? width : height;
      const at = firstGap(length, { ...across, thickness: across.thickness + border }, { start, limit, direction }, occupied);
      if (at === undefined) continue;
      const near = direction > 0 ? at : -at - length;
      const [x, y] = horizontal ? [near, across.center - height / 2] : [across.center - width / 2, -near - height];
      Object.assign(element, { x, y, ignore: false });
      element.markRedraw();
      occupied.push(obstacleOf({ x: x - border / 2, y: y - border / 2, width: width + border, height: height + border }));
      break;
    }
  });
}

/** Where a name is written on its axis, and the px of the canvas it may use. */
type NameRoom = { anchor: number; align: 'left' | 'center' | 'right'; low: number; high: number };
function nameRoom(axisModel: AxisModel, halved: boolean, width: number, measure: (text: string) => number): NameRoom {
  const { axis } = axisModel;
  if (!axis.isHorizontal()) {
    const { x, width: plot } = axis.grid.getRect();
    const right = axis.position === 'right';
    const half = halved ? width / 2 : undefined;
    // The strip over the plot is free, so the name slides along it. The names of two axes share it.
    const align = axisModel.getModel('nameTextStyle').getShallow('align');
    return { anchor: right ? x + plot : x, align: align === 'left' || align === 'right' ? align : 'center', low: right && half ? half + CANVAS_INSET : 0, high: !right && half ? half - CANVAS_INSET : width };
  }
  const [start, end] = axis.getExtent().map(at => axis.toGlobalCoord(at)) as [number, number];
  if (axisModel.get('nameLocation') === 'middle') return { anchor: (start + end) / 2, align: 'center', low: CANVAS_INSET, high: width - CANVAS_INSET };
  // The numbers stand beside this name, so it only gives way to them. In a small panel the last may reach further than the first.
  const anchor = start - Number(axisModel.get('nameGap'));
  const numbers = axis.getViewLabels().map(({ formattedLabel, tick }) => axis.toGlobalCoord(axis.dataToCoord(tick.value)) - measure(formattedLabel) / 2);
  return { anchor, align: 'right', low: 0, high: Math.min(anchor, ...numbers.map(from => from - TICK_CLEARANCE)) };
}

/**
 * Keeps the name of each value axis on the canvas in the font of this draw: it slides into the free px, and what still has no room is shortened.
 * A name is no part of the grid, so the plot stays. The widths are measured here, because the engine keeps those of the font it had before.
 */
function placeAxisNames(ecModel: GlobalModel, api: Api) {
  if (typeof ecModel.eachComponent !== 'function') return;
  const named: [string, AxisModel, FitTitle][] = [];
  for (const type of ['xAxis', 'yAxis']) ecModel.eachComponent(type, axisModel => {
    const { fitTitle: title } = axisModel.option;
    if (title) named.push([`${type}${axisModel.componentIndex}`, axisModel, title]);
  });
  const upright = named.filter(([, { axis }]) => !axis.isHorizontal()).length;
  for (const [place, axisModel, title] of named) {
    let drawn: Element | undefined;
    api.getViewOfComponentModel(axisModel)?.group.traverse?.(element => { if (element.anid === 'name') drawn = element; });
    if (!drawn) continue;
    const font = fontOf(axisModel.getModel('nameTextStyle'), ecModel);
    const labelFont = fontOf(axisModel.getModel('axisLabel'), ecModel);
    const { titles } = memoOf(api.getZr());
    const { axis } = axisModel;
    const { x, width: plot } = axis.grid.getRect();
    const key = JSON.stringify([title, x, plot, api.getWidth(), upright, axis.isHorizontal() && axis.scale.getExtent(), fontKey(font), fontKey(labelFont)]);
    let memo = titles.get(place);
    if (memo?.key !== key) {
      const { anchor, align, low, high } = nameRoom(axisModel, upright > 1, api.getWidth(), text => measureChartText(text, labelFont));
      const text = fitTitle(title, high - low, font);
      const width = measureChartText(text, font);
      const from = anchor - (align === 'left' ? 0 : align === 'center' ? width / 2 : width);
      titles.set(place, memo = { key, text, shift: intoRoom(from, from + width, low, high) });
    }
    // The engine moves the element itself when the axis moves, so the shift belongs to the text in it.
    drawn.setStyle({ text: memo.text, x: memo.shift });
  }
}

/**
 * Places the texts of the SDK after all else is drawn. What is taken is read once from what is painted, so whatever paints takes part and no
 * place is worked out twice. First the labels of references that hang over the plot's edge move in, where that covers nothing more, and the
 * statuses without room move to a free place or are left out; then the values take what is free: first those that are selected, then those of ordinary segments. Nothing of this outlives the draw but
 * the widths of the values.
 */
function placeTexts(ecModel: GlobalModel, api: Api) {
  const bars: ValueBar[] = [];
  const hosts = new Map<Element, number>();
  const values: PlacedValue[] = [];
  const segments: Element[] = [];
  const glyphs: Glyph[] = [];
  const pieces: Element[][] = [];
  let grid: SeriesModel['coordinateSystem'];
  let vertical = false;
  let font: ChartTextFont | undefined;
  ecModel.eachSeries(series => {
    const system = series.coordinateSystem;
    if (system?.type !== 'cartesian2d') return;
    grid ??= system;
    const data = series.getData();
    if (series.option.stackValues) data.each(index => {
      const labels = data.getItemGraphicEl(index)?.childrenRef?.().filter(child => child.extra?.stackValue);
      if (labels?.length) pieces.push(labels);
    });
    if (series.subType !== 'bar') return;
    vertical = system.getBaseAxis().isHorizontal();
    data.each(index => {
      const box = data.getItemLayout(index);
      if (!box || ![box.x, box.y, box.width, box.height].every(Number.isFinite)) return;
      const host = data.getItemGraphicEl(index);
      const text = host?.getTextContent();
      const { fitValue: fit, fitText } = (data.getRawDataItem(index) as BarItem | null)?.label ?? {};
      if (host) hosts.set(host, bars.length);
      const bar: ValueBar = vertical
        ? { from: -box.y, to: -(box.y + box.height), center: box.x + box.width / 2, thickness: Math.abs(box.width) }
        : { from: box.x, to: box.x + box.width, center: box.y + box.height / 2, thickness: Math.abs(box.height) };
      if (host && text && fit) {
        font ??= fontOf(series.getModel('label'), ecModel);
        values.push({ host, text, fit, bar: bars.length });
      } else if (host && text && fitText === 'status') {
        // Only this step leaves a glyph out, and a pass that draws no bar again finds it as the last one left it.
        text.ignore = false;
        glyphs.push({ text, bar, id: series.id });
      } else if (host && text && !text.ignore && text.style.fontSize !== 0 && series.option.fitText === 'segment') segments.push(text);
      bars.push(bar);
    });
  });
  if (!grid) return;
  const area = grid.getArea();
  // Only names that are fitted here stand beside the plot; a time axis keeps its own rules.
  const references = hasFittedNames(ecModel) ? referenceHosts(ecModel, api) : [];
  if (!references.length && !values.length && !segments.length && !glyphs.length && !pieces.length) return;

  // A bar that is drawn again keeps the offset and distance it had.
  for (const { text } of glyphs) text.__hostTarget?.setTextConfig({ offset: [0, 0], distance: VALUE_DISTANCE });
  const painted = paintedOwners(ecModel, api);
  const yields = new Set<Element>([...values.map(({ text }) => text), ...segments, ...pieces.flat()]);
  const moves = movesOver(painted, yields);
  containReferences(references, painted, moves, area);
  // The glyph of a tiny bar would lean over the names.
  const along: Along = ({ x, y, width, height }) => vertical ? { from: -(y + height), to: -y } : { from: x, to: x + width };
  const outlines = [...painted].flatMap(([element, { boxes }]): Outline[] => element.name === BAR_STATUS_OUTLINE ? [{ round: element.getBoundingRect(), strokes: boxes }] : []);
  placeStatuses(homelessStatuses(glyphs, outlines, painted, along, area, vertical, (glyph, size, direction) => rowEnd(glyph, size, direction, bars, hosts, along(area))), painted, moves, along, vertical);

  const obstacleOf = (box: Rect): ValueObstacle => vertical
    ? { from: -(box.y + box.height), to: -box.y, center: box.x + box.width / 2, thickness: box.width }
    : { from: box.x, to: box.x + box.width, center: box.y + box.height / 2, thickness: box.height };
  const occupied: ValueObstacle[] = [];
  // The bars themselves are the business of `placeValues`, which knows whose value is whose.
  for (const [owner, { boxes, kind }] of painted) if (!yields.has(owner) && !hosts.has(owner)) for (const box of boxes) {
    occupied.push({ ...obstacleOf(box), stroke: kind === 'line' });
  }

  if (values.length && font) {
    measureValues(values, bars, font, vertical, api);
    // The top margin of a vertical chart is free for the value of its highest bar.
    const places = placeValues(bars, occupied, vertical
      ? { along: [-(area.y + area.height), 0], across: [area.x, area.x + area.width] }
      : { along: [area.x, area.x + area.width], across: [area.y, area.y + area.height] });
    for (const value of values) {
      const { from = 0, to = 0 } = bars[value.bar] ?? {};
      writeValue(value, places[value.bar], to >= from, vertical);
    }
  }
  placeStackValues(pieces, occupied, obstacleOf);
  for (const text of segments) {
    const box = painted.get(text)?.boxes[0];
    const piece = text.__hostTarget && drawnBox(text.__hostTarget);
    // The engine's own label layout asks the same of the segment, but not while a Brush is dragged.
    if (!box || (piece && labelFitsSegment(box, piece) && clears(obstacleOf(box), occupied))) continue;
    text.ignore = true;
    text.markRedraw();
  }
}

// Guarded with `in` for tests that mock only a part of the module.
if ('registerProcessor' in echarts && typeof echarts.registerProcessor === 'function') {
  echarts.registerProcessor((model, engine) => {
    const ecModel = model as unknown as GlobalModel;
    const api = engine as unknown as Api;
    if (typeof ecModel.eachComponent !== 'function') return;
    ecModel.eachComponent('xAxis', axis => fitAxis(axis, true, ecModel, api));
    ecModel.eachComponent('yAxis', axis => {
      fitAxis(axis, false, ecModel, api);
      lendRowEnds(axis, ecModel, api);
    });
  });
}
if ('registerUpdateLifecycle' in echarts && typeof echarts.registerUpdateLifecycle === 'function') {
  // Everything is drawn and laid out then, and no element is in a hover state yet.
  const placed = new WeakSet<object>();
  echarts.registerUpdateLifecycle('series:transition', (model, engine) => {
    if (typeof model.eachSeries !== 'function') return;
    placed.add(model);
    placeAxisNames(model as unknown as GlobalModel, engine as unknown as Api);
    placeTexts(model as unknown as GlobalModel, engine as unknown as Api);
  });
  // While a Brush is dragged the engine draws the bars again without that step.
  echarts.registerUpdateLifecycle('afterupdate', (model, engine) => {
    if (typeof model.eachSeries !== 'function' || placed.delete(model)) return;
    placeAxisNames(model as unknown as GlobalModel, engine as unknown as Api);
    placeTexts(model as unknown as GlobalModel, engine as unknown as Api);
  });
}

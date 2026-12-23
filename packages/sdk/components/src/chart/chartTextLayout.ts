import * as echarts from 'echarts/core';
import type { ECharts } from 'echarts/core';
import { ACTIVE_ROW_FONT_WEIGHT } from './chartMarks';
import { chartTextLineHeight, getChartFontGeneration, measureChartText, type ChartTextFont } from './chartTextMeasure';
import type { StackValue } from './barSelectionPaint';
import { clears, firstGap, fitAxisNames, labelFitsSegment, nameGutter, nameStrip, placeValues, VALUE_DISTANCE, type ValueBar, type ValueObstacle, type WidthScan } from './chartTextFit';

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
type Axis = { getExtent: () => [number, number]; scale: { getExtent: () => [number, number] }; toGlobalCoord: (at: number) => number; dataToCoord: (value: number) => number; isHorizontal: () => boolean; inverse?: boolean };
type Model = { get: (path: string | string[]) => unknown; getShallow: (key: string) => unknown; getModel: (path: string) => Model };
type GridModel = { option: Record<string, unknown>; coordinateSystem?: { update: (...args: unknown[]) => unknown } };
type AxisModel = Model & { axis: Axis; componentIndex: number; option: { axisLabel?: Record<string, unknown> }; getCategories: () => readonly string[] | undefined; getCoordSysModel?: () => GridModel | undefined };
type BarItem = { label?: { fitValue?: FitValue; fitText?: FitText } };
/** What this file reads of an element of the engine. */
type Element = {
  type: string; id: number; ignore?: boolean; invisible?: boolean; parent?: Element; __hostTarget?: Element; __position?: string; __clipPaths?: Element[]; transform?: number[] | null;
  x: number; y: number; shape?: Partial<Rect> & { symbolType?: string; x1?: number; x2?: number; y1?: number; y2?: number }; style: { text?: string; fill?: unknown; opacity?: number; fontSize?: number }; extra?: { stackValue?: StackValue };
  textConfig?: { position?: unknown };
  getBoundingRect: () => Rect & { clone: () => Rect & { applyTransform: (matrix: number[]) => void } };
  getTextContent: () => Element | undefined; setTextConfig: (config: object) => void; setStyle: (style: object) => void; markRedraw: () => void;
  childOfName?: (name: string) => Element | undefined; childrenRef?: () => Element[]; traverse?: (visit: (element: Element) => void) => void;
};
type SeriesModel = Model & {
  subType: string;
  option: { valueObstacle?: boolean; stackValues?: boolean; symbolSize?: number; data?: unknown[]; fitText?: FitText; markLine?: { fitText?: FitText }; markArea?: { fitText?: FitText } };
  id: string;
  coordinateSystem?: { type: string; getArea: () => Rect; getBaseAxis: () => Axis; dataToPoint: (value: unknown[]) => [number, number] };
  getData: () => { each: (visit: (index: number) => void) => void; getRawDataItem: (index: number) => unknown; getItemLayout: (index: number) => Rect | undefined; getItemGraphicEl: (index: number) => Element | undefined };
};
type GlobalModel = Model & { eachComponent: (type: string, visit: (model: AxisModel) => void) => void; eachSeries: (visit: (series: SeriesModel) => void) => void };
type Api = { getZr: () => object & { storage: { getDisplayList: (update: boolean) => unknown[] } }; getViewOfComponentModel: (model: object) => { markerGroupMap?: { get: (seriesId: string) => { group: Element } | undefined } } | undefined; getWidth: () => number; getHeight: () => number };

type Fit = { from: number; to: number; pitch: number; canvas: number; before: number; size: number; lineHeight: number; texts: readonly string[]; /** The same places in the weight of the bold row. */ bold: readonly string[] };
type NameMemo = { key: string; names: readonly string[]; gutter: WidthScan; strip: WidthScan; fits: Fit[]; /** The one asked for last. */ drawn?: Fit };
type ChartMemo = { names: Map<string, NameMemo>; widthKey: string; widths: Map<string, number> };
/** Kept beside the engine: an applied option rebuilds its axis models. */
const memos = new WeakMap<object, ChartMemo>();
/** One pass fits an axis twice, before and after the names take their room; two sizes stay known. */
const KEPT_FITS = 4;
/** Px of a panel whose columns have one line for their names. Half of what a panel is higher goes to the second, so the plot grows with it. */
const LOW_PANEL = 160;
/** About the height of digits, as a part of the font size: what of a single line of text must lie on its bar to be read there. */
const VALUE_INK = 0.7;

function memoOf(owner: object): ChartMemo {
  let memo = memos.get(owner);
  if (!memo) memos.set(owner, memo = { names: new Map(), widthKey: '', widths: new Map() });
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
const SHORTENED = { overflow: 'truncate', ellipsis: '…' };

/** Px that a span has to move to lie in a room at least as long. */
const intoRoom = (from: number, to: number, low: number, high: number) => from < low ? low - from : Math.min(0, high - to);

/**
 * Keeps the label of a reference line or band beside the names of the axes: one longer than its line, or than the
 * plot for a band, is shortened, and one that hangs over an edge of the plot stands at that edge.
 */
function containReferences(ecModel: GlobalModel, api: Api, area: Rect) {
  const contain = (host: Element) => {
    const text = host.getTextContent();
    if (!text || text.ignore) return;
    const { width } = text.getBoundingRect();
    const line = host.childOfName?.('line')?.shape;
    let room = area.width;
    if (line) {
      if (!text.__position?.startsWith('inside')) return;
      const { x1 = 0, x2 = 0, y1 = 0, y2 = 0 } = line;
      room = Math.hypot(x2 - x1, y2 - y1) - 2 * VALUE_DISTANCE;
    } else {
      const position = host.textConfig?.position;
      if (position === 'insideTopLeft') room -= 2 * VALUE_DISTANCE;
      else if (position === 'insideTop') {
        const { x, width: across } = host.getBoundingRect();
        const [center, half] = [x + across / 2, Math.min(width, room) / 2];
        host.setTextConfig({ offset: [intoRoom(center - half, center + half, area.x, area.x + area.width), 0] });
      } else return;
    }
    if (room <= 0) text.ignore = true;
    else if (width > room) text.setStyle({ width: room, ...SHORTENED });
  };
  for (const type of ['markLine', 'markArea'] as const) ecModel.eachComponent(type, model => {
    const drawn = api.getViewOfComponentModel(model)?.markerGroupMap;
    ecModel.eachSeries(({ id, option }) => { if (option[type]?.fitText === 'reference') drawn?.get(id)?.group.traverse?.(contain); });
  });
}

/** The box an element takes on the canvas, as far as it is not clipped; undefined when nothing of it is seen. */
function drawnBox(element: Element): Rect | undefined {
  const rect = element.getBoundingRect().clone();
  if (element.transform) rect.applyTransform(element.transform);
  let { x, y } = rect;
  let [right, bottom] = [x + rect.width, y + rect.height];
  for (const { shape } of element.__clipPaths ?? []) {
    if (shape?.width === undefined || shape.height === undefined) continue;
    const { x: left = 0, y: top = 0, width, height } = shape;
    [x, y, right, bottom] = [Math.max(x, left), Math.max(y, top), Math.min(right, left + width), Math.min(bottom, top + height)];
  }
  return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : undefined;
}
const joined = (a: Rect | undefined, b: Rect): Rect => {
  if (!a) return b;
  const [x, y] = [Math.min(a.x, b.x), Math.min(a.y, b.y)];
  return { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x, height: Math.max(a.y + a.height, b.y + b.height) - y };
};
const middle = ({ x, y, width, height }: Rect) => ({ x: x + width / 2, y: y + height / 2 });
const seen = ({ fill, opacity }: Element['style']) => !!fill && fill !== 'none' && fill !== 'transparent' && opacity !== 0;

const isSymbol = ({ shape }: Element) => shape?.symbolType !== undefined;

/** The point a text hangs on: the end of its line, the side of its mark that it stands at, the middle of a symbol, or its own middle. */
function anchorOf(text: Element, box: Rect): { x: number; y: number } {
  const host = text.__hostTarget;
  if (!host) return middle(box);
  const line = host.childOfName?.('line')?.shape;
  if (line) {
    const { x1 = 0, x2 = 0, y1 = 0, y2 = 0 } = line;
    const { x, y } = middle(box);
    return Math.hypot(x - x1, y - y1) < Math.hypot(x - x2, y - y2) ? { x: x1, y: y1 } : { x: x2, y: y2 };
  }
  const rect = host.getBoundingRect().clone();
  if (host.transform) rect.applyTransform(host.transform);
  const point = middle(rect);
  if (isSymbol(host)) return point;
  const position = host.textConfig?.position;
  // A pair of numbers is how the label of the selected range names the middle of the upper side.
  const side = typeof position === 'string' ? position.toLowerCase() : 'top';
  if (side.includes('left')) point.x = rect.x;
  if (side.includes('right')) point.x = rect.x + rect.width;
  if (side.includes('top')) point.y = rect.y;
  if (side.includes('bottom')) point.y = rect.y + rect.height;
  return point;
}

/** Every text that is drawn on the canvas, whoever draws it, in one box with its chip. */
function drawnTexts(api: Api): Map<Element, Rect> {
  const found = new Map<Element, Rect>();
  for (const element of api.getZr().storage.getDisplayList(true) as Element[]) {
    const owner = element.parent?.type === 'text' ? element.parent : element;
    if (element.type !== 'tspan' && owner === element) continue;
    // A label that found no room in its segment is written in letters of 0px.
    if (element.ignore || element.invisible || !seen(element.style) || owner.style.fontSize === 0) continue;
    const box = drawnBox(element);
    if (box) found.set(owner, joined(found.get(owner), box));
  }
  return found;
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

/**
 * Moves the statuses that lean over an edge of the plot into it, one after another along the bars, each to the first place clear of all that is
 * `drawn`. One without such a place stays where the engine drew it, and the others keep off it, so no status covers more than it did there.
 */
function placeStatuses(leaning: readonly { text: Element; box: Rect; shift: number }[], drawn: readonly Rect[], area: Rect, vertical: boolean): Map<Element, Rect> {
  const spotOf = ({ x, y, width, height }: Rect): ValueObstacle => ({ from: x, to: x + width, center: y + height / 2, thickness: height, at: x });
  const queue = [...leaning].sort((a, b) => Math.sign(a.shift) * (a.box.x - b.box.x));
  const boxes = new Map(queue.map(({ text, box }) => [text, box]));
  const staying = new Set<Element>();
  for (let waiting = queue; waiting.length;) {
    const taken = [...drawn, ...queue.filter(({ text }) => staying.has(text)).map(({ box }) => box)].map(spotOf);
    const without = waiting.filter(({ text, box, shift }) => {
      const direction = Math.sign(shift);
      const edge = direction > 0 ? area.x : -area.x - area.width;
      // Farther along, the status of a column would stand on the next one.
      const at = firstGap(box.width, { center: box.y + box.height / 2, thickness: box.height }, { start: edge, limit: edge + (vertical ? box.width : area.width), direction }, taken);
      if (at === undefined) return true;
      const moved = { ...box, x: direction > 0 ? at : -at - box.width };
      boxes.set(text, moved);
      taken.push(spotOf(moved));
      return false;
    });
    if (!without.length) break;
    for (const { text, box } of without) { staying.add(text); boxes.set(text, box); }
    waiting = waiting.filter(({ text }) => !staying.has(text));
  }
  return boxes;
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
function placeStackValues(pieces: readonly Element[][], occupied: ValueObstacle[], obstacleOf: (box: Rect, at?: { x: number; y: number }) => ValueObstacle) {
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
      const at = firstGap(length, across, { start, limit, direction }, occupied);
      if (at === undefined) continue;
      const near = direction > 0 ? at : -at - length;
      const [x, y] = horizontal ? [near, across.center - height / 2] : [across.center - width / 2, -near - height];
      Object.assign(element, { x, y, ignore: false });
      element.markRedraw();
      occupied.push(obstacleOf({ x, y, width, height }));
      break;
    }
  });
}

/**
 * Places each value where nothing is written, after all else is drawn. What is taken is read from the texts on the canvas, so whatever paints a
 * text takes part and no place is worked out twice. Names, units, references, notes, glyphs and ends keep their places; the values yield:
 * first those that are selected, then those of ordinary segments. Nothing of this outlives the draw but the widths of the values.
 */
function placeTexts(ecModel: GlobalModel, api: Api) {
  const bars: ValueBar[] = [];
  const values: PlacedValue[] = [];
  const segments: Element[] = [];
  const glyphs: Element[] = [];
  const pieces: Element[][] = [];
  const marks: SeriesModel[] = [];
  let grid: SeriesModel['coordinateSystem'];
  let vertical = false;
  let font: ChartTextFont | undefined;
  ecModel.eachSeries(series => {
    const system = series.coordinateSystem;
    if (system?.type !== 'cartesian2d') return;
    grid ??= system;
    const data = series.getData();
    if (series.option.valueObstacle) marks.push(series);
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
      if (host && text && fit) {
        font ??= fontOf(series.getModel('label'), ecModel);
        values.push({ host, text, fit, bar: bars.length });
      } else if (host && text && !text.ignore && text.style.fontSize !== 0) {
        if (fitText === 'status') glyphs.push(text);
        else if (series.option.fitText === 'segment') segments.push(text);
      }
      bars.push(vertical
        ? { from: -box.y, to: -(box.y + box.height), center: box.x + box.width / 2, thickness: Math.abs(box.width) }
        : { from: box.x, to: box.x + box.width, center: box.y + box.height / 2, thickness: Math.abs(box.height) });
    });
  });
  if (!grid) return;
  const area = grid.getArea();
  // Only names that are fitted here stand beside the plot; a time axis keeps its own rules.
  if (hasFittedNames(ecModel)) containReferences(ecModel, api, area);
  if (!values.length && !segments.length && !glyphs.length && !pieces.length) return;

  // A bar that is drawn again keeps the offset and distance it had.
  for (const text of glyphs) text.__hostTarget?.setTextConfig({ offset: [0, 0], distance: VALUE_DISTANCE });
  const texts = drawnTexts(api);
  const obstacleOf = (box: Rect, at = middle(box)): ValueObstacle => vertical
    ? { from: -(box.y + box.height), to: -box.y, center: box.x + box.width / 2, thickness: box.width, at: -at.y }
    : { from: box.x, to: box.x + box.width, center: box.y + box.height / 2, thickness: box.height, at: at.x };
  // The glyph of a tiny bar would lean over the names.
  const leaning = glyphs.flatMap(text => {
    const box = texts.get(text);
    const shift = box ? intoRoom(box.x, box.x + box.width, area.x, area.x + area.width) : 0;
    return box && shift ? [{ text, box, shift }] : [];
  });
  const placed = new Set<Element>([...values.map(({ text }) => text), ...segments, ...pieces.flat()]);
  if (leaning.length) {
    const moving = new Set(leaning.map(({ text }) => text));
    const drawn = [...texts].filter(([text]) => !placed.has(text) && !moving.has(text)).map(([, box]) => box);
    for (const [text, box] of placeStatuses(leaning, drawn, area, vertical)) {
      text.__hostTarget?.setTextConfig({ offset: [box.x - (texts.get(text)?.x ?? box.x), 0] });
      texts.set(text, box);
    }
  }
  const occupied: ValueObstacle[] = [];
  for (const [text, box] of texts) {
    if (placed.has(text)) continue;
    occupied.push(obstacleOf(box, anchorOf(text, box)));
    const host = text.__hostTarget;
    const symbol = host && isSymbol(host) ? drawnBox(host) : undefined;
    if (symbol) occupied.push(obstacleOf(symbol));
  }
  for (const { option, coordinateSystem } of marks) for (const point of option.data ?? []) {
    const [x, y] = coordinateSystem?.dataToPoint(point as unknown[]) ?? [NaN, NaN];
    // With its border.
    const size = (option.symbolSize ?? 0) + 2;
    if (Number.isFinite(x) && Number.isFinite(y)) occupied.push(obstacleOf({ x: x - size / 2, y: y - size / 2, width: size, height: size }));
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
    const box = texts.get(text);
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
    placeTexts(model as unknown as GlobalModel, engine as unknown as Api);
  });
  // While a Brush is dragged the engine draws the bars again without that step.
  echarts.registerUpdateLifecycle('afterupdate', (model, engine) => {
    if (typeof model.eachSeries === 'function' && !placed.delete(model)) placeTexts(model as unknown as GlobalModel, engine as unknown as Api);
  });
}

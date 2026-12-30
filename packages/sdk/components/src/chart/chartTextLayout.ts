import * as echarts from 'echarts/core';
import type { ECharts } from 'echarts/core';
import { readColorToken } from '@ap/ui/theme';
import { ACTIVE_ROW_FONT_WEIGHT, BAR_STATUS_OUTLINE, CHART_MARKS, columnSlotWidth, fitBarAlongPlot, pieceGapTrim } from './chartMarks';
import { chartTextLineHeight, getChartFontGeneration, measureChartText, type ChartTextFont } from './chartTextMeasure';
import type { StackValue } from './barSelectionPaint';
import { CANVAS_INSET, clears, donutRing, firstGap, fitAxisNames, fitTitle, labelFitsSegment, LOW_PANEL, nameGutter, nameStrip, placeValues, plotFoot, TICK_CLEARANCE, VALUE_DISTANCE, type FitTitle, type PlotFoot, type ValueBar, type ValueObstacle, type WidthScan } from './chartTextFit';
import { referenceLabelMatchesTick, thinValueTickIndices } from './valueAxisTicks';
import { alignedGrid, drawnTimes, scatterTimeAxis, type FitTime } from './scatterTimeAxis';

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
export type FitText = 'segment' | 'status' | 'reference' | 'caption';

type Rect = { x: number; y: number; width: number; height: number };
type Axis = { dim?: string; type?: string; model?: object; getExtent: () => [number, number]; scale: { getExtent: () => [number, number] }; toGlobalCoord: (at: number) => number; dataToCoord: (value: number) => number; getBandWidth?: () => number; isHorizontal: () => boolean; inverse?: boolean; position: string; grid: { getRect: () => Rect }; getViewLabels: () => { formattedLabel: string; tick: { value: number } }[] };
type Model = { get: (path: string | string[]) => unknown; getShallow: (key: string) => unknown; getModel: (path: string) => Model };
type GridModel = { option: Record<string, unknown>; coordinateSystem?: { update: (...args: unknown[]) => unknown } };
type AxisModel = Model & { axis: Axis; componentIndex: number; option: { axisLabel?: Record<string, unknown>; axisTick?: Record<string, unknown>; axisLine?: { lineStyle?: { color?: string } }; fitTitle?: FitTitle }; getCategories: () => readonly string[] | undefined; getCoordSysModel?: () => GridModel | undefined };
type BarItem = { label?: { fitValue?: FitValue; fitText?: FitText } };
/** What this file reads of an element of the engine. */
type Element = {
  type: string; id: number; name?: string; /** `name`: the name of an axis. */ anid?: string; ignore?: boolean; invisible?: boolean; silent?: boolean; parent?: Element; __hostTarget?: Element; __position?: string; __clipPaths?: Element[]; transform?: number[] | null;
  x: number; y: number; z?: number; z2?: number; z2EmphasisLift?: number; states?: { emphasis?: { z2?: number } }; path?: { data: ArrayLike<number>; len: () => number };
  shape?: Partial<Rect> & { symbolType?: string; x1?: number; x2?: number; y1?: number; y2?: number; cx?: number; cy?: number; r?: number; r0?: number; startAngle?: number; endAngle?: number; clockwise?: boolean };
  style: { fill?: unknown; stroke?: unknown; lineWidth?: number; opacity?: number; fontSize?: number; width?: number; text?: string }; extra?: { stackValue?: StackValue; boxNullCell?: boolean };
  textConfig?: { position?: unknown };
  getBoundingRect: () => Rect & { clone: () => Rect & { applyTransform: (matrix: number[]) => void } };
  getTextContent: () => Element | undefined; setTextConfig: (config: object) => void; setStyle: (style: object) => void; markRedraw: () => void;
  childOfName?: (name: string) => Element | undefined; childrenRef?: () => Element[]; traverse?: (visit: (element: Element) => void) => void;
};
type SdkMarkKind = 'bar' | 'bar-lane' | 'donut' | 'histogram' | 'boxplot';
type LineData = { each: (visit: (index: number) => void) => void; getRawDataItem: (index: number) => unknown; getItemGraphicEl: (index: number) => Element | undefined };
type SeriesModel = Model & {
  subType: string;
  option: { sdkMark?: SdkMarkKind; stackValues?: boolean; zeroStub?: boolean; fitText?: FitText; boxWidth?: unknown; markLine?: { fitText?: FitText; data?: readonly ({ name?: string; xAxis?: number; yAxis?: number })[] }; markArea?: { fitText?: FitText } };
  id: string;
  coordinateSystem?: { type: string; getArea: () => Rect; getBaseAxis: () => Axis; getAxis?: (dim: 'x' | 'y') => Axis | undefined };
  getData: () => { each: (visit: (index: number) => void) => void; get: (dim: string, index: number) => unknown; getRawDataItem: (index: number) => unknown; getItemLayout: (index: number) => Rect | undefined; getItemGraphicEl: (index: number) => Element | undefined };
};
type GlobalModel = Model & { eachComponent: ((type: string, visit: (model: AxisModel) => void) => void) & ((visit: (type: string, model: Model) => void) => void); eachSeries: (visit: (series: SeriesModel) => void) => void };
type Zr = object & { storage: { getDisplayList: (update: boolean) => unknown[] }; add: (el: object) => void; remove: (el: object) => void };
type Api = { getZr: () => Zr; getDom?: () => Element | undefined; getViewOfSeriesModel: (model: object) => { group: Element } | undefined; getViewOfComponentModel: (model: object) => { group: Element; markerGroupMap?: { get: (seriesId: string) => { group: Element; _lineData?: LineData } | undefined } } | undefined; getWidth: () => number; getHeight: () => number };

type Fit = { from: number; to: number; pitch: number; canvas: number; before: number; size: number; lineHeight: number; texts: readonly string[]; /** The same places in the weight of the bold row. */ bold: readonly string[] };
type NameMemo = { key: string; names: readonly string[]; gutter: WidthScan; strip: WidthScan; fits: Fit[]; /** The one asked for last. */ drawn?: Fit };
type ChartMemo = { names: Map<string, NameMemo>; widthKey: string; widths: Map<string, number>; /** By axis. */ titles: Map<string, { key: string; text: string; shift: number }> };
/** Kept beside the engine: an applied option rebuilds its axis models. */
const memos = new WeakMap<object, ChartMemo>();
/** One pass fits an axis twice, before and after the names take their room; two sizes stay known. */
const KEPT_FITS = 4;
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
/** The room under a grid that `lowerFeet` has set in this pass. */
const footOf = (grid: GridModel | undefined) => grid?.option.foot ? Number(grid.option.bottom) : undefined;

/** The room around the drawing of a filled panel, set in each pass from the height the engine has then: a resize needs no new option. */
function lowerFeet(ecModel: GlobalModel, api: Api) {
  ecModel.eachComponent('grid', ({ option }) => {
    const { foot } = option as GridModel['option'];
    if (!foot) return;
    const bottom = plotFoot(foot as PlotFoot, api.getHeight());
    const lower = bottom - (foot as PlotFoot)[1];
    Object.assign(option, { bottom });
    ecModel.eachComponent('graphic', graphic => {
      for (const element of (graphic.option as { elements?: { bottom?: number; onFoot?: number }[] }).elements ?? []) {
        if (element.onFoot !== undefined) element.bottom = element.onFoot + lower;
      }
    });
  });
  ecModel.eachSeries(series => {
    if (series.get('lowRing')) Object.assign(series.option, { radius: donutRing(Math.min(api.getWidth(), api.getHeight()), true).map(part => `${part}%`) });
  });
}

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
    const foot = column && footOf(axisModel.getCoordSysModel?.());
    if (foot && settings.reserved) label.height = foot - (Number(label.margin) || 0);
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
  // M4 (#4560): on a row axis, each omitted row name gets a 4px axis tick at the middle of its row; named rows get none.
  if (!column) {
    const lineColor = axisModel.option.axisLine?.lineStyle?.color;
    axisModel.option.axisTick = {
      ...axisModel.option.axisTick,
      show: true,
      alignWithLabel: true,
      length: CHART_MARKS.hiddenRowTickLength,
      ...(lineColor ? { lineStyle: { color: lineColor } } : {}),
      interval: (index: number) => written(index) === '',
    };
  }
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

/** The time axis of a scatter that follows a view, laid out for the period and the plot of this very pass. */
function fitFollowedTimeAxis(axisModel: AxisModel, ecModel: GlobalModel, api: Api) {
  const label = axisModel.option.axisLabel, fit = label?.fitTime as FitTime | undefined;
  const grid = axisModel.getCoordSysModel?.();
  const system = grid?.coordinateSystem as { resize: (...args: unknown[]) => void; getRect: () => Rect } | undefined;
  if (!label || !fit || !grid || !system) return;
  const time = fit.time(), dom = api.getDom?.() as unknown as HTMLElement | undefined;
  const aligned = dom ? alignedGrid(dom, fit.place()) : null;
  if (dom) drawnTimes.set(dom, { time, aligned });
  Object.assign(grid.option, aligned ? { ...aligned, containLabel: false, outerBoundsMode: 'none' } : { ...fit.grid, width: undefined, outerBoundsMode: 'auto' });
  // A timeline that reaches the right end can leave less than a pixel there, which is no room for a text.
  const font = aligned && aligned.right < 1 ? fontOf(axisModel.getModel('axisLabel'), ecModel) : undefined;
  const tried = new Set<string>();
  let key = '';
  let placed = 0;
  /** Places the ticks for `width`: `fewer` accepts only strictly fewer ticks; `untried` also accepts a count not tried yet. */
  const place = (width: number, mode: 'any' | 'fewer' | 'untried' = 'any') => {
    const { min, max } = axisModel.option as { min?: () => number | undefined; max?: () => number | undefined };
    const range = [min?.(), max?.()];
    if (range[0] === undefined || range[1] === undefined) return false;
    const axis = scatterTimeAxis([], width, [range[0], range[1]], font);
    const count = axis.axisLabel?.customValues?.length ?? 0;
    const next = JSON.stringify(axis);
    if (next === key) return false;
    if (mode === 'fewer' && count >= placed) return false;
    if (mode === 'untried' && count >= placed && tried.has(next)) return false;
    key = next;
    placed = count;
    tried.add(next);
    Object.assign(label, axis.axisLabel);
    axisModel.option.axisTick = { ...axisModel.option.axisTick, ...axis.axisTick };
    return true;
  };
  if (Object.hasOwn(system, 'resize')) Reflect.deleteProperty(system, 'resize');
  const { resize } = system;
  // Two tick counts can each yield the width that asks for the other, so never iterate to a fixed point: lay out once, again if that width takes other ticks, then once more if the second width takes fewer ticks or an untried count (falling back to fewer once if that untried count does not fit).
  system.resize = (...args) => {
    Reflect.deleteProperty(system, 'resize');
    const { left, right } = fit.grid;
    // The timeline owns the aligned width, including which side of a tick threshold it falls on.
    place(aligned ? aligned.width : api.getWidth() - left - right);
    resize.apply(system, args);
    if (!aligned && place(system.getRect().width)) {
      resize.apply(system, args);
      if (place(system.getRect().width, 'untried')) {
        resize.apply(system, args);
        if (place(system.getRect().width, 'fewer')) resize.apply(system, args);
      }
    }
  };
}

/** Whether the option applied now declares text that is fitted to a font here. */
export function hasFittedText(chart: ECharts): boolean {
  const ecModel = (chart as unknown as { getModel?: () => GlobalModel | null }).getModel?.();
  if (!ecModel || typeof ecModel.eachComponent !== 'function') return memos.has(chart.getZr?.());
  let found = false;
  for (const type of ['xAxis', 'yAxis']) {
    ecModel.eachComponent(type, axis => {
      const label = axis.option.axisLabel;
      const names = label?.fitNames as FitNames | undefined;
      found ||= (!!names && !names.texts) || !!label?.fitTime || !!axis.option.fitTitle;
    });
  }
  if (found) return true;
  ecModel.eachSeries?.(series => {
    if (found || series.subType !== 'bar') return;
    const data = series.getData?.();
    data?.each(index => {
      if (!found && (data.getRawDataItem(index) as BarItem | null)?.label?.fitValue) found = true;
    });
  });
  return found;
}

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
 * The places of the labels that are moved. A move is allowed when the text then covers no other owner more than where the engine drew both.
 */
function movesOver(painted: Map<Element, Paint>, yields: ReadonlySet<Element>) {
  const drawn = new Map(painted);
  const cover = (box: Rect, boxes: readonly Rect[] = []) => boxes.reduce((sum, each) => sum + shared(box, each), 0);
  return {
    allows(text: Element, box: Rect) {
      const engine = drawn.get(text)?.boxes[0];
      if (!engine) return false;
      for (const [owner, { boxes }] of painted) {
        if (owner === text || owner === text.__hostTarget || yields.has(owner)) continue;
        const now = cover(box, boxes);
        if (now > 0.01 && now > cover(engine, drawn.get(owner)?.boxes) + 0.01) return false;
      }
      return true;
    },
    accept(text: Element, box: Rect) { painted.set(text, { boxes: [box], kind: 'text' }); },
  };
}
type Moves = ReturnType<typeof movesOver>;

/**
 * When an upright value axis thins its labels for lack of height, anchors at 0 and keeps every n-th step
 * (matching the same indices on paired axes of the same grid, e.g. Pareto 0%, 40%, 80%) while leaving grid lines intact (#4560 B2-1).
 */
function fitVerticalValueTicks(ecModel: GlobalModel, api: Api) {
  type AxisEntry = {
    items: { el: Element; value: number }[];
    stride: number;
    position: string;
  };
  const byGrid = new Map<object | undefined, AxisEntry[]>();
  ecModel.eachComponent('yAxis', axisModel => {
    const axis = axisModel.axis;
    if (!axis || axis.type !== 'value' || axisModel.option.axisLabel?.show === false) return;
    const view = api.getViewOfComponentModel(axisModel);
    if (!view?.group) return;
    const items: { el: Element; value: number }[] = [];
    view.group.traverse?.(el => {
      if (!el.anid?.startsWith('label_') || el.invisible) return;
      const value = Number(el.anid.slice(6));
      if (!Number.isFinite(value)) return;
      items.push({ el, value });
    });
    if (items.length < 2) return;
    items.sort((a, b) => a.value - b.value);
    const labelOpt = axisModel.option.axisLabel;
    if (labelOpt?.showMinLabel === false && items.length > 0) items.shift();
    if (labelOpt?.showMaxLabel === false && items.length > 0) items.pop();
    if (items.length < 2) return;
    const firstItem = items[0];
    const lastItem = items.at(-1);
    if (!firstItem || !lastItem) return;
    const firstY = axis.toGlobalCoord(axis.dataToCoord(firstItem.value));
    const lastY = axis.toGlobalCoord(axis.dataToCoord(lastItem.value));
    const stepPx = Math.abs(lastY - firstY) / (items.length - 1);
    if (!(stepPx > 0)) return;
    const font = fontOf(axisModel.getModel('axisLabel'), ecModel);
    let labelH = font.fontSize;
    for (const { el } of items) {
      const h = el.getBoundingRect().height;
      if (Number.isFinite(h) && h > labelH) labelH = h;
    }
    const minPitch = labelH + 2;
    const needsThin = stepPx < minPitch || items.some(({ el }) => el.ignore);
    const stride = needsThin ? Math.max(2, Math.ceil(minPitch / stepPx)) : 1;
    const gridKey = axisModel.getCoordSysModel?.();
    const list = byGrid.get(gridKey) ?? [];
    list.push({ items, stride, position: axis.position });
    byGrid.set(gridKey, list);
  });
  for (const group of byGrid.values()) {
    for (const entry of group) {
      // Paired axes with the same tick count share the coarsest stride and a common phase anchored on the left axis's 0 (#4560 C6).
      const paired = group.filter(other => other.items.length === entry.items.length);
      const sharedStride = paired.reduce((max, other) => Math.max(max, other.stride), entry.stride);
      if (sharedStride <= 1) continue;
      const anchorAxis = paired.find(other => other.position !== 'right') ?? entry;
      const kept = thinValueTickIndices(anchorAxis.items.map(it => it.value), sharedStride);
      entry.items.forEach(({ el }, i) => {
        const shouldIgnore = !kept.has(i);
        if (el.ignore !== shouldIgnore) {
          el.ignore = shouldIgnore;
          el.markRedraw();
        }
      });
    }
  }
}

/** Hides a reference line's label only when a tick label really painted (not hidden by overlap) on its carrying axis writes that exact value and text (#4560 C1, AC4, C5). */
function dedupeReferenceLabels(ecModel: GlobalModel, api: Api) {
  const tickInfoByAxis = new Map<object, { painted: { formattedLabel: string; tick: { value: number } }[]; step: number | undefined }>();
  const tickInfoFor = (axis: Axis) => {
    const axisModel = axis.model;
    if (!axisModel) return { painted: [], step: undefined };
    let info = tickInfoByAxis.get(axisModel);
    if (info) return info;
    const painted: { formattedLabel: string; tick: { value: number } }[] = [];
    const allValues: number[] = [];
    api.getViewOfComponentModel(axisModel)?.group.traverse?.(el => {
      if (!el.anid?.startsWith('label_') || el.invisible) return;
      const value = Number(el.anid.slice(6));
      if (!Number.isFinite(value)) return;
      allValues.push(value);
      if (!el.ignore) painted.push({ formattedLabel: String(el.style.text ?? ''), tick: { value } });
    });
    const sorted = [...new Set(allValues)].sort((a, b) => a - b);
    let minGap = Infinity;
    for (let i = 1; i < sorted.length; i++) {
      const gap = (sorted[i] ?? 0) - (sorted[i - 1] ?? 0);
      if (gap > 0 && gap < minGap) minGap = gap;
    }
    info = { painted, step: Number.isFinite(minGap) ? minGap : undefined };
    tickInfoByAxis.set(axisModel, info);
    return info;
  };
  ecModel.eachComponent('markLine', model => {
    const drawn = api.getViewOfComponentModel(model)?.markerGroupMap;
    ecModel.eachSeries(series => {
      if (series.option.markLine?.fitText !== 'reference' || !series.coordinateSystem?.getAxis) return;
      const lineData = drawn?.get(series.id)?._lineData;
      if (!lineData) return;
      lineData.each(idx => {
        const host = lineData.getItemGraphicEl(idx);
        const text = host?.getTextContent();
        const raw = lineData.getRawDataItem(idx) as { name?: string; xAxis?: number; yAxis?: number } | undefined;
        if (!raw || !text) return;
        const axisDim = typeof raw.yAxis === 'number' ? 'y' : typeof raw.xAxis === 'number' ? 'x' : undefined;
        const value = axisDim === 'y' ? raw.yAxis : axisDim === 'x' ? raw.xAxis : undefined;
        const axis = axisDim ? series.coordinateSystem?.getAxis?.(axisDim) : undefined;
        if (!axis || value === undefined) return;
        const label = String(text.style.text ?? raw.name ?? '');
        const { painted, step } = tickInfoFor(axis);
        const redundant = referenceLabelMatchesTick(label, value, painted, step);
        if (text.ignore !== redundant) {
          text.ignore = redundant;
          text.markRedraw();
        }
      });
    });
  });
}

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
type Span = { from: number; to: number };
const lengthOf = ({ from, to }: Span) => Math.abs(to - from);
/** One order for the glyphs of a chart whatever the order they are drawn in: by their place, and by series where two share it. */
const byPlace = (a: Glyph, b: Glyph) => a.bar.to - b.bar.to || a.bar.from - b.bar.from || a.bar.center - b.bar.center || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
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
const holds = (room: Span, { from, to }: Span) => from >= room.from - 0.01 && to <= room.to + 0.01;
const isStatus = ({ style }: Element) => !!style.text?.startsWith('{status|');

type Spot = { owner: Element; box: Rect };
/** Px across the bars of one strip of the index: about a row, so that a glyph meets the paint of its own track and of little else. */
const STRIP = 16;
/** What is painted within `sides`, the plot across the bars, found by its place there. */
function spotsAcross(across: (box: Rect) => Span, sides: Span) {
  const strips = new Map<number, Spot[]>();
  const stripsOf = (box: Rect) => {
    const { from, to } = across(box);
    const [first, last] = [Math.floor(Math.max(from, sides.from) / STRIP), Math.floor(Math.min(to, sides.to) / STRIP)];
    return last >= first ? Array.from({ length: last - first + 1 }, (_, i) => first + i) : [];
  };
  return {
    add(owner: Element, box: Rect) {
      for (const at of stripsOf(box)) {
        const strip = strips.get(at);
        if (strip) strip.push({ owner, box }); else strips.set(at, [{ owner, box }]);
      }
    },
    /** All that lies beside a box along the bars; what spans two strips can come twice. */
    beside(box: Rect): Spot[] {
      const { from, to } = across(box);
      return stripsOf(box).flatMap(at => strips.get(at) ?? []).filter(spot => { const other = across(spot.box); return other.from < to && from < other.to; });
    },
  };
}

/**
 * Leaves each status glyph that has room where the engine drew it, moves the others one after another along their own bars, each to the first
 * clear place, and leaves out those without one. Without room are those that hang over an edge of the plot, those whose letter the status
 * outline of another piece would cut, because the outlines are painted over the glyphs, and, of glyphs that meet inside the plot, those on the
 * shorter pieces, because a glyph is read best on a piece that holds it. A place lies in the plot both ways, with the middle of the glyph on its own bar.
 */
function placeStatuses(glyphs: readonly Glyph[], painted: Map<Element, Paint>, yields: ReadonlySet<Element>, bars: readonly ValueBar[], hosts: ReadonlyMap<Element, number>, area: Rect, vertical: boolean) {
  /** Px that run with the value, as in a `ValueBar`, so upright bars count upwards. */
  const along = ({ x, y, width, height }: Rect): Span => vertical ? { from: -(y + height), to: -y } : { from: x, to: x + width };
  const across = ({ x, y, width, height }: Rect): Span => vertical ? { from: x, to: x + width } : { from: y, to: y + height };
  const [plot, sides] = [along(area), across(area)];
  const inPlot = (box: Rect) => holds(plot, along(box)) && holds(sides, across(box));
  // Pieces do not cover each other, so a glyph within its own meets nothing unless a point glyph or another painted text (e.g. a selection range label) sits over it.
  const points = glyphs.length > 0 && [...painted.keys()].some(owner => isStatus(owner) && !(owner.__hostTarget && hosts.has(owner.__hostTarget)));
  const hitsOtherText = (text: Element, box: Rect) => {
    for (const [owner, paint] of painted) {
      if (owner === text || yields.has(owner) || paint.kind !== 'text') continue;
      if (paint.boxes.some(other => meets(other, box))) return true;
    }
    return false;
  };
  const open = glyphs.flatMap(glyph => {
    const box = painted.get(glyph.text)?.boxes[0];
    const { from, to, center, thickness } = glyph.bar;
    const whole = box && !points && inPlot(box) && holds({ from: Math.min(from, to), to: Math.max(from, to) }, along(box)) && holds({ from: center - thickness / 2, to: center + thickness / 2 }, across(box)) && !hitsOtherText(glyph.text, box);
    return box && !whole ? [{ ...glyph, box }] : [];
  });
  if (!open.length) return;
  // Until it has its place, a glyph takes no room from another.
  for (const { text } of open) painted.delete(text);
  const spots = spotsAcross(across, sides);
  for (const [owner, { boxes }] of painted) if (!yields.has(owner)) for (const box of boxes) spots.add(owner, box);
  const settle = (text: Element, box: Rect) => {
    painted.set(text, { boxes: [box], kind: 'text' });
    spots.add(text, box);
  };

  const isOwn = (outline: Element, { from, to, center, thickness }: ValueBar) => {
    const round = outline.getBoundingRect();
    const [length, width] = [along(round), across(round)];
    return Math.abs(length.from + length.to - from - to) <= Math.abs(to - from) && Math.abs(width.from + width.to - 2 * center) <= thickness;
  };
  const homeless = open.sort((a, b) => lengthOf(b.bar) - lengthOf(a.bar) || byPlace(a, b)).flatMap(glyph => {
    const { text, bar, box } = glyph;
    const letter = letterOf(text);
    const taken = ({ owner, box: other }: Spot) => {
      if (isStatus(owner)) return meets(other, box);
      if (owner.name === BAR_STATUS_OUTLINE && !!letter) return meets(other, letter) && !isOwn(owner, bar);
      // A glyph inside a widened bar can overlap a selection range label or note drawn over the bar (#4560 M5).
      return painted.get(owner)?.kind === 'text' && meets(other, box);
    };
    if (inPlot(box) && !spots.beside(box).some(taken)) { settle(text, box); return []; }
    const { from, to } = along(box);
    const lean = holds(plot, { from, to }) ? 0 : Math.sign(intoRoom(from, to, plot.from, plot.to));
    return [{ ...glyph, /** It has to move along the bar. */ leans: lean !== 0, direction: lean || (bar.to < bar.from ? -1 : 1) }];
  }).sort((a, b) => Number(b.leans) - Number(a.leans) || a.direction - b.direction || a.direction * byPlace(a, b));
  if (!homeless.length) return;

  /** The bars of each row or column, those side by side apart. */
  const tracks = new Map<number, { host: Element; bar: ValueBar }[]>();
  for (const [host, index] of hosts) {
    const bar = bars[index];
    const track = bar && tracks.get(bar.center);
    if (track) track.push({ host, bar }); else if (bar) tracks.set(bar.center, [{ host, bar }]);
  }
  for (const { text, bar, box, leans, direction } of homeless) {
    const spanOf = ({ from, to }: Span) => { const [near, far] = [direction * from, direction * to].sort((a, b) => a - b) as [number, number]; return { near, far }; };
    // Its middle has to lie on its own bar, else it reads as the status of the next. The engine writes it beside a column that is narrower than the glyph.
    const { from, to } = across(box);
    const onTrack = (middle: number) => Math.abs(middle - bar.center) <= bar.thickness / 2;
    const toBar = onTrack((from + to) / 2) ? 0 : bar.center - (from + to) / 2;
    const shift = toBar + (holds(sides, { from: from + toBar, to: to + toBar }) ? 0 : intoRoom(from + toBar, to + toBar, sides.from, sides.to));
    const inside = vertical ? { ...box, x: box.x + shift } : { ...box, y: box.y + shift };
    const { near, far } = spanOf(along(box));
    const [own, room] = [spanOf(bar), spanOf(plot)];
    const start = leans ? room.near : Math.max(direction * bar.from, room.near);
    // To be read as the status of its own bar, it stops at the next piece that has room for a status of its own.
    const limit = (tracks.get(bar.center) ?? []).reduce((end, { host, bar: other }) => {
      const span = spanOf(other);
      return host !== text.__hostTarget && span.far > own.far && inked(host.style.fill) && span.far - span.near >= far - near ? Math.min(end, span.near) : end;
    }, room.far);
    const others = spots.beside(inside);
    // Some px behind what stands before it where the row has them, else right beside it.
    const free = [VALUE_DISTANCE, 0].flatMap(gap => [start, ...others.map(other => spanOf(along(other.box)).far + gap)].filter(at => at >= start && at + far - near <= limit).sort((a, b) => a - b));
    const place = !onTrack((from + to) / 2 + shift) ? undefined : (leans ? free : [near, ...free]).map(at => {
      const step = direction * (at - near);
      return vertical ? { ...inside, y: inside.y - step } : { ...inside, x: inside.x + step };
    }).find(each => inPlot(each) && !others.some(other => other.owner !== text.__hostTarget && meets(other.box, each)));
    if (place) {
      text.__hostTarget?.setTextConfig({ offset: [place.x - box.x, place.y - box.y] });
      settle(text, place);
    } else {
      text.ignore = true;
      text.markRedraw();
    }
  }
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

/** Keeps the value of each selected segment in its piece (sliding inside the segment if an obstacle crosses its center), or puts it on the first of its chips that has room past the stack. */
function placeStackValues(pieces: readonly Element[][], occupied: ValueObstacle[], obstacleOf: (box: Rect) => ValueObstacle, vertical: boolean) {
  const rows = new Map<string, Element[][]>();
  for (const piece of pieces) {
    const [first] = piece;
    const inside = first?.extra?.stackValue?.chip ? undefined : first;
    if (inside) {
      const box = inside.getBoundingRect();
      const spot = obstacleOf(box);
      if (clears(spot, occupied)) { occupied.push(spot); continue; }
      const interior = inside.extra?.stackValue?.interior;
      if (interior) {
        const across = vertical
          ? { center: box.x + box.width / 2, thickness: box.width }
          : { center: box.y + box.height / 2, thickness: box.height };
        const length = vertical ? box.height : box.width;
        const [start, limit] = vertical
          ? [-(interior.y + interior.height), -interior.y]
          : [interior.x, interior.x + interior.width];
        const at = firstGap(length, across, { start, limit, direction: 1 }, occupied);
        if (at !== undefined) {
          const moved: Rect = vertical
            ? { ...box, y: -at - box.height }
            : { ...box, x: at };
          Object.assign(inside, { x: moved.x - box.x, y: moved.y - box.y, ignore: false });
          inside.markRedraw();
          occupied.push(obstacleOf(moved));
          continue;
        }
      }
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
  // M4 (#4560 B1-1): ECharts emits extent-boundary ticks and may ignore outermost ticks regardless of `interval`; sync every tick to unnamed rows.
  ecModel.eachComponent('yAxis', axisModel => {
    const label = axisModel.option.axisLabel;
    const isNamed = typeof label?.interval === 'function' ? label.interval as (index: number) => boolean : undefined;
    if (!label?.fitNames || !isNamed) return;
    api.getViewOfComponentModel(axisModel)?.group.traverse?.(element => {
      if (!element.anid?.startsWith('ticks_')) return;
      const index = Number(element.anid.slice(6));
      if (!Number.isInteger(index)) return;
      const hidden = isNamed(index);
      if (element.ignore !== hidden) {
        element.ignore = hidden;
        element.markRedraw();
      }
    });
  });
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
  const captions: { text: Element; band: number; font: ChartTextFont; full: string }[] = [];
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
    if (series.subType === 'scatter' && series.option.fitText === 'caption') {
      const band = system.getBaseAxis().getBandWidth?.() ?? 0;
      const captionFont = fontOf(series.getModel('label'), ecModel);
      data.each(index => {
        const host = data.getItemGraphicEl(index);
        const text = host?.getTextContent() ?? host?.childrenRef?.()[0]?.getTextContent();
        if (!text) return;
        const full = String(text.style.text ?? '');
        if (!full) return;
        text.ignore = false;
        captions.push({ text, band, font: captionFont, full });
      });
      return;
    }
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
  fitVerticalValueTicks(ecModel, api);
  dedupeReferenceLabels(ecModel, api);
  const area = grid.getArea();
  // Only names that are fitted here stand beside the plot; a time axis keeps its own rules.
  const references = hasFittedNames(ecModel) ? referenceHosts(ecModel, api) : [];
  if (!references.length && !values.length && !segments.length && !glyphs.length && !pieces.length && !captions.length) return;

  // A bar that is drawn again keeps the offset and distance it had.
  for (const { text } of glyphs) text.__hostTarget?.setTextConfig({ offset: [0, 0], distance: VALUE_DISTANCE });
  const painted = paintedOwners(ecModel, api);
  const yields = new Set<Element>([...values.map(({ text }) => text), ...segments, ...pieces.flat(), ...captions.map(({ text }) => text)]);
  const moves = movesOver(painted, yields);
  containReferences(references, painted, moves, area);
  // The glyph of a tiny bar would lean over the names.
  placeStatuses(glyphs, painted, yields, bars, hosts, area, vertical);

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
  placeStackValues(pieces, occupied, obstacleOf, vertical);
  for (const text of segments) {
    const box = painted.get(text)?.boxes[0];
    const piece = text.__hostTarget && drawnBox(text.__hostTarget);
    // The engine's own label layout asks the same of the segment, but not while a Brush is dragged.
    if (!box || (piece && labelFitsSegment(box, piece) && clears(obstacleOf(box), occupied))) continue;
    text.ignore = true;
    text.markRedraw();
  }
  // M5 (#4560, FIX7 F4): fit empty-box captions to the inside of their dashed cell (width and height); shorten by common text rule or leave out.
  for (const { text, band, font: captionFont, full } of captions) {
    const box = painted.get(text)?.boxes[0];
    if (!box) continue;
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    let cellBox: Rect | undefined;
    for (const [owner, paint] of painted) {
      if (!owner.extra?.boxNullCell) continue;
      const rect = paint.boxes[0];
      if (rect && cx >= rect.x && cx <= rect.x + rect.width && cy >= rect.y && cy <= rect.y + rect.height) {
        cellBox = rect;
        break;
      }
    }
    const innerLeft = cellBox ? cellBox.x + 2 : area.x;
    const innerRight = cellBox ? cellBox.x + cellBox.width - 2 : area.x + area.width;
    const innerTop = cellBox ? cellBox.y + 1 : area.y;
    const innerBottom = cellBox ? cellBox.y + cellBox.height - 1 : area.y + area.height;
    const fitsCell = (rect: Rect) => !cellBox || (
      rect.x >= innerLeft - 0.01 && rect.x + rect.width <= innerRight + 0.01
      && rect.y >= innerTop - 0.01 && rect.y + rect.height <= innerBottom + 0.01
    );
    const maxW = cellBox
      ? Math.max(0, Math.min(innerRight - innerLeft, 2 * Math.min(cx - innerLeft, innerRight - cx)))
      : Math.min(band > 0 ? band - 4 : box.width, 2 * Math.min(cx - area.x, area.x + area.width - cx));
    const heightFits = !cellBox || box.height <= innerBottom - innerTop + 0.01;
    let fitted = heightFits && maxW > 0 ? fitTitle({ name: full, unit: '' }, maxW, captionFont) : '';
    const measureCandidate = (label: string): Rect | undefined => {
      if (!label) return undefined;
      if (label !== text.style.text) text.setStyle({ text: label });
      return label === full ? box : drawnBox(text);
    };
    let candidate = measureCandidate(fitted);
    if (fitted && candidate && cellBox && !fitsCell(candidate)) {
      const scaledW = maxW * ((innerRight - innerLeft) / Math.max(1, candidate.width)) - 0.5;
      fitted = scaledW > 0 ? fitTitle({ name: full, unit: '' }, scaledW, captionFont) : '';
      candidate = measureCandidate(fitted);
      if (candidate && !fitsCell(candidate)) { fitted = ''; candidate = undefined; }
    }
    const clearsPainted = (rect: Rect) => {
      if (rect.x < area.x - 0.5 || rect.x + rect.width > area.x + area.width + 0.5) return false;
      for (const [owner, paint] of painted) {
        if (owner === text || yields.has(owner) || owner.extra?.boxNullCell) continue;
        if (paint.boxes.some(other => meets(other, rect))) return false;
      }
      return true;
    };
    if (fitted && candidate && fitsCell(candidate) && clearsPainted(candidate)) {
      painted.set(text, { boxes: [candidate], kind: 'text' });
      yields.delete(text);
      text.markRedraw();
    } else {
      if (text.style.text !== full) text.setStyle({ text: full });
      text.ignore = true;
      text.markRedraw();
    }
  }
}

const savedBoxWidths = new WeakMap<object, unknown>();

/**
 * Sizes SDK-marked box plots to 65% of the real slot width, capped at `columnMaxWidth`, right before `boxplotLayout` (priority 1000),
 * and restores the declared `boxWidth` immediately after (priority 1001) so consumer/builder options are never overwritten (#4560 C2, AC5, AC9).
 */
function sizeBoxplotWidths(ecModel: GlobalModel) {
  ecModel.eachSeries(series => {
    if (series.subType !== 'boxplot' || series.option.sdkMark !== 'boxplot') return;
    const axis = series.coordinateSystem?.getBaseAxis();
    const band = axis?.getBandWidth?.();
    if (typeof band === 'number' && band > 0) {
      if (!savedBoxWidths.has(series.option)) savedBoxWidths.set(series.option, series.option.boxWidth);
      const w = columnSlotWidth(band);
      series.option.boxWidth = [w, w];
    }
  });
}

function restoreBoxplotWidths(ecModel: GlobalModel) {
  ecModel.eachSeries(series => {
    if (series.subType !== 'boxplot' || !savedBoxWidths.has(series.option)) return;
    series.option.boxWidth = savedBoxWidths.get(series.option);
    savedBoxWidths.delete(series.option);
  });
}

/** M1 (#4560 B1-2, B2): 0 and tiny (< 2px) SDK-marked unstacked, lane, Top N and Pareto bars draw at least 2px inside the plot. */
function enforceMinBarLength(ecModel: GlobalModel) {
  const minLen = CHART_MARKS.barMinLength;
  ecModel.eachSeries(series => {
    if (series.subType !== 'bar' || series.get('silent')) return;
    if (series.option.sdkMark !== 'bar' && series.option.sdkMark !== 'bar-lane') return;
    const stack = series.get('stack');
    if (stack && series.option.zeroStub !== true) return;
    const baseAxis = series.coordinateSystem?.getBaseAxis();
    if (!baseAxis) return;
    const horizontal = !baseAxis.isHorizontal();
    const plot = series.coordinateSystem?.getArea?.();
    const data = series.getData();
    data.each(index => {
      const layout = data.getItemLayout(index);
      if (!layout || ![layout.x, layout.y, layout.width, layout.height].every(Number.isFinite)) return;
      const base = horizontal ? layout.x : layout.y;
      const length = horizontal ? layout.width : layout.height;
      if (Math.abs(length) >= minLen) return;
      const fitted = fitBarAlongPlot(base, length, horizontal, plot, minLen);
      if (!fitted) return;
      if (horizontal) {
        layout.x = fitted.start;
        layout.width = fitted.length;
      } else {
        layout.y = fitted.start;
        layout.height = fitted.length;
      }
    });
  });
}

type SeamPathInstance = object & {
  __zr?: object;
  attr: (props: { shape: { rects: number[]; quads: number[] }; style: { fill: string }; silent: boolean; ignore: boolean; z: number; z2: number }) => void;
};
type SeamPathCtor = new (opts: object) => SeamPathInstance;
let cachedSeamPathCtor: SeamPathCtor | null = null;
const seamPaths = new WeakMap<object, SeamPathInstance>();

function seamPathCtor(): SeamPathCtor | null {
  if (cachedSeamPathCtor) return cachedSeamPathCtor;
  const g = (echarts as unknown as { graphic?: { extendShape?: (spec: object) => SeamPathCtor } }).graphic;
  if (typeof g?.extendShape !== 'function') return null;
  cachedSeamPathCtor = g.extendShape({
    type: 'sdk-piece-gap',
    shape: { rects: [] as number[], quads: [] as number[] },
    buildPath(
      ctx: { rect: (x: number, y: number, w: number, h: number) => void; moveTo: (x: number, y: number) => void; lineTo: (x: number, y: number) => void; closePath: () => void },
      shape: { rects: number[]; quads: number[] },
    ) {
      const { rects, quads } = shape;
      for (let i = 0; i < rects.length; i += 4) {
        ctx.rect(rects[i] ?? 0, rects[i + 1] ?? 0, rects[i + 2] ?? 0, rects[i + 3] ?? 0);
      }
      for (let i = 0; i < quads.length; i += 8) {
        ctx.moveTo(quads[i] ?? 0, quads[i + 1] ?? 0);
        ctx.lineTo(quads[i + 2] ?? 0, quads[i + 3] ?? 0);
        ctx.lineTo(quads[i + 4] ?? 0, quads[i + 5] ?? 0);
        ctx.lineTo(quads[i + 6] ?? 0, quads[i + 7] ?? 0);
        ctx.closePath();
      }
    },
  });
  return cachedSeamPathCtor;
}

const hasStrokeBorder = (el: Element) => Boolean(el.style?.stroke && el.style.stroke !== 'none' && Number(el.style.lineWidth ?? 0) > 0);

/**
 * Single owner of the 1 px card-surface seam between touching SDK pieces (#4560 C3, G):
 * paints ONE silent ZRender Path per chart above pieces and their emphasis (z=2, z2=2.5; piece emphasis lift capped at 0.5)
 * and below glyphs, value labels (z2=3), status/selection rings (z=3) and reference lines (z=5), leaving engine geometry and hit
 * testing untouched. It reads the final shapes drawn by the engine (no per-frame animation tracking or custom grid clip).
 */
function paintPieceGaps(ecModel: GlobalModel, api: Api) {
  const zr = api.getZr();
  const rects: number[] = [];
  const quads: number[] = [];
  const gap = CHART_MARKS.pieceGap;
  const stackTracks = new Map<string, Map<string, { outer: number; cross: number }>>();
  const capEmphasisLift = (el: Element) => {
    // Keep hovered pieces above non-hovered siblings (z2=1 -> 1.5) while staying strictly below the seam (z2=2.5) and value labels (z2=3) (#4560 G2).
    // Lead decision (#4560 C7): above 3,000 drawn elements ECharts lifts the hovered piece onto its canvas hover layer over the 1 px seam while hovered; accepted as-is.
    el.z2EmphasisLift = 0.5;
    if (el.states?.emphasis && el.states.emphasis.z2 !== undefined && el.states.emphasis.z2 >= 2.5) {
      el.states.emphasis.z2 = (el.z2 ?? 1) + 0.5;
    }
  };

  ecModel.eachSeries(series => {
    const mark = series.option.sdkMark;
    if (!mark) return;
    if (series.subType === 'bar' && mark === 'bar') {
      if (series.get('silent')) return;
      const stack = series.get('stack');
      if (!stack) return;
      const baseAxis = series.coordinateSystem?.getBaseAxis();
      if (!baseAxis) return;
      const horizontal = !baseAxis.isHorizontal();
      const groupKey = `${String(stack)}:${horizontal ? 'h' : 'v'}:${String(series.get('xAxisIndex') ?? 0)}:${String(series.get('yAxisIndex') ?? 0)}`;
      let tracks = stackTracks.get(groupKey);
      if (!tracks) stackTracks.set(groupKey, tracks = new Map());
      const data = series.getData();
      const baseDim = baseAxis.dim ?? (horizontal ? 'y' : 'x');
      const isTime = baseAxis.type === 'time';
      data.each(index => {
        const el = data.getItemGraphicEl(index);
        if (!el || el.ignore || el.invisible || !el.shape) return;
        const { x = NaN, y = NaN, width = NaN, height = NaN } = el.shape;
        if (![x, y, width, height].every(Number.isFinite)) return;
        const rx = x + el.x;
        const ry = y + el.y;
        const len = horizontal ? width : height;
        if (Math.abs(len) <= 0.01) return;
        const baseEdge = horizontal ? rx : ry;
        const outerEdge = baseEdge + len;
        const crossCenter = horizontal ? ry + height / 2 : rx + width / 2;
        const sign = Math.sign(len);
        const slotId = isTime ? index : data.get(baseDim, index);
        const trackKey = `${String(slotId)}:${sign}`;
        const prev = tracks.get(trackKey);
        tracks.set(trackKey, { outer: outerEdge, cross: crossCenter });
        if (!prev || Math.abs(prev.outer - baseEdge) > 0.5 || Math.abs(prev.cross - crossCenter) > 0.5) return;
        if (pieceGapTrim(Math.abs(len)) === 0) return;
        capEmphasisLift(el);
        if (horizontal) {
          const sy = Math.min(ry, ry + height);
          const sh = Math.abs(height);
          const sx = sign > 0 ? rx : rx - gap;
          rects.push(sx, sy, gap, sh);
        } else {
          const sx = Math.min(rx, rx + width);
          const sw = Math.abs(width);
          const sy = sign < 0 ? ry - gap : ry;
          rects.push(sx, sy, sw, gap);
        }
      });
    } else if (series.subType === 'pie' && mark === 'donut') {
      const data = series.getData();
      type Slice = { el: Element; cx: number; cy: number; r0: number; r: number; startAngle: number; endAngle: number; selected: boolean };
      const slices: Slice[] = [];
      data.each(index => {
        const el = data.getItemGraphicEl(index);
        if (!el || el.ignore || el.invisible || !el.shape) return;
        const { cx = NaN, cy = NaN, r0 = 0, r = NaN, startAngle = NaN, endAngle = NaN } = el.shape;
        if (![cx, cy, r0, r, startAngle, endAngle].every(Number.isFinite) || !(r > 0)) return;
        if (Math.abs(endAngle - startAngle) <= 1e-6) return;
        slices.push({ el, cx: cx + el.x, cy: cy + el.y, r0, r, startAngle, endAngle, selected: hasStrokeBorder(el) });
      });
      if (slices.length < 2) return;
      const half = gap / 2;
      for (let i = 0; i < slices.length; i++) {
        const cur = slices[i];
        const prev = slices[(i - 1 + slices.length) % slices.length];
        if (!cur || !prev || cur.selected || prev.selected) continue;
        // Centred seam covers 0.5px of both touching slices, so both must have >= 6px of arc (#4560 G3).
        if (pieceGapTrim(Math.abs(cur.endAngle - cur.startAngle) * cur.r) === 0 || pieceGapTrim(Math.abs(prev.endAngle - prev.startAngle) * prev.r) === 0) continue;
        capEmphasisLift(cur.el);
        capEmphasisLift(prev.el);
        const ux = Math.cos(cur.startAngle);
        const uy = Math.sin(cur.startAngle);
        const nx = -uy * half;
        const ny = ux * half;
        const ix = cur.cx + ux * cur.r0;
        const iy = cur.cy + uy * cur.r0;
        const ox = cur.cx + ux * cur.r;
        const oy = cur.cy + uy * cur.r;
        quads.push(ix - nx, iy - ny, ox - nx, oy - ny, ox + nx, oy + ny, ix + nx, iy + ny);
      }
    } else if (series.subType === 'custom' && mark === 'histogram') {
      const data = series.getData();
      let prev: { x: number; w: number; selected: boolean } | undefined;
      data.each(index => {
        const el = data.getItemGraphicEl(index);
        if (!el || el.ignore || el.invisible || !el.shape) { prev = undefined; return; }
        const { x = NaN, y = NaN, width = NaN, height = NaN } = el.shape;
        if (![x, y, width, height].every(Number.isFinite) || !(width > 0) || !(height > 0)) { prev = undefined; return; }
        const rx = x + el.x;
        const ry = y + el.y;
        const selected = hasStrokeBorder(el);
        if (prev && Math.abs(prev.x + prev.w - rx) <= 0.5 && !selected && !prev.selected && pieceGapTrim(width) > 0) {
          capEmphasisLift(el);
          rects.push(rx, ry, gap, height);
        }
        prev = { x: rx, w: width, selected };
      });
    }
  });

  const existing = seamPaths.get(zr);
  if (!rects.length && !quads.length) {
    if (existing) {
      zr.remove(existing);
      seamPaths.delete(zr);
    }
    return;
  }
  const Ctor = seamPathCtor();
  if (!Ctor) return;
  const dom = api.getDom?.() as globalThis.Element | undefined;
  const surfaceColor = readColorToken('surface-card', dom);
  const el = existing ?? new Ctor({ name: '__sdkPieceGap', silent: true, z: 2, z2: 2.5 });
  el.attr({ shape: { rects, quads }, style: { fill: surfaceColor }, silent: true, ignore: false, z: 2, z2: 2.5 });
  if (!existing) {
    seamPaths.set(zr, el);
    zr.add(el);
  } else if (!el.__zr) {
    zr.add(el);
  }
}

// Guarded with `in` for tests that mock only a part of the module.
if ('registerProcessor' in echarts && typeof echarts.registerProcessor === 'function') {
  echarts.registerProcessor((model, engine) => {
    const ecModel = model as unknown as GlobalModel;
    const api = engine as unknown as Api;
    if (typeof ecModel.eachComponent !== 'function') return;
    lowerFeet(ecModel, api);
    ecModel.eachComponent('xAxis', axis => {
      fitAxis(axis, true, ecModel, api);
      fitFollowedTimeAxis(axis, ecModel, api);
    });
    ecModel.eachComponent('yAxis', axis => {
      fitAxis(axis, false, ecModel, api);
      lendRowEnds(axis, ecModel, api);
    });
  });
}
if ('registerLayout' in echarts && typeof echarts.registerLayout === 'function') {
  // Run right before and after ECharts' boxplotLayout (PRIORITY.VISUAL.LAYOUT = 1000) so SDK boxes follow the real slot width without mutating options.
  echarts.registerLayout(999, model => {
    if (typeof model.eachSeries === 'function') sizeBoxplotWidths(model as unknown as GlobalModel);
  });
  echarts.registerLayout(1001, model => {
    if (typeof model.eachSeries === 'function') restoreBoxplotWidths(model as unknown as GlobalModel);
  });
  // Run right after barGrid (1100) so SDK-marked 0 and tiny bars get the 2px minimum length.
  echarts.registerLayout(1101, model => {
    if (typeof model.eachSeries === 'function') enforceMinBarLength(model as unknown as GlobalModel);
  });
}
if ('registerUpdateLifecycle' in echarts && typeof echarts.registerUpdateLifecycle === 'function') {
  // Everything is drawn and laid out then, and no element is in a hover state yet.
  const placed = new WeakSet<object>();
  echarts.registerUpdateLifecycle('series:transition', (model, engine) => {
    if (typeof model.eachSeries !== 'function') return;
    placed.add(model);
    paintPieceGaps(model as unknown as GlobalModel, engine as unknown as Api);
    placeAxisNames(model as unknown as GlobalModel, engine as unknown as Api);
    placeTexts(model as unknown as GlobalModel, engine as unknown as Api);
  });
  // While a Brush is dragged the engine draws the bars again without that step.
  echarts.registerUpdateLifecycle('afterupdate', (model, engine) => {
    if (typeof model.eachSeries !== 'function' || placed.delete(model)) return;
    paintPieceGaps(model as unknown as GlobalModel, engine as unknown as Api);
    placeAxisNames(model as unknown as GlobalModel, engine as unknown as Api);
    placeTexts(model as unknown as GlobalModel, engine as unknown as Api);
  });
}

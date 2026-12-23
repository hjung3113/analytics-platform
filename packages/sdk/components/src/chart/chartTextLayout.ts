import * as echarts from 'echarts/core';
import type { ECharts } from 'echarts/core';
import { ACTIVE_ROW_FONT_WEIGHT } from './chartMarks';
import { chartTextLineHeight, getChartFontGeneration, measureChartText, type ChartTextFont } from './chartTextMeasure';
import { fitAxisNames, nameGutter, nameStrip, placeValues, VALUE_DISTANCE, type ValueBar, type ValueObstacle, type WidthScan } from './chartTextFit';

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

type Rect = { x: number; y: number; width: number; height: number };
type Axis = { getExtent: () => [number, number]; scale: { getExtent: () => [number, number] }; toGlobalCoord: (at: number) => number; dataToCoord: (value: number) => number; isHorizontal: () => boolean; inverse?: boolean };
type Model = { get: (path: string | string[]) => unknown; getShallow: (key: string) => unknown; getModel: (path: string) => Model };
type GridModel = { option: Record<string, unknown>; coordinateSystem?: { update: (...args: unknown[]) => unknown } };
type AxisModel = Model & { axis: Axis; componentIndex: number; option: { axisLabel?: Record<string, unknown> }; getCategories: () => readonly string[] | undefined; getCoordSysModel?: () => GridModel | undefined };
type BarItem = { label?: Record<string, unknown> & { fitValue?: FitValue }; emphasis?: { label?: { show?: boolean } } };
type ReferenceItem = { name?: string; xAxis?: number; yAxis?: number; label?: { position?: string; fontSize?: number } };
type SeriesModel = Model & {
  subType: string;
  option: { valueObstacle?: boolean; symbolSize?: number; data?: unknown[]; markLine?: { data?: ReferenceItem[]; label?: { fontSize?: number } }; markArea?: { data?: [ReferenceItem, ReferenceItem][] } };
  coordinateSystem?: { type: string; getArea: () => Rect; getAxis: (dimension: string) => Axis; getBaseAxis: () => Axis; dataToPoint: (value: unknown[]) => [number, number] };
  getData: () => { each: (visit: (index: number) => void) => void; getRawDataItem: (index: number) => unknown; getItemLayout: (index: number) => Rect | undefined };
};
type GlobalModel = Model & { eachComponent: (type: string, visit: (model: AxisModel) => void) => void; eachSeries: (visit: (series: SeriesModel) => void) => void };
type Api = { getZr: () => object; getWidth: () => number; getHeight: () => number };

type Fit = { from: number; to: number; pitch: number; canvas: number; before: number; size: number; lineHeight: number; texts: readonly string[]; /** The same places in the weight of the bold row. */ bold: readonly string[] };
type NameMemo = { key: string; names: readonly string[]; gutter: WidthScan; strip: WidthScan; fits: Fit[]; /** The one asked for last. */ drawn?: Fit };
type ChartMemo = { names: Map<string, NameMemo>; widthKey: string; widths: Map<string, number> };
/** Kept beside the engine: an applied option rebuilds its axis models. */
const memos = new WeakMap<object, ChartMemo>();
/** One pass fits an axis twice, before and after the names take their room; two sizes stay known. */
const KEPT_FITS = 4;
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
      const size = reserved ?? (column ? nameStrip(strip, names, pitch, canvas / 4, font) : nameGutter(gutter, names, Math.min(settings.room ?? Infinity, canvas / 3), boldFont ?? font));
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

/** The size of a text as the engine draws it: a block of its lines, as wide as the widest. */
type Block = { width: number; height: number };
/** The boxes of the reference labels of a series, where `referenceMarks.ts` puts them, and the place of the value each belongs to. */
function referenceObstacles(series: SeriesModel, ecModel: GlobalModel, vertical: boolean, blockOf: (text: string, font: ChartTextFont) => Block): ValueObstacle[] {
  const { markLine, markArea } = series.option;
  const grid = series.coordinateSystem;
  if (!grid || !(markLine?.data?.length || markArea?.data?.length)) return [];
  const area = grid.getArea();
  const [right, bottom] = [area.x + area.width, area.y + area.height];
  const out: ValueObstacle[] = [];
  /** `at`: the px of the value; absent for a mark on the category axis, whose label stands at an edge of the plot. */
  const add = (box: Rect, at: number | undefined, edge: 'start' | 'end') => out.push(vertical
    ? { from: -(box.y + box.height), to: -box.y, center: box.x + box.width / 2, thickness: box.width, at: at === undefined ? Infinity : -at }
    : { from: box.x, to: box.x + box.width, center: box.y + box.height / 2, thickness: box.height, at: at ?? (edge === 'end' ? Infinity : -Infinity) });
  const coord = (dimension: 'x' | 'y', value: number) => { const axis = grid.getAxis(dimension); return axis.toGlobalCoord(axis.dataToCoord(value)); };
  const sizeOf = (text: string, fontSize: number | undefined) => {
    const font = { ...fontOf(ecModel, ecModel), ...(fontSize === undefined ? {} : { fontSize }) };
    return blockOf(text, font);
  };
  for (const mark of markLine?.data ?? []) {
    if (!mark?.name) continue;
    const size = sizeOf(mark.name, mark.label?.fontSize ?? markLine?.label?.fontSize);
    if (typeof mark.xAxis === 'number') {
      const x = coord('x', mark.xAxis);
      // The label is turned along the line and stands at its far end: with rows from top to bottom that is the foot of the plot.
      const down = grid.getAxis('y').inverse;
      if (x >= area.x && x <= right) add({
        x: down ? x + VALUE_DISTANCE : x - VALUE_DISTANCE - size.height, y: down ? bottom - VALUE_DISTANCE - size.width : area.y + VALUE_DISTANCE, width: size.height, height: size.width,
      }, vertical ? undefined : x, 'end');
    } else if (typeof mark.yAxis === 'number') {
      const y = coord('y', mark.yAxis);
      if (y >= area.y && y <= bottom) add({ x: right - VALUE_DISTANCE - size.width, y: y - VALUE_DISTANCE - size.height, ...size }, vertical ? y : undefined, 'end');
    }
  }
  for (const [start, end] of markArea?.data ?? []) {
    if (!start?.name) continue;
    const size = sizeOf(start.name, start.label?.fontSize);
    if (start.label?.position === 'insideTop' && typeof start.xAxis === 'number' && typeof end?.xAxis === 'number') {
      const [a, b] = [coord('x', start.xAxis), coord('x', end.xAxis)].map(x => Math.min(right, Math.max(area.x, x))) as [number, number];
      add({ x: (a + b - size.width) / 2, y: area.y + VALUE_DISTANCE, ...size }, vertical ? undefined : (a + b) / 2, 'end');
    } else if (start.label?.position === 'insideTopLeft' && typeof start.yAxis === 'number' && typeof end?.yAxis === 'number') {
      const top = Math.max(area.y, Math.min(coord('y', start.yAxis), coord('y', end.yAxis)));
      add({ x: area.x + VALUE_DISTANCE, y: top + VALUE_DISTANCE, ...size }, vertical ? top : undefined, 'start');
    }
  }
  return out;
}

/** Writes on each bar item where its value stands. The items are the engine's own copies. */
function fitBarValues(ecModel: GlobalModel, api: Api) {
  type Value = { item: BarItem & { label: NonNullable<BarItem['label']> }; fit: FitValue; bar: number };
  const bars: ValueBar[] = [];
  const values: Value[] = [];
  const series: SeriesModel[] = [];
  let grid: SeriesModel['coordinateSystem'];
  let vertical = false;
  let font: ChartTextFont | undefined;
  ecModel.eachSeries(each => {
    if (each.coordinateSystem?.type !== 'cartesian2d') return;
    series.push(each);
    if (each.subType !== 'bar') return;
    grid ??= each.coordinateSystem;
    vertical = each.coordinateSystem.getBaseAxis().isHorizontal();
    const data = each.getData();
    data.each(index => {
      const item = data.getRawDataItem(index) as BarItem | null;
      const fit = item?.label?.fitValue;
      const box = data.getItemLayout(index);
      const drawn = box && [box.x, box.y, box.width, box.height].every(Number.isFinite);
      if (fit && item.label) {
        item.label.show = false;
        if (item.emphasis?.label) item.emphasis.label.show = false;
        if (drawn) { font ??= fontOf(each.getModel('label'), ecModel); values.push({ item: { ...item, label: item.label }, fit, bar: bars.length }); }
      }
      if (drawn) bars.push(vertical
        ? { from: -box.y, to: -(box.y + box.height), center: box.x + box.width / 2, thickness: Math.abs(box.width) }
        : { from: box.x, to: box.x + box.width, center: box.y + box.height / 2, thickness: Math.abs(box.height) });
    });
  });
  if (!font || !grid) return;
  const memo = memoOf(api.getZr());
  const key = fontKey(font);
  const before = memo.widthKey === key ? memo.widths : undefined;
  const widths = new Map<string, number>();
  const widthOf = (text: string, style: ChartTextFont) => {
    const id = style === font ? text : `${JSON.stringify(style)}${text}`;
    const width = widths.get(id) ?? before?.get(id) ?? measureChartText(text, style);
    widths.set(id, width);
    return width;
  };
  const blockOf = (text: string, style: ChartTextFont): Block => {
    const lines = text.split('\n');
    return { width: Math.max(...lines.map(line => widthOf(line, style))), height: lines.length * chartTextLineHeight(style, widthOf) };
  };
  /** The free part of the first and of the last line of a text. */
  const free = chartTextLineHeight(font, widthOf) - VALUE_INK * font.fontSize;
  for (const { fit, bar } of values) {
    const { width, height } = blockOf(fit.text, font);
    const of = bars[bar];
    if (of) of.text = { along: vertical ? height : width, across: vertical ? width : height, ink: vertical ? width : height - free, first: fit.first ?? 'inside', outside: !!fit.outside, bleed: fit.bleed ?? 0 };
  }
  const obstacles = series.flatMap(each => {
    const found = referenceObstacles(each, ecModel, vertical, blockOf);
    const { valueObstacle, symbolSize = 0, data } = each.option;
    if (valueObstacle && each.coordinateSystem) for (const point of data ?? []) {
      const [x, y] = each.coordinateSystem.dataToPoint(point as unknown[]);
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      const [at, center] = vertical ? [-y, x] : [x, y];
      found.push({ from: at - symbolSize / 2 - 1, to: at + symbolSize / 2 + 1, center, thickness: symbolSize + 2, at });
    }
    return found;
  });
  Object.assign(memo, { widthKey: key, widths });
  const area = grid.getArea();
  // The top margin of a vertical chart is free for the value of its highest bar.
  const places = placeValues(bars, obstacles, vertical
    ? { along: [-(area.y + area.height), 0], across: [area.x, area.x + area.width] }
    : { along: [area.x, area.x + area.width], across: [area.y, area.y + area.height] });
  for (const { item, fit, bar } of values) {
    const place = places[bar];
    const of = bars[bar];
    if (!place || !of) continue;
    const up = of.to >= of.from;
    const side = vertical ? (up ? 'Top' : 'Bottom') : up ? 'Right' : 'Left';
    const bleed = place === 'outside' ? (fit.bleed ?? 0) * (up === vertical ? -1 : 1) : 0;
    const plain = { backgroundColor: undefined, borderRadius: undefined, padding: undefined };
    Object.assign(item.label, plain, place === 'inside' ? fit.inside : fit.outside, {
      show: true, position: place === 'inside' ? `inside${side}` : side.toLowerCase(), distance: VALUE_DISTANCE, offset: vertical ? [0, bleed] : [bleed, 0],
    });
    if (item.emphasis?.label) item.emphasis.label.show = true;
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
if ('registerVisual' in echarts && typeof echarts.registerVisual === 'function' && echarts.PRIORITY?.VISUAL?.CHART_ITEM !== undefined) {
  echarts.registerVisual(echarts.PRIORITY.VISUAL.CHART_ITEM + 1, (model, engine) => {
    const ecModel = model as unknown as GlobalModel;
    if (typeof ecModel.eachSeries === 'function') fitBarValues(ecModel, engine as unknown as Api);
  });
}

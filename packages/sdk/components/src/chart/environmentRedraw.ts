import { format, util, type ECharts, type EChartsCoreOption } from 'echarts/core';
import { isOptionObject, sameDrawing } from './chartDrawing';
import { chartFontFamily } from './chartMarks';
import { inEnginePass } from './engineClose';

/**
 * What a redraw for a new theme or an arrived web font keeps (#3591, #3672): the person's selection and finished Brush areas are carried
 * through it. A running drag and an open tooltip end with it. Data, size and `restore` do not come here.
 */

type ItemData = {
  count: () => number;
  getName: (index: number) => string;
  getId: (index: number) => string;
};
type SeriesState = {
  id: string;
  option: { selectedMap?: 'all' | Record<string, boolean> };
  getData: () => ItemData;
  getRawData: () => ItemData;
  select: (indices: number[]) => void;
  unselect: (indices: number[]) => void;
};
type Area = Record<string, unknown>;
type BrushState = {
  id: string;
  areas: Area[];
  /** The cursor it is armed with. */
  brushOption: Area;
  option: Record<string, unknown>;
  get: (key: string) => unknown;
  getModel: (key: string) => { getItemStyle: () => object };
  setAreas: (areas: Area[]) => void;
  setBrushOption: (cursor: Area) => void;
};
type AxisState = { id: string; componentIndex: number; get: (key: string) => unknown; axis?: { grid?: Grid } };
type Grid = { model?: { id: string }; getCartesians: () => { getAxis: (dimension: 'x' | 'y') => { model: AxisState } }[] };
type Models = {
  eachRawSeries?: (visit: (series: SeriesState) => void) => void;
  eachComponent?: (key: 'brush', visit: (brush: BrushState) => void) => void;
  queryComponents: (query: { mainType: string; index?: unknown; id?: unknown; name?: unknown }) => AxisState[];
};
/** What was selected, by the names only one item had. */
type Selection = { live: object | string; items: Map<string, boolean> };
type Drawn = { area: Area; axes: string | undefined };
export type PersonState = { selections: Map<string, Selection>; brushes: Map<string, { finder: unknown; cursor: Area | undefined; areas: Drawn[] }> };

/** ECharts starts a generated component id, which only counts positions, with a NUL. */
const GENERATED = '\0';
const seriesOf = (model: unknown): SeriesState[] => {
  const all: SeriesState[] = [];
  // Raw, so a series the legend hides counts too.
  (model as Models | undefined)?.eachRawSeries?.(series => { all.push(series); });
  return all;
};

type Media = NonNullable<EChartsCoreOption['media']>;
/** The branches the engine takes: it skips an empty place. */
export const mediaEntries = (media: unknown): Media => (Array.isArray(media) ? (media as (Media[number] | null | undefined)[]).filter(entry => !!entry) : []);

const seriesEntries = (option: EChartsCoreOption): unknown[] => [(option.baseOption ?? option).series, ...mediaEntries(option.media).map(entry => entry.option?.series)].flat();
/** What an option says about the selection of one series. A changed declaration wins over what the person selected before. */
const selectionDeclaration = (option: EChartsCoreOption, id: string) => seriesEntries(option).filter(isOptionObject).filter(entry => String(entry.id) === id)
  .map(({ selectedMode, selectedMap, data }) => [selectedMode, selectedMap, Array.isArray(data) ? data.flatMap((item, index) => (isOptionObject(item) && item.selected !== undefined ? [[item.name ?? index, item.selected]] : [])) : []]);

/**
 * The place of each named item, and -1 for one whose name another item has too. The engine records a selection under the name, or under
 * the id of an item without one, so such an id counts as well.
 */
function namedItems(data: ItemData) {
  const places = new Map<string, number>();
  const taken = new Set<string>();
  for (let index = 0; index < data.count(); index++) {
    const name = data.getName(index);
    const key = name || data.getId(index);
    if (name) places.set(name, taken.has(key) ? -1 : index);
    else if (places.has(key)) places.set(key, -1);
    taken.add(key);
  }
  return places;
}

const FINDER = /^(?:xAxis|yAxis|grid|geo)(?:Index|Id|Name)$/;
/** Which axes a Brush works on, as declared. */
const brushFinder = ({ option }: BrushState) => Object.fromEntries(Object.entries(option).filter(([key]) => FINDER.test(key)));

/** The axes of one kind that a Brush declares. The engine has its own answer only after the models are processed. */
function brushedAxes(model: Models, option: BrushState['option'], mainType: 'xAxis' | 'yAxis') {
  const [index, id, name] = ['Index', 'Id', 'Name'].map(key => option[mainType + key]);
  if ((index ?? id ?? name) == null || index === 'none' || index === false) return [];
  return model.queryComponents(index === 'all' ? { mainType } : { mainType, index, id, name });
}
/** The axes on which the engine places an area of this Brush in the grid it was drawn in, or nothing when it finds none. */
function areaAxes(model: unknown, { option }: BrushState, { panelId, brushType }: Area): string | undefined {
  const [xAxes, yAxes] = [brushedAxes(model as Models, option, 'xAxis'), brushedAxes(model as Models, option, 'yAxis')];
  const grid = [...xAxes, ...yAxes].map(axis => axis.axis?.grid).find(each => `grid--${each?.model?.id}` === panelId);
  const place = grid?.getCartesians().find(each => xAxes.includes(each.getAxis('x').model) || yAxes.includes(each.getAxis('y').model));
  if (!place) return undefined;
  const axes = (['x', 'y'] as const).filter(dimension => brushType !== (dimension === 'x' ? 'lineY' : 'lineX'));
  return JSON.stringify(axes.map(dimension => { const { model: axis } = place.getAxis(dimension); return [dimension, axis.componentIndex, axis.id, axis.get('type')]; }));
}

/** An area, or the cursor for the next one, as the person drew it. The look the Brush gave it is left out, so the redraw gives it the new one. */
function drawnArea(brush: BrushState, area: Area): Area {
  const look: Record<string, unknown> = { brushStyle: brush.getModel('brushStyle').getItemStyle() };
  for (const key of ['transformable', 'removeOnClick', 'z']) look[key] = brush.get(key);
  return Object.fromEntries(Object.entries(area).filter(([key, value]) => !(key in look) || !sameDrawing(value, look[key])));
}

/**
 * Reads the person's state from the live models, which also hold what a `media` branch added through `onReady` made of it. A series
 * without an id gives no selection: its place could be another series' after the redraw.
 */
export function readPersonState(model: unknown, { previous, next, finished }: { previous: EChartsCoreOption; next: EChartsCoreOption; finished: (brush: object) => Area[] | undefined }): PersonState | undefined {
  const selections: PersonState['selections'] = new Map();
  for (const series of seriesOf(model)) {
    const { id, option: { selectedMap } } = series;
    if (!selectedMap || id.startsWith(GENERATED) || !sameDrawing(selectionDeclaration(previous, id), selectionDeclaration(next, id))) continue;
    const items = new Map<string, boolean>();
    for (const [name, place] of namedItems(series.getRawData())) if (place >= 0) items.set(name, selectedMap === 'all' || !!selectedMap[name]);
    selections.set(id, { live: selectedMap, items });
  }
  const brushes: PersonState['brushes'] = new Map();
  (model as Models | undefined)?.eachComponent?.('brush', brush => {
    // An area still being drawn or moved is not the person's yet.
    const areas = finished(brush) ?? brush.areas;
    const cursor = brush.brushOption.brushType ? drawnArea(brush, brush.brushOption) : undefined;
    if (cursor || areas.length > 0) brushes.set(brush.id, { finder: brushFinder(brush), cursor, areas: areas.map(area => ({ area: drawnArea(brush, area), axes: areaAxes(model, brush, area) })) });
  });
  return selections.size > 0 || brushes.size > 0 ? { selections, brushes } : undefined;
}

/**
 * Writes the state into the merged models, before they are filtered and painted. No action is sent, so no event follows. What was selected
 * or brushed goes only to the same item and the same axes: anything else stays as the option declares it.
 */
export function writePersonState(model: unknown, { selections, brushes }: PersonState) {
  for (const series of selections.size > 0 ? seriesOf(model) : []) {
    const selection = selections.get(series.id);
    if (!selection) continue;
    const data = series.getData();
    const places = namedItems(data);
    if (selection.live === 'all') {
      // The engine can only select all of such a series.
      const same = places.size === data.count() && [...places].every(([name, place]) => place >= 0 && selection.items.has(name));
      if (same) series.select([0]); else series.unselect([]);
      continue;
    }
    // Through the model's own methods: the next `selectchanged` lists the marks they recorded.
    const [on, off]: [number[], number[]] = [[], []];
    // A model that stayed also kept what was selected under a name that several items had.
    const stayed = series.option.selectedMap === selection.live;
    for (let index = 0; index < data.count(); index++) {
      const name = data.getName(index);
      const selected = selection.items.get(name) ?? (stayed ? false : undefined);
      if (selected !== undefined) (selected && places.get(name) === index ? on : off).push(index);
    }
    series.unselect(off);
    series.select(on);
  }
  if (brushes.size > 0) (model as Models).eachComponent?.('brush', brush => {
    const kept = brushes.get(brush.id);
    if (!kept) return;
    if (kept.cursor) brush.setBrushOption(kept.cursor);
    // The engine throws on an area it finds no axes for, and puts it on another axis when its Brush looks elsewhere.
    const same = sameDrawing(kept.finder, brushFinder(brush));
    brush.setAreas(kept.areas.flatMap(({ area, axes }) => {
      // In pixels. A finder of its own would tie it to the axes.
      if (area.panelId == null && area.coordRange == null) return [Object.fromEntries(Object.entries(area).filter(([key]) => !FINDER.test(key)))];
      return same && axes !== undefined && axes === areaAxes(model, brush, area) ? [area] : [];
    }));
  });
}

type TextMark = { type: string; parent?: { style?: { rich?: unknown } }; style?: { text?: string; font?: string; stroke?: unknown; lineWidth?: number }; getBoundingRect: () => { width: number } };
const FONT_GENERATION = /, 'font-generation-\d+'/;
/** Less than any glyph, more than the rounding of a sum of widths. */
const SAME_WIDTH = 0.01;
/** The widths of one arrival, for every chart: each measurement builds a text in the renderer. */
let measured = { family: '', widths: new Map<string, number>() };

/**
 * Whether a text on the canvas has another width in the arrived font than the one it was laid out with. The width of the layout is on the
 * drawn text itself; the new one is measured by the renderer under the family's new name, which it has not measured yet. Only text in the
 * chart's own family can change: the renderer keeps the first width of any other font for good. Not seen: text that is not drawn (a label
 * left out, the part cut off a name) and a line height.
 */
export function textWidthsChanged(instance: ECharts): boolean {
  const arrived = chartFontFamily();
  if (measured.family !== arrived) measured = { family: arrived, widths: new Map() };
  const { widths } = measured;
  const family = arrived.replace(FONT_GENERATION, '');
  /** The font each drawn font becomes, or null for one that stays. */
  const fonts = new Map<string, string | null>();
  /** The lines of a plain text share the width of the longest. Each part of a rich one has its own. */
  const blocks = new Map<unknown, { drawn: number; width: number }>();
  for (const mark of (instance.getZr?.()?.storage?.getDisplayList() ?? []) as unknown as TextMark[]) {
    const { text, font, stroke, lineWidth = 0 } = mark.style ?? {};
    if (mark.type !== 'tspan' || !text || !font) continue;
    let next = fonts.get(font);
    if (next === undefined) {
      const plain = font.replace(FONT_GENERATION, '');
      const renamed = plain.includes(family) ? plain.replace(family, arrived) : font;
      fonts.set(font, next = renamed === font ? null : renamed);
    }
    if (!next) continue;
    const key = `${next}\0${text}`;
    let width = widths.get(key);
    if (width === undefined) widths.set(key, width = format.getTextRect(text, next).width);
    // An outline of the text counts into its box, unless it is the engine's own.
    const drawn = mark.getBoundingRect().width;
    if (width - drawn > SAME_WIDTH) return true;
    const block = !mark.parent || mark.parent.style?.rich ? mark : mark.parent;
    const inner = drawn - (stroke && stroke !== 'none' ? lineWidth : 0);
    const longest = blocks.get(block);
    blocks.set(block, { drawn: inner, width: Math.max(width, longest?.width ?? 0) });
  }
  for (const { drawn, width } of blocks.values()) if (drawn - width > SAME_WIDTH) return true;
  return false;
}

/** The engine keeps the entries with a condition and the default apart, and replaces only what a call brings. */
const MEDIA_SLOTS = [(entry: Media[number]) => !!entry.query, (entry: Media[number]) => !entry.query] as const;

/**
 * Follows the `media` branches the engine holds. ECharts merges a branch in the same mode as the option, so a branch a consumer added
 * itself, such as in `onReady`, takes away every component it does not name when the chart replaces its own.
 */
export function watchMedia(instance: ECharts) {
  /** Per slot: a copy of what the engine took, as the engine makes one, and the array it came in. */
  let slots: ({ from: unknown; entries: Media } | undefined)[] = [];
  /** An array composed below, and the array of the option that each of its slots stands for. */
  let composed: { media: Media; from: unknown[] } | undefined;
  instance.setOption = new Proxy(instance.setOption, {
    apply(target, self, args: [option: EChartsCoreOption, mode?: unknown]) {
      const [{ media }, mode] = args;
      // The engine drops an option it is given during its own pass.
      if (!instance.isDisposed?.() && !inEnginePass(instance)) {
        if (mode === true || (isOptionObject(mode) && mode.notMerge)) slots = [];
        if (media) MEDIA_SLOTS.forEach((belongs, slot) => {
          const entries = mediaEntries(media).filter(entry => entry.option && belongs(entry));
          if (entries.length > 0) slots[slot] = { from: composed?.media === media ? composed.from[slot] : media, entries: util.clone(entries) };
        });
      }
      return Reflect.apply(target, self, args);
    },
  });
  /** The `media` for the next option, or nothing when all branches are the chart's own. */
  return (applied: EChartsCoreOption, next: EChartsCoreOption) => {
    const foreign = slots.map(slot => (slot && slot.from !== applied.media ? slot : undefined));
    if (!foreign.some(Boolean)) return undefined;
    const media = MEDIA_SLOTS.flatMap((belongs, slot) => foreign[slot]?.entries ?? mediaEntries(next.media).filter(belongs));
    composed = { media, from: MEDIA_SLOTS.map((_, slot) => foreign[slot]?.from ?? next.media) };
    return media;
  };
}

/**
 * Knows which areas of a Brush were finished before the drag that is running, by the model that holds them: a rebuilt one starts anew.
 * `$from` marks what a drag sends, in this chart and in the ones connected to it.
 */
export function watchBrush(instance: ECharts) {
  const finished = new WeakMap<object, Area[]>();
  const drawing = new WeakSet<object>();
  const each = (visit: (brush: BrushState) => void) => { (instance as unknown as { getModel?: () => Models | undefined }).getModel?.()?.eachComponent?.('brush', visit); };
  const finish = (brush: BrushState) => { drawing.delete(brush); finished.set(brush, brush.areas); };
  // Ahead of the drag, also for areas that a silent action set.
  instance.getZr?.()?.on?.('mousedown', () => { each(brush => { if (!drawing.has(brush)) finish(brush); }); });
  instance.on('brush', params => {
    const { $from } = params as { $from?: string };
    each(brush => { if ($from === undefined) finish(brush); else if (brush.id === $from) drawing.add(brush); });
  });
  instance.on('brushEnd', () => { each(finish); });
  return (brush: object) => (drawing.has(brush) ? finished.get(brush) ?? [] : undefined);
}

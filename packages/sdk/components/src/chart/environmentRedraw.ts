import { format, type ECharts, type EChartsCoreOption } from 'echarts/core';
import { isOptionObject, sameDrawing } from './chartDrawing';
import { chartFontFamily } from './chartMarks';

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
type AxisState = { mainType: string; id: string; componentIndex: number; getCategories?: () => unknown[] | undefined; get: (key: string) => unknown; axis?: { grid?: Grid } };
type Grid = { model?: { id: string }; getCartesians: () => { getAxis: (dimension: 'x' | 'y') => { model: AxisState } }[] };
type Models = {
  eachRawSeries?: (visit: (series: SeriesState) => void) => void;
  eachComponent?: (key: 'brush', visit: (brush: BrushState) => void) => void;
  queryComponents: (query: { mainType: string; index?: unknown; id?: unknown; name?: unknown }) => AxisState[];
};
/** What was selected, by the names only one item had. */
type Selection = { live: object | string; items: Map<string, boolean> };
type Drawn = { area: Area; targets: string | undefined };
export type PersonState = { selections: Map<string, Selection>; brushes: Map<string, { cursor: Area | undefined; areas: Drawn[] }> };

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

/** Whether the engine holds branches that the chart's own option does not declare. Applying that option again would break such a chart. */
export function hasForeignMedia(instance: ECharts, option: EChartsCoreOption): boolean {
  const engine = (instance as unknown as { getModel?: () => { _optionManager?: { _mediaList?: Media; _mediaDefault?: object } } | undefined }).getModel?.()?._optionManager;
  const own = mediaEntries(option.media).filter(entry => entry.option);
  const queries = (media: Media) => JSON.stringify(media.flatMap(entry => entry.query ?? []));
  return queries(engine?._mediaList ?? []) !== queries(own) || !!engine?._mediaDefault !== own.some(entry => !entry.query);
}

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

/** The axes of one kind that a Brush declares. The engine has its own answer only after the models are processed. */
function brushedAxes(model: Models, option: BrushState['option'], mainType: 'xAxis' | 'yAxis') {
  const [index, id, name] = ['Index', 'Id', 'Name'].map(key => option[mainType + key]);
  if ((index ?? id ?? name) == null || index === 'none' || index === false) return [];
  return model.queryComponents(index === 'all' ? { mainType } : { mainType, index, id, name });
}
/**
 * What an area of this Brush covers, or nothing when the engine finds no place for it: the axes the Brush works on in the grid the area was
 * drawn in, and the axes that hold its range in each coordinate system there. On a category axis, also the names under the range.
 */
function areaTargets(model: unknown, { option }: BrushState, { panelId, brushType, coordRange }: Area): string | undefined {
  const [xAxes, yAxes] = [brushedAxes(model as Models, option, 'xAxis'), brushedAxes(model as Models, option, 'yAxis')];
  const declared = [...xAxes, ...yAxes].filter(axis => `grid--${axis.axis?.grid?.model?.id}` === panelId);
  const places = declared[0]?.axis?.grid?.getCartesians().filter(each => xAxes.includes(each.getAxis('x').model) || yAxes.includes(each.getAxis('y').model)) ?? [];
  if (places.length === 0) return undefined;
  const identity = (axis: AxisState) => [axis.mainType, axis.componentIndex, axis.id, axis.get('type')];
  const names = (axis: AxisState, range: unknown) => {
    const all = axis.getCategories?.();
    const ends = [range].flat() as number[];
    return all && ends.every(Number.isFinite) ? all.slice(Math.floor(Math.min(...ends)), Math.ceil(Math.max(...ends)) + 1) : all;
  };
  const rangeOn = (at: number) => (brushType === 'rect' ? (coordRange as unknown[])[at] : brushType === 'polygon' ? (coordRange as unknown[][]).map(point => point[at]) : coordRange);
  const held = (['x', 'y'] as const).flatMap((dimension, at) => (brushType === (at ? 'lineX' : 'lineY') ? [] : [{ dimension, at }]));
  return JSON.stringify([declared.map(identity).sort(), places.map((place, index) => held.map(({ dimension, at }) => {
    const { model: axis } = place.getAxis(dimension);
    // The range is in the units of the first coordinate system. On another one, all names have to stay.
    return [identity(axis), names(axis, index === 0 ? rangeOn(at) : undefined)];
  }))]);
}

/** An area, or the cursor for the next one, as the person drew it. The look the Brush gave it is left out, so the redraw gives it the new one. */
function drawnArea(brush: BrushState, area: Area): Area {
  const look: Record<string, unknown> = { brushStyle: brush.getModel('brushStyle').getItemStyle() };
  for (const key of ['transformable', 'removeOnClick', 'z']) look[key] = brush.get(key);
  return Object.fromEntries(Object.entries(area).filter(([key, value]) => !(key in look) || !sameDrawing(value, look[key])));
}

/**
 * Reads the person's state from the live models. A series without an id gives no selection: its place could be another series' after the
 * redraw.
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
    if (cursor || areas.length > 0) brushes.set(brush.id, { cursor, areas: areas.map(area => ({ area: drawnArea(brush, area), targets: areaTargets(model, brush, area) })) });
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
    brush.setAreas(kept.areas.flatMap(({ area, targets }) => {
      // In pixels. A finder of its own would tie it to the axes.
      if (area.panelId == null && area.coordRange == null) return [Object.fromEntries(Object.entries(area).filter(([key]) => !FINDER.test(key)))];
      return targets !== undefined && targets === areaTargets(model, brush, area) ? [area] : [];
    }));
  });
}

type TextStyle = { text?: string; font?: string; stroke?: unknown; lineWidth?: number; rich?: Record<string, { stroke?: unknown }> };
type TextMark = { type: string; parent?: { style?: TextStyle }; style?: TextStyle; getBoundingRect: () => { width: number } };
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
    // An outline counts into the box of the text, but not the one the engine gives a text whose option declares none.
    const declared = mark.parent?.style ?? mark.style;
    const outlined = !!stroke && stroke !== 'none' && [declared, ...Object.values(declared?.rich ?? {})].some(style => style?.stroke === stroke);
    const block = !mark.parent || mark.parent.style?.rich ? mark : mark.parent;
    blocks.set(block, { drawn: mark.getBoundingRect().width - (outlined ? lineWidth : 0), width: Math.max(width, blocks.get(block)?.width ?? 0) });
  }
  for (const { drawn, width } of blocks.values()) if (Math.abs(drawn - width) > SAME_WIDTH) return true;
  return false;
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
  // An event says nothing about a Brush it does not name.
  const named = (params: unknown, visit: (brush: BrushState) => void) => { const { brushId } = params as { brushId?: string }; each(brush => { if (brushId === undefined || brush.id === brushId) visit(brush); }); };
  instance.on('brush', params => { named(params, (params as { $from?: string }).$from === undefined ? finish : brush => { drawing.add(brush); }); });
  instance.on('brushEnd', params => { named(params, finish); });
  return (brush: object) => (drawing.has(brush) ? finished.get(brush) ?? [] : undefined);
}

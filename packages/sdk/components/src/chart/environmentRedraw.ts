import { format, util, type ECharts, type EChartsCoreOption } from 'echarts/core';
import { onDragCancelled } from './brushDrag';
import { isOptionObject, sameDrawing } from './chartDrawing';
import { chartFontFamily } from './chartMarks';
import { engineClosing, inEnginePass } from './engineClose';

/**
 * What a redraw for a new theme or an arrived web font keeps (#3591, #3672): the person's selection and brushed areas are carried through
 * it, a pointer gesture is waited for, and an open tooltip stays on its mark. Data, size and `restore` do not come here.
 */

type ItemData = {
  count: () => number;
  getName: (index: number) => string;
  get: (dimension: string | undefined, index: number) => unknown;
  mapDimension: (axis: string) => string | undefined;
  indexOfRawIndex: (index: number) => number;
};
type SeriesState = {
  id: string;
  seriesIndex: number;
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
  option: Record<string, unknown>;
  get: (key: string) => unknown;
  getModel: (key: string) => { getItemStyle: () => object };
  setAreas: (areas: Area[]) => void;
};
type AxisState = { id: string; componentIndex: number; get: (key: string) => unknown; axis?: { grid?: { model?: { id: string } } } };
type Models = {
  eachRawSeries?: (visit: (series: SeriesState) => void) => void;
  eachComponent?: {
    (key: 'brush', visit: (brush: BrushState) => void): void;
    (key: 'xAxis' | 'yAxis', visit: (axis: AxisState) => void): void;
  };
};
/** What was selected, by the names only one item had. */
type Selection = { live: object | string; items: Map<string, boolean> };
type Drawn = { area: Area; axes: string[] | undefined };
export type PersonState = { selections: Map<string, Selection>; brushes: Map<string, { finder: unknown; areas: Drawn[] }> };

/** ECharts starts a generated component id, which only counts positions, with a NUL. */
const GENERATED = '\0';
const seriesOf = (model: unknown): SeriesState[] => {
  const all: SeriesState[] = [];
  // Raw, so a series the legend hides counts too.
  (model as Models | undefined)?.eachRawSeries?.(series => { all.push(series); });
  return all;
};

const seriesEntries = (option: EChartsCoreOption): unknown[] => [(option.baseOption ?? option).series, ...(option.media ?? []).map(entry => entry.option?.series)].flat();
/** What an option says about the selection of one series. A changed declaration wins over what the person selected before. */
const selectionDeclaration = (option: EChartsCoreOption, id: string) => seriesEntries(option).filter(isOptionObject).filter(entry => String(entry.id) === id)
  .map(({ selectedMode, selectedMap, data }) => [selectedMode, selectedMap, Array.isArray(data) ? data.flatMap((item, index) => (isOptionObject(item) && item.selected !== undefined ? [[item.name ?? index, item.selected]] : [])) : []]);

/** The place of each item by its name, and -1 for a name that several have. An unnamed item, which the engine keys by its id or place, is left out. */
function namedItems(data: ItemData) {
  const places = new Map<string, number>();
  for (let index = 0; index < data.count(); index++) {
    const name = data.getName(index);
    if (name) places.set(name, places.has(name) ? -1 : index);
  }
  return places;
}

/** The axes an area is bound to by the grid it was drawn in, or nothing for an area in pixels. */
function areaAxes(model: unknown, { panelId, brushType }: Area): string[] | undefined {
  if (panelId == null) return undefined;
  const axes: string[] = [];
  for (const key of ['xAxis', 'yAxis'] as const) {
    if (brushType === (key === 'xAxis' ? 'lineY' : 'lineX')) continue;
    (model as Models).eachComponent?.(key, axis => { if (`grid--${axis.axis?.grid?.model?.id}` === panelId) axes.push(JSON.stringify([key, axis.componentIndex, axis.id, axis.get('type')])); });
  }
  return axes;
}
/** Which axes a Brush works on, as declared. */
const brushFinder = ({ option }: BrushState) => Object.entries(option).filter(([key]) => /^(?:xAxis|yAxis|grid|geo)(?:Index|Id|Name)$/.test(key));

/** An area as the person drew it. The look the Brush gave it is left out, so the redraw gives it the new one. */
function drawnArea(brush: BrushState, area: Area): Area {
  const look: Record<string, unknown> = { brushStyle: brush.getModel('brushStyle').getItemStyle() };
  for (const key of ['transformable', 'removeOnClick', 'z']) look[key] = brush.get(key);
  return Object.fromEntries(Object.entries(area).filter(([key, value]) => !(key in look) || !sameDrawing(value, look[key])));
}

/**
 * Reads the person's state from the live models, which also hold what a `media` branch added through `onReady` made of it. A series
 * without an id gives no selection: its place could be another series' after the redraw.
 */
export function readPersonState(model: unknown, { previous, next, gesture }: { previous: EChartsCoreOption; next: EChartsCoreOption; gesture: boolean }): PersonState | undefined {
  const selections: PersonState['selections'] = new Map();
  for (const series of seriesOf(model)) {
    const { id, option: { selectedMap } } = series;
    if (!selectedMap || id.startsWith(GENERATED) || !sameDrawing(selectionDeclaration(previous, id), selectionDeclaration(next, id))) continue;
    const items = new Map<string, boolean>();
    for (const [name, place] of namedItems(series.getRawData())) if (place >= 0) items.set(name, selectedMap === 'all' || !!selectedMap[name]);
    selections.set(id, { live: selectedMap, items });
  }
  const brushes: PersonState['brushes'] = new Map();
  // New data can apply during a drag. The area under the pointer is not the person's yet.
  if (!gesture) (model as Models | undefined)?.eachComponent?.('brush', brush => {
    if (brush.areas.length > 0) brushes.set(brush.id, { finder: brushFinder(brush), areas: brush.areas.map(area => ({ area: drawnArea(brush, area), axes: areaAxes(model, area) })) });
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
    // The engine throws on an area whose grid its Brush no longer works on.
    const same = sameDrawing(kept.finder, brushFinder(brush));
    brush.setAreas(kept.areas.filter(({ area, axes }) => {
      const now = same && axes ? areaAxes(model, area) : [];
      return same && (!axes || (axes.length > 0 && axes.every(axis => now?.includes(axis))));
    }).map(({ area }) => area));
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

type Media = NonNullable<EChartsCoreOption['media']>;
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
        if (Array.isArray(media)) MEDIA_SLOTS.forEach((belongs, slot) => {
          const entries = (media as Media).filter(entry => entry.option && belongs(entry));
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
    const media = MEDIA_SLOTS.flatMap((belongs, slot) => foreign[slot]?.entries ?? (next.media ?? []).filter(belongs));
    composed = { media, from: MEDIA_SLOTS.map((_, slot) => foreign[slot]?.from ?? next.media) };
    return media;
  };
}

type Press = { button: number | undefined; pointer: PointerEvent | undefined; listener: AbortController };

/**
 * Follows the press the engine hears until its own pointer is up, wherever that is, or until the browser or the chart takes the drag away.
 * `onEnd` runs once, after every handler of that release, so the engine and the consumer finish the gesture on the scene it began on.
 */
export function watchGesture(instance: ECharts, onEnd: () => void) {
  const zr = instance.getZr?.();
  const closing = engineClosing(instance);
  let press: Press | null = null;
  let ending: ReturnType<typeof setTimeout> | undefined;
  /** The last pointer that went down on the chart. The mouse or touch event the engine hears follows it. */
  let down: PointerEvent | undefined;
  /** Forgets the gesture without a word. */
  const drop = () => {
    clearTimeout(ending);
    ending = undefined;
    press?.listener.abort();
    press = null;
  };
  const end = () => { if (press) ending ??= setTimeout(() => { drop(); onEnd(); }); };
  instance.getDom?.()?.addEventListener('pointerdown', event => { down = event; }, { capture: true, signal: closing });
  zr?.on?.('mousedown', input => {
    if (closing.aborted) return;
    const { button } = (input as { event?: MouseEvent }).event ?? {};
    const pointer = down;
    if (press && ending === undefined) {
      const owner = press.pointer;
      // The first button of the first pointer owns the gesture; another one that joins changes nothing.
      if (button !== press.button || (owner && pointer && owner !== pointer && !(pointer.isPrimary && pointer.pointerType === owner.pointerType))) return;
    }
    drop();
    const listener = new AbortController();
    press = { button, pointer, listener };
    const view = instance.getDom().ownerDocument.defaultView;
    const on = { capture: true, signal: listener.signal };
    const mine = (event: PointerEvent) => !pointer || event.pointerId === pointer.pointerId;
    // A button joins and leaves a mouse that is down without a `pointerdown` or `pointerup` of its own.
    const isUp = ({ pointerType, buttons }: PointerEvent) => pointerType === 'mouse' && (buttons & ([1, 4, 2][button ?? 0] ?? 1)) === 0;
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) view?.addEventListener(type, event => { if (mine(event)) end(); }, on);
    view?.addEventListener('pointermove', event => { if (mine(event) && isUp(event)) end(); }, on);
    view?.addEventListener('mouseup', event => { if (event.button === button) end(); }, on);
    if (!pointer) {
      view?.addEventListener('touchend', event => { if (!event.touches?.length) end(); }, on);
      view?.addEventListener('touchcancel', end, on);
    }
    // The release went to another window.
    view?.addEventListener('blur', event => { if (event.target === event.currentTarget) end(); }, on);
  });
  // A release that reached the engine alone, without a pointer to tell whose it is.
  zr?.on?.('mouseup', input => { if (press && !press.pointer && (input as { event?: MouseEvent }).event?.button === press.button) end(); });
  onDragCancelled(instance, end);
  closing.addEventListener('abort', drop);
  return { running: () => press !== null, end, drop };
}

type AxisValue = { axisDim: string; axisType: string; value: unknown };
type TipPayload = { seriesIndex?: number; dataIndex?: number; dataByCoordSys?: { dataByAxis?: AxisValue[] }[] };
type Tip = { id: string; data: ItemData; index: number; axis: AxisValue | undefined };

/** The place in `now` of the item that `index` was in `before`: the one with its name, or with its value on the axis the tooltip is for. */
function sameItem({ data: before, index, axis }: Tip, now: ItemData): number | undefined {
  const name = before.getName(index);
  if (name) return namedItems(before).get(name) === index ? namedItems(now).get(name) : undefined;
  if (!axis || axis.axisType.endsWith('.category')) return undefined;
  const placesOf = (data: ItemData, value: unknown) => Array.from({ length: data.count() }, (_, place) => place).filter(place => data.get(data.mapDimension(axis.axisDim), place) === value);
  const places = placesOf(now, before.get(before.mapDimension(axis.axisDim), index));
  return places.length === 1 ? places[0] : undefined;
}

/**
 * Follows the open tooltip. Called ahead of the redraw, it closes the tooltip without a word, so the engine does not open it again at the old
 * pixel. The returned function opens it on the same mark or axis value, without a word, or tells that it closed.
 */
export function watchTooltip(instance: ECharts) {
  let tip: Tip | null = null;
  let shown = false;
  /** Whether the pointer is on a mark beside the data, such as a limit line, whose index counts something else. */
  let beside = false;
  const models = () => seriesOf((instance as unknown as { getModel?: () => unknown }).getModel?.());
  instance.on('mouseover', params => { beside = params.componentType !== 'series' || params.dataType === 'edge'; });
  instance.on('mouseout', () => { beside = false; });
  instance.on('showtip', params => {
    const { seriesIndex, dataIndex, dataByCoordSys } = params as TipPayload;
    const series = models().find(each => each.seriesIndex === seriesIndex);
    shown = true;
    tip = series && dataIndex !== undefined && !series.id.startsWith(GENERATED) ? { id: series.id, data: series.getRawData(), index: dataIndex, axis: dataByCoordSys?.[0]?.dataByAxis?.[0] } : null;
  });
  instance.on('hidetip', () => { shown = false; tip = null; });
  const silent = { silent: true };
  return () => {
    if (!shown) return undefined;
    const kept = beside ? null : tip;
    instance.dispatchAction({ type: 'hideTip', escapeConnect: true }, silent);
    return () => {
      // Closed by a consumer during the redraw.
      if (!shown || instance.isDisposed()) return;
      const series = kept && models().find(({ id }) => id === kept.id);
      const data = series?.getRawData();
      const index = kept && data && sameItem(kept, data);
      if (!series || !data || index === null || index === undefined || series.getData().indexOfRawIndex(index) < 0) { instance.dispatchAction({ type: 'hideTip', escapeConnect: true }); return; }
      tip = { ...kept, data, index };
      instance.dispatchAction({ type: 'showTip', seriesIndex: series.seriesIndex, dataIndex: index, escapeConnect: true }, silent);
    };
  };
}

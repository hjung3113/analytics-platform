import { format, type ECharts, type EChartsCoreOption } from 'echarts/core';
import { isOptionObject, sameDrawing } from './chartDrawing';
import { chartFontFamily } from './chartMarks';
import { engineClosing } from './engineClose';

/**
 * What a redraw for a new theme or an arrived web font keeps (#3591, #3672): the person's selection and brushed areas are carried through
 * it, a pointer gesture is waited for, and an open tooltip is opened again. Data, size and `restore` do not come here.
 */

type Named = { getName: (index: number) => string; count: () => number };
type SeriesState = {
  id: string;
  option: { selectedMap?: 'all' | Record<string, boolean> };
  getData: () => Named;
  select: (indices: number[]) => void;
  unselect: (indices: number[]) => void;
};
type Area = Record<string, unknown>;
type BrushState = {
  id: string;
  areas: Area[];
  get: (key: string) => unknown;
  getModel: (key: string) => { getItemStyle: () => object };
  setAreas: (areas: Area[]) => void;
};
type Models = {
  eachSeries?: (visit: (series: SeriesState) => void) => void;
  eachComponent?: (key: 'brush', visit: (brush: BrushState) => void) => void;
};
export type PersonState = { selections: Map<string, 'all' | Record<string, boolean>>; areas: Map<string, Area[]> };

/** ECharts starts a generated component id, which only counts positions, with a NUL. */
const GENERATED = '\0';

const seriesEntries = (option: EChartsCoreOption): unknown[] => [(option.baseOption ?? option).series, ...(option.media ?? []).map(entry => entry.option?.series)].flat();
/** What an option says about selection. A changed declaration wins over what the person selected before. */
const selectionDeclaration = (option: EChartsCoreOption) => seriesEntries(option).map(entry => (isOptionObject(entry)
  ? [entry.id, entry.selectedMode, entry.selectedMap, Array.isArray(entry.data) ? entry.data.flatMap((item, index) => (isOptionObject(item) && item.selected !== undefined ? [[index, item.name, item.selected]] : [])) : []]
  : entry));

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
  const { eachSeries, eachComponent } = (model ?? {}) as Models;
  const selections: PersonState['selections'] = new Map();
  eachSeries?.call(model, ({ id, option: { selectedMap } }) => {
    if (selectedMap && !id.startsWith(GENERATED)) selections.set(id, selectedMap);
  });
  if (selections.size > 0 && !sameDrawing(selectionDeclaration(previous), selectionDeclaration(next))) selections.clear();
  const areas: PersonState['areas'] = new Map();
  // New data can apply during a drag. The area under the pointer is not the person's yet.
  if (!gesture) eachComponent?.call(model, 'brush', brush => { if (brush.areas.length > 0) areas.set(brush.id, brush.areas.map(area => drawnArea(brush, area))); });
  return selections.size > 0 || areas.size > 0 ? { selections, areas } : undefined;
}

/**
 * Writes the state into the merged models, before they are filtered and painted. No action is sent, so no event follows. A selected item
 * is found by its name alone: the engine keys an unnamed one by its position, which could be another mark's.
 */
export function writePersonState(model: unknown, { selections, areas }: PersonState) {
  const { eachSeries, eachComponent } = model as Models;
  if (selections.size > 0) eachSeries?.call(model, series => {
    const selected = selections.get(series.id);
    if (!selected) return;
    if (selected === 'all') { series.select([0]); return; }
    // Through the model's own methods: the next `selectchanged` lists the marks they recorded.
    const data = series.getData();
    const [on, off]: [number[], number[]] = [[], []];
    const declared = series.option.selectedMap;
    for (let index = 0; index < data.count(); index++) {
      const name = data.getName(index);
      if (selected[name]) on.push(index);
      else if (selected[name] === false || (isOptionObject(declared) && declared[name])) off.push(index);
    }
    series.unselect(off);
    series.select(on);
  });
  if (areas.size > 0) eachComponent?.call(model, 'brush', brush => { const kept = areas.get(brush.id); if (kept) brush.setAreas(kept); });
}

type TextMark = { type: string; parent?: object; style?: { text?: string; font?: string; stroke?: unknown; lineWidth?: number }; getBoundingRect: () => { width: number } };
const FONT_GENERATION = /, 'font-generation-\d+'/;
/** Less than any glyph, more than the rounding of a sum of widths. */
const SAME_WIDTH = 0.01;

/**
 * Whether a text on the canvas has another width in the arrived font than the one it was laid out with. The width of the layout is on the
 * drawn text itself; the new one is measured by the renderer under the family's new name, which it has not measured yet. Only text in the
 * chart's own family can change: the renderer keeps the first width of any other font for good. Not seen: text that is not drawn (a label
 * left out, the part cut off a name) and a line height.
 */
export function textWidthsChanged(instance: ECharts): boolean {
  const arrived = chartFontFamily();
  const family = arrived.replace(FONT_GENERATION, '');
  const measured = new Map<string, number>();
  /** The lines of one plain text share the width of the longest. */
  const blocks = new Map<unknown, Map<number, number>>();
  for (const mark of (instance.getZr?.()?.storage?.getDisplayList() ?? []) as unknown as TextMark[]) {
    const { text, font, stroke, lineWidth = 0 } = mark.style ?? {};
    if (mark.type !== 'tspan' || !text || !font) continue;
    const plain = font.replace(FONT_GENERATION, '');
    if (!plain.includes(family)) continue;
    const next = plain.replace(family, arrived);
    if (next === font) continue;
    const key = `${next}\0${text}`;
    let width = measured.get(key);
    if (width === undefined) measured.set(key, width = format.getTextRect(text, next).width);
    const drawn = mark.getBoundingRect().width;
    // An outline of the text counts into its box, unless it is the engine's own.
    const outline = stroke && stroke !== 'none' ? lineWidth : 0;
    if (width - drawn > SAME_WIDTH) return true;
    const lines = blocks.get(mark.parent ?? mark) ?? new Map<number, number>();
    blocks.set(mark.parent ?? mark, lines);
    lines.set(drawn - outline, Math.max(width, lines.get(drawn - outline) ?? 0));
  }
  for (const lines of blocks.values()) for (const [drawn, width] of lines) if (drawn - width > SAME_WIDTH) return true;
  return false;
}

/**
 * Follows the `media` branches the engine holds. ECharts merges a branch in the same mode as the option, so a branch a consumer added
 * itself, such as in `onReady`, takes away every component it does not name when the chart replaces its own.
 */
export function watchMedia(instance: ECharts) {
  let media: EChartsCoreOption['media'];
  instance.setOption = new Proxy(instance.setOption, {
    apply(target, self, args: [option: EChartsCoreOption, mode?: unknown]) {
      const [option, mode] = args;
      if (mode === true || (isOptionObject(mode) && mode.notMerge) || option.media?.length) media = option.media;
      return Reflect.apply(target, self, args);
    },
  });
  /** The branches that are not the ones of the option the chart applied. */
  return (applied: EChartsCoreOption) => (media === applied.media ? undefined : media);
}

type PointerInput = { event?: unknown };
const buttonOf = (input: PointerInput) => (input.event as MouseEvent | undefined)?.button;

/**
 * Follows the press the engine hears until it hears the release, or until the browser takes the pointer away: then the engine hears
 * nothing. `onEnd` runs after every handler of that release, so the engine and the consumer finish the gesture on the scene it began on.
 */
export function watchGesture(instance: ECharts, onEnd: () => void) {
  const zr = instance.getZr?.();
  const closing = engineClosing(instance);
  let press: { button: number | undefined; listener: AbortController } | null = null;
  let ending: ReturnType<typeof setTimeout> | undefined;
  /** Forgets the gesture without a word. */
  const drop = () => {
    clearTimeout(ending);
    ending = undefined;
    press?.listener.abort();
    press = null;
  };
  const end = () => { ending ??= setTimeout(() => { drop(); onEnd(); }); };
  zr?.on?.('mousedown', input => {
    if (closing.aborted) return;
    // The first button owns the gesture; another one that joins changes nothing.
    if (press && ending === undefined && buttonOf(input as PointerInput) !== press.button) return;
    drop();
    const listener = new AbortController();
    press = { button: buttonOf(input as PointerInput), listener };
    const { button } = press;
    const dom = instance.getDom();
    const view = dom.ownerDocument.defaultView;
    const on = { capture: true, signal: listener.signal };
    const inChart = (event: Event) => event.target instanceof Node && dom.contains(event.target);
    view?.addEventListener('mouseup', event => { if (event.button === button) end(); }, on);
    view?.addEventListener('touchend', event => { if (!event.touches?.length) end(); }, on);
    view?.addEventListener('touchcancel', end, on);
    for (const type of ['pointercancel', 'lostpointercapture'] as const) view?.addEventListener(type, event => { if (inChart(event)) end(); }, on);
    // The release went to another window.
    view?.addEventListener('pointermove', event => { if (event.pointerType === 'mouse' && event.buttons === 0) end(); }, on);
    view?.addEventListener('blur', event => { if (event.target === event.currentTarget) end(); }, on);
  });
  zr?.on?.('mouseup', input => { if (press && buttonOf(input as PointerInput) === press.button) end(); });
  closing.addEventListener('abort', drop);
  return { running: () => press !== null, drop };
}

type TipPayload = { seriesIndex?: number; dataIndex?: number };

/** Follows the tooltip, which the engine closes with each redraw. The returned function opens it again where it was, after the redraw. */
export function watchTooltip(instance: ECharts) {
  const zr = instance.getZr?.();
  let pointer: { zrX: number; zrY: number } | null = null;
  let shown: TipPayload | null = null;
  zr?.on?.('mousemove', ({ offsetX, offsetY }) => { pointer = { zrX: offsetX, zrY: offsetY }; });
  zr?.on?.('globalout', () => { pointer = null; });
  instance.on('showtip', params => { shown = params as TipPayload; });
  instance.on('hidetip', () => { shown = null; });
  return () => {
    const tip = shown;
    if (!tip) return;
    // After the engine's own timer that closes the tooltip.
    setTimeout(() => {
      if (instance.isDisposed()) return;
      if (pointer) zr?.handler.dispatch('mousemove', pointer);
      else if (tip.dataIndex !== undefined) instance.dispatchAction({ type: 'showTip', seriesIndex: tip.seriesIndex, dataIndex: tip.dataIndex, escapeConnect: true }, { silent: true });
    });
  };
}

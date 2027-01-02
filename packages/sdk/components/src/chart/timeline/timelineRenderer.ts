import type { ThemeColorToken } from '@ap/ui/theme';
import { observeDockPanelGeometry, RESIZE_END } from '../../dock/panelGeometry';
import { itemAt } from '../../itemAt';
import { reportChartUnavailable } from '../ChartUnavailable';
import { CHART_MARKS, strokeTimelineRect, timelineRowInset } from '../chartMarks';
import { clearGutterName, showGutterName } from '../gutterName';
import { timeWheelAction } from '../input/chartActions';
import { drawOverlays, resolveOverlays, type OverlayBox, type ResolvedOverlays, type ValidOverlay } from '../laneTimelineOverlays';
import type { AxisRange } from '../useRangeBrush';
import { firstFocus, stepFocus, type FocusKey } from './timelineFocus';
import type { GroupHeading } from './timelineFold';
import type { GestureOf } from './timelineGestures';
import { fitBar, fitRange, NAME_PAIR_HEIGHT, NAME_PITCH } from './timelineFit';
import { columnCentre, createTimelineHost, hasRight, inPlot, plotColumn, plotEnd, plotHeight, ROW_STEP, timelineX, type PlotRaster, type TimelineElements, type TimelineFrame, type TimelineHover } from './timelineHost';
import { placeSnapTags, type SnapPoint, type SnapTagInput } from './timelineRangeSnap';
import { markStep, roundMark } from './timelineMark';
import { colorAt, findBars, nearestBarEdge, placedRows, placesOf, type BarPlaces, type TimelineBar, type TimelineBarEdge, type TimelineLayout } from './timelineLayout';
import { barAtColumn, barBox, barLineBox, barsAtColumn, drawStrip, edgeColumns, enoughInView, nearestOwnedPoint, ownsAnyOf, rowBox, stretchBandHeight, visibleRows, winningPixel, type BarPlace, type Columns, type RowStretches, type Strip, type StripFrame } from './timelineStrip';
import { createTimelineMoving, type WindowPicture } from './timelineMoving';
import { createWindowSheets } from './timelineWindowSheets';
import { emptyTimeAt, placeNames, type Cover, type EmptyTime } from './timelineTimes';
import { namedTicks, timelineTicks, type NamedTicks } from './timelineTicks';
import { createRowValueColumn, DENSE_NAME_LEADER_WIDTH, denseRowLabels, rowAtPixel, rowValueText, rowValuesWidth, type RowValues } from './timelineRowValues';
import { drawRowStretches } from './timelineRowStretches';
import { timelineBarLabelPainter } from './timelineBarLabels';
import { drawTimelineEdges, TIMELINE_SURFACE, timelineEdgeInk, timelinePalettePixel, timelinePixel } from './timelinePalette';
import type { TimelineData, TimelinePaint, TimelinePlotNote } from '../timelineTypes';
import { DEFAULT_ROW, handRowHeight, LEAST_HAND_ROW, LEAST_ROW, storeOf, type MovedBy, type TimelineView, type TimelineViewState, type TimelineViewStore, type ViewTarget } from './timelineView';

export type OverviewEnvironment = {
  ratio: number;
  pixelColor: (token: ThemeColorToken, soft?: boolean, colorVariable?: `--${string}`, colorHex?: `#${string}`) => number;
  /** The inner edge of a fill that cannot be told from this surface, the card when the page paints none. */
  edgePixel?: (entry: TimelinePaint['palette'][number], surface: string | undefined) => number | undefined;
};

export type OverviewDisplay = {
  environment: OverviewEnvironment;
  view: TimelineViewStore;
  frame: {
    subscribe: (changed: () => void) => () => void;
    read: () => { time: AxisRange; spoken: AxisRange; revision: TimelineData['revision']; domain: AxisRange; leastSpan: number | undefined; raster?: { columns: number; ratio: number } } | undefined;
  };
};

/** Room for a row name such as a pair of Modules with its motion. */
export const NAME_GUTTER = 176;
/** A mark round a bar is at least this wide and high, so that it is seen on the lowest rows. */
const LEAST_MARK = 6;
/** Along x, as the lines of `surface-hatched` stand 8 px apart across themselves. Its colours are for a cell; between bars stronger ones are needed to see it. */
const HATCH = 8 * Math.SQRT2;
const FAILED_DASH = [4, 3];
/** Where the name of a time without bars stands in the plot. */
const WORDS = { top: 6, height: 20, side: 8 };
/** The dots of a time that is loading: `pitch` apart in a line, `step` from line to line, each line moved by its shift. Together the shifts put a dot in every px of the width, and all of them fit the lowest plot (24 px), so the narrowest time has some. */
const DOTS = { pitch: 16, step: 3, size: 2, shifts: [0, 8, 4, 12, 2, 10, 6, 14] };
/** How long the sharp strip is worked on at a time after the view came to rest. */
const SHARPEN_MS = 6;
function plotRaster({ raster }: TimelineFrame) {
  if (!raster) throw new Error('Analysis timeline requires a plot raster');
  return raster;
}


/** How close, in CSS px, a pointer must be to a bar edge to attach a dragged range end. */
const SNAP_REACH_PX = 8;
const SNAP_TAG_PAD_X = 4;
const SNAP_TAG_HEIGHT = 16;
const SNAP_TAG_GAP = 2;
/** Two names this close, in px, do not touch: row heights are not whole numbers. */
const SLACK = 0.01;
/** Height of the fold button (`size-6`), centered inside taller heading rows. */
const BUTTON_SIZE = 24;
/** The chevrons of a table's group heading (lucide), drawn by hand as the headings are outside React. */
const CHEVRON = { folded: 'm9 18 6-6-6-6', open: 'm6 9 6 6 6-6' };
// eslint-disable-next-line shadcn/no-raw-colors -- Canvas resolves scoped theme tokens by name.
const ROW_INK = { guide: 'border-subtle', note: 'text-secondary' } satisfies Record<string, ThemeColorToken>;

export type ShownPlotNote = {
  note: NonNullable<ReturnType<TimelinePlotNote>>;
  go?: () => void;
  left: number; width: number; height: number;
};

export type TimelineBarPlace = BarPlace & { chosenRow: TimelineLayout['rows'][number] };
export type TimelineBarTarget = TimelineBarPlace & { revision: TimelineData['revision'] };
/** What the pointer is on, never its words: those are made from the present props when they are shown. */
export type TimelineHoverTarget = { kind: 'bar'; target: TimelineBarTarget } | { kind: 'empty'; time: EmptyTime } | { kind: 'value'; rowId: string };

function sameBarTarget(a: TimelineBarTarget | null, b: TimelineBarTarget | null) {
  return a === b || (a !== null && b !== null
    && a.revision === b.revision && a.chunk === b.chunk && a.bar === b.bar && a.chosenRow.id === b.chosenRow.id);
}
function sameHoverTarget(a: TimelineHoverTarget, b: TimelineHoverTarget) {
  if (a.kind === 'bar' && b.kind === 'bar') return sameBarTarget(a.target, b.target);
  if (a.kind === 'value' && b.kind === 'value') return a.rowId === b.rowId;
  return a.kind === 'empty' && b.kind === 'empty' && a.time.kind === b.time.kind && a.time.from === b.time.from && a.time.to === b.time.to;
}

/** What the timeline reads from React; `update()` takes the same on every render. */
export type TimelineState = {
  data: TimelineData; layout: TimelineLayout; paint: TimelinePaint;
  onPaletteColors?: (colors: readonly (string | undefined)[]) => void;
  /** The name of a row as it fits the gutter; another function when the names are fitted anew. */
  nameOf: (row: number) => string;
  /** The numbers of the rows that head a group, and what they say beside its name. */
  headings: readonly number[]; headingTexts: (heading: GroupHeading) => { count: string; toggle: string }; onFold: (groupId: string) => void;
  /** Confirms the bar belongs to a specific child of a folded heading. */
  hasFoldedCopy?: (bar: TimelineBar, rowId: string) => boolean;
  keepSelectedRowOnResize?: boolean;
  selectedId: string | null; range: AxisRange | null;
  rangeSnap?: 'bars';
  /** The words on the ends of a snapped range. */ snapLabels: { start: string; end: string };
  /** Alt lets the ends of a snapped range go free. */ altFreesSnap: boolean;
  overlays: readonly ValidOverlay[]; height: number | undefined; leastSpan: number | undefined;
  /** In the order they are drawn. */ emptyTimes: readonly EmptyTime[]; emptyNames: Readonly<Record<EmptyTime['kind'], string>>;
  formatTick: ((time: number) => string) | undefined;
  rowValues?: RowValues; rowStretches?: RowStretches; rowKey?: (id: string) => string | undefined;
  barLabels?: readonly (string | undefined)[]; barLabelFont?: number;
  rowPresentation?: {
    /** Only these names rest in the gutter. Otherwise the row's own name is shown at the active rows. */
    restingNames?: ReadonlyMap<string, string>;
    /** A second line above a row's name when it is tall enough. */
    nameNotes?: ReadonlyMap<string, string>;
    plotNotes?: ReadonlyMap<string, string>;
    /** Group counts already present in the plot note can give their gutter space to the name. */
    groupCountsInPlot?: boolean;
    tickLines?: boolean;
    thinSegments?: boolean;
    selectedOutline?: ThemeColorToken;
  };
  ticks?: NamedTicks;
  gestureOf: GestureOf;
  /** Where the keyboard is, null without one. */ onFocus: (target: TimelineBarTarget | null) => void;
  onSelect: (id: string | null) => void;
  onChooseBar?: (places: readonly TimelineBarPlace[], point: { x: number; y: number }) => void;
  onRange: (range: AxisRange | null) => void;
  onRangeSettle?: (range: AxisRange) => void;
  onHover: (target: TimelineHoverTarget | null) => void;
  plotNote?: { read: TimelinePlotNote; publish: (note: ShownPlotNote | null) => void };
  onPlotWidth?: (width: number, gutter: number, columns?: number) => void;
  markPanelShown?: boolean;
  onMarkFrame?: (frame: TimelineFrame | null) => void;
  onOverviewDisplay?: (display: OverviewDisplay) => void;
  onViewChange?: (view: TimelineViewStore) => void;
  onUnavailable?: () => void;
};

/** The canvas side of `Timeline`: draws the four layers on the shared host and keeps the view in its store. Created once per mount. */
export function createTimelineRenderer(elements: TimelineElements, first: TimelineState, initialView: TimelineView) {
  let handle = initialView, view = storeOf(handle);
  let state = first; const { root, plotBox, scroll, spacer, canvas } = elements;
  let shown: TimelineViewState = view.revision === null || view.revision === first.data.revision ? handle.get() : view.initialFor(handle);
  /** How far, in rows, the top of the view stands under the top of its row. */
  let topPart = 0, wanted: string | null = null;
  let focus: BarPlace | null = null;
  type ChosenRow = TimelineLayout['rows'][number];
  type ChosenPlace = BarPlace & { chosenRow: ChosenRow };
  /** The row chosen by a press or key, including the children of a heading that may open. */
  let chosen: { id: string; row: ChosenRow } | null = null;
  let said: TimelineBarTarget | null = null;
  function sayFocus() {
    const chosenRow = focus ? state.layout.rows[focus.row] : undefined;
    const next: TimelineBarTarget | null = focus && chosenRow
      ? { ...focus, chosenRow, revision: state.data.revision }
      : null;
    if (!sameBarTarget(said, next)) { said = next; state.onFocus(next); }
  }
  /** What the frame on screen was drawn from: hits, texts and heading boxes read it. */
  type DrawnHeading = { id: string; top: number; bottom: number; whole: string; short: string; folded: boolean };
  type DrawnPicture = {
    revision: TimelineData['revision']; layout: TimelineLayout; paint: TimelinePaint; frame: StripFrame; raster: NonNullable<TimelineFrame['raster']>;
    exact?: Strip; window?: WindowPicture;
    emptyTimes: TimelineState['emptyTimes']; rowValues: TimelineState['rowValues'];
    nameOf: TimelineState['nameOf']; allRows: boolean; headings: readonly DrawnHeading[];
  };
  let drawn: DrawnPicture | null = null;
  let drawnHeadings: DrawnHeading[] = [];
  let restingNames: { row: number; text: string; top: number; bottom: number }[] = [];
  const values = createRowValueColumn();
  let valueLabels: { row: number; top: number }[] | undefined;
  let pointedRow: number | undefined;
  /** Where the pointer rests on a name, until it leaves or the rows scroll. The title stands only with it, and every paint of rows or marks reads it again. */
  let namedPoint: { clientX: number; clientY: number } | null = null;
  type RangeSnapTarget = TimelineBarEdge & { rowId: string; barId: string };
  type LiveSnap = RangeSnapTarget & { liveRow: number; columns: Columns };
  let snapAnchor: RangeSnapTarget | null = null;
  let snapMoving: RangeSnapTarget | null = null;
  let snapCache: { drawn: DrawnPicture; entries: WeakMap<RangeSnapTarget, LiveSnap | null> } | null = null;
  const activeLabels = () => state.rowPresentation?.restingNames !== undefined;
  const ticksFor = (time: AxisRange, width: number) => state.ticks
    ? namedTicks(state.ticks(time, width), time) : timelineTicks(time, width, state.formatTick);

  function rowHeight(height = shown.rowHeight) {
    if (height !== 'all') return height;
    return Math.max(LEAST_ROW, Math.min(DEFAULT_ROW, plotHeight(state.height) / Math.max(1, state.layout.rows.length)));
  }
  const stripFrame = (frame: TimelineFrame): StripFrame => ({
    view: frame.view, columns: plotRaster(frame).columns, height: frame.height, scroll: frame.scroll, rowHeight: rowHeight(), dpr: frame.ratio, rowStretches: state.rowStretches,
  });

  // The bars as pixel lines on a sheet that is stretched to the rows. An opaque sheet takes the browser less time, so only
  // the times with a mark under the bars are drawn from one that can be seen through.
  type Sheet = { canvas: HTMLCanvasElement; context: CanvasRenderingContext2D | null; image: ImageData | null };
  const newSheet = (alpha: boolean): Sheet => { const on = document.createElement('canvas'); return { canvas: on, context: on.getContext('2d', { alpha }), image: null }; };
  const opaque = newSheet(false); let clear: Sheet | null = null;
  let past: Strip | undefined;
  let needsSwatches = false;
  const moving = createTimelineMoving(), windowSheets = createWindowSheets();
  /** The exact strip in the making while a window picture is on screen. */
  let fine: Strip | undefined;
  function sharpen(frame: TimelineFrame) {
    if (!drawn?.window) return 'done';
    const until = performance.now() + SHARPEN_MS;
    fine = drawStrip(state.layout, state.paint, stripFrame(frame), fine, () => performance.now() >= until);
    return fine.whole ? 'draw' : 'continue';
  }
  function warm() {
    const until = performance.now() + SHARPEN_MS;
    return moving.warm(() => performance.now() >= until);
  }
  /** Pixel values by strip value, 0 being empty; read again after a theme or palette change. */
  let colors: { bars: Uint32Array; ground: number; edges: (string | undefined)[]; outline?: { token: ThemeColorToken; inks: (string | undefined)[] } } | null = null;
  const barLabels = timelineBarLabelPainter();
  function pixelColors() {
    colors ??= {
      bars: Uint32Array.from([0, ...state.paint.palette.map(entry => timelinePalettePixel(entry, host.paletteColor))]),
      ground: timelinePalettePixel({ colorToken: TIMELINE_SURFACE }, host.color),
      edges: state.paint.palette.map(entry => timelineEdgeInk(entry, host.paletteColor, host.color(TIMELINE_SURFACE))),
    };
    return colors;
  }
  /** Stretches the px [from, to) of the strip to the rows; `empty` is the pixel where there is no bar. */
  function stretch(ctx: CanvasRenderingContext2D, origin: number, strip: Strip, sheet: Sheet, empty: number, from: number, to: number) {
    const { bands, width, pixels } = strip, { canvas: on, context } = sheet; if (!context || !bands.length || to <= from) return;
    if (!sheet.image || sheet.image.width !== width || sheet.image.height < bands.length) {
      sheet.image = new ImageData(width, Math.max(bands.length, sheet.image?.width === width ? sheet.image.height : 0));
      on.width = width; on.height = sheet.image.height;
    }
    const { image } = sheet, out = new Uint32Array(image.data.buffer), pixel = pixelColors().bars.slice(); pixel[0] = empty;
    let at = 0;
    for (const band of bands) {
      const own = (band.lines[0] ?? 0) * width;
      if (band.lines.length === 1) for (let x = from; x < to; x++) out[at + x] = pixel[pixels[own + x] ?? 0] ?? 0;
      else for (let x = from; x < to; x++) out[at + x] = pixel[pixels[winningPixel(strip, band, x)] ?? 0] ?? 0;
      at += width;
    }
    context.putImageData(image, 0, 0, from, 0, to - from, bands.length);
    ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.imageSmoothingEnabled = false;
    const left = origin + from;
    // Nearest-neighbour stretching keeps the band edges only when contiguous bands have equal heights.
    for (let i = 0; i < bands.length;) {
      const { top, height } = itemAt(bands, i); let next = i, bottom = top;
      do { const band = itemAt(bands, next++); bottom = band.top + band.height; } while (bands[next]?.top === bottom && bands[next]?.height === height);
      ctx.drawImage(on, from, i, to - from, next - i, left, top, to - from, bottom - top); i = next;
    }
    ctx.restore();
  }

  /** A pattern over the whole canvas, drawn once: many small marks are what takes a frame without a graphics card longest. */
  const sheets = new Map<'lines' | 'dots', HTMLCanvasElement>();
  function patternSheet(pattern: 'lines' | 'dots', frame: TimelineFrame) {
    const { width, height, ratio, canvas } = frame;
    if (!canvas) throw new Error('Timeline canvas size is missing');
    const { columns: wide, lines: high } = canvas, kept = sheets.get(pattern);
    if (kept?.width === wide && kept.height === high) return kept;
    const sheet = document.createElement('canvas'); sheet.width = wide; sheet.height = high; sheets.set(pattern, sheet);
    const ctx = sheet.getContext('2d', { alpha: false }); if (!ctx) return sheet;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.fillStyle = host.color(pattern === 'lines' ? 'chart-no-data' : 'surface-sunken'); ctx.fillRect(0, 0, width, height); ctx.beginPath();
    if (pattern === 'lines') {
      ctx.strokeStyle = host.color('chart-remainder'); ctx.lineWidth = 1;
      for (let at = 0; at < width + height; at += HATCH) { ctx.moveTo(at, 0); ctx.lineTo(at - height, height); }
      ctx.stroke(); return sheet;
    }
    const { pitch, step, size, shifts } = DOTS;
    for (let line = 0; line * step < height; line++) for (let x = itemAt(shifts, line % shifts.length); x < width; x += pitch) ctx.rect(x, line * step, size, size);
    // Lighter than the bars: this time soon has some.
    ctx.fillStyle = host.color('chart-remainder'); ctx.fill(); return sheet;
  }
  /** A pattern stands still while the edge of its time moves, and joins from row to row. */
  function fillWith(pattern: 'lines' | 'dots', ctx: CanvasRenderingContext2D, frame: TimelineFrame, x: number, y: number, width: number, height: number) {
    ctx.save(); ctx.beginPath(); ctx.rect(x, y, width, height); ctx.clip();
    ctx.setTransform(1, 0, 0, 1, 0, 0); const from = Math.floor(x * frame.ratio), top = Math.max(0, Math.floor(y * frame.ratio)), on = patternSheet(pattern, frame);
    const wide = Math.min(on.width, Math.ceil((x + width) * frame.ratio)) - from, high = Math.min(on.height, Math.ceil((y + height) * frame.ratio)) - top;
    if (wide > 0 && high > 0) ctx.drawImage(on, from, top, wide, high, from, top, wide, high);
    ctx.restore();
  }
  /** Missing data for an entity absent from this basis goes on the time axis. */
  function drawHeader(ctx: CanvasRenderingContext2D | null, frame: TimelineFrame) {
    if (!ctx) return;
    const x = timelineX(frame), { gutter } = frame, edge = plotEnd(frame);
    for (const { kind, from, to, rowIds } of state.emptyTimes) {
      if (kind !== 'gap' || !rowIds || rowIds.some(id => rowNumber(id) !== undefined)) continue;
      const left = Math.max(gutter, x(from)), right = Math.min(edge, x(to));
      if (right > left) {
        const width = Math.max(1, right - left);
        fillWith('lines', ctx, frame, Math.min(left, edge - width), frame.height - 4, width, 4);
      }
    }
  }
  /** Times without bars. The three differ without their colours and at any width: dots while loading, a dashed frame when it could not be read, slanted lines where there is no data. */
  function drawGround(ctx: CanvasRenderingContext2D, frame: TimelineFrame, rows: StripFrame) {
    const x = timelineX(frame), { gutter, height, ratio } = frame, edge = plotEnd(frame), covers: Cover[] = [], under: { left: number; right: number }[] = [];
    const paint = (kind: EmptyTime['kind'], left: number, top: number, width: number, high: number) => {
      if (kind !== 'failed') {
        fillWith(kind === 'gap' ? 'lines' : 'dots', ctx, frame, left, top, width, high);
        return;
      }
      const pixel = 1 / ratio, half = pixel / 2;
      ctx.fillStyle = host.color('surface-sunken'); ctx.fillRect(left, top, width, high);
      // eslint-disable-next-line shadcn/no-raw-colors -- canvas reads the scoped theme token.
      ctx.save(); ctx.strokeStyle = host.color('text-muted'); ctx.lineWidth = pixel; ctx.setLineDash(FAILED_DASH);
      ctx.strokeRect(left + half, top + half, Math.max(0, width - pixel), high - pixel); ctx.restore();
    };
    for (const { kind, from, to, rowIds } of state.emptyTimes) {
      const left = Math.max(gutter, x(from)), right = Math.min(edge, x(to)), width = right - left; if (width <= 0) continue;
      under.push({ left, right });
      if (rowIds) {
        let overWords = false;
        for (const id of rowIds) {
          const row = rowNumber(id); if (row === undefined) continue;
          const box = rowBox(rows, row);
          const y = box.top / ratio, high = box.height / ratio;
          if (y + high <= 0 || y >= height) continue;
          paint(kind, left, y, width, high); overWords ||= y < WORDS.top + WORDS.height;
        }
        if (overWords) covers.push({ left, right });
        continue;
      }
      covers.push({ left, right, text: state.emptyNames[kind] });
      paint(kind, left, 0, width, height);
    }
    const write = () => {
      const places = placeNames(covers, gutter, edge, 2 * WORDS.side); if (!places.length) return;
      ctx.font = host.font(); ctx.textBaseline = 'top';
      for (const { text, left, right } of places) {
        const wide = ctx.measureText(text).width; if (wide + 2 * WORDS.side > right - left) continue;
        const at = (left + right - wide) / 2;
        ctx.fillStyle = host.color('surface-card'); ctx.fillRect(at - 6, WORDS.top, wide + 12, WORDS.height);
        // eslint-disable-next-line shadcn/no-raw-colors -- canvas reads a theme token by name (color()), not a class string
        ctx.fillStyle = host.color('text-secondary'); ctx.fillText(text, at, 10);
      }
    };
    return { write, under };
  }
  /** The whole name is in the page for a screen reader; a shorter one is only painted. */
  function writeName(label: HTMLElement, name: string, short: string) {
    if (short === name) { label.textContent = name; return; }
    const whole = document.createElement('span'), painted = document.createElement('span');
    whole.className = 'sr-only'; whole.textContent = name;
    painted.className = 'before:content-[attr(data-painted-text)]'; painted.setAttribute('aria-hidden', 'true'); painted.dataset.paintedText = short;
    label.replaceChildren(whole, painted);
  }
  const rowNumbers = new WeakMap<TimelineLayout['rows'], Map<string, number>>();
  /** Where a row is shown: a folded one at the heading of its group. */
  function rowIndex(rows: TimelineLayout['rows']) {
    let byId = rowNumbers.get(rows);
    if (!byId) {
      byId = new Map();
      for (const [at, { id, heading }] of rows.entries()) {
        byId.set(id, at);
        if (heading?.folded) for (const row of heading.rows) byId.set(row.id, at);
      }
      rowNumbers.set(rows, byId);
    }
    return byId;
  }
  const rowNumber = (id: string, { rows } = state.layout) => rowIndex(rows).get(id);
  function drawRows(ctx: CanvasRenderingContext2D, frame: TimelineFrame): boolean {
    const last = drawn;
    let palette: ReturnType<typeof pixelColors>;
    try {
      palette = pixelColors();
    } catch (cause) {
      host.stand(); host.closeTooltip(); drawn = null; fine = undefined; windowSheets.clear();
      paintMarkFrame(null);
      publishOverviewFrame();
      reportChartUnavailable(cause);
      state.onUnavailable?.();
      return false;
    }
    const { layout, paint, data } = state, at = stripFrame(frame), { columns: width } = at;
    const raster = plotRaster(frame), { origin } = raster;
    const names = state.barLabels?.some(Boolean) ? state.barLabels : undefined;
    const changed = moving.update(data.revision, data.domain, layout, paint, at, names !== undefined);
    if (changed || !last) { host.stand(); fine = undefined; }
    // A theme-only redraw recolors the picture already on screen without advancing preparation.
    const previous = last?.frame;
    const recolor = needsSwatches && !changed && host.moving() && previous
      && previous.view[0] === at.view[0] && previous.view[1] === at.view[1] && previous.scroll === at.scroll
      && previous.rowStretches === at.rowStretches && previous.rowHeight === at.rowHeight && previous.height === at.height && previous.columns === at.columns;
    needsSwatches = false;
    const plan = (recolor && last.window) || moving.plan(at, host.moving(), past);
    windowSheets.retain(plan.kind === 'windows' ? plan.windows : []);
    if (fine && fine.paint !== paint) fine = { ...fine, paint };
    const exact = plan.kind === 'exact' ? past = drawStrip(layout, paint, at, fine ?? past) : undefined;
    if (exact) fine = undefined;
    function picture(from: number, to: number, alpha: boolean) {
      if (plan.kind === 'windows') windowSheets.draw(ctx, origin, at, plan.windows, palette, from, to, alpha);
      else if (exact) stretch(ctx, origin, exact, alpha ? clear ??= newSheet(true) : opaque, alpha ? 0 : palette.ground, from, to);
    }
    const tickLines = state.rowPresentation?.tickLines;
    if (tickLines) {
      const x = timelineX(frame);
      ctx.fillStyle = host.color(ROW_INK.guide);
      for (const { time } of ticksFor(frame.view, frame.plotWidth)) {
        const left = Math.round(x(time) * frame.ratio) / frame.ratio;
        ctx.fillRect(left, 0, 1 / frame.ratio, frame.height);
      }
    }
    picture(0, width, Boolean(tickLines));
    drawGroups(ctx, frame);
    const { write, under } = drawGround(ctx, frame, at);
    // Marks of single rows can stand at the same time, which is drawn once.
    let done = 0;
    for (const { left, right } of under.sort((a, b) => a.left - b.left)) {
      const from = Math.max(done, Math.floor(left * frame.ratio) - origin), to = Math.min(width, Math.ceil(right * frame.ratio) - origin);
      picture(from, to, true); done = Math.max(done, to);
    }
    const named = at.rowHeight >= NAME_PITCH ? names : undefined;
    if (palette.edges.some(Boolean)) for (const picture of plan.kind === 'windows' ? plan.fillRows() : exact ? [exact] : []) {
      drawTimelineEdges(ctx, picture, origin, palette.edges);
    }
    if (named) for (const picture of plan.kind === 'windows' ? plan.nameRows() : exact ? [exact] : []) {
      barLabels.draw(ctx, picture, named, origin, paint.palette, palette.bars, host.font(), host.color);
    }
    write();
    const band = stretchBandHeight(at.rowHeight);
    if (band && state.rowStretches?.size) {
      /* eslint-disable shadcn/no-raw-colors -- Canvas resolves theme tokens by name. */
      drawRowStretches(ctx, frame, at.rowHeight, band, state.rowStretches, host.font(), host.color('text-secondary'), host.color('border-strong'));
      /* eslint-enable shadcn/no-raw-colors */
    }
    // After the texts: they make the browser work out the styles of the page there and then, also those of names written before them.
    drawNames(frame);
    if (!hasRight(frame)) values.clear();
    const notes = state.rowPresentation?.plotNotes;
    if (notes?.size) {
      ctx.font = host.font(); ctx.textBaseline = 'middle';
      ctx.fillStyle = host.color(ROW_INK.note);
      for (const { id, top, folded } of drawnHeadings) {
        if (folded) continue;
        const text = notes.get(id);
        if (text && ctx.measureText(text).width <= frame.plotWidth - 16) ctx.fillText(text, frame.gutter + 8, top - frame.scroll + Math.max(NAME_PITCH, rowHeight()) / 2);
      }
    }
    if (last && (last.layout.rows !== layout.rows || last.frame.rowHeight !== at.rowHeight
      || last.frame.scroll !== at.scroll || last.frame.columns !== at.columns || last.frame.height !== at.height
      || last.frame.view[0] !== at.view[0] || last.frame.view[1] !== at.view[1])) {
      pointedRow = undefined; values.clearActive();
    }
    drawn = {
      revision: data.revision, layout, paint, frame: at, raster, exact, window: plan.kind === 'windows' ? plan : undefined,
      emptyTimes: state.emptyTimes, rowValues: state.rowValues,
      nameOf: state.nameOf, allRows: shown.rowHeight === 'all', headings: drawnHeadings,
    };
    host.prepare(plan.kind === 'windows' || moving.heavy());
    return last !== null && (last.layout !== layout || last.paint !== paint || last.window?.level !== drawn.window?.level
      || last.frame.rowStretches !== at.rowStretches || last.frame.rowHeight !== at.rowHeight || last.frame.dpr !== at.dpr || last.emptyTimes !== drawn.emptyTimes
      || last.rowValues !== drawn.rowValues);
  }

  /** A line over the first row of each group, while the rows are high enough to spare it. */
  function drawGroups(ctx: CanvasRenderingContext2D, frame: TimelineFrame) {
    const { scroll: top, height, ratio } = frame, gutter = frame.gutter, plotWidth = frame.plotWidth;
    const high = rowHeight(), { rows } = state.layout; if (high < LEAST_HAND_ROW) return;
    // Drawn after the bars too, so on low rows only one canvas px thick.
    const thick = Math.min(1, Math.max(1, Math.round(timelineRowInset(high) * ratio)) / ratio);
    // eslint-disable-next-line shadcn/no-raw-colors -- canvas reads a theme token by name (color()), not a class string
    ctx.fillStyle = host.color('border-subtle');
    for (let row = Math.max(1, Math.floor(top / high)); row < rows.length && row * high < top + height; row++) if (rows[row]?.group !== rows[row - 1]?.group) ctx.fillRect(gutter, Math.round((row * high - top) * ratio) / ratio, plotWidth, thick);
  }

  // The headings are kept apart from the names, each by its group: the button with the focus stays the button of its group.
  type HeadingLabel = { label: HTMLDivElement; button: HTMLButtonElement; chevron: SVGPathElement; name: HTMLSpanElement; count: HTMLSpanElement; written: string };
  const headingLabels = new Map<string, HeadingLabel>(), headingLayer = document.createElement('div');
  function newHeading(groupId: string): HeadingLabel {
    const label = document.createElement('div'), button = document.createElement('button'), name = document.createElement('span'), count = document.createElement('span');
    label.className = 'absolute left-0 flex items-center gap-1 px-2 font-medium text-text-primary';
    button.type = 'button'; button.className = 'pointer-events-auto -ml-1 inline-flex size-6 max-h-full shrink-0 items-center justify-center rounded-xs hover:bg-surface-row-hover';
    button.addEventListener('click', () => { state.onFold(groupId); });
    const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), chevron = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    for (const [key, value] of Object.entries({ viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', class: 'size-3.5' })) icon.setAttribute(key, value);
    icon.append(chevron); button.append(icon);
    name.className = 'min-w-0 truncate'; count.className = 'shrink-0 font-normal text-text-secondary tabular';
    label.append(button, name, count);
    return { label, button, chevron, name, count, written: '' };
  }
  function dropHeadings(keep: (groupId: string) => boolean) {
    for (const [groupId, { label }] of headingLabels) {
      if (keep(groupId)) continue;
      if (label.contains(document.activeElement)) root.focus({ preventScroll: true });
      label.remove(); headingLabels.delete(groupId);
    }
  }
  let headingPlaces: { headings: readonly number[]; high: number; places: { row: number; top: number }[] } | null = null;
  /** Of headings too close for their names the first is kept. The last one moves up as far as its name takes, or nothing could open it. */
  function placeHeadings(high: number, size: number) {
    const { headings, layout: { rows } } = state;
    if (headingPlaces?.headings === headings && headingPlaces.high === high) return headingPlaces.places;
    const places: { row: number; top: number }[] = [], lowest = Math.max(0, rows.length * high - size); let free = 0;
    for (const row of headings) { const top = Math.min(row * high, lowest); if (top >= free - SLACK) { places.push({ row, top }); free = top + size; } }
    headingPlaces = { headings, high, places }; return places;
  }
  function drawHeadings(places: readonly { row: number; top: number }[], size: number, gutter: number) {
    if (!places.length && !headingLabels.size) { drawnHeadings = []; return; }
    const found = places.flatMap(({ row, top }) => {
      const heading = state.layout.rows[row]?.heading;
      return heading ? [{ row, top, heading, whole: state.layout.rows[row]?.label ?? '', short: state.nameOf(row) }] : [];
    });
    drawnHeadings = found.map(({ top, heading, whole, short }) => ({
      top, bottom: top + size, id: `group:${heading.groupId}`, whole, short, folded: heading.folded,
    }));
    const inSight = new Set(found.map(({ heading }) => heading.groupId));
    dropHeadings(groupId => inSight.has(groupId));
    if (!headingLayer.isConnected) spacer.prepend(headingLayer);
    let next: HTMLElement | null = null;
    // From the last to the first, so that Tab goes down the rows and a label already in its place is not moved.
    for (const { top, heading, whole, short } of found.reverse()) {
      let own = headingLabels.get(heading.groupId); if (!own) headingLabels.set(heading.groupId, own = newHeading(heading.groupId));
      own.label.style.width = `${gutter}px`;
      const { label, button, chevron, name, count } = own, texts = state.headingTexts(heading), mark = JSON.stringify([top, size, heading.folded, whole, short, texts]);
      if (own.written !== mark) {
        own.written = mark; writeName(name, whole, short); count.textContent = texts.count; count.hidden = !texts.count; button.setAttribute('aria-label', texts.toggle); button.setAttribute('aria-expanded', String(!heading.folded));
        chevron.setAttribute('d', heading.folded ? CHEVRON.folded : CHEVRON.open); label.style.height = label.style.lineHeight = `${size}px`; label.style.top = `${top}px`;
      }
      if (label.parentNode !== headingLayer || label.nextSibling !== next) { const focused = button === document.activeElement; headingLayer.insertBefore(label, next); if (focused) button.focus({ preventScroll: true }); }
      next = label;
    }
  }

  // Names of the rows in sight, moved only when other rows come into it.
  const labels: HTMLDivElement[] = [], written: string[] = []; let named = '';
  let namedBy: TimelineState['nameOf'] | null = null;
  let restingBy: ReadonlyMap<string, string> | undefined;
  let namedNotes: ReadonlyMap<string, string> | undefined;
  /** Without a picture no name stands in the page. The next frame writes them again; a heading keeps its button and with it the focus. */
  function forgetNames() {
    named = ''; clearGutterName(canvas); written.fill('');
    for (const label of labels) label.replaceChildren();
    for (const own of headingLabels.values()) { own.written = ''; own.name.replaceChildren(); own.count.textContent = ''; own.button.removeAttribute('aria-label'); }
  }
  /** Index range `[start, end)` of headings whose button box crosses `[top, top + height)`. */
  function visibleHeadingRange(places: readonly { row: number; top: number }[], size: number, top: number, height: number): [number, number] {
    const inset = Math.max(0, (size - BUTTON_SIZE) / 2);
    let low = 0, high = places.length;
    while (low < high) { const mid = (low + high) >>> 1; if (itemAt(places, mid).top + size - inset <= top) low = mid + 1; else high = mid; }
    const start = low;
    high = places.length;
    while (low < high) { const mid = (low + high) >>> 1; if (itemAt(places, mid).top + inset < top + height) low = mid + 1; else high = mid; }
    return [start, low];
  }
  function drawNames(frame: TimelineFrame) {
    const { scroll: top, height, gutter } = frame;
    const quiet = state.rowPresentation?.restingNames, notes = state.rowPresentation?.nameNotes;
    const high = rowHeight(), every = quiet ? 1 : Math.max(1, Math.ceil(NAME_PITCH / high)), size = Math.max(high, NAME_PITCH), from = Math.floor(top / high / every) * every;
    // A name on rows lower than itself starts at its row; the last ones have no room under them.
    const { length } = state.layout.rows, to = Math.min(length, Math.ceil((top + height) / high), size > high ? Math.floor(length - size / high) + 1 : length);
    const grouped = state.headings.length > 0;
    const allPlaces = grouped ? placeHeadings(high, size) : [];
    const [hStart, hEnd] = grouped ? visibleHeadingRange(allPlaces, size, top, height) : [0, 0];
    const showValues = hasRight(frame);
    const key = `${gutter}|${high}|${from}|${to}${grouped ? `|${hStart}|${hEnd}` : ''}`;
    if (key === named && namedBy === state.nameOf && restingBy === quiet && namedNotes === notes && showValues === Boolean(valueLabels)) return;
    const namesChanged = namedBy !== state.nameOf;
    named = key; namedBy = state.nameOf; restingBy = quiet; namedNotes = notes;
    const visibleHeadings = grouped ? allPlaces.slice(hStart, hEnd) : [];
    valueLabels = showValues ? [...visibleHeadings] : undefined;
    drawHeadings(visibleHeadings, size, gutter);
    restingNames = [];
    const nearHeadings = grouped ? allPlaces.slice(Math.max(0, hStart - 1), Math.min(allPlaces.length, hEnd + 1)) : [];
    const count = Math.max(0, Math.ceil((to - from) / every));
    while (labels.length < count) { const label = document.createElement('div'); label.className = 'absolute left-0 truncate px-2 text-text-secondary'; spacer.append(label); labels.push(label); written.push(''); }
    // A row keeps its label while it is in sight, so a scroll writes only the rows that came in.
    const used = new Set<number>();
    for (let row = from; row < to; row += every) {
      if (grouped && (state.layout.rows[row]?.heading || nearHeadings.some(place => row * high + size > place.top + SLACK && place.top + size > row * high + SLACK))) continue;
      const entry = state.layout.rows[row];
      const resting = quiet && entry ? quiet.get(entry.id) : undefined;
      if (quiet && !resting) continue;
      if (!quiet) valueLabels?.push({ row, top: row * high });
      else if (resting) restingNames.push({ row, text: resting, top: row * high, bottom: row * high + size });
      const paired = !quiet && !!notes && high >= NAME_PAIR_HEIGHT;
      const note = paired && entry ? notes.get(entry.id) : undefined;
      const at = row / every % labels.length, label = itemAt(labels, at), short = resting ?? state.nameOf(row), name = resting ?? entry?.label ?? '';
      const mark = JSON.stringify([row, high, short, name, note, paired]); used.add(at);
      label.hidden = false; label.style.width = `${gutter}px`; if (written[at] === mark) continue;
      written[at] = mark;
      writeName(label, name, short);
      label.style.lineHeight = `${paired ? NAME_PITCH : size}px`;
      label.style.height = `${paired ? NAME_PAIR_HEIGHT : size}px`;
      label.style.top = `${row * high + (paired ? (high - NAME_PAIR_HEIGHT) / 2 : 0)}px`;
      if (paired) {
        const caption = document.createElement('span');
        caption.className = 'block truncate';
        if (note) { caption.textContent = note; caption.title = note; }
        else caption.style.height = `${NAME_PITCH}px`;
        label.prepend(caption);
      }
    }
    for (const [at, label] of labels.entries()) if (!used.has(at)) {
      label.hidden = true;
      if (namesChanged) {
        label.replaceChildren();
        written[at] = '';
      }
    }
  }

  function boxesOf({ chunk, bar, rows }: BarPlaces, frame: TimelineFrame): OverlayBox[] {
    if (!drawn) return [];
    const { layout, frame: strip, window } = drawn;
    return rows.flatMap(row => {
      const place = { chunk, bar, row };
      const box = window ? null : barBox(layout, strip, place);
      const boxes = window ? window.boxes(place) : box ? [box] : [];
      return boxes.map(box => markBox(box, frame));
    });
  }
  function markBox(box: OverlayBox, frame: TimelineFrame): OverlayBox {
    const wide = Math.max(0, LEAST_MARK - box.width), high = Math.max(0, LEAST_MARK - box.height);
    return { x: frame.gutter + box.x - wide / 2, y: box.y - high / 2, width: box.width + wide, height: box.height + high };
  }
  /** The bar of a snapped edge, or at the plot border, where no column of its outline is left, the edge itself. A mark widened over the border moves inside it. */
  function snapBoxes({ chunk, bar, liveRow: row, columns: { from, to } }: LiveSnap, frame: TimelineFrame) {
    let boxes = boxesOf({ chunk, bar, rows: [row] }, frame);
    if (!boxes.length && drawn) {
      const { layout, frame: strip } = drawn, { top, height } = barLineBox(layout, strip, { chunk, bar, row }), { dpr } = strip;
      boxes = [markBox({ x: from / dpr, y: top / dpr, width: (to - from) / dpr, height: height / dpr }, frame)];
    }
    return boxes.map(box => ({ ...box, x: Math.max(frame.gutter, Math.min(box.x, plotEnd(frame) - box.width)) }));
  }
  let marks: { overlays: readonly ValidOverlay[]; layout: TimelineLayout; resolved: ResolvedOverlays<BarPlaces>; outlined: ReadonlySet<string> } | null = null;
  function drawMarks(ctx: CanvasRenderingContext2D, frame: TimelineFrame) {
    if (!drawn || !state.overlays.length) return;
    const { overlays } = state, { layout } = drawn;
    if (marks?.overlays !== overlays || marks.layout !== layout) {
      const bars = findBars(layout, overlays.flatMap(overlay => overlay.kind === 'segments' ? overlay.segmentIds : []));
      // One that names a folded row marks the heading.
      const shownOn = !state.headings.length ? overlays : overlays.map(overlay => overlay.kind === 'segments' || overlay.laneId === undefined ? overlay : { ...overlay, laneId: layout.rows[rowNumber(overlay.laneId) ?? -1]?.id ?? overlay.laneId });
      const outlined = new Set(overlays.flatMap(mark => mark.kind === 'segments' && mark.style === 'outline' ? mark.segmentIds : []));
      marks = { overlays, layout, resolved: resolveOverlays(shownOn, layout.rows, id => bars.get(id)), outlined };
    }
    drawOverlays(ctx, marks.resolved, { ...frame, row: { height: rowHeight(), inset: 0 }, boxes: bar => boxesOf(bar, frame),
      resolve: host.color, font: host.font(), thinSegments: state.rowPresentation?.thinSegments });
  }
  function outline(ctx: CanvasRenderingContext2D, frame: TimelineFrame, bar: BarPlaces, colorOf: (box: OverlayBox) => string, width: number, dash: number[], outer: number, boxes = boxesOf(bar, frame)) {
    ctx.lineWidth = width; ctx.setLineDash(dash);
    for (const box of boxes) { ctx.strokeStyle = colorOf(box); strokeTimelineRect(ctx, box.x, box.y, box.width, box.height, width / 2 - outer); }
    return boxes;
  }
  /** The palette number of the fill shown at the middle of a box, which another bar may have painted; -1 for none. */
  function fillUnder({ x, y, width, height }: OverlayBox) {
    if (!drawn) return -1;
    const { exact, window, frame, raster, paint } = drawn;
    const column = plotColumn(x + width / 2, raster, frame.dpr), middle = (Math.max(0, y) + Math.min(frame.height, y + height)) / 2;
    if (window) return window.fillAt(rowAtPixel(middle, frame), column, middle);
    const place = exact && barAtColumn(exact, column, middle);
    return place ? colorAt(paint, place.chunk, place.bar) : -1;
  }
  /** The selection outline lies on the fill shown under its box, unless it is moved out of the bar. */
  function selectionColor(outer = 0) {
    const token = state.rowPresentation?.selectedOutline ?? 'chart-selection-outline', color = host.color(token), known = pixelColors();
    if (known.outline?.token !== token) known.outline = { token, inks: state.paint.palette.map(entry => timelineEdgeInk(entry, host.paletteColor, color)) };
    const { inks } = known.outline;
    return outer > 0 || !inks.some(Boolean) ? () => color : (box: OverlayBox) => inks[fillUnder(box)] ?? color;
  }
  /** Where the painted picture shows this edge as the bar's own, if it does: a mark attaches, stays and is drawn by this alone. */
  function shownEdge({ window, frame }: DrawnPicture, picture: Strip, place: BarPlace, edge: 'start' | 'end'): Columns | undefined {
    const own = window ? null : edgeColumns(frame, itemAt(place.chunk.start, place.bar), itemAt(place.chunk.end, place.bar), edge);
    return (window ? window.edgeColumns(place, edge) : own ? [own] : []).find(each => ownsAnyOf(picture, place, each));
  }
  /** A snapped edge in this picture; null when its bar, time or row is gone, or another bar covers it. */
  function findSnap(picture: DrawnPicture, snap: RangeSnapTarget): LiveSnap | null {
    const { layout, frame: strip, exact, window: win } = picture;
    if (snap.time < strip.view[0] || snap.time > strip.view[1]) return null;
    let { chunk, bar } = snap, part = layout.chunks.find(entry => entry.chunk === chunk);
    if (!part || bar >= chunk.start.length || part.elsewhere.has(bar) || chunk.barId(bar) !== snap.barId) {
      const found = findBars(layout, [snap.barId]).get(snap.barId);
      if (!found) return null;
      ({ chunk, bar } = found);
      part = layout.chunks.find(entry => entry.chunk === chunk);
    }
    if (itemAt(snap.edge === 'start' ? chunk.start : chunk.end, bar) !== snap.time) return null;
    const row = rowNumber(snap.rowId, layout);
    if (row === undefined || !placedRows(part?.placement, bar, layout.rows.length).includes(row)) return null;
    const strips = exact ?? win?.row(row), columns = strips && shownEdge(picture, strips, { chunk, bar, row }, snap.edge);
    return columns ? { ...snap, chunk, bar, liveRow: row, columns } : null;
  }
  /** `findSnap` once for each picture: the same marks are drawn again on every pointer move. */
  function liveSnap(snap: RangeSnapTarget | null): LiveSnap | null {
    if (!snap || !drawn) return null;
    if (snapCache?.drawn !== drawn) snapCache = { drawn, entries: new WeakMap() };
    let live = snapCache.entries.get(snap);
    if (live === undefined) snapCache.entries.set(snap, live = findSnap(drawn, snap));
    return live;
  }
  function drawSnap(ctx: CanvasRenderingContext2D, frame: TimelineFrame) {
    const a = liveSnap(snapAnchor);
    const m = liveSnap(snapMoving);
    const active: LiveSnap[] = [];
    if (a) active.push(a);
    if (m) active.push(m);
    if (!active.length) return;
    const bandColor = host.color('chart-selection-outline');
    const cardColor = host.color('surface-card');
    const plotLeft = frame.gutter, plotRight = plotEnd(frame);
    const xOf = timelineX(frame);
    inPlot(ctx, frame, () => {
      ctx.save();
      ctx.font = host.font();
      ctx.textBaseline = 'middle';
      const tags: SnapTagInput[] = [];
      let drawnOutline: LiveSnap | undefined;
      for (const snap of active) {
        const boxes = snapBoxes(snap, frame);
        if (!drawnOutline || drawnOutline.chunk !== snap.chunk || drawnOutline.bar !== snap.bar || drawnOutline.liveRow !== snap.liveRow) {
          drawnOutline = snap;
          outline(ctx, frame, { chunk: snap.chunk, bar: snap.bar, rows: [snap.liveRow] }, selectionColor(), CHART_MARKS.rangeOutlineWidth, [], 0, boxes);
        }
        const box = boxes[0];
        if (!box) continue;
        const text = snap.edge === 'start' ? state.snapLabels.start : state.snapLabels.end;
        const w = Math.min(Math.max(0, plotRight - plotLeft - 2), ctx.measureText(text).width + SNAP_TAG_PAD_X * 2);
        const h = Math.min(SNAP_TAG_HEIGHT, Math.max(0, frame.height - 2));
        if (w <= 0 || h <= 0) continue;
        tags.push({ box, edge: snap.edge, edgeX: xOf(snap.time), text, w, h });
      }
      for (const tag of placeSnapTags(tags, plotLeft, plotRight, frame.height, SNAP_TAG_GAP)) {
        ctx.fillStyle = cardColor;
        ctx.fillRect(tag.x, tag.y, tag.w, tag.h);
        ctx.strokeStyle = bandColor;
        ctx.lineWidth = 1;
        ctx.setLineDash([]);
        ctx.strokeRect(tag.x + 0.5, tag.y + 0.5, Math.max(0, tag.w - 1), Math.max(0, tag.h - 1));
        ctx.fillStyle = bandColor;
        ctx.fillText(tag.text, tag.x + SNAP_TAG_PAD_X, tag.y + tag.h / 2, Math.max(0, tag.w - SNAP_TAG_PAD_X * 2));
      }
      ctx.restore();
    });
  }
  function plotRowAt(x: number, y: number) {
    if (!drawn) return null;
    const { frame, exact, window, raster, layout } = drawn;
    const column = plotColumn(x, raster, frame.dpr);
    if (column < 0 || column >= frame.columns || y < 0 || y >= frame.height) return null;
    const row = rowAtPixel(y, frame);
    if (!layout.rows[row] && !exact) return null;
    const picture = exact ?? window?.row(row);
    return picture ? { drawn, frame, layout, column, row, picture } : null;
  }
  function snapPoint(clientX: number, clientY: number, snap: boolean): SnapPoint<RangeSnapTarget> | null {
    if (!drawn) return null;
    const bounds = canvas.getBoundingClientRect();
    const x = clientX - bounds.left, y = clientY - bounds.top;
    const { frame, raster } = drawn;
    const plotLeft = raster.origin / frame.dpr;
    const plotWidth = frame.columns / frame.dpr;
    const ratio = Math.max(0, Math.min(1, (x - plotLeft) / Math.max(1, plotWidth)));
    const rawTime = frame.view[0] + ratio * (frame.view[1] - frame.view[0]);
    if (!snap) return { rawTime, hit: null };
    const at = plotRowAt(x, y);
    if (!at || at.row >= at.layout.rows.length) return { rawTime, hit: null };
    const reachMs = (SNAP_REACH_PX / Math.max(1, plotWidth)) * (frame.view[1] - frame.view[0]);
    const hit = nearestBarEdge(at.layout, at.row, rawTime, reachMs, frame.view, candidate =>
      shownEdge(at.drawn, at.picture, { chunk: candidate.chunk, bar: candidate.bar, row: at.row }, candidate.edge) !== undefined);
    if (!hit) return { rawTime, hit: null };
    return {
      rawTime,
      hit: { time: hit.time, mark: { ...hit, rowId: itemAt(at.layout.rows, at.row).id, barId: hit.chunk.barId(hit.bar) } },
    };
  }
  function drawSelection(ctx: CanvasRenderingContext2D, frame: TimelineFrame) {
    if (snapAnchor || snapMoving) drawSnap(ctx, frame);
    const chosen = state.selectedId === null || !drawn ? undefined : placesOf(drawn.layout, state.selectedId), at = focus;
    if (chosen || at) inPlot(ctx, frame, () => {
      ctx.save();
      const outlines = marks?.overlays === state.overlays ? marks.outlined : undefined;
      // With separated rows, leave the outer pixel to the comparison outline.
      if (chosen) {
        const outer = outlines?.has(chosen.chunk.barId(chosen.bar)) ? (state.rowPresentation?.thinSegments ? -1 : CHART_MARKS.rangeOutlineWidth) : 0;
        outline(ctx, frame, chosen, selectionColor(outer), CHART_MARKS.rangeOutlineWidth, [], outer);
      }
      if (at) {
        const id = at.chunk.barId(at.bar);
        outline(ctx, frame, { ...at, rows: [at.row] }, () => host.color('focus-ring'), 2, [4, 2],
          outlines?.has(id) ? (id === state.selectedId ? 4 : 2) : 0);
      }
      ctx.restore();
    });
    if (activeLabels()) {
      const high = rowHeight();
      const selected = state.selectedId === null ? undefined : copiesOn(state.layout, state.selectedId);
      const selectedRow = selected && (selected.home ?? nearestRow(selected.copies, frame));
      const active = [pointedRow, at?.row, selectedRow]
        .filter((row): row is number => row !== undefined && Boolean(state.layout.rows[row]?.label) && !state.layout.rows[row]?.heading);
      values.drawActive(ctx, frame, denseRowLabels(frame, high, active, [...drawnHeadings, ...restingNames]), host,
        row => state.layout.rows[row]?.label ?? '', state.rowPresentation?.restingNames && selectedRow);
    }
  }

  function placeAt(x: number, y: number): ChosenPlace | null {
    const at = plotRowAt(x, y);
    if (!at) return null;
    const place = barAtColumn(at.picture, at.column, y);
    const chosenRow = place && at.layout.rows[place.row];
    return place && chosenRow ? { ...place, chosenRow } : null;
  }
  function placesAt(x: number, y: number): ChosenPlace[] {
    const at = plotRowAt(x, y);
    if (!at) return [];
    const places: ChosenPlace[] = [];
    for (const place of barsAtColumn(at.picture, at.column, y)) {
      const chosenRow = at.layout.rows[place.row];
      if (chosenRow) places.push({ ...place, chosenRow });
    }
    return places;
  }
  function hoverAt(x: number, y: number): TimelineHover<TimelineHoverTarget> {
    const place = placeAt(x, y); if (place && drawn) return { text: { kind: 'bar', target: { ...place, revision: drawn.revision } }, ofFrame: 'recheck' };
    if (!drawn) return { text: null, ofFrame: false };
    const { frame, layout, raster } = drawn, { view, dpr, columns, height } = frame;
    const column = plotColumn(x, raster, dpr);
    if (column < 0 || column >= columns || y < 0 || y >= height) return { text: null, ofFrame: false };
    const time = view[0] + (column + 0.5) / columns * (view[1] - view[0]);
    const row = rowAtPixel(y, frame), box = rowBox(frame, row), pixel = Math.floor(y * dpr);
    const empty = emptyTimeAt(drawn.emptyTimes, time, pixel >= box.top && pixel < box.top + box.height ? layout.rows[row]?.id : undefined);
    return { text: empty ? { kind: 'empty', time: empty } : null, ofFrame: empty ? 'recheck' : false };
  }

  function boxVisible() {
    return scroll.isConnected && (typeof scroll.checkVisibility !== 'function' || scroll.checkVisibility());
  }
  function placeOffset(saved = shown.topRowId, part = topPart, high = rowHeight()) {
    const row = saved === null ? 0 : rowNumber(saved) ?? (shown.topRowId === null ? 0 : rowNumber(shown.topRowId) ?? 0);
    return (row + part) * high;
  }
  function topForUndo(saved: string | null | undefined): string | null | undefined {
    if (saved === undefined) return;
    const row = saved === null ? 0 : rowNumber(saved);
    const id = row === undefined ? undefined : state.layout.rows[row]?.id;
    const present = wanted === null ? shown.topRowId : effective().topRowId;
    const top = present === null ? 0 : rowNumber(present);
    if (id !== undefined && row !== top) return saved === null ? null : id;
  }
  /** A folded alias is a place for the top row, but it ends a request for a child. */
  function wantedRow() {
    const row = wanted === null ? undefined : rowNumber(wanted);
    return row !== undefined && state.layout.rows[row]?.id === wanted ? row : undefined;
  }
  function fitRow(offset: number, row: number, high: number, height: number, slack: number, alignTall = false) {
    const top = row * high, aligned = (row + 1) * high - height;
    const nearest = Math.min(Math.max(top, aligned), Math.max(Math.min(top, aligned), offset));
    if (Math.abs(offset - nearest) <= slack) return offset;
    return alignTall && high > height ? top : nearest;
  }
  /** Read the current picture once. A request survives only while its row is in sight. */
  function look(restore = true) {
    const opened = host.openBox(restore);
    if (opened !== undefined) return opened;
    const offset = scroll.scrollTop, high = rowHeight(), top = offset / high, index = Math.floor(top);
    const id = state.layout.rows[index]?.id;
    // A top-of-list request stays at the start until a frame draws a specific row there.
    if (id !== undefined && (offset !== 0 || shown.topRowId !== null)) setTop(id, top - index);
    if (wanted !== null) {
      const row = wantedRow();
      if (row === undefined || fitRow(offset, row, high, plotHeight(state.height), 1) !== offset) wanted = null;
    }
    return offset;
  }
  function fittedOffset(offset: number, high: number, fit: 'top' | 'request' | 'height') {
    const row = fit === 'top' ? undefined : wantedRow(), height = plotHeight(state.height);
    if (row !== undefined) offset = fitRow(offset, row, high, height, fit === 'request' ? 1 : 0, fit === 'request');
    return Math.max(0, offset);
  }
  function boundedOffset(offset: number, high: number, fit: 'top' | 'request') {
    const limit = Math.max(0, state.layout.rows.length * high - plotHeight(state.height));
    return Math.min(limit, fittedOffset(offset, high, fit));
  }
  /** Put back the top row, then make the least move needed for the request. */
  function write(offset = placeOffset(), fit: 'top' | 'request' | 'height' = 'request'): number | null {
    scroll.scrollTop = fittedOffset(offset, rowHeight(), fit);
    return look(false);
  }
  function effective(saved?: TimelineViewState): TimelineViewState {
    const picture = saved ?? shown, high = rowHeight(picture.rowHeight);
    const restoreRow = saved && (saved.topRowId === null || rowNumber(saved.topRowId) !== undefined);
    const top = restoreRow
      ? boundedOffset(placeOffset(picture.topRowId, 0, high), high, 'top')
      : boundedOffset(placeOffset(shown.topRowId, topPart, high), high, 'request');
    return {
      ...picture,
      time: saved ? picture.time && host.inBounds(picture.time) : host.savedTime(),
      topRowId: state.layout.rows[Math.floor(top / high)]?.id ?? null,
    };
  }
  /** Another row height; the row at `y` of the plot stays where it is. */
  function setRowHeight(next: number | 'all', y: number) {
    host.closeTooltip();
    if (next === shown.rowHeight) return;
    const offset = look(), at = ((offset ?? 0) + y) / rowHeight();
    if (offset !== null) wanted = null;
    shown = { ...shown, rowHeight: next };
    host.resize();
    if (offset !== null) write(at * rowHeight() - y, 'top');
    host.moved(); host.schedule();
  }
  function resizeRows(asked: number, y: number) {
    const now = rowHeight(), next = handRowHeight(asked);
    // «All rows» may stand lower than a hand can go: from there a step can only make them higher.
    if (asked < now ? next < now : next > now) setRowHeight(next, y);
    else host.closeTooltip();
  }
  function holdRows() {
    look();
    const { rowHeight: height, topRowId: id } = shown, part = topPart, rows = state.layout.rows;
    return () => {
      setRowHeight(height, 0);
      const offset = look();
      if (id === null) setTop(id, part);
      else sameTop(rows, id, part);
      if (offset !== null) write(undefined, 'top');
    };
  }
  /** What stands now, also before the next frame has drawn it. */
  function read(offset = look()): TimelineViewState {
    const topRowId = shown.topRowId ?? (offset === null ? null : state.layout.rows[0]?.id ?? null);
    return { ...shown, time: host.savedTime(), topRowId };
  }
  /** One whole move of the view that no gesture makes: a button or a call. */
  function move(by: MovedBy, run: () => void, kind: 'move' | 'back' = 'move') {
    view.during(() => {
      // Code can follow a range without ending its drag. A drag of the view gives it back before the new move.
      owner?.cancelHold();
      if (by === 'person') host.dropDrag();
      owner?.begin(kind, by);
      try { run(); } finally { owner?.end(kind); }
    });
  }
  /** Whether that moved anything. */
  function showRange(range: AxisRange): boolean {
    const before = read();
    move('person', () => apply(fitRange(range, state.layout, plotHeight(state.height), rowHeight()), true));
    const after = read();
    return String(before.time) !== String(after.time) || before.rowHeight !== after.rowHeight || before.topRowId !== after.topRowId;
  }
  function apply(next: Partial<TimelineViewState>, exactHeight = false) {
    if (next.rowHeight !== undefined) setRowHeight(exactHeight || next.rowHeight === 'all' ? next.rowHeight : handRowHeight(next.rowHeight), 0);
    if (next.topRowId !== undefined) {
      const offset = look();
      host.closeTooltip(); wanted = null; setTop(next.topRowId, 0);
      if (offset !== null && (next.topRowId === null || rowNumber(next.topRowId) !== undefined)) { write(undefined, 'top'); host.moved(); }
      host.schedule();
    } else if (exactHeight) wanted = null;
    if (next.time === null) host.showAll(); else if (next.time) host.setView(next.time);
  }
  function askForRow(row: number) {
    const offset = look();
    wanted = itemAt(state.layout.rows, row).id;
    if (offset !== null) write(offset);
  }
  /** Moves the time only for a bar with too little in view. */
  function revealPlace({ chunk, bar, row }: BarPlace) {
    const start = itemAt(chunk.start, bar), end = itemAt(chunk.end, bar), [from, to] = host.view();
    askForRow(row);
    const middle = (start + end) / 2, half = (to - from) / 2;
    host.setView(enoughInView(start, end, [from, to]) ? [from, to] : [middle - half, middle + half]);
  }
  /** The copy that needs the least scroll to show the whole row, the upper one of two alike. */
  function nearestRow(bar: BarPlaces, frame?: Pick<TimelineFrame, 'height' | 'scroll'>) {
    const high = rowHeight(), height = frame?.height ?? plotHeight(state.height);
    const top = frame?.scroll ?? look() ?? placeOffset(), bottom = top + height;
    const away = (row: number) => Math.max(0, top - row * high, (row + 1) * high - bottom);
    return bar.rows.reduce((best, next) => away(next) < away(best) || (away(next) === away(best) && next < best) ? next : best);
  }
  function revealBar(id: string, by: MovedBy, step: boolean, rowId?: string) {
    const bar = placesOf(state.layout, id);
    if (!bar?.rows.length) return false;
    const row = rowId === undefined ? undefined : rowNumber(rowId);
    if (rowId !== undefined && (row === undefined || !bar.rows.includes(row) ||
      state.layout.rows[row]?.id !== rowId && !state.hasFoldedCopy?.(bar, rowId))) return false;
    view.during(() => {
      owner?.cancelHold();
      if (by === 'person') host.dropDrag();
      owner?.reveal(by, () => revealPlace({ ...bar, row: row ?? nearestRow(bar) }), step);
    });
    return true;
  }
  let owner: ReturnType<TimelineViewStore['attach']> | undefined;
  let markFrame: TimelineFrame | null = null;
  let markRaster: { columns: number; ratio: number } | undefined;
  let overviewFrame: ReturnType<OverviewDisplay['frame']['read']>;
  let plotDragTime: AxisRange | undefined;
  const frameListeners = new Set<() => void>();
  const frameSource: OverviewDisplay['frame'] = {
    subscribe(changed) { frameListeners.add(changed); return () => { frameListeners.delete(changed); }; },
    read: () => overviewFrame,
  };
  function publishOverviewFrame(time?: AxisRange) {
    const spoken = plotDragTime ?? time;
    if (time && spoken) {
      if (overviewFrame?.time[0] === time[0] && overviewFrame.time[1] === time[1]
        && overviewFrame.spoken[0] === spoken[0] && overviewFrame.spoken[1] === spoken[1]
        && overviewFrame.raster === markRaster) return;
      overviewFrame = { time, spoken, revision: state.data.revision, domain: state.data.domain, leastSpan: state.leastSpan, raster: markRaster };
    } else {
      if (!overviewFrame) return;
      overviewFrame = undefined;
    }
    for (const changed of frameListeners) changed();
  }
  let overviewDisplay: OverviewDisplay | undefined;
  let lastPlotWidth: number | undefined;
  function publishOverviewEnvironment(ratio: number) {
    overviewDisplay = { environment: {
      ratio,
      pixelColor: (colorToken, soft, colorVariable, colorHex) => timelinePalettePixel({ colorToken, soft, colorVariable, colorHex }, host.paletteColor),
      edgePixel: (entry, surface = host.color(TIMELINE_SURFACE)) => {
        const ink = timelineEdgeInk(entry, host.paletteColor, surface);
        return ink === undefined ? undefined : timelinePixel(ink);
      },
    }, view, frame: frameSource };
    state.onOverviewDisplay?.(overviewDisplay);
  }
  function paintMarkFrame(frame: TimelineFrame | null) {
    const next = state.onMarkFrame && state.markPanelShown !== false && frame?.raster?.columns ? frame : null;
    const last = markFrame;
    if (last && (!next || last.view[0] !== next.view[0] || last.view[1] !== next.view[1]
      || last.ratio !== next.ratio || last.raster?.columns !== next.raster?.columns || last.raster?.origin !== next.raster?.origin)) {
      owner?.cancelHold('mark');
    }
    markFrame = next;
    const columns = next?.raster?.columns;
    if (columns !== markRaster?.columns || next?.ratio !== markRaster?.ratio) {
      markRaster = next && columns ? { columns, ratio: next.ratio } : undefined;
      measurePlot();
    }
    state.onMarkFrame?.(next);
  }
  function readPlot() {
    if (!scroll.isConnected || !canvas.isConnected) return null;
    const frame = plotBox?.isConnected ? plotBox.getBoundingClientRect() : null;
    const outer = frame && frame.width > 0 ? frame : scroll.getBoundingClientRect();
    const inner = canvas.getBoundingClientRect();
    if (outer.width <= 0) return null;
    return { boxLeft: outer.left, boxWidth: outer.width, plotLeft: inner.left + host.plotGutter(), plotWidth: host.plotWidth(), ...(markRaster && { raster: markRaster }) };
  }
  function measurePlot() {
    owner?.reportPlot(readPlot());
  }
  function observePlotNote({ publish }: NonNullable<TimelineState['plotNote']>) {
    let inspected: { picture: NonNullable<typeof drawn>; source: TimelinePlotNote; domainEnd: number } | undefined;
    let visible: ShownPlotNote | null = null;
    function clear() {
      inspected = undefined;
      if (visible) publish(null);
      visible = null;
    }
    function inspect(frame: TimelineFrame | null) {
      const source = state.plotNote?.read;
      if (!source || !frame?.canvas || !drawn || frame.plotWidth <= 0 || frame.canvas.lines <= 0 || host.dragging() || view.inputActive || host.moving()) {
        clear();
        return;
      }
      const domainEnd = state.data.domain[1];
      if (inspected?.picture === drawn && inspected.source === source && inspected.domainEnd === domainEnd) return;
      inspected = { picture: drawn, source, domainEnd };
      const { exact, window, frame: strip, emptyTimes, layout: { rows } } = drawn;
      const [from, to] = strip.view, bottom = frame.canvas.lines;
      const bars = exact ? exact.lines.some(({ top, height }, line) => {
        if (height <= 0 || top >= bottom || top + height <= 0) return false;
        const end = (line + 1) * exact.width;
        for (let pixel = line * exact.width; pixel < end; pixel++) if (exact.pixels[pixel]) return true;
        return false;
      }) : window && windowSheets.hasBar(window.windows, strip.columns, bottom);
      const read = !bars && !emptyTimes.some(time => time.to > from && (time.from < to || (time.from === to && to < domainEnd)));
      let picture: ShownPlotNote | null = null;
      if (read) {
        const { first, last } = visibleRows(strip, rows.length);
        const rowIds: string[] = [];
        for (let row = first; row < last; row++) {
          const { top, height } = rowBox(strip, row);
          if (top < bottom && top + height > 0) rowIds.push(itemAt(rows, row).id);
        }
        const note = source({ time: strip.view, rowIds });
        if (note) {
          const topRowId = note.action?.rowId;
          picture = { note, left: frame.gutter, width: frame.plotWidth, height: frame.height,
            ...(topRowId !== undefined && { go: () => {
              if (visible === picture) move('person', () => apply({ topRowId }));
            } }),
          };
        }
      }
      if (picture || visible) publish(picture);
      visible = picture;
    }
    return { inspect, clear };
  }
  const host = createTimelineHost<TimelineHoverTarget, RangeSnapTarget>(elements, {
    gutter: NAME_GUTTER, pixelPlot: true, ground: TIMELINE_SURFACE, gestureOf: (event, part) => state.gestureOf(event, part), leastSpan: () => state.leastSpan,
    right: {
      width: available => rowValuesWidth(available, state.rowValues),
      header: (ctx, frame) => { if (state.rowValues) values.header(ctx, frame, state.rowValues, host, activeLabels()); },
      rows: (ctx, frame) => {
        if (!state.rowValues) return;
        const dense = activeLabels();
        values.draw(ctx, frame, state.rowValues, state.layout.rows, stripFrame(frame), valueLabels ?? [], host,
          { dense, paired: !dense && !!state.rowPresentation?.nameNotes });
      },
      hover: (x, y) => {
        const rowId = values.rowIdAt(x, y);
        return rowId === undefined ? { text: null, ofFrame: false } : { text: { kind: 'value', rowId }, ofFrame: 'recheck' };
      },
    },
    analysis: {
      during: run => view.during(run),
      onRange: range => { state.onRange(range); },
      onRangeSettle: range => { state.onRangeSettle?.(range); },
      rowHeight, resizeRows, holdRows,
      take: (restore, release) => {
        const hold = owner?.take('drag', restore, () => {
          const announced = plotDragTime;
          plotDragTime = undefined;
          release();
          // A cancelled hold restores the plot after release. Announce the next drawn time.
          if (announced && overviewFrame && (announced[0] !== overviewFrame.time[0] || announced[1] !== overviewFrame.time[1])) host.schedule();
        });
        if (hold) plotDragTime = overviewFrame?.time;
        return hold;
      },
      beginWheel: () => owner?.begin('wheel') ?? false,
      endWheel: () => owner?.end('wheel'), endKey: () => owner?.endKey(),
      onViewChange: offset => { owner?.keep(read(offset)); },
      snap: {
        enabled: () => state.rangeSnap === 'bars',
        altFrees: () => state.altFreesSnap,
        point: (clientX, clientY, snap) => snapPoint(clientX, clientY, snap),
        show: (anchor, moving) => {
          snapAnchor = anchor;
          snapMoving = moving;
          if (!anchor && !moving) snapCache = null;
        },
      },
    }, moved: () => { fine = undefined; }, sharpen, warm,
    domain: () => state.data.domain, contentHeight: () => state.layout.rows.length * rowHeight(), boxHeight: () => state.height,
    ticks: ticksFor,
    naturalTicks: () => state.ticks !== undefined,
    restyle: (color, ratio, appearanceChanged) => {
      if (appearanceChanged) publishPaletteColors(color);
      needsSwatches = true;
      colors = null;
      sheets.clear();
      values.restyle();
      if (appearanceChanged) barLabels.restyle();
      if (appearanceChanged || overviewDisplay?.environment.ratio !== ratio) publishOverviewEnvironment(ratio);
    },
    drawHeader, drawRows, drawnNothing: () => {
      paintMarkFrame(null);
      drawn = null; snapCache = null; fine = undefined; windowSheets.clear(); pointedRow = undefined; namedPoint = null; clearGutterName(canvas); values.clear(); publishOverviewFrame();
    }, drawMarks, drawSelection, complete: marked => {
      if (!marked) values.clearActive();
      if (namedPoint) titleAtPointer();
    }, hoverAt, sameHover: sameHoverTarget, externalTooltipText: true, exactHits: () => drawn?.exact !== undefined,
    marked: () => state.overlays.length > 0 || state.selectedId !== null || focus !== null || pointedRow !== undefined || snapAnchor !== null || snapMoving !== null,
    press: (x, y) => {
      const places = placesAt(x, y);
      if (places.length > 1) {
        const box = canvas.getBoundingClientRect();
        host.clearHover(); state.onHover(null);
        state.onChooseBar?.(places, { x: box.left + x, y: box.top + y });
        return;
      }
      focus = null; sayFocus();
      const place = places[0] ?? null;
      chosen = place ? { id: place.chunk.barId(place.bar), row: place.chosenRow } : null;
      state.onSelect(chosen?.id ?? null);
      host.schedule(false);
    },
    hasAxisPress: () => state.onMarkFrame !== undefined && state.markPanelShown !== false,
    axisPress: (time, { view: shownTime, raster, ratio }) => {
      if (state.onMarkFrame && state.markPanelShown !== false && raster) owner?.setMark(roundMark(time, shownTime, markStep(shownTime, { columns: raster.columns, ratio })));
    },
    look, box: { visible: boxVisible, restore: () => write() },
    painted: frame => {
      if (!drawn) return;
      shown = { ...shown, time: host.savedTime(), topRowId: shown.topRowId ?? drawn.layout.rows[0]?.id ?? null };
      paintMarkFrame(frame);
      if (state.onOverviewDisplay) publishOverviewFrame(frame.view);
      owner?.report(shown, frame.view);
    },
    onResize: (width, gutter, raster) => {
      if (width !== lastPlotWidth) owner?.cancelHold('overview');
      lastPlotWidth = width;
      state.onPlotWidth?.(width, gutter, raster?.columns);
      measurePlot();
    },
    onHover: text => { state.onHover(text); },
  }, { mode: false, range: first.range, onSelect: () => {} });
  let plotNote = state.plotNote && observePlotNote(state.plotNote);
  if (plotNote) host.inspectWith(plotNote.inspect);
  let viewTarget: ViewTarget;
  const goBack = () => view.during(() => {
    if (host.dragging() || view.holding) return false;
    const offset = look();
    owner?.keep(read(offset));
    const next = owner?.back();
    if (!next) return false;
    if (next.time === undefined && next.topRowId === undefined && next.rowHeight === undefined) return true;
    move('person', () => {
      const topRowId = topForUndo(next.topRowId);
      if (topRowId === undefined) delete next.topRowId;
      else next.topRowId = topRowId;
      if (offset === null && wanted !== null && next.topRowId === undefined) {
        // Resolve the request before clearing it, so a time-only undo opens on the same row.
        const high = rowHeight(), top = boundedOffset(placeOffset(), high, 'request') / high;
        const row = Math.floor(top);
        setTop(state.layout.rows[row]?.id ?? null, top - row);
      }
      apply(next, true);
    }, 'back');
    return true;
  });
  function attach() {
    viewTarget = {
      apply: (next, by, run) => {
        if (!run) { move(by, () => { apply(next); }); return; }
        view.during(() => {
          if (host.dragging() || !owner?.begin(run, by)) return;
          apply(next);
          owner?.keep(read());
        });
      },
      revealBar,
      showRange,
      goBack, read, effective,
      ...(plotNote && { activityChanged: host.inspectSoon }),
      limits: () => ({ domain: state.data.domain, leastSpan: state.leastSpan }),
      leave: () => {
        const seen = scroll.isConnected ? boxVisible() : host.boxOpen();
        return { part: topPart, wanted: seen ? null : wanted, wasVisible: seen };
      },
      continueOn: copy => {
        handle = view = copy;
        owner = attach();
        owner.reportPlot(readPlot());
        state.onViewChange?.(copy);
        if (overviewDisplay) {
          overviewDisplay = { ...overviewDisplay, view };
          state.onOverviewDisplay?.(overviewDisplay);
        }
      },
    };
    return view.attach(viewTarget, state.data.revision, handle);
  }
  view.during(() => {
    const attachment = attach();
    ({ part: topPart, wanted } = view.place);
    // Replacement may have finished a gesture. Start from what it left, after the revision has been chosen.
    shown = handle.get();
    if (wantedRow() === undefined) wanted = null;
    const undoTop = topForUndo(view.takeUndoTop());
    if (undoTop !== undefined) { wanted = null; setTop(undoTop, 0); }
    host.restart(shown.time);
    owner = attachment;
    owner.settle(read(), readPlot());
  });
  state.onViewChange?.(view);
  const unobserveDock = observeDockPanelGeometry(root, { measure: measurePlot });
  const dockRoot = root.closest('[data-dock-layout]');
  dockRoot?.addEventListener(RESIZE_END, measurePlot);
  window.addEventListener('resize', measurePlot);

  function setTop(id: string | null, part: number) {
    if (id !== shown.topRowId) shown = { ...shown, topRowId: id };
    topPart = part;
  }
  /** The row to put at the top of other rows: the one that was there or the heading it is folded into, else the next of the old ones that is still there. */
  function sameTop(old: TimelineLayout['rows'], topId: string | null, part: number) {
    if (topId === null) return;
    const own = rowNumber(topId);
    if (own !== undefined) { const id = itemAt(state.layout.rows, own).id; setTop(id, id === topId ? part : 0); return; }
    for (let i = old.findIndex(row => row.id === topId); i >= 0 && i < old.length; i++) {
      // Of a heading that is gone with the groups, its rows are next.
      for (const { id } of [itemAt(old, i), ...old[i]?.heading?.rows ?? []]) {
        const row = rowNumber(id);
        if (row !== undefined) { setTop(itemAt(state.layout.rows, row).id, 0); return; }
      }
    }
    setTop(topId, 0);
  }
  function copiesOn(layout: TimelineLayout, id: string, asked = chosen?.id === id ? chosen.row : undefined) {
    const copies = placesOf(layout, id);
    if (!copies?.rows.length) return;
    let home = asked && rowNumber(asked.id, layout);
    if (home === undefined || !copies.rows.includes(home)) {
      home = undefined;
      for (const child of asked?.heading?.rows ?? []) {
        const row = rowNumber(child.id, layout);
        if (row !== undefined && copies.rows.includes(row)) { home = row; break; }
      }
    }
    return { copies, home };
  }
  function activePlace() {
    if (focus) return focus;
    const found = state.selectedId === null ? undefined : copiesOn(state.layout, state.selectedId);
    return found ? { ...found.copies, row: found.home ?? nearestRow(found.copies) } : null;
  }
  function gutterLabelAt(x: number, y: number, frame: StripFrame, raster: PlotRaster) {
    if (x >= raster.origin / frame.dpr - DENSE_NAME_LEADER_WIDTH) return;
    const at = y + frame.scroll;
    return restingNames.find(name => name.top <= at && at < name.bottom);
  }
  function visibleSelectionRow(next: TimelineState, offset: number | null) {
    if (!next.keepSelectedRowOnResize || offset === null || next.selectedId === null || next.selectedId !== state.selectedId ||
        plotHeight(next.height) >= plotHeight(state.height)) return;
    const bar = placesOf(state.layout, next.selectedId);
    if (!bar) return;
    const [from, to] = host.view();
    if (itemAt(bar.chunk.end, bar.bar) <= from || itemAt(bar.chunk.start, bar.bar) >= to) return;
    const height = plotHeight(state.height), high = rowHeight();
    const row = nearestRow(bar, { height, scroll: offset });
    if ((row + 1) * high > offset && row * high < offset + height) return state.layout.rows[row]?.id;
  }
  function publishPaletteColors(color: typeof host.paletteColor) {
    state.onPaletteColors?.(state.paint.palette.map(entry =>
      entry.colorVariable ? color(entry.colorToken, entry.colorVariable) : undefined));
  }
  function update(next: TimelineState) {
    const last = state;
    const rowsChanged = next.layout.rows !== last.layout.rows, heightChanged = plotHeight(next.height) !== plotHeight(last.height);
    const revised = next.data.revision !== last.data.revision;
    const timeBoundsChanged = next.data.domain[0] !== last.data.domain[0] || next.data.domain[1] !== last.data.domain[1] || next.leastSpan !== last.leastSpan;
    if (timeBoundsChanged && !revised) owner?.cancelHold('overview');
    if (last.onMarkFrame && (timeBoundsChanged || !next.onMarkFrame || next.markPanelShown === false)) {
      owner?.cancelHold('mark');
    }
    if (!next.onOverviewDisplay && last.onOverviewDisplay) owner?.cancelHold('overview');
    if (revised) {
      // End the old gesture without recording a step or giving its range to the new query.
      owner?.revise(next.data.revision);
      host.letDragGo();
      // Another query: nothing of the old one stays to be hit, and the place starts again. That is no move of the view to go back over.
      state = next;
      shown = view.initial; topPart = 0; focus = chosen = wanted = null; colors = null;
      rowIndex(state.layout.rows);
      host.restart(shown.time);
    } else {
      let offset = rowsChanged || heightChanged ? look(false) : null;
      const keepRow = heightChanged ? visibleSelectionRow(next, offset) : undefined;
      // Row changes preserve the top at the old box height. The height change then judges that picture.
      state = heightChanged ? { ...next, height: last.height } : next;
      if (rowsChanged) {
        rowIndex(state.layout.rows);
        sameTop(last.layout.rows, shown.topRowId, topPart);
        if (wantedRow() === undefined) wanted = null;
        host.resize();
        if (offset !== null) offset = write(undefined, 'top');
      }
      if (heightChanged) {
        state = next; host.resize();
        if (offset !== null) {
          const row = keepRow === undefined ? undefined : rowNumber(keepRow);
          const bar = row === undefined || next.selectedId === null ? undefined : placesOf(next.layout, next.selectedId);
          if (row !== undefined && bar?.rows.includes(row)) write(fitRow(placeOffset(), row, rowHeight(), plotHeight(next.height), 0), 'top');
          else write(undefined, 'height');
        } else host.schedule();
      }
      if (timeBoundsChanged) { host.setView(); publishOverviewFrame(); }
      if (next.layout !== last.layout) {
        if (focus) {
          const same = copiesOn(next.layout, focus.chunk.barId(focus.bar));
          focus = same ? { ...same.copies, row: same.home ?? nearestRow(same.copies) } : null;
        }
        host.schedule();
      }
      if (next.emptyTimes !== last.emptyTimes || next.nameOf !== last.nameOf) host.schedule();
    }
    if (next.selectedId !== last.selectedId) {
      if (focus && focus.chunk.barId(focus.bar) !== next.selectedId) focus = null;
      if (next.selectedId !== chosen?.id) chosen = null;
    }
    if (next.rowValues !== last.rowValues) {
      named = '';
      if (!next.rowValues) values.clear();
      if (Boolean(next.rowValues) !== Boolean(last.rowValues)) host.resize();
      else if (next.rowValues?.name !== last.rowValues?.name) host.redrawAxis();
      host.schedule();
    }
    if (next.rowValues && next.nameOf !== last.nameOf) values.restyle();
    if (next.rowStretches !== last.rowStretches) host.schedule();
    const labelFontChanged = !!next.barLabels && next.barLabelFont !== last.barLabelFont;
    if (labelFontChanged) barLabels.restyle();
    if (next.barLabels !== last.barLabels || labelFontChanged) host.schedule();
    if (next.rowPresentation !== last.rowPresentation) {
      if (next.rowPresentation?.plotNotes !== last.rowPresentation?.plotNotes) named = '';
      host.schedule();
    }
    if (next.emptyNames.gap !== last.emptyNames.gap) host.schedule();
    if (revised) owner?.settle(read());
    else if (timeBoundsChanged || next.layout !== last.layout || next.height !== last.height) owner?.keep(read());
    if (next.layout !== last.layout || timeBoundsChanged) {
      host.stand(); fine = undefined;
    }
    if (next.paint !== last.paint) { needsSwatches = true; colors = null; host.schedule(); }
    if (next.paint.palette !== last.paint.palette) publishPaletteColors(host.paletteColor);
    if (next.onMarkFrame !== last.onMarkFrame || next.markPanelShown !== last.markPanelShown) {
      if (next.onMarkFrame && next.markPanelShown !== false) host.schedule();
      else {
        paintMarkFrame(null);
        if (overviewFrame) publishOverviewFrame(overviewFrame.time);
      }
    }
    if (next.onOverviewDisplay !== last.onOverviewDisplay) {
      publishOverviewFrame();
      if (overviewDisplay) next.onOverviewDisplay?.(overviewDisplay);
      if (next.onOverviewDisplay) host.schedule();
    }
    if (next.plotNote?.publish !== last.plotNote?.publish) {
      plotNote?.clear();
      plotNote = next.plotNote && observePlotNote(next.plotNote);
      viewTarget.activityChanged = plotNote ? host.inspectSoon : undefined;
      host.inspectWith(plotNote?.inspect);
    } else if (plotNote && (next.plotNote?.read !== last.plotNote?.read || next.data !== last.data)) host.inspectSoon();
    if (next.onPlotWidth !== last.onPlotWidth) next.onPlotWidth?.(host.plotWidth(), host.plotGutter(), host.raster()?.columns);
    if (next.ticks !== last.ticks || next.formatTick !== last.formatTick || next.emptyTimes !== last.emptyTimes || rowsChanged) host.redrawAxis();
    if (next.selectedId !== last.selectedId || next.overlays !== last.overlays) host.schedule(false);
    host.setBrush({ mode: false, range: next.range, onSelect: () => {} });
    // It follows its bar and its row, whose name can be another, and may be gone.
    sayFocus();
  }
  function nameAt(clientX: number, clientY: number) {
    if (!drawn) return null;
    const bounds = canvas.getBoundingClientRect();
    const x = clientX - bounds.left, localY = clientY - bounds.top;
    if (x < 0 || x >= drawn.raster.origin / drawn.frame.dpr || localY < 0 || localY >= drawn.frame.height) return null;
    const offset = look(); if (offset === null) return null;
    const y = localY + offset;
    let low = 0, high = drawn.headings.length;
    while (low < high) { const mid = (low + high) >>> 1; if (itemAt(drawn.headings, mid).bottom <= y) low = mid + 1; else high = mid; }
    const heading = drawn.headings[low];
    if (heading && y >= heading.top && y < heading.bottom) return { name: heading.whole, drawn: drawn.allRows ? undefined : heading.short };
    const dense = activeLabels();
    const resting = dense ? gutterLabelAt(x, localY, drawn.frame, drawn.raster) : undefined;
    const active = dense && x < drawn.raster.origin / drawn.frame.dpr - DENSE_NAME_LEADER_WIDTH ? resting?.row ?? values.activeNameAt(localY) : undefined;
    const row = dense ? active ?? rowAtPixel(localY, drawn.frame)
      : Math.floor(y / drawn.frame.rowHeight);
    const whole = drawn.layout.rows[row]?.label;
    if (dense && whole !== undefined) {
      const value = active !== undefined && !resting ? rowValueText(drawn.rowValues, drawn.layout.rows[row]?.id ?? '') : undefined;
      return { name: [whole, resting?.text, value].filter(Boolean).join(' · ') };
    }
    const id = drawn.layout.rows[row]?.id;
    const note = id === undefined ? undefined : namedNotes?.get(id);
    if (whole !== undefined && note) return { name: `${whole} · ${note}` };
    return whole === undefined ? null : { name: whole, drawn: drawn.allRows ? undefined : drawn.nameOf(row) };
  }
  function titleAtPointer() {
    const hit = namedPoint && nameAt(namedPoint.clientX, namedPoint.clientY);
    showGutterName(canvas, hit?.name, hit?.drawn);
    return hit;
  }
  publishPaletteColors(host.paletteColor);
  return {
    overview: {
      time: host.view,
      wheelAction: (event: WheelEvent) => timeWheelAction(state.gestureOf(event, 'plot')),
      wheel: (time: AxisRange) => view.during(() => {
        if (host.dragging() || !owner?.begin('wheel')) return;
        host.setView(time);
        owner.keep(read());
      }),
      take: (released: () => void) => {
        const before = host.savedTime();
        const write = (time: AxisRange | null) => {
          host.setView(time);
          owner?.keep(read());
        };
        const hold = owner?.take('overview', () => write(before), released);
        if (!hold) return;
        return {
          move: (time: AxisRange) => view.during(() => { if (hold.start()) write(time); }),
          finish: hold.finish,
        };
      },
    },
    update: (next: TimelineState) => view.during(() => update(next)), view: host.view,
    /** Updates and draws at once: every name, tooltip and note the timeline gives is read from its picture, so none may be left of the last state. */
    updateNow(next: TimelineState) {
      view.during(() => update(next)); host.drawNow();
      if (!drawn) forgetNames();
    },
    /** Whether it was made for this view. It goes on with a copy once another timeline takes the view over. */
    madeFor: (other: TimelineView) => other === initialView,
    goBack,
    zoom: (factor: number) => { move('person', () => { host.zoom(factor); }); }, showAll: () => { move('person', host.showAll); },
    showRange,
    showBar: (place: BarPlace | ChosenPlace) => {
      const found = copiesOn(state.layout, place.chunk.barId(place.bar), 'chosenRow' in place ? place.chosenRow : undefined);
      if (!found) return;
      move('person', () => {
        if (rowHeight() < NAME_PITCH) setRowHeight(NAME_PITCH, 0);
        askForRow(found.home ?? nearestRow(found.copies));
        host.setView(fitBar(place, state.leastSpan));
      });
    },
    resizeRows: (steps: number) => { move('person', () => resizeRows(rowHeight() * ROW_STEP ** steps, plotHeight(state.height) / 2)); },
    setRowHeight: (next: number | 'all') => { move('person', () => { setRowHeight(next, 0); }); },
    /** By a key: until `letGo` its repeats are one move. */
    zoomByKey: (factor: number, key: string) => view.during(() => {
      if (host.dragging() || !owner?.begin(`key:${key}`)) return;
      host.zoom(factor); owner.keep(read());
    }),
    resizeRowsByKey: (steps: number, key: string) => view.during(() => {
      if (host.dragging() || !owner?.begin(`key:${key}`)) return;
      resizeRows(rowHeight() * ROW_STEP ** steps, plotHeight(state.height) / 2); owner.keep(read());
    }),
    /** This key, or without one whatever is held. */
    letGo: (key?: string) => owner?.endKey(key),
    /** Notes the place while the page still has the box: a scroll just before may never get its frame. */
    notePlace: () => view.during(() => {
      const offset = look(false);
      host.closeTooltip();
      owner?.keep(read(offset));
    }),
    /** The keyboard's place after a key, brought into sight. */
    moveFocus: (key: FocusKey) => view.during(() => {
      if (host.dragging() || view.holding) return;
      owner?.end();
      const prev = focus;
      const top = look() ?? placeOffset();
      const from = activePlace();
      focus = from ? stepFocus(state.layout, from, key, state.rowKey) : firstFocus(state.layout, Math.floor(top / rowHeight()), { view: host.view() });
      if (focus) {
        if (!prev || prev.chunk !== focus.chunk || prev.bar !== focus.bar || prev.row !== focus.row) chosen = { id: focus.chunk.barId(focus.bar), row: itemAt(state.layout.rows, focus.row) };
        revealPlace(focus);
        owner?.keep(read());
        host.schedule(false);
      }
      sayFocus();
    }),
    focus: () => focus,
    activePlace,
    clearFocus() { if (focus) { focus = null; host.schedule(false); sayFocus(); } },
    /** The bar under a place of the page, and the place of the page a bar is at. */
    barAtPoint(clientX: number, clientY: number) { const box = canvas.getBoundingClientRect(); return placeAt(clientX - box.left, clientY - box.top); },
    barsAtPoint(clientX: number, clientY: number) { const box = canvas.getBoundingClientRect(); return placesAt(clientX - box.left, clientY - box.top); },
    choosePlace(place: TimelineBarPlace) {
      focus = null; sayFocus();
      chosen = { id: place.chunk.barId(place.bar), row: place.chosenRow };
      state.onSelect(chosen.id);
      host.schedule(false);
    },
    pointOf(place: BarPlace) {
      if (!drawn) return null;
      const frame = drawn;
      const id = place.chunk.barId(place.bar);
      const { layout, frame: strip, exact, window } = frame;
      const at = copiesOn(layout, id); if (!at) return null;
      const { copies, home } = at;
      const rect = canvas.getBoundingClientRect();
      const client = (column: number, y: number) => ({ x: rect.left + columnCentre(column, frame.raster, strip.dpr), y: rect.top + y });
      // Where no copy owns a pixel: on the first copy in sight.
      let fallback: ReturnType<typeof client> | null = null;
      function pixelOn(row: number) {
        const top = row * strip.rowHeight - strip.scroll;
        if (top + strip.rowHeight <= 0 || top >= strip.height) return null;
        const picture = exact ?? window?.row(row);
        const on = { ...copies, row };
        const bar = barBox(layout, strip, on);
        let origin: { x: number; y: number } | undefined;
        if (bar) {
          const left = Math.max(0, bar.x), right = Math.min(strip.columns / strip.dpr, bar.x + bar.width);
          const top = Math.max(0, bar.y), bottom = Math.min(strip.height, bar.y + bar.height);
          if (left < right && top < bottom) {
            const x = right - left > 4 ? left + 4 : (left + right) / 2, y = (top + bottom) / 2;
            const preferred = { x: rect.left + frame.raster.origin / strip.dpr + x, y: rect.top + y };
            // The preferred anchor can land on an edge after translation into client coordinates.
            const shownY = preferred.y - rect.top;
            const hit = picture && barAtColumn(picture, plotColumn(preferred.x - rect.left, frame.raster, strip.dpr), shownY);
            if (hit?.row === on.row && hit.chunk.barId(hit.bar) === id) return preferred;
            fallback ??= preferred;
            origin = { x: x * strip.dpr, y: shownY };
          }
        }
        if (!origin) {
          const [from, to] = strip.view, start = itemAt(on.chunk.start, on.bar);
          origin = {
            x: Math.max(0, Math.min(strip.columns, (start - from) / (to - from) * strip.columns)),
            y: (Math.max(0, top) + Math.min(strip.height, top + strip.rowHeight)) / 2,
          };
        }
        const owned = picture && nearestOwnedPoint(picture, on, origin.x, origin.y);
        return owned ? client(owned.x, owned.y) : null;
      }
      const first = home === undefined ? null : pixelOn(home);
      if (first) return first;
      for (const row of copies.rows) {
        if (row === home) continue;
        const point = pixelOn(row);
        if (point) return point;
      }
      return fallback;
    },
    pointRow(clientX: number, clientY: number) {
      if (!drawn || !activeLabels() || host.dragging()) return;
      const bounds = canvas.getBoundingClientRect(), x = clientX - bounds.left, y = clientY - bounds.top;
      if (y < 0 || y >= drawn.frame.height) return;
      const row = x < drawn.raster.origin / drawn.frame.dpr - DENSE_NAME_LEADER_WIDTH ? gutterLabelAt(x, y, drawn.frame, drawn.raster)?.row ?? values.activeNameAt(y) ?? rowAtPixel(y, drawn.frame)
        : rowAtPixel(y, drawn.frame);
      if (row !== pointedRow) { pointedRow = row; host.schedule(false); }
    },
    clearPointedRow() {
      namedPoint = null;
      if (pointedRow !== undefined) {
        pointedRow = undefined;
        values.clearActive();
        host.schedule(false);
      }
    },
    /** The name of the row under the pointer; the title keeps to it while the rows change under a pointer at rest. */
    pointName(clientX: number, clientY: number) {
      namedPoint = { clientX, clientY };
      const hit = titleAtPointer();
      if (!hit) namedPoint = null;
      return hit;
    },
    mark: {
      read: () => view.mark,
      cancel: () => owner?.cancelHold('mark'),
      take: (release: () => void) => owner?.takeMark(release),
      set: (time: number | null) => owner?.setMark(time),
    },
    clearHover: host.clearHover, syncTooltip: host.setTooltipText, dragging: () => host.dragging() || view.holding,
    dropDrag: () => view.during(() => { owner?.cancelHold(); host.dropDrag(); }),
    /** Ends a drag that picks a range, without a word. */
    letRangeGo: () => view.during(host.letRangeGo),
    destroy() {
      plotNote?.clear();
      unobserveDock?.(); dockRoot?.removeEventListener(RESIZE_END, measurePlot); window.removeEventListener('resize', measurePlot);
      // The view belongs to nobody before the outgoing move is told, so that a listener can write to it.
      owner?.detach();
      focus = chosen = null; drawnHeadings = []; namedPoint = null; clearGutterName(canvas); sayFocus(); host.destroy(); moving.clear(); windowSheets.clear(); drawn = null; snapCache = null; past = fine = undefined; dropHeadings(() => false); headingLayer.remove(); for (const label of labels) label.remove();
    },
  };
}

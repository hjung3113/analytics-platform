import type { ThemeColorToken } from '@ap/ui/theme';
import { observeDockPanelGeometry, RESIZE_END } from '../../dock/panelGeometry';
import { itemAt } from '../../itemAt';
import { reportChartUnavailable } from '../ChartUnavailable';
import { CHART_MARKS, strokeTimelineRect, timelineRowInset } from '../chartMarks';
import { HEADER_HEIGHT } from '../laneTimelineGeometry';
import { timeWheelAction } from '../input/chartActions';
import { drawOverlays, resolveOverlays, type OverlayBox, type ResolvedOverlays, type ValidOverlay } from '../laneTimelineOverlays';
import type { AxisRange } from '../useRangeBrush';
import { firstFocus, stepFocus, type FocusKey } from './timelineFocus';
import type { GroupHeading } from './timelineFold';
import type { GestureOf } from './timelineGestures';
import { fitBar, fitRange, NAME_PAIR_HEIGHT, NAME_PITCH } from './timelineFit';
import { createTimelineHost, inPlot, plotHeight, ROW_STEP, timelineX, type TimelineElements, type TimelineFrame, type TimelineHover } from './timelineHost';
import { findBars, placesOf, type BarPlaces, type TimelineLayout } from './timelineLayout';
import { barAt, barBox, drawStrip, enoughInView, nearestOwnedPoint, rowBox, stretchBandHeight, winningPixel, type BarPlace, type RowStretches, type Strip, type StripFrame } from './timelineStrip';
import { emptyTimeAt, placeNames, type Cover, type EmptyTime } from './timelineTimes';
import { namedTicks, timelineTicks, type NamedTicks } from './timelineTicks';
import { createRowValueColumn, DENSE_NAME_LEADER_WIDTH, denseRowLabels, rowAtPixel, rowValueText, rowValuesWidth, type RowValues } from './timelineRowValues';
import { drawRowStretches } from './timelineRowStretches';
import { timelineBarLabelPainter } from './timelineBarLabels';
import { TIMELINE_SURFACE as GROUND, timelinePalettePixel } from './timelinePalette';
import type { TimelineData, TimelinePaint } from '../timelineTypes';
import { DEFAULT_ROW, handRowHeight, LEAST_HAND_ROW, LEAST_ROW, type MovedBy, type TimelineViewState, type TimelineViewStore } from './timelineView';

export type OverviewEnvironment = {
  ratio: number;
  pixelColor: (token: ThemeColorToken, soft?: boolean) => number;
};

export type OverviewDisplay = {
  environment: OverviewEnvironment;
  view: TimelineViewStore;
  frame: {
    subscribe: (changed: () => void) => () => void;
    read: () => { time: AxisRange; spoken: AxisRange; revision: TimelineData['revision']; domain: AxisRange; leastSpan: number | undefined } | undefined;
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

/** Two names this close, in px, do not touch: row heights are not whole numbers. */
const SLACK = 0.01;
/** Height of the fold button (`size-6`), centered inside taller heading rows. */
const BUTTON_SIZE = 24;
/** The chevrons of a table's group heading (lucide), drawn by hand as the headings are outside React. */
const CHEVRON = { folded: 'm9 18 6-6-6-6', open: 'm6 9 6 6 6-6' };
// eslint-disable-next-line shadcn/no-raw-colors -- Canvas resolves scoped theme tokens by name.
const ROW_INK = { guide: 'border-subtle', note: 'text-secondary' } satisfies Record<string, ThemeColorToken>;

/** What the timeline reads from React; `update()` takes the same on every render. */
export type TimelineState = {
  data: TimelineData; layout: TimelineLayout; paint: TimelinePaint;
  /** The name of a row as it fits the gutter; another function when the names are fitted anew. */
  nameOf: (row: number) => string;
  /** The numbers of the rows that head a group, and what they say beside its name. */
  headings: readonly number[]; headingTexts: (heading: GroupHeading) => { count: string; toggle: string }; onFold: (groupId: string) => void;
  selectedId: string | null; range: AxisRange | null; overlays: readonly ValidOverlay[]; height: number | undefined; leastSpan: number | undefined;
  /** In the order they are drawn. */ emptyTimes: readonly EmptyTime[]; emptyNames: Readonly<Record<EmptyTime['kind'], string>>;
  describe: (place: BarPlace) => string; formatTick: ((time: number) => string) | undefined; describeTimes: (from: number, to: number) => string;
  rowValues?: RowValues; rowStretches?: RowStretches; rowKey?: (id: string) => string | undefined;
  barLabels?: readonly (string | undefined)[]; barLabelFont?: number;
  rowPresentation?: {
    /** Only these names rest in the gutter. Otherwise the row's own name is shown at the active rows. */
    restingNames?: ReadonlyMap<string, string>;
    /** A second line above a row's name when it is tall enough. */
    nameNotes?: ReadonlyMap<string, string>;
    plotNotes?: ReadonlyMap<string, string>;
    tickLines?: boolean;
    thinSegments?: boolean;
    selectedOutline?: ThemeColorToken;
  };
  ticks?: NamedTicks; formatTimes?: (from: number, to: number) => string;
  gestureOf: GestureOf;
  /** What a screen reader says of the keyboard's place, empty without one. */ onFocus: (text: string) => void;
  onSelect: (id: string | null) => void; onRange: (range: AxisRange | null) => void; onHover: (text: string | null) => void;
  onPlotWidth?: (width: number) => void;
  onOverviewDisplay?: (display: OverviewDisplay) => void;
  onViewChange?: (view: TimelineViewStore) => void;
  onUnavailable?: () => void;
};

/** The canvas side of `Timeline`: draws the four layers on the shared host and keeps the view in its store. Created once per mount. */
export function createTimelineRenderer(elements: TimelineElements, first: TimelineState, initialView: TimelineViewStore) {
  let view = initialView;
  let state = first; const { root, scroll, spacer, canvas } = elements;
  let shown: TimelineViewState = view.revision === null || view.revision === first.data.revision ? view.get() : view.initial;
  /** How far, in rows, the top of the view stands under the top of its row. */
  let topPart = 0, wanted: string | null = null;
  let focus: BarPlace | null = null;
  type ChosenRow = TimelineLayout['rows'][number];
  type ChosenPlace = BarPlace & { chosenRow: ChosenRow };
  /** The row chosen by a press or key, including the children of a heading that may open. */
  let chosen: { id: string; row: ChosenRow } | null = null;
  let said = '';
  function sayFocus() { const text = focus ? state.describe(focus) : ''; if (text !== said) { said = text; state.onFocus(text); } }
  /** What the frame on screen was drawn from: hits, texts and heading boxes read it. */
  type DrawnHeading = { id: string; top: number; bottom: number; whole: string; short: string };
  let drawn: {
    strip: Strip; frame: TimelineFrame;
    describe: TimelineState['describe']; emptyTimes: TimelineState['emptyTimes']; emptyNames: TimelineState['emptyNames']; describeTimes: TimelineState['describeTimes'];
    formatTimes: TimelineState['formatTimes']; rowValues: TimelineState['rowValues'];
    nameOf: TimelineState['nameOf']; allRows: boolean; headings: readonly DrawnHeading[];
  } | null = null;
  let drawnHeadings: DrawnHeading[] = [];
  let restingNames: { row: number; text: string; top: number; bottom: number }[] = [];
  const values = createRowValueColumn();
  let valueLabels: { row: number; top: number }[] | undefined;
  let pointedRow: number | undefined;
  const activeLabels = () => state.rowPresentation?.restingNames !== undefined;
  const ticksFor = (time: AxisRange, width: number) => state.ticks
    ? namedTicks(state.ticks(time, width), time) : timelineTicks(time, width, state.formatTick);

  function rowHeight(height = shown.rowHeight) {
    if (height !== 'all') return height;
    return Math.max(LEAST_ROW, Math.min(DEFAULT_ROW, plotHeight(state.height) / Math.max(1, state.layout.rows.length)));
  }
  const stripFrame = ({ view: time, plotWidth, height, scroll: top, ratio }: TimelineFrame): StripFrame => ({
    view: time, width: plotWidth, height, scroll: top, rowHeight: rowHeight(), dpr: ratio, rowStretches: state.rowStretches,
  });

  // The bars as pixel lines on a sheet that is stretched to the rows. An opaque sheet takes the browser less time, so only
  // the times with a mark under the bars are drawn from one that can be seen through.
  type Sheet = { canvas: HTMLCanvasElement; context: CanvasRenderingContext2D | null; image: ImageData | null };
  const newSheet = (alpha: boolean): Sheet => { const on = document.createElement('canvas'); return { canvas: on, context: on.getContext('2d', { alpha }), image: null }; };
  const opaque = newSheet(false); let clear: Sheet | null = null;
  let past: Strip | undefined;
  /** The sharp strip in the making while a coarse one is on screen. */
  let fine: Strip | undefined;
  function sharpen(frame: TimelineFrame) {
    const until = performance.now() + SHARPEN_MS;
    fine = drawStrip(state.layout, state.paint, stripFrame(frame), fine, () => performance.now() >= until); return fine.whole;
  }
  /** Pixel values by strip value, 0 being empty; read again after a theme or palette change. */
  let colors: { bars: Uint32Array; ground: number } | null = null;
  const barLabels = timelineBarLabelPainter();
  function pixelColors() {
    colors ??= {
      bars: Uint32Array.from([0, ...state.paint.palette.map(entry => timelinePalettePixel(entry, host.color))]),
      ground: timelinePalettePixel({ colorToken: GROUND }, host.color),
    };
    return colors;
  }
  /** Stretches the px [from, to) of the strip to the rows; `empty` is the pixel where there is no bar. */
  function stretch(ctx: CanvasRenderingContext2D, frame: TimelineFrame, strip: Strip, sheet: Sheet, empty: number, from: number, to: number) {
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
    const left = Math.round(frame.gutter * frame.ratio) + from;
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
  function patternSheet(pattern: 'lines' | 'dots', { width, height, ratio }: TimelineFrame) {
    const wide = Math.round(width * ratio), high = Math.round(height * ratio), kept = sheets.get(pattern);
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
    const x = timelineX(frame), { gutter, plotWidth } = frame;
    for (const { kind, from, to, rowIds } of state.emptyTimes) {
      if (kind !== 'gap' || !rowIds || rowIds.some(id => rowNumber(id) !== undefined)) continue;
      const left = Math.max(gutter, x(from)), right = Math.min(gutter + plotWidth, x(to));
      if (right > left) {
        const width = Math.max(1, right - left);
        fillWith('lines', ctx, { ...frame, height: HEADER_HEIGHT }, Math.min(left, gutter + plotWidth - width), HEADER_HEIGHT - 4, width, 4);
      }
    }
  }
  /** Times without bars. The three differ without their colours and at any width: dots while loading, a dashed frame when it could not be read, slanted lines where there is no data. */
  function drawGround(ctx: CanvasRenderingContext2D, frame: TimelineFrame, rows: StripFrame) {
    const x = timelineX(frame), { gutter, plotWidth, height, ratio } = frame, covers: Cover[] = [], under: { left: number; right: number }[] = [];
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
      const left = Math.max(gutter, x(from)), right = Math.min(gutter + plotWidth, x(to)), width = right - left; if (width <= 0) continue;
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
      const places = placeNames(covers, gutter, gutter + plotWidth, 2 * WORDS.side); if (!places.length) return;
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
  function drawRows(ctx: CanvasRenderingContext2D, frame: TimelineFrame) {
    const last = drawn;
    let ground: number;
    try {
      ground = pixelColors().ground;
    } catch (cause) {
      drawn = null;
      publishOverviewFrame();
      reportChartUnavailable(cause);
      state.onUnavailable?.();
      return false;
    }
    const strip = past = drawStrip(state.layout, state.paint, stripFrame(frame), fine?.frame.dpr === frame.ratio ? fine : past), { width } = strip; fine = undefined;
    if (state.rowPresentation?.tickLines) {
      const x = timelineX(frame);
      ctx.fillStyle = host.color(ROW_INK.guide);
      for (const { time } of ticksFor(frame.view, frame.plotWidth)) {
        const left = Math.round(x(time) * frame.ratio) / frame.ratio;
        ctx.fillRect(left, 0, 1 / frame.ratio, frame.height);
      }
      stretch(ctx, frame, strip, clear ??= newSheet(true), 0, 0, width);
    } else stretch(ctx, frame, strip, opaque, ground, 0, width);
    drawGroups(ctx, frame);
    const { write, under } = drawGround(ctx, frame, strip.frame);
    // Marks of single rows can stand at the same time, which is drawn once.
    let done = 0;
    for (const { left, right } of under.sort((a, b) => a.left - b.left)) {
      const from = Math.max(done, Math.floor((left - frame.gutter) * frame.ratio)), to = Math.min(width, Math.ceil((right - frame.gutter) * frame.ratio));
      stretch(ctx, frame, strip, clear ??= newSheet(true), 0, from, to); done = Math.max(done, to);
    }
    if (state.barLabels) {
      barLabels.draw(ctx, strip, state.barLabels, Math.round(frame.gutter * frame.ratio), pixelColors().bars, host.font(), host.color);
    }
    write();
    const band = stretchBandHeight(strip.frame.rowHeight);
    if (band && state.rowStretches?.size) {
      /* eslint-disable shadcn/no-raw-colors -- Canvas resolves theme tokens by name. */
      drawRowStretches(ctx, frame, strip.frame.rowHeight, band, state.rowStretches, host.font(), host.color('text-secondary'), host.color('border-strong'));
      /* eslint-enable shadcn/no-raw-colors */
    }
    // After the texts: they make the browser work out the styles of the page there and then, also those of names written before them.
    drawNames(frame);
    const notes = state.rowPresentation?.plotNotes;
    if (notes?.size) {
      ctx.font = host.font(); ctx.textBaseline = 'middle';
      ctx.fillStyle = host.color(ROW_INK.note);
      for (const { id, top } of drawnHeadings) {
        const text = notes.get(id);
        if (text && ctx.measureText(text).width <= frame.plotWidth - 16) ctx.fillText(text, frame.gutter + 8, top - frame.scroll + Math.max(NAME_PITCH, rowHeight()) / 2);
      }
    }
    if (last && (last.strip.layout.rows !== strip.layout.rows || last.strip.frame.rowHeight !== strip.frame.rowHeight
      || last.frame.scroll !== frame.scroll || last.frame.plotWidth !== frame.plotWidth || last.frame.height !== frame.height
      || last.frame.view[0] !== frame.view[0] || last.frame.view[1] !== frame.view[1])) pointedRow = undefined;
    drawn = {
      strip, frame,
      describe: state.describe, emptyTimes: state.emptyTimes, emptyNames: state.emptyNames, describeTimes: state.describeTimes,
      formatTimes: state.formatTimes, rowValues: state.rowValues,
      nameOf: state.nameOf, allRows: shown.rowHeight === 'all', headings: drawnHeadings,
    };
    return last !== null && (last.strip.layout !== strip.layout || last.strip.paint !== strip.paint
      || last.strip.frame.rowHeight !== strip.frame.rowHeight || last.strip.frame.dpr !== strip.frame.dpr || last.emptyTimes !== drawn.emptyTimes
      || last.strip.frame.rowStretches !== strip.frame.rowStretches
      || last.emptyNames.gap !== drawn.emptyNames.gap || last.formatTimes !== drawn.formatTimes || last.rowValues !== drawn.rowValues);
  }

  /** A line over the first row of each group, while the rows are high enough to spare it. */
  function drawGroups(ctx: CanvasRenderingContext2D, { scroll: top, height, gutter, plotWidth, ratio }: TimelineFrame) {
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
    label.className = 'absolute left-0 flex items-center gap-1 px-2 font-medium text-text-primary'; label.style.width = `${NAME_GUTTER}px`;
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
  function drawHeadings(places: readonly { row: number; top: number }[], size: number) {
    if (!places.length && !headingLabels.size) { drawnHeadings = []; return; }
    const found = places.flatMap(({ row, top }) => {
      const heading = state.layout.rows[row]?.heading;
      return heading ? [{ row, top, heading, whole: state.layout.rows[row]?.label ?? '', short: state.nameOf(row) }] : [];
    });
    drawnHeadings = found.map(({ top, heading, whole, short }) => ({ top, bottom: top + size, id: `group:${heading.groupId}`, whole, short }));
    const inSight = new Set(found.map(({ heading }) => heading.groupId));
    dropHeadings(groupId => inSight.has(groupId));
    if (!headingLayer.isConnected) spacer.prepend(headingLayer);
    let next: HTMLElement | null = null;
    // From the last to the first, so that Tab goes down the rows and a label already in its place is not moved.
    for (const { top, heading, whole, short } of found.reverse()) {
      let own = headingLabels.get(heading.groupId); if (!own) headingLabels.set(heading.groupId, own = newHeading(heading.groupId));
      const { label, button, chevron, name, count } = own, texts = state.headingTexts(heading), mark = JSON.stringify([top, size, heading.folded, whole, short, texts]);
      if (own.written !== mark) {
        own.written = mark; writeName(name, whole, short); count.textContent = texts.count; button.setAttribute('aria-label', texts.toggle); button.setAttribute('aria-expanded', String(!heading.folded));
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
  function drawNames({ scroll: top, height, width, gutter, plotWidth }: TimelineFrame) {
    const quiet = state.rowPresentation?.restingNames, notes = state.rowPresentation?.nameNotes;
    const high = rowHeight(), every = quiet ? 1 : Math.max(1, Math.ceil(NAME_PITCH / high)), size = Math.max(high, NAME_PITCH), from = Math.floor(top / high / every) * every;
    // A name on rows lower than itself starts at its row; the last ones have no room under them.
    const { length } = state.layout.rows, to = Math.min(length, Math.ceil((top + height) / high), size > high ? Math.floor(length - size / high) + 1 : length);
    const grouped = state.headings.length > 0;
    const allPlaces = grouped ? placeHeadings(high, size) : [];
    const [hStart, hEnd] = grouped ? visibleHeadingRange(allPlaces, size, top, height) : [0, 0];
    const showValues = width > gutter + plotWidth;
    const key = `${high}|${from}|${to}${grouped ? `|${hStart}|${hEnd}` : ''}`;
    if (key === named && namedBy === state.nameOf && restingBy === quiet && namedNotes === notes && showValues === Boolean(valueLabels)) return;
    named = key; namedBy = state.nameOf; restingBy = quiet; namedNotes = notes;
    const visibleHeadings = grouped ? allPlaces.slice(hStart, hEnd) : [];
    valueLabels = showValues ? [...visibleHeadings] : undefined;
    drawHeadings(visibleHeadings, size);
    restingNames = [];
    const nearHeadings = grouped ? allPlaces.slice(Math.max(0, hStart - 1), Math.min(allPlaces.length, hEnd + 1)) : [];
    const count = Math.max(0, Math.ceil((to - from) / every));
    while (labels.length < count) { const label = document.createElement('div'); label.className = 'absolute left-0 truncate px-2 text-text-secondary'; label.style.width = `${NAME_GUTTER}px`; spacer.append(label); labels.push(label); written.push(''); }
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
      label.hidden = false; if (written[at] === mark) continue;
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
    for (const [at, label] of labels.entries()) if (!used.has(at)) label.hidden = true;
  }

  const boxesOf = ({ chunk, bar, rows }: BarPlaces, frame: TimelineFrame): OverlayBox[] => rows.flatMap(row => {
    const box = barBox(state.layout, stripFrame(frame), { chunk, bar, row }); if (!box) return [];
    const wide = Math.max(0, LEAST_MARK - box.width), high = Math.max(0, LEAST_MARK - box.height);
    return [{ x: frame.gutter + box.x - wide / 2, y: box.y - high / 2, width: box.width + wide, height: box.height + high }];
  });
  let marks: { overlays: readonly ValidOverlay[]; layout: TimelineLayout; resolved: ResolvedOverlays<BarPlaces>; outlined: ReadonlySet<string> } | null = null;
  function drawMarks(ctx: CanvasRenderingContext2D, frame: TimelineFrame) {
    const { overlays, layout } = state; if (!overlays.length) return;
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
  function outline(ctx: CanvasRenderingContext2D, frame: TimelineFrame, bar: BarPlaces, token: ThemeColorToken, width: number, dash: number[], outer: number) {
    ctx.strokeStyle = host.color(token); ctx.lineWidth = width; ctx.setLineDash(dash);
    for (const box of boxesOf(bar, frame)) strokeTimelineRect(ctx, box.x, box.y, box.width, box.height, width / 2 - outer);
  }
  function drawSelection(ctx: CanvasRenderingContext2D, frame: TimelineFrame) {
    const chosen = state.selectedId === null ? undefined : placesOf(state.layout, state.selectedId), at = focus;
    if (chosen || at) inPlot(ctx, frame, () => {
      ctx.save();
      const outlines = marks?.overlays === state.overlays ? marks.outlined : undefined;
      // With separated rows, leave the outer pixel to the comparison outline.
      if (chosen) outline(ctx, frame, chosen, state.rowPresentation?.selectedOutline ?? 'chart-selection-outline', CHART_MARKS.rangeOutlineWidth, [],
        outlines?.has(chosen.chunk.barId(chosen.bar)) ? (state.rowPresentation?.thinSegments ? -1 : CHART_MARKS.rangeOutlineWidth) : 0);
      if (at) {
        const id = at.chunk.barId(at.bar);
        outline(ctx, frame, { ...at, rows: [at.row] }, 'focus-ring', 2, [4, 2],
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
    if (!drawn || x < NAME_GUTTER) return null;
    const place = barAt(drawn.strip, x - NAME_GUTTER, y);
    const chosenRow = place && drawn.strip.layout.rows[place.row];
    return place && chosenRow ? { ...place, chosenRow } : null;
  }
  function hoverAt(x: number, y: number): TimelineHover {
    const place = placeAt(x, y); if (place && drawn) return { text: drawn.describe(place), ofFrame: 'recheck' };
    if (!drawn || x < NAME_GUTTER) return { text: null, ofFrame: false };
    const { frame, layout } = drawn.strip;
    const { view, width, dpr, rowHeight } = frame;
    const time = view[0] + (x - NAME_GUTTER) / width * (view[1] - view[0]);
    const row = rowAtPixel(y, drawn.frame, rowHeight), box = rowBox(frame, row);
    const pixel = Math.floor(y * dpr);
    const empty = emptyTimeAt(drawn.emptyTimes, time, pixel >= box.top && pixel < box.top + box.height ? layout.rows[row]?.id : undefined);
    return { text: empty ? [drawn.emptyNames[empty.kind], drawn.describeTimes(empty.from, empty.to)].filter(Boolean).join(' · ') : null, ofFrame: empty ? 'recheck' : false };
  }

  function boxVisible() {
    return scroll.isConnected && (typeof scroll.checkVisibility !== 'function' || scroll.checkVisibility());
  }
  function placeOffset(saved = shown.topRowId, part = topPart, high = rowHeight()) {
    const row = saved === null ? 0 : rowNumber(saved) ?? (shown.topRowId === null ? 0 : rowNumber(shown.topRowId) ?? 0);
    return (row + part) * high;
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
    host.schedule();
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
  function apply(next: Partial<TimelineViewState>, exactHeight = false) {
    if (next.rowHeight !== undefined) setRowHeight(exactHeight || next.rowHeight === 'all' ? next.rowHeight : handRowHeight(next.rowHeight), 0);
    if (next.topRowId !== undefined) {
      const offset = look();
      host.closeTooltip(); wanted = null; setTop(next.topRowId, 0);
      if (offset !== null && (next.topRowId === null || rowNumber(next.topRowId) !== undefined)) write(undefined, 'top');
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
  function nearestRow(bar: BarPlaces, frame?: TimelineFrame) {
    const high = rowHeight(), height = frame?.height ?? plotHeight(state.height);
    const top = frame?.scroll ?? look() ?? placeOffset(), bottom = top + height;
    const away = (row: number) => Math.max(0, top - row * high, (row + 1) * high - bottom);
    return bar.rows.reduce((best, next) => away(next) < away(best) || (away(next) === away(best) && next < best) ? next : best);
  }
  function revealBar(id: string, by: MovedBy) {
    const bar = placesOf(state.layout, id);
    if (!bar?.rows.length) return false;
    view.during(() => {
      owner?.cancelHold();
      if (by === 'person') host.dropDrag();
      owner?.reveal(by, () => revealPlace({ ...bar, row: nearestRow(bar) }));
    });
    return true;
  }
  let owner: ReturnType<TimelineViewStore['attach']> | undefined;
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
        && overviewFrame.spoken[0] === spoken[0] && overviewFrame.spoken[1] === spoken[1]) return;
      overviewFrame = { time, spoken, revision: state.data.revision, domain: state.data.domain, leastSpan: state.leastSpan };
    } else {
      if (!overviewFrame) return;
      overviewFrame = undefined;
    }
    for (const changed of frameListeners) changed();
  }
  let overviewDisplay: OverviewDisplay | undefined;
  let lastPlotWidth: number | undefined;
  function publishOverviewEnvironment(color: (token: ThemeColorToken) => string, ratio: number) {
    overviewDisplay = { environment: { ratio, pixelColor: (colorToken, soft) => timelinePalettePixel({ colorToken, soft }, color) }, view: initialView, frame: frameSource };
    state.onOverviewDisplay?.(overviewDisplay);
  }
  function readPlot() {
    if (!scroll.isConnected || !canvas.isConnected) return null;
    const outer = scroll.getBoundingClientRect();
    const inner = canvas.getBoundingClientRect();
    if (outer.width <= 0) return null;
    return { boxLeft: outer.left, boxWidth: outer.width, plotLeft: inner.left + NAME_GUTTER, plotWidth: host.plotWidth() };
  }
  function measurePlot() {
    owner?.reportPlot(readPlot());
  }
  const host = createTimelineHost(elements, {
    gutter: NAME_GUTTER, ground: GROUND, gestureOf: (event, part) => state.gestureOf(event, part), leastSpan: () => state.leastSpan,
    right: {
      width: available => rowValuesWidth(available, state.rowValues),
      header: (ctx, frame) => { if (state.rowValues) values.header(ctx, frame, state.rowValues, host, activeLabels()); },
      rows: (ctx, frame) => {
        if (!state.rowValues) return;
        const dense = activeLabels();
        values.draw(ctx, frame, state.rowValues, state.layout.rows, stripFrame(frame), valueLabels ?? [], host,
          { dense, paired: !dense && !!state.rowPresentation?.nameNotes });
      },
      hover: values.hover,
    },
    analysis: {
      during: run => view.during(run),
      onRange: range => { state.onRange(range); }, rowHeight, resizeRows, holdRows,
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
    }, coarse: () => rowHeight() < LEAST_HAND_ROW, sharpen,
    domain: () => state.data.domain, contentHeight: () => state.layout.rows.length * rowHeight(), boxHeight: () => state.height,
    ticks: ticksFor,
    naturalTicks: () => state.ticks !== undefined,
    restyle: (color, ratio, appearanceChanged) => {
      colors = null;
      sheets.clear();
      values.restyle();
      if (appearanceChanged) barLabels.restyle();
      if (appearanceChanged || overviewDisplay?.environment.ratio !== ratio) publishOverviewEnvironment(color, ratio);
    },
    drawHeader, drawRows, drawnNothing: () => { drawn = null; pointedRow = undefined; values.clear(); publishOverviewFrame(); }, drawMarks, drawSelection, hoverAt,
    marked: () => state.overlays.length > 0 || state.selectedId !== null || focus !== null || pointedRow !== undefined,
    press: (x, y) => {
      focus = null; sayFocus();
      const place = placeAt(x, y);
      chosen = place ? { id: place.chunk.barId(place.bar), row: place.chosenRow } : null;
      state.onSelect(chosen?.id ?? null);
      host.schedule(false);
    },
    look, box: { visible: boxVisible, restore: () => write() },
    painted: frame => {
      if (!drawn) return;
      shown = { ...shown, time: host.savedTime(), topRowId: shown.topRowId ?? drawn.strip.layout.rows[0]?.id ?? null };
      if (state.onOverviewDisplay) publishOverviewFrame(frame.view);
      owner?.report(shown);
    },
    onResize: width => {
      if (width !== lastPlotWidth) owner?.cancelHold('overview');
      lastPlotWidth = width;
      state.onPlotWidth?.(width);
      measurePlot();
    },
    onHover: text => { state.onHover(text); },
  }, { mode: false, range: first.range, onSelect: () => {} });
  function attach() {
    return view.attach({
      apply: (next, by, run) => {
        if (!run) { move(by, () => { apply(next); }); return; }
        view.during(() => {
          if (host.dragging() || !owner?.begin(run, by)) return;
          apply(next);
          owner?.keep(read());
        });
      },
      revealBar, read, effective,
      limits: () => ({ domain: state.data.domain, leastSpan: state.leastSpan }),
      leave: () => {
        const seen = scroll.isConnected ? boxVisible() : host.boxOpen();
        return seen ? { part: 0, wanted: null } : { part: topPart, wanted };
      },
      continueOn: copy => {
        view = copy;
        owner = attach();
        state.onViewChange?.(copy);
      },
    }, state.data.revision);
  }
  view.during(() => {
    const attachment = attach();
    ({ part: topPart, wanted } = view.place);
    // Replacement may have finished a gesture. Start from what it left, after the revision has been chosen.
    shown = view.get();
    if (wantedRow() === undefined) wanted = null;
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
  function gutterLabelAt(x: number, y: number, frame: TimelineFrame) {
    if (x >= NAME_GUTTER - DENSE_NAME_LEADER_WIDTH) return;
    const at = y + frame.scroll;
    return restingNames.find(name => name.top <= at && at < name.bottom);
  }
  function update(next: TimelineState) {
    const last = state;
    const rowsChanged = next.layout.rows !== last.layout.rows, heightChanged = plotHeight(next.height) !== plotHeight(last.height);
    const revised = next.data.revision !== last.data.revision;
    const timeBoundsChanged = next.data.domain[0] !== last.data.domain[0] || next.data.domain[1] !== last.data.domain[1] || next.leastSpan !== last.leastSpan;
    if (timeBoundsChanged && !revised) owner?.cancelHold('overview');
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
        if (offset !== null) write(undefined, 'height');
        else host.schedule();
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
    if (next.emptyNames.gap !== last.emptyNames.gap || next.formatTimes !== last.formatTimes) host.schedule();
    if (revised) owner?.settle(read());
    else if (timeBoundsChanged || next.layout !== last.layout || next.height !== last.height) owner?.keep(read());
    if (next.paint !== last.paint) { colors = null; host.schedule(); }
    if (next.onOverviewDisplay !== last.onOverviewDisplay) {
      publishOverviewFrame();
      if (overviewDisplay) next.onOverviewDisplay?.(overviewDisplay);
      if (next.onOverviewDisplay) host.schedule();
    }
    if (next.onPlotWidth !== last.onPlotWidth) next.onPlotWidth?.(host.plotWidth());
    if (next.ticks !== last.ticks || next.formatTick !== last.formatTick || next.emptyTimes !== last.emptyTimes || rowsChanged) host.redrawAxis();
    if (next.selectedId !== last.selectedId || next.overlays !== last.overlays) host.schedule(false);
    host.setBrush({ mode: false, range: next.range, onSelect: () => {} });
    // It follows its bar and its row, whose name can be another, and may be gone.
    sayFocus();
  }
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
    goBack() {
      return view.during(() => {
        if (host.dragging() || view.holding) return false;
        const offset = look();
        owner?.keep(read(offset));
        const next = owner?.back();
        if (!next) return false;
        move('person', () => {
          if (typeof next.topRowId === 'string' && rowNumber(next.topRowId) === undefined) delete next.topRowId;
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
    },
    zoom: (factor: number) => { move('person', () => { host.zoom(factor); }); }, showAll: () => { move('person', host.showAll); },
    showRange: (range: AxisRange) => { move('person', () => apply(fitRange(range, state.layout, plotHeight(state.height), rowHeight()), true)); },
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
    pointOf(place: BarPlace) {
      const frame = drawn; if (!frame) return null;
      const id = place.chunk.barId(place.bar);
      const picture = frame.strip, { layout, frame: strip } = picture;
      const at = copiesOn(layout, id); if (!at) return null;
      const { copies, home } = at;
      const rect = canvas.getBoundingClientRect();
      const client = (x: number, y: number) => ({ x: rect.left + NAME_GUTTER + x, y: rect.top + y });
      // Where no copy owns a pixel: on the first copy in sight.
      let fallback: ReturnType<typeof client> | null = null;
      function pixelOn(row: number) {
        const on = { ...copies, row };
        const bar = barBox(layout, strip, on);
        let origin: { x: number; y: number } | undefined;
        if (bar) {
          const left = Math.max(0, bar.x), right = Math.min(strip.width, bar.x + bar.width);
          const top = Math.max(0, bar.y), bottom = Math.min(strip.height, bar.y + bar.height);
          if (left < right && top < bottom) {
            const x = right - left > 4 ? left + 4 : (left + right) / 2, y = (top + bottom) / 2;
            const preferred = client(x, y);
            // The preferred anchor can land on an edge after translation into client coordinates.
            const shownY = preferred.y - rect.top;
            const hit = barAt(picture, preferred.x - rect.left - NAME_GUTTER, shownY);
            if (hit?.row === on.row && hit.chunk.barId(hit.bar) === id) return preferred;
            fallback ??= preferred;
            origin = { x, y: shownY };
          }
        }
        if (!origin) {
          const [from, to] = strip.view, start = itemAt(on.chunk.start, on.bar);
          const top = on.row * strip.rowHeight - strip.scroll;
          origin = {
            x: Math.max(0, Math.min(strip.width, (start - from) / (to - from) * strip.width)),
            y: (Math.max(0, top) + Math.min(strip.height, top + strip.rowHeight)) / 2,
          };
        }
        const owned = nearestOwnedPoint(picture, on, origin.x, origin.y);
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
      const row = x < NAME_GUTTER - DENSE_NAME_LEADER_WIDTH ? gutterLabelAt(x, y, drawn.frame)?.row ?? values.activeNameAt(y) ?? rowAtPixel(y, drawn.frame, drawn.strip.frame.rowHeight)
        : rowAtPixel(y, drawn.frame, drawn.strip.frame.rowHeight);
      if (row !== pointedRow) { pointedRow = row; host.schedule(false); }
    },
    clearPointedRow() {
      if (pointedRow !== undefined) {
        pointedRow = undefined;
        values.clearActive();
        host.schedule(false);
      }
    },
    nameAt(clientY: number, clientX: number) {
      if (!drawn) return null;
      const offset = look(); if (offset === null) return null;
      const y = clientY - canvas.getBoundingClientRect().top + offset;
      let low = 0, high = drawn.headings.length;
      while (low < high) { const mid = (low + high) >>> 1; if (itemAt(drawn.headings, mid).bottom <= y) low = mid + 1; else high = mid; }
      const heading = drawn.headings[low];
      if (heading && y >= heading.top && y < heading.bottom) return { name: heading.whole, drawn: drawn.allRows ? undefined : heading.short };
      const dense = activeLabels();
      const bounds = canvas.getBoundingClientRect();
      const x = clientX - bounds.left, localY = clientY - bounds.top;
      const resting = dense ? gutterLabelAt(x, localY, drawn.frame) : undefined;
      const active = dense && x < NAME_GUTTER - DENSE_NAME_LEADER_WIDTH ? resting?.row ?? values.activeNameAt(localY) : undefined;
      const row = dense ? active ?? rowAtPixel(clientY - bounds.top, drawn.frame, drawn.strip.frame.rowHeight)
        : Math.floor(y / drawn.strip.frame.rowHeight);
      const whole = drawn.strip.layout.rows[row]?.label;
      if (dense && whole !== undefined) {
        const value = active !== undefined && !resting ? rowValueText(state.rowValues, drawn.strip.layout.rows[row]?.id ?? '') : undefined;
        return { name: [whole, resting?.text, value].filter(Boolean).join(' · ') };
      }
      const id = drawn.strip.layout.rows[row]?.id;
      const note = id === undefined ? undefined : namedNotes?.get(id);
      if (whole !== undefined && note) return { name: `${whole} · ${note}` };
      return whole === undefined ? null : { name: whole, drawn: drawn.allRows ? undefined : drawn.nameOf(row) };
    },
    clearHover: host.clearHover, dragging: () => host.dragging() || view.holding,
    dropDrag: () => view.during(() => { owner?.cancelHold(); host.dropDrag(); }),
    destroy() {
      unobserveDock?.(); dockRoot?.removeEventListener(RESIZE_END, measurePlot); window.removeEventListener('resize', measurePlot);
      // The view belongs to nobody before the outgoing move is told, so that a listener can write to it.
      owner?.detach();
      focus = chosen = null; drawnHeadings = []; sayFocus(); host.destroy(); dropHeadings(() => false); headingLayer.remove(); for (const label of labels) label.remove();
    },
  };
}

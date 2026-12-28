import type { ThemeColorToken } from '@ap/ui/theme';
import { itemAt } from '../../itemAt';
import { CHART_MARKS, strokeTimelineRect, timelineRowInset } from '../chartMarks';
import { drawOverlays, resolveOverlays, type OverlayBox, type ResolvedOverlays, type ValidOverlay } from '../laneTimelineOverlays';
import type { AxisRange } from '../useRangeBrush';
import { firstFocus, stepFocus, type FocusKey } from './timelineFocus';
import { analysisGesture, type ScreenGestureOf } from './timelineGestures';
import type { GroupHeading } from './timelineFold';
import { createTimelineHost, inPlot, plotHeight, ROW_STEP, timelineX, type TimelineElements, type TimelineFrame, type TimelineHover } from './timelineHost';
import { findBars, placesOf, type BarPlaces, type TimelineLayout } from './timelineLayout';
import { barAt, barBox, drawStrip, enoughInView, nearestOwnedPoint, winningPixel, type BarPlace, type Strip, type StripFrame } from './timelineStrip';
import { emptyTimeAt, placeNames, type Cover, type EmptyTime } from './timelineTimes';
import { timelineTicks } from './timelineTicks';
import type { TimelineData, TimelinePaint } from '../timelineTypes';
import { DEFAULT_ROW, LEAST_HAND_ROW, LEAST_ROW, MOST_ROW, type MovedBy, type TimelineViewState, type TimelineViewStore } from './timelineView';

/** Room for a row name such as a pair of Modules with its motion. */
export const NAME_GUTTER = 176;
/** A row this low has no room for its name; every so many rows then carry one, this far apart. */
const NAME_PITCH = 16;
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
const GROUND: ThemeColorToken = 'surface-card';

/** Two names this close, in px, do not touch: row heights are not whole numbers. */
const SLACK = 0.01;
/** Height of the fold button (`size-6`), centered inside taller heading rows. */
const BUTTON_SIZE = 24;
/** The chevrons of a table's group heading (lucide), drawn by hand as the headings are outside React. */
const CHEVRON = { folded: 'm9 18 6-6-6-6', open: 'm6 9 6 6 6-6' };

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
  gestureOf: ScreenGestureOf | undefined;
  /** What a screen reader says of the keyboard's place, empty without one. */ onFocus: (text: string) => void;
  onSelect: (id: string | null) => void; onRange: (range: AxisRange | null) => void; onHover: (text: string | null) => void;
};

/** The canvas side of `Timeline`: draws the four layers on the shared host and keeps the view in its store. Created once per mount. */
export function createTimelineRenderer(elements: TimelineElements, first: TimelineState, view: TimelineViewStore) {
  let state = first; const { root, scroll, spacer, canvas } = elements;
  let shown: TimelineViewState = view.revision === null || view.revision === first.data.revision ? view.get() : view.initial;
  view.revision = first.data.revision;
  /** How far, in rows, the top of the view stands under the top of its row. */
  let topPart = 0;
  let keptRowId: string | null = null;
  let askedWithoutBox = false;
  let boxOpen = false;
  let focus: BarPlace | null = null;
  /** The id of the row a key last put it on. Folding moves the place to the heading, and opening back to this row. */
  let focusRowId = '';
  let said = '';
  function sayFocus() { const text = focus ? state.describe(focus) : ''; if (text !== said) { said = text; state.onFocus(text); } }
  /** What the frame on screen was drawn from: hits, texts and heading boxes read it. */
  type DrawnHeading = { top: number; bottom: number; whole: string; short: string };
  let drawn: {
    strip: Strip;
    describe: TimelineState['describe']; emptyTimes: TimelineState['emptyTimes']; emptyNames: TimelineState['emptyNames']; describeTimes: TimelineState['describeTimes'];
    nameOf: TimelineState['nameOf']; allRows: boolean; headings: readonly DrawnHeading[];
  } | null = null;
  let drawnHeadings: DrawnHeading[] = [];

  function rowHeight() {
    if (shown.rowHeight !== 'all') return shown.rowHeight;
    return Math.max(LEAST_ROW, Math.min(DEFAULT_ROW, plotHeight(state.height) / Math.max(1, state.layout.rows.length)));
  }
  const stripFrame = ({ view: time, plotWidth, height, scroll: top, ratio }: TimelineFrame): StripFrame => ({ view: time, width: plotWidth, height, scroll: top, rowHeight: rowHeight(), dpr: ratio });

  // The bars as pixel lines on a sheet that is stretched to the rows. An opaque sheet takes the browser less time, so only
  // the times with a mark under the bars are drawn from one that can be seen through.
  type Sheet = { canvas: HTMLCanvasElement; context: CanvasRenderingContext2D | null; image: ImageData | null };
  const newSheet = (alpha: boolean): Sheet => { const on = document.createElement('canvas'); return { canvas: on, context: on.getContext('2d', { alpha }), image: null }; };
  const opaque = newSheet(false); let clear: Sheet | null = null;
  const swatch = document.createElement('canvas');
  swatch.width = swatch.height = 1;
  const swatchContext = swatch.getContext('2d', { willReadFrequently: true });
  let past: Strip | undefined;
  /** The sharp strip in the making while a coarse one is on screen. */
  let fine: Strip | undefined;
  function sharpen(frame: TimelineFrame) {
    const until = performance.now() + SHARPEN_MS;
    fine = drawStrip(state.layout, state.paint, stripFrame(frame), fine, () => performance.now() >= until); return fine.whole;
  }
  /** Pixel values by strip value, 0 being empty; read again after a theme or palette change. */
  let colors: { bars: Uint32Array; ground: number } | null = null;
  function pixelColor(token: ThemeColorToken) {
    if (!swatchContext) return 0;
    swatchContext.clearRect(0, 0, 1, 1); swatchContext.fillStyle = host.color(token); swatchContext.fillRect(0, 0, 1, 1);
    return itemAt(new Uint32Array(swatchContext.getImageData(0, 0, 1, 1).data.buffer), 0);
  }
  function pixelColors() {
    colors ??= { bars: Uint32Array.from([0, ...state.paint.palette.map(({ colorToken }) => pixelColor(colorToken))]), ground: pixelColor(GROUND) };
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
  /** Times without bars. The three differ without their colours and at any width: dots while loading, a dashed frame when it could not be read, slanted lines where there is no data. */
  function drawGround(ctx: CanvasRenderingContext2D, frame: TimelineFrame) {
    const x = timelineX(frame), { gutter, plotWidth, height } = frame, covers: Cover[] = [], under: { left: number; right: number }[] = [];
    for (const { kind, from, to, rowIds } of state.emptyTimes) {
      const left = Math.max(gutter, x(from)), right = Math.min(gutter + plotWidth, x(to)), width = right - left; if (width <= 0) continue;
      under.push({ left, right });
      if (rowIds) {
        const high = rowHeight(); let overWords = false;
        for (const id of rowIds) {
          const row = rowNumber(id); if (row === undefined) continue;
          const y = row * high - frame.scroll; if (y + high <= 0 || y >= height) continue;
          fillWith('lines', ctx, frame, left, y, width, high); overWords ||= y < WORDS.top + WORDS.height;
        }
        if (overWords) covers.push({ left, right });
        continue;
      }
      covers.push({ left, right, text: state.emptyNames[kind] });
      if (kind === 'failed') {
        ctx.fillStyle = host.color('surface-sunken'); ctx.fillRect(left, 0, width, height);
        // eslint-disable-next-line shadcn/no-raw-colors -- canvas reads a theme token by name (color()), not a class string
        ctx.save(); ctx.strokeStyle = host.color('text-muted'); ctx.lineWidth = 1; ctx.setLineDash(FAILED_DASH); ctx.strokeRect(left + 0.5, 0.5, Math.max(0, width - 1), height - 1); ctx.restore();
      } else fillWith(kind === 'gap' ? 'lines' : 'dots', ctx, frame, left, 0, width, height);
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
  let rowNumbers: { rows: TimelineLayout['rows']; byId: Map<string, number> } | null = null;
  /** Where a row is shown: a folded one at the heading of its group. */
  function rowNumber(id: string) {
    const { rows } = state.layout;
    if (rowNumbers?.rows !== rows) {
      rowNumbers = { rows, byId: new Map(rows.map((row, i) => [row.id, i])) };
      for (const at of state.headings) { const heading = rows[at]?.heading; if (heading?.folded) for (const row of heading.rows) rowNumbers.byId.set(row.id, at); }
    }
    return rowNumbers.byId.get(id);
  }
  function drawRows(ctx: CanvasRenderingContext2D, frame: TimelineFrame) {
    const last = drawn;
    const strip = past = drawStrip(state.layout, state.paint, stripFrame(frame), fine?.frame.dpr === frame.ratio ? fine : past), { width } = strip; fine = undefined;
    stretch(ctx, frame, strip, opaque, pixelColors().ground, 0, width);
    drawGroups(ctx, frame);
    const { write, under } = drawGround(ctx, frame);
    // Marks of single rows can stand at the same time, which is drawn once.
    let done = 0;
    for (const { left, right } of under.sort((a, b) => a.left - b.left)) {
      const from = Math.max(done, Math.floor((left - frame.gutter) * frame.ratio)), to = Math.min(width, Math.ceil((right - frame.gutter) * frame.ratio));
      stretch(ctx, frame, strip, clear ??= newSheet(true), 0, from, to); done = Math.max(done, to);
    }
    write();
    // After the texts: they make the browser work out the styles of the page there and then, also those of names written before them.
    drawNames(frame);
    drawn = {
      strip,
      describe: state.describe, emptyTimes: state.emptyTimes, emptyNames: state.emptyNames, describeTimes: state.describeTimes,
      nameOf: state.nameOf, allRows: shown.rowHeight === 'all', headings: drawnHeadings,
    };
    return last !== null && (last.strip.layout !== strip.layout || last.strip.paint !== strip.paint
      || last.strip.frame.rowHeight !== strip.frame.rowHeight || last.strip.frame.dpr !== strip.frame.dpr || last.emptyTimes !== drawn.emptyTimes);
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
    drawnHeadings = found.map(({ top, whole, short }) => ({ top, bottom: top + size, whole, short }));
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
  function drawNames({ scroll: top, height }: TimelineFrame) {
    const high = rowHeight(), every = Math.max(1, Math.ceil(NAME_PITCH / high)), size = Math.max(high, NAME_PITCH), from = Math.floor(top / high / every) * every;
    // A name on rows lower than itself starts at its row; the last ones have no room under them.
    const { length } = state.layout.rows, to = Math.min(length, Math.ceil((top + height) / high), size > high ? Math.floor(length - size / high) + 1 : length);
    const grouped = state.headings.length > 0;
    const allPlaces = grouped ? placeHeadings(high, size) : [];
    const [hStart, hEnd] = grouped ? visibleHeadingRange(allPlaces, size, top, height) : [0, 0];
    const key = `${high}|${from}|${to}${grouped ? `|${hStart}|${hEnd}` : ''}`; if (key === named && namedBy === state.nameOf) return;
    named = key; namedBy = state.nameOf;
    drawHeadings(grouped ? allPlaces.slice(hStart, hEnd) : [], size);
    const nearHeadings = grouped ? allPlaces.slice(Math.max(0, hStart - 1), Math.min(allPlaces.length, hEnd + 1)) : [];
    const count = Math.max(0, Math.ceil((to - from) / every));
    while (labels.length < count) { const label = document.createElement('div'); label.className = 'absolute left-0 truncate px-2 text-text-secondary'; label.style.width = `${NAME_GUTTER}px`; spacer.append(label); labels.push(label); written.push(''); }
    // A row keeps its label while it is in sight, so a scroll writes only the rows that came in.
    const used = new Set<number>();
    for (let row = from; row < to; row += every) {
      if (grouped && (state.layout.rows[row]?.heading || nearHeadings.some(place => row * high + size > place.top + SLACK && place.top + size > row * high + SLACK))) continue;
      const at = row / every % labels.length, label = itemAt(labels, at), short = state.nameOf(row), name = state.layout.rows[row]?.label ?? '', mark = `${row}|${high}|${short}|${name}`; used.add(at);
      label.hidden = false; if (written[at] === mark) continue;
      written[at] = mark; writeName(label, name, short); label.style.height = label.style.lineHeight = `${size}px`; label.style.top = `${row * high}px`;
    }
    for (const [at, label] of labels.entries()) if (!used.has(at)) label.hidden = true;
  }

  const boxesOf = ({ chunk, bar, rows }: BarPlaces, frame: TimelineFrame): OverlayBox[] => rows.flatMap(row => {
    const box = barBox(state.layout, stripFrame(frame), { chunk, bar, row }); if (!box) return [];
    const wide = Math.max(0, LEAST_MARK - box.width), high = Math.max(0, LEAST_MARK - box.height);
    return [{ x: frame.gutter + box.x - wide / 2, y: box.y - high / 2, width: box.width + wide, height: box.height + high }];
  });
  let marks: { overlays: readonly ValidOverlay[]; layout: TimelineLayout; resolved: ResolvedOverlays<BarPlaces> } | null = null;
  function drawMarks(ctx: CanvasRenderingContext2D, frame: TimelineFrame) {
    const { overlays, layout } = state; if (!overlays.length) return;
    if (marks?.overlays !== overlays || marks.layout !== layout) {
      const bars = findBars(layout, overlays.flatMap(overlay => overlay.kind === 'segments' ? overlay.segmentIds : []));
      // One that names a folded row marks the heading.
      const shownOn = !state.headings.length ? overlays : overlays.map(overlay => overlay.kind === 'segments' || overlay.laneId === undefined ? overlay : { ...overlay, laneId: layout.rows[rowNumber(overlay.laneId) ?? -1]?.id ?? overlay.laneId });
      marks = { overlays, layout, resolved: resolveOverlays(shownOn, layout.rows, id => bars.get(id)) };
    }
    drawOverlays(ctx, marks.resolved, { ...frame, row: { height: rowHeight(), inset: 0 }, boxes: bar => boxesOf(bar, frame), resolve: host.color, font: host.font() });
  }
  function outline(ctx: CanvasRenderingContext2D, frame: TimelineFrame, bar: BarPlaces, token: ThemeColorToken, width: number, dash: number[]) {
    ctx.strokeStyle = host.color(token); ctx.lineWidth = width; ctx.setLineDash(dash);
    for (const box of boxesOf(bar, frame)) strokeTimelineRect(ctx, box.x, box.y, box.width, box.height, width / 2);
  }
  function drawSelection(ctx: CanvasRenderingContext2D, frame: TimelineFrame) {
    const chosen = state.selectedId === null ? undefined : placesOf(state.layout, state.selectedId), at = focus;
    if (chosen || at) inPlot(ctx, frame, () => {
      ctx.save();
      if (chosen) outline(ctx, frame, chosen, 'chart-selection-outline', CHART_MARKS.rangeOutlineWidth, []);
      if (at) outline(ctx, frame, { ...at, rows: [at.row] }, 'focus-ring', 2, [4, 2]);
      ctx.restore();
    });
  }

  function placeAt(x: number, y: number) { return drawn && x >= NAME_GUTTER ? barAt(drawn.strip, x - NAME_GUTTER, y) : null; }
  function hoverAt(x: number, y: number): TimelineHover {
    const place = placeAt(x, y); if (place && drawn) return { text: drawn.describe(place), ofFrame: 'recheck' };
    if (!drawn || x < NAME_GUTTER) return { text: null, ofFrame: false };
    const { frame: { view, width, scroll, rowHeight }, layout } = drawn.strip;
    const time = view[0] + (x - NAME_GUTTER) / width * (view[1] - view[0]), row = layout.rows[Math.floor((y + scroll) / rowHeight)];
    const empty = emptyTimeAt(drawn.emptyTimes, time, row?.id);
    return { text: empty ? `${drawn.emptyNames[empty.kind]} · ${drawn.describeTimes(empty.from, empty.to)}` : null, ofFrame: empty ? 'recheck' : false };
  }

  function boxVisible() {
    return scroll.isConnected && (typeof scroll.checkVisibility !== 'function' || scroll.checkVisibility());
  }
  function placeOffset() {
    const row = shown.topRowId === null ? undefined : rowNumber(shown.topRowId);
    return ((row ?? 0) + topPart) * rowHeight();
  }
  function keptRange(high: number, height: number) {
    const row = keptRowId === null ? undefined : rowNumber(keptRowId);
    if (row === undefined) return null;
    const top = row * high, bottomAligned = (row + 1) * high - height;
    return { top, bottomAligned, low: Math.min(top, bottomAligned), high: Math.max(top, bottomAligned) };
  }
  function endKeep() { keptRowId = null; askedWithoutBox = false; }
  function forgetMissingRow() {
    if (keptRowId !== null && state.layout.rows[rowNumber(keptRowId) ?? -1]?.id !== keptRowId) endKeep();
  }
  /** Resolve the place against the current rows and box, with one clamp for a kept row. */
  function writePlace(mode: 'top' | 'reveal' | 'resize', offset = placeOffset()) {
    const range = mode === 'top' ? null : keptRange(rowHeight(), plotHeight(state.height));
    const top = range ? mode === 'reveal' && range.bottomAligned > range.top ? range.top : Math.min(range.high, Math.max(range.low, offset)) : offset;
    scroll.scrollTop = Math.max(0, top);
  }
  function openBox() {
    if (boxOpen) return;
    boxOpen = true;
    writePlace('reveal');
    askedWithoutBox = false;
    host.schedule();
  }
  /** Restore the place before a frame, gesture or read can see the browser's old offset. */
  function prepareBox() {
    if (!boxVisible()) { boxOpen = false; return false; }
    openBox();
    return true;
  }
  /** Another row height; the row at `y` of the plot stays where it is. */
  function setRowHeight(next: number | 'all', y: number) {
    if (next === shown.rowHeight) return;
    const readable = prepareBox();
    const at = readable ? (scroll.scrollTop + y) / rowHeight() : 0;
    if (readable || !askedWithoutBox) endKeep();
    shown = { ...shown, rowHeight: next };
    host.resize();
    if (readable) {
      writePlace('top', at * rowHeight() - y);
      noteTop(scroll.scrollTop);
    }
    host.schedule();
  }
  function resizeRows(asked: number, y: number) {
    const now = rowHeight(), next = Math.min(MOST_ROW, Math.max(LEAST_HAND_ROW, asked));
    // «All rows» may stand lower than a hand can go: from there a step can only make them higher.
    if (asked < now ? next < now : next > now) setRowHeight(next, y);
  }
  function holdRows() {
    const { rowHeight: height } = shown;
    const { id, part } = prepareBox() ? topAt(scroll.scrollTop) : { id: shown.topRowId, part: topPart };
    return () => {
      setRowHeight(height, 0);
      const readable = prepareBox();
      setTop(id, part);
      if (readable) writePlace('top');
    };
  }
  /** What stands now, also before the next frame has drawn it. */
  function read(): TimelineViewState {
    return { ...shown, time: host.view(), topRowId: prepareBox() ? topAt(scroll.scrollTop).id : shown.topRowId };
  }
  /** One whole move of the view that no gesture makes: a button or a call. */
  function move<T>(by: MovedBy, run: () => T): T {
    host.stopMoving(); view.moving('start', by, read());
    const result = run(); view.moving('end', by, read()); return result;
  }
  function apply(next: Partial<TimelineViewState>) {
    if (next.rowHeight !== undefined) setRowHeight(next.rowHeight === 'all' ? 'all' : Math.min(MOST_ROW, Math.max(LEAST_HAND_ROW, next.rowHeight)), 0);
    if (next.topRowId !== undefined) {
      const readable = prepareBox();
      endKeep(); setTop(next.topRowId, 0);
      if (readable && (next.topRowId === null || rowNumber(next.topRowId) !== undefined)) writePlace('top');
      host.schedule();
    }
    if (next.time === null) host.showAll(); else if (next.time) host.setView([next.time[0], next.time[1]]);
  }
  /** Moves the time only for a bar with too little in view. */
  function revealPlace({ chunk, bar, row }: BarPlace) {
    const start = itemAt(chunk.start, bar), end = itemAt(chunk.end, bar), [from, to] = host.view();
    const readable = prepareBox();
    keptRowId = itemAt(state.layout.rows, row).id;
    askedWithoutBox = !readable;
    if (readable) {
      writePlace('reveal', scroll.scrollTop);
      noteTop(scroll.scrollTop);
    }
    if (enoughInView(start, end, [from, to])) host.schedule();
    else { const middle = (start + end) / 2, half = (to - from) / 2; host.setView([middle - half, middle + half]); }
  }
  function revealBar(id: string) {
    const bar = placesOf(state.layout, id), top = (prepareBox() ? scroll.scrollTop : placeOffset()) / rowHeight();
    const row = bar?.rows.reduce<number | undefined>((best, next) => best === undefined || Math.abs(next - top) < Math.abs(best - top) ? next : best, undefined);
    if (!bar || row === undefined) return false;
    revealPlace({ ...bar, row }); return true;
  }
  function onFrame() {
    if (!drawn) return;
    const { layout, frame } = drawn.strip;
    const { id, part } = topAt(frame.scroll, layout.rows, frame.rowHeight);
    setTop(id, part, frame.view);
    view.report(shown);
  }

  const host = createTimelineHost(elements, {
    gutter: NAME_GUTTER, ground: GROUND, gestureOf: (event, part) => { const asked = state.gestureOf?.(event, part); return asked === undefined ? analysisGesture(event, part) : asked; }, leastSpan: () => state.leastSpan,
    analysis: { onRange: range => { state.onRange(range); }, rowHeight, resizeRows, holdRows, onMoving: phase => { view.moving(phase, 'person', read()); } }, coarse: () => rowHeight() < LEAST_HAND_ROW, sharpen,
    domain: () => state.data.domain, contentHeight: () => state.layout.rows.length * rowHeight(), boxHeight: () => state.height,
    ticks: (time, width) => timelineTicks(time, width, state.formatTick), restyle: () => { colors = null; sheets.clear(); },
    drawHeader: () => {}, drawRows, drawnNothing: () => { drawn = null; }, drawMarks, drawSelection, hoverAt, marked: () => state.overlays.length > 0 || state.selectedId !== null || focus !== null,
    press: (x, y) => { focus = null; sayFocus(); const place = placeAt(x, y); state.onSelect(place ? place.chunk.barId(place.bar) : null); host.schedule(false); },
    prepareFrame: prepareBox, onFrame, onHover: text => { state.onHover(text); },
  }, { mode: false, range: first.range, onSelect: () => {} });
  host.restart(shown.time ? [shown.time[0], shown.time[1]] : undefined);
  keptRowId = view.takeUnopenedRow(); askedWithoutBox = keptRowId !== null;
  forgetMissingRow();
  prepareBox();
  const detach = view.attach({ apply: (next, by) => { move(by, () => { apply(next); }); }, revealBar: (id, by) => move(by, () => revealBar(id)) });

  function topAt(offset: number, rows = state.layout.rows, high = rowHeight()) {
    const top = offset / high, index = Math.floor(top), row = rows[index];
    return row ? { id: row.id, part: top - index } : { id: shown.topRowId, part: topPart };
  }
  function setTop(id: string | null, part: number, time = shown.time) {
    shown = { ...shown, topRowId: id, time }; topPart = part;
  }
  function noteTop(offset: number, time = shown.time) { const { id, part } = topAt(offset); setTop(id, part, time); }
  /** The row to put at the top of other rows: the one that was there or the heading it is folded into, else the next of the old ones that is still there. */
  function sameTop(old: TimelineLayout['rows'], topId: string | null, part: number): number | undefined {
    if (topId === null) return;
    const own = rowNumber(topId);
    if (own !== undefined) {
      const id = itemAt(state.layout.rows, own).id;
      setTop(id, id === topId ? part : 0);
      return;
    }
    for (let i = old.findIndex(row => row.id === topId); i >= 0 && i < old.length; i++) {
      // Of a heading that is gone with the groups, its rows are next.
      for (const { id } of [itemAt(old, i), ...old[i]?.heading?.rows ?? []]) {
        const row = rowNumber(id);
        if (row !== undefined) { setTop(itemAt(state.layout.rows, row).id, 0); return; }
      }
    }
    setTop(topId, 0);
  }
  /** The keyboard's place on other rows: on the row it was put on or the heading of that, else on a row of the group whose heading it was on. */
  function sameFocus(last: BarPlace, old: TimelineLayout['rows']): BarPlace | null {
    const same = placesOf(state.layout, last.chunk.barId(last.bar)); if (!same?.rows.length) return null;
    const row = [focusRowId, ...itemAt(old, last.row).heading?.rows.map(({ id }) => id) ?? []].map(rowNumber).find(at => at !== undefined && same.rows.includes(at)) ?? itemAt(same.rows, 0);
    const { id, heading } = itemAt(state.layout.rows, row); if (!heading) focusRowId = id;
    return { ...same, row };
  }
  function update(next: TimelineState) {
    const last = state;
    const rowsChanged = next.layout.rows !== last.layout.rows, heightChanged = plotHeight(next.height) !== plotHeight(last.height);
    // It would give the range of the old query to the new one.
    if (next.data.revision !== last.data.revision) host.letDragGo();
    if (next.data.revision !== last.data.revision) {
      // Another query: nothing of the old one stays to be hit, and the place starts again. That is no move of the view to go back over.
      state = next;
      view.revision = next.data.revision; shown = view.initial; topPart = 0; focus = null; drawn = null; colors = null;
      endKeep(); boxOpen = false;
      host.restart(shown.time ? [shown.time[0], shown.time[1]] : undefined);
      view.keep(read());
    } else {
      const geometryChanged = rowsChanged || heightChanged;
      const readable = geometryChanged && boxVisible() && boxOpen;
      if (geometryChanged && !readable) boxOpen = false;
      if (rowsChanged && readable) {
        const offset = scroll.scrollTop;
        if (offset !== 0 || shown.topRowId !== null) noteTop(offset);
      }
      // Row changes preserve the top at the old box height. The height change then judges that picture.
      state = heightChanged ? { ...next, height: last.height } : next;
      if (rowsChanged) {
        sameTop(last.layout.rows, shown.topRowId, topPart);
        forgetMissingRow();
        host.resize();
        if (readable) writePlace('top');
      }
      if (next.layout !== last.layout) {
        if (focus) focus = sameFocus(focus, last.layout.rows);
        host.schedule();
      }
      if (heightChanged) {
        const offset = readable ? scroll.scrollTop : 0;
        const old = readable ? keptRange(rowHeight(), plotHeight(last.height)) : null;
        if (old && (offset < old.low - 1 || offset > old.high + 1)) endKeep();
        state = next; host.resize();
        if (readable && keptRowId !== null) {
          writePlace('resize', offset);
          noteTop(scroll.scrollTop);
        }
        // An opening can coincide with a resize to the same effective height.
        if (!readable) host.schedule();
      }
      if (next.data.domain[0] !== last.data.domain[0] || next.data.domain[1] !== last.data.domain[1] || next.leastSpan !== last.leastSpan) host.setView([...host.view()]);
      if (next.emptyTimes !== last.emptyTimes || next.nameOf !== last.nameOf) host.schedule();
    }
    if (next.paint !== last.paint) { colors = null; host.schedule(); }
    if (next.formatTick !== last.formatTick) host.redrawAxis();
    if (next.selectedId !== last.selectedId || next.overlays !== last.overlays) host.schedule(false);
    host.setBrush({ mode: false, range: next.range, onSelect: () => {} });
    // It follows its bar and its row, whose name can be another, and may be gone.
    sayFocus();
  }
  /** The key whose repeats move the view. */
  let heldKey: string | null = null;
  const hold = (key: string) => {
    // Another key is another move.
    if (heldKey !== null && heldKey !== key) host.stopMoving('key');
    heldKey = key; host.startMoving('key');
  };
  return {
    update, view: host.view,
    zoom: (factor: number) => { move('person', () => { host.zoom(factor); }); }, showAll: () => { move('person', host.showAll); },
    showRange: (range: AxisRange) => { move('person', () => { host.setView([range[0], range[1]]); }); },
    setRowHeight: (next: number | 'all') => { move('person', () => { setRowHeight(next, 0); }); },
    /** By a key: until `letGo` its repeats are one move. */
    zoomByKey: (factor: number, key: string) => { hold(key); host.zoom(factor); },
    resizeRowsByKey: (steps: number, key: string) => { hold(key); resizeRows(rowHeight() * ROW_STEP ** steps, plotHeight(state.height) / 2); },
    /** This key, or without one whatever is held. */
    letGo: (key = heldKey) => { if (key === heldKey) { heldKey = null; host.stopMoving('key'); } },
    /** Notes the place while the page still has it: a scroll or a key just before may never get its frame. */
    leave: () => {
      // A mount that leaves without drawing its hidden request hands the ID to the next mount.
      const readable = boxVisible() && boxOpen;
      view.keep({ ...shown, time: host.view(), topRowId: readable ? topAt(scroll.scrollTop).id : shown.topRowId });
      view.keepUnopenedRow(askedWithoutBox ? keptRowId : null);
    },
    /** The keyboard's place after a key, brought into sight. */
    moveFocus(key: FocusKey) {
      const prev = focus;
      const top = prepareBox() ? scroll.scrollTop : placeOffset();
      focus = focus ? stepFocus(state.layout, focus, key) : firstFocus(state.layout, Math.floor(top / rowHeight()), { view: host.view() });
      if (focus) {
        if (!prev || prev.chunk !== focus.chunk || prev.bar !== focus.bar || prev.row !== focus.row) focusRowId = itemAt(state.layout.rows, focus.row).id;
        revealPlace(focus); host.schedule(false);
      }
      sayFocus();
    },
    focus: () => focus,
    clearFocus() { if (focus) { focus = null; host.schedule(false); sayFocus(); } },
    /** The bar under a place of the page, and the place of the page a bar is at. */
    barAtPoint(clientX: number, clientY: number) { const box = canvas.getBoundingClientRect(); return placeAt(clientX - box.left, clientY - box.top); },
    pointOf(place: BarPlace) {
      const frame = drawn; if (!frame) return null;
      const id = place.chunk.barId(place.bar);
      const picture = frame.strip, { layout, frame: strip } = picture;
      const same = placesOf(layout, id); if (!same) return null;
      const rect = canvas.getBoundingClientRect();
      const client = (x: number, y: number) => ({ x: rect.left + NAME_GUTTER + x, y: rect.top + y });
      let fallback: ReturnType<typeof client> | null = null;
      // Only the keyboard asks for one row; a chosen bar opens at its first copy on screen.
      const keyboard = place === focus;
      const asked = keyboard ? state.layout.rows[place.row] : undefined;
      const askedId = keyboard ? (layout === state.layout ? asked?.id : focusRowId) : undefined;
      const requestedRow = askedId === undefined ? undefined : same.rows.find(row => layout.rows[row]?.id === askedId);
      const ordered = requestedRow === undefined ? same.rows : [requestedRow, ...same.rows.filter(row => row !== requestedRow)];
      // With no winning pixel, keep the default box (or its absence) from the menu's geometry.
      const defaultRow = requestedRow ?? (layout === state.layout ? place.row : undefined);
      let fallbackRank = Infinity;
      function anchor(on: BarPlace) {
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
            if (defaultRow === undefined || on.row === defaultRow) {
              const row = layout.rows[on.row];
              const rank = asked?.heading?.rows.some(item => item.id === row?.id) ? 0
                : asked && row?.heading?.rows.some(item => item.id === asked.id) ? 1 : 2;
              if (rank < fallbackRank) { fallback = preferred; fallbackRank = rank; }
            }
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
        return owned && client(owned.x, owned.y);
      }
      for (const row of ordered) {
        const found = anchor({ chunk: same.chunk, bar: same.bar, row });
        if (found) return found;
      }
      return fallback;
    },
    nameAt(clientY: number) {
      if (!drawn || !prepareBox()) return null;
      const y = clientY - canvas.getBoundingClientRect().top + scroll.scrollTop;
      let low = 0, high = drawn.headings.length;
      while (low < high) { const mid = (low + high) >>> 1; if (itemAt(drawn.headings, mid).bottom <= y) low = mid + 1; else high = mid; }
      const heading = drawn.headings[low];
      if (heading && y >= heading.top && y < heading.bottom) return { name: heading.whole, drawn: drawn.allRows ? undefined : heading.short };
      const row = Math.floor(y / drawn.strip.frame.rowHeight), whole = drawn.strip.layout.rows[row]?.label;
      return whole === undefined ? null : { name: whole, drawn: drawn.allRows ? undefined : drawn.nameOf(row) };
    },
    clearHover: host.clearHover, dragging: host.dragging, dropDrag: host.dropDrag,
    destroy() { focus = null; drawnHeadings = []; sayFocus(); host.destroy(); detach(); dropHeadings(() => false); headingLayer.remove(); for (const label of labels) label.remove(); },
  };
}

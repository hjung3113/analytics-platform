import type { ThemeColorToken } from '@ap/ui/theme';
import { itemAt } from '../../itemAt';
import { CHART_MARKS, strokeTimelineRect, timelineRowInset } from '../chartMarks';
import { drawOverlays, resolveOverlays, type OverlayBox, type ResolvedOverlays, type ValidOverlay } from '../laneTimelineOverlays';
import type { AxisRange } from '../useRangeBrush';
import { firstFocus, stepFocus, type FocusKey } from './timelineFocus';
import { analysisGesture, type ScreenGestureOf } from './timelineGestures';
import { createTimelineHost, inPlot, plotHeight, ROW_STEP, timelineX, type TimelineElements, type TimelineFrame, type TimelineHover } from './timelineHost';
import { findBars, placesOf, type BarPlaces, type TimelineLayout } from './timelineLayout';
import { bandsOf, barAt, barBox, drawStrip, LEAST_LINE, type BarPlace, type Strip, type StripFrame } from './timelineStrip';
import { emptyTimeAt, type EmptyTime } from './timelineTimes';
import { timelineTicks } from './timelineTicks';
import type { TimelineData, TimelinePaint } from '../timelineTypes';
import { DEFAULT_ROW, LEAST_HAND_ROW, LEAST_ROW, MOST_ROW, type MovedBy, type TimelineViewState, type TimelineViewStore } from './timelineView';

/** Room for a row name such as a pair of Modules with its motion. */
export const NAME_GUTTER = 176;
/** A row this low has no room for its name; every so many rows then carry one, this far apart. */
const NAME_PITCH = 16;
/** A mark round a bar is at least this wide and high, so that it is seen on the lowest rows. */
const LEAST_MARK = 6;
/** Along x, as the lines of `surface-hatched` stand 8 px apart across themselves. */
const HATCH = 8 * Math.SQRT2;
const FAILED_DASH = [4, 3];
/** Where the name of a time without bars stands in the plot. */
const WORDS = { top: 6, height: 20 };
/** The dots of a time that is loading: `pitch` apart in a line, `step` from line to line, each line moved by its shift. Together the shifts put a dot in every px of the width, so the narrowest time has some. */
const DOTS = { pitch: 8, step: 4, size: 2, shifts: [0, 4, 2, 6] };
/** How long the sharp strip is worked on at a time after the view came to rest. */
const SHARPEN_MS = 6;
const GROUND: ThemeColorToken = 'surface-card';

/** What the timeline reads from React; `update()` takes the same on every render. */
export type TimelineState = {
  data: TimelineData; layout: TimelineLayout; paint: TimelinePaint;
  /** The name of a row as it fits the gutter; another function when the names are fitted anew. */
  nameOf: (row: number) => string;
  selectedId: string | null; range: AxisRange | null; overlays: readonly ValidOverlay[]; height: number | undefined; leastSpan: number | undefined;
  /** In the order they are drawn. */ emptyTimes: readonly EmptyTime[]; emptyNames: Readonly<Record<EmptyTime['kind'], string>>;
  describe: (place: BarPlace) => string; formatTick: ((time: number) => string) | undefined; describeTimes: (from: number, to: number) => string;
  gestureOf: ScreenGestureOf | undefined;
  /** What a screen reader says of the keyboard's place, empty without one. */ onFocus: (text: string) => void;
  onSelect: (id: string | null) => void; onRange: (range: AxisRange | null) => void; onHover: (text: string | null) => void;
};

/** The widest part of a stretch that none of these covers. */
function widestFree({ from, to }: { from: number; to: number }, over: { left: number; right: number }[]) {
  let best = { from, to: from }, at = from;
  for (const { left, right } of [...over].sort((a, b) => a.left - b.left).concat({ left: to, right: to })) {
    const end = Math.min(left, to); if (end - at > best.to - best.from) best = { from: at, to: end };
    at = Math.max(at, right);
  }
  return best;
}

/** The canvas side of `Timeline`: draws the four layers on the shared host and keeps the view in its store. Created once per mount. */
export function createTimelineRenderer(elements: TimelineElements, first: TimelineState, view: TimelineViewStore) {
  let state = first; const { root, scroll, spacer, canvas } = elements;
  let shown: TimelineViewState = view.revision === null || view.revision === first.data.revision ? view.get() : view.initial;
  view.revision = first.data.revision;
  /** How far, in rows, the top of the view stands under the top of its row. */
  let topPart = 0;
  let focus: BarPlace | null = null;
  let said = '';
  function sayFocus() { const text = focus ? state.describe(focus) : ''; if (text !== said) { said = text; state.onFocus(text); } }
  /** What the frame on screen was drawn from: hits and texts read this, not later values. */
  let drawn: { layout: TimelineLayout; paint: TimelinePaint; strip: StripFrame } | null = null;

  function rowHeight() {
    if (shown.rowHeight !== 'all') return shown.rowHeight;
    return Math.max(LEAST_ROW, Math.min(DEFAULT_ROW, plotHeight(state.height) / Math.max(1, state.layout.rows.length)));
  }
  const stripFrame = ({ view: time, plotWidth, height, scroll: top, ratio }: TimelineFrame): StripFrame => ({ view: time, width: plotWidth, height, scroll: top, rowHeight: rowHeight(), dpr: ratio });

  // The bars as one line of pixels a row, on a sheet that is stretched to the rows. An opaque sheet takes the browser less time, so only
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
  function stretch(ctx: CanvasRenderingContext2D, frame: TimelineFrame, { width, lines, pixels }: Strip, sheet: Sheet, empty: number, from: number, to: number) {
    const { canvas: on, context } = sheet; if (!context || !lines.length || to <= from) return;
    const bands = bandsOf(lines);
    if (!sheet.image || sheet.image.width !== width || sheet.image.height < bands.length) {
      sheet.image = new ImageData(width, Math.max(bands.length, sheet.image?.width === width ? sheet.image.height : 0));
      on.width = width; on.height = sheet.image.height;
    }
    const { image } = sheet, out = new Uint32Array(image.data.buffer), pixel = pixelColors().bars.slice(); pixel[0] = empty;
    let at = 0;
    for (const { lines: [first = 0, ...others] } of bands) {
      const own = first * width;
      // The higher number wins in a pixel here too, as it does for the pointer.
      if (!others.length) for (let x = from; x < to; x++) out[at + x] = pixel[pixels[own + x] ?? 0] ?? 0;
      else for (let x = from; x < to; x++) {
        let value = pixels[own + x] ?? 0;
        for (const line of others) value = Math.max(value, pixels[line * width + x] ?? 0);
        out[at + x] = pixel[value] ?? 0;
      }
      at += width;
    }
    context.putImageData(image, 0, 0, from, 0, to - from, bands.length);
    ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.imageSmoothingEnabled = false;
    const left = Math.round(frame.gutter * frame.ratio) + from;
    // Low rows stand against each other and are never parted: all go in one call.
    for (let i = 0; i < bands.length;) {
      const { top } = itemAt(bands, i), low = rowHeight() < 2 * LEAST_LINE; let next = i, bottom = top;
      do { const band = itemAt(bands, next++); bottom = band.top + band.height; } while (low && bands[next]?.top === bottom);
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
    ctx.fillStyle = host.color('surface-sunken'); ctx.fillRect(0, 0, width, height); ctx.beginPath();
    if (pattern === 'lines') {
      // eslint-disable-next-line shadcn/no-raw-colors -- canvas reads a theme token by name (color()), not a class string
      ctx.strokeStyle = host.color('border-subtle'); ctx.lineWidth = 1;
      for (let at = 0; at < width + height; at += HATCH) { ctx.moveTo(at, 0); ctx.lineTo(at - height, height); }
      ctx.stroke(); return sheet;
    }
    const { pitch, step, size, shifts } = DOTS;
    for (let line = 0; line * step < height; line++) for (let x = itemAt(shifts, line % shifts.length); x < width; x += pitch) ctx.rect(x, line * step, size, size);
    // eslint-disable-next-line shadcn/no-raw-colors -- canvas reads a theme token by name (color()), not a class string
    ctx.fillStyle = host.color('text-muted'); ctx.fill(); return sheet;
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
    const x = timelineX(frame), { gutter, plotWidth, height } = frame, words: { text: string; from: number; to: number; over: { left: number; right: number }[] }[] = [], under: { left: number; right: number }[] = [];
    // What is drawn over a time later also covers its name.
    const coverWords = (left: number, right: number) => { for (const { over } of words) over.push({ left, right }); };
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
        if (overWords) coverWords(left, right);
        continue;
      }
      coverWords(left, right);
      if (kind === 'failed') {
        ctx.fillStyle = host.color('surface-sunken'); ctx.fillRect(left, 0, width, height);
        // eslint-disable-next-line shadcn/no-raw-colors -- canvas reads a theme token by name (color()), not a class string
        ctx.save(); ctx.strokeStyle = host.color('text-muted'); ctx.lineWidth = 1; ctx.setLineDash(FAILED_DASH); ctx.strokeRect(left + 0.5, 0.5, Math.max(0, width - 1), height - 1); ctx.restore();
      } else fillWith(kind === 'gap' ? 'lines' : 'dots', ctx, frame, left, 0, width, height);
      words.push({ text: state.emptyNames[kind], from: left, to: right, over: [] });
    }
    const write = () => {
      if (!words.length) return;
      ctx.font = host.font(); ctx.textBaseline = 'top';
      for (const { text, over, ...all } of words) {
        const { from, to } = widestFree(all, over), wide = ctx.measureText(text).width; if (wide + 16 > to - from) continue;
        const at = (from + to - wide) / 2;
        ctx.fillStyle = host.color('surface-card'); ctx.fillRect(at - 6, WORDS.top, wide + 12, WORDS.height);
        // eslint-disable-next-line shadcn/no-raw-colors -- canvas reads a theme token by name (color()), not a class string
        ctx.fillStyle = host.color('text-secondary'); ctx.fillText(text, at, 10);
      }
    };
    return { write, under };
  }
  /** The whole name is in the page for a screen reader; a shorter one is only painted. */
  function writeName(label: HTMLDivElement, name: string, short: string) {
    if (short === name) { label.textContent = name; return; }
    const whole = document.createElement('span'), painted = document.createElement('span');
    whole.className = 'sr-only'; whole.textContent = name;
    painted.className = 'before:content-[attr(data-painted-text)]'; painted.setAttribute('aria-hidden', 'true'); painted.dataset.paintedText = short;
    label.replaceChildren(whole, painted);
  }
  let rowNumbers: { rows: TimelineLayout['rows']; byId: Map<string, number> } | null = null;
  function rowNumber(id: string) {
    if (rowNumbers?.rows !== state.layout.rows) rowNumbers = { rows: state.layout.rows, byId: new Map(state.layout.rows.map((row, i) => [row.id, i])) };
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
    drawn = { layout: state.layout, paint: state.paint, strip: stripFrame(frame) };
    return last !== null && (last.layout !== drawn.layout || last.paint !== drawn.paint || last.strip.rowHeight !== drawn.strip.rowHeight);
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

  // Names of the rows in sight, moved only when other rows come into it.
  const labels: HTMLDivElement[] = [], written: string[] = []; let named = '';
  let namedBy: TimelineState['nameOf'] | null = null;
  function drawNames({ scroll: top, height }: TimelineFrame) {
    const high = rowHeight(), every = Math.max(1, Math.ceil(NAME_PITCH / high)), size = Math.max(high, NAME_PITCH), from = Math.floor(top / high / every) * every;
    // A name on rows lower than itself starts at its row; the last ones have no room under them.
    const { length } = state.layout.rows, to = Math.min(length, Math.ceil((top + height) / high), size > high ? Math.floor(length - size / high) + 1 : length);
    const key = `${high}|${from}|${to}`; if (key === named && namedBy === state.nameOf) return;
    named = key; namedBy = state.nameOf;
    const count = Math.max(0, Math.ceil((to - from) / every));
    while (labels.length < count) { const label = document.createElement('div'); label.className = 'absolute left-0 truncate px-2 text-text-secondary'; label.style.width = `${NAME_GUTTER}px`; spacer.append(label); labels.push(label); written.push(''); }
    // A row keeps its label while it is in sight, so a scroll writes only the rows that came in.
    const used = new Set<number>();
    for (let row = from; row < to; row += every) {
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
      marks = { overlays, layout, resolved: resolveOverlays(overlays, layout.rows, id => bars.get(id)) };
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

  function placeAt(x: number, y: number) { return drawn && x >= NAME_GUTTER ? barAt(drawn.layout, drawn.paint, drawn.strip, x - NAME_GUTTER, y) : null; }
  function hoverAt(x: number, y: number): TimelineHover {
    const place = placeAt(x, y); if (place) return { text: state.describe(place), ofFrame: false };
    if (!drawn || x < NAME_GUTTER) return { text: null, ofFrame: false };
    const { strip } = drawn, time = strip.view[0] + (x - NAME_GUTTER) / strip.width * (strip.view[1] - strip.view[0]), row = state.layout.rows[Math.floor((y + strip.scroll) / strip.rowHeight)];
    const empty = emptyTimeAt(state.emptyTimes, time, row?.id);
    return { text: empty ? `${state.emptyNames[empty.kind]} · ${state.describeTimes(empty.from, empty.to)}` : null, ofFrame: true };
  }

  /** Puts a row, and a part of it, at the top. */
  function scrollTo(row: number, part: number) { scroll.scrollTop = Math.max(0, (row + part) * rowHeight()); }
  /** Another row height; the row at `y` of the plot stays where it is. */
  function setRowHeight(next: number | 'all', y: number) {
    if (next === shown.rowHeight) return;
    const at = (scroll.scrollTop + y) / rowHeight(); shown = { ...shown, rowHeight: next };
    host.resize(); scroll.scrollTop = Math.max(0, at * rowHeight() - y); host.schedule();
  }
  function resizeRows(asked: number, y: number) {
    const now = rowHeight(), next = Math.min(MOST_ROW, Math.max(LEAST_HAND_ROW, asked));
    // «All rows» may stand lower than a hand can go: from there a step can only make them higher.
    if (asked < now ? next < now : next > now) setRowHeight(next, y);
  }
  function holdRows() {
    const { rowHeight: height } = shown, top = scroll.scrollTop;
    return () => { setRowHeight(height, 0); scroll.scrollTop = top; };
  }
  /** What stands now, also before the next frame has drawn it. */
  function read(): TimelineViewState {
    // Off the page a box has no scroll place any more.
    if (!scroll.isConnected) return { ...shown, time: host.view(), topRowId: view.get().topRowId };
    return { time: host.view(), topRowId: state.layout.rows[Math.floor(scroll.scrollTop / rowHeight())]?.id ?? shown.topRowId, rowHeight: shown.rowHeight };
  }
  /** One whole move of the view that no gesture makes: a button or a call. */
  function move<T>(by: MovedBy, run: () => T): T {
    host.stopMoving(); view.moving('start', by, read());
    const result = run(); view.moving('end', by, read()); return result;
  }
  function apply(next: Partial<TimelineViewState>) {
    if (next.rowHeight !== undefined) setRowHeight(next.rowHeight === 'all' ? 'all' : Math.min(MOST_ROW, Math.max(LEAST_HAND_ROW, next.rowHeight)), 0);
    if (next.topRowId !== undefined) { const row = next.topRowId === null ? 0 : rowNumber(next.topRowId); if (row !== undefined) scrollTo(row, 0); shown = { ...shown, topRowId: next.topRowId }; }
    if (next.time === null) host.showAll(); else if (next.time) host.setView([next.time[0], next.time[1]]);
  }
  function revealPlace({ chunk, bar, row }: BarPlace) {
    const start = itemAt(chunk.start, bar), end = itemAt(chunk.end, bar), [from, to] = host.view(), seen = start < to && end > from;
    host.reveal(row * rowHeight(), rowHeight(), seen ? (from + to) / 2 : (start + end) / 2);
  }
  function revealBar(id: string) {
    const bar = placesOf(state.layout, id), top = scroll.scrollTop / rowHeight();
    const row = bar?.rows.reduce<number | undefined>((best, next) => best === undefined || Math.abs(next - top) < Math.abs(best - top) ? next : best, undefined);
    if (!bar || row === undefined) return false;
    revealPlace({ ...bar, row }); return true;
  }
  function onFrame() {
    if (!drawn) return;
    const top = drawn.strip.scroll / drawn.strip.rowHeight, row = state.layout.rows[Math.floor(top)];
    // Without rows there is no place to note: the one asked for waits for them.
    if (row) topPart = top - Math.floor(top);
    shown = { ...shown, time: host.view(), topRowId: row?.id ?? shown.topRowId }; view.report(shown);
  }

  const host = createTimelineHost(elements, {
    gutter: NAME_GUTTER, ground: GROUND, gestureOf: (event, part) => { const asked = state.gestureOf?.(event, part); return asked === undefined ? analysisGesture(event, part) : asked; }, leastSpan: () => state.leastSpan,
    analysis: { onRange: range => { state.onRange(range); }, rowHeight, resizeRows, holdRows, onMoving: phase => { view.moving(phase, 'person', read()); } }, coarse: () => rowHeight() < LEAST_HAND_ROW, sharpen,
    domain: () => state.data.domain, contentHeight: () => state.layout.rows.length * rowHeight(), boxHeight: () => state.height,
    ticks: (time, width) => timelineTicks(time, width, state.formatTick), restyle: () => { colors = null; sheets.clear(); },
    drawHeader: () => {}, drawRows, drawnNothing: () => { drawn = null; }, drawMarks, drawSelection, hoverAt, marked: () => state.overlays.length > 0 || state.selectedId !== null || focus !== null,
    press: (x, y) => { focus = null; sayFocus(); const place = placeAt(x, y); state.onSelect(place ? place.chunk.barId(place.bar) : null); host.schedule(false); },
    onFrame, onHover: text => { state.onHover(text); },
  }, { mode: false, range: first.range, onSelect: () => {} });
  host.restart(shown.time ? [shown.time[0], shown.time[1]] : undefined);
  const start = shown.topRowId === null ? undefined : rowNumber(shown.topRowId); if (start !== undefined) scrollTo(start, 0);
  const detach = view.attach({ apply: (next, by) => { move(by, () => { apply(next); }); }, revealBar: (id, by) => move(by, () => revealBar(id)) });

  /** The row to put at the top of other rows: the one that was there, else the next of the old ones that is still there. */
  function sameTop(old: TimelineLayout['rows']): number | undefined {
    if (shown.topRowId === null) return undefined;
    const own = rowNumber(shown.topRowId); if (own !== undefined) return own;
    for (let i = old.findIndex(row => row.id === shown.topRowId); i >= 0 && i < old.length; i++) { const row = rowNumber(itemAt(old, i).id); if (row !== undefined) { topPart = 0; return row; } }
    return undefined;
  }
  function update(next: TimelineState) {
    const last = state;
    // It would give the range of the old query to the new one.
    if (next.data.revision !== last.data.revision) host.letDragGo();
    state = next;
    if (next.data.revision !== last.data.revision) {
      // Another query: nothing of the old one stays to be hit, and the place starts again. That is no move of the view to go back over.
      view.revision = next.data.revision; shown = view.initial; topPart = 0; focus = null; drawn = null; colors = null;
      host.restart(shown.time ? [shown.time[0], shown.time[1]] : undefined);
      scrollTo((shown.topRowId === null ? undefined : rowNumber(shown.topRowId)) ?? 0, 0);
      view.keep(read());
    } else {
      if (next.layout !== last.layout) {
        if (focus) {
          const same = placesOf(next.layout, focus.chunk.barId(focus.bar)), row = rowNumber(itemAt(last.layout.rows, focus.row).id);
          focus = same?.rows.length ? { ...same, row: row !== undefined && same.rows.includes(row) ? row : itemAt(same.rows, 0) } : null;
        }
        host.resize();
        if (next.layout.rows !== last.layout.rows) scrollTo(sameTop(last.layout.rows) ?? 0, topPart);
        host.schedule();
      }
      if (next.data.domain[0] !== last.data.domain[0] || next.data.domain[1] !== last.data.domain[1] || next.leastSpan !== last.leastSpan) host.setView([...host.view()]);
      if (next.emptyTimes !== last.emptyTimes || next.nameOf !== last.nameOf) host.schedule();
      if (next.height !== last.height) host.resize();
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
    leave: () => { view.keep(read()); },
    /** The keyboard's place after a key, brought into sight. */
    moveFocus(key: FocusKey) {
      focus = focus ? stepFocus(state.layout, focus, key) : firstFocus(state.layout, Math.floor(scroll.scrollTop / rowHeight()), host.view());
      if (focus) { revealPlace(focus); host.schedule(false); }
      sayFocus();
    },
    focus: () => focus,
    clearFocus() { if (focus) { focus = null; host.schedule(false); sayFocus(); } },
    /** The bar under a place of the page, and the place of the page a bar is at. */
    barAtPoint(clientX: number, clientY: number) { const box = canvas.getBoundingClientRect(); return placeAt(clientX - box.left, clientY - box.top); },
    pointOf(place: BarPlace) {
      const box = canvas.getBoundingClientRect(), bar = drawn && barBox(drawn.layout, drawn.strip, place);
      return bar ? { x: box.left + NAME_GUTTER + Math.max(0, bar.x) + 4, y: box.top + Math.max(0, bar.y + bar.height / 2) } : null;
    },
    rowAt: (clientY: number) => Math.floor((clientY - canvas.getBoundingClientRect().top + scroll.scrollTop) / rowHeight()),
    clearHover: host.clearHover, dragging: host.dragging, dropDrag: host.dropDrag,
    destroy() { focus = null; sayFocus(); host.destroy(); detach(); for (const label of labels) label.remove(); },
  };
}

import { readColorToken, type ThemeColorToken } from '@ap/ui/theme';
import { paintRangeBand } from '../chartMarks';
import { HEADER_HEIGHT } from '../laneTimelineGeometry';
import { timeWheelAction } from '../input/chartActions';
import { canHold, holdPointer, type HeldHand } from '../input/heldHand';
import { RANGE_BRUSH_DRAG_THRESHOLD, type AxisRange } from '../useRangeBrush';
import { plainGesture, type GestureOf, type TimelineGesture, type TimelinePart } from './timelineGestures';
import type { TimelineColor } from './timelinePalette';
import type { ViewHold } from './timelineView';
import { clampTimeRange, panTimeRange, wheelTurn, wheelZoomFactor, zoomTimeRange } from './timelineWheel';

export type PlotRaster = { origin: number; columns: number };
type CanvasSize = { width: number; height: number; columns: number; lines: number };

/** The time, size and scroll one frame is drawn with. */
export type TimelineFrame = { view: [number, number]; /** Width of the row names, left of the plot. */ gutter: number; width: number; plotWidth: number; height: number; scroll: number; /** Canvas px per CSS px. */ ratio: number; raster?: PlotRaster; canvas?: CanvasSize };
/** A tick of the time axis. */
export type AxisTick = { time: number; text: string };
export type TimelineElements = {
  root: HTMLElement; scroll: HTMLDivElement; canvas: HTMLCanvasElement; overlay: HTMLCanvasElement; axis: HTMLCanvasElement;
  spacer: HTMLDivElement; tooltip: HTMLDivElement;
};
/** The opt-in range brush (#1860). While `mode` is on, a drag picks a time range instead of panning. */
export type TimelineBrush = { mode: boolean; range: AxisRange | null; onSelect: (from: number, to: number) => void };
/** `ofFrame`: `true` drops the text when the next frame differs (a bin of pixels); `'recheck'` judges the resting pointer again in that frame. */
export type TimelineHover<H = string> = { text: H | null; ofFrame: boolean | 'recheck' };

export type TimelineSnapHit = { time: number };
export type TimelineRangeSnap = {
  enabled: () => boolean;
  at: (clientX: number, clientY: number, time: number) => TimelineSnapHit | null;
  show: (anchor: TimelineSnapHit | null, moving: TimelineSnapHit | null) => void;
};

/**
 * What a timeline shows. The host asks for everything at use, so a scene only keeps its latest values. `domain`, `contentHeight`,
 * `boxHeight` and `restyle` are called while the host is being created; the rest only from a later frame or event.
 */
export type TimelineScene<H = string> = {
  /** Width kept for the row names. */
  gutter: number;
  /** Aligns the plot clip and pointer boundary to the first raster column. */
  pixelPlot?: boolean;
  /** An optional column after the plot, measured in CSS pixels. */
  right?: {
    width: (available: number) => number;
    header: (ctx: CanvasRenderingContext2D, frame: TimelineFrame) => void;
    rows: (ctx: CanvasRenderingContext2D, frame: TimelineFrame) => void;
    hover: (x: number, y: number) => TimelineHover<H>;
  };
  /** Which gesture an event starts. Omitted, a drag moves the time and Ctrl+wheel zooms it. */
  gestureOf?: GestureOf;
  /** What an analysis timeline has beyond that. With it, a drag that is cancelled puts back what was there before it. Omitted, only the brush picks a range. */
  analysis?: {
    /** Runs a whole input before reporting its move boundaries. */
    during: <T>(run: () => T) => T;
    /** The range under a drag while it moves, and the earlier one when the drag is cancelled. */
    onRange: (range: AxisRange | null) => void;
    rowHeight: () => number;
    /** Another row height; the row at `y` of the plot stays there. */
    resizeRows: (height: number, y: number) => void;
    /** Notes the row height and the scroll place. Returns the way back to them. */
    holdRows: () => () => void;
    take: (restore: () => void, release: () => void) => ViewHold | undefined;
    beginWheel: () => boolean;
    endWheel: () => void;
    endKey: () => void;
    onViewChange?: (offset?: number | null) => void;
    snap?: TimelineRangeSnap;
  };
  /** The shortest time the view goes to, 1 ms when omitted. A shorter one is widened around its middle. */
  leastSpan?: () => number | undefined;
  /** Drops the exact strip being prepared for the previous view. */
  moved?: () => void;
  /** Advances the exact strip after movement stops and requests a draw when it is ready. */
  sharpen?: (frame: TimelineFrame) => 'draw' | 'done' | 'continue';
  /** Prepares another slice of window records and reports whether work remains. */
  warm?: () => boolean;
  domain: () => readonly [number, number];
  /** Height of all rows. */
  contentHeight: () => number;
  /** Height asked for, header included. */
  boxHeight: () => number | undefined;
  /** The ticks for this time over this width, from the left. One that has no room is left out. */
  ticks: (view: [number, number], plotWidth: number) => readonly AxisTick[];
  /** Named labels must fit at their natural width. */
  naturalTicks?: () => boolean;
  /** Drops what was made from resolved colours or the size. */
  restyle: (color: TimelineColor, ratio: number, appearanceChanged: boolean) => void;
  /** Draws in the axis band under the tick labels; null when the axis has no 2d context. */
  drawHeader: (ctx: CanvasRenderingContext2D | null, frame: TimelineFrame) => void;
  /** Draws the rows, clipped to the plot. Returns whether what it shows differs from its last frame for another reason than `frame`. */
  drawRows: (ctx: CanvasRenderingContext2D, frame: TimelineFrame, style: CSSStyleDeclaration) => boolean;
  /** The rows could not be drawn: nothing on screen can be hit. */
  drawnNothing: () => void;
  /** The colour under the rows. With it their canvas is opaque, which the browser lays over the page faster. Omitted, the page shows through. */
  ground?: ThemeColorToken;
  /** Whether the overlay canvas has anything but the range band to show. Empty it is taken off the page, which spares the browser a layer as large as the rows. Omitted, it always stays. */
  marked?: () => boolean;
  /** Drawn on the overlay canvas, under and over the range band. */
  drawMarks: (ctx: CanvasRenderingContext2D, frame: TimelineFrame) => void;
  drawSelection: (ctx: CanvasRenderingContext2D, frame: TimelineFrame) => void;
  /** The last step of every paint of rows or marks: what stands on the canvases is complete. `marked`: whether anything stands above the rows. */
  complete?: (marked: boolean) => void;
  /** Both take a place on the canvas and are asked only while a frame is on screen. */
  hoverAt: (x: number, y: number) => TimelineHover<H>;
  sameHover?: (a: H, b: H) => boolean;
  /** When true, React commits the tooltip text and calls `setTooltipText` instead of deriving emptiness from `H`. */
  externalTooltipText?: boolean;
  /** Whether the painted picture can recheck a stationary pointer without weighing bars. */
  exactHits?: () => boolean;
  press: (x: number, y: number) => void;
  hasAxisPress?: () => boolean;
  axisPress?: (time: number, frame: TimelineFrame) => void;
  /** A frame was drawn. */
  painted?: (frame: TimelineFrame) => void;
  /** The timeline container resized or its scrollbar changed. */
  onResize?: (plotWidth: number, plotGutter: number, raster?: PlotRaster) => void;
  /** The offset supplied by the scene. `null` means there is no box to draw. */
  look?: (restore?: boolean) => number | null;
  box?: { visible: () => boolean; restore: () => number | null };
  onHover: (text: H | null) => void;
};

export function plotColumn(x: number, { origin, columns }: PlotRaster, ratio: number) {
  if (x < origin / ratio) return -1;
  if (x >= (origin + columns) / ratio) return columns;
  // Multiplying a CSS edge back by DPR can round to the other side.
  return Math.max(0, Math.min(columns - 1, Math.floor(x * ratio) - origin));
}
function containsPlotPoint(frame: TimelineFrame, x: number, y: number) {
  return x >= frame.gutter && x < frame.width && y >= 0 && y < frame.height;
}
export function plotEnd(frame: TimelineFrame) {
  const { raster, ratio } = frame;
  return raster ? (raster.origin + raster.columns) / ratio : frame.gutter + frame.plotWidth;
}
export const hasRight = (frame: TimelineFrame) => plotEnd(frame) < frame.width;

export const columnCentre = (column: number, raster: PlotRaster, ratio: number) => (raster.origin + column + 0.5) / ratio;

/** Clips to the plot while `draw` runs. */
export function inPlot(ctx: CanvasRenderingContext2D, frame: TimelineFrame, draw: () => void) {
  ctx.save(); ctx.beginPath(); ctx.rect(frame.gutter, 0, plotEnd(frame) - frame.gutter, frame.height); ctx.clip();
  draw();
  ctx.restore();
}
/** The height of the rows in a timeline of this height (360 px when it is not given), its axis taken off. */
export const plotHeight = (boxHeight: number | undefined) => Math.max(24, (boxHeight !== undefined && Number.isFinite(boxHeight) ? boxHeight : 360) - HEADER_HEIGHT);
/** How long the view must rest before drawing the exact picture. */
const REST_MS = 120;
/** One px of a drag that zooms. */
const DRAG_ZOOM = 0.01;
/** One turn of the wheel on the row height. */
export const ROW_STEP = 1.15;
export const timelineX = (frame: TimelineFrame) => {
  const { view: [from, to], gutter: left, plotWidth: span } = frame;
  const end = plotEnd(frame);
  return (time: number) => time === to ? end : left + (time - from) / (to - from) * span;
};
export const canvasFont = (style: CSSStyleDeclaration) => `${style.fontSize || '12px'} ${style.fontFamily || 'sans-serif'}`;

/**
 * Owns the visible time, gestures, canvas sizes, theme colours, the time axis, the range band and frame scheduling. No React state, and
 * no knowledge of what a row or a bar is: the scene draws those.
 */
export function createTimelineHost<H = string>({ root, canvas, overlay, axis, scroll, spacer, tooltip }: TimelineElements, scene: TimelineScene<H>, firstBrush: TimelineBrush | null) {
  let brush = firstBrush; const { gutter, analysis, gestureOf = plainGesture } = scene;
  // The range under an unfinished brush drag (time, in drag order); drawn instead of the committed range until the pointer lifts.
  let brushDraft: [number, number] | null = null;
  const whole = (): [number, number] => { const [from, to] = scene.domain(); return [from, to]; };
  let view: AxisRange = whole();
  // A whole view follows the domain. The numeric range above is the transform for this frame.
  let savedTime: AxisRange | null = null;
  let width = 600; let height = 320; let raf: number | null = null; let destroyed = false;
  let axisDirty = true; let dataDirty = true; let overlayDirty = true;
  let size: { ratio: number; contentHeight: number; right: number; plot: ReturnType<typeof plotGeometry> } | undefined;
  /** The frame on screen; null until the current rows have been painted, which closes every hit and gesture. */
  let drawn: (TimelineFrame & { canvas: CanvasSize }) | null = null;
  let hoverOfFrame: TimelineHover['ofFrame'] | 'deferred' = false;
  let hoverPoint: { clientX: number; clientY: number } | null = null;
  type Drag = {
    pointer: number; /** The canvas that holds the pointer. */ on: HTMLCanvasElement; part: TimelinePart; /** Decided when the pointer went down, by its keys. */ gesture: TimelineGesture;
    x: number; y: number; lastX: number; lastY: number; altHeld: boolean;
    time: number; anchorSnap: TimelineSnapHit | null; movingSnap: TimelineSnapHit | null;
    view: [number, number]; plotWidth: number; plotLeft: number; moved: boolean; axisPress: boolean;
    /** The range to go back to when the drag is cancelled. */ range: AxisRange | null; rowHeight: number; hold?: ViewHold;
    stopAlt?: () => void;
  };
  let drag: Drag | null = null;
  let tooltipFrame: number | null = null;
  let lastHover: H | null = null;
  /** Whether the host currently considers the pointer hover open (independent of DOM `tooltip.hidden`). */
  let hoverOpen = false;
  let tooltipText = '';
  let tooltipHasText = false;
  const sameHover = (a: H | null, b: H | null) => a === b || (a !== null && b !== null && Boolean(scene.sameHover?.(a, b)));
  function syncTooltip() { tooltip.hidden = !hoverOpen || !tooltipHasText; }
  function setDirectTooltipText(value: H | null) {
    if (scene.externalTooltipText) return;
    tooltipText = typeof value === 'string' ? value : '';
    tooltipHasText = tooltipText.length > 0;
  }
  // Resolved once per theme/resize, never once per bar.
  let resolved = new Map<string, string>();
  const paletteColor: TimelineColor = (token, variable) => {
    const key = variable ? `${variable}:${token}` : token;
    const cached = resolved.get(key);
    if (cached) return cached;
    const channels = variable && /^(\d+)\s+(\d+)\s+(\d+)$/u.exec(getComputedStyle(root).getPropertyValue(variable).trim());
    const rgb = channels && channels.slice(1).map(Number);
    const value = rgb && rgb.every(channel => channel <= 255) ? `rgb(${rgb.join(',')})` : readColorToken(token, root);
    resolved.set(key, value);
    return value;
  };
  const color = (token: ThemeColorToken) => paletteColor(token);
  let fontNow: string | null = null;
  /** The font of the canvas texts, read once per theme/resize: reading it after the page changed makes the browser work out all styles there and then. */
  const font = () => fontNow ??= canvasFont(getComputedStyle(root));
  function restyle(appearanceChanged: boolean) { resolved = new Map(); fontNow = null; scene.restyle(paletteColor, size?.ratio ?? sharp(), appearanceChanged); schedule(); }
  /** `data` redraws axis, data layer and overlay layer; otherwise only the overlay layer. One frame serves both. */
  function schedule(data = true) {
    if (data) axisDirty = dataDirty = true; else overlayDirty = true;
    request();
  }
  function request() {
    if (!destroyed && raf === null) raf = requestAnimationFrame(frame);
  }
  let boxOpen = false;
  /** A reopened box returns its restored offset, an open one needs a read, and a closed one has no offset. */
  function openBox(restore: boolean) {
    if (!scene.box?.visible()) { boxOpen = false; return null; }
    if (boxOpen) return undefined;
    if (!restore) return null;
    boxOpen = true; stand();
    const offset = scene.box.restore();
    schedule();
    return offset;
  }
  /**
   * A visible panel resize moves the picture. Mount, reopen, restart, DPR and changes to content height stand.
   * An unchanged measurement leaves the pending frame alone.
   */
  function resize(appearanceChanged = false) {
    const contentHeight = scene.contentHeight(); const nextHeight = plotHeight(scene.boxHeight());
    // Layout of the rows can add or remove the scrollbar before the outer box changes.
    if (nextHeight !== height || !size) scroll.style.height = `${nextHeight}px`;
    if (spacer.style.height !== `${contentHeight}px`) spacer.style.height = `${contentHeight}px`;
    const clientWidth = scroll.clientWidth;
    // clientWidth and offsetWidth round away the same fraction. Their difference is the scrollbar and borders.
    const fractionalWidth = scene.pixelPlot && scroll.offsetWidth > 0
      ? scroll.getBoundingClientRect().width - (scroll.offsetWidth - clientWidth) : 0;
    const nextWidth = (fractionalWidth > 0 ? fractionalWidth : clientWidth || scroll.getBoundingClientRect().width) || 600;
    const ratio = sharp(), widthChanged = nextWidth !== width, heightChanged = nextHeight !== height;
    const right = scene.right?.width(nextWidth - gutter) ?? 0;
    const sameRatio = size?.ratio === ratio, sameContent = size?.contentHeight === contentHeight;
    if (!widthChanged && !heightChanged && sameRatio && sameContent && right === size?.right) {
      if (appearanceChanged) restyle(true);
      return;
    }
    width = nextWidth; height = nextHeight;
    const plot = plotGeometry(ratio, right);
    size = { ratio, contentHeight, right, plot };
    // Rows that fit leave nothing to scroll here: the wheel goes on to the panel or page instead of stopping at this box.
    scroll.style.overscrollBehavior = contentHeight > height ? '' : 'auto';
    scene.onResize?.(plot.plotWidth, plot.gutter, plot.raster);
    // A height resize can also change fitted row heights. Content alone can change width through the scrollbar.
    const panelResized = heightChanged || (widthChanged && sameContent);
    if (panelResized && sameRatio && drawn && (!scene.box || (boxOpen && scene.box.visible()))) moved();
    else stand();
    restyle(appearanceChanged);
  }
  let resting: ReturnType<typeof setTimeout> | null = null;
  // An optional observer sees the same completed picture, including rest transitions with no repaint.
  let inspect: ((frame: TimelineFrame | null) => void) | undefined;
  function inspectSoon() { if (inspect) request(); }
  let moving = false, prepares = false, lastMoveAt = 0;
  function stopWork() {
    if (resting !== null) clearTimeout(resting);
    resting = null;
  }
  function stand() {
    stopWork();
    moving = false;
  }
  function moved() {
    if (destroyed || !scene.sharpen) return;
    stopWork();
    moving = true;
    lastMoveAt = performance.now();
    scene.moved?.();
  }
  function sharpen() {
    resting = null;
    const offset = scene.look?.(false);
    if (offset === null) { stand(); return; }
    const result = scene.sharpen?.(nextFrame(offset));
    if (result === 'continue') resting = setTimeout(sharpen, 0);
    else {
      moving = false;
      if (result === 'draw') schedule();
      else { prepare(prepares); inspectSoon(); }
    }
  }
  function warm() {
    resting = null;
    if (scene.look?.(false) !== null && scene.warm?.()) resting = setTimeout(warm, 0);
  }
  function prepare(needed: boolean) {
    prepares = needed;
    if (!needed && !(inspect && moving)) { stand(); return; }
    if (resting === null) {
      if (moving) resting = setTimeout(sharpen, Math.max(0, Math.ceil(REST_MS - (performance.now() - lastMoveAt))));
      else if (needed && scene.warm) resting = setTimeout(warm, 0);
    }
  }
  const sharp = () => Math.max(1, window.devicePixelRatio || 1);
  function canvasSize(w: number, h: number, ratio: number): CanvasSize {
    if (!scene.pixelPlot) return { width: w, height: h, columns: Math.round(w * ratio), lines: Math.round(h * ratio) };
    const columns = Math.floor(w * ratio), lines = Math.floor(h * ratio);
    return { width: columns / ratio, height: lines / ratio, columns, lines };
  }
  function plotGeometry(ratio: number, right = 0) {
    const canvas = canvasSize(width, height, ratio);
    const origin = scene.pixelPlot ? Math.round(gutter * ratio) : 0;
    const raster = scene.pixelPlot ? { origin, columns: Math.max(0, canvas.columns - origin - Math.round(right * ratio)) } : undefined;
    return { canvas, raster, width: canvas.width, height: canvas.height, gutter: raster ? origin / ratio : gutter,
      plotWidth: raster ? raster.columns / ratio : width - gutter };
  }
  /** An empty canvas of this size, or one full of `ground`. */
  function setup(target: HTMLCanvasElement, { width, height, columns, lines }: CanvasSize, ratio: number, ground?: ThemeColorToken) {
    const ctx = target.getContext('2d'), fits = target.width === columns && target.height === lines;
    const resize = !fits || (!ground && typeof ctx?.reset !== 'function');
    if (resize) { target.width = columns; target.height = lines; }
    else if (!ground) ctx?.reset();
    if (resize || scene.pixelPlot) {
      const w = `${width}px`, h = `${height}px`;
      if (target.style.width !== w) target.style.width = w;
      if (target.style.height !== h) target.style.height = h;
    }
    if (!ctx) return ctx;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    if (ground) { ctx.fillStyle = color(ground); ctx.fillRect(0, 0, width, height); } else ctx.clearRect(0, 0, width, height);
    return ctx;
  }
  function nextFrame(offset = scene.look?.() ?? 0) {
    const ratio = size?.ratio ?? sharp();
    return { view: [...view] as [number, number], scroll: offset, ratio, ...(size?.plot ?? plotGeometry(ratio)) };
  }
  const inRight = (x: number, frame: TimelineFrame) => hasRight(frame) && x >= plotEnd(frame);
  const hoverAt = (x: number, y: number, frame: TimelineFrame) =>
    inRight(x, frame) && scene.right ? scene.right.hover(x, y) : scene.hoverAt(x, y);
  function discardFrame() {
    stand(); drawn = null; scene.drawnNothing(); inspect?.(null);
    closeTooltip();
  }
  function frame() {
    if (destroyed) return;
    // Any redraw requested while preparing the box is served by this frame.
    const offset = scene.box ? scene.look?.() : undefined;
    raf = null;
    if (offset === null) {
      discardFrame();
      axisDirty = dataDirty = overlayDirty = true;
      return;
    }
    if (offset !== undefined && drawn && offset !== drawn.scroll) dataDirty = true;
    if (!dataDirty && !axisDirty && !overlayDirty) { inspect?.(drawn); return; }
    const next = dataDirty || !drawn ? nextFrame(offset) : drawn;
    if (!dataDirty) {
      if (axisDirty) drawAxis(next);
      if (overlayDirty) { overlayDirty = false; drawOverlay(next); }
      inspect?.(drawn);
      return;
    }
    dataDirty = overlayDirty = false;
    const last = drawn, changed = drawData(next);
    drawOverlay(next);
    if (drawn !== next) return;
    scene.painted?.(next);
    if (destroyed) return;
    inspect?.(next);
    if (drawn === next && hoverOfFrame && last) refreshHover(last, next, changed);
  }
  function drawAxis(next: TimelineFrame & { canvas: CanvasSize }) {
    axisDirty = false;
    const { height, lines } = canvasSize(0, HEADER_HEIGHT, next.ratio);
    const canvas = { ...next.canvas, height, lines };
    if (next.raster && height !== HEADER_HEIGHT) axis.style.marginBottom = `${HEADER_HEIGHT - height}px`;
    else if (axis.style.marginBottom) axis.style.marginBottom = '';
    const header = setup(axis, canvas, next.ratio);
    if (header) drawTicks(header, next);
    const frame = next.raster ? { ...next, canvas, height: canvas.height } : next;
    scene.drawHeader(header, frame);
    if (header && hasRight(frame)) scene.right?.header(header, frame);
  }
  function drawData(next: TimelineFrame & { canvas: CanvasSize }) {
    const ctx = setup(canvas, next.canvas, next.ratio, scene.ground);
    const style = getComputedStyle(root);
    if (axisDirty) drawAxis(next);
    if (!ctx) { discardFrame(); return false; }
    let changed = false;
    inPlot(ctx, next, () => { changed = scene.drawRows(ctx, next, style); });
    if (hasRight(next)) scene.right?.rows(ctx, next);
    drawn = next;
    return changed;
  }
  function refreshHover(last: TimelineFrame, next: TimelineFrame, changed: boolean) {
    const deferred = hoverOfFrame === 'deferred';
    const movedView = last.view[0] !== next.view[0] || last.view[1] !== next.view[1] || last.scroll !== next.scroll;
    const resized = last.width !== next.width || last.height !== next.height || plotEnd(last) !== plotEnd(next);
    if (movedView || (hoverOfFrame === true ? changed || resized : !hoverOpen && !deferred)) { dropHover(); return; }
    if (hoverOfFrame === true || (!deferred && !changed && !resized)) return;
    if (!hoverPoint || drag) { dropHover(); return; }
    if (scene.exactHits?.() === false) {
      if (!deferred) {
        hoverOfFrame = 'deferred';
        hoverOpen = false;
        lastHover = null;
        setDirectTooltipText(null);
        syncTooltip();
        scene.onHover(null);
      }
      return;
    }
    recheckTooltip(next, hoverPoint, resized);
  }
  function recheckTooltip(frame: TimelineFrame, point: NonNullable<typeof hoverPoint>, resized = false) {
    const bounds = canvas.getBoundingClientRect(), x = point.clientX - bounds.left, y = point.clientY - bounds.top;
    const hit = containsPlotPoint(frame, x, y) ? hoverAt(x, y, frame) : null;
    if (!hit || hit.text === null) { dropHover(); return; }
    hoverOfFrame = hit.ofFrame;
    hoverOpen = true;
    const renewed = !sameHover(lastHover, hit.text);
    if (renewed) { lastHover = hit.text; setDirectTooltipText(hit.text); scene.onHover(hit.text); }
    syncTooltip();
    if (renewed || resized) placeTooltip(point.clientX, point.clientY);
  }
  function drawTicks(header: CanvasRenderingContext2D, next: TimelineFrame) {
    const { gutter, plotWidth } = next, x = timelineX(next);
    header.font = font();
    // eslint-disable-next-line shadcn/no-raw-colors -- canvas reads a theme token by name (color()), not a class string
    header.fillStyle = color('text-secondary'); header.textBaseline = 'middle';
    let previousEnd = gutter;
    const naturalWidth = scene.naturalTicks?.();
    for (const { time: tick, text } of scene.ticks(next.view, plotWidth)) {
      const measured = header.measureText(text).width;
      if (naturalWidth && measured > plotWidth) continue;
      const textWidth = Math.min(plotWidth, measured);
      const left = Math.max(gutter, Math.min(gutter + plotWidth - textWidth, x(tick) - textWidth / 2));
      if (left < previousEnd) continue;
      header.fillText(text, left, 14, plotWidth); previousEnd = left + textWidth + 12;
    }
  }
  /** Marks, the range band, then the selection outline, on a canvas above the data layer: the outline is never covered by a later mark. */
  function drawOverlay(next: TimelineFrame & { canvas: CanvasSize }) {
    const band = brushDraft ?? brush?.range;
    const top = band || scene.marked?.() !== false ? setup(overlay, next.canvas, next.ratio) : null;
    overlay.hidden = !top;
    if (!top) { scene.complete?.(false); return; }
    scene.drawMarks(top, next);
    if (band) inPlot(top, next, () => {
      const x = timelineX(next);
      paintRangeBand(top, color('chart-selection-outline'), x(Math.min(band[0], band[1])), x(Math.max(band[0], band[1])), next.height);
    });
    scene.drawSelection(top, next);
    scene.complete?.(true);
  }
  function clearHover() { hoverOpen = false; lastHover = null; setDirectTooltipText(null); hoverOfFrame = false; hoverPoint = null; syncTooltip(); }
  function dropHover() { clearHover(); scene.onHover(null); }
  function closeTooltip() { if (lastHover !== null || hoverOfFrame === 'deferred') dropHover(); }
  function setTooltipText(text: string) {
    const changed = text !== tooltipText;
    tooltipText = text;
    tooltipHasText = text.length > 0;
    syncTooltip();
    if (changed && hoverOpen && tooltipHasText && hoverPoint) placeTooltip(hoverPoint.clientX, hoverPoint.clientY);
  }
  function placeTooltip(clientX: number, clientY: number) {
    // Fix the width before measuring: shrink-to-fit would collapse it against the right-edge clamp (UX #576 U1).
    tooltip.style.width = 'min(320px, calc(100vw - 16px))';
    const place = () => {
      const tipWidth = tooltip.offsetWidth || 320; const tipHeight = tooltip.offsetHeight || 80;
      const flip = clientX + 12 + tipWidth > window.innerWidth - 8;
      const left = flip ? clientX - 12 - tipWidth : clientX + 12;
      tooltip.style.left = `${Math.max(8, Math.min(window.innerWidth - tipWidth - 8, left))}px`;
      tooltip.style.top = `${Math.max(8, Math.min(window.innerHeight - tipHeight - 8, clientY + 12))}px`;
    };
    place();
    if (tooltipFrame !== null) cancelAnimationFrame(tooltipFrame);
    tooltipFrame = requestAnimationFrame(() => { tooltipFrame = null; place(); });
  }
  function inBounds(range: readonly [number, number]): [number, number] {
    return clampTimeRange(range, whole(), scene.leastSpan?.() ?? 0);
  }
  function setView(next?: AxisRange | null) {
    const requested = next === undefined ? savedTime : next;
    const time = requested === null ? whole() : inBounds(requested), changed = time[0] !== view[0] || time[1] !== view[1];
    // A pan or zoom clamped to the same whole picture leaves it whole.
    if (requested === null || changed || savedTime !== null) savedTime = requested === null ? null : time;
    if (next !== undefined || changed) closeTooltip();
    if (changed) { view = time; moved(); }
    schedule();
  }
  function zoom(factor: number, anchor = 0.5, from: readonly [number, number] = view) {
    setView(zoomTimeRange(from, factor, anchor, scene.domain(), scene.leastSpan?.()));
  }
  const partAt = (event: MouseEvent): TimelinePart | null => {
    const onAxis = event.currentTarget === axis;
    const frame = drawn;
    const bounds = (onAxis && frame?.raster ? axis : canvas).getBoundingClientRect();
    const x = event.clientX - bounds.left;
    if (!frame?.raster) return onAxis ? (x < gutter ? null : 'axis') : x < gutter ? 'names' : 'plot';
    if (x < 0 || x >= frame.width || event.clientY < bounds.top || event.clientY >= bounds.top + (onAxis ? Number.parseFloat(axis.style.height) : frame.height)) return null;
    if (inRight(x, frame)) return !onAxis && event.type === 'wheel' ? 'names' : null;
    if (onAxis) return x < frame.gutter ? null : 'axis';
    return x < frame.gutter ? 'names' : 'plot';
  };
  function wheel(event: WheelEvent) {
    // Preserve vertical trackpad/document scrolling unless the user requests a gesture of the chart.
    const part = partAt(event), gesture = part && gestureOf(event, part);
    // Browsers turn Shift+wheel sideways, some of them only in the scroll it causes.
    const turn = wheelTurn(event, Boolean(analysis));
    const time = timeWheelAction(gesture);
    const rows = analysis && (gesture === 'rows.zoom' || gesture === 'both.zoom');
    if ((!time && !rows) || !turn) return;
    event.preventDefault();
    // A drag that is under way keeps the view to itself.
    if (!drawn || (analysis && (drag || !analysis.beginWheel()))) return;
    const bounds = canvas.getBoundingClientRect(), plotWidth = drawn.plotWidth;
    if (time === 'time.pan') setView(panTimeRange(view, turn, plotWidth));
    if (rows) analysis.resizeRows(analysis.rowHeight() * ROW_STEP ** -Math.sign(turn), event.clientY - bounds.top);
    if (time === 'time.zoom') {
      const anchor = event.clientX ? Math.max(0, Math.min(1, (event.clientX - bounds.left - drawn.gutter) / Math.max(1, plotWidth))) : 0.5;
      zoom(wheelZoomFactor(turn), anchor);
    }
    analysis?.onViewChange?.();
  }
  /** The time under a client x, clamped to the plot, in the given transform. */
  function timeAt(on: HTMLCanvasElement, clientX: number, tView: readonly [number, number], tPlotWidth: number, tPlotLeft: number) {
    const ratio = Math.max(0, Math.min(1, (clientX - on.getBoundingClientRect().left - tPlotLeft) / Math.max(1, tPlotWidth)));
    return tView[0] + ratio * (tView[1] - tView[0]);
  }
  const pick = ([a, b]: readonly [number, number]) => analysis?.onRange([Math.min(a, b), Math.max(a, b)]);
  function resolveRangeEnd(held: Drag, clientX: number, clientY: number, altHeld: boolean) {
    const raw = timeAt(scene.pixelPlot ? held.on : canvas, clientX, held.view, held.plotWidth, held.plotLeft);
    if (!altHeld && analysis?.snap?.enabled()) {
      const hit = analysis.snap.at(clientX, clientY, raw);
      if (hit && hit.time !== held.time) return { time: hit.time, snap: hit };
    }
    return { time: raw, snap: null };
  }
  function updateRangeDrag(held: Drag) {
    const { time, snap } = resolveRangeEnd(held, held.lastX, held.lastY, held.altHeld);
    held.movingSnap = snap;
    analysis?.snap?.show(held.anchorSnap, held.movingSnap);
    brushDraft = [held.time, time];
    schedule(false);
    pick(brushDraft);
  }
  const holds = ({ on, pointer }: Drag) => on.hasPointerCapture?.(pointer);
  let hand: HeldHand | undefined;
  function pointerDown(event: PointerEvent) {
    if (hoverOfFrame === 'deferred') clearHover();
    if (analysis && (event.isPrimary === false || !canHold(root, event))) return;
    // Another finger does not take over a drag the canvas still holds.
    if (!drawn || (drag && drag.pointer !== event.pointerId && holds(drag) !== false)) return;
    const part = partAt(event), gesture = part && gestureOf(event, part); if (!part || !gesture) return;
    // A drag that ended without a word leaves its band and its range behind. The range it gives back arrives only with the next render.
    const range = drag?.moved && drag.gesture === 'range.pick' ? drag.range : brush?.range ?? null;
    if (!analysis) dropDrag();
    const on = part === 'axis' ? axis : canvas;
    const from = analysis ? view : drawn.view, plotWidth = drawn.plotWidth, plotLeft = drawn.gutter;
    const rawTime = timeAt(drawn.raster ? on : canvas, event.clientX, from, plotWidth, plotLeft);
    const snapActive = gesture === 'range.pick' && analysis?.snap?.enabled() === true;
    const anchorSnap = snapActive && !event.altKey ? analysis?.snap?.at(event.clientX, event.clientY, rawTime) ?? null : null;
    const held: Drag = {
      pointer: event.pointerId, on, part, gesture, x: event.clientX, y: event.clientY, lastX: event.clientX, lastY: event.clientY, altHeld: event.altKey,
      time: anchorSnap ? anchorSnap.time : rawTime, anchorSnap, movingSnap: null, view: [...from], plotWidth, plotLeft, moved: false,
      range, rowHeight: analysis?.rowHeight() ?? 0,
      axisPress: event.button === 0 && part === 'axis' && gesture === 'time.zoom' && scene.hasAxisPress?.() === true,
    };
    if (analysis) {
      // The settings dialog gives its confirmation the first Escape before asking the attached view to cancel.
      const next = holdPointer(on, event, next => analysis.during(() => dragTo(held, next)), up => analysis.during(() => {
        if (drag !== held) return;
        hand = undefined;
        if (up) finishDrag(held, up);
        else dropDrag();
      }), { escape: false });
      if (!next) return;
      hand = next;
      drag = held;
      if (snapActive) {
        const onAlt = (keyEvent: KeyboardEvent) => {
          if (drag !== held) return;
          if (keyEvent.key !== 'Alt' && keyEvent.code !== 'AltLeft' && keyEvent.code !== 'AltRight') return;
          keyEvent.preventDefault();
          const nextAlt = keyEvent.type === 'keydown' ? true : keyEvent.altKey;
          if (nextAlt === held.altHeld) return;
          held.altHeld = nextAlt;
          if (held.moved) analysis.during(() => updateRangeDrag(held));
        };
        window.addEventListener('keydown', onAlt, true);
        window.addEventListener('keyup', onAlt, true);
        held.stopAlt = () => {
          window.removeEventListener('keydown', onAlt, true);
          window.removeEventListener('keyup', onAlt, true);
        };
      }
      if (ownsView(held)) {
        const rowsBack = analysis.holdRows();
        const timeBack = savedTime;
        held.hold = analysis.take(() => {
          rowsBack();
          setView(timeBack);
          analysis.onViewChange?.();
        }, () => releaseDrag(held));
        if (!held.hold) { releaseDrag(held); return; }
      }
    } else {
      drag = held;
      on.setPointerCapture?.(event.pointerId);
    }
    inspectSoon();
    hoverPoint = null;
    root.focus({ preventScroll: true });
  }
  function dragTo(held: Drag, event: PointerEvent) {
    held.lastX = event.clientX;
    held.lastY = event.clientY;
    held.altHeld = event.altKey;
    const byX = event.clientX - held.x, byY = event.clientY - held.y, { gesture } = held;
    if (held.axisPress && Math.abs(byY) > RANGE_BRUSH_DRAG_THRESHOLD) held.axisPress = false;
    if (!held.moved) {
      const far = analysis && gesture === 'press' ? Math.max(Math.abs(byX), Math.abs(byY)) : gesture === 'rows.zoom' ? Math.abs(byY) : gesture === 'both.zoom' ? Math.max(Math.abs(byX), Math.abs(byY)) : Math.abs(byX);
      if (far <= RANGE_BRUSH_DRAG_THRESHOLD) return;
      held.moved = true;
    }
    if (analysis && gesture === 'press') return;
    if (held.hold && !held.hold.start()) return;
    if (gesture === 'range.pick') { updateRangeDrag(held); return; }
    if (brush?.mode) { brushDraft = [held.time, timeAt(scene.pixelPlot ? held.on : canvas, event.clientX, held.view, held.plotWidth, held.plotLeft)]; schedule(false); return; }
    if (gesture === 'time.pan' || gesture === 'view.drag') { const offset = byX / Math.max(1, held.plotWidth) * (held.view[1] - held.view[0]); setView([held.view[0] - offset, held.view[1] - offset]); }
    // Right and down are nearer, as if the axis or the row were pulled longer.
    if (gesture === 'rows.zoom' || gesture === 'both.zoom') analysis?.resizeRows(held.rowHeight * Math.exp(byY * DRAG_ZOOM), held.y - canvas.getBoundingClientRect().top);
    if (gesture === 'time.zoom' || gesture === 'both.zoom') zoom(Math.exp(-byX * DRAG_ZOOM), (held.time - held.view[0]) / (held.view[1] - held.view[0]), held.view);
    analysis?.onViewChange?.();
  }
  function pointerMove(event: PointerEvent) {
    if (drag) {
      if (!analysis && event.pointerId === drag.pointer) dragTo(drag, event);
      return;
    }
    if (event.currentTarget !== canvas) return;
    const bounds = canvas.getBoundingClientRect();
    const x = event.clientX - bounds.left, y = event.clientY - bounds.top;
    hoverPoint = drawn && containsPlotPoint(drawn, x, y) ? { clientX: event.clientX, clientY: event.clientY } : null;
    const { text, ofFrame } = drawn ? hoverAt(x, y, drawn) : { text: null, ofFrame: false };
    hoverOfFrame = ofFrame;
    hoverOpen = text !== null;
    if (!sameHover(lastHover, text)) { lastHover = text; setDirectTooltipText(text); scene.onHover(text); }
    syncTooltip();
    // Also before its text is there: a press may take the pointer before the text is committed.
    if (hoverOpen) placeTooltip(event.clientX, event.clientY);
  }
  function endDrag(event: PointerEvent) {
    if (!drag || event.pointerId !== drag.pointer) return;
    finishDrag(drag, event);
  }
  function finishDrag(held: Drag, event: PointerEvent) {
    if (held.moved && held.gesture === 'range.pick') {
      const { time } = resolveRangeEnd(held, event.clientX, event.clientY, event.altKey);
      pick([held.time, time]);
    } else if (brush?.mode) {
      // Brush mode: a drag picks a range and a click does nothing (as on OrderedIntervalTrack); a cancelled drag leaves no range.
      if (held.moved && event.type === 'pointerup') brush.onSelect(held.time, timeAt(scene.pixelPlot ? held.on : canvas, event.clientX, held.view, held.plotWidth, held.plotLeft));
    } else if (!held.moved && held.axisPress && drawn && event.type === 'pointerup'
      && Math.max(Math.abs(event.clientX - held.x), Math.abs(event.clientY - held.y)) <= RANGE_BRUSH_DRAG_THRESHOLD) {
      scene.axisPress?.(timeAt(axis, event.clientX, drawn.view, drawn.plotWidth, drawn.gutter), drawn);
    } else if (!held.moved && held.part === 'plot' && event.type === 'pointerup') {
      const bounds = canvas.getBoundingClientRect(); const x = event.clientX - bounds.left;
      if (!drawn || !inRight(x, drawn)) scene.press(x, event.clientY - bounds.top);
    }
    if (held.hold) held.hold.finish(false);
    else releaseDrag(held);
  }
  /** A press moves nothing and a range drag only the range: the view is the drag's own only in the others. */
  const ownsView = (held: Drag | null) => held !== null && held.gesture !== 'range.pick' && held.gesture !== 'press';
  /** Escape ends the gesture under a pointer that is still down: the rest of it neither pans, selects nor picks a range. An analysis timeline also puts back what the drag changed, unless `back` is false: then nobody is there for it any more. */
  function dropDrag(back = true) {
    const held = drag;
    if (!held) return;
    if (held.hold) { held.hold.finish(back); return; }
    releaseDrag(held);
    if (back && held.moved && held.gesture === 'range.pick') analysis?.onRange(held.range);
  }
  function releaseDrag(held: Drag) {
    drag = null;
    held.stopAlt?.();
    held.stopAlt = undefined;
    if (held.gesture === 'range.pick') {
      held.anchorSnap = null;
      held.movingSnap = null;
      analysis?.snap?.show(null, null);
    }
    inspectSoon();
    if (brushDraft) { brushDraft = null; schedule(false); }
    if (analysis) {
      hand?.cancel();
      hand = undefined;
    } else if (holds(held)) held.on.releasePointerCapture(held.pointer);
  }
  /** The gesture under way belongs to a query or a timeline that ends: what it moved stays, and only the end of the move is said. */
  function letDragGo() { dropDrag(false); }
  /** The pointer or the keys may be let go in another window, and then nothing else would end what they do. */
  function blur() {
    if (analysis) { analysis.endWheel(); analysis.endKey(); }
    else dropDrag();
  }
  function visibility(event: Event) { if (document.hidden) onBlur(event); }
  function pointerLeave() { if (!drag) dropHover(); }
  /** The rows moved under the same time, so the axis stays as it is. */
  function scrollView() {
    // Noted here too: the box can be hidden before its frame.
    const offset = scene.look?.(false);
    analysis?.onViewChange?.(offset);
    hoverOpen = false;
    if (hoverOfFrame === 'deferred') clearHover();
    else syncTooltip();
    moved(); dataDirty = true; request();
  }
  // A box can reopen at the same size. Let its scene restore its place even then.
  function boxResized() { resize(); if (scene.box) request(); }
  function viewportResized() { resize(true); if (scene.box) request(); }
  function input<E extends Event>(run: (event: E) => void): (event: E) => void {
    return analysis ? event => analysis.during(() => run(event)) : run;
  }
  const observer = new ResizeObserver(boxResized); observer.observe(scroll);
  const theme = new MutationObserver(() => restyle(true));
  // Observe the cascade roots (including caller-owned containers), not the canvas mutations.
  for (let element: HTMLElement | null = root; element; element = element.parentElement) theme.observe(element, { attributes: true, attributeFilter: ['class', 'style', 'data-theme', 'data-theme-scope'] });
  const onWheel = input(wheel), onBlur = input(blur), onEndDrag = input(endDrag);
  // The rows' own buttons stand over the canvas, in the spacer.
  canvas.addEventListener('wheel', onWheel, { passive: false }); spacer.addEventListener('wheel', onWheel, { passive: false });
  const drags = [['pointerdown', input(pointerDown)], ['pointermove', input(pointerMove)],
    ...(analysis ? [] : [['pointerup', onEndDrag], ['pointercancel', onEndDrag], ['lostpointercapture', onEndDrag]] as const)] as const;
  for (const on of [canvas, axis]) for (const [type, run] of drags) on.addEventListener(type, run);
  canvas.addEventListener('pointerleave', pointerLeave);
  scroll.addEventListener('scroll', scrollView, { passive: true }); window.addEventListener('resize', viewportResized);
  window.addEventListener('blur', onBlur);
  let resolution: MediaQueryList | undefined;
  function watchResolution() {
    resolution?.removeEventListener?.('change', watchResolution);
    resolution = window.matchMedia?.(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
    resolution?.addEventListener?.('change', watchResolution);
    boxResized();
  }
  if (analysis) {
    document.addEventListener('visibilitychange', visibility);
    watchResolution();
  } else resize();
  return {
    color, paletteColor, font, schedule, moved, stand, prepare, moving: () => moving,
    inspectSoon,
    inspectWith(next: typeof inspect) {
      inspect = next;
      inspectSoon();
    },
    plotWidth: () => (size?.plot ?? plotGeometry(sharp())).plotWidth,
    plotGutter: () => (size?.plot ?? plotGeometry(sharp())).gutter,
    raster: () => size?.plot.raster,
    /** Paint synchronously: an export needs the first frame, and changed words must not wait for one. */
    drawNow() {
      if (raf !== null) cancelAnimationFrame(raf);
      frame();
    },
    /** The texts of the ticks are others: the rows stay as they are. */
    redrawAxis() { axisDirty = true; request(); },
    resize, openBox,
    /** Whether the box could be seen when it was last looked at. */
    boxOpen: () => boxOpen,
    setView, inBounds, zoom, clearHover, closeTooltip, setTooltipText, dropDrag, letDragGo,
    /** The visible time. */
    view: (): AxisRange => [view[0], view[1]],
    savedTime: () => savedTime,
    /** Whether a drag is under way. */
    dragging: () => drag !== null,
    showAll: () => setView(null),
    setBrush(next: TimelineBrush | null) {
      const last = brush; brush = next;
      if (!brush?.mode) brushDraft = null;
      if (last?.mode !== brush?.mode || last?.range?.[0] !== brush?.range?.[0] || last?.range?.[1] !== brush?.range?.[1]) schedule(false);
    },
    /** Other data: shows all of it and ends every gesture. Hits stay closed until it is painted, so they never mix it with the old view. */
    restart(at: AxisRange | null = null) {
      letDragGo();
      savedTime = at === null ? null : inBounds(at);
      view = savedTime ?? whole();
      discardFrame();
      boxOpen = false; size = undefined; resize();
    },
    destroy() {
      destroyed = true; stand(); if (tooltipFrame !== null) cancelAnimationFrame(tooltipFrame); if (raf !== null) cancelAnimationFrame(raf); observer.disconnect(); theme.disconnect();
      canvas.removeEventListener('wheel', onWheel); spacer.removeEventListener('wheel', onWheel); for (const on of [canvas, axis]) for (const [type, run] of drags) on.removeEventListener(type, run);
      canvas.removeEventListener('pointerleave', pointerLeave);
      scroll.removeEventListener('scroll', scrollView); window.removeEventListener('resize', viewportResized); window.removeEventListener('blur', onBlur);
      document.removeEventListener('visibilitychange', visibility);
      resolution?.removeEventListener?.('change', watchResolution);
      letDragGo();
    },
  };
}

import { readColorToken, type ThemeColorToken } from '@ap/ui/theme';
import { paintRangeBand } from '../chartMarks';
import { clampView, HEADER_HEIGHT, laneTickLabel, niceTicks } from '../laneTimelineGeometry';
import { RANGE_BRUSH_DRAG_THRESHOLD, type AxisRange } from '../useRangeBrush';

/** The time, size and scroll one frame is drawn with. */
export type TimelineFrame = { view: [number, number]; /** Width of the row names, left of the plot. */ gutter: number; width: number; plotWidth: number; height: number; scroll: number; /** Canvas px per CSS px. */ ratio: number };
export type TimelineElements = {
  root: HTMLElement; scroll: HTMLDivElement; canvas: HTMLCanvasElement; overlay: HTMLCanvasElement; axis: HTMLCanvasElement;
  spacer: HTMLDivElement; tooltip: HTMLDivElement;
};
/** The opt-in range brush (#1860). While `mode` is on, a drag picks a time range instead of panning. */
export type TimelineBrush = { mode: boolean; range: AxisRange | null; onSelect: (from: number, to: number) => void };
/** `ofFrame`: the text describes this one frame (a bin of pixels) and is dropped when the next frame differs. */
export type TimelineHover = { text: string | null; ofFrame: boolean };

/**
 * What a timeline shows. The host asks for everything at use, so a scene only keeps its latest values. `domain`, `contentHeight`,
 * `boxHeight` and `restyle` are called while the host is being created; the rest only from a later frame or event.
 */
export type TimelineScene = {
  /** Width kept for the row names. */
  gutter: number;
  /**
   * The gestures of an analysis timeline: a drag picks the range and calls `onRange` while it moves (and with the earlier range when it is
   * cancelled), Shift+drag and Shift+wheel move the time, Ctrl+Shift+wheel changes the row height. Omitted, a drag moves the time and only
   * the brush picks a range.
   */
  analysis?: { onRange: (range: AxisRange | null) => void; resizeRows: (steps: number, y: number) => void };
  /** Whether a frame is so full that it is drawn with one canvas px per CSS px while the view moves, and sharp once it rests. Omitted, always sharp. */
  coarse?: () => boolean;
  domain: () => readonly [number, number];
  /** Height of all rows. */
  contentHeight: () => number;
  /** Height asked for, header included. */
  boxHeight: () => number | undefined;
  tickSpacing: () => number | undefined;
  formatTick: (time: number) => string | undefined;
  /** Drops what was made from resolved colours or the size. */
  restyle: () => void;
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
  /** Both take a place on the canvas and are asked only while a frame is on screen. */
  hoverAt: (x: number, y: number) => TimelineHover;
  press: (x: number, y: number) => void;
  /** A frame was drawn. */
  onFrame?: () => void;
  onHover: (text: string | null) => void;
};

/** Clips to the plot while `draw` runs. */
export function inPlot(ctx: CanvasRenderingContext2D, { gutter, plotWidth, height }: TimelineFrame, draw: () => void) {
  ctx.save(); ctx.beginPath(); ctx.rect(gutter, 0, plotWidth, height); ctx.clip();
  draw();
  ctx.restore();
}
/** The height of the rows in a timeline of this height (360 px when it is not given), its axis taken off. */
export const plotHeight = (boxHeight: number | undefined) => Math.max(24, (boxHeight !== undefined && Number.isFinite(boxHeight) ? boxHeight : 360) - HEADER_HEIGHT);
/** How long the view must rest before a coarse frame is drawn again sharp. */
const REST_MS = 120;
export const timelineX = ({ view, gutter, plotWidth }: TimelineFrame) => (time: number) => gutter + (time - view[0]) / (view[1] - view[0]) * plotWidth;
export const canvasFont = (style: CSSStyleDeclaration) => `${style.fontSize || '12px'} ${style.fontFamily || 'sans-serif'}`;

/**
 * Owns the visible time, gestures, canvas sizes, theme colours, the time axis, the range band and frame scheduling. No React state, and
 * no knowledge of what a row or a bar is: the scene draws those.
 */
export function createTimelineHost({ root, canvas, overlay, axis, scroll, spacer, tooltip }: TimelineElements, scene: TimelineScene, firstBrush: TimelineBrush | null) {
  let brush = firstBrush; const { gutter, analysis } = scene;
  // The range under an unfinished brush drag (time, in drag order); drawn instead of the committed range until the pointer lifts.
  let brushDraft: [number, number] | null = null;
  const whole = (): [number, number] => { const [from, to] = scene.domain(); return [from, to]; };
  let view = whole();
  let width = 600; let height = 320; let raf: number | null = null; let destroyed = false;
  let axisDirty = true; let dataDirty = true; let overlayDirty = true; let sizeKey = '';
  /** The frame on screen; null until the current rows have been painted, which closes every hit and gesture. */
  let drawn: TimelineFrame | null = null;
  let hoverOfFrame = false;
  let drag: { pointer: number; x: number; time: number; view: [number, number]; plotWidth: number; moved: boolean; /** Decided when the pointer went down, by its keys. */ picks: boolean; /** The range to go back to when the drag is cancelled. */ range: AxisRange | null } | null = null;
  let tooltipFrame: number | null = null;
  let lastHover: string | null = null;
  // Resolved once per theme/resize, never once per bar.
  let resolved = new Map<ThemeColorToken, string>();
  function color(token: ThemeColorToken) {
    let value = resolved.get(token); if (!value) { value = readColorToken(token, root); resolved.set(token, value); } return value;
  }
  let fontNow: string | null = null;
  /** The font of the canvas texts, read once per theme/resize: reading it after the page changed makes the browser work out all styles there and then. */
  const font = () => fontNow ??= canvasFont(getComputedStyle(root));
  function restyle() { resolved = new Map(); fontNow = null; scene.restyle(); schedule(); }
  /** `data` redraws axis, data layer and overlay layer; otherwise only the overlay layer. One frame serves both. */
  function schedule(data = true) {
    if (data) axisDirty = dataDirty = true; else overlayDirty = true;
    request();
  }
  function request() {
    if (!destroyed && raf === null) raf = requestAnimationFrame(frame);
  }
  /** Re-measures; a size, height or pixel ratio equal to the current one does nothing, so the ResizeObserver's initial callback adds no second draw. */
  function resize() {
    const nextWidth = Math.max(352, scroll.clientWidth || scroll.getBoundingClientRect().width || 600);
    const contentHeight = scene.contentHeight(); const nextHeight = plotHeight(scene.boxHeight());
    const key = `${nextWidth}|${nextHeight}|${window.devicePixelRatio || 1}|${contentHeight}`;
    if (key === sizeKey) return;
    sizeKey = key; width = nextWidth; height = nextHeight;
    scroll.style.height = `${height}px`; spacer.style.height = `${contentHeight}px`;
    // Rows that fit leave nothing to scroll here: the wheel goes on to the panel or page instead of stopping at this box.
    scroll.style.overscrollBehavior = contentHeight > height ? '' : 'auto';
    restyle();
  }
  let resting: ReturnType<typeof setTimeout> | null = null;
  /** The view moved: a full frame stays coarse until nothing has moved for a while. */
  function moved() {
    if (resting !== null) clearTimeout(resting);
    resting = scene.coarse?.() ? setTimeout(() => { resting = null; schedule(); }, REST_MS) : null;
  }
  const sharp = () => Math.max(1, window.devicePixelRatio || 1);
  const rowsRatio = () => resting !== null && scene.coarse?.() ? 1 : sharp();
  /** An empty canvas of this size, or one full of `ground`. The whole surface is painted once, as that is most of what a frame costs without a graphics card. */
  function setup(target: HTMLCanvasElement, h: number, dpr: number, ground?: ThemeColorToken) {
    const [wide, high] = [Math.round(width * dpr), Math.round(h * dpr)], ctx = target.getContext('2d'), fits = target.width === wide && target.height === high;
    if (!fits || (!ground && typeof ctx?.reset !== 'function')) {
      target.width = wide; target.height = high; target.style.width = `${width}px`; target.style.height = `${h}px`;
    } else if (!ground) ctx?.reset();
    if (!ctx) return ctx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (ground) { ctx.fillStyle = color(ground); ctx.fillRect(0, 0, width, h); } else ctx.clearRect(0, 0, width, h);
    return ctx;
  }
  const nextFrame = (): TimelineFrame => ({ view: [view[0], view[1]], gutter, width, plotWidth: width - gutter, height, scroll: scroll.scrollTop, ratio: rowsRatio() });
  function frame() {
    raf = null; if (destroyed) return;
    if (dataDirty) { dataDirty = false; overlayDirty = false; drawData(); drawOverlay(); }
    else if (overlayDirty) { overlayDirty = false; drawOverlay(); }
  }
  function drawData() {
    const next = nextFrame(); const ctx = setup(canvas, height, next.ratio, scene.ground);
    const style = getComputedStyle(root);
    if (axisDirty) {
      axisDirty = false; const header = setup(axis, HEADER_HEIGHT, sharp());
      if (header) drawTicks(header, next);
      scene.drawHeader(header, next);
    }
    if (!ctx) {
      drawn = null; scene.drawnNothing();
      if (hoverOfFrame) dropHover();
      return;
    }
    let changed = false;
    inPlot(ctx, next, () => { changed = scene.drawRows(ctx, next, style); });
    const last = drawn; drawn = next;
    scene.onFrame?.();
    if (hoverOfFrame && last && (changed || last.view[0] !== next.view[0] || last.view[1] !== next.view[1] || last.scroll !== next.scroll || last.plotWidth !== next.plotWidth || last.height !== next.height)) dropHover();
  }
  function drawTicks(header: CanvasRenderingContext2D, next: TimelineFrame) {
    const { plotWidth } = next; const x = timelineX(next);
    header.font = font();
    // eslint-disable-next-line shadcn/no-raw-colors -- canvas reads a theme token by name (color()), not a class string
    header.fillStyle = color('text-secondary'); header.textBaseline = 'middle';
    let previousEnd = gutter;
    for (const [index, tick] of niceTicks(next.view, plotWidth, scene.tickSpacing()).entries()) {
      const text = scene.formatTick(tick) ?? laneTickLabel(tick, index === 0); const textWidth = Math.min(plotWidth, header.measureText(text).width);
      const left = Math.max(gutter, Math.min(width - textWidth, x(tick) - textWidth / 2));
      if (left < previousEnd) continue;
      header.fillText(text, left, 14, plotWidth); previousEnd = left + textWidth + 12;
    }
  }
  /** Marks, the range band, then the selection outline, on a canvas above the data layer: the outline is never covered by a later mark. */
  function drawOverlay() {
    const band = brushDraft ?? brush?.range;
    overlay.hidden = !band && scene.marked?.() === false; if (overlay.hidden) return;
    const next = nextFrame(); const top = setup(overlay, height, next.ratio);
    if (!top) return;
    scene.drawMarks(top, next);
    if (band) inPlot(top, next, () => {
      const x = timelineX(next);
      paintRangeBand(top, color('chart-selection-outline'), x(Math.min(band[0], band[1])), x(Math.max(band[0], band[1])), height);
    });
    scene.drawSelection(top, next);
  }
  function clearHover() { tooltip.hidden = true; lastHover = null; hoverOfFrame = false; }
  function dropHover() { clearHover(); scene.onHover(null); }
  function setView(next: [number, number]) { view = clampView(next, whole()); tooltip.hidden = true; moved(); schedule(); }
  function zoom(factor: number, anchor = 0.5) {
    const [from, to] = scene.domain(); const span = view[1] - view[0]; const next = Math.min(to - from, Math.max(Math.min(1, to - from), span * factor));
    const start = view[0] + span * anchor - next * anchor; setView([start, start + next]);
  }
  function wheel(event: WheelEvent) {
    if (analysis && event.shiftKey) {
      // Browsers turn Shift+wheel sideways, some of them only in the scroll it causes.
      const turn = event.deltaY || event.deltaX; if (!turn) return;
      event.preventDefault(); if (!drawn) return;
      if (event.ctrlKey || event.metaKey) analysis.resizeRows(-Math.sign(turn), event.clientY - canvas.getBoundingClientRect().top);
      else { const by = turn / Math.max(1, drawn.plotWidth) * (view[1] - view[0]); setView([view[0] + by, view[1] + by]); }
      return;
    }
    // Preserve vertical trackpad/document scrolling unless the user requests chart zoom.
    if (!(event.ctrlKey || event.metaKey) || event.deltaY === 0) return;
    event.preventDefault();
    if (!drawn) return;
    const bounds = canvas.getBoundingClientRect();
    const anchor = event.clientX ? Math.max(0, Math.min(1, (event.clientX - bounds.left - gutter) / Math.max(1, drawn.plotWidth))) : 0.5;
    zoom(Math.exp(Math.max(-1, Math.min(1, event.deltaY * 0.002))), anchor);
  }
  /** The time under a client x, clamped to the plot, in the given transform. */
  function timeAt(clientX: number, tView: readonly [number, number], tPlotWidth: number) {
    const ratio = Math.max(0, Math.min(1, (clientX - canvas.getBoundingClientRect().left - gutter) / Math.max(1, tPlotWidth)));
    return tView[0] + ratio * (tView[1] - tView[0]);
  }
  const pick = ([a, b]: readonly [number, number]) => analysis?.onRange([Math.min(a, b), Math.max(a, b)]);
  function pointerDown(event: PointerEvent) {
    // Another finger does not take over a drag the canvas still holds.
    if (!drawn || (drag && drag.pointer !== event.pointerId && canvas.hasPointerCapture?.(drag.pointer) !== false) || event.button !== 0 || event.clientX - canvas.getBoundingClientRect().left < gutter) return;
    // A drag that ended without a word leaves its band and its range behind. The range it gives back arrives only with the next render.
    const range = drag?.moved && drag.picks ? drag.range : brush?.range ?? null;
    dropDrag();
    drag = { pointer: event.pointerId, x: event.clientX, time: timeAt(event.clientX, drawn.view, drawn.plotWidth), view: [...drawn.view], plotWidth: drawn.plotWidth, moved: false, picks: Boolean(analysis) && !event.shiftKey, range };
    canvas.setPointerCapture?.(event.pointerId); root.focus({ preventScroll: true });
  }
  function pointerMove(event: PointerEvent) {
    if (drag) {
      if (event.pointerId !== drag.pointer) return;
      const delta = event.clientX - drag.x; drag.moved ||= Math.abs(delta) > RANGE_BRUSH_DRAG_THRESHOLD;
      if (drag.moved && drag.picks) { brushDraft = [drag.time, timeAt(event.clientX, drag.view, drag.plotWidth)]; schedule(false); pick(brushDraft); return; }
      if (drag.moved && brush?.mode) { brushDraft = [drag.time, timeAt(event.clientX, drag.view, drag.plotWidth)]; schedule(false); return; }
      if (drag.moved) { const offset = delta / Math.max(1, drag.plotWidth) * (drag.view[1] - drag.view[0]); setView([drag.view[0] - offset, drag.view[1] - offset]); }
      return;
    }
    const bounds = canvas.getBoundingClientRect();
    const { text, ofFrame } = drawn ? scene.hoverAt(event.clientX - bounds.left, event.clientY - bounds.top) : { text: null, ofFrame: false };
    hoverOfFrame = ofFrame;
    if (lastHover !== text) { lastHover = text; scene.onHover(text); }
    tooltip.hidden = !text;
    // Fix the width before measuring: shrink-to-fit would collapse it against the right-edge clamp (UX #576 U1).
    tooltip.style.width = 'min(320px, calc(100vw - 16px))';
    const place = () => {
      const tipWidth = tooltip.offsetWidth || 320; const tipHeight = tooltip.offsetHeight || 80;
      const flip = event.clientX + 12 + tipWidth > window.innerWidth - 8;
      const left = flip ? event.clientX - 12 - tipWidth : event.clientX + 12;
      tooltip.style.left = `${Math.max(8, Math.min(window.innerWidth - tipWidth - 8, left))}px`;
      tooltip.style.top = `${Math.max(8, Math.min(window.innerHeight - tipHeight - 8, event.clientY + 12))}px`;
    };
    place();
    if (tooltipFrame !== null) cancelAnimationFrame(tooltipFrame);
    tooltipFrame = requestAnimationFrame(() => { tooltipFrame = null; place(); });
  }
  function endDrag(event: PointerEvent) {
    if (!drag || event.pointerId !== drag.pointer) return;
    if (drag.moved && drag.picks) {
      if (event.type === 'pointerup') pick([drag.time, timeAt(event.clientX, drag.view, drag.plotWidth)]); else analysis?.onRange(drag.range);
    } else if (brush?.mode) {
      // Brush mode: a drag picks a range and a click does nothing (as on OrderedIntervalTrack); a cancelled drag leaves no range.
      if (drag.moved && event.type === 'pointerup') brush.onSelect(drag.time, timeAt(event.clientX, drag.view, drag.plotWidth));
    } else if (!drag.moved && event.type === 'pointerup') {
      const bounds = canvas.getBoundingClientRect(); scene.press(event.clientX - bounds.left, event.clientY - bounds.top);
    }
    // Whatever the mode is now (Escape mid-drag turns it off), an unfinished band never outlives its drag.
    if (brushDraft) { brushDraft = null; schedule(false); }
    if (canvas.hasPointerCapture?.(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
    drag = null;
  }
  /** Escape ends the gesture under a pointer that is still down: the rest of it neither pans, selects nor picks a range. */
  function dropDrag() {
    const held = drag; drag = null;
    if (brushDraft) { brushDraft = null; schedule(false); }
    if (held?.moved && held.picks) analysis?.onRange(held.range);
    // After `drag` is cleared, so `lostpointercapture` finds nothing to end.
    if (held && canvas.hasPointerCapture?.(held.pointer)) canvas.releasePointerCapture(held.pointer);
  }
  function pointerLeave() { if (!drag) dropHover(); }
  /** The rows moved under the same time, so the axis stays as it is. */
  function scrollView() { tooltip.hidden = true; moved(); dataDirty = true; request(); }
  const observer = new ResizeObserver(resize); observer.observe(scroll);
  const theme = new MutationObserver(restyle);
  // Observe the cascade roots (including caller-owned containers), not the canvas mutations.
  for (let element: HTMLElement | null = root; element; element = element.parentElement) theme.observe(element, { attributes: true, attributeFilter: ['class', 'style', 'data-theme'] });
  canvas.addEventListener('wheel', wheel, { passive: false });
  canvas.addEventListener('pointerdown', pointerDown); canvas.addEventListener('pointermove', pointerMove);
  canvas.addEventListener('pointerup', endDrag); canvas.addEventListener('pointercancel', endDrag); canvas.addEventListener('lostpointercapture', endDrag); canvas.addEventListener('pointerleave', pointerLeave);
  scroll.addEventListener('scroll', scrollView, { passive: true }); window.addEventListener('resize', resize);
  // The release of a drag may go to another window, and then nothing else would end it.
  window.addEventListener('blur', dropDrag);
  resize();
  return {
    color, font, schedule, resize, setView, zoom, clearHover, dropDrag,
    /** The visible time. */
    view: (): AxisRange => [view[0], view[1]],
    /** Whether a drag is under way. */
    dragging: () => drag !== null,
    showAll: () => setView(whole()),
    setBrush(next: TimelineBrush | null) {
      const last = brush; brush = next;
      if (!brush?.mode) brushDraft = null;
      if (last?.mode !== brush?.mode || last?.range?.[0] !== brush?.range?.[0] || last?.range?.[1] !== brush?.range?.[1]) schedule(false);
    },
    /** Other data: shows all of it and ends every gesture. Hits stay closed until it is painted, so they never mix it with the old view. */
    restart(at = whole()) {
      view = clampView(at, whole()); dropDrag(); dropHover();
      drawn = null; sizeKey = ''; resize();
    },
    /** Scrolls the least that shows a row of this height at this place, and centres the view on a time. */
    reveal(top: number, rowHeight: number, center: number) {
      if (top < scroll.scrollTop) scroll.scrollTop = top;
      else if (top + rowHeight > scroll.scrollTop + height) scroll.scrollTop = top + rowHeight - height;
      const span = view[1] - view[0]; setView([center - span / 2, center + span / 2]);
    },
    destroy() {
      destroyed = true; dropDrag(); if (resting !== null) clearTimeout(resting); if (tooltipFrame !== null) cancelAnimationFrame(tooltipFrame); if (raf !== null) cancelAnimationFrame(raf); observer.disconnect(); theme.disconnect();
      canvas.removeEventListener('wheel', wheel); canvas.removeEventListener('pointerdown', pointerDown); canvas.removeEventListener('pointermove', pointerMove);
      canvas.removeEventListener('pointerup', endDrag); canvas.removeEventListener('pointercancel', endDrag); canvas.removeEventListener('lostpointercapture', endDrag); canvas.removeEventListener('pointerleave', pointerLeave);
      scroll.removeEventListener('scroll', scrollView); window.removeEventListener('resize', resize); window.removeEventListener('blur', dropDrag);
    },
  };
}

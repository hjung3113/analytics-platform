import { isThemeColorToken, readColorToken, type ThemeColorToken } from '@ap/ui/theme';
import { itemAt } from '../itemAt';
import type { LaneTimelineProps } from './LaneTimeline';
import { drawOverlays, resolveOverlays, type ResolvedOverlays, type ValidOverlay } from './laneTimelineOverlays';
import { clampView, densityBins, GUTTER, HEADER_HEIGHT, hitTest, laneDiagnostic, laneTickLabel, niceTicks, RectBuffer, ROW_HEIGHT, segmentRect, segmentText, utcTick, type LaneModel } from './laneTimelineGeometry';
import { createLaneStyle, paintFrame, type LaneStyle } from './laneTimelineLod';
import { RANGE_BRUSH_DRAG_THRESHOLD, type AxisRange } from './useRangeBrush';
import { FLAG_NEUTRAL, laneMarkCorners, laneRowInset, laneWindow } from './laneTimelineModel';
import { CHART_MARKS, DENSITY_STRIP_TOKEN, paintDensityStrip, paintRangeBand, strokeTimelineRect, timelineRowInset } from './chartMarks';
import {
  computeDenseRow,
  DENSE_TRACK_TOKEN,
  formatDenseBinTooltip,
  formatUndeclaredStateNames,
  hitPaintedDenseRow,
  layoutDenseRow,
  paintDenseBins,
  prepareDenseRowPieces,
  type DenseRow,
  type DenseRowPieces,
  type PaintedDenseBin,
  type PaintedDenseRow,
} from './denseIntervalBins';

/** Everything the renderer reads from React. `update()` takes the same fields (without the elements) on every render. */
export type RendererState = {
  model: LaneModel; props: LaneTimelineProps; selectedId: string | null; lang: 'ko' | 'en'; overlays: readonly ValidOverlay[];
  onSelect: (id: string | null) => void; onHover: (text: string | null) => void;
  onDensityStripChange?: (drawn: boolean) => void;
  onDenseChange?: (dense: boolean) => void;
  /** The opt-in range brush (#1860): null without `rangeBrush`. While `mode` is on, a drag picks a time range instead of panning. */
  brush?: { mode: boolean; range: AxisRange | null; onSelect: (from: number, to: number) => void } | null;
};
type RendererInput = RendererState & {
  root: HTMLElement; scroll: HTMLDivElement; canvas: HTMLCanvasElement; overlay: HTMLCanvasElement; axis: HTMLCanvasElement;
  spacer: HTMLDivElement; tooltip: HTMLDivElement;
};
const defaultPalette: ThemeColorToken[] = ['chart-series-1', 'chart-series-2', 'chart-series-3', 'chart-series-4'];
/** The props that change how the data layer looks, compared by contents (menus pass inline arrays and objects). */
const styleKeyOf = (props: LaneTimelineProps) => JSON.stringify([
  props.paletteTokens, props.neutralColorToken, props.outlineWidthsByRank && Object.entries(props.outlineWidthsByRank).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)), props.outlineMode,
  props.legend?.map(entry => [entry.colorToken, entry.label]),
]);
/**
 * Owns all mutable view geometry, event subscriptions and frame scheduling. No React state. Created once per mount; later prop changes arrive
 * through `update()`, which redraws the data layer only for a new model or a changed look, and only the overlay layer for a selection or overlay change.
 */
export function createLaneRenderer(input: RendererInput) {
  const { root, canvas, overlay, axis, scroll, spacer, tooltip } = input;
  // Latest React values. Callbacks and `formatTick`/`formatTooltip` are read at use, so a new identity never triggers a draw.
  let sourceModel = input.model; let model = sourceModel;
  let props = input.props; let selectedId = input.selectedId; let lang = input.lang; let overlays = input.overlays;
  let onSelect = input.onSelect; let onHover = input.onHover; let onDensityStripChange = input.onDensityStripChange; let onDenseChange = input.onDenseChange; let brush = input.brush ?? null;
  let lastStripDrawn: boolean | null = null;
  let lastDenseDrawn: boolean | null = null;
  // The range under an unfinished brush drag (time, in drag order); drawn instead of the committed range until the pointer lifts.
  let brushDraft: [number, number] | null = null;
  let view: [number, number] = [...model.domain];
  let width = 600; let height = 320; let raf: number | null = null; let destroyed = false;
  let dataDirty = true; let overlayDirty = true; let sizeKey = '';
  const emptyLod = new Set<number>();
  type DenseModelCache = { tokens: ThemeColorToken[]; tokenToState: Map<ThemeColorToken, number>; declaredLabels: Map<number, string>; pieces: (DenseRowPieces | undefined)[] };
  type DrawnState = {
    view: [number, number]; width: number; plotWidth: number; height: number; scroll: number;
    model: LaneModel; sourceModel: LaneModel; lang: 'ko' | 'en';
    colors: readonly ThemeColorToken[]; neutral: ThemeColorToken; cache: DenseModelCache;
    denseRows: Map<number, PaintedDenseRow>; lodLanes: Set<number>;
  };
  let drawn: DrawnState | null = null;
  let denseCache: DenseModelCache | null = null;
  let hoverIsBin = false;
  function segmentColorToken(m: LaneModel, laneIndex: number, offset: number, palette: readonly ThemeColorToken[] = colors, neutralToken: ThemeColorToken = neutral): ThemeColorToken {
    const cols = itemAt(m.cols, laneIndex);
    const code = itemAt(cols.color, offset);
    if (code) return itemAt(m.tokens, code - 1);
    if (itemAt(cols.flags, offset) & FLAG_NEUTRAL) return neutralToken;
    return itemAt(palette, laneIndex % palette.length);
  }
  function getDenseCache(): DenseModelCache {
    if (denseCache) return denseCache;
    const tokens: ThemeColorToken[] = [];
    const tokenToState = new Map<ThemeColorToken, number>();
    const declaredLabels = new Map<number, string>();
    for (const entry of props.legend ?? []) {
      if (!isThemeColorToken(entry.colorToken) || tokenToState.has(entry.colorToken)) continue;
      const idx = tokens.length;
      tokens.push(entry.colorToken);
      tokenToState.set(entry.colorToken, idx);
      declaredLabels.set(idx, entry.label);
    }
    // Register every colour token that appears in the model in first-seen input order.
    for (let l = 0; l < model.cols.length; l++) {
      const cols = itemAt(model.cols, l);
      for (let o = 0; o < cols.count; o++) {
        const t = segmentColorToken(model, l, o);
        if (!tokenToState.has(t)) {
          tokenToState.set(t, tokens.length);
          tokens.push(t);
        }
      }
    }
    denseCache = { tokens, tokenToState, declaredLabels, pieces: new Array(model.cols.length) };
    return denseCache;
  }
  function lanePieces(cache: DenseModelCache, laneIndex: number): DenseRowPieces {
    let existing = cache.pieces[laneIndex];
    if (existing) return existing;
    const cols = itemAt(model.cols, laneIndex);
    existing = prepareDenseRowPieces(
      cols.count,
      (o) => itemAt(cols.start, o),
      (o) => itemAt(cols.end, o),
      (o) => cache.tokenToState.get(segmentColorToken(model, laneIndex, o)) ?? 0,
      (a, b) => itemAt(cols.depth, a) - itemAt(cols.depth, b) || a - b,
    );
    cache.pieces[laneIndex] = existing;
    return existing;
  }
  function denseBinHitUnder(clientX: number, clientY: number): {
    frame: DrawnState;
    laneIndex: number;
    painted: PaintedDenseRow;
    bin: PaintedDenseBin | null;
  } | null {
    if (!drawn || !drawn.denseRows.size) return null;
    const bounds = canvas.getBoundingClientRect();
    const px = clientX - bounds.left;
    const py = clientY - bounds.top;
    if (px < GUTTER) return null;
    const l = Math.floor((py + drawn.scroll) / ROW_HEIGHT);
    const painted = drawn.denseRows.get(l);
    if (!painted) return null;
    return { frame: drawn, laneIndex: l, painted, bin: hitPaintedDenseRow(painted, px, py) };
  }
  function formatBinHover(hitInfo: { frame: DrawnState; laneIndex: number; painted: PaintedDenseRow; bin: PaintedDenseBin }): string {
    const { frame, laneIndex: l, painted, bin: hitBin } = hitInfo;
    const { cache } = frame;
    const lane = itemAt(frame.model.lanes, l);
    const cols = itemAt(frame.model.cols, l);
    const row = painted.row;
    const domainEnd = frame.model.domain[1];
    let binOffsets: number[] | null = null;
    const stateLabel = (s: number) => {
      const declared = cache.declaredLabels.get(s);
      if (declared !== undefined) return declared;
      if (binOffsets === null) {
        binOffsets = [];
        laneWindow(cols, hitBin.range[0], hitBin.range[1], binOffsets);
      }
      const names: string[] = [];
      const seen = new Set<string>();
      for (let i = 0; i < binOffsets.length; i++) {
        const o = itemAt(binOffsets, i);
        if (cache.tokenToState.get(segmentColorToken(frame.model, l, o, frame.colors, frame.neutral)) !== s) continue;
        const a = itemAt(cols.start, o);
        const b = itemAt(cols.end, o);
        const touches =
          b > a
            ? Math.min(b, hitBin.range[1]) - Math.max(a, hitBin.range[0]) > 0
            : a >= hitBin.range[0] && (a < hitBin.range[1] || a >= domainEnd - row.size * 1e-9);
        if (!touches) continue;
        const seg = itemAt(cols.segments, o);
        const raw = props.formatState ? props.formatState(seg, lane) : seg.rank;
        const trimmed = raw?.trim() ?? '';
        if (trimmed && !seen.has(trimmed)) { seen.add(trimmed); names.push(trimmed); }
      }
      return formatUndeclaredStateNames(names, frame.lang);
    };
    return formatDenseBinTooltip(row, hitBin, {
      laneName: lane.label,
      // To the second, as an interval's own tooltip: ticks can be coarser than a bin.
      formatAxis: utcTick,
      stateLabel,
      lang: frame.lang,
    });
  }
  const hit = (x: number, y: number) => drawn ? hitTest(drawn.model, drawn.view, drawn.width, drawn.height, drawn.scroll, x, y, undefined, drawn.lodLanes) : undefined;
  let drag: { pointer: number; x: number; time: number; view: [number, number]; plotWidth: number; moved: boolean } | null = null;
  let tooltipFrame: number | null = null;
  let lastHover: string | null = null;
  let styleKey = ''; let colors = defaultPalette; let neutral: ThemeColorToken = 'chart-no-data';
  function readStyleProps() {
    styleKey = styleKeyOf(props);
    const palette = props.paletteTokens?.filter(isThemeColorToken);
    if (props.paletteTokens && (!palette?.length || palette.length !== props.paletteTokens.length)) laneDiagnostic('invalid or empty palette; invalid entries dropped, empty uses defaults');
    colors = palette?.length ? palette : defaultPalette;
    neutral = typeof props.neutralColorToken === 'string' && isThemeColorToken(props.neutralColorToken) ? props.neutralColorToken : 'chart-no-data';
    if (props.neutralColorToken !== undefined && !isThemeColorToken(props.neutralColorToken)) laneDiagnostic('invalid neutral token; using chart-no-data');
  }
  readStyleProps();
  // Resolved once per theme/resize, never once per segment.
  let resolved = new Map<ThemeColorToken, string>();
  function color(token: ThemeColorToken) {
    let value = resolved.get(token); if (!value) { value = readColorToken(token, root); resolved.set(token, value); } return value;
  }
  // Colours and outline styles as strings and small ids; dropped with `resolved` on a theme change or resize.
  let styleCache: LaneStyle | null = null;
  function laneStyle() {
    return styleCache ??= createLaneStyle({ model, colors, neutral, resolve: color, outlineWidthsByRank: props.outlineWidthsByRank, outlineMode: props.outlineMode ?? 'strong' });
  }
  // Overlay references (lane rows, segment ids) are resolved when the overlays or the model change, not per frame.
  let overlayCache: { overlays: readonly ValidOverlay[]; model: LaneModel; resolved: ResolvedOverlays } | null = null;
  function resolvedOverlays() {
    if (!overlayCache || overlayCache.overlays !== overlays || overlayCache.model !== sourceModel) overlayCache = { overlays, model: sourceModel, resolved: resolveOverlays(overlays, sourceModel) };
    return overlayCache.resolved;
  }
  const buf = new RectBuffer();
  /** `data` redraws axis, data layer and overlay layer; otherwise only the overlay layer. One frame serves both. */
  function schedule(data = true) {
    if (data) dataDirty = true; else overlayDirty = true;
    if (!destroyed && raf === null) raf = requestAnimationFrame(frame);
  }
  /** Re-measures; a size, height or pixel ratio equal to the current one does nothing, so the ResizeObserver's initial callback adds no second draw. */
  function resize() {
    const nextWidth = Math.max(352, scroll.clientWidth || scroll.getBoundingClientRect().width || 600);
    const requestedHeight = props.height;
    const nextHeight = Math.max(24, (requestedHeight !== undefined && Number.isFinite(requestedHeight) ? requestedHeight : 360) - HEADER_HEIGHT);
    const key = `${nextWidth}|${nextHeight}|${window.devicePixelRatio || 1}|${model.lanes.length}`;
    if (key === sizeKey) return;
    sizeKey = key; width = nextWidth; height = nextHeight;
    scroll.style.height = `${height}px`; spacer.style.height = `${model.lanes.length * ROW_HEIGHT}px`;
    // Lanes that fit leave nothing to scroll here: the wheel goes on to the panel or page instead of stopping at this box.
    scroll.style.overscrollBehavior = model.lanes.length * ROW_HEIGHT > height ? '' : 'auto';
    resolved = new Map(); styleCache = null; schedule();
  }
  function setup(target: HTMLCanvasElement, h: number) {
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    target.width = Math.round(width * dpr); target.height = Math.round(h * dpr);
    target.style.width = `${width}px`; target.style.height = `${h}px`;
    const ctx = target.getContext('2d');
    if (ctx) { ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, width, h); }
    return ctx;
  }
  function frame() {
    raf = null; if (destroyed) return;
    if (dataDirty) { dataDirty = false; overlayDirty = false; drawData(); drawOverlay(); }
    else if (overlayDirty) { overlayDirty = false; drawOverlay(); }
  }
  function drawData() {
    const header = setup(axis, HEADER_HEIGHT); const ctx = setup(canvas, height);
    const computed = getComputedStyle(root);
    // Resolve the pixel spacing token once per draw. Leave the scroll and label pitch at 24px.
    const customGap = props.separateRows ? Number.parseFloat(computed.getPropertyValue('--spacing-4')) : NaN;
    const rowInset = Number.isFinite(customGap) && customGap > 0 ? laneRowInset(0, customGap / 2) : timelineRowInset(ROW_HEIGHT);
    if (rowInset !== (model.rowInset ?? 0)) {
      model = { ...sourceModel, rowInset };
      styleCache = null;
    }
    const plotWidth = width - GUTTER;
    const x = (time: number) => GUTTER + (time - view[0]) / (view[1] - view[0]) * plotWidth;
    if (header) {
      header.font = `${computed.fontSize || '12px'} ${computed.fontFamily || 'sans-serif'}`;
      // eslint-disable-next-line shadcn/no-raw-colors -- canvas reads a theme token by name (color()), not a class string
      header.fillStyle = color('text-secondary'); header.textBaseline = 'middle';
      let previousEnd = GUTTER;
      for (const [index, tick] of niceTicks(view, plotWidth, props.tickSpacing).entries()) {
        const text = props.formatTick?.(tick) ?? laneTickLabel(tick, index === 0); const textWidth = Math.min(plotWidth, header.measureText(text).width);
        const left = Math.max(GUTTER, Math.min(width - textWidth, x(tick) - textWidth / 2));
        if (left < previousEnd) continue;
        header.fillText(text, left, 14, plotWidth); previousEnd = left + textWidth + 12;
      }
      const bins = props.quiet ? [] : densityBins(model.density, view, Math.max(1, Math.floor(plotWidth / 8)));
      const stripDrawn = !props.quiet && paintDensityStrip(header, bins, { left: GUTTER, bottom: HEADER_HEIGHT, width: plotWidth, height: CHART_MARKS.densityStripHeight, fill: color(DENSITY_STRIP_TOKEN) });
      if (stripDrawn !== lastStripDrawn) { lastStripDrawn = stripDrawn; onDensityStripChange?.(stripDrawn); }
    } else if (lastStripDrawn !== false) {
      lastStripDrawn = false; onDensityStripChange?.(false);
    }
    if (!ctx) {
      drawn = null;
      if (hoverIsBin) { tooltip.hidden = true; lastHover = null; hoverIsBin = false; onHover(null); }
      return;
    }
    const frameView: [number, number] = [view[0], view[1]];
    const frameScroll = scroll.scrollTop;
    const frameLod = new Set<number>();
    ctx.save(); ctx.beginPath(); ctx.rect(GUTTER, 0, plotWidth, height); ctx.clip();
    const first = Math.max(0, Math.floor(frameScroll / ROW_HEIGHT));
    const last = Math.min(model.lanes.length, Math.ceil((frameScroll + height) / ROW_HEIGHT));
    const minSpan = Math.min(1, model.domain[1] - model.domain[0]);
    const cache = getDenseCache();
    const inset = model.rowInset ?? 0;
    const denseRows = new Map<number, DenseRow>();
    const paintedRows = new Map<number, PaintedDenseRow>();
    for (let l = first; l < last; l++) {
      const row = computeDenseRow(lanePieces(cache, l), cache.tokens.length, frameView, plotWidth, model.domain[0], model.domain, minSpan, model.domain[1]);
      if (!row) continue;
      denseRows.set(l, row);
      paintedRows.set(l, layoutDenseRow(row, { y: l * ROW_HEIGHT - frameScroll + inset, height: ROW_HEIGHT - inset * 2, left: GUTTER, right: width, top: 0, bottom: height, x }));
    }
    paintFrame(ctx, laneStyle(), { view: frameView, width, height, scroll: frameScroll }, buf, Math.max(1, plotWidth), undefined, frameLod, denseRows);
    if (paintedRows.size) {
      const stateColors = cache.tokens.map(color), neutralTrack = color(DENSE_TRACK_TOKEN);
      for (const painted of paintedRows.values()) paintDenseBins(ctx, painted, stateColors, neutralTrack);
    }
    const prevDrawn = drawn;
    drawn = { view: frameView, width, plotWidth, height, scroll: frameScroll, model, sourceModel, lang, colors: [...colors], neutral, cache, denseRows: paintedRows, lodLanes: frameLod };
    if (
      hoverIsBin && prevDrawn &&
      (prevDrawn.view[0] !== frameView[0] || prevDrawn.view[1] !== frameView[1] || prevDrawn.scroll !== frameScroll ||
        prevDrawn.plotWidth !== plotWidth || prevDrawn.height !== height || prevDrawn.sourceModel !== sourceModel ||
        prevDrawn.model.rowInset !== model.rowInset || prevDrawn.lang !== lang || prevDrawn.cache !== cache)
    ) { tooltip.hidden = true; lastHover = null; hoverIsBin = false; onHover(null); }
    const denseDrawn = [...paintedRows.values()].some((row) => row.bins.length > 0);
    if (denseDrawn !== lastDenseDrawn) { lastDenseDrawn = denseDrawn; onDenseChange?.(denseDrawn); }
    ctx.restore();
  }
  /** Declarative overlays, then the selection outline, on a canvas above the data layer: the outline is never covered by a later rect or mark. */
  function drawOverlay() {
    const top = setup(overlay, height);
    if (!top) return;
    const plotWidth = width - GUTTER;
    const lodLanes = drawn?.lodLanes ?? emptyLod;
    if (overlays.length) {
      const computed = getComputedStyle(root);
      drawOverlays(top, resolvedOverlays(), { model, lodLanes, annotationInset: props.separateRows ? model.rowInset : 0, view, width, height, scroll: scroll.scrollTop, resolve: color, font: `${computed.fontSize || '12px'} ${computed.fontFamily || 'sans-serif'}` });
    }
    const band = brushDraft ?? brush?.range;
    if (band) {
      const x = (time: number) => GUTTER + (time - view[0]) / (view[1] - view[0]) * plotWidth;
      const from = Math.min(band[0], band[1]); const to = Math.max(band[0], band[1]);
      top.save(); top.beginPath(); top.rect(GUTTER, 0, plotWidth, height); top.clip();
      paintRangeBand(top, color('chart-selection-outline'), x(from), x(to), height);
      top.restore();
    }
    const item = selectedId ? model.byId.get(selectedId) : undefined;
    if (!item) return;
    const rect = segmentRect(model, item.index, view, width, height, scroll.scrollTop);
    if (!rect) return;
    top.save(); top.beginPath(); top.rect(GUTTER, 0, plotWidth, height); top.clip();
    top.strokeStyle = color('chart-selection-outline'); top.lineWidth = CHART_MARKS.rangeOutlineWidth; const corners = lodLanes.has(rect.laneIndex) || Boolean(drawn?.denseRows.has(rect.laneIndex)) || typeof top.roundRect !== 'function' ? undefined
      : laneMarkCorners(itemAt(model.cols, rect.laneIndex), rect.offset, view, rect.width, rect.height);
    strokeTimelineRect(top, rect.x, rect.y, rect.width, rect.height, CHART_MARKS.rangeOutlineWidth / 2, corners);
    top.restore();
  }
  function invalidateHover() { tooltip.hidden = true; }
  function setView(next: [number, number]) { view = clampView(next, model.domain); invalidateHover(); schedule(); }
  function zoom(factor: number, anchor = 0.5) {
    const span = view[1] - view[0]; const next = Math.min(model.domain[1] - model.domain[0], Math.max(Math.min(1, model.domain[1] - model.domain[0]), span * factor));
    const start = view[0] + span * anchor - next * anchor; setView([start, start + next]);
  }
  function wheel(event: WheelEvent) {
    // Preserve vertical trackpad/document scrolling unless the user requests chart zoom.
    if (!(event.ctrlKey || event.metaKey) || event.deltaY === 0) return;
    event.preventDefault();
    if (!drawn) return;
    const bounds = canvas.getBoundingClientRect();
    const anchor = event.clientX ? Math.max(0, Math.min(1, (event.clientX - bounds.left - GUTTER) / Math.max(1, drawn.plotWidth))) : 0.5;
    zoom(Math.exp(Math.max(-1, Math.min(1, event.deltaY * 0.002))), anchor);
  }
  /** The time under a client x, clamped to the plot, in the given transform. */
  function timeAt(clientX: number, tView: readonly [number, number], tPlotWidth: number) {
    const ratio = Math.max(0, Math.min(1, (clientX - canvas.getBoundingClientRect().left - GUTTER) / Math.max(1, tPlotWidth)));
    return tView[0] + ratio * (tView[1] - tView[0]);
  }
  function pointerDown(event: PointerEvent) {
    if (!drawn || event.button !== 0 || event.clientX - canvas.getBoundingClientRect().left < GUTTER) return;
    drag = { pointer: event.pointerId, x: event.clientX, time: timeAt(event.clientX, drawn.view, drawn.plotWidth), view: [...drawn.view], plotWidth: drawn.plotWidth, moved: false };
    canvas.setPointerCapture?.(event.pointerId); root.focus({ preventScroll: true });
  }
  function pointerMove(event: PointerEvent) {
    if (drag) {
      if (event.pointerId !== drag.pointer) return;
      const delta = event.clientX - drag.x; drag.moved ||= Math.abs(delta) > RANGE_BRUSH_DRAG_THRESHOLD;
      if (drag.moved && brush?.mode) { brushDraft = [drag.time, timeAt(event.clientX, drag.view, drag.plotWidth)]; schedule(false); return; }
      if (drag.moved) { const offset = delta / Math.max(1, drag.plotWidth) * (drag.view[1] - drag.view[0]); setView([drag.view[0] - offset, drag.view[1] - offset]); }
      return;
    }
    const denseHit = denseBinHitUnder(event.clientX, event.clientY);
    let text: string | null = null;
    if (denseHit) {
      text = denseHit.bin ? formatBinHover({ ...denseHit, bin: denseHit.bin }) : null;
      hoverIsBin = Boolean(denseHit.bin);
    } else if (drawn) {
      const bounds = canvas.getBoundingClientRect();
      const rect = hit(event.clientX - bounds.left, event.clientY - bounds.top);
      text = rect ? segmentText(drawn.model, rect, props.formatTooltip, drawn.lang) : null;
      hoverIsBin = false;
    } else {
      hoverIsBin = false;
    }
    if (lastHover !== text) { lastHover = text; onHover(text); }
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
    if (brush?.mode) {
      // Brush mode: a drag picks a range and a click does nothing (as on OrderedIntervalTrack); a cancelled drag leaves no range.
      if (drag.moved && event.type === 'pointerup') brush.onSelect(drag.time, timeAt(event.clientX, drag.view, drag.plotWidth));
    } else if (!drag.moved && event.type === 'pointerup') {
      const denseHit = denseBinHitUnder(event.clientX, event.clientY);
      if (denseHit) {
        if (denseHit.bin) setView(denseHit.bin.range);
      } else {
        const bounds = canvas.getBoundingClientRect(); const rect = hit(event.clientX - bounds.left, event.clientY - bounds.top);
        onSelect(rect?.segment.id ?? null);
      }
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
    // After `drag` is cleared, so `lostpointercapture` finds nothing to end.
    if (held && canvas.hasPointerCapture?.(held.pointer)) canvas.releasePointerCapture(held.pointer);
  }
  function pointerLeave() { if (!drag) { tooltip.hidden = true; lastHover = null; hoverIsBin = false; onHover(null); } }
  function scrollView() { invalidateHover(); schedule(); }
  function reveal(index: number) {
    if (!Number.isInteger(index)) return;
    const item = model.flat[index]; if (!item) return;
    const top = item.laneIndex * ROW_HEIGHT;
    if (top < scroll.scrollTop) scroll.scrollTop = top;
    else if (top + ROW_HEIGHT > scroll.scrollTop + height) scroll.scrollTop = top + ROW_HEIGHT - height;
    const span = view[1] - view[0]; const center = item.segment.start + (item.segment.end - item.segment.start) / 2;
    setView([center - span / 2, center + span / 2]);
  }
  const observer = new ResizeObserver(resize); observer.observe(scroll);
  const theme = new MutationObserver(() => { resolved = new Map(); styleCache = null; schedule(); });
  // Observe the cascade roots (including caller-owned containers), not the canvas mutations.
  for (let element: HTMLElement | null = root; element; element = element.parentElement) theme.observe(element, { attributes: true, attributeFilter: ['class', 'style', 'data-theme'] });
  canvas.addEventListener('wheel', wheel, { passive: false });
  canvas.addEventListener('pointerdown', pointerDown); canvas.addEventListener('pointermove', pointerMove);
  canvas.addEventListener('pointerup', endDrag); canvas.addEventListener('pointercancel', endDrag); canvas.addEventListener('lostpointercapture', endDrag); canvas.addEventListener('pointerleave', pointerLeave);
  scroll.addEventListener('scroll', scrollView, { passive: true }); window.addEventListener('resize', resize);
  resize();
  /** Applies new React values. Each field is compared by value or identity as its role needs; see the file comment. */
  function update(next: RendererState) {
    const langChanged = next.lang !== lang;
    onSelect = next.onSelect; onHover = next.onHover; onDensityStripChange = next.onDensityStripChange; onDenseChange = next.onDenseChange; lang = next.lang;
    const prevBrush = brush; brush = next.brush ?? null;
    if (!brush?.mode) brushDraft = null;
    if (prevBrush?.mode !== brush?.mode || prevBrush?.range?.[0] !== brush?.range?.[0] || prevBrush?.range?.[1] !== brush?.range?.[1]) schedule(false);
    const modelChanged = next.model !== sourceModel; const prevProps = props; props = next.props;
    if (modelChanged) {
      sourceModel = next.model; model = sourceModel; view = [...model.domain]; drag = null; brushDraft = null; lastHover = null; hoverIsBin = false; invalidateHover(); onHover(null);
      // The new model has not been painted: close the hit gate until drawData() runs, so hits never mix it with the old view.
      drawn = null; overlayCache = null; denseCache = null; lastDenseDrawn = null;
      sizeKey = ''; resize(); styleCache = null; schedule();
    }
    if (styleKeyOf(props) !== styleKey) { readStyleProps(); styleCache = null; denseCache = null; schedule(); }
    if (!modelChanged && props.height !== prevProps.height) resize();
    if (langChanged || !Object.is(props.tickSpacing, prevProps.tickSpacing) || props.separateRows !== prevProps.separateRows || props.quiet !== prevProps.quiet) schedule();
    if (next.selectedId !== selectedId) { selectedId = next.selectedId; schedule(false); }
    if (next.overlays !== overlays) { overlays = next.overlays; overlayCache = null; schedule(false); }
  }
  return {
    update,
    /** Internal (tests): the model the overlay cache holds, or null. */
    overlayCacheModel: () => overlayCache?.model ?? null,
    resetZoom: () => setView([...model.domain]), zoom, reveal,
    /** The visible time window (the keyboard brush steps within it). */
    view: (): AxisRange => [view[0], view[1]],
    /** Shows a time window, clamped to the data (`선택 구간 확대`). */
    showRange: (range: AxisRange) => setView([range[0], range[1]]),
    // Escape clears the React tooltip; the cache must follow or the next same-segment move would keep it empty (C3).
    clearHover: () => { lastHover = null; hoverIsBin = false; tooltip.hidden = true; },
    revealById: (id: string) => { const item = model.byId.get(id); if (item) reveal(item.index); },
    dropDrag,
    destroy() {
      destroyed = true; dropDrag(); if (tooltipFrame !== null) cancelAnimationFrame(tooltipFrame); if (raf !== null) cancelAnimationFrame(raf); observer.disconnect(); theme.disconnect();
      canvas.removeEventListener('wheel', wheel); canvas.removeEventListener('pointerdown', pointerDown); canvas.removeEventListener('pointermove', pointerMove);
      canvas.removeEventListener('pointerup', endDrag); canvas.removeEventListener('pointercancel', endDrag); canvas.removeEventListener('lostpointercapture', endDrag); canvas.removeEventListener('pointerleave', pointerLeave);
      scroll.removeEventListener('scroll', scrollView); window.removeEventListener('resize', resize);
    },
  };
}

import { isThemeColorToken, type ThemeColorToken } from '@ap/ui/theme';
import { itemAt } from '../itemAt';
import type { LaneTimelineProps } from './LaneTimeline';
import { drawOverlays, resolveOverlays, type OverlayBox, type ResolvedOverlays, type ValidOverlay } from './laneTimelineOverlays';
import { densityBins, GUTTER, HEADER_HEIGHT, hitTest, laneDiagnostic, laneTickLabel, niceTicks, RectBuffer, ROW_HEIGHT, segmentRect, segmentText, utcTick, type LaneModel } from './laneTimelineGeometry';
import { createLaneStyle, paintFrame, type LaneStyle } from './laneTimelineLod';
import type { AxisRange } from './useRangeBrush';
import { canvasFont, createTimelineHost, inPlot, plotHeight, timelineX, type TimelineBrush, type TimelineElements, type TimelineFrame, type TimelineHover } from './timeline/timelineHost';
import { FLAG_NEUTRAL, laneMarkCorners, laneRowInset, laneWindow } from './laneTimelineModel';
import { CHART_MARKS, DENSITY_STRIP_TOKEN, paintDensityStrip, strokeTimelineRect, timelineRowInset } from './chartMarks';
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
  /** The opt-in range brush (#1860): null without `rangeBrush`. */
  brush?: TimelineBrush | null;
};
type RendererInput = RendererState & TimelineElements;
const defaultPalette: ThemeColorToken[] = ['chart-series-1', 'chart-series-2', 'chart-series-3', 'chart-series-4'];
/** The props that change how the data layer looks, compared by contents (menus pass inline arrays and objects). */
const styleKeyOf = (props: LaneTimelineProps) => JSON.stringify([
  props.paletteTokens, props.neutralColorToken, props.outlineWidthsByRank && Object.entries(props.outlineWidthsByRank).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)), props.outlineMode,
  props.legend?.map(entry => [entry.colorToken, entry.label]),
]);
/**
 * The lanes of `LaneTimeline`: how they are drawn, hit and described. The view, gestures and frames are the host's. Created once per mount;
 * later prop changes arrive through `update()`, which redraws the data layer only for a new model or a changed look, and only the overlay
 * layer for a selection or overlay change.
 */
export function createLaneRenderer(input: RendererInput) {
  const { root } = input;
  // Latest React values. Callbacks and `formatTick`/`formatTooltip` are read at use, so a new identity never triggers a draw.
  let sourceModel = input.model; let model = sourceModel;
  let props = input.props; let selectedId = input.selectedId; let lang = input.lang; let overlays = input.overlays;
  let onSelect = input.onSelect; let onHover = input.onHover; let onDensityStripChange = input.onDensityStripChange; let onDenseChange = input.onDenseChange;
  let lastStripDrawn: boolean | null = null;
  let lastDenseDrawn: boolean | null = null;
  const emptyLod = new Set<number>();
  type DenseModelCache = { tokens: ThemeColorToken[]; tokenToState: Map<ThemeColorToken, number>; declaredLabels: Map<number, string>; pieces: (DenseRowPieces | undefined)[] };
  /** What the rows on screen were drawn from; hits and hover texts read this, not the latest values. */
  type DrawnState = {
    frame: TimelineFrame; model: LaneModel; sourceModel: LaneModel; lang: 'ko' | 'en';
    colors: readonly ThemeColorToken[]; neutral: ThemeColorToken; cache: DenseModelCache;
    denseRows: Map<number, PaintedDenseRow>; lodLanes: Set<number>;
  };
  let drawn: DrawnState | null = null;
  let denseCache: DenseModelCache | null = null;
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
  function denseBinHitAt(px: number, py: number): {
    from: DrawnState;
    laneIndex: number;
    painted: PaintedDenseRow;
    bin: PaintedDenseBin | null;
  } | null {
    if (!drawn || !drawn.denseRows.size) return null;
    if (px < GUTTER) return null;
    const l = Math.floor((py + drawn.frame.scroll) / ROW_HEIGHT);
    const painted = drawn.denseRows.get(l);
    if (!painted) return null;
    return { from: drawn, laneIndex: l, painted, bin: hitPaintedDenseRow(painted, px, py) };
  }
  function formatBinHover(hitInfo: { from: DrawnState; laneIndex: number; painted: PaintedDenseRow; bin: PaintedDenseBin }): string {
    const { from, laneIndex: l, painted, bin: hitBin } = hitInfo;
    const { cache } = from;
    const lane = itemAt(from.model.lanes, l);
    const cols = itemAt(from.model.cols, l);
    const row = painted.row;
    const domainEnd = from.model.domain[1];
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
        if (cache.tokenToState.get(segmentColorToken(from.model, l, o, from.colors, from.neutral)) !== s) continue;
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
      return formatUndeclaredStateNames(names, from.lang);
    };
    return formatDenseBinTooltip(row, hitBin, {
      laneName: lane.label,
      // To the second, as an interval's own tooltip: ticks can be coarser than a bin.
      formatAxis: utcTick,
      stateLabel,
      lang: from.lang,
    });
  }
  const hit = (x: number, y: number) => drawn ? hitTest(drawn.model, drawn.frame.view, drawn.frame.width, drawn.frame.height, drawn.frame.scroll, x, y, undefined, drawn.lodLanes) : undefined;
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
  // Colours and outline styles as strings and small ids; dropped on a theme change or resize.
  let styleCache: LaneStyle | null = null;
  function laneStyle() {
    return styleCache ??= createLaneStyle({ model, colors, neutral, resolve: host.color, outlineWidthsByRank: props.outlineWidthsByRank, outlineMode: props.outlineMode ?? 'strong' });
  }
  // Overlay references (lane rows, segment ids) are resolved when the overlays or the model change, not per frame.
  let overlayCache: { overlays: readonly ValidOverlay[]; model: LaneModel; resolved: ResolvedOverlays<number> } | null = null;
  function resolvedOverlays() {
    if (!overlayCache || overlayCache.overlays !== overlays || overlayCache.model !== sourceModel) overlayCache = { overlays, model: sourceModel, resolved: resolveOverlays(overlays, sourceModel.lanes, id => sourceModel.byId.get(id)?.index) };
    return overlayCache.resolved;
  }
  const buf = new RectBuffer();
  function drawHeader(header: CanvasRenderingContext2D | null, { view, plotWidth }: TimelineFrame) {
    const bins = !header || props.quiet ? [] : densityBins(model.density, view, Math.max(1, Math.floor(plotWidth / 8)));
    const stripDrawn = header !== null && !props.quiet && paintDensityStrip(header, bins, { left: GUTTER, bottom: HEADER_HEIGHT, width: plotWidth, height: CHART_MARKS.densityStripHeight, fill: host.color(DENSITY_STRIP_TOKEN) });
    if (stripDrawn !== lastStripDrawn) { lastStripDrawn = stripDrawn; onDensityStripChange?.(stripDrawn); }
  }
  function drawRows(ctx: CanvasRenderingContext2D, frame: TimelineFrame, style: CSSStyleDeclaration) {
    const { view, width, plotWidth, height, scroll } = frame; const x = timelineX(frame);
    // Resolve the pixel spacing token once per draw. Leave the scroll and label pitch at 24px.
    const customGap = props.separateRows ? Number.parseFloat(style.getPropertyValue('--spacing-4')) : NaN;
    const rowInset = Number.isFinite(customGap) && customGap > 0 ? laneRowInset(0, customGap / 2) : timelineRowInset(ROW_HEIGHT);
    if (rowInset !== (model.rowInset ?? 0)) {
      model = { ...sourceModel, rowInset };
      styleCache = null;
    }
    const lodLanes = new Set<number>();
    const first = Math.max(0, Math.floor(scroll / ROW_HEIGHT));
    const last = Math.min(model.lanes.length, Math.ceil((scroll + height) / ROW_HEIGHT));
    const minSpan = Math.min(1, model.domain[1] - model.domain[0]);
    const cache = getDenseCache();
    const inset = model.rowInset ?? 0;
    const denseRows = new Map<number, DenseRow>();
    const paintedRows = new Map<number, PaintedDenseRow>();
    for (let l = first; l < last; l++) {
      const row = computeDenseRow(lanePieces(cache, l), cache.tokens.length, view, plotWidth, model.domain[0], model.domain, minSpan, model.domain[1]);
      if (!row) continue;
      denseRows.set(l, row);
      paintedRows.set(l, layoutDenseRow(row, { y: l * ROW_HEIGHT - scroll + inset, height: ROW_HEIGHT - inset * 2, left: GUTTER, right: width, top: 0, bottom: height, x }));
    }
    paintFrame(ctx, laneStyle(), { view, width, height, scroll }, buf, Math.max(1, plotWidth), undefined, lodLanes, denseRows);
    if (paintedRows.size) {
      const stateColors = cache.tokens.map(host.color), neutralTrack = host.color(DENSE_TRACK_TOKEN);
      for (const painted of paintedRows.values()) paintDenseBins(ctx, painted, stateColors, neutralTrack);
    }
    const previous = drawn;
    drawn = { frame, model, sourceModel, lang, colors: [...colors], neutral, cache, denseRows: paintedRows, lodLanes };
    const denseDrawn = [...paintedRows.values()].some((row) => row.bins.length > 0);
    if (denseDrawn !== lastDenseDrawn) { lastDenseDrawn = denseDrawn; onDenseChange?.(denseDrawn); }
    return previous !== null && (previous.sourceModel !== sourceModel || previous.model.rowInset !== model.rowInset || previous.lang !== lang || previous.cache !== cache);
  }
  /** A segment on screen, with the corners it is drawn with. */
  function segmentBoxes(index: number, { view, width, height, scroll }: TimelineFrame): OverlayBox[] {
    const rect = segmentRect(model, index, view, width, height, scroll);
    if (!rect) return [];
    return [{ ...rect, corners: drawn?.lodLanes.has(rect.laneIndex) ? undefined : laneMarkCorners(itemAt(model.cols, rect.laneIndex), rect.offset, view, rect.width, rect.height) }];
  }
  function drawMarks(ctx: CanvasRenderingContext2D, frame: TimelineFrame) {
    if (!overlays.length) return;
    const inset = (props.separateRows ? model.rowInset : 0) ?? 0;
    drawOverlays(ctx, resolvedOverlays(), { ...frame, row: { height: ROW_HEIGHT, inset }, boxes: index => segmentBoxes(index, frame), resolve: host.color, font: canvasFont(getComputedStyle(root)) });
  }
  function drawSelection(ctx: CanvasRenderingContext2D, frame: TimelineFrame) {
    const item = selectedId ? model.byId.get(selectedId) : undefined;
    if (!item) return;
    const rect = segmentRect(model, item.index, frame.view, frame.width, frame.height, frame.scroll);
    if (!rect) return;
    inPlot(ctx, frame, () => {
      ctx.strokeStyle = host.color('chart-selection-outline'); ctx.lineWidth = CHART_MARKS.rangeOutlineWidth;
      const corners = drawn?.lodLanes.has(rect.laneIndex) || drawn?.denseRows.has(rect.laneIndex) || typeof ctx.roundRect !== 'function' ? undefined
        : laneMarkCorners(itemAt(model.cols, rect.laneIndex), rect.offset, frame.view, rect.width, rect.height);
      strokeTimelineRect(ctx, rect.x, rect.y, rect.width, rect.height, CHART_MARKS.rangeOutlineWidth / 2, corners);
    });
  }
  function hoverAt(x: number, y: number): TimelineHover {
    const denseHit = denseBinHitAt(x, y);
    if (denseHit) return { text: denseHit.bin ? formatBinHover({ ...denseHit, bin: denseHit.bin }) : null, ofFrame: Boolean(denseHit.bin) };
    const rect = hit(x, y);
    return { text: drawn && rect ? segmentText(drawn.model, rect, props.formatTooltip, drawn.lang) : null, ofFrame: false };
  }
  function press(x: number, y: number) {
    const denseHit = denseBinHitAt(x, y);
    if (!denseHit) onSelect(hit(x, y)?.segment.id ?? null);
    else if (denseHit.bin) host.setView(denseHit.bin.range);
  }
  function reveal(index: number) {
    if (!Number.isInteger(index)) return;
    const item = model.flat[index]; if (!item) return;
    write(input.scroll, item.laneIndex * ROW_HEIGHT, plotHeight(props.height));
    const [from, to] = host.view(), half = (to - from) / 2;
    const middle = item.segment.start + (item.segment.end - item.segment.start) / 2;
    host.setView([middle - half, middle + half]);
  }
  const host = createTimelineHost(input, {
    gutter: GUTTER, look: () => look(input.scroll),
    domain: () => model.domain, contentHeight: () => model.lanes.length * ROW_HEIGHT, boxHeight: () => props.height,
    ticks: (view, width) => niceTicks(view, width, props.tickSpacing).map((time, index) => ({ time, text: props.formatTick?.(time) ?? laneTickLabel(time, index === 0) })),
    restyle: () => { styleCache = null; },
    drawHeader, drawRows, drawnNothing: () => { drawn = null; }, drawMarks, drawSelection, hoverAt, press, onHover: text => onHover(text),
  }, input.brush ?? null);
  /** Applies new React values. Each field is compared by value or identity as its role needs; see the file comment. */
  function update(next: RendererState) {
    const langChanged = next.lang !== lang;
    onSelect = next.onSelect; onHover = next.onHover; onDensityStripChange = next.onDensityStripChange; onDenseChange = next.onDenseChange; lang = next.lang;
    host.setBrush(next.brush ?? null);
    const modelChanged = next.model !== sourceModel; const prevProps = props; props = next.props;
    if (modelChanged) {
      sourceModel = next.model; model = sourceModel;
      // The new model has not been painted, so nothing of the old one stays to be hit.
      drawn = null; overlayCache = null; denseCache = null; lastDenseDrawn = null;
      host.restart();
    }
    if (styleKeyOf(props) !== styleKey) { readStyleProps(); styleCache = null; denseCache = null; host.schedule(); }
    if (!modelChanged && props.height !== prevProps.height) host.resize();
    if (langChanged || !Object.is(props.tickSpacing, prevProps.tickSpacing) || props.separateRows !== prevProps.separateRows || props.quiet !== prevProps.quiet) host.schedule();
    if (next.selectedId !== selectedId) { selectedId = next.selectedId; host.schedule(false); }
    if (next.overlays !== overlays) { overlays = next.overlays; overlayCache = null; host.schedule(false); }
  }
  return {
    update,
    /** Export the painted rows, drawing only when there is no frame to export yet. */
    frameForCapture() {
      if (!drawn) host.drawNow();
      return drawn?.frame;
    },
    /** Internal (tests): the model the overlay cache holds, or null. */
    overlayCacheModel: () => overlayCache?.model ?? null,
    resetZoom: host.showAll, zoom: host.zoom, reveal,
    /** The visible time window (the keyboard brush steps within it). */
    view: host.view,
    /** Shows a time window, clamped to the data (`선택 구간 확대`). */
    showRange: (range: AxisRange) => host.setView([range[0], range[1]]),
    // Escape clears the React tooltip; the cache must follow or the next same-segment move would keep it empty (C3).
    clearHover: host.clearHover,
    revealById: (id: string) => { const item = model.byId.get(id); if (item) reveal(item.index); },
    dropDrag: host.dropDrag, destroy: host.destroy,
  };
}

/** Fixed-height lanes use the native scroll place for frames and gutter names. */
export function look(scroll: HTMLElement | null) { return scroll?.scrollTop ?? 0; }

function write(scroll: HTMLElement, top: number, height: number) {
  const offset = look(scroll), next = top < offset ? top : Math.max(offset, top + ROW_HEIGHT - height);
  if (next !== offset) scroll.scrollTop = next;
}

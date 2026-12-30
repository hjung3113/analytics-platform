import { useDockChartHead } from '../dock/DockChartHead';
import type { Assessment } from '@ap/contracts';
import type { ChartTrust } from '../state/trustFormat';
import { useCallback, useContext, useEffect, useId, useImperativeHandle, useMemo, useRef, useState, type Ref, type ReactNode } from 'react';
import { BrushIcon, RotateCcw, ZoomIn, ZoomOut } from 'lucide-react';
import { Button, cn, InfoTip } from '@ap/ui';
import { useI18n, useMessages } from '@ap/kernel';
import { isThemeColorToken, useThemeRevision, type ThemeColorToken } from '@ap/ui/theme';
import { CHART_MESSAGES } from './messages';
import { useSameValue } from './chartDrawing';
import { CHART_MARKS, rowAxisFont } from './chartMarks';
import { fitRowNames } from './chartTextFit';
import { useChartFontGeneration } from './chartTextMeasure';
import { boundaryNotes, densityBins, GUTTER, prepareLanes, ROW_HEIGHT, segmentText, utcTick } from './laneTimelineGeometry';
import { CHART_LEGEND_ITEM, CHART_LEGEND_ROW, ChartLegendSample } from './ChartStatusLegend';
import { itemAt } from '../itemAt';
import { ChartUnavailable, reportChartUnavailable } from './ChartUnavailable';
import { ChartCardHeader, ChartTrustFooter, ChartZoomButton } from './analysisChartFrameParts';
import { createLaneRenderer, look as lookLaneScroll, type RendererState } from './laneTimelineRenderer';
import { overlaySummaries, validateOverlays } from './laneTimelineOverlays';
import type { TimelineOverlay } from './laneTimelineTypes';
import { ChartImageCopyButton, ChartImagePrintButton, ImageActionStatus, type ChartExportActionsPolicy } from './ChartImageCopyButton';
import { ChartExportMenu, ChartTableToggle } from './ChartInteractionToolbar';
import { IntervalTable, formatDurationMs } from './canvasChartTable';
import { useCanvasChartCsv } from './useCanvasChartCsv';
import { CsvVerbatim } from '../table/tableExport';
import { BodyTooltipPortal } from './bodyTooltipPortal';
import { laneImageBlob } from './chartImageCopy';
import type { LaneItem } from './laneTimelineModel';
import { AnalysisSectionContext } from '../archetypes/AnalysisSectionContext';
import { PaintedText } from './FittedText';
import { clearGutterName, showGutterName } from './gutterName';
import { useShownInputs } from './usePanelShown';
import { useRangeBrush, type RangeBrushOptions } from './useRangeBrush';
import { token } from './EChart';
import { chartToolVariant } from './chartChrome';

export type { TimelineOverlay } from './laneTimelineTypes';
export type TimelineSegment = {
  id: string; start: number; end: number; depth?: number; rank?: string;
  colorToken?: ThemeColorToken; neutral?: boolean;
  startBoundary?: 'closed' | 'orphan'; endBoundary?: 'closed' | 'open';
};
export type TimelineLane = { id: string; label: string; segments: TimelineSegment[] };
export type LaneTimelineHandle = { resetZoom(): void; reveal(itemIndex: number): void; revealById(segmentId: string): void };
export type LaneTimelineProps = {
  description?: ReactNode;
  /** Trust footer: the response `Trust` (shown via `DataTrustIndicator`, details in popover), `null` (no footer), or an already formatted `{ source, updated, coverage }` text triple (moved into the trust detail popover). */
  trust?: ChartTrust;
  /** Response `assessments` paired with `trust` so confirmed problems show as a warning label in the chart footer. */
  assessments?: Assessment[];
  lanes: TimelineLane[]; ariaLabel: string; ref?: Ref<LaneTimelineHandle>; height?: number;
  formatTick?: (time: number) => string; formatTooltip?: (segment: TimelineSegment, lane: TimelineLane) => string;
  /** The `상태` cell of `표로 보기` and the CSV (#2792). Omitted, the segment `rank` is shown; open and orphan boundaries are always added. */
  formatState?: (segment: TimelineSegment, lane: TimelineLane) => string;
  densityInstants?: number[]; paletteTokens?: ThemeColorToken[]; neutralColorToken?: ThemeColorToken;
  outlineWidthsByRank?: Record<string, number>; outlineMode?: 'strong' | 'weak' | 'off';
  /** Adds `이미지 복사` to the `내보내기` menu (axis and visible plot as a PNG, to the clipboard or a download). The menu, with `내보내기 CSV` (one row per interval), shows only when the current menu manifest enables `features.export`; without a `PlatformProvider` only when `exportActions.exportAllowed` is true (#1953, #2792). */
  imageCopy?: boolean;
  /** Adds `인쇄` to the `내보내기` menu: the same image as `imageCopy`, printed under the chart's title. Same gate as `imageCopy`. */
  imagePrint?: boolean;
  /** Outside a platform only: allows the `내보내기` menu (CSV and the image actions; default off) and says where their result text goes (default a status line beside the button). Inside a `PlatformProvider` it is ignored and the menu's `features.export` decides; it never widens a menu's permission. */
  exportActions?: ChartExportActionsPolicy;
  /** Marks drawn above the segments and below the selection outline: time instants, time ranges and segment sets. Memoize the array: a new array redraws the overlay layer once. */
  overlays?: TimelineOverlay[];
  selectedId?: string | null; defaultSelectedId?: string | null; onSelectedChange?: (id: string | null) => void;
  /**
   * Opt-in range brush (#1860), the same as OrderedIntervalTrack's: adds the `구간 선택` toggle. While it is on, a drag picks a time
   * range (epoch ms, like the segments) instead of panning and a click selects nothing; Shift+←/→ moves the range end within the
   * visible window; the selection summary shows the range with `선택 구간 확대`. Escape and `확대 초기화` clear it. Pass `{}` for an
   * uncontrolled brush, or `value`/`onChange` to own the range. Omitted: no toggle, and drag, keys and summary are unchanged.
   */
  rangeBrush?: RangeBrushOptions;
  /** Icon zoom, table and export controls, and screen-reader-only guide and readouts. */
  quiet?: boolean;
  /** Insets the painted bands to leave one spacing-4 token between rows; row labels keep their original pitch. */
  separateRows?: boolean;
  /** Target tick spacing in pixels. The default is 160. */
  tickSpacing?: number;
  /** Optional colour-state legend in declared order (same shape as `topNBar.legend`): shown in the legend row, used for dense-bin hover names and tie order. */
  legend?: { label: string; colorToken: ThemeColorToken }[];
};
const noInstants: number[] = [];
/** The cell of a lane name inside its padding. */
const LANE_NAME_ROOM = { width: GUTTER - 16, height: ROW_HEIGHT };
/** Lane times are equipment wall-clock encoded as UTC epoch ms (ADR-0064): the CSV keeps the calendar digits and the ms, with no zone suffix (#2792 C3). */
const wallClockCsv = (time: number) => new CsvVerbatim(new Date(time).toISOString().replace(/Z$/, ''));
const noOverlays: TimelineOverlay[] = [];
/** A swatch reads its token while it renders, so it renders again with the theme (#2723); the chart around it does not. */
function StateSwatch({ kind, colorToken }: { kind: 'rect' | 'dense-bin'; colorToken: ThemeColorToken }) {
  useThemeRevision();
  return <ChartLegendSample kind={kind} fill={token(colorToken)} {...(kind === 'rect' && { rx: CHART_MARKS.legendSwatchRadius })} />;
}
/** A standalone wall-clock interval chart. Pan, zoom and scroll never enter React state. */
export function LaneTimeline(props: LaneTimelineProps) {
  const { lang, t } = useI18n();
  const m = useMessages(CHART_MESSAGES);
  const section = useContext(AnalysisSectionContext);
  const root = useRef<HTMLElement>(null); const scroll = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null); const overlay = useRef<HTMLCanvasElement>(null); const axis = useRef<HTMLCanvasElement>(null);
  const spacer = useRef<HTMLDivElement>(null); const tooltip = useRef<HTMLDivElement>(null);
  const engine = useRef<ReturnType<typeof createLaneRenderer> | null>(null);
  // No ResizeObserver or a renderer that throws on start (jsdom): the renderer cannot start, the frame around it still renders (#1862).
  const [unavailable, setUnavailable] = useState(false);
  const markUnavailable = useCallback(() => setUnavailable(true), []);
  const model = useMemo(() => prepareLanes(props.lanes, props.densityInstants ?? noInstants), [props.lanes, props.densityInstants]);
  /** The boundary marks that some interval of the data has. */
  const boundaryKeys = useMemo(() => [
    ...(model.flat.some(({ segment }) => segment.startBoundary === 'orphan') ? [{ sample: 'carryover', text: m('laneStartUnknown') } as const] : []),
    ...(model.flat.some(({ segment }) => segment.endBoundary === 'open') ? [{ sample: 'open-end', text: m('laneEndUnknown') } as const] : []),
  ], [model, m]);
  const validLegend = useMemo(() => {
    const seen = new Set<ThemeColorToken>();
    return (props.legend ?? []).filter(entry => {
      if (!isThemeColorToken(entry.colorToken) || seen.has(entry.colorToken)) return false;
      seen.add(entry.colorToken);
      return true;
    });
  }, [props.legend]);
  const denseFillToken: ThemeColorToken = validLegend[0]?.colorToken ?? model.tokens[0] ?? props.paletteTokens?.find(isThemeColorToken) ?? 'chart-series-1';
  const hasDomainDensity = useMemo(() => !props.quiet && !unavailable && (densityBins(model.density, model.domain, 1)[0] ?? 0) > 0, [model, props.quiet, unavailable]);
  /** What the renderer last drew; it reports each change, so nothing here guesses it from the data. */
  const [stripVisible, setStripVisible] = useState(true);
  /** `model` had a dense row on screen: its key then keeps its room, so that zooming does not move the plot. */
  const [dense, setDense] = useState<{ model: typeof model | null; shown: boolean }>({ model: null, shown: false });
  const denseKey = dense.model === model;
  const generation = useChartFontGeneration({ enabled: true });
  const labels = useSameValue(model.lanes.map(lane => lane.label));
  const shown = useShownInputs({ labels, generation });
  const laneNames = useMemo(() => {
    // Without a document nothing measures, so a server writes the names whole; so does a panel that was never shown.
    return typeof document === 'undefined' || shown?.labels !== labels ? labels : fitRowNames(labels, LANE_NAME_ROOM, rowAxisFont());
  }, [labels, shown]);
  const overlays = useMemo(() => validateOverlays(props.overlays ?? noOverlays), [props.overlays]);
  const overlayLines = useMemo(() => overlaySummaries(overlays), [overlays]);
  const [localSelection, setLocalSelection] = useState<string | null>(props.defaultSelectedId ?? null);
  const selected = props.selectedId === undefined ? localSelection : props.selectedId;
  const selectedItem = selected ? model.byId.get(selected) : undefined;
  const [focusId, setFocusId] = useState<string | null>(null);
  const focused = (focusId ? model.byId.get(focusId) : undefined) ?? model.flat[0];
  const [hover, setHover] = useState<string | null>(null);
  const summaryId = useId(); const helpId = useId();
  useDockChartHead(summaryId, { acceptsHead: false });
  const brush = useRangeBrush(props.rangeBrush);
  const [table, setTable] = useState(false);
  // The table page belongs to one `lanes` input: new lanes start again at the first page and drop the old reference (#2792 C6).
  const [tablePageOf, setTablePageOf] = useState({ lanes: props.lanes, page: 0 });
  if (tablePageOf.lanes !== props.lanes) setTablePageOf({ lanes: props.lanes, page: 0 });
  // A standalone result line belongs to one data set, title and permission: any change clears it (#2792 C9).
  const csv = useCanvasChartCsv({ title: props.ariaLabel, fallbackName: 'timeline', exportActions: props.exportActions, resetOn: [props.lanes] });
  const exportGate = csv.gate;
  const brushOn = props.rangeBrush !== undefined;
  const brushRange = brushOn ? brush.range : null;
  const zoomControl = (label: string, Icon: typeof ZoomIn, onClick: () => void) => props.quiet
    ? <ChartZoomButton label={label} icon={Icon} onClick={onClick} />
    : <Button size="toolbar" variant={chartToolVariant(false)} onClick={onClick}><Icon className="size-3.5" aria-hidden /><span className="t-chart-tool">{label}</span></Button>;
  useImperativeHandle(props.ref, () => ({
    resetZoom: () => engine.current?.resetZoom(),
    reveal: index => engine.current?.reveal(index),
    revealById: id => engine.current?.revealById(id),
  }), []);
  const state: RendererState = {
    model, props, selectedId: selectedItem?.segment.id ?? null, lang, overlays,
    onSelect: id => { setLocalSelection(id); props.onSelectedChange?.(id); }, onHover: setHover,
    onDensityStripChange: setStripVisible,
    onDenseChange: drawn => setDense(prev => drawn ? { model, shown: true } : prev.shown ? { ...prev, shown: false } : prev),
    brush: brushOn ? { mode: brush.mode, range: brush.range, onSelect: brush.select } : null,
  };
  // The renderer is created once per mount; every later render only hands it the latest values, and `update()` diffs them.
  useEffect(() => {
    if (engine.current) { engine.current.update(state); return; }
    if (!root.current || !scroll.current || !canvas.current || !overlay.current || !axis.current || !spacer.current || !tooltip.current) return;
    try {
      if (typeof ResizeObserver === 'undefined') throw new Error('ResizeObserver is missing');
      // The renderer first touches its canvases in a later frame; probe them now so a missing 2d context selects the fallback (#1862).
      for (const target of [axis.current, canvas.current, overlay.current]) if (!target.getContext('2d')) throw new Error('Canvas 2d context is missing');
      engine.current = createLaneRenderer({ root: root.current, scroll: scroll.current, canvas: canvas.current, overlay: overlay.current, axis: axis.current, spacer: spacer.current, tooltip: tooltip.current, ...state });
    } catch (cause) {
      reportChartUnavailable(cause);
      markUnavailable();
    }
  });
  useEffect(() => () => { engine.current?.destroy(); engine.current = null; }, []);
  const tickText = (time: number) => props.formatTick?.(time) ?? utcTick(time);
  const fileBase = csv.fileBase;
  const tablePage = tablePageOf.page;
  // The state cell: the consumer's `formatState` text (a trend value), else the rank, then the boundary notes (#2792 C4).
  const segmentState = (segment: TimelineSegment, lane: TimelineLane) => [
    ...[props.formatState ? props.formatState(segment, lane) : segment.rank].filter((part): part is string => !!part),
    ...boundaryNotes(segment, lang),
  ].join(' · ');
  const tableColumns = [{ label: m('intervalColLane') }, { label: m('chartStart'), nowrap: true }, { label: m('chartEnd'), nowrap: true }, { label: m('intervalColState') }, { label: m('intervalColLength'), numeric: true, nowrap: true }];
  const tableRows = (from: number, to: number) => {
    const rows = [];
    for (let i = from; i < to; i += 1) {
      const { segment, laneIndex } = model.flat[i] as LaneItem;
      const lane = itemAt(model.lanes, laneIndex);
      rows.push({ key: segment.id, selected: segment.id === selectedItem?.segment.id, cells: [
        lane.label, tickText(segment.start), tickText(segment.end), segmentState(segment, lane) || '—', formatDurationMs(segment.end - segment.start, lang),
      ] });
    }
    return rows;
  };
  // The table's columns, with the CSV length in ms (#2792 C14).
  const exportCsv = () => csv.exportCsv(tableColumns.map(column => column.numeric ? `${column.label} (ms)` : column.label), () => {
    const rows: (string | number | CsvVerbatim)[][] = [];
    for (let i = 0; i < model.flat.length; i += 1) {
      const { segment, laneIndex } = model.flat[i] as LaneItem;
      const lane = itemAt(model.lanes, laneIndex);
      rows.push([lane.label, wallClockCsv(segment.start), wallClockCsv(segment.end), segmentState(segment, lane), segment.end - segment.start]);
    }
    return rows;
  });
  const capture = () => laneImageBlob({ axis: axis.current, plot: canvas.current, overlay: overlay.current, labels: spacer.current, names: laneNames, frame: engine.current?.frameForCapture() });
  function summary(item: typeof focused) {
    if (!item) return '';
    return segmentText(model, item, props.formatTooltip, lang);
  }
  return <section ref={root} role="region" aria-label={props.ariaLabel} aria-describedby={`${helpId} ${summaryId}`} tabIndex={0}
    className="relative min-w-0 rounded-lg border border-border-subtle bg-surface-card text-xs text-text-primary elevation-panel"
    onKeyDown={event => {
      if (event.target !== event.currentTarget) return;
      if (brushOn && brush.keyDown(event, engine.current?.view() ?? model.domain)) return;
      const index = focused?.index ?? 0;
      if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) {
        event.preventDefault();
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? model.flat.length - 1 : Math.max(0, Math.min(model.flat.length - 1, index + (event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1)));
        const item = model.flat[next]; if (item) { setFocusId(item.segment.id); engine.current?.reveal(next); }
      } else if (event.key === 'Enter' && focused) {
        event.preventDefault(); setLocalSelection(focused.segment.id); props.onSelectedChange?.(focused.segment.id);
      } else if (event.key === 'Escape') {
        event.preventDefault(); engine.current?.dropDrag(); setLocalSelection(null); props.onSelectedChange?.(null); engine.current?.clearHover(); setHover(null);
        if (brushOn) brush.clear();
      } else if (event.key === '+' || event.key === '=') { event.preventDefault(); engine.current?.zoom(0.8); }
      else if (event.key === '-') { event.preventDefault(); engine.current?.zoom(1.25); }
    }}>
    <ChartCardHeader reserveCorner={section !== null} title={<h3 className="t-card-title">{props.ariaLabel}</h3>}
      subtitle={props.description && <p className="text-xs text-text-muted">{props.description}</p>} actions={<>
        <InfoTip label={m('laneHowToInteract')}>{m(brushOn ? 'laneInteractionHelpBrush' : 'laneInteractionHelp')}</InfoTip>
        {zoomControl(m('laneZoomIn'), ZoomIn, () => engine.current?.zoom(0.8))}
        {zoomControl(m('laneZoomOut'), ZoomOut, () => engine.current?.zoom(1.25))}
        {brushOn && <Button type="button" size="toolbar" variant="toggle" aria-pressed={brush.mode} onClick={() => brush.setMode(!brush.mode)}><BrushIcon className="size-3.5" aria-hidden /><span className="t-chart-tool">{m('chartBrush')}</span></Button>}
        {zoomControl(m('laneZoomReset'), RotateCcw, () => { engine.current?.resetZoom(); if (brushOn) brush.clear(); })}
        <ChartTableToggle compact={props.quiet} shown={table} toggle={() => setTable(current => !current)} />
        {exportGate.allowed && <ChartExportMenu compact={props.quiet} exportCsv={exportCsv} tools={<>
          {props.imageCopy && <ChartImageCopyButton standalone={props.exportActions} onOutcome={exportGate.say} fileName={`${fileBase}.png`} capture={capture} />}
          {props.imagePrint && <ChartImagePrintButton standalone={props.exportActions} onOutcome={exportGate.say} title={() => props.ariaLabel} capture={capture} />}
        </>} />}
        {exportGate.allowed && <ImageActionStatus text={exportGate.status} />}
      </>} />
    {(validLegend.length > 0 || hasDomainDensity || boundaryKeys.length > 0 || denseKey) && (
      <div className={props.quiet ? 'sr-only' : cn(CHART_LEGEND_ROW, 'px-4 py-2 t-caption text-text-secondary')}>
        {validLegend.map(entry => (
          <span key={entry.colorToken} className={CHART_LEGEND_ITEM}>
            <StateSwatch kind="rect" colorToken={entry.colorToken} />
            {entry.label}
          </span>
        ))}
        {hasDomainDensity && <span className={cn(CHART_LEGEND_ITEM, !stripVisible && 'invisible')} aria-hidden={!stripVisible || undefined}>
          <ChartLegendSample kind="event-count" />
          {m('chartEventCount')}
        </span>}
        {props.quiet ? (boundaryKeys.length > 0 && <span className="sr-only">{boundaryKeys.map(({ text }) => text).join(' · ')}</span>)
          : boundaryKeys.map(({ sample, text }) => <span key={sample} className={CHART_LEGEND_ITEM}><ChartLegendSample kind={sample} />{text}</span>)}
        {denseKey && (props.quiet
          ? dense.shown && <span className="sr-only">{m('chartDenseBinKey')}</span>
          : <span className={cn(CHART_LEGEND_ITEM, !dense.shown && 'invisible')} aria-hidden={!dense.shown || undefined}>
              <StateSwatch kind="dense-bin" colorToken={denseFillToken} />
              {m('chartDenseBinKey')}
            </span>)}
      </div>
    )}
    <p id={helpId} className="sr-only">{m(brushOn ? 'laneInteractionHelpBrush' : 'laneInteractionHelp')}</p>
    {unavailable ? <ChartUnavailable /> : (
    <div className="scrollbar-panel overflow-x-auto">
      <div className="min-w-[352px]">
        <canvas ref={axis} aria-hidden className="block w-full" />
        <div ref={scroll} data-lane-scroll onScroll={() => clearGutterName(canvas.current)} className="relative scrollbar-panel overflow-y-auto overscroll-contain">
          <div className="sticky top-0 h-0"><canvas ref={canvas} role="img" aria-label={props.ariaLabel} className="block w-full touch-pan-y"
            onPointerLeave={() => clearGutterName(canvas.current)}
            onPointerMove={event => {
              const { left, top } = event.currentTarget.getBoundingClientRect();
              const row = Math.floor((event.clientY - top + lookLaneScroll(scroll.current)) / ROW_HEIGHT);
              showGutterName(event.currentTarget, event.clientX - left < GUTTER ? labels[row] : undefined, laneNames[row]);
            }} /><canvas ref={overlay} aria-hidden className="pointer-events-none absolute left-0 top-0 block w-full" /></div>
          <div ref={spacer} className="pointer-events-none relative">
            {model.lanes.map((lane, i) => <div key={lane.id} className="relative h-6 w-28 overflow-hidden whitespace-nowrap bg-surface-card px-2 py-1 text-text-secondary">
              {laneNames[i] === lane.label ? lane.label : <><span className="sr-only">{lane.label}</span><PaintedText text={laneNames[i] ?? ''} /></>}
            </div>)}
          </div>
        </div>
      </div>
    </div>
    )}
    {!model.flat.length && <p className="px-4 py-3 text-text-secondary">{m('chartNoData')}</p>}
    <section aria-label={m('chartSelectionSummaryRegion')} className={props.quiet && !brushRange ? 'sr-only' : 'bg-surface-sunken px-4 py-2 text-text-secondary'}>{brushRange
      ? <><span className={props.quiet ? 'sr-only' : undefined}>{t('selectedRange')}: {tickText(brushRange[0])}–{tickText(brushRange[1])}</span>{' '}<Button type="button" size="toolbar" variant={props.quiet ? 'ghost' : chartToolVariant(false)} onClick={() => engine.current?.showRange(brushRange)}>{!props.quiet && <ZoomIn className="size-3.5" aria-hidden />}<span className="t-chart-tool">{m('intervalZoomToSelection')}</span></Button></>
      : selectedItem ? summary(selectedItem) : m('chartNoSelection')}</section>
    {table && <IntervalTable title={m('laneIntervalList')} columns={tableColumns} count={model.flat.length} rows={tableRows} page={tablePage} onPage={page => setTablePageOf({ lanes: props.lanes, page })} />}
    {overlayLines.length > 0 && <ul aria-label={m('laneMarkedTimes')} className="sr-only">{overlayLines.map((line, i) => <li key={i}>{line}</li>)}</ul>}
    <p id={summaryId} role="status" aria-live="polite" className={props.quiet ? 'sr-only' : 'px-4 py-2 text-text-secondary'}>{summary(focused)}</p>
    <ChartTrustFooter trust={props.trust} assessments={props.assessments} />
    <BodyTooltipPortal domRef={tooltip} hidden={!hover} className="pointer-events-none fixed z-50 max-w-xs whitespace-pre-line break-words rounded border border-border-subtle bg-surface-card px-3 py-2 text-xs text-text-primary shadow-lg">{hover}</BodyTooltipPortal>
  </section>;
}

import { CHART_MARKS } from './chartMarks';
import { CHART_LEGEND_ITEM, CHART_LEGEND_ROW, ChartLegendSample } from './ChartStatusLegend';
import { token } from './EChart';
import { useDockChartHead } from '../dock/DockChartHead';
import {
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import { BodyTooltipPortal } from './bodyTooltipPortal';
import { Ban, BrushIcon, Inbox, Info, RotateCcw, ServerCrash, ZoomIn, ZoomOut } from 'lucide-react';
import { Button, Tooltip, TooltipContent, TooltipProvider, TooltipTrigger, cn } from '@ap/ui';
import { isThemeColorToken, useThemeRevision, type ThemeColorToken } from '@ap/ui/theme';
import { formatNumber } from '@ap/contracts';
import { useI18n, useMessages } from '@ap/kernel';
import { COMPONENTS_MESSAGES } from '../messages';
import { AnalysisSectionContext } from '../archetypes/AnalysisSectionContext';
import { useRangeBrush } from './useRangeBrush';
import { LoadingBlock, StateMessage } from '../StateView';
import { ChartTrustFooter } from './analysisChartFrameParts';
import { chartToolVariant } from './chartChrome';
import { ChartExportMenu, ChartTableToggle } from './ChartInteractionToolbar';
import { ImageActionStatus } from './ChartImageCopyButton';
import { IntervalTable } from './canvasChartTable';
import { useCanvasChartCsv } from './useCanvasChartCsv';
import { OrderedIntervalPlot, type OrderedDenseModel } from './OrderedIntervalPlot';
import { prepareDenseRowPieces, type DenseRowPieces } from './denseIntervalBins';
import { densityBins } from './laneTimelineGeometry';
import {
  clampOrderView,
  orderedTooltipPosition,
  visiblePartialGaps,
  validOrderDomain,
  validOrderedItems,
  visibleOrderedItems,
} from './orderedIntervalGeometry';
import {
  ORDERED_TRACK_RESPONSE_LIMIT,
  type OrderedIntervalTrackProps,
  type OrderedTrackItem,
  type OrderedTrackLoadState,
  type OrderedTrackMarker,
} from './orderedIntervalTypes';
import { itemAt } from '../itemAt';

const MARKER_KIND_KEY = {
  boundary: 'intervalFileBoundary',
  inversion: 'intervalTimeInversion',
  partial: 'intervalPartialBoundary',
} as const;

const hasOpenEnd = (item: OrderedTrackItem) => item.kind !== 'point' && item.orderEnd === undefined;

/** Consumer-declared order intervals. No pairing, timestamp sorting or domain interpretation. */
export function OrderedIntervalTrack(props: OrderedIntervalTrackProps) {
  return <OrderedIntervalTrackSource key={props.sourceKey} {...props} />;
}

function OrderedIntervalTrackSource(props: OrderedIntervalTrackProps) {
  const { t, lang } = useI18n();
  useThemeRevision(); // legend swatches read token colours while rendering (#2723)
  const m = useMessages(COMPONENTS_MESSAGES);
  const section = useContext(AnalysisSectionContext);
  const domainValid = validOrderDomain(props.domain);
  const domainFrom = domainValid ? props.domain[0] : 0;
  const domainTo = domainValid ? props.domain[1] : 1;
  const domain = useMemo<[number, number]>(() => [domainFrom, domainTo], [domainFrom, domainTo]);
  const displayOrder = useMemo(
    () =>
      props.formatTick ??
      (props.axis === 'time' && props.formatTime
        ? props.formatTime
        : (value: number) => formatNumber(value, lang, { maximumFractionDigits: domain.every(Number.isInteger) ? 0 : 2 })),
    [props.formatTick, props.axis, props.formatTime, lang, domain],
  );
  const [initialView] = useState(() => clampOrderView(props.initialView ?? domain, domain));
  const [viewState, setView] = useState(initialView);
  const view = useMemo(() => clampOrderView(viewState, domain), [viewState, domain]);
  const [loaded, setLoaded] = useState<{ items: readonly OrderedTrackItem[]; range: [number, number] } | null>(null);
  const [request, setRequest] = useState<OrderedTrackLoadState>('ready');
  const [round, setRound] = useState(0);
  // The request generation of the last successful response: CSV exports only the answer to the current request (#2792 C2).
  const [answered, setAnswered] = useState<number | null>(null);
  const [recovered, setRecovered] = useState<{ title?: string; body?: unknown } | null>(null);
  const [selection, setSelection] = useState<string | null>(null);
  const [focusId, setFocusId] = useState<string | null>(null);
  const [hasKeyboardFocus, setHasKeyboardFocus] = useState(false);
  const lastInput = useRef<'keyboard' | 'pointer'>('keyboard');
  useEffect(() => {
    const onKey = () => { lastInput.current = 'keyboard'; };
    const onPointer = () => { lastInput.current = 'pointer'; };
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('pointerdown', onPointer, true);
    document.addEventListener('mousedown', onPointer, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('pointerdown', onPointer, true);
      document.removeEventListener('mousedown', onPointer, true);
    };
  }, []);
  const [laneReveal, setLaneReveal] = useState(0);
  const [gestureClears, setGestureClears] = useState(0);
  const brush = useRangeBrush();
  const brushRange = brush.range;
  const [textView, setTextView] = useState(false);
  const [page, setPage] = useState(0);
  const [timeLabels, setTimeLabels] = useState(false);
  const [hover, setHover] = useState<{ item: OrderedTrackItem | null; text?: string; x: number; y: number } | null>(null);
  /** Null until a dense row was on screen; from then on its key keeps its room, so that zooming does not move the plot. */
  const [denseShown, setDenseShown] = useState<boolean | null>(null);
  const helpId = useId();
  const summaryId = useId();
  useDockChartHead(summaryId, { acceptsHead: false });
  const tooltip = useRef<HTMLDivElement>(null);
  const kind = props.state?.kind ?? 'ready';
  const restricted =
    !domainValid || kind === 'forbidden' || kind === 'unsupported' || kind === 'empty';
  const sourceItems = props.onRangeRequest && loaded !== null ? loaded.items : props.items;
  const overCap = sourceItems.length > ORDERED_TRACK_RESPONSE_LIMIT;
  const data = useMemo(
    () => (overCap ? [] : validOrderedItems(sourceItems)),
    [sourceItems, overCap],
  );
  const sortedData = useMemo(
    () => [...data].sort((a, b) => a.orderStart - b.orderStart),
    [data],
  );
  // Pre-flatten overlapping intervals per lane once per model, never per redraw (#4560).
  const denseModel = useMemo<OrderedDenseModel>(() => {
    const stateIndex = new Map<string, number>();
    const stateTokens: ThemeColorToken[] = [];
    const stateLabels: string[] = [];
    for (const [key, state] of Object.entries(props.states)) {
      stateIndex.set(key, stateTokens.length);
      stateTokens.push(isThemeColorToken(state.colorToken) ? state.colorToken : 'chart-no-data');
      stateLabels.push(state.label);
    }
    // Register undeclared states in first-appearance input order (`data`), not start-sorted order.
    for (const item of data) {
      if (item.kind === 'point') continue;
      if (!stateIndex.has(item.state)) {
        stateIndex.set(item.state, stateTokens.length);
        stateTokens.push('chart-no-data');
        stateLabels.push(item.state);
      }
    }
    const byLaneItems = new Map<string, OrderedTrackItem[]>();
    for (const item of sortedData) {
      if (item.kind === 'point') continue;
      const list = byLaneItems.get(item.laneKey);
      if (list) list.push(item);
      else byLaneItems.set(item.laneKey, [item]);
    }
    const byLane = new Map<string, DenseRowPieces>();
    for (const [laneKey, list] of byLaneItems) {
      byLane.set(
        laneKey,
        prepareDenseRowPieces(
          list.length,
          (i) => itemAt(list, i).orderStart,
          (i) => itemAt(list, i).orderEnd ?? domain[1],
          (i) => stateIndex.get(itemAt(list, i).state) ?? 0,
        ),
      );
    }
    return { byLane, stateTokens, stateLabels };
  }, [data, sortedData, props.states, domain]);
  const laneKeys = useMemo(() => props.lanes.map((lane) => lane.laneKey), [props.lanes]);
  const pointOrders = useMemo(() => {
    const keys = new Set(laneKeys);
    const orders: number[] = [];
    for (const item of sortedData) {
      if (item.kind === 'point' && keys.has(item.laneKey)) orders.push(item.orderStart);
    }
    return orders;
  }, [sortedData, laneKeys]);
  /** The special marks that some item of the data has. */
  const keysInData = useMemo(() => ({
    point: data.some((item) => item.kind === 'point'),
    eventCount: (densityBins(pointOrders, domain, 1)[0] ?? 0) > 0,
    openEnd: data.some(hasOpenEnd),
    carryover: data.some((item) => item.carryover),
  }), [data, pointOrders, domain]);
  /** What the plot last drew; it reports each change, so nothing here guesses it from the data. */
  const [stripVisible, setStripVisible] = useState(true);
  const clearKeyboardFocus = useCallback(() => setHasKeyboardFocus(false), []);
  const visible = useMemo(
    () => visibleOrderedItems(sortedData, view, laneKeys),
    [sortedData, view, laneKeys],
  );
  const focused = visible.find((item) => item.id === focusId) ?? visible[0];
  const selectedId = props.selectedId === undefined ? selection : props.selectedId;
  const selected = data.find((item) => item.id === selectedId);
  const loading = !restricted && (kind === 'loading' || request === 'loading');
  const recoveringError =
    kind === 'error' &&
    recovered !== null &&
    recovered.title === props.state?.title &&
    recovered.body === props.state?.body;
  const failed = overCap || (kind === 'error' && !recoveringError) || request === 'error';
  // The request effect's inputs (`view` reference included: a new domain re-requests the same ends) get a new generation in this
  // render, before the effect runs, so a restored permission or new range never offers the old answer as CSV (#2792 PR2 C2).
  const requestKey = `${round}|${restricted}|${kind}|${recoveringError}|${!!props.onRangeRequest}`;
  const [requestGen, setRequestGen] = useState({ view, key: requestKey, n: 0 });
  if (requestGen.view !== view || requestGen.key !== requestKey) setRequestGen({ view, key: requestKey, n: requestGen.n + 1 });
  // The standalone result line belongs to the CSV's rows, lanes, range, title and permission; a notice alone keeps it (#2792 PR2 C3, C6).
  const csv = useCanvasChartCsv({ title: props.ariaLabel, fallbackName: 'track', exportActions: props.exportActions, resetOn: [sourceItems, props.lanes, view[0] + 0, view[1] + 0, restricted] }); // `+ 0` folds -0 into 0: the same range keeps its CSV status, as the old string key did (#2888 review)
  const exportGate = csv.gate;
  const loadObserver = useRef(props.onLoadStateChange);
  useEffect(() => {
    loadObserver.current = props.onLoadStateChange;
  }, [props.onLoadStateChange]);
  const reportLoad = useCallback(
    (state: OrderedTrackLoadState) => loadObserver.current?.(state),
    [],
  );
  useEffect(() => {
    if (kind !== 'error') setRecovered(null);
  }, [kind]);
  const rangeLoader = useRef(props.onRangeRequest);
  useEffect(() => { rangeLoader.current = props.onRangeRequest; }, [props.onRangeRequest]);
  const hasRangeLoader = !!props.onRangeRequest;
  useEffect(() => {
    const loader = rangeLoader.current;
    if (restricted || (kind === 'error' && !recoveringError) || !hasRangeLoader || !loader) {
      setRequest('ready');
      return;
    }
    const controller = new AbortController();
    const generation = requestGen.n;
    const reqFrom = view[0];
    const reqTo = view[1];
    setRequest('loading');
    reportLoad('loading');
    const load = async () => {
      try {
        const result = await loader(reqFrom, reqTo, controller.signal);
        if (controller.signal.aborted) return;
        if (result.length > ORDERED_TRACK_RESPONSE_LIMIT)
          throw new Error('OrderedIntervalTrack response limit exceeded');
        setLoaded({ items: result, range: [reqFrom, reqTo] });
        setAnswered(generation);
        setRequest('ready');
        reportLoad('ready');
      } catch {
        if (!controller.signal.aborted) {
          setRequest('error');
          reportLoad('error');
        }
      }
    };
    void load();
    return () => controller.abort();
  }, [restricted, kind, recoveringError, hasRangeLoader, view, round, reportLoad, requestGen.n]);
  useEffect(() => {
    const element = tooltip.current;
    if (!element || !hover) return;
    const { left, top } = orderedTooltipPosition(
      hover.x,
      hover.y,
      element.offsetWidth,
      element.offsetHeight,
      window.innerWidth,
      window.innerHeight,
    );
    element.style.left = `${left}px`;
    element.style.top = `${top}px`;
  }, [hover]);
  const knownRange = useMemo<[number, number]>(() => {
    if (!hasRangeLoader) return domain;
    // The range the items came with: it does not move with a new domain.
    const accepted = loaded !== null ? loaded.range : initialView;
    return [Math.max(accepted[0], view[0]), Math.min(accepted[1], view[1])];
  }, [hasRangeLoader, loaded, initialView, view, domain]);
  const clearBinHover = useCallback(() => {
    setHover((prev) => (prev?.text !== undefined ? null : prev));
  }, []);
  const moveView = useCallback(
    (range: [number, number]) => {
      setView((previous) => {
        const next = clampOrderView(range, [domainFrom, domainTo]);
        return previous[0] === next[0] && previous[1] === next[1] ? previous : next;
      });
      setHover(null);
      setPage(0);
    },
    [domainFrom, domainTo],
  );
  const zoom = useCallback(
    (factor: number, anchor = (view[0] + view[1]) / 2) => {
      const ratio = (anchor - view[0]) / (view[1] - view[0]);
      const span = (view[1] - view[0]) * factor;
      moveView([anchor - span * ratio, anchor + span * (1 - ratio)]);
    },
    [view, moveView],
  );
  function select(item: OrderedTrackItem | null) {
    if (item) setFocusId(item.id);
    setSelection(item?.id ?? null);
    props.onSelect?.(item);
  }

  const laneLabel = (item: OrderedTrackItem) => props.lanes.find((lane) => lane.laneKey === item.laneKey)?.label ?? '';
  function itemReasons(item: OrderedTrackItem, exclude: readonly string[]) {
    const open = hasOpenEnd(item);
    const reasons: string[] = [];
    if (item.kind === 'point') reasons.push(m('intervalPointEvent'));
    if (open) reasons.push(m('laneEndUnknown'));
    if (item.carryover) reasons.push(m('intervalBoundaryCarryover'));
    if (open || item.carryover) reasons.push(m('intervalIncomplete'));
    return reasons.filter((reason) => !exclude.includes(reason));
  }
  function itemState(item: OrderedTrackItem) {
    const stateLabel = props.states[item.state]?.label ?? item.state;
    return [stateLabel, ...itemReasons(item, [stateLabel.trim()])].filter((part) => part.trim() !== '').join(' · ');
  }
  function itemOrder(item: OrderedTrackItem) {
    if (item.kind === 'point') return displayOrder(item.orderStart);
    const end = item.orderEnd === undefined ? m('laneEndUnknown') : displayOrder(item.orderEnd);
    return `${displayOrder(item.orderStart)}–${end}`;
  }
  function itemText(item: OrderedTrackItem) {
    const stateLabel = props.states[item.state]?.label ?? item.state;
    return [
      laneLabel(item),
      item.label,
      stateLabel,
      ...itemReasons(item, [stateLabel.trim(), item.label.trim()]),
      itemOrder(item),
    ].filter((part) => part.trim() !== '').join(' · ');
  }
  function markerText(marker: OrderedTrackMarker) {
    const kindLabel = m(MARKER_KIND_KEY[marker.kind]);
    const hasLabel = marker.label.trim() !== '';
    const parts: string[] = [];
    if (!hasLabel || marker.label !== kindLabel) parts.push(kindLabel);
    if (hasLabel) parts.push(marker.label);
    parts.push(displayOrder(marker.order));
    return parts.join(' · ');
  }
  function rangeAnnotations() {
    return (
      <>
        {(props.markers ?? [])
          .filter((marker) => marker.order >= view[0] && marker.order <= view[1])
          .map((marker) => (
            <span className="block" key={`${marker.kind}:${marker.order}:${marker.label}`}>
              {markerText(marker)}
            </span>
          ))}
        {visiblePartialGaps(props.partialGaps, view).map((gap) => (
          <span className="block" key={`${gap.orderStart}:${gap.orderEnd}`}>
            {m('intervalUnreceived')}: {displayOrder(gap.orderStart)}–
            {displayOrder(gap.orderEnd)}
          </span>
        ))}
      </>
    );
  }
  function keyboard(event: KeyboardEvent<HTMLElement>) {
    if (event.target !== event.currentTarget || restricted) return;
    setHasKeyboardFocus(true);
    if (event.key === 'Escape') {
      event.preventDefault();
      select(null);
      setHover(null);
      brush.clear();
      setGestureClears(n => n + 1);
      return;
    }
    if (event.key === '+' || event.key === '=') {
      event.preventDefault();
      zoom(0.8);
      return;
    }
    if (event.key === '-') {
      event.preventDefault();
      zoom(1.25);
      return;
    }
    if (event.key === 'Enter' && focused) {
      event.preventDefault();
      select(focused);
      return;
    }
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key))
      return;
    event.preventDefault();
    if (brush.keyDown(event, view)) return;
    if (!focused) return;
    const laneItems = visible.filter((item) => item.laneKey === focused.laneKey);
    const index = laneItems.findIndex((item) => item.id === focused.id);
    let next =
      laneItems[
        Math.max(0, Math.min(laneItems.length - 1, index + (event.key === 'ArrowLeft' ? -1 : 1)))
      ];
    if (event.key === 'Home') next = laneItems[0];
    if (event.key === 'End') next = laneItems.at(-1) ?? focused;
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      const row = props.lanes.findIndex((lane) => lane.laneKey === focused.laneKey);
      const lane = itemAt(
        props.lanes,
        Math.max(0, Math.min(props.lanes.length - 1, row + (event.key === 'ArrowUp' ? -1 : 1))),
      );
      next =
        visible
          .filter((item) => item.laneKey === lane.laneKey)
          .reduce<OrderedTrackItem | undefined>(
            (best, item) =>
              !best ||
              Math.abs(item.orderStart - focused.orderStart) <
                Math.abs(best.orderStart - focused.orderStart)
                ? item
                : best,
            undefined,
          ) ?? focused;
    }
    if (next) { setFocusId(next.id); setLaneReveal(n => n + 1); }
  }
  const help = m('intervalHelp');
  const itemEnd = (item: OrderedTrackItem) => (item.kind === 'point' ? undefined : item.orderEnd);
  const tableColumns = [
    { label: m('intervalColLane') },
    { label: m('intervalColItem') },
    { label: m('chartStart'), numeric: true, nowrap: true },
    { label: m('chartEnd'), numeric: true, nowrap: true },
    { label: m('intervalColState') },
    { label: m('intervalColLength'), numeric: true, nowrap: true },
  ];
  const tableRows = (from: number, to: number) =>
    visible.slice(from, to).map((item) => {
      const end = itemEnd(item);
      return {
        key: item.id,
        selected: selectedId === item.id,
        cells: [
          laneLabel(item),
          <button
            type="button"
            className="rounded-sm text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
            aria-pressed={selectedId === item.id}
            onClick={() => select(item)}
          >
            {item.label}
          </button>,
          displayOrder(item.orderStart),
          end === undefined ? '—' : displayOrder(end),
          itemState(item),
          end === undefined ? '—' : lengthText(end - item.orderStart),
        ],
      };
    });
  const answeredCurrent = !props.onRangeRequest || answered === requestGen.n;
  // A positive length never reads 0: below the table's six decimals it is written as an exponent (#2792 C7).
  const lengthText = (length: number) => Number.isInteger(length) ? formatNumber(length, lang, { maximumFractionDigits: 0 })
    : Math.abs(length) < 1e-6 ? length.toExponential() : formatNumber(length, lang, { maximumFractionDigits: 6 });
  const exportCsv = () => csv.exportCsv(tableColumns.map((column) => column.label), () => visible.map((item) => {
    const end = itemEnd(item);
    return [laneLabel(item), item.label, item.orderStart, end ?? '', itemState(item), end === undefined ? '' : end - item.orderStart];
  }));
  const retry = () => {
    props.state?.onRetry?.();
    if (kind === 'error' && props.onRangeRequest)
      setRecovered({ title: props.state?.title, body: props.state?.body });
    setRound((n) => n + 1);
  };
  const notice = (kind !== 'ready' && !recoveringError) || failed || !domainValid;
  return (
    <section
      aria-label={props.ariaLabel}
      aria-describedby={`${helpId} ${summaryId}`}
      aria-busy={loading}
      tabIndex={0}
      onFocus={(event) => {
        if (event.target !== event.currentTarget) return;
        let focusVisible = false;
        try { focusVisible = event.currentTarget.matches(':focus-visible'); } catch { /* jsdom */ }
        setHasKeyboardFocus(focusVisible || lastInput.current !== 'pointer');
      }}
      onBlur={(event) => {
        if (event.target === event.currentTarget) setHasKeyboardFocus(false);
      }}
      onKeyDown={keyboard}
      className="relative min-w-0 break-keep rounded-lg border border-border-subtle bg-surface-card text-xs text-text-primary elevation-panel"
    >
      <header
        className={cn(
          'flex flex-wrap items-start justify-between gap-2 px-4 pt-3',
          section && 'pr-12',
        )}
      >
        <div className="min-w-0">
          <h3 className="t-card-title">{props.ariaLabel}</h3>
          {props.description && <p className="text-xs text-text-muted">{props.description}</p>}
        </div>
        <div
          role="toolbar"
          aria-label={m('chartActions')}
          className="ml-auto flex flex-wrap items-center justify-end gap-1"
        >
          <TooltipProvider delayDuration={200}>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  aria-label={m('laneHowToInteract')}
                >
                  <Info className="size-3.5" aria-hidden />
                </Button>
              </TooltipTrigger>
              <TooltipContent className="max-w-xs break-keep">{help}</TooltipContent>
            </Tooltip>
          </TooltipProvider>
          <Button type="button" size="toolbar" variant={chartToolVariant(false)} disabled={restricted} onClick={() => zoom(0.8)}>
            <ZoomIn className="size-3.5" aria-hidden /><span className="t-chart-tool">{m('laneZoomIn')}</span>
          </Button>
          <Button type="button" size="toolbar" variant={chartToolVariant(false)} disabled={restricted} onClick={() => zoom(1.25)}>
            <ZoomOut className="size-3.5" aria-hidden /><span className="t-chart-tool">{m('laneZoomOut')}</span>
          </Button>
          <Button
            type="button"
            size="toolbar"
            variant="toggle"
            disabled={restricted}
            aria-pressed={brush.mode}
            onClick={() => brush.setMode(!brush.mode)}
          >
            <BrushIcon className="size-3.5" aria-hidden /><span className="t-chart-tool">{m('chartBrush')}</span>
          </Button>
          <Button
            type="button"
            size="toolbar"
            variant={chartToolVariant(false)}
            disabled={restricted}
            onClick={() => {
              moveView(domain);
              brush.clear();
            }}
          >
            <RotateCcw className="size-3.5" aria-hidden /><span className="t-chart-tool">{m('laneZoomReset')}</span>
          </Button>
          {props.formatTime && (
            <Button
              type="button"
              size="toolbar"
              variant="toggle"
              disabled={restricted}
              aria-pressed={timeLabels}
              onClick={() => setTimeLabels(!timeLabels)}
            >
              <span className="t-chart-tool">{m('intervalTimeLabels')}</span>
            </Button>
          )}
          <ChartTableToggle shown={textView} disabled={restricted} toggle={() => setTextView(!textView)} />
          {/* Only the answered current range exports: not while a range loads or after it failed (#2792 C2). */}
          {exportGate.allowed && !restricted && !loading && !failed && answeredCurrent && <ChartExportMenu exportCsv={exportCsv} />}
          {exportGate.allowed && !restricted && <ImageActionStatus text={exportGate.status} />}
        </div>
      </header>
      <p id={helpId} className="sr-only">
        {help}
      </p>
      {!restricted && (
        <div className={cn(CHART_LEGEND_ROW, 'px-4 py-2 t-caption text-text-secondary')}>
          {Object.entries(props.states).map(([key, state]) => (
            <span key={key} className={CHART_LEGEND_ITEM}>
              <ChartLegendSample kind="rect" fill={token(isThemeColorToken(state.colorToken) ? state.colorToken : 'chart-no-data')} rx={CHART_MARKS.legendSwatchRadius} />
              {state.label}
            </span>
          ))}
          {keysInData.point && <span className={CHART_LEGEND_ITEM}>
            <ChartLegendSample kind="diamond" className="fill-chart-no-data stroke-text-secondary" />
            {m('intervalPointEvent')}
          </span>}
          {!textView && !(loading && data.length === 0) && keysInData.eventCount && <span className={cn(CHART_LEGEND_ITEM, !stripVisible && 'invisible')} aria-hidden={!stripVisible || undefined}>
            <ChartLegendSample kind="event-count" />
            {m('chartEventCount')}
          </span>}
          {keysInData.openEnd && <span className={CHART_LEGEND_ITEM}>
            <ChartLegendSample kind="open-end" />
            {m('intervalEndUnknownIncomplete')}
          </span>}
          {keysInData.carryover && <span className={CHART_LEGEND_ITEM}>
            <ChartLegendSample kind="carryover" />
            {m('intervalBoundaryCarryoverIncomplete')}
          </span>}
          {!textView && !(loading && data.length === 0) && denseShown !== null && <span className={cn(CHART_LEGEND_ITEM, !denseShown && 'invisible')} aria-hidden={!denseShown || undefined}>
            <ChartLegendSample kind="dense-bin" fill={token(denseModel.stateTokens[0] ?? 'chart-series-1')} />
            {m('chartDenseBinKey')}
          </span>}
        </div>
      )}
      {notice && (
        <div className="px-4 py-2">
          <StateMessage
            compact
            tone={failed ? 'danger' : kind === 'forbidden' ? 'warning' : 'neutral'}
            icon={
              kind === 'forbidden' ? (
                <Ban className="size-4" aria-hidden />
              ) : failed ? (
                <ServerCrash className="size-4" aria-hidden />
              ) : kind === 'empty' ? (
                <Inbox className="size-4" aria-hidden />
              ) : (
                <Info className="size-4" aria-hidden />
              )
            }
            title={
              props.state?.title ||
              m(!domainValid ? 'intervalUnsupportedRange' : 'intervalRangeFailed')
            }
            body={props.state?.body}
            action={
              (failed || kind === 'empty') && (props.onRangeRequest || props.state?.onRetry) ? (
                <Button type="button" size="toolbar" variant="secondary" onClick={retry}>
                  {props.state?.retryLabel ?? t('retry')}
                </Button>
              ) : undefined
            }
          />
        </div>
      )}
      {!restricted && (
        <>
          <p className="px-4 py-1 t-caption text-text-secondary">
            {props.axisLabel && <>{props.axisLabel}{' '}</>}
            {displayOrder(view[0])}–{displayOrder(view[1])} ·{' '}
            {m('intervalSummaryCount', { lanes: props.lanes.length, items: visible.length })}
            {loading && data.length > 0 && (
              <span className="ml-2 t-caption text-text-secondary">
                {m('intervalLoading')}
              </span>
            )}
          </p>
          {loading && data.length === 0 ? (
            <div className="px-4 py-2">
              <LoadingBlock />
            </div>
          ) : (
            <div className={loading ? 'opacity-50' : undefined}>
              {textView ? (
                <IntervalTable
                  title={m('intervalVisibleItemList')}
                  columns={tableColumns}
                  count={visible.length}
                  rows={tableRows}
                  page={page}
                  onPage={setPage}
                  caption={rangeAnnotations()}
                  describedBy={summaryId}
                />
              ) : (
                <OrderedIntervalPlot
                  {...props}
                  formatTick={displayOrder}
                  items={visible}
                  pointOrders={pointOrders}
                  domain={domain}
                  knownRange={knownRange}
                  denseModel={denseModel}
                  lang={lang}
                  view={view}
                  selected={selectedId}
                  focused={focused?.id ?? null}
                  showFocus={hasKeyboardFocus}
                  onPointerInteract={clearKeyboardFocus}
                  onDensityStripChange={setStripVisible}
                  onDenseChange={(drawn) => setDenseShown((prev) => drawn || (prev === null ? null : false))}
                  onDenseInvalidate={clearBinHover}
                  focusedLane={props.lanes.findIndex((lane) => lane.laneKey === focused?.laneKey)}
                  laneReveal={laneReveal}
                  gestureClears={gestureClears}
                  timeLabels={timeLabels}
                  brushMode={brush.mode}
                  brush={brush.range}
                  onBrush={brush.select}
                  onView={moveView}
                  onZoom={zoom}
                  onSelect={select}
                  onHover={(item, x, y, text) => setHover(item || text ? { item, text, x, y } : null)}
                />
              )}
            </div>
          )}
          <section
            aria-label={m('chartSelectionSummaryRegion')}
            className="bg-surface-sunken px-4 py-2 text-text-secondary"
          >
            {brushRange ? (
              <>
                {t('selectedRange')}: {displayOrder(brushRange[0])}–
                {displayOrder(brushRange[1])}{' '}
                <Button type="button" size="toolbar" variant={chartToolVariant(false)} onClick={() => moveView([brushRange[0], brushRange[1]])}>
                  <ZoomIn className="size-3.5" aria-hidden /><span className="t-chart-tool">{m('intervalZoomToSelection')}</span>
                </Button>
              </>
            ) : selected ? (
              itemText(selected)
            ) : (
              m('chartNoSelection')
            )}
          </section>
        </>
      )}
      <output id={summaryId} aria-live="polite" className="block px-4 py-2 text-text-secondary">
        {!restricted && (
          <>
            {focused ? itemText(focused) : null}
            <span className="sr-only">{rangeAnnotations()}</span>
          </>
        )}
      </output>
      {kind !== 'forbidden' && <ChartTrustFooter trust={props.trust} assessments={props.assessments} />}
      {!restricted && hover && (
        <BodyTooltipPortal
          domRef={tooltip}
          className="pointer-events-none fixed z-50 max-w-xs whitespace-pre-line break-keep rounded border border-border-subtle bg-surface-card px-3 py-2 text-xs text-text-primary shadow-lg"
        >
          {hover.text ?? (hover.item ? itemText(hover.item) : null)}
        </BodyTooltipPortal>
      )}
    </section>
  );
}

import { useCallback, useContext, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentProps, type CSSProperties, type ReactNode, type Ref, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, X, ZoomIn } from 'lucide-react';
import { formatNumber, type Assessment } from '@ap/contracts';
import { formatText, useI18n, useMessages, usePreferenceController, usePreferenceState } from '@ap/kernel';
import { Button, cn, isFocusUnclaimed } from '@ap/ui';
import { AnalysisSectionContext } from '../archetypes/AnalysisSectionContext';
import { useDockChartHead } from '../dock/DockChartHead';
import { itemAt } from '../itemAt';
import { groupToggleName } from '../table/rowGroups';
import type { ChartTrust } from '../state/trustFormat';
import { ChartCardHeader, ChartTrustFooter } from './analysisChartFrameParts';
import { BodyTooltipPortal } from './bodyTooltipPortal';
import { formatDurationMs, IntervalTable } from './canvasChartTable';
import { ChartInteractionToolbar } from './ChartInteractionToolbar';
import { chartToolVariant } from './chartChrome';
import { MINUTE_MS } from './chartTimeLabels';
import { CHART_MARKS } from './chartMarks';
import { useChartFontGeneration } from './chartTextMeasure';
import { ChartLegendSample } from './ChartStatusLegend';
import { ChartUnavailable, reportChartUnavailable } from './ChartUnavailable';
import { useDetachFocusFallback } from '../state/useDetachFocusFallback';
import { WorkspacePanelVisibleContext } from '../workspace/panelContext';
import { clearGutterName } from './gutterName';
import { overlaySummaries, validateOverlays } from './laneTimelineOverlays';
import type { TimelineOverlay } from './laneTimelineTypes';
import { VIEW_UNDO_BINDING } from './input/chartBinding';
import { actionOf, chartKeymap, keyBindingOf, readChartKeys, type ChartKeyEvent } from './input/chartKeymap';
import { holdKey, type HeldHand } from './input/heldHand';
import { createHeldKeys, isEditable } from './input/heldKeys';
import { altFreesSnap, timelineGesture } from './timeline/timelineKeys';
import { TimelineHelp, TimelineTools } from './timeline/TimelineTools';
import { TimelineLegend, type TimelineLegendEntry } from './timeline/TimelineLegend';
import { TimelineMark, type TimelineMarkHandle } from './timeline/TimelineMarkLabel';
import type { TimelineFrame } from './timeline/timelineHost';
import { TIMELINE_OVERVIEW_END_INSET, TimelineOverview } from './timeline/TimelineOverview';
import { TimelineWheelHint } from './timeline/TimelineWheelHint';
import { CHART_MESSAGES } from './messages';
import type { TimelineChunk, TimelineData, TimelinePaint, TimelinePlotNote, TimelineRows } from './timelineTypes';
import type { ScreenGestureOf } from './timeline/timelineGestures';
import { isFocusKey } from './timeline/timelineFocus';
import { foldEmptyTimes, foldPlacements, foldRows, groupRuns, type GroupHeading } from './timeline/timelineFold';
import { barsIn, colorAt, layoutTimeline, MOST_COLORS, placedRows, placesOf, timelineAvailability, type TimelineBar } from './timeline/timelineLayout';
import { HEADER_HEIGHT } from './laneTimelineGeometry';
import { createTimelineRenderer, NAME_GUTTER, type OverviewDisplay, type ShownPlotNote, type TimelineBarPlace, type TimelineBarTarget, type TimelineHoverTarget, type TimelineState } from './timeline/timelineRenderer';
import type { RowStretch } from './timeline/timelineStrip';
import type { BarPlace } from './timeline/timelineStrip';
import { exactTime, exactTimes, secondTimes, type NamedTicks } from './timeline/timelineTicks';
import { rowValueText, type RowValues } from './timeline/timelineRowValues';
import { timelinePaletteCss } from './timeline/timelinePalette';
import { emptyTimes, type EmptyTime } from './timeline/timelineTimes';
import { DEFAULT_ROW, storeOf, useTimelineCanUndo, useTimelineView, type EscapeTarget, type TimelineView, type TimelineViewStore } from './timeline/timelineView';
import { useRowNames } from './timeline/useRowNames';
import { useRangeBrush, type AxisRange } from './useRangeBrush';
import { ChartActionMenuContent, ChartAnchoredActionMenu, type ChartMenuEntry, type ChartMenuItem } from './FramePointTools';
import { usePointMenu } from './usePointMenu';

export type TimelineProps = {
  /** Lets a person mark a time shared with the overview and time scatter. Off by default. */
  timeMark?: boolean;
  ariaLabel: string;
  /** The bars, by chunk of time. Memoize each layer: a new object of one layer redoes the work of that layer only. */
  data: TimelineData;
  rows: TimelineRows;
  /**
   * The ids of the folded groups, for a screen that keeps them. Memoize the set. Omitted, the timeline keeps them itself, all open at first.
   * Ids of groups that are not in the rows change nothing and stay in the set that `onCollapsedGroupsChange` gives.
   */
  collapsedGroups?: ReadonlySet<string>;
  onCollapsedGroupsChange?: (ids: ReadonlySet<string>) => void;
  /** The palette is also the legend: base entries first, then no-data and read states, then `emphasis` entries in top-first draw order. */
  paint: TimelinePaint;
  /** From `useTimelineView`: the visible time, the top row and the row height, held by the screen. Omitted, they end with this component. */
  view?: TimelineView;
  /** The chosen bar, outlined in every row it is on. Omit it and the timeline keeps the choice itself. */
  selectedBarId?: string | null;
  onSelectBar?: (barId: string | null) => void;
  /** A right click on a bar, or the menu key on the one the keyboard is at; `at` is in client px. Omitted, the browser's own menu opens. */
  onBarMenu?: (barId: string, at: { x: number; y: number }) => void;
  /** Actions on a bar. A changed revision retires an open menu, even if its bar still exists. */
  barActions?: {
    label: string;
    revision?: string;
    /** Show the bottom-right trigger button in the selection summary. Defaults to true. */
    summaryButton?: boolean;
    onOpen?: (location: { chunk: TimelineChunk; index: number }) => void;
    /** Releases work for the menu on dismissal, replacement or unmount. */
    onClose?: () => void;
    title: (id: string, location: { chunk: TimelineChunk; index: number }) => string;
    items: (id: string, location: { chunk: TimelineChunk; index: number }) => readonly ChartMenuItem[];
  };
  /** Additional controls in the selection summary. */
  selectionActions?: ReactNode;
  /** Optional control placed right after the title in the timeline header row. */
  toolbarStart?: ReactNode;
  /** The chosen time (epoch ms). Omit it and the timeline keeps it itself. With `onRangeSettle` it is the settled range only: a change of it ends a drag or a held key that is picking one. */
  range?: AxisRange | null;
  /** Called while the drag moves too; a cancelled drag gives back the range from before it. */
  onRangeChange?: (range: AxisRange | null) => void;
  /** Called once when a person has picked another range: the drag or the held key is let go, or the summary's button clears it. A cancelled gesture is not told. With it, `onRangeChange` carries only drafts and the range that a cancel gives back; `range` need not follow them. */
  onRangeSettle?: (range: AxisRange | null) => void;
  /** Opt-in: attaches the ends of a dragged range to the nearest visible bar edge within 8 CSS px in the row under the pointer. Holding Alt lets them go free, unless Alt is part of the person's own range drag. */
  rangeSnap?: 'bars';
  /**
   * What a turn of the wheel or a press does, asked once when it begins, with the part of the timeline it is on: `null` leaves it to the page, `undefined`
   * to the timeline. Its rule uses chart key preferences on the plot and for the wheel on the names. Axis and names drags zoom time and rows respectively.
   */
  gestureOf?: ScreenGestureOf;
  /** Marks over the bars. Memoize the array. */
  overlays?: TimelineOverlay[];
  /** Height of the axis and the rows. The default is 360 px. */
  height?: number;
  /** Size the axis and rows to the remaining height in a bounded flex column, instead of using `height`. */
  fill?: boolean;
  /** Content above the row names, aligned with the time axis. */
  rowHeader?: ReactNode;
  /** Show an adjustable overview below the plot. Pass rows and placements to give it a fixed basis of its own. */
  overview?: boolean | TimelineRows;
  /** Optional text after the legend samples, in the same row when it fits. */
  legendNote?: ReactNode;
  /** Show the visible bar summary. Defaults to true. Range actions and keyboard announcements remain available. */
  showSelectionSummary?: boolean;
  /** Named time spans above bars, by row ID. Provide spans in start order and memoize the map. */
  rowStretches?: ReadonlyMap<string, readonly RowStretch[]>;
  /** Optional text inside bars, indexed by the paint palette. Omit an entry to leave those bars unlabelled. */
  barLabels?: readonly (string | undefined)[];
  /** Expose the accessible table in the toolbar. Pass a heading to show one entry per Timeline row, using the full row value. Defaults to the bar table. */
  showBarTable?: boolean | { rowValuesHeading: string; rowHeading?: string; rowLabels?: ReadonlyMap<string, string> };
  /** When the plot shrinks, keep the selected row visible if its bar was visible before the resize. */
  keepSelectedRowOnResize?: boolean;
  formatTick?: (time: number) => string;
  /** An optional value beside each row, including headings by `group:<id>`. Share is a fraction from 0 to 1; omit it to leave out the bar. */
  rowValues?: RowValues;
  /** An optional note for a fully read, empty plot at rest. */
  plotNote?: TimelinePlotNote;
  /** Optional row gap, resting gutter labels, plot notes, and tick guides. All row maps use displayed row IDs. */
  rowPresentation?: TimelineState['rowPresentation'];
  /** Replaces the time span and automatic elapsed duration in text. Return an empty string to omit both. */
  formatTimes?: (from: number, to: number) => string;
  /** Named places along the axis. The last start before the view can label its left edge. */
  ticks?: NamedTicks;
  /** Name shown for `data.gaps`. */
  gapName?: string;
  /** Up and Down seek this bar key in the next row that has it. Return undefined for ordinary navigation. */
  rowKey?: (barId: string) => string | undefined;
  /** The shortest time the view goes to, in ms: finer than the data there is nothing to see. A shorter one is widened around its middle. 1 ms when omitted. */
  leastSpan?: number;
  /** Further text about a bar, for the tooltip, the summary and the screen reader. */
  describeBar?: (barId: string, location: { chunk: TimelineChunk; index: number }) => string | undefined;
  /** Use a nonempty `describeBar` as the bar name in those three places, replacing the row and palette labels. */
  describeBarAsName?: boolean;
  description?: ReactNode;
  trust?: ChartTrust;
  assessments?: Assessment[];
};
const noOverlays: TimelineOverlay[] = [];
const noHeadings: number[] = [];
const noEmptyTimes: readonly EmptyTime[] = [];
const startOf = (line: TimelineBar | EmptyTime) => 'kind' in line ? line.from : itemAt(line.chunk.start, line.bar);
/** The legend of the times without bars, as they are drawn. */
const EMPTY_SAMPLES: Record<EmptyTime['kind'], ReactNode> = {
  gap: <svg aria-hidden width="12" height="12" className="bg-chart-no-data stroke-chart-remainder"><path d="M0 4L4 0M0 12L12 0M8 12L12 8" /></svg>,
  failed: <span aria-hidden className="size-3 border border-dashed border-text-muted bg-surface-sunken" />,
  loading: <svg aria-hidden width="12" height="12" className="bg-surface-sunken fill-chart-remainder">{[[1, 1], [9, 1], [5, 5], [3, 9], [11, 9]].map(([x, y]) => <rect key={`${x} ${y}`} x={x} y={y} width="2" height="2" />)}</svg>,
};
/** A line may break beside a day, not at the hyphens in it. */
const wholeDays = (text: string) => text.split(/((?:[+-]\d{2})?\d{4}-\d{2}-\d{2})/).map((part, i) => i % 2 ? <span key={i} className="whitespace-nowrap">{part}</span> : part);
/** The shortest range the keyboard makes. */
const LEAST_RANGE_MS = 1_000;
const CHART_KEYS_PREFERENCE = ['chartKeys'] as const;
const UNDO_FOCUS_OVERLAY = 'dialog[open], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';
/** A row name inside its padding. */
const NAME_ROOM = { width: NAME_GUTTER - 16, height: DEFAULT_ROW };

function TimelineViewTools({ view, ...tools }: Omit<ComponentProps<typeof TimelineTools>, 'allRows' | 'canGoBack'> & { view: TimelineView }) {
  const allRows = useSyncExternalStore(useCallback(changed => view.subscribe(changed, { when: 'frame' }), [view]), () => view.get().rowHeight === 'all', () => false);
  const canGoBack = useTimelineCanUndo(view);
  return <TimelineTools {...tools} allRows={allRows} canGoBack={canGoBack} />;
}

type PublishPlotNote = (picture: ShownPlotNote | null) => void;

function TimelinePlotNoteView({ view, revision, root, publish }: {
  view: TimelineView; revision: TimelineData['revision']; root: RefObject<HTMLElement | null>; publish: Ref<PublishPlotNote>;
}) {
  // A scope can recur. Keep a separate identity for each visit to it.
  const scope = useMemo(() => ({ view, revision }), [view, revision]);
  const [shown, setShown] = useState<{ scope: typeof scope; picture: ShownPlotNote } | null>(null);
  const receive = useCallback<PublishPlotNote>(picture => { setShown(picture && { scope, picture }); }, [scope]);
  useImperativeHandle(publish, () => receive, [receive]);
  const picture = shown?.scope === scope ? shown.picture : null;
  const action = picture?.note.action;
  const actionLabel = action?.label;
  const button = useRef<HTMLButtonElement>(null);
  const focusPlot = () => root.current?.focus({ preventScroll: true });
  const watchAction = useDetachFocusFallback(focusPlot);
  const watchButton = useCallback((node: HTMLButtonElement | null) => {
    button.current = node;
    watchAction(node);
  }, [watchAction]);
  const [buttonSize, setButtonSize] = useState<{ label: string; width: number; height: number }>();
  // Match the card padding and border below. The toolbar button's 2px ring
  // and 2px offset fit inside the 4px compact padding. Reserve room for an ellipsis.
  const measured = buttonSize?.label === actionLabel ? buttonSize : undefined;
  const contentHeight = Math.max(20, measured?.height ?? 0);
  const contentWidth = action ? (measured?.width ?? Infinity) + 12 + 16 : 16;
  const heightWithPadding = (padding: number) => contentHeight + 2 * (padding + 1);
  const fits = !!picture && picture.width >= contentWidth + 2 * (12 + 1) && picture.height >= heightWithPadding(action ? 4 : 0);

  useLayoutEffect(() => {
    const node = button.current;
    if (!node || actionLabel === undefined) return;
    const measure = () => {
      const { width, height } = node.getBoundingClientRect();
      setButtonSize(last => last?.label === actionLabel && last.width === width && last.height === height ? last : { label: actionLabel, width, height });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [actionLabel, fits]);
  useLayoutEffect(() => () => {
    const node = button.current;
    if (node && node === document.activeElement) queueMicrotask(() => {
      if (!node.isConnected && isFocusUnclaimed()) root.current?.focus({ preventScroll: true });
    });
  }, [root]);

  return <div className={picture ? 'pointer-events-none absolute top-0 left-(--timeline-note-left) z-10 grid h-(--timeline-note-height) w-(--timeline-note-width) grid-cols-1 place-items-center overflow-clip' : 'sr-only'}
    style={picture ? {
      '--timeline-note-left': `${picture.left}px`, '--timeline-note-width': `${picture.width}px`, '--timeline-note-height': `${picture.height}px`,
    } as CSSProperties : undefined}>
    <div className={picture ? cn('flex min-w-0 max-w-full items-center justify-center gap-x-3 px-3 text-sm text-text-secondary',
      fits && 'rounded-md border border-border-subtle bg-surface-sunken',
      picture.height >= heightWithPadding(8) ? 'py-2' : picture.height >= heightWithPadding(4) ? 'py-1' : undefined) : undefined}>
      <span role="status" className="min-w-0 truncate" title={fits ? picture.note.text : undefined}>{fits ? picture.note.text : undefined}</span>
      {action && <Button key={fits ? 'action' : 'measure'} ref={fits ? watchButton : button} type="button" size="toolbar" variant="outline"
        className={fits ? 'pointer-events-auto' : 'invisible'} aria-hidden={!fits || undefined} disabled={!fits}
        onClick={() => { focusPlot(); picture?.go?.(); }}>{action.label}</Button>}
    </div>
  </div>;
}

/** Bars over time in rows, for analysis: a drag picks a time range. Zoom, scroll and row height never enter React state. */
export function Timeline(props: TimelineProps) {
  const { data, rows, paint, describeBar, onBarMenu } = props;
  const { lang, t } = useI18n(); const m = useMessages(CHART_MESSAGES);
  const account = usePreferenceController();
  usePreferenceState(account, CHART_KEYS_PREFERENCE);
  const chartKeys = account?.get('chartKeys');
  const keymap = useMemo(() => chartKeymap(readChartKeys(chartKeys)), [chartKeys]);
  const [heldKeys] = useState(createHeldKeys);
  useEffect(() => heldKeys.listen(), [heldKeys]);
  const section = useContext(AnalysisSectionContext);
  const panelVisible = useContext(WorkspacePanelVisibleContext);
  const root = useRef<HTMLElement>(null), scroll = useRef<HTMLDivElement>(null), spacer = useRef<HTMLDivElement>(null), tooltip = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null), overlay = useRef<HTMLCanvasElement>(null), axis = useRef<HTMLCanvasElement>(null);
  const engine = useRef<ReturnType<typeof createTimelineRenderer> | null>(null);
  const plotBox = useRef<HTMLDivElement>(null);
  const warnedFill = useRef(false);
  const [fittedHeight, setFittedHeight] = useState<number>();
  const [plot, setPlot] = useState<{ width: number; gutter: number; columns?: number }>();
  const setPlotSize = useCallback((width: number, gutter: number, columns?: number) => {
    setPlot(last => last?.width === width && last.gutter === gutter && last.columns === columns ? last : { width, gutter, columns });
  }, []);
  const [overviewDisplay, setOverviewDisplay] = useState<OverviewDisplay>();
  const [overviewUnavailable, setOverviewUnavailable] = useState(false);
  const mark = useRef<TimelineMarkHandle>(null);
  const markInput = useCallback(() => engine.current?.mark, []);
  const paintMark = useCallback((frame: TimelineFrame | null) => { mark.current?.paint(frame); }, []);
  const overviewInput = useCallback(() => engine.current?.overview, []);
  const watchMark = useDetachFocusFallback(() => root.current?.focus({ preventScroll: true }));
  const escapeHandled = useRef(false);
  const watchOverview = useDetachFocusFallback(() => root.current?.focus({ preventScroll: true }));
  const overviewStop = useRef<HTMLElement | null>(null);
  const watchSlider = useCallback((node: HTMLElement | null) => {
    overviewStop.current = node;
    watchOverview(node);
  }, [watchOverview]);
  useLayoutEffect(() => {
    const box = plotBox.current;
    if (!props.fill || !box || typeof ResizeObserver === 'undefined') return;
    const measure = () => { if (box.clientHeight > 0) setFittedHeight(box.clientHeight); };
    measure();
    const observer = new ResizeObserver(() => {
      measure();
      if (process.env.NODE_ENV !== 'production' && !warnedFill.current && box.clientHeight === 0 && box.clientWidth > 0) {
        warnedFill.current = true;
        console.warn('Timeline: fill has no plot height. Give it space in a bounded flex column.');
      }
    });
    observer.observe(box);
    return () => observer.disconnect();
  }, [props.fill, data.revision]);
  const [unavailable, setUnavailable] = useState(false);
  const markUnavailable = useCallback(() => { setUnavailable(true); }, []);
  const ownView = useTimelineView(), view = props.view ?? ownView, store = storeOf(view);
  const [local, setLocal] = useState<{ of: TimelineView; view: TimelineViewStore }>();
  const attached = local?.of === view ? local.view : view;
  const attachedStore = storeOf(attached);
  let publishPlotNote: PublishPlotNote | null = null;

  const [localCollapsed, setLocalCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const collapsed = props.collapsedGroups ?? localCollapsed;
  /** Two presses before the next render both count. */
  const latestCollapsed = useRef(collapsed);
  useEffect(() => { latestCollapsed.current = collapsed; });
  function toggleGroup(id: string) {
    const next = new Set(latestCollapsed.current); if (!next.delete(id)) next.add(id);
    latestCollapsed.current = next; setLocalCollapsed(next); props.onCollapsedGroupsChange?.(next);
  }
  const runs = useMemo(() => rows.groups && groupRuns(rows.rows, rows.groups), [rows.rows, rows.groups]);
  const parted = runs === null;
  const warnedParted = useRef(false);
  useEffect(() => {
    if (!parted) { warnedParted.current = false; return; }
    if (warnedParted.current) return;
    warnedParted.current = true;
    if (process.env.NODE_ENV !== 'production') console.warn('Timeline: `rows` are drawn without group headings, as a row names a group that is not in `groups`, the rows of a group do not follow each other, or a heading id clashes with a row id');
  }, [parted]);
  const fold = useMemo(() => runs?.length ? foldRows(rows.rows, runs, collapsed) : null, [rows.rows, runs, collapsed]);
  /** The rows of the picture. Texts name the rows as given: `rows`. */
  const pictured = useMemo((): TimelineRows => fold ? { ...rows, rows: fold.rows, placements: foldPlacements(fold, rows.placements) } : rows, [fold, rows]);
  const layout = useMemo(() => layoutTimeline(data, pictured), [data, pictured]);
  const empty = useMemo(() => emptyTimes(layout, data.gaps), [layout, data.gaps]);
  const picturedEmpty = useMemo(() => fold ? foldEmptyTimes(fold, empty) : empty, [fold, empty]);
  const overviewRows = !unavailable && overviewDisplay && props.overview ? props.overview === true ? rows : props.overview : undefined;
  const overviewTimes = useMemo(() => {
    if (!overviewRows || overviewUnavailable) return noEmptyTimes;
    return emptyTimes(timelineAvailability(data, overviewRows), data.gaps);
  }, [data, overviewRows, overviewUnavailable]);
  const givenRows = ({ chunk, bar }: TimelineBar) => placedRows(rows.placements.get(chunk.key), bar, rows.rows.length);
  /** The given rows a bar is on at one row of the picture: at a heading, those of its group. */
  const givenAt = (place: BarPlace) => !fold ? [place.row] : layout.rows[place.row]?.heading ? givenRows(place).filter(row => fold.shownOf[row] === place.row) : [itemAt(fold.givenOf, place.row)];
  const shownRowById = useMemo(() => {
    const byId = new Map<string, number>();
    for (const [index, row] of layout.rows.entries()) byId.set(row.id, index);
    return byId;
  }, [layout.rows]);
  /** The chunk of a reported bar as it is laid out now, or `undefined` once another chunk draws the bar or its data is gone. */
  const laidOut = ({ chunk, bar }: TimelineBar) => {
    const part = layout.chunks.find(entry => entry.chunk === chunk);
    return part && bar >= 0 && bar < part.chunk.start.length && !part.elsewhere.has(bar) ? part : undefined;
  };
  /** Present shown row index if a reported place still holds in `layout`, or `null`. Never searches by bar ID. */
  const liveRowOf = (place: Pick<TimelineBarPlace, 'chunk' | 'bar' | 'chosenRow'>, revision?: TimelineData['revision']): number | null => {
    if (revision !== undefined && revision !== data.revision) return null;
    const part = laidOut(place);
    if (!part) return null;
    const row = shownRowById.get(place.chosenRow.id);
    if (row === undefined) return null;
    return placedRows(part.placement, place.bar, layout.rows.length).includes(row) ? row : null;
  };
  const emptyNames: Record<EmptyTime['kind'], string> = { loading: m('intervalLoading'), failed: m('timelineFailed'), gap: props.gapName ?? m('chartNoData') };
  const countOf = useCallback((heading: GroupHeading) => formatText(CHART_MESSAGES.timelineGroupCount, lang, { count: formatNumber(heading.rows.length, lang) }), [lang]);
  const groupCountsInPlot = props.rowPresentation?.groupCountsInPlot;
  const gutterCount = useCallback((heading: GroupHeading) => groupCountsInPlot ? '' : countOf(heading), [groupCountsInPlot, countOf]);
  const nameOf = useRowNames(layout.rows, NAME_ROOM.width, NAME_ROOM.height, gutterCount);
  const barLabelFont = useChartFontGeneration({ enabled: !!props.barLabels });
  const rowStretches = useMemo(() => {
    if (!props.rowStretches?.size) return undefined;
    const shown = new Map<number, readonly RowStretch[]>();
    layout.rows.forEach(({ id }, row) => {
      const spans = props.rowStretches?.get(id);
      if (spans?.length) shown.set(row, spans);
    });
    return shown;
  }, [layout.rows, props.rowStretches]);
  const overlays = useMemo(() => validateOverlays(props.overlays ?? noOverlays), [props.overlays]);
  const overlayLines = useMemo(() => overlaySummaries(overlays, props.formatTimes), [overlays, props.formatTimes]);
  // With `onRangeSettle`, `range` is only what is settled and the draft of a gesture stays here. So whenever `range` changes under a gesture, it
  // came from elsewhere and wins. Without it, the consumer gives every range back, drafts too.
  const settles = props.onRangeSettle !== undefined;
  const [ownRange, setOwnRange] = useState<AxisRange | null>(null);
  const settledRange = props.range === undefined ? ownRange : props.range;
  const rangeOwner = `${data.revision}|${String(settledRange)}`;
  const [draft, setDraft] = useState<{ owner: string; range: AxisRange | null } | null>(null);
  if (draft && draft.owner !== rangeOwner) setDraft(null);
  const brush = useRangeBrush({
    value: settles ? (draft ? draft.range : settledRange) : props.range, minSpan: LEAST_RANGE_MS,
    onChange: next => { if (settles) setDraft({ owner: rangeOwner, range: next }); props.onRangeChange?.(next); },
  });
  function settleRange(next: AxisRange | null) {
    setDraft(null);
    if (String(next) === String(settledRange)) return;
    setOwnRange(next);
    props.onRangeSettle?.(next);
  }
  function dropDraft() { setDraft(null); props.onRangeChange?.(settledRange); }
  const rangeKey = useRef<{ code: string; hand: HeldHand } | null>(null);
  /** The key whose pick ended before it was let go: its repeats do nothing until it is pressed again. */
  const spentKey = useRef<string | null>(null);
  const endRangeKey = useRef<(settled: boolean) => void>(() => {});
  useLayoutEffect(() => { endRangeKey.current = settled => { if (!draft) return; if (settled) settleRange(draft.range); else dropDraft(); }; });
  /** Ends a held key without a word: its range has another owner now, or nobody is there for it any more. */
  const letRangeKeyGo = useCallback(() => {
    const held = rangeKey.current; if (!held) return;
    rangeKey.current = null; spentKey.current = held.code;
    held.hand.cancel();
  }, []);
  useLayoutEffect(() => {
    if (settles) engine.current?.letRangeGo();
    return letRangeKeyGo;
  }, [settles, rangeOwner, letRangeKeyGo]);
  const [localBar, setLocalBar] = useState<string | null>(null);
  const { barActions } = props;
  type BarMenuKey =
    | { kind: 'actions'; bar: TimelineBar }
    | { kind: 'choose-select'; bars: readonly TimelineBarPlace[]; openedAt: number }
    | { kind: 'choose-context'; bars: readonly TimelineBarPlace[]; point: { x: number; y: number }; openedAt: number };
  const barMenu = usePointMenu<BarMenuKey>('', JSON.stringify([data.revision, barActions?.revision]));
  const [submenuBar, setSubmenuBar] = useState<{ target: typeof barMenu.target; bar: TimelineBar } | null>(null);
  const menuKey = barMenu.target?.key;
  const menuBar = menuKey?.kind === 'actions' ? menuKey.bar : undefined;
  const openSubmenuBar = submenuBar?.target === barMenu.target ? submenuBar.bar : null;
  const menuLifecycle = useRef(barActions);
  useLayoutEffect(() => { menuLifecycle.current = barActions; }, [barActions]);
  const barItemArgs = (bar: TimelineBar) => [bar.chunk.barId(bar.bar), { chunk: bar.chunk, index: bar.bar }] as const;
  const menuItems = menuBar && data.chunks.includes(menuBar.chunk) ? barActions?.items(...barItemArgs(menuBar)) : undefined;
  let chooserRows: number[] | null = null;
  if (menuKey && menuKey.kind !== 'actions') {
    const resolved: number[] = [];
    for (const bar of menuKey.bars) {
      const row = liveRowOf(bar);
      if (row === null) { resolved.length = 0; break; }
      resolved.push(row);
    }
    if (resolved.length === menuKey.bars.length) chooserRows = resolved;
  }
  const chooserValid = chooserRows !== null;
  const chooserHasActions = menuKey?.kind === 'choose-context' && chooserValid
    ? Boolean(onBarMenu || (barActions && menuKey.bars.some(bar => barActions.items(...barItemArgs(bar)).length > 0)))
    : false;
  const { close: closeBarMenu } = barMenu;
  const hasMenuItems = !!menuItems?.length;
  const activeActionBar = menuKey?.kind === 'actions' && hasMenuItems ? menuBar ?? null
    : menuKey?.kind === 'choose-context' && chooserValid && openSubmenuBar && data.chunks.includes(openSubmenuBar.chunk)
      && !!barActions?.items(...barItemArgs(openSubmenuBar)).length ? openSubmenuBar
    : null;
  const barMenuOpen = menuKey?.kind === 'actions' ? hasMenuItems
    : menuKey?.kind === 'choose-select' ? chooserValid && menuKey.bars.length > 0
    : menuKey?.kind === 'choose-context' ? chooserHasActions && menuKey.bars.length > 0
    : false;
  useLayoutEffect(() => {
    if (!activeActionBar) return;
    const lifecycle = menuLifecycle.current;
    lifecycle?.onOpen?.({ chunk: activeActionBar.chunk, index: activeActionBar.bar });
    return () => { lifecycle?.onClose?.(); };
  }, [activeActionBar]);
  useLayoutEffect(() => {
    if (menuKey && !barMenuOpen) closeBarMenu();
  }, [menuKey, barMenuOpen, closeBarMenu]);
  useEffect(() => attached.onMove(({ phase }) => { if (phase === 'start') closeBarMenu(); }), [attached, closeBarMenu]);
  const selectedId = props.selectedBarId === undefined ? localBar : props.selectedBarId;
  const select = (id: string | null) => { setLocalBar(id); props.onSelectBar?.(id); };
  const [hover, setHover] = useState<TimelineHoverTarget | null>(null);
  /** Where the keyboard is, for the screen reader; the renderer draws it. */
  const [focusTarget, setFocusTarget] = useState<TimelineBarTarget | null>(null);
  const [showTable, setTable] = useState(false);
  const table = props.showBarTable !== false && showTable;
  // The page belongs to one query: more chunks of it keep the page.
  const [pageOf, setPageOf] = useState({ revision: data.revision, page: 0 });
  if (pageOf.revision !== data.revision) { setPageOf({ revision: data.revision, page: 0 }); }
  const titleId = useId(), summaryId = useId(), helpId = useId();
  const { targets, layoutActions, setMaximize } = useDockChartHead(summaryId);
  const [layoutMenuOpen, setLayoutMenuOpen] = useState(false);
  const dockToolbar = targets?.toolbar;
  const ownsTarget = (target: EventTarget | null) =>
    target instanceof Node && (root.current?.contains(target) || dockToolbar?.contains(target));

  const timeText = (time: number) => props.formatTick?.(time) ?? exactTime(time);
  const timesText = (from: number, to: number) => props.formatTimes ? props.formatTimes(from, to)
    : props.formatTick ? `${timeText(from)} – ${timeText(to)}` : exactTimes(from, to);
  // A drag ends at any millisecond, which says something only where the range is short.
  const rangeText = ([from, to]: AxisRange) => props.formatTimes || props.formatTick || to - from < MINUTE_MS ? timesText(from, to) : secondTimes(from, to);
  const durationText = (span: number) => props.formatTimes ? '' : formatDurationMs(span, lang);
  function describe({ chunk, bar }: TimelineBar, onRows: readonly number[], shownRowIds: readonly string[]) {
    const start = itemAt(chunk.start, bar), end = itemAt(chunk.end, bar);
    const more = describeBar?.(chunk.barId(bar), { chunk, index: bar });
    const times = timesText(start, end), duration = durationText(end - start);
    const values = props.rowValues ? shownRowIds.map(id => rowValueText(props.rowValues, id)) : [];
    if (props.describeBarAsName && more) return [more, times, duration, ...values].filter(Boolean).join(' · ');
    const line = [onRows.map(row => rows.rows[row]?.label).join(', '), times, duration, paint.palette[colorAt(paint, chunk, bar)]?.label, ...values].filter(Boolean).join(' · ');
    return more ? `${line}\n${more}` : line;
  }
  function describeTarget(target: TimelineBarTarget): string | null {
    const row = liveRowOf(target, target.revision);
    if (row === null) return null;
    const place: BarPlace = { chunk: target.chunk, bar: target.bar, row };
    return describe(place, givenAt(place), [target.chosenRow.id]);
  }
  const chosen = useMemo(() => selectedId === null ? undefined : placesOf(layout, selectedId), [layout, selectedId]);
  const chosenRows = useMemo(
    () => !chosen ? undefined : !fold ? chosen.rows : placedRows(rows.placements.get(chosen.chunk.key), chosen.bar, rows.rows.length),
    [chosen, fold, rows.placements, rows.rows.length],
  );
  // Only a chosen bar without a place is looked for: this asks every loaded bar.
  const unplacedBar = useMemo(() => {
    if (selectedId === null || chosen) return undefined;
    for (const chunk of data.chunks) {
      const bar = chunk.start.findIndex((_start, index) => chunk.barId(index) === selectedId);
      if (bar !== -1) return { chunk, bar };
    }
  }, [data.chunks, selectedId, chosen]);
  const chosenBar = chosen ?? unplacedBar;
  /** The painted colours the page's tokens cannot say. Most palettes have none, and then nothing renders again. */
  const [paletteColors, setPaletteColors] = useState<readonly (string | undefined)[]>([]);
  const published = useRef(paletteColors);
  const state: TimelineState = {
    data, layout, paint, nameOf, selectedId, range: brush.range, rangeSnap: props.rangeSnap, snapLabels: { start: m('chartStart'), end: m('chartEnd') }, altFreesSnap: altFreesSnap(keymap),
    overlays, rowStretches, height: props.fill ? fittedHeight : props.height, leastSpan: props.leastSpan,
    onPaletteColors: next => {
      if (next.every((color, i) => color === published.current[i])) return;
      published.current = next;
      setPaletteColors(next);
    },
    barLabels: props.barLabels, barLabelFont, keepSelectedRowOnResize: props.keepSelectedRowOnResize,
    onPlotWidth: props.overview || props.rowHeader ? setPlotSize : undefined,
    onMarkFrame: props.timeMark ? paintMark : undefined,
    markPanelShown: props.timeMark ? panelVisible : undefined,
    onOverviewDisplay: props.overview ? setOverviewDisplay : undefined,
    onViewChange: next => setLocal(next === store ? undefined : { of: view, view: next }),
    hasFoldedCopy: fold ? (bar, id) => givenRows(bar).some(row => rows.rows[row]?.id === id) : undefined,
    headings: fold?.headings ?? noHeadings, headingTexts: heading => ({
      count: gutterCount(heading),
      toggle: [groupToggleName(heading.label, heading.folded, lang), props.rowPresentation?.plotNotes?.get(`group:${heading.groupId}`),
        props.rowValues?.of.get(`group:${heading.groupId}`)?.text].filter(Boolean).join(' · '),
    }), onFold: toggleGroup,
    emptyTimes: picturedEmpty, emptyNames,
    formatTick: props.formatTick,
    rowValues: props.rowValues, rowPresentation: props.rowPresentation, rowKey: props.rowKey, ticks: props.ticks,
    gestureOf: (event, part) => {
      const asked = props.gestureOf?.(event, part);
      return asked === undefined ? timelineGesture(event, part, keymap, heldKeys.get().held, props.rangeSnap) : asked;
    },
    onSelect: select,
    onChooseBar: (places, point) => {
      if (!root.current) return;
      barMenu.openMenu({ kind: 'choose-select', bars: places, openedAt: Date.now() }, root.current, { kind: 'pointer', left: point.x, top: point.y, plot: root.current.getBoundingClientRect() });
    },
    onFocus: setFocusTarget,
    onRange: range => {
      if (settles && !engine.current?.dragging()) dropDraft();
      else if (range) brush.select(range[0], range[1]); else brush.clear();
    },
    onRangeSettle: range => { if (settles) settleRange(range); },
    onHover: setHover, onUnavailable: markUnavailable,
  };
  const handOver = (): TimelineState => {
    return props.plotNote && publishPlotNote ? { ...state, plotNote: { read: props.plotNote, publish: publishPlotNote } } : state;
  };
  // One rule for the words the renderer writes or answers with: a commit that changes them draws at once, so the picture never speaks for rows
  // that are gone. Anything else waits for the next frame. A renderer of another view ends here for the same reason.
  useLayoutEffect(() => {
    const at = engine.current; if (!at || unavailable) return;
    if (at.madeFor(view)) at.updateNow(handOver());
    else { at.destroy(); engine.current = null; }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the words only: the effect below hands over every other change
  }, [view, layout.rows, nameOf, props.rowValues, props.rowPresentation, props.plotNote]);
  // The renderer is created once per mount; every later render only hands it the latest values, and `update()` compares them.
  useEffect(() => {
    if (unavailable) { engine.current?.destroy(); engine.current = null; return; }
    const current = handOver();
    if (engine.current) { engine.current.update(current); return; }
    if (!root.current || !scroll.current || !canvas.current || !overlay.current || !axis.current || !spacer.current || !tooltip.current) return;
    try {
      if (typeof ResizeObserver === 'undefined') throw new Error('ResizeObserver is missing');
      for (const target of [axis.current, canvas.current, overlay.current]) if (!target.getContext('2d', { alpha: target !== canvas.current })) throw new Error('Canvas 2d context is missing');
      engine.current = createTimelineRenderer({ root: root.current, plotBox: plotBox.current ?? undefined, scroll: scroll.current, canvas: canvas.current, overlay: overlay.current, axis: axis.current, spacer: spacer.current, tooltip: tooltip.current }, current, view);
      engine.current.syncTooltip(hoverText ?? '');
    } catch (cause) {
      reportChartUnavailable(cause);
      markUnavailable();
    }
  });
  // Before the page takes the box away, and with it the place it is scrolled to. This is not yet the end: React also hides a part of the
  // page (Suspense) by ending its layout effects, and the timeline then goes on as in a hidden panel.
  useLayoutEffect(() => () => { engine.current?.notePlace(); }, [view]);
  // Another view starts another renderer: the clean-up runs before the effect above.
  useEffect(() => () => { engine.current?.destroy(); engine.current = null; }, [view]);

  /** The button goes away with the range. */
  function clearRange() {
    root.current?.focus({ preventScroll: true });
    if (!settles) { brush.clear(); return; }
    letRangeKeyGo(); engine.current?.letRangeGo();
    if (settledRange) settleRange(null); else dropDraft();
  }
  function toggleAllRows() {
    const { rowHeight } = attached.get();
    engine.current?.setRowHeight(rowHeight === 'all' ? attachedStore.handHeight : 'all');
  }
  // Escape ends one thing at a time, and never the finished range. Each says whether there was something to end.
  function endDrag(): boolean {
    const at = engine.current; if (!at?.dragging()) return false;
    at.dropDrag(); at.clearHover(); setHover(null);
    return true;
  }
  function endPlace(): boolean {
    const at = engine.current; if (!at || (selectedId === null && !at.focus())) return false;
    at.clearFocus(); if (selectedId !== null) select(null);
    at.clearHover(); setHover(null);
    return true;
  }
  const escapeTarget = useRef<EscapeTarget | undefined>(undefined);
  const escape = useRef({ endDrag, endPlace });
  useLayoutEffect(() => { escape.current = { endDrag, endPlace }; });
  useLayoutEffect(() => {
    const target = {
      endDrag: () => escape.current.endDrag(),
      endPlace: () => root.current !== null && root.current.contains(root.current.ownerDocument.activeElement) && escape.current.endPlace(),
    };
    const registered = props.timeMark ? {
      ...target,
      focused: () => root.current?.contains(root.current.ownerDocument.activeElement) ?? false,
      markFocused: () => mark.current?.focused() ?? false,
      endMark: () => mark.current?.clear() ?? false,
    } : target;
    escapeTarget.current = registered;
    const off = store.onEscape(registered);
    const offAttached = attachedStore !== store && props.timeMark ? attachedStore.onEscape(registered) : undefined;
    return () => { escapeTarget.current = undefined; off(); offAttached?.(); };
  }, [store, attachedStore, props.timeMark]);
  function onKeyDown(event: React.KeyboardEvent<HTMLElement>) {
    const at = engine.current, { target, currentTarget, key, code } = event;
    if (event.defaultPrevented || !at || !ownsTarget(target) || isEditable(target)) return;
    const onPlot = target === currentTarget;
    if (spentKey.current === code) {
      if (event.repeat) { event.preventDefault(); return; }
      spentKey.current = null;
    }
    // The key that picks a range is the range's until it is let go, also once Shift is up.
    if (rangeKey.current?.code === code) { event.preventDefault(); brush.keyDown(event, at.view()); return; }
    if (onPlot && barActions && (key === 'ContextMenu' || (key === 'F10' && event.shiftKey))) {
      const place = at.activePlace(), point = place && at.pointOf(place);
      if (place && point && openBarActions(place, point, currentTarget)) { event.preventDefault(); event.stopPropagation(); }
      return;
    }
    const onMarkStop = props.timeMark && (mark.current?.focused() || (target instanceof Node && overviewStop.current?.contains(target)));
    if (key === 'Escape' && (onPlot || onMarkStop || at.dragging())) {
      const handled = props.timeMark
        ? event.repeat ? escapeHandled.current : attachedStore.escape(escapeTarget.current)
        : endDrag() || endPlace();
      if (!event.repeat) escapeHandled.current = Boolean(props.timeMark && handled);
      if (handled) { event.preventDefault(); event.stopPropagation(); }
      return;
    }
    if (!onPlot && (key === ' ' || key === 'Enter' || code === 'Space' || code === 'NumpadEnter')) return;
    const native = event.nativeEvent;
    const input: ChartKeyEvent = {
      kind: 'key', code, ctrlKey: event.ctrlKey, metaKey: event.metaKey, shiftKey: event.shiftKey, altKey: event.altKey,
      isComposing: native.isComposing, keyCode: native.keyCode,
    };
    if (event.ctrlKey !== event.metaKey && keyBindingOf(input) === VIEW_UNDO_BINDING) {
      const overlay = target instanceof Element ? target.closest(UNDO_FOCUS_OVERLAY) : null;
      if (overlay && ownsTarget(overlay)) return;
      if (!event.repeat && !at.dragging() && at.goBack()) event.preventDefault();
      return;
    }
    const action = actionOf(keymap, input);
    if (action) {
      if (at.dragging()) return;
      switch (action) {
        case 'time.zoomIn': at.zoomByKey(0.8, code); break;
        case 'time.zoomOut': at.zoomByKey(1.25, code); break;
        case 'rows.taller': at.resizeRowsByKey(1, code); break;
        case 'rows.shorter': at.resizeRowsByKey(-1, code); break;
        case 'view.all': if (event.repeat) return; at.showAll(); break;
        case 'time.zoom':
        case 'rows.zoom':
        case 'both.zoom':
        case 'time.pan':
        case 'range.pick':
        case 'view.drag': return;
      }
      event.preventDefault();
      return;
    }
    if (!onPlot || event.ctrlKey || event.metaKey || event.altKey || native.isComposing || native.keyCode === 229) return;
    if (props.timeMark && attachedStore.holding) return;
    if (settles && event.shiftKey && (key === 'ArrowLeft' || key === 'ArrowRight')) {
      event.preventDefault();
      const hand = holdKey(currentTarget, native, () => {}, up => {
        if (!rangeKey.current) return;
        rangeKey.current = null;
        if (!up) spentKey.current = code;
        endRangeKey.current(up !== undefined);
      });
      if (!hand) return;
      rangeKey.current = { code, hand };
    }
    if (brush.keyDown(event, at.view())) return;
    if (isFocusKey(key)) { event.preventDefault(); at.moveFocus(key); }
    else if (key === 'Enter' && !event.repeat) {
      const place = at.activePlace();
      if (!place) return;
      event.preventDefault();
      const id = place.chunk.barId(place.bar);
      if (id === selectedId) at.showBar(place); else select(id);
    }
  }
  function openBarActions(bar: TimelineBar, point: { x: number; y: number }, opener: HTMLElement | null, summary?: true) {
    if (!barActions?.items(...barItemArgs(bar)).length || !root.current) return false;
    barMenu.openMenu({ kind: 'actions', bar }, opener, { kind: 'pointer', summary, left: point.x, top: point.y, plot: root.current.getBoundingClientRect() });
    return true;
  }

  function chooserLabel(place: TimelineBarPlace, row: number) {
    const id = place.chunk.barId(place.bar);
    const more = describeBar?.(id, { chunk: place.chunk, index: place.bar });
    if (props.describeBarAsName && more) return more;
    const paletteLabel = paint.palette[colorAt(paint, place.chunk, place.bar)]?.label;
    const rowLabel = givenAt({ chunk: place.chunk, bar: place.bar, row }).map(given => rows.rows[given]?.label).filter(Boolean).join(', ');
    return [paletteLabel, more].filter(Boolean).join(' · ') || rowLabel || id;
  }

  function paintSample(entry: TimelinePaint['palette'][number], index: number) {
    return <ChartLegendSample kind="rect" rx={CHART_MARKS.legendSwatchRadius}
      fill={paletteColors[index] ?? timelinePaletteCss(entry)} stroke={entry.emphasis ? 'rgb(var(--border-control))' : undefined} fixed />;
  }

  function barPaintSample({ chunk, bar }: TimelineBarPlace) {
    const index = colorAt(paint, chunk, bar);
    const entry = paint.palette[index];
    return entry?.emphasis ? paintSample(entry, index) : undefined;
  }

  function chooserBarNote({ chunk, bar }: TimelineBarPlace) {
    const times = timesText(itemAt(chunk.start, bar), itemAt(chunk.end, bar));
    // A name that is the description alone leaves the palette label out, so an emphasised bar says it here.
    const color = props.describeBarAsName ? paint.palette[colorAt(paint, chunk, bar)] : undefined;
    return color?.emphasis ? `${times} · ${formatText(CHART_MESSAGES.timelineBarChooserEmphasis, lang, { label: color.label })}` : times;
  }

  function onContextMenu(event: React.MouseEvent<HTMLElement>) {
    const at = engine.current; if (!at) return;
    at.dropDrag();
    if (!onBarMenu && !barActions) return;
    const byKey = event.target === event.currentTarget;
    const active = document.activeElement;
    const opener = active instanceof HTMLElement && !isFocusUnclaimed() ? active : root.current;
    if (byKey) {
      const place = at.activePlace();
      const point = place && at.pointOf(place);
      if (!place || !point) return;
      const opened = openBarActions(place, point, opener);
      if (!opened && !onBarMenu) return;
      event.preventDefault(); at.clearHover(); setHover(null);
      if (!opened) onBarMenu?.(place.chunk.barId(place.bar), point);
      return;
    }
    if (event.target !== canvas.current) return;
    const places = at.barsAtPoint(event.clientX, event.clientY);
    if (!places.length) return;
    const point = { x: event.clientX, y: event.clientY };
    if (places.length === 1) {
      const place = itemAt(places, 0);
      const opened = openBarActions(place, point, opener);
      if (!opened && !onBarMenu) return;
      event.preventDefault(); at.clearHover(); setHover(null);
      if (!opened) onBarMenu?.(place.chunk.barId(place.bar), point);
      return;
    }
    if (!root.current) return;
    const hasActions = Boolean(onBarMenu || (barActions && places.some(bar => barActions.items(...barItemArgs(bar)).length > 0)));
    if (!hasActions) return;
    const anchor = { kind: 'pointer' as const, left: point.x, top: point.y, plot: root.current.getBoundingClientRect() };
    event.preventDefault(); at.clearHover(); setHover(null);
    barMenu.openMenu({ kind: 'choose-context', bars: places, point, openedAt: Date.now() }, opener, anchor);
  }

  const valueTable = typeof props.showBarTable === 'object' ? props.showBarTable : undefined;
  const rowValuesHeading = valueTable?.rowValuesHeading;
  const rowsInTable = useMemo(() => table && rowValuesHeading !== undefined ? rows.rows.filter(row => !row.spacer) : [],
    [table, rowValuesHeading, rows.rows]);
  // The bars and the times without them, by start: what the picture shows is all in here.
  const lines = useMemo(() => {
    if (!table || rowValuesHeading !== undefined) return [];
    const bars = barsIn(layout, -Infinity, Infinity);
    if (fold) {
      const chunkOrder = new Map(layout.chunks.map(({ chunk }, i) => [chunk, i]));
      bars.sort((a, b) => itemAt(a.chunk.start, a.bar) - itemAt(b.chunk.start, b.bar) || (chunkOrder.get(a.chunk) ?? 0) - (chunkOrder.get(b.chunk) ?? 0) || a.bar - b.bar);
    }
    const found: (TimelineBar | EmptyTime)[] = bars;
    return empty.length ? [...found, ...empty].sort((a, b) => startOf(a) - startOf(b)) : found;
  }, [table, rowValuesHeading, layout, empty, fold]);
  const columns = rowValuesHeading !== undefined ? [{ label: valueTable?.rowHeading ?? m('timelineRow') }, { label: rowValuesHeading }] : [{ label: m('timelineRow') }, ...(props.formatTimes ? [{ label: m('timelineRange') }] : [
    { label: m('chartStart'), nowrap: true }, { label: m('chartEnd'), nowrap: true },
  ]), { label: m('timelineCategory') }, ...(!props.formatTimes ? [{ label: m('intervalColLength'), numeric: true, nowrap: true }] : [])];
  const tableTimes = (from: number, to: number) => props.formatTimes ? [timesText(from, to)] : [timeText(from), timeText(to)];
  const tableRows = (from: number, to: number) => rowValuesHeading !== undefined
    ? rowsInTable.slice(from, to).map(({ id, label }) => {
      const value = props.rowValues?.of.get(id);
      return { key: id, cells: [valueTable?.rowLabels?.get(id) ?? label, value ? [value.text, value.annotation?.text].filter(Boolean).join(' · ') : '—'] };
    })
    : lines.slice(from, to).map((line, place) => {
      if ('kind' in line) return { key: `${line.kind} ${from + place}`, cells: [line.rowIds?.map(id => rows.rows.find(row => row.id === id)?.label ?? id).join(', ') ?? m('timelineEveryRow'), ...tableTimes(line.from, line.to), emptyNames[line.kind], ...(!props.formatTimes ? [durationText(line.to - line.from)] : [])] };
      const { chunk, bar } = line;
      const id = chunk.barId(bar), start = itemAt(chunk.start, bar), end = itemAt(chunk.end, bar);
      const about = [paint.palette[colorAt(paint, chunk, bar)]?.label, describeBar?.(id, { chunk, index: bar })].filter(Boolean).join(' · ');
      return { key: id, selected: id === selectedId, cells: [givenRows(line).map(row => rows.rows[row]?.label).join(', '), ...tableTimes(start, end), about || '—', ...(!props.formatTimes ? [durationText(end - start)] : [])] };
    });
  const chosenText = chosenBar && describe(chosenBar, chosenRows ?? [], (chosen?.rows ?? []).map(row => layout.rows[row]?.id ?? ''));
  const hoverText = hover === null ? null : hover.kind === 'bar' ? describeTarget(hover.target)
    : hover.kind === 'value' ? rowValueText(props.rowValues, hover.rowId)
    : [emptyNames[hover.time.kind], timesText(hover.time.from, hover.time.to)].filter(Boolean).join(' · ');
  // While the renderer has a keyboard place, only that place speaks: silent until it is found again, never another bar's words.
  const spokenText = focusTarget !== null ? describeTarget(focusTarget) : !chosen?.rows.length && chosenText;
  useLayoutEffect(() => { engine.current?.syncTooltip(hoverText ?? ''); }, [hoverText]);
  const { range } = brush;
  const rangeWords = range && [rangeText(range), durationText(range[1] - range[0])].filter(Boolean).join(' · ');
  const toggleTable = props.showBarTable === false ? undefined : () => { setTable(shown => !shown); };
  const tools = <>
    <TimelineHelp keymap={keymap} lang={lang} descriptionId={helpId} overview={Boolean(overviewRows)} timeMark={props.timeMark} rangeSnap={props.rangeSnap} />
    <TimelineViewTools view={attached} keymap={keymap} lang={lang} toggleAllRows={toggleAllRows}
      table={table} toggleTable={dockToolbar ? undefined : toggleTable}
      actions={{
        'time.zoomIn': () => engine.current?.zoom(0.8),
        'time.zoomOut': () => engine.current?.zoom(1.25),
        'view.all': () => engine.current?.showAll(),
        'rows.taller': () => engine.current?.resizeRows(1),
        'rows.shorter': () => engine.current?.resizeRows(-1),
        undo: () => engine.current?.goBack(),
      }} />
  </>;
  const entries = paint.palette.slice(0, MOST_COLORS).map((entry, i) => ({ entry, i }));
  const baseLegend = entries.filter(each => !each.entry.emphasis);
  const emphasisLegend = entries.filter(each => each.entry.emphasis).reverse();
  const paletteLegendEntry = ({ entry, i }: (typeof entries)[number]): TimelineLegendEntry => ({
    key: `p-${i}`,
    label: entry.label,
    sample: paintSample(entry, i),
  });
  const emptyLegendEntries: TimelineLegendEntry[] = !unavailable
    ? (['gap', 'failed', 'loading'] as const)
        .filter(kind => overviewTimes.some(time => time.kind === kind) || picturedEmpty.some(time => time.kind === kind))
        .map(kind => ({
          key: `e-${kind}`,
          label: overviewRows && kind === 'loading' ? m('timelineOverviewLoading') : emptyNames[kind],
          sample: EMPTY_SAMPLES[kind],
        }))
    : [];
  const legendEntries: TimelineLegendEntry[] = [
    ...baseLegend.map(paletteLegendEntry),
    ...emptyLegendEntries,
    ...emphasisLegend.map(paletteLegendEntry),
  ];
  const description = props.description && <p className="text-xs text-text-muted">{props.description}</p>;

  return <section ref={root} role="region" aria-label={props.ariaLabel} aria-describedby={`${helpId} ${summaryId}`} tabIndex={0} onKeyDown={onKeyDown} onKeyUp={event => { if (ownsTarget(event.target)) engine.current?.letGo(event.code); }} onBlur={event => { if (!ownsTarget(event.relatedTarget)) engine.current?.letGo(); }} onContextMenu={onContextMenu}
    className={cn('relative min-w-0 bg-surface-card text-xs text-text-primary', !dockToolbar && 'rounded-lg border border-border-subtle elevation-panel', props.fill && 'flex min-h-0 flex-1 flex-col')}>
    {dockToolbar
      ? createPortal(<ChartInteractionToolbar compact chartTitleId={titleId} heading={<span id={titleId} hidden>{props.ariaLabel}</span>}
          start={props.toolbarStart}
          zoom={tools} table={toggleTable && { shown: table, toggle: toggleTable }} dockToolsRevealed dockMaximize={<div ref={setMaximize} className="flex empty:hidden" />}
          dockLayoutActions={layoutActions} secondaryOpen={layoutMenuOpen} onSecondaryOpenChange={setLayoutMenuOpen} />, dockToolbar)
      : <ChartCardHeader reserveCorner={section !== null}
          title={props.toolbarStart
            ? <div className="flex flex-wrap items-center gap-2"><h3 className="t-card-title">{props.ariaLabel}</h3>{props.toolbarStart}</div>
            : <h3 className="t-card-title">{props.ariaLabel}</h3>}
          subtitle={description} actions={tools} />}
    <TimelineLegend entries={legendEntries} note={props.legendNote} />
    {dockToolbar && description && <div className="px-4">{description}</div>}
    <div className={cn('scrollbar-panel overflow-x-auto', props.fill && 'flex min-h-0 flex-1 flex-col overflow-y-hidden')}>
      <div className={cn('min-w-[352px]', props.fill && 'flex min-h-0 flex-1 flex-col')}>
        {unavailable ? <ChartUnavailable /> : <div ref={plotBox} className={cn('relative', props.fill && 'min-h-0 flex-1 overflow-clip')}>
          <div className={cn(props.fill && 'absolute inset-x-0 top-0', props.overview && TIMELINE_OVERVIEW_END_INSET)}>
            {props.rowHeader && <div className="absolute start-0 top-0 z-10 flex h-(--timeline-axis-height) w-(--timeline-gutter) items-center px-2" style={{ '--timeline-gutter': `${plot?.gutter ?? NAME_GUTTER}px`, '--timeline-axis-height': `${HEADER_HEIGHT}px` } as CSSProperties}>{props.rowHeader}</div>}
            {props.timeMark && <TimelineMark ref={mark} root={root} view={attachedStore} domain={data.domain} input={markInput} watchGroup={watchMark} />}
            <canvas ref={axis} aria-hidden className="block w-full cursor-ew-resize touch-pan-y" />
            <div ref={scroll} data-timeline-rows onScroll={() => { clearGutterName(canvas.current); engine.current?.clearPointedRow(); }} className="relative scrollbar-panel overflow-y-auto overscroll-contain">
              <div className="sticky top-0 h-0"><canvas ref={canvas} role="img" aria-label={props.ariaLabel} className="block w-full touch-pan-y"
                onDoubleClick={event => {
                  const at = engine.current, places = at?.barsAtPoint(event.clientX, event.clientY);
                  if (places?.length === 1) at?.showBar(itemAt(places, 0));
                }}
                onPointerLeave={event => { event.currentTarget.style.cursor = ''; clearGutterName(canvas.current); engine.current?.clearPointedRow(); }}
                onPointerMove={event => {
                  engine.current?.pointRow(event.clientX, event.clientY);
                  event.currentTarget.style.cursor = engine.current?.pointName(event.clientX, event.clientY) ? 'ns-resize' : '';
                }} /><canvas ref={overlay} aria-hidden className="pointer-events-none absolute left-0 top-0 block w-full" />
                {props.plotNote && <TimelinePlotNoteView view={view} revision={data.revision} root={root} publish={publish => { publishPlotNote = publish; }} />}
              </div>
              <div className="pointer-events-none sticky top-0 h-0">
                <TimelineWheelHint root={root} keys={heldKeys} keymap={keymap} lang={lang} />
              </div>
              <div ref={spacer} className="pointer-events-none relative overflow-hidden" />
            </div>
          </div>
        </div>}
        {overviewRows && overviewDisplay && <TimelineOverview data={data} rows={overviewRows} paint={paint} view={attachedStore}
          timeMark={props.timeMark} input={overviewInput} display={overviewDisplay} watchSlider={watchSlider}
          times={overviewTimes} unavailable={overviewUnavailable} onUnavailable={setOverviewUnavailable}
          gutter={plot?.gutter ?? NAME_GUTTER} plotWidth={plot?.width} columns={plot?.columns} formatTick={props.formatTick} formatTimes={props.formatTimes} named={props.ticks}
          gapName={props.gapName} leastSpan={props.leastSpan} />}
      </div>
    </div>
    {!rows.rows.length && !layout.loading.length && !layout.failed.length && <p className="px-4 py-3 text-text-secondary">{m('chartNoData')}</p>}
    {(props.showSelectionSummary !== false || range) && <div className="flex min-h-10 flex-wrap items-center gap-x-4 gap-y-1 bg-surface-sunken px-4 py-1 text-text-secondary">
      <section aria-label={m('chartSelectionSummaryRegion')} className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1">
        {range && <span className="flex flex-wrap items-center gap-1">
          <span>{t('selectedRange')}{rangeWords && <>: {wholeDays(rangeWords)}</>}</span>
          <Button type="button" size="toolbar" variant={chartToolVariant(false)} onClick={() => engine.current?.showRange(range)}><ZoomIn className="size-3.5" aria-hidden /><span className="t-chart-tool">{m('intervalZoomToSelection')}</span></Button>
          <Button type="button" size="toolbar" variant={chartToolVariant(false)} onClick={clearRange}><X className="size-3.5" aria-hidden /><span className="t-chart-tool">{m('timelineClearRange')}</span></Button>
        </span>}
        {props.showSelectionSummary !== false && (chosenText ? <span className="min-w-0 break-words">{wholeDays(chosenText)}</span> : selectedId !== null ? m('timelineSelectionUnread') : !range && m('chartNoSelection'))}
      </section>
      {barActions && barActions.summaryButton !== false && chosenBar && !!barActions.items(...barItemArgs(chosenBar)).length && <Button type="button" size="toolbar" variant="outline" className="ml-auto" aria-haspopup="menu"
        aria-expanded={hasMenuItems && barMenu.target?.anchor?.kind === 'pointer' && !!barMenu.target.anchor.summary &&
          menuBar?.chunk === chosenBar.chunk && menuBar.bar === chosenBar.bar} onClick={event => {
          const opener = event.currentTarget, { left, bottom } = opener.getBoundingClientRect();
          openBarActions(chosenBar, { x: left, y: bottom }, opener, true);
        }}>{barActions.label} <ChevronDown className="size-3.5" aria-hidden /></Button>}
      {props.selectionActions}
    </div>}
    {menuKey && barMenu.target?.anchor && (() => {
      const anchor = barMenu.target.anchor;
      if (menuKey.kind === 'actions') {
        if (!barActions || !menuBar) return null;
        return <ChartAnchoredActionMenu anchor={anchor} open={barMenuOpen} close={closeBarMenu} label={barActions.label}>
          <ChartActionMenuContent anchor={anchor} contentRef={barMenu.contentRef} onCloseAutoFocus={barMenu.onCloseAutoFocus}
            title={barActions.title(...barItemArgs(menuBar))} note={timesText(itemAt(menuBar.chunk.start, menuBar.bar), itemAt(menuBar.chunk.end, menuBar.bar))}
            actions={menuItems ?? []} />
        </ChartAnchoredActionMenu>;
      }
      if (!chooserRows) return null;
      const chooserTitle = m('timelineBarChooserTitle');
      const bars = menuKey.bars;
      const chooserNote = formatText(CHART_MESSAGES.timelineBarChooserNote, lang, { count: formatNumber(bars.length, lang) });
      const chooserActions: ChartMenuEntry[] = menuKey.kind === 'choose-select'
        ? bars.map((bar, index) => {
          const row = itemAt(chooserRows, index);
          return {
            id: bar.chunk.barId(bar.bar),
            label: chooserLabel(bar, row),
            note: chooserBarNote(bar),
            sample: barPaintSample(bar),
            onSelect: () => { engine.current?.choosePlace(bar); },
          };
        })
        : bars.map((bar, index) => {
          const row = itemAt(chooserRows, index);
          const id = bar.chunk.barId(bar.bar);
          const label = chooserLabel(bar, row);
          const note = chooserBarNote(bar);
          const sample = barPaintSample(bar);
          const items = barActions?.items(...barItemArgs(bar));
          if (barActions && items?.length) {
            return {
              id, label, note, sample,
              title: barActions.title(...barItemArgs(bar)),
              items,
              onOpenChange: open => {
                setSubmenuBar(prev => open ? { target: barMenu.target, bar } : prev?.bar === bar ? null : prev);
              },
            };
          }
          if (onBarMenu) {
            return { id, label, note, sample, onSelect: () => { onBarMenu(id, menuKey.point); } };
          }
          return { id, label, note, sample, disabled: true, onSelect: () => {} };
        });
      return <ChartAnchoredActionMenu anchor={anchor} open={barMenuOpen} close={closeBarMenu} label={chooserTitle}>
        <ChartActionMenuContent anchor={anchor} contentRef={barMenu.contentRef} onCloseAutoFocus={barMenu.onCloseAutoFocus}
          onPointerDownOutside={event => {
            if (anchor.kind !== 'pointer') return;
            const { clientX, clientY } = event.detail.originalEvent;
            if (Math.hypot(clientX - anchor.left, clientY - anchor.top) <= 4 && Date.now() - menuKey.openedAt <= 500) {
              event.preventDefault();
            }
          }}
          title={chooserTitle} note={chooserNote} actions={chooserActions} />
      </ChartAnchoredActionMenu>;
    })()}
    {table && (rowValuesHeading === undefined
      ? <IntervalTable title={m('timelineBars')} columns={columns} count={lines.length} rows={tableRows}
          page={pageOf.page} onPage={tablePage => setPageOf({ revision: data.revision, page: tablePage })} />
      : <div className={cn(props.fill && 'scrollbar-panel max-h-1/2 shrink-0 overflow-auto')}>
          <IntervalTable title={rowValuesHeading} columns={columns} count={rowsInTable.length} rows={tableRows}
            page={pageOf.page} onPage={tablePage => setPageOf({ revision: data.revision, page: tablePage })} />
        </div>)}
    {overlayLines.length > 0 && <ul aria-label={m('laneMarkedTimes')} className="sr-only">{overlayLines.map((line, i) => <li key={i}>{line}</li>)}</ul>}
    <p id={summaryId} role="status" aria-live="polite" className="sr-only">{spokenText}</p>
    <ChartTrustFooter trust={props.trust} assessments={props.assessments} />
    <BodyTooltipPortal domRef={tooltip} hidden className="pointer-events-none fixed z-50 max-w-xs whitespace-pre-line break-words rounded border border-border-subtle bg-surface-card px-3 py-2 text-xs text-text-primary shadow-lg">{hoverText && <>
      {hover?.kind === 'bar' && <span className="mr-1 empty:hidden">{barPaintSample(hover.target)}</span>}
      {wholeDays(hoverText)}
    </>}</BodyTooltipPortal>
  </section>;
}

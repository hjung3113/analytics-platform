import { useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { ChevronsLeft, ChevronsRight, RotateCcw, X } from 'lucide-react';
import { useI18n, useMessages, usePlatformOptional } from '@ap/kernel';
import { Button, Checkbox, cn } from '@ap/ui';
import { useThemeRevision } from '@ap/ui/theme';
import type { ECharts, EChartsCoreOption } from 'echarts/core';
import { AnalysisSectionContext, FILL_CARD_CLASS, FILL_PLOT_CLASS, analysisChartHeight, fillChartHeight, resolveAnalysisChartSize } from '../archetypes/AnalysisSectionContext';
import { useDockChartHead } from '../dock/DockChartHead';
import { COMPONENTS_MESSAGES } from '../messages';
import { useCtrlPrimaryPress, type PointerGesture } from '../selectionGesture';
import { useElementSize } from '../state/useElementSize';
import { safeFileName } from '../table/download';
import { DeclaredQueryPanelContext, WorkspacePanelVisibleContext, useEmbeddedChrome, useInWorkspacePanel } from '../workspace/panelContext';
import { usePanelPreview } from '../workspace/panelPreview';
import type { AnalysisChartProps } from './AnalysisChart';
import { downloadChartCsv } from './analysisChartCsv';
import { chartDiagnostic } from './chartRows';
import { AnalysisChartPart, ChartHeading, ChartLegendLayout, ChartTrustFooter } from './analysisChartFrameParts';
import { ChartUnitLine } from './ChartUnitLine';
import { bareUnit, bareValue, placeUnits, unitLineText, unitTexts } from './chartUnit';
import { IntervalTable, type IntervalTableColumn } from './canvasChartTable';
import { useChartContextKey } from './chartContextKey';
import { chartToolVariant } from './chartChrome';
import { fillPart, fittedTable, usePanelFit } from './usePanelFit';
import { useHeldDrawing, useSameValue } from './chartDrawing';
import { ChartImageCopyButton, ChartImagePrintButton, ImageActionStatus, useImageActionGate } from './ChartImageCopyButton';
import { echartImageBlob } from './chartImageCopy';
import { ChartInteractionToolbar } from './ChartInteractionToolbar';
import { CHART_HEIGHTS } from './chartMarks';
import { useChartFontGeneration } from './chartTextMeasure';
import { EChart } from './EChart';
import { layoutSankey } from './sankeyLayout';
import { SANKEY_MESSAGES } from './sankeyMessages';
import { SANKEY_STEP_CEILING, buildSankey, highlightSankey, readSankey, selectionOf, type SankeyGraph, type SankeyNode } from './sankeyModel';
import { fitSankey, SANKEY_FOOT, sankeyAreas, sankeyColors, sankeyColumns, sankeyHead, sankeyNames, sankeyOption, type SankeyLabels, type SankeyMark } from './sankeyOption';
import type { SankeySpec } from './sankeySpec';
import { sankeyText, type SankeyRow, type SankeyRows } from './sankeyText';

const DEFAULTS = { maxItemsPerStep: 8, minShare: 0.03, maxSteps: 6 } as const;
const MORE_STEPS = 2;
/** Before the plot has a measured width. */
const UNMEASURED_WIDTH = 960;
const REVEAL_MARGIN = 24;
/** Px of the region under a compact plot (`h-9`), so that a selection of one line or two moves nothing. */
const COMPACT_REGION = 36;
/** The side padding (`px-2`) of what stands around the plot in a panel. */
const COMPACT_INSET = 8;
const NO_LABELS: SankeyLabels = { marks: new Map(), steps: [] };

type PlotEvent = SankeyMark & { event?: { offsetX?: number; offsetY?: number; event?: PointerGesture & { preventDefault?: () => void } } };
type TableKind = keyof SankeyRows;
const FIRST_PAGES: Record<TableKind, number> = { paths: 0, items: 0, flows: 0 };

const countOr = (value: number | undefined, fallback: number, least: number) => value !== undefined && Number.isSafeInteger(value) && value >= least ? value : fallback;
const shareOr = (value: number | undefined, fallback: number) => value !== undefined && Number.isFinite(value) && value >= 0 && value < 1 ? value : fallback;

/** `AnalysisChart` for `spec.kind: 'sankey'`. Loaded through `sankeyChunk`. */
export function SankeyChart(p: AnalysisChartProps & { spec: SankeySpec }) {
  const { lang } = useI18n();
  const c = useMessages(COMPONENTS_MESSAGES);
  const m = useMessages(SANKEY_MESSAGES);
  const platform = usePlatformOptional();
  const exportGate = useImageActionGate(p.exportActions);
  const section = useContext(AnalysisSectionContext);
  const embedded = useEmbeddedChrome();
  const panel = useInWorkspacePanel();
  const declaredPanel = useContext(DeclaredQueryPanelContext);
  const preview = usePanelPreview();
  const chrome = p.chrome ?? (panel || preview ? 'standard' : 'full');
  const compactChrome = chrome !== 'full';
  const size = resolveAnalysisChartSize(p.size, section);
  const compact = size === 'compact';
  const titleId = useId(); const summaryId = useId();
  const themeRevision = useThemeRevision();
  const fontGeneration = useChartFontGeneration({ enabled: true });
  const spec = useSameValue(p.spec);

  const maxItems = countOr(spec.maxItemsPerStep, DEFAULTS.maxItemsPerStep, 1);
  const minShare = shareOr(spec.minShare, DEFAULTS.minShare);
  const firstSteps = countOr(spec.maxSteps, DEFAULTS.maxSteps, 2);
  const [table, setTable] = useState(false);
  const [pages, setPages] = useState(FIRST_PAGES);
  const [toolsOpen, setToolsOpen] = useState(false);
  /** Null: the declared number of steps. */
  const [steps, setSteps] = useState<number | null>(null);
  /** What the reader changed, over the nodes the spec starts split. */
  const [splits, setSplits] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [pin, setPin] = useState<string | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  /** The mark Enter and Space act on: a node the keyboard reached, or what the pointer pressed last. */
  const [target, setTarget] = useState<string | null>(null);
  /** The keyboard is in use, so its target is ringed, lit and read. */
  const [ringed, setRinged] = useState(false);

  const input = useMemo(() => readSankey(spec), [spec]);
  const graph = useMemo(() => buildSankey(input, {
    maxSteps: steps ?? firstSteps, maxItems, minShare,
    isSplit: ({ ref, step, item }) => splits.get(ref)
      ?? spec.parts?.split?.some(start => start.item === item && (start.step === undefined || start.step === step)) ?? false,
  }), [input, steps, firstSteps, maxItems, minShare, splits, spec]);
  const text = useMemo(() => sankeyText(graph, spec, lang, p.unit), [graph, spec, lang, p.unit]);
  const empty = graph.nodes.length === 0;

  const { excluded, mixedSteps, unknownItems } = input;
  const excludedCount = excluded.value + excluded.empty + excluded.visit + excluded.unknown + excluded.step;
  const unknownNames = unknownItems.join(', ');
  useEffect(() => {
    if (excludedCount) chartDiagnostic(`sankey left out ${excludedCount} inputs: ${excluded.value} without a value above 0, ${excluded.empty} empty paths, ${excluded.visit} with a visit that names no item, ${excluded.unknown} with undeclared items${unknownNames && ` (${unknownNames})`}, ${excluded.step} with a step that is not a whole number from 1`);
    if (mixedSteps) chartDiagnostic('sankey totals have a step on some entries only; steps ignored');
  }, [excluded, excludedCount, unknownNames, mixedSteps]);

  // The menu holds the keys when it gives them; the chart's own nodes are never sent, so their pin stays here.
  const heldKeys = p.markSelection?.keys;
  const contextKey = useChartContextKey({ drill: p.markSelection !== undefined });
  const [previousContext, setPreviousContext] = useState(contextKey);
  const drawnKey = (key: string | null | undefined) => key != null && previousContext === contextKey && highlightSankey(graph, key) ? key : null;
  const ownPin = drawnKey(pin);
  const pinned = heldKeys === undefined ? ownPin
    : heldKeys.length ? heldKeys.length === 1 ? drawnKey(heldKeys[0]) : null
      : ownPin !== null && selectionOf(graph, ownPin) === null ? ownPin : null;
  if (previousContext !== contextKey) setPreviousContext(contextKey);
  if (pin !== ownPin) setPin(ownPin);
  const select = (key: string | null, from: SankeyGraph = graph) => {
    const selection = key === null ? null : selectionOf(from, key);
    setPin(key);
    p.markSelection?.onChange(key !== null && selection ? [key] : []);
    spec.onSelectedChange?.(selection);
  };
  const lastStep = Math.min(graph.longest, SANKEY_STEP_CEILING);
  const nextSteps = Math.min(lastStep, (steps ?? firstSteps) + MORE_STEPS);
  const extendSteps = () => { setSteps(nextSteps); };
  const press = (key: string) => {
    if (graph.nodes.some(node => node.key === key && node.kind === 'rest')) extendSteps();
    else select(key === pinned ? null : key);
  };
  const reset = () => {
    // Also when nothing is drawn as selected: the menu can hold a key whose mark is gone.
    select(null);
    setSplits(new Map());
    setSteps(null);
  };

  const byKey = useMemo(() => new Map(graph.nodes.map(node => [node.key, node])), [graph]);
  const focused = ringed && target !== null && byKey.has(target) ? target : null;
  const hovered = hover !== null && highlightSankey(graph, hover) ? hover : null;
  const active = hovered ?? focused ?? pinned;
  // The selected flow stays lit while the pointer reads other items, so the picture and the tooltip's share of it agree.
  const lit = pinned ?? active;
  const highlight = useMemo(() => lit === null ? null : highlightSankey(graph, lit), [graph, lit]);
  const pinnedFlow = pinned !== null && graph.form === 'paths' ? highlight : null;
  const pinnedNode = pinned === null ? undefined : graph.wholes.get(pinned) ?? byKey.get(pinned);

  const box = useElementSize(true, true, true);
  const { ref: measureBox } = box;
  const plotBox = useRef<HTMLDivElement | null>(null);
  /** The mark the pointer is on and its latest place there; null on no mark. `hover` is what it lit. A redraw or the keyboard leaves this as it is. */
  const pointed = useRef<{ key: string | null; at: { zrX: number; zrY: number } | null } | null>(null);
  /** The chart is repeating the pointer's place to open the tooltip again: not a move, so it changes neither the place nor what is lit. */
  const repeating = useRef(false);
  const unpoint = useCallback(() => {
    if (repeating.current || !pointed.current) return;
    pointed.current = null;
    setHover(null);
  }, []);
  // Stable: a new ref callback on each render would measure, set state and render again without end.
  const attachPlot = useCallback((node: HTMLDivElement | null) => {
    plotBox.current = node;
    measureBox(node);
    // No event tells where the pointer goes while there is no plot.
    if (!node) unpoint();
  }, [measureBox, unpoint]);
  // A hidden panel has no size, or in a dock keeps a layout box that nobody sees. The drawing keeps the last size it was shown at, so hiding
  // and showing it at the same size measures and draws nothing.
  const visible = useContext(WorkspacePanelVisibleContext);
  const [plotSize, setPlotSize] = useState<{ width: number; height: number | null } | null>(null);
  if (visible && box.width !== null && box.width > 0 && (plotSize?.width !== box.width || plotSize.height !== box.height)) setPlotSize({ width: box.width, height: box.height });
  const card = useRef<HTMLElement>(null);
  const fit = usePanelFit(card, size === 'fill' && chrome === 'standard' && p.height === undefined, false);
  /** The bar under a plot that scrolls sideways. */
  const [scrollBar, setScrollBar] = useState(0);
  const boxHeight = fit ? Math.max(0, fit.plot - scrollBar) : plotSize ? plotSize.height === null ? null : Math.round(plotSize.height) : box.height === null ? null : Math.round(box.height);
  const askedHeight = p.height ?? (size === 'fill' && boxHeight !== null
    ? chrome === 'standard' ? Math.max(0, boxHeight) : fillChartHeight(boxHeight)
    : analysisChartHeight(size, CHART_HEIGHTS.hero));
  // Only in a filled panel, once measured, does the height end at an edge; elsewhere the card grows with the drawing.
  const bounded = size === 'fill' && p.height === undefined && plotSize !== null;
  const layout = useMemo(() => layoutSankey(graph, Math.max(0, askedHeight - sankeyHead(graph) - SANKEY_FOOT), { bounded }), [graph, askedHeight, bounded]);
  const canvasHeight = Math.ceil(layout.height) + sankeyHead(graph) + SANKEY_FOOT;
  const width = plotSize ? Math.floor(plotSize.width) : UNMEASURED_WIDTH;
  const inset = compactChrome ? COMPACT_INSET : undefined;
  const [mountedHidden] = useState(!visible);
  /** Mounted in a panel that has not been shown: there is no width to fit text to. */
  const unseen = mountedHidden && plotSize === null;
  // It keeps what it measured, so an arriving font starts another one.
  const names = useMemo(() => { void fontGeneration; return sankeyNames(graph, text); }, [graph, text, fontGeneration]);
  const { columns, labels } = useMemo(
    () => unseen ? { columns: sankeyColumns(graph, width, inset), labels: NO_LABELS } : fitSankey({ graph, layout, text, available: width, inset, names }),
    [graph, layout, text, width, inset, unseen, names],
  );
  const scrolls = fit !== null && columns.shown < columns.count;
  useLayoutEffect(() => {
    const node = plotBox.current;
    if (node && node.clientHeight > 0) setScrollBar(scrolls ? node.offsetHeight - node.clientHeight : 0);
  }, [scrolls]);
  const areas = useMemo(() => sankeyAreas(graph, layout, columns), [graph, layout, columns]);

  const colorOf = useMemo(() => sankeyColors(spec), [spec]);
  const built = useMemo(() => {
    void themeRevision; void fontGeneration;
    return sankeyOption({
      graph, layout, columns, text, labels, areas, colorOf, ribbon: spec.ribbonColor ?? 'quiet', highlight,
      litKey: lit, activeKey: active, pinnedKey: pinned, focusKey: focused,
      overlap: key => {
        const target = byKey.get(key);
        if (!pinnedFlow || key === pinned || target?.ref === pinned) return undefined;
        const shared = (target ? pinnedFlow.nodes : pinnedFlow.links).get(key);
        return shared ? m('pinnedShare', { value: text.amount(shared) }) : undefined;
      },
    });
  }, [graph, layout, columns, text, labels, areas, colorOf, spec.ribbonColor, highlight, lit, active, pinned, focused, byKey, pinnedFlow, m, themeRevision, fontGeneration]);
  // A held option can outlive the render that built it, so its tooltip reads the latest one.
  const live = useRef(built);
  useLayoutEffect(() => { live.current = built; }, [built]);
  const drawn = useMemo<EChartsCoreOption>(() => {
    const formatter = (params: unknown) => (live.current.option.tooltip as { formatter: (params: unknown) => string }).formatter(params);
    return {
      ...built.option, tooltip: { ...built.option.tooltip as object, formatter },
      graphic: (built.option.graphic as { tooltip?: object }[]).map(mark => mark.tooltip ? { ...mark, tooltip: { formatter } } : mark),
    };
  }, [built]);
  const option = useHeldDrawing(drawn, declaredPanel !== null, lang);

  const chart = useRef<ECharts | null>(null);
  // Lighting a flow redraws the plot, and ECharts closes an item tooltip on a redraw. Repeating the pointer's place after the paint opens it again.
  const reopen = useRef(false);
  useLayoutEffect(() => { reopen.current = !!pointed.current?.at; }, [option]);
  const reopenTooltip = () => {
    if (!reopen.current) return;
    reopen.current = false;
    // After ECharts' own timer that closes the tooltip.
    setTimeout(() => {
      const instance = chart.current;
      const at = pointed.current?.at;
      if (!instance || instance.isDisposed() || !at) return;
      // Not `showTip`: with an item tooltip ECharts follows it with a `hideTip`.
      repeating.current = true;
      try { instance.getZr().handler.dispatch('mousemove', at); } finally { repeating.current = false; }
    });
  };
  const ctrlPress = useCtrlPrimaryPress();
  const pointer = useRef(false);
  const keyAt = (params: PlotEvent) => built.keyAt(params);
  /**
   * The mark under the pointer. zrender keeps its last hovered mark when the pointer leaves the canvas, so a return to that mark sends
   * `mousemove` and no `mouseover`. Both come here: every move keeps the place, and a mark lights when the pointer comes to it.
   */
  const point = (params: PlotEvent) => {
    if (repeating.current) return;
    const key = keyAt(params);
    const { offsetX, offsetY } = params.event ?? {};
    const entered = pointed.current?.key !== key;
    pointed.current = { key, at: offsetX === undefined || offsetY === undefined ? null : { zrX: offsetX, zrY: offsetY } };
    if (entered) setHover(key);
  };
  const ready = (instance: ECharts) => {
    chart.current = instance;
    // A redraw can move the mark away from under the pointer. ECharts then sends no `mouseout`, and nothing at all for a move over no mark.
    instance.getZr?.().on('mousemove', ({ target }) => { if (!target) unpoint(); });
  };
  /** A press of the pointer on a mark, which the keyboard then goes on from. */
  const pick = (key: string) => { setTarget(key); press(key); };
  const click = (params: PlotEvent) => {
    const key = keyAt(params);
    if (key !== null) pick(key);
  };
  // Lighting a flow replaces the shapes. ECharts drops a click whose press and release met different shapes, though they are the same mark; the
  // browser's own click arrives after ECharts' and finishes that press.
  const pressed = useRef<{ key: string | null; released: boolean } | null>(null);
  const finishPress = () => {
    const last = pressed.current;
    pressed.current = null;
    if (last?.released && last.key !== null && !ctrlPress.tail()) pick(last.key);
  };
  /** Brings a node the keyboard reached into the scrolled plot. */
  const reveal = (node: SankeyNode) => {
    const host = plotBox.current;
    const place = layout.nodes.get(node.key);
    if (!host || !place) return;
    const top = sankeyHead(graph) + place.y;
    const within = (at: number, length: number, start: number, room: number) => at < start + REVEAL_MARGIN ? at - REVEAL_MARGIN : at + length > start + room ? at + length - room : start;
    if (columns.shown < columns.count) {
      const shown = Math.max(1, Math.floor((host.clientWidth - columns.left) / columns.step + 0.01));
      const first = Math.round(host.scrollLeft / columns.step);
      host.scrollLeft = Math.min(node.column, Math.max(first, node.column - shown + 1)) * columns.step;
    }
    host.scrollTop = within(top, place.height, host.scrollTop, host.clientHeight);
  };
  const focusNode = (node: SankeyNode | undefined) => { if (node) { setHover(null); setTarget(node.key); setRinged(true); reveal(node); } };
  const startNode = () => (pinned !== null ? byKey.get(pinned) ?? graph.nodes.find(node => node.ref === pinned) : undefined) ?? graph.nodes[0];
  const move = (event: KeyboardEvent) => {
    const at = target === null ? undefined : byKey.get(target);
    if (event.key === 'Enter' || event.key === ' ') {
      if (target === null || (!at && !graph.links.some(link => link.key === target))) return;
      event.preventDefault();
      setRinged(true);
      press(target);
      return;
    }
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    if (!at) { focusNode(startNode()); return; }
    const middle = (node: SankeyNode) => { const place = layout.nodes.get(node.key); return place ? place.y + place.height / 2 : 0; };
    const inColumn = (column: number) => graph.nodes.filter(node => node.column === column).sort((a, b) => middle(a) - middle(b));
    const own = inColumn(at.column);
    if (event.key === 'Home') focusNode(graph.nodes[0]);
    else if (event.key === 'End') focusNode(graph.nodes.at(-1));
    else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') focusNode(own[own.indexOf(at) + (event.key === 'ArrowUp' ? -1 : 1)]);
    else focusNode(inColumn(at.column + (event.key === 'ArrowLeft' ? -1 : 1)).sort((a, b) => Math.abs(middle(a) - middle(at)) - Math.abs(middle(b) - middle(at)))[0]);
  };
  const focusPlot = () => {
    // Not a keyboard arrival: no item is picked for reading.
    pointer.current = true;
    plotBox.current?.focus();
    pointer.current = false;
  };
  const clear = () => { focusPlot(); select(null); };
  const splitPinned = (split: boolean) => {
    const ref = pinnedNode?.ref;
    if (ref === undefined) return;
    setSplits(new Map(splits).set(ref, split));
    // A part is gone once it is joined: the pin moves to the item it belongs to.
    if (pinned !== ref) select(ref);
  };

  const rows = useMemo(() => text.rows(), [text]);
  function exportCsv() {
    try {
      downloadChartCsv({ ...p, unit: bareUnit(p.unit), context: platform?.global ?? {} }, text.csvHeaders, [...rows.paths, ...rows.items, ...rows.flows].map(row => row.csv));
    } catch {
      exportGate.say(c('chartExportCsvFailed', { chartId: p.chartId }), 'warning');
      return;
    }
    exportGate.say(c('chartExportedCsv', { chartId: p.chartId }));
  }
  const stepped = graph.arrangement === 'steps';
  const partLabel = spec.parts?.label ?? '';
  // A split node tells paths apart by part, so the same data then has more of them.
  const countsParts = spec.parts !== undefined && [...graph.paths.values()].some(({ stops }) => stops.some(({ part }) => part !== undefined));
  const tables = ([
    ['paths', countsParts ? m('pathsTableParts', { part: partLabel }) : m('pathsTable'), [{ label: m('columnPath') }]],
    ['items', m(stepped ? 'itemsTable' : 'itemsTablePlain'), [...(text.placeName === undefined ? [] : [{ label: text.placeName, nowrap: true }]), { label: m('columnItem') }]],
    ['flows', m('flowsTable'), [...(stepped ? [{ label: m('columnStep'), nowrap: true }] : []), { label: m('leaving') }, { label: m('arriving') }]],
  ] satisfies [TableKind, string, IntervalTableColumn[]][]).filter(([kind]) => rows[kind].length > 0);
  const tableRow = (row: SankeyRow) => {
    const { cells } = row;
    return {
      key: row.key, selected: row.key === pinned,
      cells: [...cells, row.pinnable && <Checkbox key="select" aria-label={c('chartSelectItem', { label: cells.join(' · ') })} checked={row.key === pinned} onCheckedChange={() => { press(row.key); }} />],
    };
  };

  const facts = [
    ...(graph.form === 'paths' && !empty ? [countsParts ? m('pathCountParts', { n: graph.paths.size, part: partLabel }) : m('pathCount', { n: graph.paths.size })] : []),
    ...(empty ? [] : [m(graph.arrangement === 'ends' ? 'totalMoves' : 'total', { total: bareValue(text.number(graph.total), p.unit) })]),
  ].join(' · ');
  const reasons = ([['excludedValue', excluded.value], ['excludedEmpty', excluded.empty], ['excludedVisit', excluded.visit], ['excludedUnknown', excluded.unknown], ['excludedStep', excluded.step]] as const)
    .flatMap(([key, n]) => n ? [m(key, { n })] : []).join(', ');
  const notes = [
    ...(graph.arrangement === 'ends' ? [m('cycle')] : []),
    ...(mixedSteps ? [m('mixedSteps')] : []),
    ...(graph.unsplit.length ? [m('unsplit', { items: graph.unsplit.map(text.item).join(', '), part: partLabel })] : []),
    ...(reasons ? [m('excluded', { count: excludedCount, reasons })] : []),
  ];
  const summary = [facts, !empty && m(stepped ? 'notAddable' : 'notAddableMoves')].filter(Boolean).join(' · ');
  // No value axis: the whole picture says its unit once, before the plot. The plot names every item, so no key stands beside the unit.
  const unitParts = useMemo(() => empty ? [] : unitTexts(placeUnits([{ unit: p.unit, room: 0 }]), lang).line, [empty, p.unit, lang]);
  const caption = empty && p.emptyContent != null ? undefined : p.legendCaption;
  const rounds = useMemo(() => !empty && text.rounds(), [empty, text]);
  const noteLines = notes.map(note => <p key={note}>{note}</p>);

  const stepsLeft = graph.columns.length > firstSteps ? { shown: Math.min(steps ?? firstSteps, lastStep), all: lastStep } : null;
  const allShown = stepsLeft !== null && stepsLeft.shown >= stepsLeft.all;
  const stepsToggle = useRef<HTMLButtonElement>(null);
  const toggleSteps = () => { setSteps(allShown ? null : graph.longest); };
  const stepsName = allShown ? m(stepped ? 'firstSteps' : 'firstColumns', { n: firstSteps }) : m(stepped ? 'allSteps' : 'allColumns');
  const stepsShown = stepsLeft && m(stepped ? 'stepsShown' : 'columnsShown', { shown: stepsLeft.shown, longest: graph.longest });
  const stepControl = stepsLeft && (compactChrome
    ? <Button type="button" size="icon-xs" variant={chartToolVariant(true)} aria-label={stepsName} title={`${stepsName} (${stepsShown})`} onClick={toggleSteps}>
        {allShown ? <ChevronsLeft className="size-3.5" aria-hidden /> : <ChevronsRight className="size-3.5" aria-hidden />}
      </Button>
    : <div className="ml-4 flex items-center gap-1">
        <span className="t-caption tabular whitespace-nowrap">{stepsShown}</span>
        {!allShown && <Button type="button" size="toolbar" variant={chartToolVariant(false)} onClick={() => {
          // The last press removes this button; focus moves to the one beside it, which stays.
          if (nextSteps >= lastStep) stepsToggle.current?.focus();
          extendSteps();
        }}><span className="t-chart-tool">{m(stepped ? 'moreSteps' : 'moreColumns')}</span></Button>}
        <Button ref={stepsToggle} type="button" size="toolbar" variant={chartToolVariant(false)} onClick={toggleSteps}><span className="t-chart-tool">{stepsName}</span></Button>
      </div>);

  const capture = () => echartImageBlob(chart.current, unitLineText(unitParts));
  useDockChartHead(titleId, { mounted: !preview, acceptsHead: false });
  const toolSize = compactChrome ? 'icon-xs' : 'toolbar';
  const canSplit = pinnedNode?.parts === 'splittable' && spec.parts !== undefined;
  const isSplit = canSplit && graph.nodes.some(node => node.part && node.ref === pinnedNode.ref);
  const offersSplit = spec.parts !== undefined && graph.nodes.some(node => node.parts === 'splittable');
  const hint = m(graph.form === 'paths' ? 'hintPaths' : 'hintTotals');
  const splitHint = offersSplit && m('hintSplit', { part: partLabel });
  const compactHints = [splitHint, `${facts} · ${hint}`];
  /** What a low panel says in the info tip instead of under the plot. */
  const yielded = fit?.hints === 0 && pinned === null && !preview && !empty;
  const toolbar = <ChartInteractionToolbar chartTitleId={titleId} compact={compactChrome} reserveCorner={section !== null}
    toolsReveal={chrome === 'standard' ? p.toolsReveal : undefined} secondaryOpen={toolsOpen} onSecondaryOpenChange={setToolsOpen}
    heading={<ChartHeading titleId={titleId} title={p.title} description={p.description} hints={yielded ? compactHints : []} metricVersion={p.metricVersion} compact={compact || compactChrome} hideTitle={compactChrome} />}
    start={stepControl}
    reset={<Button type="button" size={toolSize} variant={chartToolVariant(compactChrome)} aria-label={c('chartReset')} title={c('chartReset')} onClick={reset}>
      <RotateCcw className="size-3.5" aria-hidden />{!compactChrome && <span className="t-chart-tool">{c('chartReset')}</span>}
    </Button>}
    table={{ shown: table, toggle: () => { setTable(current => !current); } }}
    exportCsv={exportGate.allowed ? exportCsv : undefined}
    exportTools={exportGate.allowed && <>
      {p.imageCopy && <ChartImageCopyButton standalone={p.exportActions} onOutcome={exportGate.say} fileName={`${safeFileName(p.chartId)}.png`} capture={capture} />}
      {p.imagePrint && <ChartImagePrintButton standalone={p.exportActions} onOutcome={exportGate.say} title={() => document.getElementById(titleId)?.textContent ?? ''} capture={capture} />}
    </>}
    secondary={compactChrome && <>
      <p className="border-t border-border-subtle pt-2 text-text-secondary">{summary}</p>
    </>} />;

  // The compact card shows two lines before it scrolls, so what the pointer alone does not reveal comes first.
  const reading = () => pinned === null
    ? (compactChrome ? compactHints : [hint, splitHint]).filter(Boolean).join(' ')
    : [
      ...text.describe(pinned),
      ...(pinnedNode?.parts === 'uneven' && spec.parts ? [m('uneven', { part: partLabel })] : []),
      ...(graph.form === 'totals' && pinnedNode ? [m('touching')] : []),
    ].join(' · ');

  const compactRegion = pinned === null ? fillPart('hint') : fillPart('slack');
  // A low panel gives a selection the height of its text.
  const lent = fit?.hints === 0 && pinned !== null;
  const region = () => <section {...(compactChrome && compactRegion)} hidden={yielded} tabIndex={compactChrome && pinned === null ? 0 : undefined} aria-label={c('chartSelectionSummaryRegion')}
    // eslint-disable-next-line shadcn/no-inline-styles -- the reading of the natural height puts the class height back, so only a style may lend it
    style={lent ? { height: 'auto', maxHeight: COMPACT_REGION } : undefined} className={cn(
    'flex shrink-0 items-start overflow-y-auto scrollbar-panel text-xs text-text-secondary', compactChrome ? 'h-9 gap-x-2 px-2 py-0.5' : 'h-12 gap-x-3 px-4 py-1.5',
    !compactChrome && (embedded ? 'border-t border-border-subtle' : 'bg-surface-sunken'))}>
    <span className={cn('min-w-0', compactChrome ? 'grow' : 'my-auto')}>{reading()}</span>
    {pinned !== null && <div className={cn('sticky top-0 flex shrink-0 items-center gap-x-1', !compactChrome && 'my-auto')}>
      {canSplit && <Button type="button" size="toolbar" variant="ghost" onClick={() => { splitPinned(!isSplit); }}>{isSplit ? m('join') : m('split', { part: partLabel })}</Button>}
      <Button type="button" size={toolSize} variant="ghost" aria-label={m('clear')} title={m('clear')} onClick={clear}>{compactChrome ? <X className="size-3.5" aria-hidden /> : m('clear')}</Button>
    </div>}
  </section>;

  // The words over the parts of a split item have no mark of their own for the keyboard, so its parts read them.
  const focusedNode = focused === null ? undefined : byKey.get(focused);
  const focusedWhole = focusedNode?.part ? graph.wholes.get(focusedNode.ref ?? '') : undefined;
  const focusedReading = focused === null ? '' : [...text.describe(focused), focusedWhole && `${text.name(focusedWhole)} ${text.amount(focusedWhole.value)}`, focused === pinned ? c('chartSelect') : text.offer(focused)].filter(Boolean).join(' · ');
  const title = typeof p.title === 'string' ? p.title : p.chartId;
  return <section ref={card} role="region" aria-labelledby={titleId} aria-describedby={summaryId} data-analysis-chart={section ? '' : undefined}
    onKeyDown={event => {
      // An overlay opened from here closes first; React also bubbles its keys to this section.
      if (event.key !== 'Escape' || event.defaultPrevented || pinned === null || !event.currentTarget.contains(event.target as Node)) return;
      event.preventDefault();
      clear();
    }}
    className={cn(compactChrome && 'group/chart', 'relative flex min-w-0 flex-col rounded-lg border border-border-subtle bg-surface-card elevation-panel', size === 'fill' && (chrome === 'standard' ? cn('h-full', fit ? 'min-h-min' : 'min-h-0') : FILL_CARD_CLASS), embedded && 'rounded-none border-0 shadow-none')}>
    <AnalysisChartPart enabled={section !== null}>
      {preview ? <h3 id={titleId} className="sr-only">{p.title}</h3> : <>{toolbar}
        {!compactChrome && <div id={summaryId} className="px-4 py-2 text-xs text-text-secondary"><p>{summary}</p>{noteLines}</div>}
      </>}
      {compactChrome ? <>
        {exportGate.allowed && <span role="status" className="sr-only">{exportGate.status}</span>}
        <p id={summaryId} className="sr-only">{summary}</p>
        {!preview && notes.length > 0 && <div className="shrink-0 px-2 py-0.5 text-xs text-text-secondary">{noteLines}</div>}
      </> : <ImageActionStatus text={exportGate.status} />}
    </AnalysisChartPart>
    <AnalysisChartPart enabled={section !== null} body bounded={chrome === 'standard' && size === 'fill'} floor={fit !== null}>
      {chrome !== 'standard' && <ChartUnitLine parts={unitParts} compact={compact} place="row" />}
      <ChartLegendLayout enabled={chrome === 'standard'} row={unitParts.length > 0 || caption != null} keys={false} fill={size === 'fill'} fit={fit} placement={p.legendPlacement} legend={<ChartUnitLine parts={unitParts} place={p.legendPlacement === 'side' ? 'stack' : 'wrap'} />} caption={caption}>
        {empty ? p.emptyContent ?? <p className="px-4 py-3 text-text-secondary">{p.emptyText ?? c('chartNoData')}</p>
          : <div ref={attachPlot} {...fillPart('plot')} role="group" aria-label={m('keys', { title })} tabIndex={0}
            onPointerDownCapture={() => { pointer.current = true; pressed.current = null; setRinged(false); }} onPointerUp={() => { pointer.current = false; }}
            onFocus={() => { if (!pointer.current) focusNode(startNode()); }} onBlur={() => { pointer.current = false; setTarget(null); setRinged(false); }} onKeyDown={move} onClick={finishPress}
            // eslint-disable-next-line shadcn/no-inline-styles -- the plot keeps its fitted floor so the panel scrolls instead of clipping
            style={fit ? { minHeight: fit.plotBox } : undefined}
            className={cn('relative overflow-auto scrollbar-panel', columns.shown < columns.count && 'snap-x snap-mandatory', 'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus-ring', size === 'fill' && (chrome === 'standard' ? cn('min-h-0 grow basis-0', fit && 'contain-size') : FILL_PLOT_CLASS))}>
            {/* eslint-disable-next-line shadcn/no-inline-styles -- wider than its box when the columns need it */}
            <div className="relative" style={{ width: columns.shown < columns.count ? columns.width : undefined }}>
              {/* The plot scrolls by whole columns, so no item is cut at its edge. */}
              {/* eslint-disable-next-line shadcn/no-inline-styles -- where each column starts depends on the width of the plot */}
              {Array.from({ length: columns.count - columns.shown + (columns.shown < columns.count ? 1 : 0) }, (_, column) => <span key={column} aria-hidden data-column-stop className="pointer-events-none absolute top-0 h-px w-px snap-start" style={{ left: column * columns.step }} />)}
              <EChart onReady={ready} option={option} height={canvasHeight} ariaLabel={title} onEvents={{
                mouseover: point,
                mousemove: point,
                mouseout: unpoint,
                globalout: unpoint,
                rendered: reopenTooltip,
                mousedown: (params: PlotEvent) => { ctrlPress.down(); pressed.current = { key: keyAt(params), released: false }; },
                mouseup: (params: PlotEvent) => { if (pressed.current) pressed.current = pressed.current.key === keyAt(params) ? { ...pressed.current, released: true } : null; },
                click: (params: PlotEvent) => { pressed.current = null; if (!ctrlPress.tail()) click(params); },
                contextmenu: (params: PlotEvent) => {
                  const event = params.event?.event;
                  if (!ctrlPress.menu(event) || keyAt(params) === null) return;
                  event?.preventDefault?.();
                  click(params);
                },
              }} />
            </div>
          </div>}
      </ChartLegendLayout>
      {rounds && <p className="shrink-0 px-2 py-0.5 text-xs text-text-secondary">{c('chartRoundingNote')}</p>}
      <span data-testid="sankey-reading" aria-live="polite" className="sr-only">{focusedReading}</span>
      {!preview && !empty && region()}
      {/* eslint-disable-next-line shadcn/no-inline-styles -- the height a filled panel has left at runtime */}
      {table && <div {...fillPart('table')} style={fittedTable(fit)} className={fit ? 'relative overflow-auto scrollbar-panel' : 'contents'}>{tables.map(([kind, name, labels]) => <IntervalTable key={kind} scrolled={fit !== null} title={name} page={pages[kind]} onPage={page => { setPages({ ...pages, [kind]: page }); }}
        columns={[...labels, { label: text.valueHeader, numeric: true, nowrap: true }, { label: text.shareHeader, numeric: true, nowrap: true }, { label: c('chartSelect') }]}
        count={rows[kind].length} rows={(from, to) => rows[kind].slice(from, to).map(tableRow)} />)}</div>}
      <ChartTrustFooter trust={p.trust} assessments={p.assessments} />
    </AnalysisChartPart>
  </section>;
}

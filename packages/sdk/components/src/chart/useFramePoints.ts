import { useCallback, useEffect, useMemo, useState, type Dispatch, type RefObject, type SetStateAction } from 'react';
import type { ECharts } from 'echarts/core';
import { ANALYSIS_SELECTION_MAX_VALUES } from '@ap/kernel';
import type { AnalysisSelection } from '@ap/contracts';
import type { AnalysisChartFrameProps, ChartPoint, ChartPointAction, ChartSeries } from './AnalysisChartFrame';
import { isNotApplicable } from './chartApplicability';
import { chartPointKey } from './chartStatus';
import { chartBasisAnchor, type drillBasisChoices } from './ChartDrillBasisMenu';
import { useChartPositionTracking } from './useChartPositionTracking';
import { useContextState } from './useContextState';
import { sameMenuRect, usePointMenu, type PointMenuAnchor } from './usePointMenu';
import type { useChartRange } from './useChartRange';
import type { useFrameSelectionOutput } from './useFrameSelectionOutput';

type PointKeysSetter = Dispatch<SetStateAction<readonly string[]>>;
type Axis = NonNullable<AnalysisChartFrameProps['xType']>;

const NO_POINT_KEYS: readonly string[] = [];

export type ChartBasisDrill = {
  choices: (value: string) => NonNullable<ReturnType<typeof drillBasisChoices>>;
  current: (value: string) => string | undefined;
  value: (point: ChartPoint) => string;
  enter: (value: string, basis: string | undefined) => void;
};

export function useFramePointMenu(
  { contextKey, chartId, xType, url, compactChrome, setPanelToolsOpen, chart }: {
    contextKey: string;
    chartId: string;
    xType: Axis;
    url: string;
    compactChrome: boolean;
    setPanelToolsOpen: Dispatch<SetStateAction<boolean>>;
    chart: RefObject<ECharts | null>;
  },
) {
  const pointOwner = JSON.stringify([contextKey, chartId, xType]);
  const pointIdentity = JSON.stringify([chartId, xType]);
  const [localPointKeys, setSelectedPointKeys] = useContextState(pointOwner, NO_POINT_KEYS);
  const menu = usePointMenu(url, pointOwner);
  const pointChart = menu.chartRef;
  const { openMenu, close: closePointMenu } = menu;
  const openPointMenu = useCallback((point: ChartPoint, opener: HTMLElement | null, anchor?: PointMenuAnchor) => {
    if (compactChrome && !anchor) setPanelToolsOpen(true);
    openMenu(chartPointKey(point), opener, anchor);
  }, [compactChrome, openMenu, setPanelToolsOpen]);
  const measureMenuPlot = useCallback(() => (chart.current?.getDom?.() ?? pointChart.current)?.getBoundingClientRect(), [pointChart, chart]);
  return { pointOwner, pointIdentity, localPointKeys, setSelectedPointKeys, menu, pointChart, closePointMenu, openPointMenu, measureMenuPlot };
}

export function useFramePointEntries(
  { realSeries, visible, xType, zoomOnly, isPointSelectable, itemPercentSeries }: {
    realSeries: ChartSeries[];
    visible: ChartSeries[];
    xType: Axis;
    zoomOnly: boolean;
    isPointSelectable: AnalysisChartFrameProps['isPointSelectable'];
    itemPercentSeries: ChartSeries[] | undefined;
  },
) {
  const pointEntries = useMemo(() => {
    if (zoomOnly) return [];
    return realSeries.flatMap((series, i) => {
      // A missing category is projected as null for the plot and table, but it has no point to select.
      const sourceCategories = xType === 'category' ? new Set(visible[i].points.map(([x]) => x)) : null;
      return series.points.flatMap(([x, value], index) => {
        if (isNotApplicable(series, x, value)) return [];
        const point = { x, seriesId: series.id, value };
        if ((sourceCategories && !sourceCategories.has(x)) || isPointSelectable?.(point) === false) return [];
        const plotValue = itemPercentSeries ? itemPercentSeries[i].points[index][1] : value;
        return [{ key: chartPointKey(point), point, series, plotValue }];
      });
    });
  }, [realSeries, visible, xType, zoomOnly, isPointSelectable, itemPercentSeries]);
  return pointEntries;
}

export type FramePointEntry = ReturnType<typeof useFramePointEntries>[number];

export function useFramePointActivation(
  { contextKey, url, chartId, basisDrill, plotSeries, horizontal, chart, pointChart, rowPitch,
    pointEntries, isZoomed, rangeActions, pointActivation, onPointClick }: {
    contextKey: string;
    url: string;
    chartId: string;
    basisDrill: ChartBasisDrill | undefined;
    plotSeries: ChartSeries[];
    horizontal: boolean;
    chart: RefObject<ECharts | null>;
    pointChart: RefObject<HTMLDivElement | null>;
    rowPitch: number | undefined;
    pointEntries: FramePointEntry[];
    isZoomed: boolean;
    rangeActions: ReturnType<typeof useChartRange>['actions'];
    pointActivation: AnalysisChartFrameProps['pointActivation'];
    onPointClick: AnalysisChartFrameProps['onPointClick'];
  },
) {
  const basisOwner = JSON.stringify([contextKey, url, chartId]);
  const [basisActivation, setBasisActivation] = useState<{
    owner: string; value: string; point: ChartPoint; reveal: boolean; anchor: ReturnType<typeof chartBasisAnchor>;
  } | null>(null);
  if (basisActivation && (basisActivation.owner !== basisOwner || !basisDrill)) setBasisActivation(null);
  const basisBarIndex = useCallback((point: ChartPoint) => {
    const series = plotSeries.find(series => series.id === point.seriesId);
    if (!series || (!horizontal && series.kind !== 'bar')) return -1;
    return series.points.findIndex(([x, y]) => x === point.x && Number.isFinite(y));
  }, [plotSeries, horizontal]);
  const measureBasis = useCallback((seriesId: string, index: number, options?: { reveal?: boolean; viewport?: boolean }) => {
    const reveal = options?.reveal === true;
    return chartBasisAnchor(chart.current, pointChart.current, seriesId, index, { reveal, revealRow: reveal && rowPitch !== undefined, viewport: options?.viewport });
  }, [pointChart, rowPitch, chart]);
  const menuPointIndex = useCallback((point: ChartPoint) => {
    const series = plotSeries.find(series => series.id === point.seriesId);
    return series?.points.findIndex(([x, value]) => x === point.x && Number.isFinite(value)) ?? -1;
  }, [plotSeries]);
  const basisTarget = basisDrill?.value;
  const basisPoint = basisActivation?.point;
  const basisValue = basisActivation?.value;
  const revealPendingBasis = basisActivation?.reveal ?? false;
  const resolveBasisMark = useCallback(() => {
    if (!basisPoint || !basisTarget) return;
    const key = chartPointKey(basisPoint);
    const point = pointEntries.find(entry => entry.key === key)?.point;
    if (!point || basisTarget(point) !== basisValue) return;
    const index = basisBarIndex(point);
    if (index >= 0) return { seriesId: point.seriesId, index };
  }, [basisPoint, basisTarget, basisValue, pointEntries, basisBarIndex]);
  const refreshBasisPosition = useCallback(() => {
    const mark = resolveBasisMark();
    const anchor = mark && measureBasis(mark.seriesId, mark.index, { reveal: revealPendingBasis });
    setBasisActivation(previous => {
      if (!previous || previous.point !== basisPoint) return previous;
      if (!anchor) return null;
      if (previous.anchor && sameMenuRect(previous.anchor, anchor)) return previous;
      return { ...previous, anchor, reveal: false };
    });
    // After revealing the mark, the new anchor restarts tracking without a reveal.
    return !!anchor && !revealPendingBasis;
  }, [basisPoint, measureBasis, resolveBasisMark, revealPendingBasis]);
  useChartPositionTracking(basisPoint ? refreshBasisPosition : null);
  const activatePoint = useCallback((point: ChartPoint, options?: { reveal?: boolean; source?: 'double-click' }) => {
    const skipBasis = options?.source === 'double-click' && pointActivation?.skipBasisOnDoubleClick === true;
    if (basisDrill && !skipBasis) {
      const index = basisBarIndex(point);
      const value = index >= 0 && basisDrill.value(point);
      if (value) {
        const anchor = measureBasis(point.seriesId, index, options);
        if (!anchor && isZoomed) rangeActions.setZoom([0, 100]);
        setBasisActivation({ owner: basisOwner, value, point, anchor, reveal: !anchor && options?.reveal === true });
        return;
      }
    }
    if (pointActivation) pointActivation.onActivate(point);
    else onPointClick?.(point.x, point.seriesId);
  }, [basisDrill, basisOwner, basisBarIndex, measureBasis, isZoomed, rangeActions, pointActivation, onPointClick]);
  return { basisActivation, setBasisActivation, resolveBasisMark, measureBasis, menuPointIndex, activatePoint };
}

export function useFramePointSelection(
  { pointEntries, priorResult, plotPointControls, compactChrome, pointOwner, pointIdentity, localPointKeys,
    setSelectedPointKeys, activeCategory, setOutput, urlSet, selectSet, pointActions, hasPointActions, menu,
    brushMode, measureMenuPlot, menuPointIndex, measureBasis, closePointMenu }: {
    pointEntries: FramePointEntry[];
    priorResult: boolean;
    plotPointControls: boolean;
    compactChrome: boolean;
    pointOwner: string;
    pointIdentity: string;
    localPointKeys: readonly string[];
    setSelectedPointKeys: PointKeysSetter;
    activeCategory: string | null | undefined;
    setOutput: boolean;
    urlSet: Extract<AnalysisSelection, { shape: 'set' }> | null;
    selectSet: ReturnType<typeof useFrameSelectionOutput>['selectSet'];
    pointActions: AnalysisChartFrameProps['pointActions'];
    hasPointActions: boolean;
    menu: ReturnType<typeof usePointMenu>;
    brushMode: boolean;
    measureMenuPlot: ReturnType<typeof useFramePointMenu>['measureMenuPlot'];
    menuPointIndex: ReturnType<typeof useFramePointActivation>['menuPointIndex'];
    measureBasis: ReturnType<typeof useFramePointActivation>['measureBasis'];
    closePointMenu: ReturnType<typeof usePointMenu>['close'];
  },
) {
  const { movePointAnchor } = menu;
  const pointKeys = useMemo(() => new Set(pointEntries.map(entry => entry.key)), [pointEntries]);
  const points = useMemo(() => pointEntries.map(entry => entry.point), [pointEntries]);
  const canSelectPoint = !priorResult && points.length > 0;
  const pointControls = !priorResult && (canSelectPoint || plotPointControls);
  const pointToolsInMore = compactChrome || !plotPointControls;
  const retained = localPointKeys.filter(key => pointKeys.has(key));
  if (retained.length !== localPointKeys.length) setSelectedPointKeys(retained);
  const [picker, setPicker] = useState<{ owner: string; identity: string; key: string | null; appliedRow: string | null }>({
    owner: pointOwner, identity: pointIdentity, key: null, appliedRow: null,
  });
  const samePickerOwner = picker.owner === pointOwner;
  const previousPoint = picker.key !== null && picker.identity === pointIdentity
    ? pointEntries.find(entry => entry.key === picker.key)
    : undefined;
  const appliedRow = samePickerOwner ? picker.appliedRow : null;
  const activeRow = activeCategory ?? null;
  let pickedPoint = samePickerOwner ? previousPoint : undefined;
  let pickedRow = activeRow === null ? null : appliedRow;
  // Reapplying a controlled row can reuse the previous point's series if the point is still selectable.
  if (activeRow !== null && activeRow !== appliedRow) {
    const inRow = pointEntries.filter(({ point }) => point.x === activeRow);
    const seriesId = previousPoint?.point.seriesId ?? points[0]?.seriesId;
    const target = inRow.find(({ point }) => point.seriesId === seriesId) ?? inRow[0];
    if (target) {
      pickedPoint = target;
      pickedRow = activeRow;
    }
  }
  const pickedKey = pickedPoint?.key ?? null;
  if (!samePickerOwner || pickedKey !== picker.key || pickedRow !== picker.appliedRow) {
    setPicker({ owner: pointOwner, identity: pointIdentity, key: pickedKey, appliedRow: pickedRow });
  }
  const setSelectedPointKey = useCallback((key: string | null) => {
    setPicker(previous => key === previous.key ? previous : { ...previous, key });
  }, []);
  const selectedPointKeys = useMemo(() => {
    if (!setOutput) return localPointKeys;
    const values = new Set(urlSet?.values);
    return pointEntries.filter(({ point }) => values.has(point.x)).map(({ key }) => key);
  }, [setOutput, urlSet, pointEntries, localPointKeys]);
  const chosenPoints = useMemo(() => {
    if (setOutput || !selectedPointKeys.length) return [];
    const chosen = new Set(selectedPointKeys);
    return pointEntries.filter(entry => chosen.has(entry.key));
  }, [pointEntries, selectedPointKeys, setOutput]);
  const selectedPoint = pickedPoint?.point ?? points[0];
  const choosePoint = useCallback((point: ChartPoint, { add }: { add: boolean }) => {
    const key = chartPointKey(point);
    setSelectedPointKey(key);
    if (selectSet) {
      const previous = urlSet?.values ?? [];
      let values = [point.x];
      if (add) {
        if (previous.includes(point.x)) values = previous.filter(value => value !== point.x);
        else if (previous.length >= ANALYSIS_SELECTION_MAX_VALUES) return;
        else values = [...previous, point.x];
      }
      selectSet(values.length ? { shape: 'set', values } : null);
      return;
    }
    setSelectedPointKeys(previous => {
      if (add) return previous.includes(key) ? previous : [...previous, key];
      return previous.length === 1 && previous[0] === key ? previous : [key];
    });
  }, [setSelectedPointKey, setSelectedPointKeys, selectSet, urlSet]);
  const actionsFor = useCallback((point: ChartPoint): readonly ChartPointAction[] => (typeof pointActions === 'function' ? pointActions(point) : pointActions ?? []), [pointActions]);
  const selectedActions = useMemo(() => (selectedPoint ? actionsFor(selectedPoint) : []), [selectedPoint, actionsFor]);
  const noActions = hasPointActions && selectedActions.length === 0;
  const menuAnchor = menu.target?.anchor;
  const menuKey = menu.target?.key;
  const menuPoint = useMemo(() => {
    if (menuKey !== undefined) return pointEntries.find(entry => entry.key === menuKey)?.point;
  }, [pointEntries, menuKey]);
  const menuActions = useMemo(() => {
    if (!menuPoint) return [];
    return menuPoint === selectedPoint ? selectedActions : actionsFor(menuPoint);
  }, [menuPoint, selectedPoint, selectedActions, actionsFor]);
  const pointMenuOpen = !brushMode && menuActions.length > 0;
  useEffect(() => {
    if (menuKey !== undefined && (!pointMenuOpen || !menuPoint)) closePointMenu();
  }, [menuKey, pointMenuOpen, menuPoint, closePointMenu]);
  const menuAnchorIndex = menuAnchor?.kind === 'point' && menuPoint ? menuPointIndex(menuPoint) : -1;
  const refreshPointPosition = useCallback(() => {
    if (menuKey === undefined || !menuPoint || !menuAnchor) return false;
    if (menuAnchor.kind === 'pointer') {
      const plot = measureMenuPlot();
      if (plot && sameMenuRect(menuAnchor.plot, plot)) return true;
      closePointMenu();
      return false;
    }
    const mark = measureBasis(menuPoint.seriesId, menuAnchorIndex, { viewport: true });
    if (!mark) {
      closePointMenu();
      return false;
    }
    if (sameMenuRect(menuAnchor, mark)) return true;
    movePointAnchor(menuKey, { kind: 'point', ...mark });
    return false;
  }, [menuKey, menuPoint, menuAnchor, measureMenuPlot, menuAnchorIndex, measureBasis, movePointAnchor, closePointMenu]);
  useChartPositionTracking(pointMenuOpen && menuAnchor ? refreshPointPosition : null);
  return {
    pointKeys, points, canSelectPoint, pointControls, pointToolsInMore, setSelectedPointKey, selectedPointKeys,
    chosenPoints, selectedPoint, choosePoint, actionsFor, noActions, menuAnchor, menuPoint, menuActions, pointMenuOpen,
  };
}

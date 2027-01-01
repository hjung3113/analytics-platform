import { useCallback, useEffect, useMemo, useState } from 'react';
import { ANALYSIS_SELECTION_MAX_VALUES } from '@ap/kernel';
import type { AnalysisSelection } from '@ap/contracts';
import type { AnalysisChartFrameProps, ChartPoint, ChartPointAction, ChartSeries } from './AnalysisChartFrame';
import { classifySlot, indexSeriesSlot } from './chartApplicability';
import { chartPointKey } from './chartStatus';
import type { chartBasisAnchor, drillBasisChoices } from './ChartDrillBasisMenu';
import { useChartPositionTracking } from './useChartPositionTracking';
import { useContextState } from './useContextState';
import { sameMenuRect, type usePointMenu, type PointMenuAnchor } from './usePointMenu';
import type { useChartRange } from './useChartRange';
import type { useFrameSelectionOutput } from './useFrameSelectionOutput';
import { itemAt } from '../itemAt';

type Axis = NonNullable<AnalysisChartFrameProps['xType']>;
type MeasureBasis = (seriesId: string, index: number, options?: { reveal?: boolean; viewport?: boolean }) => ReturnType<typeof chartBasisAnchor>;

const NO_POINT_KEYS: readonly string[] = [];
const EMPTY_MARK_IDENTITY = '[]';
const markIdentity = (keys: readonly string[]) => keys.length ? JSON.stringify([...keys].sort()) : EMPTY_MARK_IDENTITY;

export type ChartBasisDrill = {
  choices: (value: string, point: ChartPoint) => NonNullable<ReturnType<typeof drillBasisChoices>>;
  current: (value: string) => string | undefined;
  value: (point: ChartPoint) => string;
  enter: (value: string, basis: string | undefined, point: ChartPoint) => void;
};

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
      // A missing category or split row is projected as null for the plot and table, but it has no record to select.
      const slotIndex = indexSeriesSlot(series);
      return series.points.flatMap(([x, value], index) => {
        const state = classifySlot(slotIndex, x);
        if (state === 'not-applicable' || state === 'none') return [];
        const point = { x, seriesId: series.id, value };
        if (isPointSelectable?.(point) === false) return [];
        const plotValue = itemPercentSeries ? itemAt(itemAt(itemPercentSeries, i).points, index)[1] : value;
        return [{ key: chartPointKey(point), point, series, plotValue }];
      });
    });
  }, [realSeries, zoomOnly, isPointSelectable, itemPercentSeries]);
  return pointEntries;
}

export type FramePointEntry = ReturnType<typeof useFramePointEntries>[number];

export function useFramePointActivation(
  { contextKey, url, chartId, basisDrill, basisBarIndex, measureBasis,
    pointEntries, isZoomed, rangeActions, pointActivation, onPointClick }: {
    contextKey: string;
    url: string;
    chartId: string;
    basisDrill: ChartBasisDrill | undefined;
    basisBarIndex: (point: ChartPoint) => number;
    measureBasis: MeasureBasis;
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
  return { basisActivation, setBasisActivation, resolveBasisMark, activatePoint };
}

export function useFramePointSelection(
  { pointEntries, priorResult, plotPointControls, compactChrome, pointOwner, chartId, xType,
    activeCategory, setOutput, urlSet, selectSet, pointActions, hasPointActions, markSelection }: {
    pointEntries: FramePointEntry[];
    priorResult: boolean;
    plotPointControls: boolean;
    compactChrome: boolean;
    pointOwner: string;
    chartId: string;
    xType: Axis;
    activeCategory: string | null | undefined;
    setOutput: boolean;
    urlSet: Extract<AnalysisSelection, { shape: 'set' }> | null;
    selectSet: ReturnType<typeof useFrameSelectionOutput>['selectSet'];
    pointActions: AnalysisChartFrameProps['pointActions'];
    hasPointActions: boolean;
    markSelection: AnalysisChartFrameProps['markSelection'];
  },
) {
  const pointIdentity = JSON.stringify([chartId, xType]);
  const [localPointKeys, setSelectedPointKeys] = useContextState(pointOwner, NO_POINT_KEYS);
  const pointKeys = useMemo(() => new Set(pointEntries.map(entry => entry.key)), [pointEntries]);
  const points = useMemo(() => pointEntries.map(entry => entry.point), [pointEntries]);
  const canSelectPoint = !priorResult && points.length > 0;
  const pointControls = !priorResult && (canSelectPoint || plotPointControls);
  const pointToolsInMore = compactChrome || !plotPointControls;
  const retained = localPointKeys.filter(key => pointKeys.has(key));
  if (retained.length !== localPointKeys.length) setSelectedPointKeys(retained);
  const selectedPointKeys = useMemo(() => {
    if (markSelection?.pointKeys !== undefined) {
      return !priorResult && markSelection.pointKeys.every(key => pointKeys.has(key)) ? markSelection.pointKeys : NO_POINT_KEYS;
    }
    if (!setOutput) return localPointKeys;
    const values = new Set(urlSet?.values);
    return pointEntries.filter(({ point }) => values.has(point.x)).map(({ key }) => key);
  }, [setOutput, urlSet, pointEntries, localPointKeys, markSelection?.pointKeys, pointKeys, priorResult]);
  const chosenPoints = useMemo(() => {
    if ((setOutput && markSelection?.pointKeys === undefined) || !selectedPointKeys.length) return [];
    const chosen = new Set(selectedPointKeys);
    return pointEntries.filter(entry => chosen.has(entry.key));
  }, [pointEntries, selectedPointKeys, setOutput, markSelection?.pointKeys]);
  const restored = markSelection?.pointKeys === undefined ? undefined : chosenPoints[0];
  const restoredMarks = useMemo(() => restored ? markIdentity(selectedPointKeys) : EMPTY_MARK_IDENTITY, [restored, selectedPointKeys]);
  const [picker, setPicker] = useState<{
    owner: string; identity: string; key: string | null; appliedRow: string | null; appliedMarks: string;
    proposedMarks?: string;
  }>({
    owner: pointOwner, identity: pointIdentity, key: null, appliedRow: null, appliedMarks: EMPTY_MARK_IDENTITY,
  });
  const samePickerOwner = picker.owner === pointOwner;
  const previousPoint = picker.key !== null && picker.identity === pointIdentity
    ? pointEntries.find(entry => entry.key === picker.key)
    : undefined;
  const marksChanged = picker.appliedMarks !== restoredMarks;
  // The initiating gesture already moved the picker. Only an outside binding change needs a new seed.
  const externalMarks = marksChanged && (!samePickerOwner || picker.proposedMarks !== restoredMarks);
  const appliedRow = samePickerOwner && !externalMarks ? picker.appliedRow : null;
  const activeRow = activeCategory ?? null;
  let pickedPoint = samePickerOwner ? previousPoint : undefined;
  let pickedRow = activeRow === null ? null : appliedRow;
  if (restored && (externalMarks || !samePickerOwner)) {
    pickedPoint = restored;
    pickedRow = activeRow;
  } else if (activeRow !== null && activeRow !== appliedRow) {
    // Reapplying a controlled row can reuse the previous point's series if the point is still selectable.
    const inRow = pointEntries.filter(({ point }) => point.x === activeRow);
    const seriesId = previousPoint?.point.seriesId ?? points[0]?.seriesId;
    const target = inRow.find(({ point }) => point.seriesId === seriesId) ?? inRow[0];
    if (target) {
      pickedPoint = target;
      pickedRow = activeRow;
    }
  }
  const pickedKey = pickedPoint?.key ?? null;
  if (!samePickerOwner || marksChanged || pickedKey !== picker.key || pickedRow !== picker.appliedRow || picker.proposedMarks !== undefined) {
    setPicker({ owner: pointOwner, identity: pointIdentity, key: pickedKey, appliedRow: pickedRow, appliedMarks: restoredMarks });
  }
  const setSelectedPointKey = useCallback((key: string | null) => {
    setPicker(previous => key === previous.key ? previous : { ...previous, key });
  }, []);
  const selectedPoint = (pickedPoint ?? restored)?.point ?? points[0];
  const pointChosen = Boolean(pickedPoint ?? restored) || selectedPointKeys.length > 0;
  const choosePoint = useCallback((point: ChartPoint, { add, publish = true }: { add: boolean; publish?: boolean }) => {
    const key = chartPointKey(point);
    setSelectedPointKey(key);
    const publishSet = publish ? selectSet : undefined;
    let outputWritten = false;
    if (publishSet) {
      const previous = urlSet?.values ?? [];
      let values = [point.x];
      if (add) {
        if (previous.includes(point.x)) values = previous.filter(value => value !== point.x);
        else if (previous.length >= ANALYSIS_SELECTION_MAX_VALUES) return;
        else values = [...previous, point.x];
      }
      outputWritten = publishSet(values.length ? { shape: 'set', values } : null) === 'written';
    }
    if (markSelection) {
      let next = [key];
      if (add) next = selectedPointKeys.includes(key) ? selectedPointKeys.filter(value => value !== key) : [...selectedPointKeys, key];
      if (publishSet && add && urlSet?.values.includes(point.x)) {
        const removed = new Set(pointEntries.filter(entry => entry.point.x === point.x).map(entry => entry.key));
        next = selectedPointKeys.filter(value => !removed.has(value));
      }
      const proposedMarks = markIdentity(next);
      setPicker(previous => proposedMarks === previous.appliedMarks ? previous : { ...previous, proposedMarks });
      markSelection.onChange({ pointKeys: next }, { replace: outputWritten });
      return;
    }
    if (publishSet) return;
    setSelectedPointKeys(previous => {
      if (add) return previous.includes(key) ? previous : [...previous, key];
      return previous.length === 1 && previous[0] === key ? previous : [key];
    });
  }, [setSelectedPointKey, setSelectedPointKeys, selectSet, urlSet, markSelection, selectedPointKeys, pointEntries]);
  const actionsFor = useCallback((point: ChartPoint): readonly ChartPointAction[] => (typeof pointActions === 'function' ? pointActions(point) : pointActions ?? []), [pointActions]);
  const selectedActions = useMemo(() => (selectedPoint ? actionsFor(selectedPoint) : []), [selectedPoint, actionsFor]);
  const noActions = hasPointActions && selectedActions.length === 0;
  // The same setter reference, narrowed to clearing: callers keep the dependency they had before the move.
  const resetPointSelection: (empty: readonly []) => void = setSelectedPointKeys;
  return {
    pointKeys, points, canSelectPoint, pointControls, pointToolsInMore, setSelectedPointKey, selectedPointKeys,
    chosenPoints, selectedPoint, pointChosen, choosePoint, actionsFor, selectedActions, noActions, resetPointSelection,
  };
}

export function useFramePointMenu(
  { menu, pointEntries, selectedPoint, selectedActions, actionsFor, brushMode, openPointMenu,
    measureMenuPlot, menuPointIndex, measureBasis }: {
    menu: ReturnType<typeof usePointMenu<string>>;
    pointEntries: FramePointEntry[];
    selectedPoint: ChartPoint | undefined;
    selectedActions: readonly ChartPointAction[];
    actionsFor: (point: ChartPoint) => readonly ChartPointAction[];
    brushMode: boolean;
    openPointMenu: (point: ChartPoint, opener: HTMLElement | null, anchor?: PointMenuAnchor) => void;
    measureMenuPlot: () => DOMRect | undefined;
    menuPointIndex: (point: ChartPoint) => number;
    measureBasis: MeasureBasis;
  },
) {
  const { close: closePointMenu, movePointAnchor } = menu;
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
  const openPointMenuAtMark = (point: ChartPoint) => {
    const anchor = measureBasis(point.seriesId, menuPointIndex(point), { viewport: true });
    openPointMenu(point, menu.chartRef.current, anchor && { kind: 'point', ...anchor });
  };
  return { menuAnchor, menuPoint, menuActions, pointMenuOpen, openPointMenuAtMark };
}

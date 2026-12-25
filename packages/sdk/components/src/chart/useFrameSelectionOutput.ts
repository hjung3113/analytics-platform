import { useCallback, useEffect, useMemo, useState } from 'react';
import { wallClockEpochMs, type AnalysisSelectionShape } from '@ap/contracts';
import { useOptionalAnalysisSelectionOutput } from '@ap/kernel/host';
import type { AnalysisChartFrameProps, ChartSeries } from './AnalysisChartFrame';
import { groupedRowText, type ChartRowGroups } from './chartRowGroups';
import type { Selection, useChartRange } from './useChartRange';
import type { AnnotationEditor } from './useAnnotationEditor';
import { itemAt, lastAt } from '../itemAt';

type Output = AnalysisChartFrameProps['analysisSelectionOutput'];

export const compareRangeTimes = (a: string, b: string) => (wallClockEpochMs(a) ?? NaN) - (wallClockEpochMs(b) ?? NaN);

export function useFrameOutputSuspended(
  { output, chartId, nextAnalysis, outputRejected }: {
    output: Output;
    chartId: string;
    nextAnalysis: boolean | undefined;
    outputRejected: boolean | undefined;
  },
) {
  // Keep the chart's output suspended when its declaration is temporarily absent.
  const [outputChart, setOutputChart] = useState(output ? chartId : null);
  if (output && outputChart !== chartId) setOutputChart(chartId);
  if (outputRejected && outputChart === chartId) setOutputChart(null);
  const outputSuspended = nextAnalysis && !output && !outputRejected && (output === null || outputChart === chartId);
  return outputSuspended;
}

export function useFrameSelectionOutput(
  { outputShape, xType, realCategories, rowGroups, timeBounds, series, output, range, outputSuspended,
    priorResult, rangeActions, closeEditor, markSelection, startAlign }: {
    outputShape: AnalysisSelectionShape | undefined;
    xType: NonNullable<AnalysisChartFrameProps['xType']>;
    realCategories: readonly string[];
    rowGroups: ChartRowGroups | undefined;
    timeBounds: string[];
    series: ChartSeries[];
    output: Output;
    range: ReturnType<typeof useChartRange>['state'];
    outputSuspended: boolean | undefined;
    priorResult: boolean;
    rangeActions: ReturnType<typeof useChartRange>['actions'];
    closeEditor: AnnotationEditor['closeEditor'];
    markSelection: AnalysisChartFrameProps['markSelection'];
    startAlign: boolean;
  },
) {
  const setOutput = outputShape === 'set';
  const rangeOutput = outputShape === 'range';
  const available = useMemo(() => {
    if (!rangeOutput) return undefined;
    if (xType === 'category' && realCategories.length) return {
      from: itemAt(realCategories, 0), to: lastAt(realCategories),
      candidates: realCategories.map(value => ({ value, label: groupedRowText(rowGroups, value) })),
    };
    if (xType !== 'time') return undefined;
    const bounds = timeBounds.length ? timeBounds : series.flatMap(s => s.points.map(([x]) => x)).sort();
    return bounds.length ? { from: itemAt(bounds, 0), to: lastAt(bounds), compare: compareRangeTimes } : undefined;
  }, [rangeOutput, xType, realCategories, rowGroups, timeBounds, series]);
  const selectionOutput = useOptionalAnalysisSelectionOutput(output ?? undefined, { available, subscribeHighlight: false, instanceId: output?.instanceId });
  const urlSet = selectionOutput.selection?.shape === 'set' ? selectionOutput.selection : null;
  const urlRange = selectionOutput.selection?.shape === 'range' ? selectionOutput.selection : null;
  const urlFrom = urlRange?.from; const urlTo = urlRange?.to;
  const urlStartIndex = urlFrom === undefined ? -1 : realCategories.indexOf(urlFrom);
  const urlEndIndex = urlTo === undefined ? -1 : realCategories.indexOf(urlTo);
  const validUrlRange = urlRange && (xType === 'category'
    ? urlStartIndex >= 0 && urlEndIndex >= urlStartIndex
    : compareRangeTimes(urlRange.from, urlRange.to) < 0);
  const drawnUrlRange = validUrlRange ? urlRange : null;
  let selection = range.selection;
  if (markSelection) {
    const restored = markSelection.range;
    const candidates = xType === 'time' ? timeBounds : realCategories;
    const from = restored ? candidates.indexOf(restored.from) : -1;
    const to = restored ? candidates.indexOf(restored.to) : -1;
    selection = null;
    if (!startAlign && !priorResult && restored && from >= 0 && to >= 0) {
      if (from <= to) selection = restored;
      else if (xType === 'category') selection = { from: restored.to, to: restored.from };
      if (xType === 'time' && from === to) selection = null;
    }
  }
  if (rangeOutput) selection = drawnUrlRange;
  if (outputSuspended) selection = null;
  const selectOutput = output && !priorResult ? selectionOutput.selectWithResult : undefined;
  const selectSet = setOutput ? selectOutput : undefined;
  const clearOutput = useCallback(() => (setOutput || rangeOutput) && selectOutput?.(null) === 'written',
    [setOutput, rangeOutput, selectOutput]);
  const writeRange = useCallback((next: Selection | null) => {
    if (rangeOutput) return selectOutput?.(next && { shape: 'range', from: next.from, to: next.to });
    if (!priorResult && !outputSuspended) markSelection?.onChange({ range: next });
    return undefined;
  }, [rangeOutput, selectOutput, priorResult, outputSuspended, markSelection]);
  useEffect(() => {
    if (!rangeOutput && !outputSuspended) return;
    rangeActions.setPreview(null);
    rangeActions.setDraft(null);
    closeEditor();
  }, [rangeOutput, outputSuspended, output?.panelId, output?.key, urlFrom, urlTo, rangeActions, closeEditor]);
  return { setOutput, rangeOutput, selectionOutput, urlSet, selection, selectSet, clearOutput, writeRange };
}

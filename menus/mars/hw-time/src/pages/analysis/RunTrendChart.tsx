import { useCallback, useEffect, useRef, type ReactNode } from 'react';
import { AnalysisChartFrame, type AnalysisChartFrameProps, type ChartPoint } from '@ap/components';
import { useI18n, useMessages } from '@ap/kernel';
import { HW_TIME_UNIT } from '../../endpoints';
import { HW_TIME_OVERVIEW_MESSAGES } from '../../messages';
import { formatSeconds } from '../../shared/format';
import { htmEmphasisStatus } from '../../shared/htm';
import { useMotionRangeSelection, type MotionRangeLink } from './motionRangeSelection';
import type { shapeRunTrend } from './runTrendData';

/** Lowest plot height before the panel body scrolls (px). At 1440×900 the default panel leaves 161px beside the toolbar and the last line. */
const RUN_FILL_MIN = 160;

export function RunTrendChart({ chartId, trend, description, toolbarStart, analysisSelectionOutput, nextAnalysis = analysisSelectionOutput !== undefined, nextAnalysisTarget, motionLink, markSelection }: {
  chartId: string;
  trend: ReturnType<typeof shapeRunTrend>;
  description: string;
  toolbarStart?: ReactNode;
  analysisSelectionOutput?: AnalysisChartFrameProps['analysisSelectionOutput'];
  /** Default: on with an output. A lent chart turns it off; «다음 분석» belongs to the HW Time screen. */
  nextAnalysis?: boolean;
  motionLink?: MotionRangeLink;
  nextAnalysisTarget?: AnalysisChartFrameProps['nextAnalysisTarget'];
  markSelection?: AnalysisChartFrameProps['markSelection'];
}) {
  const m = useMessages(HW_TIME_OVERVIEW_MESSAGES);
  const { lang } = useI18n();
  const pointStatus = useCallback((point: ChartPoint) => htmEmphasisStatus(trend.pointStatusOf(point)), [trend]);
  const { range } = useMotionRangeSelection(motionLink);
  const store = motionLink?.store;
  const pointer = useRef<number | null>(null);
  useEffect(() => {
    if (!store) return;
    // The frame forwards the range without the gesture source. Its native capture
    // listener emits the final value before the window's bubble listener settles it.
    const settle = (event: Event) => {
      if ('pointerId' in event && event.pointerId !== pointer.current) return;
      pointer.current = null;
      store.settleDrag();
    };
    window.addEventListener('pointerup', settle);
    window.addEventListener('pointercancel', settle);
    window.addEventListener('lostpointercapture', settle);
    window.addEventListener('blur', settle);
    return () => {
      window.removeEventListener('pointerup', settle);
      window.removeEventListener('pointercancel', settle);
      window.removeEventListener('lostpointercapture', settle);
      window.removeEventListener('blur', settle);
    };
  }, [store]);
  const from = range ? trend.categories[trend.dates.indexOf(range.from)] : undefined;
  const to = range ? trend.categories[trend.dates.indexOf(range.to)] : undefined;
  const valueFormat = useCallback((value: number) => formatSeconds(value, lang), [lang]);
  const directRange: AnalysisChartFrameProps['directRange'] = motionLink ? {
    value: from && to ? { from, to } : null,
    onChange: next => {
      if (!next) { motionLink.store.setLocal(null); return; }
      const first = trend.dates[trend.categories.indexOf(next.from)];
      const last = trend.dates[trend.categories.indexOf(next.to)];
      if (first && last) motionLink.store.setLocal({ from: first, to: last }, pointer.current === null ? undefined : 'drag');
    },
  } : undefined;
  return <div className="contents" onPointerDownCapture={store ? event => {
    if (event.button === 0) pointer.current = event.pointerId;
  } : undefined}><AnalysisChartFrame summary="quiet" legendPlacement="side" toolsReveal="hover" description={description} chartId={chartId}
    toolbarStart={toolbarStart} title={m('trend')} series={trend.series} xType="category" unit={HW_TIME_UNIT[lang]}
    valueFormat={valueFormat} directRange={directRange} size="fill" fillMin={RUN_FILL_MIN}
    emphasisFocus="none" canApplyRange={false} pointStatus={pointStatus}
    vertical={{ bounds: trend.bounds.size ? trend.bounds : undefined, boundLabels: trend.boundLabels }} analysisSelectionOutput={analysisSelectionOutput}
    nextAnalysis={nextAnalysis} nextAnalysisTarget={nextAnalysisTarget} markSelection={markSelection} /></div>;
}

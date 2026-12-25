import { useCallback, type ReactNode } from 'react';
import { AnalysisChartFrame, type AnalysisChartFrameProps, type ChartPoint } from '@ap/components';
import { useI18n, useMessages } from '@ap/kernel';
import { HW_TIME_UNIT } from '../../endpoints';
import { HW_TIME_OVERVIEW_MESSAGES } from '../../messages';
import { formatSeconds } from '../../shared/format';
import { htmEmphasisStatus } from '../../shared/htm';
import type { MotionRangeLink } from './motionRangeSelection';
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
  const store = motionLink?.store;
  const valueFormat = useCallback((value: number) => formatSeconds(value, lang), [lang]);
  // The chart writes a settled range to the address. The other panels follow a preview through the menu's store until then.
  const directRange: AnalysisChartFrameProps['directRange'] = store && analysisSelectionOutput ? {
    onChange: (next, source) => {
      const from = next && trend.dates[trend.categories.indexOf(next.from)];
      const to = next && trend.dates[trend.categories.indexOf(next.to)];
      store.setPreview(source === 'drag' && from && to ? { from, to } : null);
    },
  } : undefined;
  return <AnalysisChartFrame summary="quiet" legendPlacement="side" toolsReveal="hover" description={description} chartId={chartId}
    toolbarStart={toolbarStart} title={m('trend')} series={trend.series} xType="category" unit={HW_TIME_UNIT[lang]}
    valueFormat={valueFormat} directRange={directRange} size="fill" fillMin={RUN_FILL_MIN}
    emphasisFocus="none" canApplyRange={false} pointStatus={pointStatus}
    vertical={{ bounds: trend.bounds.size ? trend.bounds : undefined, boundLabels: trend.boundLabels }} analysisSelectionOutput={analysisSelectionOutput}
    nextAnalysis={nextAnalysis} nextAnalysisTarget={nextAnalysisTarget} markSelection={markSelection} />;
}

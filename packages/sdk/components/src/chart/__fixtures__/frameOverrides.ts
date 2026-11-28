import type { AnalysisChartFrameProps } from '../AnalysisChartFrame';

export function frameOverrides(
  { orientation, horizontal, vertical, ...shared }: Partial<AnalysisChartFrameProps>,
  defaultOrientation: 'horizontal' | 'vertical' = 'vertical',
) {
  return (orientation ?? defaultOrientation) === 'horizontal'
    ? { ...shared, orientation: 'horizontal' as const, horizontal }
    : { ...shared, orientation: 'vertical' as const, vertical };
}

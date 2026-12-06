import { it } from 'vitest';
import type { AnalysisChartFrameProps, PlatformDataTableProps } from '../../index';

it('requires orientation-specific chart options and an export row loader', () => {
  type ChartOptions = Pick<AnalysisChartFrameProps, 'chartId' | 'title' | 'series' | 'unit'>;
  const frame: ChartOptions = { chartId: 'bundle', title: 'Bundle', series: [], unit: 's' };
  const vertical: AnalysisChartFrameProps = { ...frame, vertical: { yFit: true } };
  const horizontal: AnalysisChartFrameProps = { ...frame, orientation: 'horizontal', horizontal: { rowPitch: 24 } };
  // @ts-expect-error Horizontal options require horizontal orientation.
  const wrongVertical: AnalysisChartFrameProps = { ...frame, orientation: 'vertical', horizontal: { rowPitch: 24 } };
  // @ts-expect-error Horizontal options also require an explicit orientation.
  const wrongDefault: AnalysisChartFrameProps = { ...frame, horizontal: { rowPitch: 24 } };
  // @ts-expect-error Vertical options require vertical orientation.
  const wrongHorizontal: AnalysisChartFrameProps = { ...frame, orientation: 'horizontal', vertical: { yFit: true } };
  // @ts-expect-error The export bundle requires a row loader.
  const wrongExport: Pick<PlatformDataTableProps<{ id: string }>, 'export'> = { export: { note: 'Rows' } };
  void [vertical, horizontal, wrongVertical, wrongDefault, wrongHorizontal, wrongExport];
});

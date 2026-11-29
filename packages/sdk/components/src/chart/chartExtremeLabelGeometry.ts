import type { ECharts, Model, SeriesModel } from 'echarts/core';
import type { BarSeriesOption } from 'echarts/charts';
import type { ChartOptionInput } from './buildChartOption';
import { chartPointKey, statusMarker } from './chartStatus';
import { EXTREME_OUTLINE_WIDTH, extremeLabelTexts, labelFitsSegment, shortNumber, type ExtremeLabelStep, type LabelRect } from './chartValueLabels';

type GeometryInput = Pick<ChartOptionInput, 'displayed' | 'extremes' | 'statuses' | 'lang' | 'categoryOther'>;
type BarLabel = NonNullable<BarSeriesOption['label']>;
type RuntimeModel = Model<{ textStyle: Pick<BarLabel, 'fontFamily' | 'fontWeight' | 'fontStyle'> }> & { getSeries(): SeriesModel[] };

/** Read ECharts 6's post-layout model, including the raw-to-visible index mapping after dataZoom. */
export function measureExtremeLabelSteps(instance: ECharts, input: GeometryInput): Map<string, ExtremeLabelStep> {
  const steps = new Map<string, ExtremeLabelStep>();
  if (!input.extremes?.size || instance.isDisposed?.()) return steps;
  // The runtime model is available on the instance but private in ECharts' TS declarations.
  const model = (instance as unknown as { getModel?: () => RuntimeModel }).getModel?.();
  // Test engines and partial runtimes may expose a model without series access: keep the full text then.
  if (typeof model?.getSeries !== 'function') return steps;
  const series = new Map(model.getSeries().map(s => [s.id, s]));
  const font = model.get('textStyle');
  for (const plot of input.displayed) {
    const extremes = input.extremes.get(plot.id);
    const data = series.get(plot.id)?.getData();
    if (!extremes || !data) continue;
    for (const mark of ['min', 'max'] as const) {
      const { x } = extremes[mark];
      if (x === input.categoryOther?.key) continue;
      const rawIndex = plot.points.findIndex(([category]) => category === x);
      const index = data.indexOfRawIndex(rawIndex);
      const size = index >= 0 ? data.getItemLayout(index) as LabelRect | undefined : undefined;
      if (!size) continue;
      const value = plot.points[rawIndex]?.[1];
      if (value === null || value === undefined) continue;
      const key = chartPointKey({ seriesId: plot.id, x });
      const status = input.statuses?.get(key);
      const texts = extremeLabelTexts(shortNumber(value, input.lang), mark, input.lang, status && statusMarker(status).formatter);
      // A fresh submodel pointing at the datum's styles. Supply the chart font fallback as the renderer does for labels.
      const label = (data.getItemModel(index) as Model<{ label: BarLabel }>).getModel('label');
      // Rich tokens (the status glyph) inherit it too; copies, so measuring never writes into the datum's option.
      const { fontFamily, fontWeight, fontStyle } = font ?? {};
      const rich = label.option?.rich && Object.fromEntries(Object.entries(label.option.rich).map(([name, token]) => [name, { fontFamily, fontWeight, fontStyle, ...token }]));
      label.option = { fontFamily, fontWeight, fontStyle, ...label.option, ...(rich ? { rich } : {}) };
      const fits = (text: string) => labelFitsSegment(label.getTextRect(text), size, EXTREME_OUTLINE_WIDTH);
      if (!fits(texts.full)) steps.set(key, fits(texts.mark) ? 'mark' : 'outline');
    }
  }
  return steps;
}

export function sameExtremeLabelSteps(previous: ReadonlyMap<string, ExtremeLabelStep>, next: ReadonlyMap<string, ExtremeLabelStep>): boolean {
  return previous.size === next.size && [...next].every(([key, step]) => previous.get(key) === step);
}

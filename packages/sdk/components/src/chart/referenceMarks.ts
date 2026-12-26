import type { ScatterSeriesOption } from 'echarts/charts';
import { chartReferenceLineTheme, type chartTheme } from './EChart';
import { chartMarkFontSize } from './chartMarks';
import type { ScatterSpec } from './AnalysisChart';
import type { FitText } from './chartTextLayout';
import { statusColor, type ChartStatus } from './chartStatus';

export type ChartReferenceAxis = 'x' | 'y';

export type ChartReferenceLine = {
  type: 'line';
  axis: ChartReferenceAxis;
  value: number;
  label: string;
  kind?: 'spec' | 'target' | 'previous' | 'statistic';
  /** Histogram may use an ID to reject duplicates. */
  id?: string;
  tone?: ChartStatus['tone'];
  /** Frame only: suppress the line when its unit or definition version differs. */
  unit?: string;
  metricVersion?: string;
};

export type ChartReferenceBand = {
  type: 'band';
  axis: ChartReferenceAxis;
  from: number;
  to: number;
  label: string;
};

export type ChartReferenceMark = ChartReferenceLine | ChartReferenceBand;

export type ChartReferenceOptions = {
  /** Opt-in Cartesian reference marks. When given, takes the place of the legacy line prop. */
  referenceMarks?: readonly ChartReferenceMark[];
};

type Theme = ReturnType<typeof chartTheme>;
type MarkLine = NonNullable<ScatterSeriesOption['markLine']> & { fitText?: FitText };
type MarkArea = NonNullable<ScatterSeriesOption['markArea']> & { fitText?: FitText };

export function isFiniteReferenceMark(mark: ChartReferenceMark) {
  return mark.type === 'line' ? Number.isFinite(mark.value) : Number.isFinite(mark.from) && Number.isFinite(mark.to);
}

export function referenceValues(marks: readonly ChartReferenceMark[] | undefined, axis: ChartReferenceAxis, { bandExtent }: { bandExtent?: 'required' | 'optional' } = {}): number[] {
  const valid = (marks ?? []).filter(mark => mark.axis === axis && isFiniteReferenceMark(mark));
  const hasBandExtent = bandExtent !== undefined && valid.some(mark => mark.type === 'band');
  if (bandExtent === 'required' && !hasBandExtent) return [];
  return valid.flatMap(mark => mark.type === 'band' ? [mark.from, mark.to] : [mark.value]);
}

type FrameMarkLine = { y: number; label: string; unit?: string; metricVersion?: string };

export function frameReferenceLines(lines: readonly FrameMarkLine[], axis: ChartReferenceAxis): ChartReferenceLine[] {
  return lines.map(({ y, ...line }) => ({ ...line, type: 'line', axis, value: y }));
}

export function scatterReferenceMarks(spec: ScatterSpec) {
  return (spec.referenceMarks ?? spec.referenceLines?.map<ChartReferenceMark>(line => ({ ...line, type: 'line' })))?.filter(isFiniteReferenceMark);
}

/** One row of reference-label text above a histogram plot. Two rows fit the histogram grid's 32px top margin. */
const histogramLabelRow = () => Math.ceil(chartMarkFontSize() * 1.1);

/** Vertical reference lines in value order. */
export const verticalLines = (marks: readonly ChartReferenceMark[]) => marks
  .filter((mark): mark is ChartReferenceLine => mark.type === 'line' && mark.axis === 'x').sort((a, b) => a.value - b.value);

type LinePlacement = {
  scatterX?: boolean;
  histogramMidpoint?: number;
  axisSide?: 'left' | 'right';
};

/** True when a tick of the carrying axis already writes this exact value (within 1/1000 of the axis step) and label text (#4560 AC4). */
export function referenceLabelMatchesTick(
  label: string,
  value: number,
  ticks: readonly { formattedLabel: string; tick: { value: number } }[],
  axisStep?: number,
): boolean {
  const trimmed = label.trim();
  if (!trimmed || !Number.isFinite(value)) return false;
  let step = axisStep !== undefined && Number.isFinite(axisStep) && axisStep > 0 ? axisStep : 0;
  if (!(step > 0)) {
    const vals = [...new Set(ticks.map(t => t.tick.value).filter(Number.isFinite))].sort((a, b) => a - b);
    let minGap = Infinity;
    for (let i = 1; i < vals.length; i++) {
      const gap = (vals[i] ?? 0) - (vals[i - 1] ?? 0);
      if (gap > 0 && gap < minGap) minGap = gap;
    }
    if (Number.isFinite(minGap)) step = minGap;
  }
  const tol = step > 0 ? step / 1000 : 0;
  return ticks.some(({ formattedLabel, tick }) =>
    formattedLabel.trim() === trimmed && (tol > 0 ? Math.abs(tick.value - value) < tol : tick.value === value),
  );
}

export function referenceLineOption(theme: Theme, marks: readonly ChartReferenceMark[] | undefined, placement: LinePlacement = {}): MarkLine {
  const style = theme.referenceLine;
  const histogram = placement.histogramMidpoint !== undefined;
  // Labels of neighbouring limits point at each other, so they alternate between two rows.
  const ranked = histogram ? verticalLines(marks ?? []) : [];
  return {
    ...style,
    fitText: 'reference',
    // The engine would round a value to two decimals: a limit of milliseconds in seconds then stands beside its place, or off an axis that ends on it.
    precision: -1,
    ...(histogram ? { symbol: ['none', 'none'] } : {}),
    data: marks?.flatMap<NonNullable<MarkLine['data']>[number]>(mark => {
      if (mark.type !== 'line') return [];
      const color = mark.tone ? statusColor({ tone: mark.tone, label: mark.label }) : style.lineStyle.color;
      if (mark.axis === 'x' && placement.histogramMidpoint !== undefined) {
        return [{ name: mark.label, xAxis: mark.value, lineStyle: { type: style.lineStyle.type, color },
          label: chartReferenceLineTheme.histogramXLabel(style.label.position, color, mark.label, mark.value < placement.histogramMidpoint,
            ranked.indexOf(mark) % 2 ? -histogramLabelRow() : 0) }];
      }
      const sidePosition = mark.axis === 'y' && placement.axisSide === 'left' ? 'insideStartTop' as const : undefined;
      return [{
        name: mark.label,
        [mark.axis === 'x' ? 'xAxis' : 'yAxis']: mark.value,
        ...(mark.tone ? { lineStyle: { color } } : {}),
        ...(mark.axis === 'x' && placement.scatterX
          ? { label: { ...chartReferenceLineTheme.scatterXLabel, ...(mark.tone ? { color } : {}) } }
          : (sidePosition || mark.tone)
            ? { label: { ...(sidePosition ? { position: sidePosition } : {}), ...(mark.tone ? { color } : {}) } }
            : {}),
      }];
    }),
  };
}

export function referenceBandData(theme: Theme, marks?: readonly ChartReferenceMark[]): NonNullable<MarkArea['data']> {
  return (marks ?? []).flatMap(mark => {
    if (mark.type !== 'band') return [];
    const axis = mark.axis === 'x' ? 'xAxis' : 'yAxis';
    return [[{ name: mark.label, [axis]: Math.min(mark.from, mark.to),
      itemStyle: theme.referenceBand, label: chartReferenceLineTheme.bandLabel(theme.referenceBand.color, mark.axis) },
    { [axis]: Math.max(mark.from, mark.to) }]];
  });
}

export function referenceMarkOptions(theme: Theme, marks?: readonly ChartReferenceMark[], placement: LinePlacement = {}): { markLine?: MarkLine; markArea?: MarkArea } {
  const valid = marks?.filter(isFiniteReferenceMark);
  const bands = referenceBandData(theme, valid);
  return {
    ...(valid?.some(mark => mark.type === 'line') ? { markLine: { ...referenceLineOption(theme, valid, placement), fitText: 'reference' as const } } : {}),
    ...(bands.length ? { markArea: { silent: true, fitText: 'reference' as const, data: bands } } : {}),
  };
}

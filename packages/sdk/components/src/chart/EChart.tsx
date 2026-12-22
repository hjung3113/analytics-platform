import { Suspense, type ReactNode } from 'react';
import { RotateCw, ServerCrash } from 'lucide-react';
import type { EChartsCoreOption, ECharts } from 'echarts/core';
import { useI18n } from '@ap/kernel';
import { Button, Skeleton, cn } from '@ap/ui';
import { readColorToken, type ThemeColorToken } from '@ap/ui/theme';
import { StateMessage } from '../StateView';
import { ChunkLoadBoundary, useLazyChunk } from '../lazyChunk';
import { chartChunk } from './engineChunk';
import { CHART_HEIGHTS, chartFontFamily, chartMarkFontSize } from './chartMarks';

/** Palette contract consumed by charts (chart/DESIGN.md color roles). Read from CSS variables so tokens stay single-sourced. */
export function token(name: ThemeColorToken): string {
  return readColorToken(name);
}

/* eslint-disable shadcn/no-raw-colors -- CSS variable names for token(), not classes */
const chartThemeTokens = {
  axisLine: 'border-control',
  separator: 'border-strong',
  splitLine: 'chart-grid',
  axisLabel: 'text-secondary',
  tooltipBackground: 'surface-popover',
  tooltipBorder: 'border-subtle',
  tooltipText: 'text-primary',
  referenceText: 'text-secondary',
  referenceBand: 'text-secondary',
  segmentedBounds: 'text-secondary',
} as const satisfies Record<string, ThemeColorToken>;
/* eslint-enable shadcn/no-raw-colors */

const strokeAliases: Partial<Record<ThemeColorToken, ThemeColorToken>> = {
  'chart-blue': 'chart-blue-stroke',
  'chart-teal': 'chart-teal-stroke',
  'chart-series-1': 'chart-series-1-stroke',
  'chart-series-2': 'chart-series-2-stroke',
  'chart-series-3': 'chart-series-3-stroke',
  'chart-series-4': 'chart-series-4-stroke',
  'chart-series-5': 'chart-series-5-stroke',
  'cat-amber': 'cat-amber-stroke',
};

/** Resolve a chart series identity token to its thin-line counterpart when one exists. */
export function strokeToken(name: ThemeColorToken): ThemeColorToken {
  return strokeAliases[name] ?? name;
}

export const CHART_BAND_OPACITY = 0.12;

export function chartSegmentedBoundsTheme() {
  const color = token(chartThemeTokens.segmentedBounds);
  return { silent: true, symbol: 'none', lineStyle: { color, type: 'dashed' }, label: { show: false } } as const;
}

/** Reference-line defaults and the established chart-specific label placements. */
export const chartReferenceLineTheme = {
  base: (color: string) => ({
    silent: true,
    symbol: 'none',
    lineStyle: { color, type: 'dashed' },
    label: { formatter: '{b}', fontSize: chartMarkFontSize(), color, position: 'insideEndTop' },
  } as const),
  // A band label sits inside its band's start corner, clear of the line label at the plot's end.
  bandLabel: (color: string, axis: 'x' | 'y') => ({ show: true, color, fontSize: chartMarkFontSize(), position: axis === 'y' ? 'insideTopLeft' as const : 'insideTop' as const }),
  scatterXLabel: { position: 'end' as const, rotate: 0, offset: [0, 8], verticalAlign: 'top' as const },
  // Point labels toward the plot's middle to keep the outermost labels inside; `offsetY` lifts a label onto its own row.
  histogramXLabel: (position: 'insideEndTop', color: string, label: string, leftHalf: boolean, offsetY: number) => ({
    show: true, formatter: () => label, position, rotate: 0, color,
    ...(leftHalf ? { align: 'left' as const, offset: [10, offsetY] } : { align: 'right' as const, offset: [0, offsetY] }),
  }),
};

/**
 * Every chart tooltip stays inside its chart, whatever its length (#3496). `confine` keeps the box's left and top edges in the chart's box
 * (an HTML tooltip without it flips to the pointer's left when it does not fit on the right, and a box wider than the chart leaves the
 * chart). The CSS then makes a long box wrap to the chart's width instead of running past it on ECharts' one `white-space: nowrap` line;
 * a box that fits keeps its line and size. The CSS reaches HTML tooltips only: a rich-text one confines by default and ignores it.
 */
export const CHART_TOOLTIP_FIT = {
  confine: true,
  extraCssText: 'box-sizing:border-box;max-width:100%;white-space:normal;overflow-wrap:anywhere',
} as const;

/** Shared ECharts role styles, resolved from the current CSS token source. */
export function chartTheme() {
  const referenceText = token(chartThemeTokens.referenceText);
  return {
    axisLine: { lineStyle: { color: token(chartThemeTokens.axisLine) } },
    /** Row-group and lane dividers inside the plot: lighter than the axis baseline. */
    separator: token(chartThemeTokens.separator),
    splitLine: { lineStyle: { color: token(chartThemeTokens.splitLine) } },
    axisLabel: { color: token(chartThemeTokens.axisLabel) },
    tooltip: {
      ...CHART_TOOLTIP_FIT,
      backgroundColor: token(chartThemeTokens.tooltipBackground),
      borderColor: token(chartThemeTokens.tooltipBorder),
      textStyle: { color: token(chartThemeTokens.tooltipText) },
    },
    referenceLine: chartReferenceLineTheme.base(referenceText),
    referenceBand: { color: token(chartThemeTokens.referenceBand), opacity: CHART_BAND_OPACITY },
  } as const;
}

export const baseTextStyle = {
  get fontFamily(): string { return chartFontFamily(); },
  get fontSize(): number { return chartMarkFontSize(); },
  // eslint-disable-next-line shadcn/no-raw-colors -- CSS variable name for token(), not a class
  get color(): string { return token('text-muted'); },
};

export type BrushCursor = {
  brushType: 'lineX' | 'lineY' | 'rect' | false;
  brushMode?: 'single';
  /** Defaults to false. Suppresses the events the cursor action emits synchronously (`globalcursortaken`, `brushselected`). A Brush
   * `brushselected` the engine schedules later (a debounced `throttleType`) and the flush's `rendered`/`finished` still fire. */
  silent?: boolean;
};

export type EChartProps = {
  option: EChartsCoreOption; height?: number; ariaLabel: string; className?: string;
  onEvents?: Record<string, (params: any, chart: ECharts) => void>;
  /**
   * Called once per instance after the first successful draw, event binding and initial Brush cursor application. The chart owns the instance and
   * disposes it: do not dispose it while the chart is mounted.
   */
  onReady?: (chart: ECharts) => void;
  /** Takes the Brush cursor after each option application and on value changes. Omit to leave the cursor alone. */
  brushCursor?: BrushCursor;
  /** The plot's width in px after its container resized (not called for the initial size; read it from the instance in onReady). */
  onResize?: (width: number) => void;
};

export type EChartInternalProps = EChartProps & {
  markContinuity?: boolean;
  /** Installs engine listeners that must precede the first option application. */
  onInit?: (chart: ECharts) => void;
  /** Pre-draw container width notification so internal width-driven options join the same engine resize. */
  onMeasureWidth?: (width: number) => void;
};

export function EChart({ option, height = CHART_HEIGHTS.regular, onEvents, onReady, onResize, brushCursor, ariaLabel, className }: EChartProps) {
  return <EChartInternal option={option} height={height} onEvents={onEvents} onReady={onReady} onResize={onResize} brushCursor={brushCursor} ariaLabel={ariaLabel} className={className} />;
}

export function EChartInternal({ height = CHART_HEIGHTS.regular, className, ...props }: EChartInternalProps) {
  // ECharts is code-split (#48): the echarts-dependent implementation lives in EChartImpl and loads on first chart mount.
  return <LazyChartPart chunk={chartChunk} part={{ ...props, height, className }} height={height} className={cn(className, 'w-full')} />;
}

/** A chart part whose code loads on its first mount. The skeleton, and the error with its retry, stand in the box the part will take so the layout does not shift; `frame` draws what else is there before the part is. */
export function LazyChartPart<P extends object>({ chunk, part, height, className, frame = box => box }: {
  chunk: Parameters<typeof useLazyChunk<P>>[0]; part: P; height?: number; className?: string; frame?: (box: ReactNode) => ReactNode;
}) {
  const { t } = useI18n();
  const { Component, failed, attempt, onError, retry } = useLazyChunk(chunk);
  if (failed) {
    // eslint-disable-next-line shadcn/no-inline-styles -- chart height comes from the height prop at runtime
    return frame(<div className={className} style={{ height }}>
      <StateMessage tone="danger" icon={<ServerCrash className="size-4" aria-hidden />} title={t('stateError')}
        action={<Button size="sm" variant="secondary" onClick={retry}><RotateCw className="size-3.5" aria-hidden />{t('retry')}</Button>} />
    </div>);
  }
  return (
    <ChunkLoadBoundary key={attempt} onError={onError}>
      <Suspense fallback={frame(
        // eslint-disable-next-line shadcn/no-inline-styles -- chart height comes from the height prop at runtime
        <div role="status" aria-busy className={className} style={{ height }}>
          <Skeleton className="h-full w-full" />
        </div>,
      )}>
        <Component {...part} />
      </Suspense>
    </ChunkLoadBoundary>
  );
}

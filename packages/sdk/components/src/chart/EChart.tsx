import { Suspense, type ReactNode } from 'react';
import { RotateCw, ServerCrash } from 'lucide-react';
import type { EChartsCoreOption, ECharts } from 'echarts/core';
import { useI18n } from '@ap/kernel';
import { Button, Skeleton, cn } from '@ap/ui';
import { StateMessage } from '../state/StateMessage';
import { ChunkLoadBoundary, useLazyChunk } from '../lazyChunk';
import { chartChunk } from './engineChunk';
import { CHART_HEIGHTS } from './chartMarks';

// The theme readers live in `chartTheme.ts`, which the lazy engine shares: importing them from here would close a cycle through `engineChunk.ts`.
// Re-exported for the chart files that still import them from `EChart` (#4470).
export { CHART_BAND_OPACITY, CHART_TOOLTIP_FIT, baseTextStyle, chartReferenceLineTheme, chartSegmentedBoundsTheme, chartTheme, strokeToken, token } from './chartTheme';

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

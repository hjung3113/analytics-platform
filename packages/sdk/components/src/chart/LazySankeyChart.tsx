import { useContext, useId } from 'react';
import { cn } from '@ap/ui';
import { AnalysisSectionContext, FILL_CARD_CLASS, FILL_PLOT_CLASS, analysisChartHeight, resolveAnalysisChartSize } from '../archetypes/AnalysisSectionContext';
import { useEmbeddedChrome, useInWorkspacePanel } from '../workspace/panelContext';
import { usePanelPreview } from '../workspace/panelPreview';
import type { AnalysisChartProps } from './AnalysisChart';
import { LazyChartPart } from './EChart';
import { sankeyChunk } from './sankeyChunk';
import { SANKEY_CHART_HEIGHT } from './sankeyFrame';
import type { SankeySpec } from './sankeySpec';

/** The Sankey kind, whose code loads when the first one renders. The card, its title and its height are there from the start. */
export function LazySankeyChart(p: AnalysisChartProps & { spec: SankeySpec }) {
  const titleId = useId();
  const section = useContext(AnalysisSectionContext);
  const embedded = useEmbeddedChrome();
  const panel = useInWorkspacePanel();
  const preview = usePanelPreview();
  const compactChrome = (p.chrome ?? (panel || preview ? 'standard' : 'full')) !== 'full';
  const size = resolveAnalysisChartSize(p.size, section);
  const fill = size === 'fill' && p.height === undefined;
  const Title = preview ? 'h3' : 'h2';
  return <LazyChartPart chunk={sankeyChunk} part={p}
    height={fill ? undefined : p.height ?? Math.max(size === 'hero' ? SANKEY_CHART_HEIGHT : 0, analysisChartHeight(size, SANKEY_CHART_HEIGHT))}
    className={cn('p-2', fill && (compactChrome ? 'min-h-0 grow basis-0' : FILL_PLOT_CLASS))}
    frame={box => <section role="region" aria-labelledby={titleId} className={cn('relative flex min-w-0 flex-col rounded-lg border border-border-subtle bg-surface-card elevation-panel', size === 'fill' && (compactChrome ? 'h-full min-h-0' : FILL_CARD_CLASS), embedded && 'rounded-none border-0 shadow-none')}>
      <Title id={titleId} className={compactChrome || preview ? 'sr-only' : 't-card-title px-4 pt-3'}>{p.title}</Title>
      {box}
    </section>} />;
}

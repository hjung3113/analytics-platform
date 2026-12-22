import { Suspense, useContext, useId, type ReactNode } from 'react';
import { RotateCw, ServerCrash } from 'lucide-react';
import { useI18n } from '@ap/kernel';
import { Button, Skeleton, cn } from '@ap/ui';
import { AnalysisSectionContext, FILL_CARD_CLASS, FILL_PLOT_CLASS, analysisChartHeight, resolveAnalysisChartSize } from '../archetypes/AnalysisSectionContext';
import { ChunkLoadBoundary, useLazyChunk } from '../lazyChunk';
import { StateMessage } from '../StateView';
import { useEmbeddedChrome, useInWorkspacePanel } from '../workspace/panelContext';
import { usePanelPreview } from '../workspace/panelPreview';
import type { AnalysisChartProps } from './AnalysisChart';
import { sankeyChunk } from './sankeyChunk';
import { SANKEY_CHART_HEIGHT } from './sankeyFrame';
import type { SankeySpec } from './sankeySpec';

type Props = AnalysisChartProps & { spec: SankeySpec };

/** The Sankey kind, whose code loads when the first one renders. The card, its title and its height are there from the start. */
export function LazySankeyChart(p: Props) {
  const { t } = useI18n();
  const { Component: SankeyChart, failed, attempt, onError, retry } = useLazyChunk(sankeyChunk);
  if (failed) return <WaitingCard {...p}>
    <StateMessage tone="danger" icon={<ServerCrash className="size-4" aria-hidden />} title={t('stateError')}
      action={<Button size="sm" variant="secondary" onClick={retry}><RotateCw className="size-3.5" aria-hidden />{t('retry')}</Button>} />
  </WaitingCard>;
  return <ChunkLoadBoundary key={attempt} onError={onError}>
    <Suspense fallback={<WaitingCard {...p}><div role="status" aria-busy className="h-full w-full"><Skeleton className="h-full w-full" /></div></WaitingCard>}>
      <SankeyChart {...p} />
    </Suspense>
  </ChunkLoadBoundary>;
}

function WaitingCard({ children, ...p }: Props & { children: ReactNode }) {
  const titleId = useId();
  const section = useContext(AnalysisSectionContext);
  const embedded = useEmbeddedChrome();
  const panel = useInWorkspacePanel();
  const preview = usePanelPreview();
  const compactChrome = (p.chrome ?? (panel || preview ? 'standard' : 'full')) !== 'full';
  const size = resolveAnalysisChartSize(p.size, section);
  const fill = size === 'fill' && p.height === undefined;
  return <section role="region" aria-labelledby={titleId} className={cn('relative flex min-w-0 flex-col rounded-lg border border-border-subtle bg-surface-card elevation-panel', size === 'fill' && (compactChrome ? 'h-full min-h-0' : FILL_CARD_CLASS), embedded && 'rounded-none border-0 shadow-none')}>
    {!preview && <h2 id={titleId} className={compactChrome ? 'sr-only' : 't-card-title px-4 pt-3'}>{p.title}</h2>}
    {preview && <h3 id={titleId} className="sr-only">{p.title}</h3>}
    {/* eslint-disable-next-line shadcn/no-inline-styles -- chart height comes from the size at runtime */}
    <div className={cn('p-2', fill && (compactChrome ? 'min-h-0 grow basis-0' : FILL_PLOT_CLASS))} style={{ height: fill ? undefined : p.height ?? Math.max(size === 'hero' ? SANKEY_CHART_HEIGHT : 0, analysisChartHeight(size, SANKEY_CHART_HEIGHT)) }}>{children}</div>
  </section>;
}

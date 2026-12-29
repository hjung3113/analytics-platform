import { lazyChunk } from '../lazyChunk';
import { chartChunk } from './engineChunk';

/** Everything only this kind needs (component, model, words and the ECharts series), so a screen without a Sankey downloads none of it. */
export const sankeyChunk = lazyChunk(async () => {
  // Fetched side by side with the engine. The plot then finds the engine loaded and draws in its first commit.
  const engine = chartChunk.preload().then(() => import('./EChartImpl')).then(({ loadSankeySeries }) => loadSankeySeries());
  const [{ SankeyChart }, { registerSankeySeries }] = await Promise.all([import('./SankeyChart'), engine]);
  registerSankeySeries();
  return { default: SankeyChart };
});

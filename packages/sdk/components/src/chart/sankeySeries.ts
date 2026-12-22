import * as echarts from 'echarts/core';
import { SankeyChart } from 'echarts/charts';

/** Called by the chunk that needs it. A bare `import './sankeySeries'` is dropped from a production build: the package declares only CSS as side effects. */
export function registerSankeySeries(): void {
  echarts.use([SankeyChart]);
}

import { lazyChunk } from '../lazyChunk';

/** The chart engine's chunk handle: `EChart` mounts it and `preloadWorkspaceEngines` (a menu's declared `preload`) starts it early. On its own so a manifest that preloads the engine does not import `EChart.tsx` (#4380). */
// One chunk component for every chart (#915): once the chunk has loaded, a newly mounted chart (a drill step that swaps the panel, a new
// pane) draws in its first commit. A lazy made per mount re-suspended each time and waited out React's fallback throttle (~400 ms a step).
export const chartChunk = lazyChunk(() => import('./EChartImpl'));

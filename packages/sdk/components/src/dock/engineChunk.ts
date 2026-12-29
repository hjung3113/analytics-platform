import { lazyChunk } from '../lazyChunk';

/** The dock engine's chunk handle: `DockLayout` mounts it and `preloadWorkspaceEngines` (a menu's declared `preload`) starts it early. On its own so a manifest that preloads the engine does not import `DockLayout.tsx` (#4380). */
// One engine chunk component for every layout (#915): once the renderer has loaded, a newly mounted layout (a board revisit, a workspace on the
// next page) draws in its first commit instead of suspending again and waiting out React's fallback throttle.
export const engineChunk = lazyChunk(() => import('./DockEngine'));
/** Loads the engine for a host that shows no layout before it can be drawn. It rejects when the download fails. */
export const preloadDockEngine = (): Promise<unknown> => engineChunk.preload();

import { preloadChartEngine } from './chart/EChart';
import { preloadDockEngine } from './dock/DockLayout';

/** For `preload` of a menu whose screen opens on a panel workspace with charts: both engines download beside the screen, not after it. */
export const preloadWorkspaceEngines = (): Promise<unknown> => Promise.all([preloadDockEngine(), preloadChartEngine()]);

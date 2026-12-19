import { chartChunk } from './chart/engineChunk';
import { engineChunk } from './dock/engineChunk';

/** For `preload` of a menu whose screen opens on a panel workspace with charts: both engines download beside the screen, not after it. Each promise rejects when its download fails. */
export const preloadWorkspaceEngines = (): Promise<unknown>[] => [engineChunk.preload(), chartChunk.preload()];

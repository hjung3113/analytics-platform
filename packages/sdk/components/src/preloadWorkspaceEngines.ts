import { chartChunk } from './chart/engineChunk';
import { engineChunk } from './dock/engineChunk';

const engines = [engineChunk, chartChunk];
const FETCH_SCREEN_ASSETS = Symbol.for('platform:fetch-screen-assets');

/** For a menu that opens on a panel workspace with charts. Each promise rejects when its import fails. */
export const preloadWorkspaceEngines: () => Promise<unknown>[] = Object.assign(
  () => engines.map(engine => engine.preload()),
  {
    [FETCH_SCREEN_ASSETS](document: Document) {
      for (const engine of engines) engine.fetchAhead?.(document);
    },
  },
);

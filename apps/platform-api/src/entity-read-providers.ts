import { createFindingEntityReadProvider } from './modules/findings/entity-read-provider.js';
import type { FindingsService } from './modules/findings/index.js';
import {
  type PlatformEntityReadProviderRegistry,
  createEntityReadProviderRegistry,
} from './modules/platform-port/entity-read-provider.js';
import { createTaskEntityReadProvider } from './modules/tasks/entity-read-provider.js';
import type { TasksService } from './modules/tasks/index.js';
import { createVocEntityReadProvider } from './modules/voc/entity-read-provider.js';
import type { VocReadService } from './modules/voc/index.js';

export function buildEntityReadProviders(deps: {
  vocReadService: Pick<VocReadService, 'resolveVocReference'>;
  findingsService: Pick<FindingsService, 'getFinding'>;
  tasksService: Pick<TasksService, 'getTask'>;
}): PlatformEntityReadProviderRegistry {
  return createEntityReadProviderRegistry([
    createVocEntityReadProvider(deps.vocReadService),
    createFindingEntityReadProvider(deps.findingsService),
    createTaskEntityReadProvider(deps.tasksService),
  ]);
}

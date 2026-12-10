import { eqvContribution } from '../../eqv/index.js';
import { improvementItemsContribution } from '../../improvement-items/item-endpoints.js';
import { logDatasetsContribution } from '../../log-datasets/index.js';
import { investigationContribution } from '../../log-explorer/index.js';
import { logKnowledgeContribution } from '../../log-knowledge/catalog-endpoints.js';
import { logLifecycleContribution } from '../../log-lifecycle/index.js';
import { createMenuDispatchRegistry } from '../registry.js';

const deps = { db: {}, checkService: {}, handoff: {} } as never;

export const replayTargetRegistry = () => createMenuDispatchRegistry([
  eqvContribution(deps), improvementItemsContribution(deps), logDatasetsContribution(deps),
  investigationContribution(deps), logKnowledgeContribution(deps), logLifecycleContribution(deps),
]);

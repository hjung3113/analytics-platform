import { expect, it } from 'vitest';

import { createMenuDispatchRegistry } from '../../menu-dispatch/registry.js';
import { hasTypedHandler } from '../../menu-dispatch/types.js';
import { logKnowledgeContribution } from '../index.js';

const registry = createMenuDispatchRegistry([
  logKnowledgeContribution({ db: {} as never, checkService: {} as never }),
]);

it.each([
  'logKnowledge.vendors',
  'logKnowledge.processes',
  'logKnowledge.models',
  'logKnowledge.softwareVersions',
  'logKnowledge.accessRules',
])('marks the registered %s read as typed', (id) => {
  const endpoint = registry.endpoint(id);
  expect(endpoint && hasTypedHandler(endpoint)).toBe(true);
});

import { expect, it } from 'vitest';

import { defined } from '../../../test-support/defined.js';
import { createMenuDispatchRegistry } from '../../menu-dispatch/registry.js';
import { hasTypedHandler } from '../../menu-dispatch/types.js';
import { buildLogKnowledgeContribution } from '../catalog-endpoints.js';
import { logKnowledgeContribution } from '../index.js';

const contribution = buildLogKnowledgeContribution({ db: {} as never, checkService: {} as never });
const registry = createMenuDispatchRegistry([contribution]);

it('uses the inferred Knowledge contribution builder in production', () => {
  expect(logKnowledgeContribution).toBe(buildLogKnowledgeContribution);
});

it.each([
  'logKnowledge.drafts',
  'logKnowledge.draftDetail',
  'logKnowledge.importDetail',
])('registers the typed read %s', (id) => {
  const registered = defined(registry.endpoint(id));
  expect(registered).toBe(contribution.endpoints.find((entry) => entry.spec.id === id));
  expect(hasTypedHandler(registered)).toBe(true);
});

it.each([
  'logKnowledge.importMap',
  'logKnowledge.importValidate',
  'logKnowledge.importResolve',
  'logKnowledge.importCancel',
  'logKnowledge.importPaste',
  'logKnowledge.importApply',
])('registers the typed write %s', (id) => {
  const registered = defined(registry.action(id));
  expect(registered).toBe(contribution.actions.find((entry) => entry.spec.id === id));
  expect(hasTypedHandler(registered)).toBe(true);
});

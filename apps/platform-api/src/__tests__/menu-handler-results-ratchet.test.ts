import { expect, it } from 'vitest';

import { builtInMenuContributions } from '../menu-contributions.js';
import { createMenuDispatchRegistry } from '../modules/menu-dispatch/registry.js';
import { hasTypedHandler, type MenuActionDeclaration, type MenuDispatchContribution, type MenuEndpointDeclaration } from '../modules/menu-dispatch/types.js';
import { homeNoticesContribution } from '../modules/menu-query/index.js';
import { defined } from '../test-support/defined.js';

// Remove an ID when its handler is typed or retired.
const legacy = {
  endpoint: [
    'logDataset.baselineDetail',
    'logDataset.baselines',
    'logDataset.comparison',
    'logDataset.datasetDetail',
    'logDataset.datasets',
    'logDataset.rerunDiff',
    'logExplorer.evidenceLinks',
    'logExplorer.handoffCheck',
    'logExplorer.handoffDrafts',
    'logExplorer.handoffModels',
    'logExplorer.handoffSoftware',
    'logExplorer.investigationDetail',
    'logExplorer.investigations',
    'logExplorer.parsed',
    'logExplorer.periods',
    'logExplorer.records',
    'logExplorer.usage',
    'logExplorer.window',
  ],
  action: [
    'logDataset.baselineApprove',
    'logDataset.baselineDraftCreate',
    'logDataset.baselineUpdateDraft',
    'logDataset.candidateCreate',
    'logDataset.candidateDecide',
    'logDataset.datasetArchive',
    'logDataset.datasetCreate',
    'logDataset.datasetUpdate',
    'logDataset.reviewLabelAdd',
    'logDataset.revisionCreate',
    'logDataset.suiteCreate',
    'logDataset.suiteRun',
    'logDataset.suiteUpdate',
    'logExplorer.evidenceAdd',
    'logExplorer.evidenceHandoff',
    'logExplorer.evidenceRemove',
    'logExplorer.investigationArchive',
    'logExplorer.investigationCreate',
    'logExplorer.investigationUpdate',
  ],
} satisfies Record<'endpoint' | 'action', readonly string[]>;

// The built-in factories capture their dependencies. Registration needs neither HTTP nor a database.
const contributions: readonly MenuDispatchContribution[] = [
  homeNoticesContribution({} as never),
  ...builtInMenuContributions({
    logExplorer: { db: {}, checkService: {}, lifecycleEvidence: {} },
  } as never),
];
const registry = createMenuDispatchRegistry(contributions);

it.each([
  ['endpoint', 'logKnowledge.vendors'],
  ['action', 'logKnowledge.accessModeSet'],
  ['endpoint', 'logLifecycle.vfReviewItems'],
  ['action', 'logLifecycle.roundOpen'],
] as const)('registers the typed built-in %s %s', (kind, id) => {
  const declarations = contributions.flatMap<MenuEndpointDeclaration | MenuActionDeclaration>(
    contribution => contribution[`${kind}s`] ?? [],
  );
  const declaration = defined(declarations.find(({ spec }) => spec.id === id), `built-in ${kind} ${id}`);
  const registered = defined(registry[kind](id), `registered ${kind} ${id}`);
  expect(registered, id).toBe(declaration);
  expect(hasTypedHandler(registered), id).toBe(true);
});

it('every built-in endpoint and action has a typed handler or a current exception by ID', () => {
  expect({
    endpoint: registry.endpointIds.filter(id => !hasTypedHandler(defined(registry.endpoint(id), id))).sort(),
    action: registry.actionIds.filter(id => !hasTypedHandler(defined(registry.action(id), id))).sort(),
  }, 'Mark new handlers and remove obsolete legacy IDs.').toEqual(legacy);
});

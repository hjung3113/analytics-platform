import { expect, it, vi } from 'vitest';

import { builtInMenuContributions } from '../menu-contributions.js';
import { hasTypedHandler } from '../modules/menu-dispatch/types.js';

// These modules are held by their owning lanes. Surveys currently has no built-in contribution.
vi.mock(import('../modules/log-knowledge/index.js'), async importOriginal => ({
  ...await importOriginal(),
  logKnowledgeContribution: () => ({}),
}));
vi.mock(import('../modules/log-lifecycle/index.js'), async importOriginal => ({
  ...await importOriginal(),
  logLifecycleContribution: () => ({}),
}));

// Remove an ID when its handler is typed or retired.
const legacy = {
  endpoint: [
    'eqv.aliasRules',
    'eqv.baselineInventory',
    'eqv.bindings',
    'eqv.bundledTemplates',
    'eqv.equipment-options',
    'eqv.equipmentScopes',
    'eqv.fleet',
    'eqv.layoutDraft',
    'eqv.layoutRevision',
    'eqv.layoutRevisions',
    'eqv.layouts',
    'eqv.mappingVersion',
    'eqv.mappingVersions',
    'eqv.observedInventory',
    'eqv.sampleWindows',
    'eqv.template',
    'eqv.templates',
    'eqv.typeDictionary',
    'home.notices',
    'logDataset.baselineDetail',
    'logDataset.baselines',
    'logDataset.comparison',
    'logDataset.datasetDetail',
    'logDataset.datasets',
    'logDataset.rerunDiff',
    'logDataset.suiteDetail',
    'logDataset.suiteRuns',
    'logDataset.suites',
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
    'logRules.catalogStatus',
    'logRules.coverage',
    'logRules.coverageSummary',
    'logRules.modelOptions',
    'logRules.ruleDetail',
    'logRules.ruleSetDetail',
    'logRules.ruleSets',
    'logRules.rules',
    'logRules.softwareOptions',
  ],
  action: [
    'eqv.importSampleWindow',
    'eqv.promoteTemplate',
    'eqv.publishMapping',
    'eqv.publishRevision',
    'eqv.registerEquipment',
    'eqv.replaceSampleWindow',
    'eqv.retireSampleWindow',
    'eqv.saveAliasRules',
    'eqv.saveDraft',
    'eqv.saveTypeDictionary',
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

it('every built-in endpoint and action has a typed handler or a current exception by ID', () => {
  const contributions = builtInMenuContributions({
    logExplorer: { db: {}, checkService: {}, lifecycleEvidence: {} },
  } as never);
  const untypedEndpoints = contributions.flatMap(c => c.endpoints ?? []).filter(d => !hasTypedHandler(d));
  const untypedActions = contributions.flatMap(c => c.actions ?? []).filter(d => !hasTypedHandler(d));
  expect({
    endpoint: untypedEndpoints.map(declaration => declaration.spec.id).sort(),
    action: untypedActions.map(declaration => declaration.spec.id).sort(),
  }, 'Mark new handlers and remove obsolete legacy IDs.').toEqual(legacy);
});

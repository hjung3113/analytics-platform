import { expect, it } from 'vitest';

import { eqvContribution } from '../../eqv/index.js';
import { improvementItemsContribution } from '../../improvement-items/item-endpoints.js';
import { logDatasetsContribution } from '../../log-datasets/index.js';
import { investigationContribution } from '../../log-explorer/index.js';
import { logKnowledgeContribution } from '../../log-knowledge/catalog-endpoints.js';
import { logLifecycleContribution } from '../../log-lifecycle/index.js';
import { createMenuDispatchRegistry } from '../registry.js';
import type { ReplayTarget } from '../types.js';

import { samples, uuidFields } from './replay-target-samples.js';

const deps = { db: {}, checkService: {}, handoff: {} } as never;
const registry = () => createMenuDispatchRegistry([
  eqvContribution(deps), improvementItemsContribution(deps), logDatasetsContribution(deps),
  investigationContribution(deps), logKnowledgeContribution(deps), logLifecycleContribution(deps),
]);

const compoundKinds = new Set(['eqv.revision', 'knowledge.importResolution', 'datasets.reviewLabel', 'lifecycle.projectMaterials', 'lifecycle.vfIssueRequest']);
const targetValues = ({ kind, id }: ReplayTarget) => uuidFields(compoundKinds.has(kind) ? JSON.parse(id) : id, 'target').map(field => field.id);

it.each(Object.entries(samples))('%s declares every sampled request and receipt target in order', (prefix, entries) => {
  const r = registry();
  for (const [name, input, receipt, targets, nonTargets = {}] of entries) {
    const action = r.action(`${prefix}.${name}`);
    expect(action, name).toBeDefined();
    const actual = action?.replayTargets(input, receipt) ?? [];
    expect(actual, name).toEqual(targets.map(([kind, id]) => ({ kind, id })));
    const fields = [...uuidFields(input, 'input'), ...uuidFields(receipt, 'receipt')];
    const judged = new Set(actual.flatMap(targetValues));
    for (const { path, id } of fields) {
      if (!Object.hasOwn(nonTargets, path)) expect(judged.has(id), `${name} ${path}`).toBe(true);
    }
    for (const [path, reason] of Object.entries(nonTargets)) {
      expect(fields.map(field => field.path), name).toContain(path);
      expect(reason.trim(), `${name} ${path}`).not.toBe('');
    }
  }
});

it('registers a tested extractor for every action, pins exemptions and supplies every sampled judge', () => {
  const r = registry();
  const covered = new Set(Object.entries(samples).flatMap(([prefix, entries]) => entries.map(([name]) => `${prefix}.${name}`)));
  expect(covered).toEqual(new Set(r.actionIds));
  const exemptions = r.actionIds.filter(id => {
    const extractor = r.action(id)?.replayTargets;
    expect(typeof extractor, id).toBe('function');
    return extractor && 'reason' in extractor && typeof extractor.reason === 'string' && extractor.reason.length > 0;
  });
  expect(exemptions.sort()).toEqual([
    'logKnowledge.accessModeSet', 'logKnowledge.accessRuleAdd', 'logKnowledge.accessRuleRevoke',
    'logKnowledge.searchIndexRequeue', 'logLifecycle.excerptAccessSet', 'logLifecycle.queueSettingsUpdate',
  ]);
  for (const entries of Object.values(samples)) {
    for (const [, , , targets] of entries) {
      for (const [kind] of targets) expect(typeof r.replayJudge(kind), kind).toBe('function');
    }
  }
});

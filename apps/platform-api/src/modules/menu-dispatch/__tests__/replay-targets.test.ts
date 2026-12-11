import { randomUUID } from 'node:crypto';

import { expect, it } from 'vitest';

import { builtInMenuContributions } from '../../../menu-contributions.js';
import { createMenuDispatchRegistry } from '../registry.js';
import { receiptProblems } from '../receipt-path-validation.js';
import type { ReplayTarget } from '../types.js';

import { samples, uuidFields } from './replay-target-samples.js';

const registry = createMenuDispatchRegistry(builtInMenuContributions({
  logExplorer: { db: {}, checkService: {}, lifecycleEvidence: {} },
} as never));

const compoundKinds = new Set(['eqv.revision', 'knowledge.importResolution', 'datasets.reviewLabel', 'lifecycle.projectMaterials', 'lifecycle.vfIssueRequest']);
const targetValues = ({ kind, id }: ReplayTarget) => uuidFields(compoundKinds.has(kind) ? JSON.parse(id) : id, 'target').map(field => field.id);

it.each(Object.entries(samples))('%s declares every sampled request and receipt target in order', (prefix, entries) => {
  for (const [name, input, receipt, targets, nonTargets = {}] of entries) {
    const actionId = `${prefix}.${name}`;
    const action = registry.action(actionId);
    if (!action) throw new Error(`Missing registered action ${actionId}`);
    const actual = action.replayTargets(input, receipt);
    expect(actual, actionId).toEqual(targets.map(([kind, id]) => ({ kind, id })));
    const judged = new Set(actual.flatMap(targetValues));
    const inputFields = uuidFields(input, 'input');
    for (const { path, id } of inputFields) {
      if (!Object.hasOwn(nonTargets, path)) expect(judged.has(id), `${actionId} ${path}`).toBe(true);
    }
    for (const [path, reason] of Object.entries(nonTargets)) {
      expect(inputFields.map(field => field.path), actionId).toContain(path);
      expect(reason.trim(), `${actionId} ${path}`).not.toBe('');
    }
    expect(receiptProblems(action.receiptPaths, receipt, null), actionId).toEqual([]);
  }
});

it('registers a tested extractor for every action, pins exemptions and supplies every sampled judge', () => {
  const covered = new Set(Object.entries(samples).flatMap(([prefix, entries]) => entries.map(([name]) => `${prefix}.${name}`)));
  expect(new Set(registry.actionIds)).toEqual(covered);
  const exemptions = registry.actionIds.filter(id => {
    const extractor = registry.action(id)?.replayTargets;
    expect(typeof extractor, id).toBe('function');
    return extractor && 'reason' in extractor && typeof extractor.reason === 'string' && extractor.reason.length > 0;
  });
  expect(exemptions.sort()).toEqual([
    'logKnowledge.accessModeSet', 'logKnowledge.accessRuleAdd', 'logKnowledge.accessRuleRevoke',
    'logKnowledge.searchIndexRequeue', 'logLifecycle.excerptAccessSet', 'logLifecycle.queueSettingsUpdate',
  ]);
  for (const entries of Object.values(samples)) {
    for (const [, , , targets] of entries) {
      for (const [kind] of targets) expect(typeof registry.replayJudge(kind), kind).toBe('function');
    }
  }
});

function replaceField(value: unknown, [key, ...rest]: readonly (string | number)[], replacement: string): unknown {
  if (key === undefined) return replacement;
  if (Array.isArray(value)) return value.map((item, index) => index === key ? replaceField(item, rest, replacement) : item);
  const object = value as Record<string, unknown>;
  return { ...object, [key]: replaceField(object[key], rest, replacement) };
}

it('extracts a fresh ID from every declared receipt target path', () => {
  const failures: string[] = [];
  for (const actionId of registry.actionIds) {
    const action = registry.action(actionId);
    if (!action) throw new Error(`Missing registered action ${actionId}`);
    const [prefix = '', name] = actionId.split('.');
    const observed = new Set<string>();
    const paths = action.receiptPaths.targets ?? [];
    for (const [, input, receipt] of samples[prefix]?.filter(([sampleName]) => sampleName === name) ?? []) {
      for (const { path, keys } of uuidFields(receipt, 'receipt')) {
        const key = path.slice('receipt.'.length);
        if (!paths.includes(key)) continue;
        observed.add(key);
        const id = randomUUID();
        const replaced = replaceField(receipt, keys, id);
        if (!action.replayTargets(input, replaced).flatMap(targetValues).includes(id)) {
          failures.push(`${actionId} ${path} ignored the fresh receipt ID`);
        }
      }
    }
    for (const path of paths) {
      if (!observed.has(path)) failures.push(`${actionId} receipt.${path} needs a UUID-spelled sample`);
    }
  }
  expect(failures).toEqual([]);
});

it('samples every allowed input key for each action', () => {
  const missing: string[] = [];
  for (const actionId of registry.actionIds) {
    const [prefix = '', name] = actionId.split('.');
    const inputs = samples[prefix]?.filter(([sampleName]) => sampleName === name).map(([, input]) => input) ?? [];
    for (const key of registry.action(actionId)?.spec.inputKeys ?? []) {
      if (!inputs.some(input => Object.hasOwn(input, key))) missing.push(`${actionId} ${key}`);
    }
  }
  expect(missing, `${missing.length} input keys missing\n${missing.join('\n')}`).toEqual([]);
});

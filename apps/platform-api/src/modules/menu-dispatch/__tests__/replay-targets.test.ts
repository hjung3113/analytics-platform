import { globSync, statSync } from 'node:fs';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, it } from 'vitest';

import type { ReplayTarget } from '../types.js';

import { receiptOwners, receiptPaths } from './replay-receipt-paths.js';
import { replayTargetRegistry } from './replay-target-registry.js';
import { expectReceiptInventory, samples, uuidFields } from './replay-target-samples.js';

const compoundKinds = new Set(['eqv.revision', 'knowledge.importResolution', 'datasets.reviewLabel', 'lifecycle.projectMaterials', 'lifecycle.vfIssueRequest']);
const targetValues = ({ kind, id }: ReplayTarget) => uuidFields(compoundKinds.has(kind) ? JSON.parse(id) : id, 'target').map(field => field.id);

it.each(Object.entries(samples))('%s declares every sampled request and receipt target in order', (prefix, entries) => {
  const r = replayTargetRegistry();
  for (const [name, input, receipt, targets, nonTargets = {}] of entries) {
    const actionId = `${prefix}.${name}`;
    const action = r.action(actionId);
    expect(action, actionId).toBeDefined();
    const actual = action?.replayTargets(input, receipt) ?? [];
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
    expectReceiptInventory(prefix, name, { outcome: 'ok', data: receipt });
    for (const { path, id } of uuidFields(receipt, 'receipt')) {
      if (receiptPaths[actionId]?.targets?.includes(path.slice('receipt.'.length))) {
        expect(judged.has(id), `${actionId} ${path}`).toBe(true);
      }
    }
  }
});

it('requires a classification for a new receipt field even when the current value is a slug', () => {
  expect(() => expectReceiptInventory('eqv', 'saveDraft', {
    outcome: 'ok',
    data: { layoutId: 'layout-demo', newLayoutKey: 'layout-demo' },
  })).toThrow('eqv.saveDraft receipt.newLayoutKey');
});

it('exercises every ID-capable receipt classification with a UUID-spelled value', () => {
  for (const [prefix, entries] of Object.entries(samples)) {
    const pathsByAction = new Map<string, Set<string>>();
    for (const [name, , receipt] of entries) {
      const observed = pathsByAction.get(name) ?? new Set<string>();
      for (const { path } of uuidFields(receipt, 'receipt')) observed.add(path);
      pathsByAction.set(name, observed);
    }
    for (const [name, observed] of pathsByAction) {
      const action = `${prefix}.${name}`;
      const { targets = [], metadata = {}, fixed = [] } = receiptPaths[action] ?? {};
      for (const path of targets) {
        expect(Object.hasOwn(metadata, path), `${action} receipt.${path} has two classifications`).toBe(false);
      }
      for (const [path, reason] of Object.entries(metadata)) {
        expect(reason.trim(), `${action} receipt.${path}`).not.toBe('');
      }
      for (const path of [...targets, ...Object.keys(metadata)]) {
        expect(fixed, `${action} receipt.${path} has two classifications`).not.toContain(path);
        expect(observed, `${action} receipt.${path} needs a UUID-spelled sample`).toContain(`receipt.${path}`);
      }
    }
  }
});

it('registers a tested extractor for every action, pins exemptions and supplies every sampled judge', () => {
  const r = replayTargetRegistry();
  const covered = new Set(Object.entries(samples).flatMap(([prefix, entries]) => entries.map(([name]) => `${prefix}.${name}`)));
  expect(covered).toEqual(new Set(r.actionIds));
  expect(new Set(Object.keys(receiptPaths))).toEqual(new Set(r.actionIds));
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

it('assigns every registered action exactly one existing integration test file for HTTP receipt coverage', () => {
  const registered = new Set(replayTargetRegistry().actionIds);
  const packageRoot = fileURLToPath(new URL('../../../../', import.meta.url));
  const integrationFiles = new Set(globSync('src/**/*.integration.test.ts', { cwd: packageRoot })
    .filter(file => statSync(join(packageRoot, file)).isFile())
    .map(file => file.split(sep).join('/')));
  const ownerCounts = new Map<string, number>();

  for (const [action, file] of receiptOwners) {
    expect(registered.has(action), `${action} has an owner but is outside the registry`).toBe(true);
    expect(integrationFiles.has(file), `${action} owner ${file} must be an integration test file`).toBe(true);
    ownerCounts.set(action, (ownerCounts.get(action) ?? 0) + 1);
  }

  for (const action of registered) {
    expect(ownerCounts.get(action) ?? 0, `${action} must have exactly one HTTP receipt owner`).toBe(1);
  }
});

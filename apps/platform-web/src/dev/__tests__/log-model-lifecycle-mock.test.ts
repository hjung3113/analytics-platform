// @vitest-environment jsdom
import { resetCatalog } from '@ap/menu-log-knowledge/mock';
import { resetLifecycle } from '@ap/menu-log-models/mock';
import { createMockAdapter, getRole, setRole } from '@ap/mock-server';
import { expect, it } from 'vitest';
import { EQUIPMENT_AXES } from '../../equipmentAxes';
import { registry } from '../../menus';
import { MOCK_ACTIONS, MOCK_ENDPOINTS } from '../mock-assembly';

it('projects lifecycle fields from the selected project before cancellation and after replacement', async () => {
  const role = getRole();
  setRole('admin');
  try {
    const adapter = createMockAdapter({ registry, permissions: registry.permissions, equipmentAxes: EQUIPMENT_AXES, endpoints: MOCK_ENDPOINTS, actions: MOCK_ACTIONS, latency: 0 });
    const write = async <T = unknown>(action: string, input: Record<string, unknown>, expectedVersion?: string) => {
      const result = await adapter.menuAction({ action, input, context: {}, idempotencyKey: crypto.randomUUID(), expectedVersion });
      expect(result).toMatchObject({ outcome: 'ok' });
      return result.data as T;
    };
    const models = (q: string, includeClosedProjects: boolean) => adapter.menuQuery({
      endpoint: 'logLifecycle.models', context: {}, params: { q, includeClosedProjects },
    });
    const code = 'SYNTH-LIFECYCLE';
    const { id } = await write<{ id: string }>('logKnowledge.modelCreate', {
      code, name: 'Synthetic lifecycle model', vendorId: '00000001-0000-4000-8000-000000000001', processIds: [],
    });
    const start = () => write<{ projectId: string; version: string }>('logLifecycle.projectCreate', { modelId: id, kind: 'new', ownerActorId: 'admin' });
    const empty = { validation: 'none', pendingRequests: 0, gateDecision: null };
    const initial = await models(code, false);
    expect(initial).toMatchObject({ outcome: 'ok', data: { rows: [{ id, project: null, ...empty }] } });
    const { rows: [{ updatedAt }] } = initial.data as { rows: [{ updatedAt: string }] };
    const opened = await start();
    const sampleSet = { sourceOwner: 'synthetic-team', files: [{ fileRef: 'first.log', order: 1, sha256: 'a'.repeat(64) }] };
    const openRound = () => write<{ roundId: string; version: string }>('logLifecycle.roundOpen', { projectId: opened.projectId, sampleSet });
    const first = await openRound();
    await write('logLifecycle.requestCreate', { roundId: first.roundId, priority: 1, immediate: false });
    await write('logLifecycle.roundClose', { id: first.roundId }, first.version);
    const latest = await openRound();
    const gate = await write<{ gateDecisionId: string }>('logLifecycle.gateDecide', {
      roundId: latest.roundId, targetStage: 'kickoff', decision: 'rejected', reason: 'Synthetic review',
    }, opened.version);
    expect(gate.gateDecisionId).toBeTruthy();
    const oldFields = { updatedAt, validation: 'none', pendingRequests: 1, gateDecision: 'rejected' };
    const row = (fields: object) => ({ outcome: 'ok', data: { rows: [{ id, ...fields }] } });
    for (const mode of [false, true]) {
      expect.soft(await models(code, mode)).toMatchObject(row({
        ...oldFields, project: { projectId: opened.projectId, latestRound: { id: latest.roundId } },
      }));
    }
    const current = await adapter.menuQuery({ endpoint: 'logLifecycle.projectDetail', params: { projectId: opened.projectId }, context: {} });
    expect(current.outcome).toBe('ok');
    await write('logLifecycle.projectSetStage', { id: opened.projectId, toStage: 'cancelled', reason: 'Synthetic cancellation' },
      (current.data as { version: string }).version);
    expect.soft(await models(code, false)).toMatchObject(row({ ...empty, updatedAt, project: null }));
    expect.soft(await models(code, true)).toMatchObject(row({
      ...oldFields, project: { projectId: opened.projectId, stage: 'cancelled', latestRound: { id: latest.roundId } },
    }));
    const replacement = await start();
    for (const mode of [false, true]) {
      expect.soft(await models(code, mode)).toMatchObject(row({
        ...empty, updatedAt, project: { projectId: replacement.projectId, latestRound: null },
      }));
    }
    expect.soft(await models('CMP-120', true)).toMatchObject({
      outcome: 'ok', data: { rows: [{ validation: 'incomplete', pendingRequests: 0, gateDecision: null }] },
    });
  } finally {
    resetLifecycle();
    resetCatalog();
    setRole(role);
  }
});

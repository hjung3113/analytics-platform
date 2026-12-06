// @vitest-environment jsdom
import { emptyGlobal, projectContext } from '@ap/contracts';
import { createMockAdapter } from '@ap/mock-server';
import { expect, it } from 'vitest';
import { EQUIPMENT_AXES } from '../../equipmentAxes';
import { registry } from '../../menus';
import { MOCK_ENDPOINTS } from '../mock-assembly';

it('every log-cross defect queue mock row targets a seeded log-models mock Round and VF item (#3481)', async () => {
  const adapter = createMockAdapter({ equipmentAxes: EQUIPMENT_AXES, endpoints: MOCK_ENDPOINTS, registry, permissions: registry.permissions, latency: 0 });
  const read = (endpoint: string, params: Record<string, unknown>) => {
    const { spec } = MOCK_ENDPOINTS.find(entry => entry.spec.id === endpoint)!;
    return adapter.menuQuery({ endpoint, context: projectContext(spec, emptyGlobal), params });
  };
  type QueueRow = { roundId: string; projectId: string; requestId: string; attemptId: string; itemId: string };
  const queue = await read('logLifecycle.vfDefects', { limit: 100 });
  const { rows, reconfirm } = queue.data as { rows: QueueRow[]; reconfirm: { rows: QueueRow[] } };
  const all = [...rows, ...reconfirm.rows];
  expect(all.length).toBeGreaterThan(0);
  for (const row of all) {
    const round = await read('logLifecycle.roundDetail', { roundId: row.roundId });
    expect(round.data, `Round ${row.roundId} for ${row.itemId}`).toMatchObject({ id: row.roundId, projectId: row.projectId });
    const project = await read('logLifecycle.projectDetail', { projectId: row.projectId });
    expect(project.data, `Project ${row.projectId} for ${row.itemId}`).not.toBeNull();
    const item = await read('logLifecycle.vfReviewItems', { roundId: row.roundId, requestId: row.requestId, attemptId: row.attemptId, itemId: row.itemId });
    expect(JSON.stringify(item.data), `VF item ${row.itemId}`).toContain(row.itemId);
  }
}, 30_000);

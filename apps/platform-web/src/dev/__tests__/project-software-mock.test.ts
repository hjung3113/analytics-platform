// @vitest-environment jsdom
import { emptyGlobal, projectContext, type ActionResponse } from '@ap/contracts';
import type { HierarchyPage } from '@ap/contracts';
import { resetCatalog } from '@ap/menu-log-knowledge/mock';
import { ATTEMPT_ID, PROJECT_ID, REQUEST_ID, ROUND_ID, resetLifecycle } from '@ap/menu-log-models/mock';
import { createMockAdapter, getRole, setRole } from '@ap/mock-server';
import { expect, it } from 'vitest';
import { EQUIPMENT_AXES } from '../../equipmentAxes';
import { registry } from '../../menus';
import { MOCK_ACTIONS, MOCK_ENDPOINTS } from '../mock-assembly';

function softwareAssembly() {
  const adapter = createMockAdapter({ equipmentAxes: EQUIPMENT_AXES, endpoints: MOCK_ENDPOINTS, actions: MOCK_ACTIONS, registry, permissions: registry.permissions, latency: 0 });
  const read = (endpoint: string, params: Record<string, unknown>) => {
    const { spec } = MOCK_ENDPOINTS.find(entry => entry.spec.id === endpoint)!;
    return adapter.menuQuery({ endpoint, context: projectContext(spec, emptyGlobal), params });
  };
  return { adapter, read };
}

it.each(['create', 'update'] as const)('uses the catalog UUID spelling after project %s with an upper-case SW UUID', async operation => {
  const role = getRole();
  setRole('admin');
  resetLifecycle();
  try {
    const { adapter, read } = softwareAssembly();
    const models = await read('logLifecycle.models', { q: 'A-100' });
    const [model] = (models.data as { rows: { id: string; vendorId: string }[] }).rows;
    const versions = await read('logKnowledge.softwareVersions', {
      q: 'Major', filters: [{ id: 'modelId', op: 'in', value: [model!.id] }],
    });
    const [software] = (versions.data as { rows: { id: string }[] }).rows;
    const upperId = software!.id.toUpperCase();
    expect(upperId).not.toBe(software!.id);
    const created = await adapter.menuAction({ action: 'logLifecycle.projectCreate', context: {},
      input: { modelId: model!.id, softwareId: operation === 'create' ? upperId : null, ownerActorId: 'admin', kind: 'new' },
      idempotencyKey: crypto.randomUUID(),
    }) as ActionResponse<{ projectId: string; version: string }>;
    expect(created.outcome).toBe('ok');
    const projectId = created.data?.projectId;
    if (operation === 'update') {
      expect(await adapter.menuAction({ action: 'logLifecycle.projectUpdate', context: {},
        input: { id: projectId, softwareId: upperId }, expectedVersion: created.data?.version, idempotencyKey: crypto.randomUUID(),
      })).toMatchObject({ outcome: 'ok' });
    }
    expect(await read('logLifecycle.projectDetail', { projectId })).toMatchObject({
      outcome: 'ok', data: { softwareId: software!.id },
    });
    const parentId = `v/${model!.vendorId}/p/none/m/${model!.id}`;
    expect(await read('logLifecycle.hierarchy', { op: 'children', parentId })).toMatchObject({
      outcome: 'ok', data: { nodes: expect.arrayContaining([expect.objectContaining({ id: `${parentId}/s/${software!.id}` })]) },
    });
  } finally {
    resetLifecycle();
    setRole(role);
  }
});

it('lists exactly the catalog SW nodes at each model placement', async () => {
  const role = getRole();
  setRole('engineer');
  try {
    const { read } = softwareAssembly();
    const pageSize = 200;
    const models = await read('logLifecycle.models', { pageSize });
    expect(models.outcome).toBe('ok');
    const { rows, total } = models.data as { rows: { id: string; code: string; vendorId: string; processes: { id: string }[] }[]; total: number };
    expect(rows.some(model => model.code === 'A-100')).toBe(true);
    expect(rows).toHaveLength(total);
    for (const model of rows) {
      const versions = await read('logKnowledge.softwareVersions', {
        pageSize, filters: [{ id: 'modelId', op: 'in', value: [model.id] }],
      });
      expect(versions.outcome).toBe('ok');
      const catalog = versions.data as { rows: { id: string }[]; total: number };
      expect(catalog.rows).toHaveLength(catalog.total);
      const processIds = model.processes.length ? model.processes.map(process => process.id) : ['none'];
      for (const processId of processIds) {
        const parentId = `v/${model.vendorId}/p/${processId}/m/${model.id}`;
        const children = await read('logLifecycle.hierarchy', { op: 'children', parentId, limit: pageSize });
        expect(children.outcome).toBe('ok');
        const { nodes, nextCursor } = children.data as HierarchyPage;
        expect(nextCursor).toBeUndefined();
        expect(nodes.filter(node => node.kind === 'software').map(node => node.id).sort()).toEqual(
          catalog.rows.map(software => `${parentId}/s/${software.id}`).sort(),
        );
      }
    }
  } finally {
    setRole(role);
  }
});

it('targets the model list for SW nodes of A-100 without a development project', async () => {
  const role = getRole();
  setRole('engineer');
  resetLifecycle();
  try {
    const { read } = softwareAssembly();
    const models = await read('logLifecycle.models', { q: 'A-100' });
    expect(models).toMatchObject({ outcome: 'ok', data: { rows: [{ code: 'A-100', project: null }] } });
    const [model] = (models.data as { rows: { id: string; vendorId: string }[] }).rows;
    const parentId = `v/${model!.vendorId}/p/none/m/${model!.id}`;
    const children = await read('logLifecycle.hierarchy', { op: 'children', parentId });
    expect(children.outcome).toBe('ok');
    const { nodes } = children.data as HierarchyPage;
    const software = nodes.filter(node => node.kind === 'software');
    expect(software.length).toBeGreaterThan(0);
    for (const node of software) {
      expect(node.target).toEqual({
        menuId: 'log-models', page: { vendorId: model!.vendorId, processId: 'none', modelId: model!.id },
      });
    }
  } finally {
    setRole(role);
  }
});

it('provides named catalog SW versions for a model where a development project can be created', async () => {
  const role = getRole();
  setRole('engineer');
  try {
    const adapter = createMockAdapter({ equipmentAxes: EQUIPMENT_AXES, endpoints: MOCK_ENDPOINTS, registry, permissions: registry.permissions, latency: 0 });
    const read = (endpoint: string, params: Record<string, unknown>) => {
      const { spec } = MOCK_ENDPOINTS.find(entry => entry.spec.id === endpoint)!;
      return adapter.menuQuery({ endpoint, context: projectContext(spec, emptyGlobal), params });
    };
    const models = await read('logLifecycle.models', { q: 'A-100', page: 0, pageSize: 25 });
    expect(models.outcome).toBe('ok');
    const { rows } = models.data as { rows: { id: string; code: string; project: unknown }[] };
    const model = rows.find(row => row.code === 'A-100');
    expect(model).toMatchObject({ project: null });
    const versions = (q: string) => read('logKnowledge.softwareVersions', {
      q, page: 0, pageSize: 200, sorting: [{ id: 'versionLabel', desc: false }],
      filters: [{ id: 'modelId', op: 'in', value: [model!.id] }],
    });
    const byVersion = await versions('v');
    expect(byVersion.outcome).toBe('ok');
    const matches = (byVersion.data as { rows: { modelId: string; versionLabel: string }[] }).rows;
    expect(matches.every(row => row.modelId === model!.id)).toBe(true);
    expect(matches.map(row => row.versionLabel)).toEqual(expect.arrayContaining(['v1.0', 'v2.0']));
    expect(await versions('Major')).toMatchObject({
      outcome: 'ok', data: { total: 1, rows: [{ modelId: model!.id, name: 'Major', versionLabel: 'v2.0' }] },
    });
    expect(await versions('no-match')).toMatchObject({ outcome: 'ok', data: { total: 0, rows: [] } });
  } finally {
    setRole(role);
  }
});

it.each(['children', 'search', 'ancestors'] as const)('reads A-100 catalog software in hierarchy %s', async op => {
  const role = getRole();
  setRole('engineer');
  try {
    const adapter = createMockAdapter({ equipmentAxes: EQUIPMENT_AXES, endpoints: MOCK_ENDPOINTS, registry, permissions: registry.permissions, latency: 0 });
    const read = (endpoint: string, params: Record<string, unknown>) => {
      const { spec } = MOCK_ENDPOINTS.find(entry => entry.spec.id === endpoint)!;
      return adapter.menuQuery({ endpoint, context: projectContext(spec, emptyGlobal), params });
    };
    const models = await read('logLifecycle.models', { q: 'A-100' });
    expect(models).toMatchObject({ outcome: 'ok', data: { rows: [{ code: 'A-100' }] } });
    const [model] = (models.data as { rows: { id: string; vendorId: string }[] }).rows;
    const versions = await read('logKnowledge.softwareVersions', {
      filters: [{ id: 'modelId', op: 'in', value: [model!.id] }],
    });
    expect(versions.outcome).toBe('ok');
    const { rows } = versions.data as { rows: { id: string; versionLabel: string }[] };
    expect(rows.map(row => row.versionLabel)).toEqual(expect.arrayContaining(['v1.0', 'v2.0']));
    const vendor = `v/${model!.vendorId}`;
    const process = `${vendor}/p/none`;
    const modelPath = `${process}/m/${model!.id}`;
    const leaf = ({ id, versionLabel }: typeof rows[number]) => ({
      id: `${modelPath}/s/${id}`, parentId: modelPath, kind: 'software', label: versionLabel, hasChildren: false,
    });
    const hierarchy = (params: Record<string, unknown>) => read('logLifecycle.hierarchy', { op, ...params });
    switch (op) {
      case 'children':
        expect(await hierarchy({ parentId: process })).toMatchObject({
          outcome: 'ok', data: { nodes: [{ id: modelPath, hasChildren: true }] },
        });
        expect(await hierarchy({ parentId: modelPath })).toMatchObject({
          outcome: 'ok', data: { nodes: expect.arrayContaining(rows.map(row => expect.objectContaining(leaf(row)))) },
        });
        break;
      case 'search': {
        const major = rows.find(row => row.versionLabel === 'v2.0')!;
        expect(await hierarchy({ query: 'v2.0' })).toMatchObject({
          outcome: 'ok', data: { nodes: [leaf(major)] },
        });
        break;
      }
      case 'ancestors': {
        const major = rows.find(row => row.versionLabel === 'v2.0')!;
        expect(await hierarchy({ nodeId: leaf(major).id })).toMatchObject({
          outcome: 'ok', data: [{ id: vendor }, { id: process }, { id: modelPath }],
        });
        break;
      }
    }
  } finally {
    setRole(role);
  }
});

it('reads the current catalog version label for the same A-100 project software id', async () => {
  const role = getRole();
  setRole('admin');
  try {
    const adapter = createMockAdapter({ equipmentAxes: EQUIPMENT_AXES, endpoints: MOCK_ENDPOINTS, actions: MOCK_ACTIONS, registry, permissions: registry.permissions, latency: 0 });
    const read = (endpoint: string, params: Record<string, unknown>) => {
      const { spec } = MOCK_ENDPOINTS.find(entry => entry.spec.id === endpoint)!;
      return adapter.menuQuery({ endpoint, context: projectContext(spec, emptyGlobal), params });
    };
    const models = await read('logLifecycle.models', { q: 'A-100', page: 0, pageSize: 25 });
    const { rows } = models.data as { rows: { id: string; code: string }[] };
    const model = rows.find(row => row.code === 'A-100')!;
    const versions = await read('logKnowledge.softwareVersions', {
      q: 'Major', page: 0, pageSize: 25, filters: [{ id: 'modelId', op: 'in', value: [model.id] }],
    });
    const [software] = (versions.data as { rows: { id: string; version: string; name: string }[] }).rows;
    const created = await adapter.menuAction({ action: 'logLifecycle.projectCreate', context: {},
      input: { modelId: model.id, softwareId: software!.id, ownerActorId: 'admin', kind: 'new' }, idempotencyKey: crypto.randomUUID(),
    }) as ActionResponse<{ projectId: string }>;
    expect(created.outcome).toBe('ok');
    const detail = () => read('logLifecycle.projectDetail', { projectId: created.data?.projectId });
    expect(await detail()).toMatchObject({ outcome: 'ok', data: { softwareId: software!.id, softwareLabel: 'v2.0' } });

    const renamed = await adapter.menuAction({ action: 'logKnowledge.softwareUpdate', context: {},
      input: { id: software!.id, versionLabel: 'v2.0-p1', name: software!.name }, expectedVersion: software!.version, idempotencyKey: crypto.randomUUID(),
    });
    expect(renamed.outcome).toBe('ok');
    expect(await detail()).toMatchObject({ outcome: 'ok', data: { softwareId: software!.id, softwareLabel: 'v2.0-p1' } });
  } finally {
    resetCatalog();
    resetLifecycle();
    setRole(role);
  }
});

it.each(['selected', 'cleared', 'updated', 'foreign'] as const)('keeps the A-100 project software consistent when %s', async selection => {
  const role = getRole();
  setRole('engineer');
  resetLifecycle();
  try {
    const adapter = createMockAdapter({ equipmentAxes: EQUIPMENT_AXES, endpoints: MOCK_ENDPOINTS, actions: MOCK_ACTIONS, registry, permissions: registry.permissions, latency: 0 });
    const read = (endpoint: string, params: Record<string, unknown>) => {
      const { spec } = MOCK_ENDPOINTS.find(entry => entry.spec.id === endpoint)!;
      return adapter.menuQuery({ endpoint, context: projectContext(spec, emptyGlobal), params });
    };
    const models = await read('logLifecycle.models', { q: 'A-100', page: 0, pageSize: 25 });
    const { rows } = models.data as { rows: { id: string; code: string }[] };
    const model = rows.find(row => row.code === 'A-100')!;
    const versions = await read('logKnowledge.softwareVersions', {
      q: 'Major', page: 0, pageSize: 25, filters: [{ id: 'modelId', op: 'in', value: [model.id] }],
    });
    const [major] = (versions.data as { rows: { id: string }[] }).rows;
    expect(major).toBeDefined();
    let softwareId = selection === 'selected' || selection === 'updated' ? major!.id : null;
    if (selection === 'foreign') {
      const catalog = await read('logKnowledge.models', { q: 'A-200', page: 0, pageSize: 25 });
      const [other] = (catalog.data as { rows: { id: string }[] }).rows;
      const foreign = await read('logKnowledge.softwareVersions', {
        q: 'v1.0', page: 0, pageSize: 25, filters: [{ id: 'modelId', op: 'in', value: [other!.id] }],
      });
      softwareId = (foreign.data as { rows: { id: string }[] }).rows[0]!.id;
    }
    const created = await adapter.menuAction({ action: 'logLifecycle.projectCreate', context: {},
      input: { modelId: model.id, softwareId, ownerActorId: 'admin', kind: 'new' }, idempotencyKey: crypto.randomUUID(),
    }) as ActionResponse<{ projectId: string; version: string }>;
    if (selection === 'foreign') {
      expect(created).toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['softwareId'], code: 'not_found' }] });
      return;
    }
    expect(created.outcome).toBe('ok');
    const projectId = created.data?.projectId;
    if (selection === 'updated') {
      const updated = await adapter.menuAction({ action: 'logLifecycle.projectUpdate', context: {},
        input: { id: projectId, softwareId: null }, expectedVersion: created.data?.version, idempotencyKey: crypto.randomUUID(),
      });
      expect(updated.outcome).toBe('ok');
      softwareId = null;
    }
    expect(await read('logLifecycle.projectDetail', { projectId })).toMatchObject({
      outcome: 'ok', data: { modelId: model.id, softwareId, softwareLabel: selection === 'selected' ? 'v2.0' : null },
    });
  } finally {
    resetLifecycle();
    setRole(role);
  }
});

it('reads verification request software from the Round owner and the current catalog label', async () => {
  const role = getRole();
  setRole('admin');
  resetLifecycle();
  resetCatalog();
  try {
    const adapter = createMockAdapter({ equipmentAxes: EQUIPMENT_AXES, endpoints: MOCK_ENDPOINTS, actions: MOCK_ACTIONS, registry, permissions: registry.permissions, latency: 0 });
    const read = (endpoint: string, params: Record<string, unknown>) => {
      const { spec } = MOCK_ENDPOINTS.find(entry => entry.spec.id === endpoint)!;
      return adapter.menuQuery({ endpoint, context: projectContext(spec, emptyGlobal), params });
    };
    const write = <T,>(action: string, input: Record<string, unknown>, expectedVersion?: string) =>
      adapter.menuAction({ action, input, context: {}, expectedVersion, idempotencyKey: crypto.randomUUID() }) as Promise<ActionResponse<T>>;
    const models = await read('logLifecycle.models', { q: 'A-100' });
    const [model] = (models.data as { rows: { id: string }[] }).rows;
    const versions = await read('logKnowledge.softwareVersions', {
      q: 'Major', filters: [{ id: 'modelId', op: 'in', value: [model!.id] }],
    });
    const [software] = (versions.data as { rows: { id: string; version: string; name: string }[] }).rows;
    const created = await write<{ projectId: string; version: string }>('logLifecycle.projectCreate', {
      modelId: model!.id, softwareId: software!.id, ownerActorId: 'admin', kind: 'new',
    });
    expect(created.outcome).toBe('ok');
    const projectId = created.data?.projectId;
    const opened = await write<{ roundId: string }>('logLifecycle.roundOpen', {
      projectId, sampleSet: { sourceOwner: 'synthetic', files: [] },
    });
    expect(opened.outcome).toBe('ok');
    const roundId = opened.data?.roundId;
    expect((await write('logLifecycle.projectUpdate', { id: projectId, softwareId: null }, created.data?.version)).outcome).toBe('ok');
    const requested = await write<{ requestId: string }>('logLifecycle.requestCreate', { roundId, priority: 1, immediate: false });
    expect(requested.outcome).toBe('ok');
    const requestId = requested.data?.requestId;
    const expectRequestLabel = async (softwareLabel: string) => {
      const row = { id: requestId, modelCode: 'A-100', softwareLabel };
      expect(await read('logLifecycle.requests', { roundId })).toMatchObject({ outcome: 'ok', data: { rows: [row] } });
      expect(await read('logLifecycle.requestDetail', { requestId })).toMatchObject({ outcome: 'ok', data: row });
    };
    await expectRequestLabel('v2.0');
    expect((await write('logKnowledge.softwareUpdate', {
      id: software!.id, versionLabel: 'v2.0-p1', name: software!.name,
    }, software!.version)).outcome).toBe('ok');
    await expectRequestLabel('v2.0-p1');
  } finally {
    resetCatalog();
    resetLifecycle();
    setRole(role);
  }
});

it('uses the same live catalog SW label for the linked lifecycle fixtures', async () => {
  const role = getRole();
  setRole('admin');
  resetCatalog();
  try {
    const adapter = createMockAdapter({ equipmentAxes: EQUIPMENT_AXES, endpoints: MOCK_ENDPOINTS, actions: MOCK_ACTIONS, registry, permissions: registry.permissions, latency: 0 });
    const read = (endpoint: string, params: Record<string, unknown>) => {
      const { spec } = MOCK_ENDPOINTS.find(entry => entry.spec.id === endpoint)!;
      return adapter.menuQuery({ endpoint, context: projectContext(spec, emptyGlobal), params });
    };
    const versions = await read('logKnowledge.softwareVersions', { q: '3.2.1' });
    const [software] = (versions.data as { rows: { id: string; version: string; name: string }[] }).rows;
    expect(software).toBeDefined();
    const renamed = await adapter.menuAction({ action: 'logKnowledge.softwareUpdate', context: {},
      input: { id: software!.id, name: software!.name, versionLabel: '3.2.1-p1' }, expectedVersion: software!.version, idempotencyKey: crypto.randomUUID(),
    });
    expect(renamed.outcome).toBe('ok');

    const softwareLabel = '3.2.1-p1';
    const row = expect.objectContaining({ requestId: REQUEST_ID, softwareLabel });
    expect(await read('logLifecycle.projectDetail', { projectId: PROJECT_ID })).toMatchObject({ outcome: 'ok', data: { softwareLabel } });
    expect(await read('logLifecycle.hierarchy', { op: 'search', query: softwareLabel })).toMatchObject({
      outcome: 'ok', data: { nodes: expect.arrayContaining([expect.objectContaining({ kind: 'software', label: softwareLabel })]) },
    });
    expect(await read('logLifecycle.vfReviewItems', { roundId: ROUND_ID, requestId: REQUEST_ID, attemptId: ATTEMPT_ID })).toMatchObject({
      outcome: 'ok', data: { rows: expect.arrayContaining([row]) },
    });
    expect(await read('logLifecycle.vfMyQueue', { limit: 100 })).toMatchObject({
      outcome: 'ok', data: { rows: expect.arrayContaining([row]) },
    });
    expect(await read('logLifecycle.vfDefects', { limit: 100 })).toMatchObject({
      outcome: 'ok', data: { rows: expect.arrayContaining([row]), reconfirm: { rows: expect.arrayContaining([row]) } },
    });
  } finally {
    resetCatalog();
    setRole(role);
  }
});

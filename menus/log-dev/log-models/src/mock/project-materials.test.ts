import { KERNEL_PERMISSIONS } from '@ap/contracts';
import { FOLLOWUP_REQUEST, GATE_DECIDE, ISSUE_CONTRIBUTE, ISSUE_LINK, ISSUE_TRIAGE, ITEM_DECIDE, PROJECT_MANAGE, ROUND_MANAGE } from '../endpoints';
import { createMockAdapter, getRole, setRole } from '@ap/mock-server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PROJECT_ID, logLifecycleMock, logModelsActionsMock, resetLifecycle } from './index';

const previous = getRole();
beforeEach(() => { resetLifecycle(); setRole('admin'); });
afterEach(() => setRole(previous));

describe('project materials mock parity', () => {
  it('lists, links and archives documents with the same upload ownership and permission refusals', async () => {
    type Menu = Parameters<typeof createMockAdapter>[0]['registry']['menus'][number];
    const menus = ['log-models', 'log-validation-requests', 'log-model-round']
      .map(id => ({ id, permission: 'platform:view', requiresScope: false }) as unknown as Menu);
    const adapter = createMockAdapter({
      endpoints: logLifecycleMock, actions: logModelsActionsMock, latency: 0,
      registry: { menus },
      permissions: [...KERNEL_PERMISSIONS, PROJECT_MANAGE, ROUND_MANAGE, GATE_DECIDE, ISSUE_CONTRIBUTE, ISSUE_LINK, ISSUE_TRIAGE, ITEM_DECIDE, FOLLOWUP_REQUEST],
    });
    const act = (action: string, input: Record<string, unknown>) => adapter.menuAction({
      action: `logLifecycle.${action}`, input, context: {}, idempotencyKey: crypto.randomUUID(),
    });
    const list = (projectId = PROJECT_ID) =>
      adapter.menuQuery({ endpoint: 'logLifecycle.projectMaterials', params: { projectId }, context: {} });
    const upload = await adapter.uploadFile!({
      file: new Blob(['specification'], { type: 'text/plain' }), name: 'spec.txt', idempotencyKey: crypto.randomUUID(),
    });
    expect(upload.outcome).toBe('ok');
    const attachmentId = upload.data!.id;
    const attach = () => act('projectMaterialAttach', { projectId: PROJECT_ID, attachmentIds: [attachmentId] });
    const remove = (reason: unknown) => act('projectMaterialDelete', { projectId: PROJECT_ID, attachmentId, reason });

    expect(await list()).toMatchObject({ outcome: 'ok', data: { rows: [] } });
    expect(await list(crypto.randomUUID())).toMatchObject({ outcome: 'ok', data: null });
    setRole('viewer');
    expect(await attach()).toMatchObject({ outcome: 'forbidden' });
    setRole('engineer');
    expect(await attach()).toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['attachmentIds', '0'], code: 'invalid' }] });
    setRole('admin');
    const dataFile = await adapter.uploadFile!({
      file: new Blob(['time,value\na,1\n'], { type: 'text/csv' }), name: 'data.csv', profile: 'data-file',
      idempotencyKey: crypto.randomUUID(),
    });
    expect(dataFile.outcome).toBe('ok');
    expect(await act('projectMaterialAttach', { projectId: PROJECT_ID, attachmentIds: [attachmentId, dataFile.data!.id] }))
      .toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['attachmentIds', '1'], code: 'invalid' }] });
    expect(await list()).toMatchObject({ outcome: 'ok', data: { rows: [] } });
    expect(await attach()).toMatchObject({ outcome: 'ok', data: { attachmentIds: [attachmentId] } });
    setRole('viewer');
    expect(await list()).toMatchObject({ outcome: 'ok', data: { rows: [{ id: attachmentId, name: 'spec.txt' }] } });
    expect(await remove('Replaced')).toMatchObject({ outcome: 'forbidden' });
    setRole('admin');
    expect(await remove(123)).toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['reason'], code: 'malformed' }] });
    expect(await remove('  ')).toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['reason'], code: 'required' }] });
    expect(await remove('Replaced')).toMatchObject({ outcome: 'ok', data: { attachmentId } });
    expect(await list()).toMatchObject({ outcome: 'ok', data: { rows: [] } });
    expect(await attach()).toMatchObject({ outcome: 'invalid' });
  });
});

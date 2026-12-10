import { KERNEL_PERMISSIONS } from '@ap/contracts';
import { FOLLOWUP_REQUEST, GATE_DECIDE, ISSUE_CONTRIBUTE, ISSUE_LINK, ISSUE_TRIAGE, ITEM_DECIDE, PROJECT_MANAGE, ROUND_MANAGE } from '../../endpoints';
import { createMockAdapter, getRole, setRole } from '@ap/mock-server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PROJECT_ID, logLifecycleMock, logModelsActionsMock, resetLifecycle, stageLifecycleFixture } from '../index';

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

function materialClient() {
  type Menu = Parameters<typeof createMockAdapter>[0]['registry']['menus'][number];
  const adapter = createMockAdapter({
    endpoints: logLifecycleMock, actions: logModelsActionsMock, latency: 0,
    registry: { menus: ['log-models', 'log-validation-requests', 'log-model-round']
      .map(id => ({ id, permission: 'platform:view', requiresScope: false }) as unknown as Menu) },
    permissions: [...KERNEL_PERMISSIONS, PROJECT_MANAGE, ROUND_MANAGE, GATE_DECIDE, ISSUE_CONTRIBUTE, ISSUE_LINK, ISSUE_TRIAGE, ITEM_DECIDE, FOLLOWUP_REQUEST],
  });
  return {
    async upload() {
      const answer = await adapter.uploadFile!({
        file: new Blob(['specification'], { type: 'text/plain' }), name: 'spec.txt', idempotencyKey: crypto.randomUUID(),
      });
      expect(answer.outcome).toBe('ok');
      return answer.data!.id;
    },
    act: (action: string, input: Record<string, unknown>) => adapter.menuAction({
      action: `logLifecycle.${action}`, input, context: {}, idempotencyKey: crypto.randomUUID(),
    }),
    list: (projectId: string) =>
      adapter.menuQuery({ endpoint: 'logLifecycle.projectMaterials', params: { projectId }, context: {} }),
  };
}

it('rejects a sparse attach batch and leaves every staged upload available to retry', async () => {
  const { act, list, upload } = materialClient();
  const first = await upload();
  const second = await upload();
  const attachmentIds = [first];
  attachmentIds.length += 1;
  attachmentIds.push(second);

  expect.soft(await act('projectMaterialAttach', { projectId: PROJECT_ID, attachmentIds }))
    .toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['attachmentIds', '1'], code: 'required' }] });
  expect.soft(await list(PROJECT_ID)).toMatchObject({ outcome: 'ok', data: { rows: [] } });
  expect(await act('projectMaterialAttach', { projectId: PROJECT_ID, attachmentIds: [first, second] }))
    .toMatchObject({ outcome: 'ok', data: { attachmentIds: [first, second] } });
});

it('hides a restricted project and refuses writes even for an administrator without object access', async () => {
  const { projectId } = stageLifecycleFixture({ noOpenRound: true, materialReaders: ['engineer'] });
  const { act, list, upload } = materialClient();
  setRole('engineer');
  const attachmentId = await upload();
  expect(await act('projectMaterialAttach', { projectId, attachmentIds: [attachmentId] })).toMatchObject({ outcome: 'ok' });
  expect(await list(projectId)).toMatchObject({ outcome: 'ok', data: { rows: [{ id: attachmentId }] } });

  setRole('admin');
  const ownUpload = await upload();
  expect.soft(await list(projectId)).toMatchObject({ outcome: 'ok', data: null });
  expect.soft(await act('projectMaterialAttach', { projectId, attachmentIds: [ownUpload] }))
    .toMatchObject({ outcome: 'not_found' });
  expect.soft(await act('projectMaterialDelete', { projectId, attachmentId, reason: 'Replaced' }))
    .toMatchObject({ outcome: 'not_found' });
  expect.soft(await act('projectMaterialAttach', { projectId: PROJECT_ID, attachmentIds: [ownUpload] }))
    .toMatchObject({ outcome: 'ok' });

  setRole('engineer');
  expect(await list(projectId)).toMatchObject({ outcome: 'ok', data: { rows: [{ id: attachmentId }] } });
});

it.each(['token: expiry', 'to\u0001ken: expiry', 'Bearer\rABCDEFGHIJKLMNOPQRST'])('refuses a secret in a deletion reason and keeps the material (%j)', async (reason) => {
  const { act, list, upload } = materialClient();
  const attachmentId = await upload();
  expect(await act('projectMaterialAttach', { projectId: PROJECT_ID, attachmentIds: [attachmentId] })).toMatchObject({ outcome: 'ok' });
  expect.soft(await act('projectMaterialDelete', { projectId: PROJECT_ID, attachmentId, reason }))
    .toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['reason'], code: 'secret_detected' }] });
  expect(await list(PROJECT_ID)).toMatchObject({ outcome: 'ok', data: { rows: [{ id: attachmentId }] } });
});

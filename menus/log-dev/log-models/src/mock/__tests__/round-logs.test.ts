import { gzipSync } from 'node:zlib';
import { KERNEL_PERMISSIONS } from '@ap/contracts';
import { createMockAdapter, getRole, setRole } from '@ap/mock-server';
import { afterEach, expect, it } from 'vitest';
import { ROUND_MANAGE } from '../../endpoints';
import { logLifecycleMock, logModelsActionsMock, resetLifecycle, stageLifecycleFixture } from '../index';

const previous = getRole();
afterEach(() => { resetLifecycle(); setRole(previous); });

it('inspects only staged uploads and opens each Round with its own files', async () => {
  resetLifecycle();
  setRole('admin');
  const { projectId } = stageLifecycleFixture({ noOpenRound: true });
  type Menu = Parameters<typeof createMockAdapter>[0]['registry']['menus'][number];
  const adapter = createMockAdapter({
    endpoints: logLifecycleMock.filter(item => item.spec.menuId === 'log-models'),
    actions: logModelsActionsMock.filter(item => ['logLifecycle.roundOpen', 'logLifecycle.roundClose'].includes(item.spec.id)), latency: 0,
    registry: { menus: [{ id: 'log-models', permission: 'platform:view', requiresScope: false } as unknown as Menu] },
    permissions: [...KERNEL_PERMISSIONS, ROUND_MANAGE],
  });
  const act = (action: string, input: Record<string, unknown>, expectedVersion?: string) => adapter.menuAction({
    action: `logLifecycle.${action}`, input, context: {}, idempotencyKey: crypto.randomUUID(),
    ...(expectedVersion === undefined ? {} : { expectedVersion }),
  });
  const query = (name: string, params: Record<string, unknown>) =>
    adapter.menuQuery({ endpoint: `logLifecycle.${name}`, params, context: {} });
  const upload = async (name: string) => {
    const answer = await adapter.uploadFile!({
      file: new Blob([new Uint8Array(gzipSync('one\ntwo\n'))]), name,
      profile: 'log-archive', idempotencyKey: crypto.randomUUID(),
    });
    expect(answer.outcome).toBe('ok');
    return answer.data!.id;
  };
  const open = (attachmentIds: string[]) => act('roundOpen', { projectId, logUploads: { attachmentIds } });
  const first = await upload('first.gz');
  expect(await query('roundLogInspect', { attachmentIds: [first] })).toMatchObject({
    outcome: 'ok', data: { rows: [{ attachmentId: first, entries: [{ entryName: 'first.gz', lineCount: 2 }] }] },
  });
  setRole('engineer');
  expect(await open([first])).toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['logUploads', 'attachmentIds', '0'], code: 'forbidden' }] });
  setRole('admin');
  const opened = await open([first]);
  expect(opened).toMatchObject({ outcome: 'ok', data: { seq: 1 } });
  const firstRound = opened.data as { roundId: string; version: string };
  expect(await act('roundClose', { id: firstRound.roundId }, firstRound.version)).toMatchObject({ outcome: 'ok' });
  expect(await open([first])).toMatchObject({ outcome: 'invalid', fieldErrors: [{ code: 'not_unlinked' }] });
  const second = await upload('second.gz');
  const next = await open([second]);
  expect(next).toMatchObject({ outcome: 'ok', data: { seq: 2 } });
  expect(await query('roundDetail', { roundId: (next.data as { roundId: string }).roundId })).toMatchObject({
    data: { sampleSet: { sourceOwner: 'platform-attachment', files: [{ fileRef: `${second}#second.gz`, order: 1 }] } },
  });
});

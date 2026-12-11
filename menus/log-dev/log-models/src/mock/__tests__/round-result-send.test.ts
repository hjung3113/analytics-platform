import { KERNEL_PERMISSIONS, randomUuidV4 } from '@ap/contracts';
import { createMockAdapter, getRole, setRole } from '@ap/mock-server';
import { afterEach, expect, it } from 'vitest';
import { ROUND_MANAGE } from '../../endpoints';
import { logLifecycleMock, logModelsActionsMock, resetLifecycle, stageLifecycleFixture } from '../index';

const previous = getRole();
afterEach(() => { resetLifecycle(); setRole(previous); });

it.each([
  { visibility: 'hidden', roundOwnerReaders: ['admin'], outcome: 'not_found' },
  { visibility: 'visible', roundOwnerReaders: ['admin', 'viewer'], outcome: 'forbidden' },
] as const)('answers $outcome when a viewer without the write right sends a $visibility Round', async ({ roundOwnerReaders, outcome }) => {
  resetLifecycle();
  const { roundId } = stageLifecycleFixture({ roundOwnerReaders });
  type Menu = Parameters<typeof createMockAdapter>[0]['registry']['menus'][number];
  const adapter = createMockAdapter({
    endpoints: logLifecycleMock.filter(({ spec }) => spec.menuId === 'log-models'),
    actions: logModelsActionsMock.filter(({ spec }) => spec.id === 'logLifecycle.roundResultSend'),
    latency: 0,
    registry: { menus: [{ id: 'log-models', permission: 'platform:view', requiresScope: false } as unknown as Menu] },
    permissions: [...KERNEL_PERMISSIONS, ROUND_MANAGE],
  });
  setRole('viewer');
  expect(await adapter.menuAction({
    action: 'logLifecycle.roundResultSend', input: { roundId, recipient: 'Equipment team' }, context: {}, idempotencyKey: randomUuidV4(),
  })).toMatchObject({ outcome, data: null, replayed: false });
});

it('records and reads the latest result send with a replay-safe receipt', async () => {
  resetLifecycle();
  setRole('admin');
  const { projectId, roundId } = stageLifecycleFixture();
  type Menu = Parameters<typeof createMockAdapter>[0]['registry']['menus'][number];
  const adapter = createMockAdapter({
    endpoints: logLifecycleMock.filter(({ spec }) => spec.menuId === 'log-models'),
    actions: logModelsActionsMock.filter(({ spec }) => spec.id === 'logLifecycle.roundResultSend'),
    latency: 0,
    registry: { menus: [{ id: 'log-models', permission: 'platform:view', requiresScope: false } as unknown as Menu] },
    permissions: [...KERNEL_PERMISSIONS, ROUND_MANAGE],
  });
  const workspace = () => adapter.menuQuery({ endpoint: 'logLifecycle.roundWorkspace', context: {}, params: { projectId } });
  const send = (recipient: string, idempotencyKey = randomUuidV4()) => adapter.menuAction({
    action: 'logLifecycle.roundResultSend', input: { roundId, recipient }, context: {}, idempotencyKey,
  });
  expect(await workspace()).toMatchObject({ data: { rounds: [{ id: roundId, resultSent: null }] } });
  const key = randomUuidV4();
  const first = await send(' First team ', key);
  expect(first).toMatchObject({ outcome: 'ok', data: { roundId, eventId: expect.any(String) }, replayed: false });
  expect(await send(' First team ', key)).toMatchObject({ outcome: 'ok', data: first.data, replayed: true });
  expect(await workspace()).toMatchObject({ data: { rounds: [{ resultSent: { recipient: 'First team' } }] } });
  const second = await send('Second team');
  expect(second).toMatchObject({ outcome: 'ok', data: { roundId, eventId: expect.any(String) } });
  expect(second.data).not.toEqual(first.data);
  expect(await workspace()).toMatchObject({ data: { rounds: [{
    resultSent: { at: expect.any(String), actorId: 'admin', recipient: 'Second team' },
  }] } });
  expect(await send('team\nname')).toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['recipient'], code: 'malformed' }] });
});

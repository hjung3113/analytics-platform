// #4873 — a write that changes who holds what makes the Site·process candidates of every right stale.
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { expect, it, vi } from 'vitest';
import { permissionScopeCandidatesKey } from '../../../../lib/api/permission-scope-candidates';
import { type HostSeam, HostSeamProvider } from '../../../../lib/host/host-seam';
import { approveWorkspaceAdmin } from '../../../../test/workspace-admin';
import { useDecidePermissionRequest } from '../useDecidePermissionRequest';
import { useDirectPermissionGrant, useDirectPermissionGrantBatch } from '../useDirectPermissionGrant';
import { useRevokePermission } from '../useRevokePermission';

vi.mock('../../../../lib/api/permission-admin', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/permission-admin')>()),
  createDirectPermissionGrant: vi.fn(async () => ({ id: 'g1' })),
  createDirectPermissionGrantBatch: vi.fn(async () => ({ items: [{ id: 'g1' }] })),
  decidePermissionRequest: vi.fn(async () => ({ id: 'r1', revision: 2, status: 'approved' })),
  revokePermission: vi.fn(async () => ({})),
}));

const ACTOR = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const body = { actor_id: ACTOR, capability: 'ext.sample.edit' as const, reason: 'needed' };
const idempotencyKey = 'key';
const seam: HostSeam = { canLink: () => false, Link: () => null, notifyError: vi.fn(), notifySuccess: vi.fn(), notify: () => 'n', dismiss: vi.fn() };

const writes: [string, () => () => Promise<unknown>][] = [
  ['a direct grant', () => { const { mutateAsync } = useDirectPermissionGrant(vi.fn()); return () => mutateAsync({ body, idempotencyKey }); }],
  ['a batch grant', () => { const { mutateAsync } = useDirectPermissionGrantBatch(vi.fn()); return () => mutateAsync({ body: { actor_id: ACTOR, items: [{ capability: 'ext.sample.edit' }], reason: 'needed' }, idempotencyKey }); }],
  ['a single decision', () => { const { mutateAsync } = useDecidePermissionRequest(); return () => mutateAsync({ id: 'r1', expectedRevision: 1, action: 'approve', reason: 'ok', idempotencyKey }); }],
  ['a revoke', () => { const { mutateAsync } = useRevokePermission(); return () => mutateAsync({ kind: 'grants', id: 'g1', reason: 'done', idempotencyKey }); }],
];

it.each(writes)('makes the candidates of every right stale after %s', async (_name, useWrite) => {
  const client = new QueryClient();
  approveWorkspaceAdmin(client);
  const keys = ['scope.read', 'ext.sample.edit'].map(capability => [...permissionScopeCandidatesKey, capability]);
  for (const key of keys) client.setQueryData<unknown[]>(key, []);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}><HostSeamProvider value={seam}>{children}</HostSeamProvider></QueryClientProvider>
  );
  const { result } = renderHook(useWrite, { wrapper });
  await act(async () => { await result.current(); });
  expect(keys.map(key => client.getQueryState(key)?.isInvalidated)).toEqual([true, true]);
});

// A revoke may wait: it checks the grant and the admin right again just before it is sent.
it.each(writes.filter(([name]) => name !== 'a revoke'))('never holds %s for a later connection', async (_name, useWrite) => {
  const client = new QueryClient();
  approveWorkspaceAdmin(client);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}><HostSeamProvider value={seam}>{children}</HostSeamProvider></QueryClientProvider>
  );
  const { result } = renderHook(useWrite, { wrapper });
  const wasOnline = onlineManager.isOnline();
  onlineManager.setOnline(false);
  try {
    await act(async () => {
      void result.current();
      await new Promise(resolve => setTimeout(resolve, 20));
    });
    expect(client.getMutationCache().getAll().map(write => write.state.isPaused)).toEqual([false]);
  } finally {
    onlineManager.setOnline(wasOnline);
  }
});

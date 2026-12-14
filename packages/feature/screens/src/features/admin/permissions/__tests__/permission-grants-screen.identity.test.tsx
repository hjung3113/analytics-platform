import type { PermissionGrantAdminItem } from '@ap/feature-shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router';
import { act, render, screen, waitFor } from '@testing-library/react';
import * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const TARGET_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const GRANTOR_ID = '11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const BARE_UUID = '99999999-9999-4999-8999-999999999999';

const GRANT: PermissionGrantAdminItem = {
  id: '22222222-2222-4222-8222-222222222222',
  actor_id: TARGET_ID,
  capability: 'voc.triage',
  managed_system_id: null,
  granted_by_actor_id: GRANTOR_ID,
  granted_at: '2026-07-17T00:00:00.000Z',
  expires_at: null,
};

const mocks = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  let snapshot = {
    isPending: false,
    isError: false,
    actors: [] as Array<{
      id: string;
      display_name: string;
      email: string;
      role_level: 'admin' | 'developer' | 'user';
      actor_type: 'internal_member' | 'system';
    }>,
  };
  return {
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    setActorsState: (patch: Partial<typeof snapshot>) => {
      snapshot = { ...snapshot, ...patch };
      for (const listener of listeners) listener();
    },
  };
});

vi.mock('../../../../lib/api/me', () => ({
  useMeBridge: () => ({ data: { actor: { id: GRANTOR_ID, role_level: 'admin' } } }),
}));
vi.mock('../../../../lib/api/admin-read-denial', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/admin-read-denial')>()),
  useWorkspaceAdmin: () => ({ allowed: true, isPending: false, isError: false }),
}));
vi.mock('../../../../lib/api/permission-admin', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/permission-admin')>()),
  fetchPermissionGrants: vi.fn(async () => [GRANT]),
  fetchPermissionDenies: vi.fn(async () => []),
}));
vi.mock('../../../../lib/api/registry-reads', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/registry-reads')>()),
  fetchManagedSystems: vi.fn(async () => ({ items: [] })),
}));
vi.mock('../../../../lib/cross-system/useWorkspaceActors', () => ({
  useWorkspaceActors: () =>
    React.useSyncExternalStore(mocks.subscribe, mocks.getSnapshot, mocks.getSnapshot),
}));

import {
  PermissionGrantsScreen,
  type PermissionGrantsScreenProps,
} from '../permission-grants-screen';

function renderScreen(renderBatch?: PermissionGrantsScreenProps['renderBatch']) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const rootRoute = createRootRoute();
  const grantsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/admin/permissions/grants',
    component: () => (
      <PermissionGrantsScreen autoSelect={false} {...(renderBatch ? { renderBatch } : {})} />
    ),
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([grantsRoute]),
    history: createMemoryHistory({ initialEntries: ['/admin/permissions/grants'] }),
  });
  const ui = () => (
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  );
  const view = render(ui());
  return { ...view, rerenderScreen: () => view.rerender(ui()) };
}

beforeEach(() => {
  mocks.setActorsState({ isPending: false, isError: false, actors: [] });
});

describe('PermissionGrantsScreen list row person label sweep', () => {
  it.each([
    ['blank', ''],
    ['whitespace-only', '   '],
    ['bare UUID', BARE_UUID],
  ] as const)(
    'validates list row title and batch label for %s display_name (login ID fallback and unavailable fallback)',
    async (_kind, rawName) => {
      mocks.setActorsState({
        actors: [
          {
            id: TARGET_ID,
            display_name: rawName,
            email: 'row.target@example.test',
            role_level: 'user',
            actor_type: 'internal_member',
          },
        ],
      });
      let capturedLabels: string[] = [];
      renderScreen((parts) => {
        capturedLabels = parts.rows.map((row) => row.label);
        return <>{parts.rows.map((row) => row.content)}</>;
      });

      expect(await screen.findByText(/row\.target · VOC 분류/)).toBeInTheDocument();
      expect(capturedLabels[0]).toContain('row.target · VOC 분류');
      expect(document.body.textContent).not.toContain(BARE_UUID);

      act(() => {
        mocks.setActorsState({
          actors: [
            {
              id: TARGET_ID,
              display_name: rawName,
              email: '',
              role_level: 'user',
              actor_type: 'internal_member',
            },
          ],
        });
      });

      await waitFor(() => expect(screen.getByText(/이름 확인 불가 · VOC 분류/)).toBeInTheDocument());
      expect(capturedLabels[0]).toContain('이름 확인 불가 · VOC 분류');
      expect(document.body.textContent).not.toContain(BARE_UUID);
    },
  );

  it('shows «…» while workspace actors are pending, updates on late response, and drops stale names on error', async () => {
    mocks.setActorsState({ isPending: true, isError: false, actors: [] });
    renderScreen();

    expect(await screen.findByText(/… · VOC 분류/)).toBeInTheDocument();
    expect(screen.queryByText(/이름 확인 불가/)).not.toBeInTheDocument();

    act(() => {
      mocks.setActorsState({
        isPending: false,
        actors: [
          {
            id: TARGET_ID,
            display_name: '늦게 온 대상자',
            email: 'late.target@example.test',
            role_level: 'user',
            actor_type: 'internal_member',
          },
        ],
      });
    });

    await waitFor(() => expect(screen.getByText(/늦게 온 대상자 · VOC 분류/)).toBeInTheDocument());

    act(() => {
      mocks.setActorsState({ isError: true });
    });

    await waitFor(() => expect(screen.getByText(/이름 확인 불가 · VOC 분류/)).toBeInTheDocument());
    expect(screen.queryByText(/늦게 온 대상자/)).not.toBeInTheDocument();
  });
});

import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { type HostSeam, HostSeamProvider } from '../../../../lib/host/host-seam';
import { createFeatureQueryClient } from '../../../../lib/query/query-client';
import { ManagedSystemsAdminPage } from '../ManagedSystemsScreen';

const T1 = '2026-05-17T00:00:00.000Z';
const T2 = '2026-05-17T00:01:00.000Z';
const base = {
  id: '00000000-0000-4000-8000-000000000011',
  workspace_id: '00000000-0000-4000-8000-000000000001',
  slug: 'tableau',
  name: 'Tableau',
  external_key: null,
  default_owner_actor_id: null,
  default_owner_team_id: null,
  default_reviewer_actor_id: null,
  default_reviewer_team_id: null,
  voc_create_mode: 'open',
  archived_at: null,
  archived_by_actor_id: null,
  created_at: T1,
  updated_at: T1,
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { 'content-type': 'application/json' } });
const seam: HostSeam = {
  canLink: () => true,
  Link: ({ children }) => children,
  notifyError: () => undefined,
  notifySuccess: () => undefined,
  useNavigate: () => () => undefined,
  useSearch: () => ({}),
  useHere: () => '/admin',
  hostOwnsTitle: true,
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('ManagedSystemsScreen permission alignment', () => {
  it('reloads the newer version after a conflict even when a permission answer changes during the reload', async () => {
    let server = base;
    let holding = false;
    const patches: Record<string, unknown>[] = [];
    const release: Array<() => void> = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (init?.method === 'PATCH') {
          const body = JSON.parse(String(init.body)) as Record<string, unknown>;
          patches.push(body);
          if (patches.length === 1) {
            server = { ...base, name: 'Other', updated_at: T2 };
            holding = true;
            return json(
              { code: 'conflict.stale_write', message: 'x', detail: { current_updated_at: T2 } },
              409,
            );
          }
          return json({ ...server, name: body.name });
        }
        if (url.includes('/me/permissions/check')) {
          return json({
            state: 'approved',
            decision: { allow: true, via: 'role', requestable: null },
          });
        }
        if (url.includes('/actors/resolve')) return json({ actors: [], teams: [] });
        if (url.endsWith('/permissions/requests')) return json({ requests: [], count: 0 });
        if (url.includes('/default-diagnostics')) return json({ items: [] });
        if (url.includes('/default-candidates')) return json({ owners: [], reviewers: [] });
        if (url.includes('/analytics-areas')) return json({ items: [], total: 0 });
        if (url.includes('/managed-systems')) {
          if (holding) {
            await new Promise<void>((ok, no) => {
              release.push(ok);
              init?.signal?.addEventListener('abort', () =>
                no(new DOMException('aborted', 'AbortError')),
              );
            });
          }
          return json({ items: [server], total: 1 });
        }
        return json({});
      }),
    );

    const client = createFeatureQueryClient();
    const point = ['permission-check', 'unrelated', 'x'];
    client.setQueryData(point, { state: 'approved', decision: { allow: true } });

    render(
      <QueryClientProvider client={client}>
        <HostSeamProvider value={seam}>
          <ManagedSystemsAdminPage />
        </HostSeamProvider>
      </QueryClientProvider>,
    );

    fireEvent.click(await screen.findByTestId('ms-configure-tableau'));
    fireEvent.change(await screen.findByTestId('name-input-tableau'), { target: { value: 'Mine' } });
    fireEvent.click(screen.getByTestId('save-tableau'));
    await waitFor(() => expect(release.length).toBe(1));

    act(() => {
      client.setQueryData(point, { state: 'request_access', decision: { allow: false } });
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    for (let i = 0; i < 5; i += 1) {
      await act(async () => {
        for (const go of release) go();
        await new Promise((r) => setTimeout(r, 20));
      });
    }

    await waitFor(() =>
      expect(screen.getByTestId('save-tableau')).not.toHaveAttribute('aria-disabled', 'true'),
    );
    fireEvent.click(screen.getByTestId('save-tableau'));
    await waitFor(() => expect(patches).toHaveLength(2));
    expect(patches[1]).toMatchObject({ expected_updated_at: T2, name: 'Mine' });
  });
});

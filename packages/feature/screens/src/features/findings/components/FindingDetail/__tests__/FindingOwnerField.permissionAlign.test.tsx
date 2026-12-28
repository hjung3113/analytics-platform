import type { FindingDto } from '@ap/feature-shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, configure, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

configure({ asyncUtilTimeout: 2000 });

import { permissionCheckQueryKey } from '../../../../../lib/cross-system/usePermissionCheckBridge';
import { type HostSeam, HostSeamProvider } from '../../../../../lib/host/host-seam';
import { createFeatureQueryClient } from '../../../../../lib/query/query-client';
import { tanstackHost } from '../../../../../test/host-adapters/lib/host/tanstack-host';
import { FullFindingDetail } from '../FullFindingDetail';

const FINDING_ID = '11111111-1111-4111-8111-11111111111c';
const MS_ID = '33333333-3333-4333-8333-333333333333';
const ME_ID = '44444444-4444-4444-8444-444444444444';
const CANDIDATE_ID = '55555555-5555-4555-8555-555555555555';

const FINDING: FindingDto = {
  id: FINDING_ID,
  workspace_id: MS_ID,
  display_id: 'FND-11',
  title: '권한 정렬 대상 Finding',
  summary: '요약',
  source_type: 'voc',
  source_id: null,
  severity: 'medium',
  confidence: 'medium',
  status: 'active',
  primary_managed_system_id: MS_ID,
  analytics_area_id: null,
  owner_actor_id: null,
  owner_team_id: null,
  linked_task_id: null,
  evidence_count: 0,
  created_by: ME_ID,
  created_at: '2026-07-20T00:00:00.000Z',
  updated_at: '2026-07-22T00:00:00.000Z',
} as unknown as FindingDto;

const SESSION = {
  actor: {
    id: ME_ID,
    external_id: 'dev-1',
    email: 'dev@x.test',
    display_name: '김개발',
    role_level: 'developer',
  },
  workspace_id: MS_ID,
};

const HOST: HostSeam = {
  ...tanstackHost,
  useTitle: () => undefined,
  Link: ({ children }) => <a href="/">{children}</a>,
  useNavigate: () => () => undefined,
  useSearch: () => ({}),
  useHere: () => '/findings',
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe('loaded values follow the current permission', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('loaded values follow the current permission', async () => {
    let checkState: 'approved' | 'denied' = 'approved';
    let candidateCalls = 0;
    const pendingOldCandidates = deferred<Response>();
    const pendingFreshCandidates = deferred<Response>();

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const url = raw.replace(/^https?:\/\/[^/]+/, '').replace(/^\/api\/v1/, '');
      if (url === '/me') return json(SESSION);
      if (url.startsWith('/actors')) return json({ items: [] });
      if (url.startsWith('/managed-systems')) return json({ items: [] });
      if (url.startsWith('/analytics-areas')) return json({ items: [] });
      if (url.startsWith('/entity-links')) return json({ items: [] });
      if (url.includes('/comments')) return json({ items: [], page: { has_more: false } });
      if (url.includes('/evidence')) return json({ items: [], page: { has_more: false } });
      if (url.startsWith('/me/permissions/check')) {
        return checkState === 'approved'
          ? json({ state: 'approved', decision: { allow: true, reason: 'grant' } })
          : json({ state: 'request_access', decision: { allow: false, reason: 'grant_revoked' } });
      }
      if (url === `/findings/${FINDING_ID}/owner-candidates`) {
        candidateCalls += 1;
        if (candidateCalls === 1) return json({ actors: [{ id: CANDIDATE_ID, display_name: '후보 담당자' }] });
        if (candidateCalls === 2) return pendingOldCandidates.promise;
        return pendingFreshCandidates.promise;
      }
      return json({ items: [] });
    });

    const client = createFeatureQueryClient();
    const candidatesKey = ['finding-owner-candidates', FINDING.workspace_id, FINDING.id];

    render(
      <QueryClientProvider client={client}>
        <HostSeamProvider value={HOST}>
          <FullFindingDetail finding={FINDING} />
        </HostSeamProvider>
      </QueryClientProvider>,
    );

    const editBtn = await screen.findByRole('button', { name: '담당자 변경' });
    await userEvent.setup().click(editBtn);

    await waitFor(() => {
      expect(client.getQueryData(candidatesKey)).toEqual({
        actors: [{ id: CANDIDATE_ID, display_name: '후보 담당자' }],
      });
    });

    act(() => {
      void client.invalidateQueries({ queryKey: candidatesKey, exact: true });
    });
    await waitFor(() => expect(candidateCalls).toBe(2));

    checkState = 'denied';
    await act(async () => {
      await client.invalidateQueries({
        queryKey: permissionCheckQueryKey({ capability: 'finding.manage', managedSystemId: MS_ID }),
        exact: true,
      });
    });

    expect(candidateCalls).toBe(2);

    await act(async () => {
      pendingOldCandidates.resolve(json({ actors: [{ id: CANDIDATE_ID, display_name: '후보 담당자' }] }));
      await Promise.resolve();
    });
    await waitFor(() => expect(candidateCalls).toBe(3));

    await act(async () => {
      pendingFreshCandidates.resolve(json({ code: 'permission.denied', message: 'denied' }, 403));
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(client.getQueryData(candidatesKey)).toBeUndefined();
    });
  });
  it('loaded values follow the current permission (1)', async () => {
    const candidate = { actors: [{ id: CANDIDATE_ID, display_name: '후보 담당자' }] };
    let permitted = true;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const { pathname } = new URL(String(input), 'http://localhost');
      if (pathname.endsWith('/me')) return json(SESSION);
      if (pathname.endsWith('/permissions/check')) return json({ state: 'approved', decision: { allow: true } });
      if (pathname.endsWith('/owner-candidates')) {
        return permitted ? json(candidate) : json({ code: 'not_found.record', message: 'Unavailable' }, 404);
      }
      return json({ items: [], page: { has_more: false } });
    });
    const client = new QueryClient();
    const key = ['finding-owner-candidates', FINDING.workspace_id, FINDING.id];
    render(
      <QueryClientProvider client={client}>
        <HostSeamProvider value={HOST}>
          <FullFindingDetail finding={FINDING} />
        </HostSeamProvider>
      </QueryClientProvider>,
    );
    await userEvent.setup().click(await screen.findByRole('button', { name: '담당자 변경' }));
    await waitFor(() => expect(client.getQueryData(key)).toEqual(candidate));

    permitted = false;
    await act(async () => { await client.refetchQueries({ queryKey: key, exact: true }); });
    expect(client.getQueryData(key)).toBeUndefined();
    expect(screen.queryByText('후보 담당자')).not.toBeInTheDocument();
  });

});

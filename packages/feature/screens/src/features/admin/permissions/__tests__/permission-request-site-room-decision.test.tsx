// #4873 — deciding a request for a declared Site·process right. Synthetic names only (ADR-0151).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { scopeAdminDetailBody, scopeAdminRowBody } from '../../../../test/fixtures/permission-scope';
import { PermissionRequestDetail } from '../permission-request-detail';

vi.mock('../useDecidePermissionRequest.js', () => ({
  useDecidePermissionRequest: () => ({ mutate: vi.fn(), isPending: false, isSuccess: false, error: null, reset: vi.fn() }),
}));
vi.mock('../../settings/use-workspace-settings.js', () => ({ useWorkspaceSettings: () => ({ data: undefined }) }));
vi.mock('../../../../lib/api/me', () => ({ useMeBridge: () => ({ data: { actor: { id: 'ffffffff-ffff-4fff-8fff-ffffffffffff' } } }) }));

const EDIT = 'ext.sample.edit';
afterEach(() => { vi.unstubAllGlobals(); });

it.each([['site', null, 'Site S1 전체'], ['site_room', 'R1', 'Site S1 · 공정 R1']] as const)(
  'offers no deny for a declared right on a %s and names it with its target', async (kind, room, target) => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      urls.push(url);
      if (url === '/me/permissions/declared-capabilities') return Response.json({ items: [{ id: EDIT, display_name: '샘플 편집', sensitive: false, requestable: true, grant_scope: 'site_room' }] });
      if (url.startsWith('/permission-requests/scope-candidates')) return Response.json({ sites: [{ site: 'S1', label: 'S1', siteGranted: false, rooms: [{ room: 'R1', granted: false }] }] });
      return new Response('not mocked', { status: 500 });
    }));
    const detail = scopeAdminDetailBody(scopeAdminRowBody('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1', kind, 'S1', room));
    // The server may still list deny for a capability it does not know as `scope.read`; the form must not offer it.
    const request = { ...detail, requested_capability: EDIT, allowed_actions: [...detail.allowed_actions, 'deny' as const] };
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><PermissionRequestDetail request={request} onClose={() => undefined} /></QueryClientProvider>);

    expect((await screen.findAllByText('샘플 편집 (ext.sample.edit)')).length).toBeGreaterThan(0);
    expect(screen.getAllByText(target).length).toBeGreaterThan(0);
    expect(screen.getByRole('radio', { name: '거절' })).toBeInTheDocument();
    expect(screen.queryByRole('radio', { name: '명시적 거부' })).not.toBeInTheDocument();
    if (kind === 'site') {
      await userEvent.setup().click(screen.getByRole('radio', { name: '승인' }));
      await waitFor(() => expect(urls).toContain(`/permission-requests/scope-candidates?capability=${EDIT}`));
    }
  },
);

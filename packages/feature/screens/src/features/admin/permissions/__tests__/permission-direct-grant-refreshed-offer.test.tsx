// #4873 — an open direct grant form judges what it sends against the offer as last read. Synthetic names only (ADR-0151).
import type { PermissionGrantAdminItem } from '@ap/feature-shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { permissionScopeCandidatesKey } from '../../../../lib/api/permission-scope-candidates';
import { type HostSeam, HostSeamProvider } from '../../../../lib/host/host-seam';
import { PermissionDirectGrantForm } from '../permission-direct-grant-form';

const mutations = vi.hoisted(() => ({ single: vi.fn(), batch: vi.fn() }));
vi.mock('../useDirectPermissionGrant.js', () => ({
  useDirectPermissionGrant: () => ({ mutateAsync: mutations.single.mockResolvedValue(undefined), reset: vi.fn(), isPending: false }),
  useDirectPermissionGrantBatch: () => ({ mutateAsync: mutations.batch.mockResolvedValue({ items: [] }), reset: vi.fn(), isPending: false }),
}));
vi.mock('../../../../lib/api/me', () => ({ useMeBridge: () => ({ data: { actor: { id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd' } } }) }));

const ACTOR = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const EDIT = 'ext.sample.edit';
const NOTE = 'ext.sample.note';
const SITE_KIND = 'Site 전체 (이후 추가되는 공정 포함)';
const candidate = (capability: string, over: object = {}) => ({ capability, managed_system_id: null, governance_required: false, preflight: { state: 'available' }, ...over });
const kinds = { scope_kinds: ['site', 'site_room'] };
const read = candidate('scope.read', kinds);
const seam: HostSeam = { canLink: () => false, Link: () => null, notifyError: vi.fn(), notifySuccess: vi.fn() };

afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

async function openForm(candidates: object[], activeGrants: PermissionGrantAdminItem[] = []) {
  const server = { candidates, sites: [{ site: 'S1', label: 'S1', siteGranted: false, rooms: ['R1', 'R2'].map(room => ({ room, granted: false })) }] };
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith('/actors')) return Response.json({ actors: [{ id: ACTOR, display_name: '요청자', actor_type: 'human', role_level: 'user', email: '' }] });
    if (url.startsWith('/permission-groups')) return Response.json({ items: [] });
    if (url === '/me/permissions/declared-capabilities') return Response.json({ items: [{ id: EDIT, display_name: '샘플 편집', sensitive: false, requestable: true, grant_scope: 'site_room' }, { id: NOTE, display_name: '샘플 메모', sensitive: false, requestable: true, grant_scope: 'workspace' }] });
    if (url.includes('grant-options')) return Response.json({ recipient: { id: ACTOR, display_name: '요청자', role_level: 'user' }, self_policy: 'allowed', self_approval_required: false, candidates: server.candidates });
    if (url.startsWith('/permission-requests/scope-candidates')) return Response.json({ sites: server.sites });
    throw new Error(url);
  }));
  const client = new QueryClient();
  render(<QueryClientProvider client={client}><HostSeamProvider value={seam}><PermissionDirectGrantForm open selectionContext="test" managedSystemNames={{}} activeGrants={activeGrants} cacheReturnedGrant={vi.fn()} onOpenChange={vi.fn()} onCreated={vi.fn()} /></HostSeamProvider></QueryClientProvider>);
  const user = userEvent.setup();
  const pick = async (name: string, option: string | RegExp) => {
    fireEvent.keyDown(await screen.findByRole('combobox', { name }), { key: 'ArrowDown' });
    await user.click(await screen.findByRole('option', { name: option }));
  };
  await pick('대상자', /요청자/);
  await screen.findByRole('combobox', { name: '범위 종류' });
  const reread = (queryKey: readonly string[]) => act(async () => { await client.invalidateQueries({ queryKey }); });
  return { user, pick, server, reread };
}
const REASON = '업무에 필요합니다';
const reasonField = () => screen.getByLabelText('사유 · 필수');
const fillReason = () => fireEvent.change(reasonField(), { target: { value: REASON } });
const grant = () => screen.getByRole('button', { name: '권한 부여' });
const OPTIONS = ['permission-grant-options'];

it('does not grant on a Site a right that became workspace-wide', async () => {
  const { user, pick, server, reread } = await openForm([read, candidate(EDIT, kinds)]);
  await pick('범위 종류', SITE_KIND);
  await user.click(await screen.findByRole('radio', { name: /샘플 편집/ }));
  await pick('Site', 'S1');
  fillReason();
  await waitFor(() => expect(grant()).toBeEnabled());
  server.candidates = [read, candidate(EDIT)];
  await reread(OPTIONS);
  await waitFor(() => expect(screen.queryByRole('radio', { name: /샘플 편집/ })).not.toBeInTheDocument());
  await waitFor(() => expect(grant()).toHaveAccessibleDescription('부여할 권한과 범위를 선택하세요.'));
  await user.click(grant());
  expect(mutations.single).not.toHaveBeenCalled();
  expect(reasonField()).toHaveValue(REASON);
  await user.click(screen.getByRole('radio', { name: /Site/ }));
  await pick('Site', 'S1');
  await user.click(grant());
  expect(mutations.single.mock.calls.map(([args]) => args.body)).toEqual([{ actor_id: ACTOR, capability: 'scope.read', scope_kind: 'site', scope_site: 'S1', reason: REASON }]);
});

it('does not grant workspace-wide a right that is now granted per Site, and a new choice drops it', async () => {
  const { user, server, reread } = await openForm([read, candidate(NOTE), candidate(EDIT)]);
  await user.click(await screen.findByRole('checkbox', { name: /샘플 편집/ }));
  fillReason();
  await waitFor(() => expect(grant()).toBeEnabled());
  server.candidates = [read, candidate(NOTE), candidate(EDIT, kinds)];
  await reread(OPTIONS);
  await waitFor(() => expect(grant()).toHaveAccessibleDescription('부여할 권한과 범위를 선택하세요.'));
  await user.click(grant());
  expect(mutations.single).not.toHaveBeenCalled();
  expect(reasonField()).toHaveValue(REASON);
  await user.click(screen.getByRole('checkbox', { name: /샘플 메모/ }));
  await user.click(grant());
  expect(mutations.batch).not.toHaveBeenCalled();
  expect(mutations.single.mock.calls.map(([args]) => args.body)).toEqual([{ actor_id: ACTOR, capability: NOTE, reason: REASON }]);
});

it.each([
  ['process', [{ site: 'S1', label: 'S1', siteGranted: false, rooms: [{ room: 'R2', granted: false }] }], '공정', '공정 선택'],
  ['Site', [{ site: 'S2', label: 'S2', siteGranted: false, rooms: [{ room: 'R1', granted: false }] }], 'Site', 'Site 선택'],
])('does not grant on a %s that left the catalog and asks to choose again', async (_name, sites, field, placeholder) => {
  const { user, pick, server, reread } = await openForm([read]);
  await pick('범위 종류', 'Site·공정');
  await pick('Site', 'S1');
  await pick('공정', 'R1');
  fillReason();
  await waitFor(() => expect(grant()).toBeEnabled());
  server.sites = sites;
  await reread(permissionScopeCandidatesKey);
  await waitFor(() => expect(screen.getByRole('combobox', { name: field })).toHaveTextContent(placeholder));
  expect(grant()).toHaveAccessibleDescription(
    `Site·공정 조회 · ${field === 'Site' ? 'Site와 공정을 선택하세요.' : '공정을 선택하세요.'}`,
  );
  await user.click(grant());
  expect(mutations.single).not.toHaveBeenCalled();
  expect(reasonField()).toHaveValue(REASON);
  if (field === 'Site') await pick('Site', 'S2');
  await pick('공정', field === 'Site' ? 'R1' : 'R2');
  await user.click(grant());
  expect(mutations.single.mock.calls[0]?.[0].body).toMatchObject(field === 'Site' ? { scope_site: 'S2', scope_room: 'R1' } : { scope_site: 'S1', scope_room: 'R2' });
});

it('does not call a workspace-wide right already granted because of an older Site grant', async () => {
  const siteGrant: PermissionGrantAdminItem = {
    id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', actor_id: ACTOR, capability: EDIT, managed_system_id: null,
    scope_kind: 'site', scope_site: 'S1', granted_by_actor_id: ACTOR, granted_at: '2026-11-17T00:00:00.000Z', expires_at: null,
  };
  await openForm([read, candidate(EDIT)], [siteGrant]);
  expect(await screen.findByRole('checkbox', { name: /샘플 편집/ })).toBeEnabled();
  expect(screen.queryByTestId('direct-grant-held')).not.toBeInTheDocument();
});

// #4873 — an open request form judges what it sends against the list as last read. Synthetic names only (ADR-0151).

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { configureApiClient } from '../../../../lib/api/client';
import { declaredCapabilitiesKey } from '../../../../lib/api/declared-capabilities';
import { permissionScopeCandidatesKey } from '../../../../lib/api/permission-scope-candidates';
import { type HostSeam, HostSeamProvider } from '../../../../lib/host/host-seam';
import { scopeCreateResultBody } from '../../../../test/fixtures/permission-scope';
import { PermissionRequestsScreen } from '../PermissionRequestsScreen';

const EDIT = 'ext.sample.edit';
const NOTE = 'ext.sample.note';
const VIEW = 'ext.sample.view';
const SITE_KIND = 'Site 전체 (이후 추가되는 공정 포함)';
const FAILED = '다른 권한 목록을 불러오지 못했습니다. 지금은 Site·공정 조회만 요청할 수 있습니다.';
const REFRESH_FAILED = '다른 권한 목록을 불러오지 못했습니다.';
const LOADING = '권한 목록을 불러오는 중입니다.';
const right = (id: string, name: string, unit: string) => ({ id, display_name: name, sensitive: false, requestable: true, grant_scope: unit });
const site = (name: string, rooms = ['R1', 'R2']) => ({ site: name, label: name, siteGranted: false, rooms: rooms.map(room => ({ room, granted: false })) });

let posts: unknown[] = [];
let declared: unknown[] | 'fail' = [];
/** Holds the next declared-names answers until released. */
let held: Promise<void> | null = null;
let sites: unknown[] = [];

const originalFetch = globalThis.fetch;
beforeEach(() => {
  configureApiClient({ basePath: '/api/features' });
  posts = [];
  held = null;
  declared = [right(EDIT, '샘플 편집', 'site_room'), right(NOTE, '샘플 메모', 'workspace')];
  sites = [site('S1')];
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), 'http://x').pathname.replace('/api/features', '');
    if (path === '/managed-systems') return Response.json({ items: [], total: 0 });
    if (path === '/me/permissions/declared-capabilities') await held;
    if (path === '/me/permissions/declared-capabilities') return declared === 'fail' ? new Response('down', { status: 500 }) : Response.json({ items: declared });
    if (path === '/permission-groups') return Response.json({ items: [] });
    if (path === '/permission-requests/mine') return Response.json({ requests: [] });
    if (path === '/permission-requests/scope-candidates') return Response.json({ sites });
    if (path === '/permission-requests' && init?.method === 'POST') {
      posts.push(JSON.parse(String(init.body)));
      return Response.json(scopeCreateResultBody('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbc1', 'site', 'S1'), { status: 201 });
    }
    return new Response('not mocked', { status: 500 });
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = originalFetch;
  configureApiClient({ basePath: '' });
});

function mount() {
  const seam = { canLink: () => false, Link: () => null, notifyError: vi.fn(), notifySuccess: vi.fn() } satisfies HostSeam;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <HostSeamProvider value={seam}><PermissionRequestsScreen /></HostSeamProvider>
    </QueryClientProvider>,
  );
  const user = userEvent.setup();
  return {
    user,
    reread: (queryKey: readonly string[]) => act(async () => { await client.invalidateQueries({ queryKey }); }),
    choose: async (name: string, option: string) => {
      (await screen.findByRole('combobox', { name })).focus();
      await user.keyboard('{Enter}');
      await user.click(await screen.findByRole('option', { name: option }));
    },
  };
}
const reasonField = () => screen.getByRole('textbox', { name: /사유/ });
const send = () => screen.getByRole('button', { name: '요청 보내기' });

describe('열린 요청 폼의 목록이 바뀔 때', () => {
  it.each([
    ['is now granted per process', [right(NOTE, '샘플 메모', 'site_room')]],
    ['is gone', []],
  ])('does not send a picked right that %s, and keeps the rest of the form', async (_name, next) => {
    const { user, reread } = mount();
    await user.click(await screen.findByRole('checkbox', { name: /샘플 메모/ }));
    await user.type(reasonField(), '메모가 필요합니다');
    declared = [...next, right(VIEW, '샘플 열람', 'workspace')];
    await reread(declaredCapabilitiesKey);
    await waitFor(() => expect(screen.queryByRole('checkbox', { name: /샘플 메모/ })).not.toBeInTheDocument());
    await user.click(send());
    expect((await screen.findAllByText('기능을 선택하세요.')).length).toBeGreaterThan(0);
    expect(posts).toEqual([]);
    expect(reasonField()).toHaveValue('메모가 필요합니다');
    // Choosing again drops the lost right.
    await user.click(screen.getByRole('checkbox', { name: /샘플 열람/ }));
    await user.click(send());
    await waitFor(() => expect(posts).toEqual([{ requested_capability: VIEW, reason: '메모가 필요합니다' }]));
  });

  it('does not send a right of the Site modes that became workspace-wide', async () => {
    const { user, reread, choose } = mount();
    await choose('요청 대상', SITE_KIND);
    await user.click(await screen.findByRole('radio', { name: /샘플 편집/ }));
    await choose('Site', 'S1');
    await user.type(reasonField(), '편집이 필요합니다');
    declared = [right(EDIT, '샘플 편집', 'workspace')];
    await reread(declaredCapabilitiesKey);
    await waitFor(() => expect(screen.queryByRole('radio', { name: /샘플 편집/ })).not.toBeInTheDocument());
    await user.click(send());
    expect((await screen.findAllByText('기능을 선택하세요.')).length).toBeGreaterThan(0);
    expect(posts).toEqual([]);
    expect(reasonField()).toHaveValue('편집이 필요합니다');
  });

  it('does not send a process that left the catalog', async () => {
    const { user, reread, choose } = mount();
    await choose('요청 대상', 'Site·공정');
    await choose('Site', 'S1');
    await choose('공정', 'R1');
    await user.type(reasonField(), '조회가 필요합니다');
    sites = [site('S1', ['R2'])];
    await reread(permissionScopeCandidatesKey);
    await waitFor(() => expect(screen.getByRole('combobox', { name: '공정' })).toHaveTextContent('공정 선택'));
    await user.click(send());
    expect(posts).toEqual([]);
    await choose('공정', 'R2');
    await user.click(send());
    await waitFor(() => expect(posts).toEqual([{
      requested_capability: 'scope.read', requested_scope_kind: 'site_room', requested_scope_site: 'S1', requested_scope_room: 'R2', reason: '조회가 필요합니다',
    }]));
  });
});

describe('선언된 권한 목록을 읽지 못했을 때', () => {
  it('says so in the Site modes, and a retry brings the list', async () => {
    declared = 'fail';
    const { user, choose } = mount();
    await choose('요청 대상', SITE_KIND);
    expect(await screen.findByText(FAILED)).toBeInTheDocument();
    // A second failure keeps the notice and its button.
    await user.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(await screen.findByText(FAILED)).toBeInTheDocument();
    declared = [right(EDIT, '샘플 편집', 'site_room')];
    await user.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(await screen.findByRole('radio', { name: /샘플 편집/ })).toBeInTheDocument();
    expect(screen.queryByText(FAILED)).not.toBeInTheDocument();
    // The pressed button is gone: focus goes to the list it brought.
    await waitFor(() => expect(document.activeElement?.id === 'permission-request-capability').toBe(true));
  });

  it('still sends a Site read request', async () => {
    declared = 'fail';
    const { user, choose } = mount();
    await choose('요청 대상', SITE_KIND);
    await screen.findByText(FAILED);
    await choose('Site', 'S1');
    await user.type(reasonField(), '조회가 필요합니다');
    await user.click(send());
    await waitFor(() => expect(posts).toEqual([{
      requested_capability: 'scope.read', requested_scope_kind: 'site', requested_scope_site: 'S1', reason: '조회가 필요합니다',
    }]));
  });

  it('does not claim that only Site read can be requested while the earlier list is still offered', async () => {
    const { user, reread, choose } = mount();
    await choose('요청 대상', SITE_KIND);
    await user.click(await screen.findByRole('radio', { name: /샘플 편집/ }));
    declared = 'fail';
    await reread(declaredCapabilitiesKey);
    expect(await screen.findByText(REFRESH_FAILED)).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /샘플 편집/ })).toBeChecked();
  });

  it('moves focus after two quick retries as after one', async () => {
    declared = [];
    const { user, reread, choose } = mount();
    await choose('요청 대상', SITE_KIND);
    await screen.findByRole('combobox', { name: 'Site' });
    declared = 'fail';
    await reread(declaredCapabilitiesKey);
    await screen.findByText(FAILED);
    declared = [];
    let release = () => {};
    held = new Promise<void>(resolve => { release = resolve; });
    const retry = screen.getByRole('button', { name: '다시 시도' });
    await user.click(retry);
    await user.click(retry);
    await act(async () => { release(); await held; });
    await waitFor(() => expect(screen.queryByText(FAILED)).not.toBeInTheDocument());
    await waitFor(() => expect(document.activeElement?.id === 'permission-request-target-kind').toBe(true));
  });

  it('explains the pending permission list before prompting for a reason', async () => {
    let release = () => {};
    held = new Promise<void>(resolve => { release = resolve; });
    const { choose } = mount();
    try {
      await choose('요청 대상', SITE_KIND);
      await choose('Site', 'S1');
      expect(send()).toHaveAccessibleDescription(LOADING);
    } finally {
      await act(async () => { release(); await held; });
    }
  });

  it('sends nothing before the first read says which rights there are, then keeps the form', async () => {
    let release = () => {};
    held = new Promise<void>(resolve => { release = resolve; });
    const { user, choose } = mount();
    await choose('요청 대상', SITE_KIND);
    await choose('Site', 'S1');
    await user.type(reasonField(), '조회가 필요합니다');
    expect(screen.getByText(LOADING)).toBeInTheDocument();
    await user.click(send());
    expect(posts).toEqual([]);
    await act(async () => { release(); await held; });
    expect(await screen.findByRole('radio', { name: /샘플 편집/ })).toBeInTheDocument();
    expect(screen.queryByText(LOADING)).not.toBeInTheDocument();
    await user.click(send());
    await waitFor(() => expect(posts).toEqual([{
      requested_capability: 'scope.read', requested_scope_kind: 'site', requested_scope_site: 'S1', reason: '조회가 필요합니다',
    }]));
  });

  it('shows neither a notice nor a list when nothing is declared', async () => {
    declared = [];
    const { choose } = mount();
    await choose('요청 대상', SITE_KIND);
    await screen.findByRole('combobox', { name: 'Site' });
    expect(screen.queryByText(FAILED)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument();
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
  });
});

// #4873 — a declared capability granted per Site or process is requested from the same form as `scope.read`.
// Synthetic names only (ADR-0151).

import { createPermissionRequestSchema } from '@ap/feature-shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { configureApiClient } from '../../../../lib/api/client';
import { type HostSeam, HostSeamProvider } from '../../../../lib/host/host-seam';
import { scopeCreateResultBody, scopeMineRowBody } from '../../../../test/fixtures/permission-scope';
import { PermissionRequestsScreen } from '../PermissionRequestsScreen';

const EDIT = 'ext.sample.edit';
const NOTE = 'ext.sample.note';
const GROUP = '22222222-2222-4222-8222-222222222222';
const SITE_KIND = 'Site 전체 (이후 추가되는 공정 포함)';
const LIST = '요청할 권한 선택 목록';
const CANDIDATES = '/permission-requests/scope-candidates';
const editRight = { id: EDIT, display_name: '샘플 편집', sensitive: false, requestable: true, grant_scope: 'site_room' };
const noteRight = { id: NOTE, display_name: '샘플 메모', sensitive: false, requestable: true, grant_scope: 'workspace' };
const site = (name: string, granted: boolean) => ({ site: name, label: name, siteGranted: granted, rooms: [{ room: 'R1', granted }] });

type Call = { url: string; method: string; body: unknown };
let calls: Call[] = [];
let declared: unknown[] = [];
let groups: unknown[] = [];
let mine: unknown[] = [];

const originalFetch = globalThis.fetch;
beforeEach(() => {
  configureApiClient({ basePath: '/api/features' });
  calls = [];
  declared = [editRight, noteRight];
  groups = [];
  mine = [];
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const parsed = new URL(String(input), 'http://x');
    const path = parsed.pathname.replace('/api/features', '');
    const method = init?.method ?? 'GET';
    calls.push({ url: path + parsed.search, method, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined });
    if (path === '/managed-systems') return Response.json({ items: [], total: 0 });
    if (path === '/me/permissions/declared-capabilities') return Response.json({ items: declared });
    if (path === '/permission-groups') return Response.json({ items: groups });
    if (path === '/me/permissions/check') return Response.json({ state: 'request_access', decision: { allow: false } });
    if (path === '/permission-requests/mine') return Response.json({ requests: mine });
    // S1 is already readable; the edit right is held nowhere.
    if (path === CANDIDATES) return Response.json({ sites: [site('S1', parsed.searchParams.get('capability') !== EDIT), site('S2', false)] });
    if (path === '/permission-requests' && method === 'POST')
      return Response.json(scopeCreateResultBody('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbc1', 'site', 'S1'), { status: 201 });
    return new Response('not mocked', { status: 500 });
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = originalFetch;
  configureApiClient({ basePath: '' });
});

async function mount() {
  const seam = { canLink: () => false, Link: () => null, notifyError: vi.fn(), notifySuccess: vi.fn() } satisfies HostSeam;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <HostSeamProvider value={seam}><PermissionRequestsScreen /></HostSeamProvider>
    </QueryClientProvider>,
  );
  // The declared read has landed once its workspace-wide right is in the capability list.
  if (declared.includes(noteRight)) await screen.findByRole('checkbox', { name: /샘플 메모/ });
  return userEvent.setup();
}
type User = ReturnType<typeof userEvent.setup>;

async function open(user: User, name: string) {
  (await screen.findByRole('combobox', { name })).focus();
  await user.keyboard('{Enter}');
  return (await screen.findAllByRole('option')).map(option => option.textContent);
}
async function choose(user: User, name: string, option: string) {
  await open(user, name);
  await user.click(screen.getByRole('option', { name: option }));
}
const candidateReads = () => calls.filter(call => call.url.startsWith(CANDIDATES)).map(call => call.url);
const post = () => calls.find(call => call.method === 'POST')?.body;

describe('Site·공정 요청 — 배포가 선언한 권한', () => {
  it.each([
    ['none is declared', []],
    ['the only declared one is workspace-wide', [noteRight]],
    ['the declared one may not be requested', [noteRight, { ...editRight, requestable: false }]],
  ])('shows no permission list and reads the same candidates as before when %s', async (_name, items) => {
    declared = items;
    const user = await mount();
    await choose(user, '요청 대상', SITE_KIND);
    expect(await open(user, 'Site')).toEqual(['S2']);
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('기능')).not.toBeInTheDocument();
    expect(candidateReads()).toEqual([CANDIDATES]);
  });

  it('finds a declared choice by its id and shows only its combined label', async () => {
    const user = await mount();
    await choose(user, '요청 대상', 'Site·공정');
    const list = await screen.findByRole('radiogroup', { name: LIST });
    // A right on data, not a feature.
    expect([screen.queryByText('권한', { selector: 'label' }), screen.queryByText('기능', { selector: 'label' })].map(Boolean)).toEqual([true, false]);
    await user.type(screen.getByRole('searchbox', { name: '권한 이름·설명 검색' }), EDIT);

    const choice = within(list).getByRole('radio', { name: '샘플 편집 (ext.sample.edit)' });
    expect(within(list).getAllByRole('radio')).toEqual([choice]);
    expect(choice).not.toHaveAttribute('aria-describedby');
    expect(within(list).queryByText(EDIT)).not.toBeInTheDocument();
  });

  it('lists the Site·process rights only in the Site modes, with Site read chosen first', async () => {
    const user = await mount();
    expect(screen.queryByRole('checkbox', { name: /샘플 편집/ })).not.toBeInTheDocument();
    await choose(user, '요청 대상', 'Site·공정');
    const radios = within(await screen.findByRole('radiogroup', { name: LIST })).getAllByRole('radio');
    expect(radios).toHaveLength(2);
    expect(screen.getByRole('radio', { name: /샘플 편집/ })).not.toBeChecked();
    expect(radios.filter(radio => radio.getAttribute('aria-checked') === 'true')).toHaveLength(1);
  });

  it.each([
    ['Site', SITE_KIND, { requested_scope_kind: 'site', requested_scope_site: 'S1' }],
    ['process', 'Site·공정', { requested_scope_kind: 'site_room', requested_scope_site: 'S1', requested_scope_room: 'R1' }],
  ])('requests the chosen right on a %s from its own candidates', async (_name, kind, target) => {
    const user = await mount();
    await choose(user, '요청 대상', kind);
    // S1 is covered for reading, and that must not hide it for editing.
    expect(await open(user, 'Site')).toEqual(['S2']);
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('radio', { name: /샘플 편집/ }));
    await choose(user, 'Site', 'S1');
    if ('requested_scope_room' in target) await choose(user, '공정', 'R1');
    await user.type(screen.getByRole('textbox', { name: /사유/ }), '편집이 필요합니다');
    await user.click(screen.getByRole('button', { name: '요청 보내기' }));
    await waitFor(() => expect(post()).toEqual({ requested_capability: EDIT, ...target, reason: '편집이 필요합니다' }));
    expect(createPermissionRequestSchema.parse(post())).toEqual(post());
    expect(candidateReads().slice(0, 2)).toEqual([CANDIDATES, `${CANDIDATES}?capability=${EDIT}`]);
  });

  it('clears the Site when another right is chosen', async () => {
    const user = await mount();
    await choose(user, '요청 대상', SITE_KIND);
    await choose(user, 'Site', 'S2');
    await user.click(screen.getByRole('radio', { name: /샘플 편집/ }));
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Site' })).toHaveTextContent('Site 선택'));
  });

  it('leaves the Site·process right of a group out of a workspace-wide request', async () => {
    groups = [{
      id: GROUP, name: '샘플 업무', description: null, kind: 'operator', owner: { actor_id: GROUP, display_name: '담당자' },
      capabilities: [NOTE, EDIT], shared_with: [], grant_count: 0, can_edit: false, updated_at: '2026-11-17T00:00:00.000Z',
    }];
    const user = await mount();
    await user.click(await screen.findByRole('radio', { name: /샘플 업무/ }));
    await waitFor(() => expect(screen.getByRole('checkbox', { name: /샘플 메모/ })).toBeChecked());
    await user.type(screen.getByRole('textbox', { name: /사유/ }), '메모가 필요합니다');
    await user.click(screen.getByRole('button', { name: '요청 보내기' }));
    await waitFor(() => expect(post()).toBeDefined());
    expect(post()).toMatchObject({ items: [{ requested_capability: NOTE }] });
  });

  it('names the right in the withdraw action, as reading and editing one Site are two requests', async () => {
    const row = scopeMineRowBody('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbc2', 'pending', 'site', 'S1');
    mine = [row, { ...row, id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbc3', requested_capability: EDIT }];
    const user = await mount();
    await user.click(screen.getByRole('tab', { name: /내 권한 요청/ }));
    expect(await screen.findByRole('button', { name: /샘플 편집.* · Site S1 전체/ })).toBeInTheDocument();
  });
});

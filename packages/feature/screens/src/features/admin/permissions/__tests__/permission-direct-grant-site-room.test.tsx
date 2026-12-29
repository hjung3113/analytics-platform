// #4873 — a declared capability granted per Site or process in the direct grant form. Synthetic names only (ADR-0151).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { permissionGrantOptionsKey } from '../../../../lib/api/permission-admin';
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
const SITE_KIND = 'Site 전체 (이후 추가되는 공정 포함)';
const CANDIDATES = '/permission-requests/scope-candidates';
const DECLARED = '/me/permissions/declared-capabilities';
const candidate = (capability: string, over: object = {}) => ({ capability, managed_system_id: null, governance_required: false, preflight: { state: 'available' }, ...over });
const seam: HostSeam = { canLink: () => false, Link: () => null, notifyError: vi.fn(), notifySuccess: vi.fn() };
const kinds = { scope_kinds: ['site', 'site_room'] };
const read = candidate('scope.read', kinds);
const workspace = candidate('workspace.read');

afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

async function openForm(candidates: object[], groups: object[] = [], sites: () => Response = () => Response.json({ sites: [{ site: 'S1', label: 'S1', siteGranted: false, rooms: [{ room: 'R1', granted: false }] }] })) {
  const urls: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    urls.push(url);
    if (url.startsWith('/actors')) return Response.json({ actors: [{ id: ACTOR, display_name: '요청자', actor_type: 'human', role_level: 'user', email: '' }] });
    if (url.startsWith('/permission-groups')) return Response.json({ items: groups });
    if (url === DECLARED) return Response.json({ items: [{ id: EDIT, display_name: '샘플 편집', sensitive: false, requestable: true, grant_scope: 'site_room' }] });
    if (url.includes('grant-options')) return Response.json({ recipient: { id: ACTOR, display_name: '요청자', role_level: 'user' }, self_policy: 'allowed', self_approval_required: false, candidates });
    if (url.startsWith(CANDIDATES)) return sites();
    throw new Error(url);
  }));
  const client = new QueryClient();
  render(<QueryClientProvider client={client}><HostSeamProvider value={seam}><PermissionDirectGrantForm open selectionContext="test" managedSystemNames={{}} activeGrants={[]} cacheReturnedGrant={vi.fn()} onOpenChange={vi.fn()} onCreated={vi.fn()} /></HostSeamProvider></QueryClientProvider>);
  const user = userEvent.setup();
  const pick = async (name: string, option: string | RegExp) => {
    fireEvent.keyDown(await screen.findByRole('combobox', { name }), { key: 'ArrowDown' });
    await user.click(await screen.findByRole('option', { name: option }));
  };
  await pick('대상자', /요청자/);
  await screen.findByRole('combobox', { name: '범위 종류' });
  return { user, pick, urls, client };
}

it('keeps the Site modes as they were when no declared right is granted per Site', async () => {
  const { pick, urls } = await openForm([workspace, read]);
  await pick('범위 종류', SITE_KIND);
  await pick('Site', 'S1');
  expect(screen.queryByRole('radio')).not.toBeInTheDocument();
  expect(urls.filter(url => url.startsWith(CANDIDATES))).toEqual([CANDIDATES]);
  expect(urls).not.toContain(DECLARED);
});

it('describes the options read before the missing room for a selected declared permission', async () => {
  const { user, pick, client } = await openForm([read, candidate(EDIT, kinds)]);
  await pick('범위 종류', 'Site·공정');
  await user.click(await screen.findByRole('radio', { name: /샘플 편집/ }));
  await pick('Site', 'S1');
  const submit = screen.getByRole('button', { name: '권한 부여' });
  const missingRoom = '샘플 편집 (ext.sample.edit) · 공정을 선택하세요.';
  expect(submit).toHaveAccessibleDescription(missingRoom);

  const queryKey = permissionGrantOptionsKey(ACTOR);
  await act(async () => { await client.invalidateQueries({ queryKey, refetchType: 'none' }); });
  expect(submit).toBeDisabled();
  expect(submit).toHaveAccessibleDescription('서버에서 허용한 권한 범위를 불러오는 중입니다.');
  expect(screen.getByTestId('direct-grant-selected')).toHaveTextContent(missingRoom);

  await act(async () => { await client.refetchQueries({ queryKey }); });
  expect(submit).toHaveAccessibleDescription(missingRoom);
});

it.each([
  ['Site', SITE_KIND, { scope_kind: 'site', scope_site: 'S1' }],
  ['process', 'Site·공정', { scope_kind: 'site_room', scope_site: 'S1', scope_room: 'R1' }],
])('grants the chosen declared right on a %s', async (_name, kind, target) => {
  const { user, pick, urls } = await openForm([workspace, read, candidate(EDIT, kinds)]);
  await pick('범위 종류', kind);
  const list = await screen.findByRole('radiogroup', { name: '권한' });
  expect(screen.getByText('권한', { selector: 'label' })).toBeVisible();
  expect(within(list).getAllByRole('radio').filter(radio => radio.getAttribute('aria-checked') === 'true')).toHaveLength(1);
  await pick('Site', 'S1');
  await user.click(await within(list).findByRole('radio', { name: /샘플 편집/ }));
  // Another right starts from no Site.
  await waitFor(() => expect(screen.getByRole('combobox', { name: 'Site' })).not.toHaveTextContent('S1'));
  await pick('Site', 'S1');
  if ('scope_room' in target) await pick('공정', 'R1');
  fireEvent.change(screen.getByLabelText('사유 · 필수'), { target: { value: '업무에 필요합니다' } });
  expect(screen.getByText(/선택: 샘플 편집.* · Site S1/)).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: '권한 부여' }));
  await waitFor(() => expect(mutations.single).toHaveBeenCalled());
  expect(mutations.single.mock.calls[0]?.[0].body).toEqual({ actor_id: ACTOR, capability: EDIT, ...target, reason: '업무에 필요합니다' });
  expect(urls).toContain(`${CANDIDATES}?capability=${EDIT}`);
});

it('keeps the checked permission in the footer while the Site and process are selected', async () => {
  const { user, pick } = await openForm([read, candidate(EDIT, kinds)]);
  await pick('범위 종류', 'Site·공정');
  const footer = screen.getByTestId('direct-grant-selected');
  expect(footer).toHaveTextContent('Site·공정 조회 · Site와 공정을 선택하세요.');

  await user.click(await screen.findByRole('radio', { name: /샘플 편집/ }));
  const permission = '샘플 편집 (ext.sample.edit)';
  expect(footer).toHaveTextContent(`${permission} · Site와 공정을 선택하세요.`);
  await pick('Site', 'S1');
  expect(footer).toHaveTextContent(`${permission} · 공정을 선택하세요.`);
  expect(screen.getByRole('button', { name: '권한 부여' })).toHaveAccessibleDescription(`${permission} · 공정을 선택하세요.`);
  await pick('공정', 'R1');
  expect(footer).toHaveTextContent(`${permission} · Site S1 · 공정 R1`);
});

it.each([
  ['could not be read', () => new Response('{}', { status: 500 }), 'Site·공정 후보를 불러오지 못했습니다.'],
  ['are none', () => Response.json({ sites: [] }), '선택할 수 있는 Site가 없습니다'],
])('says in the footer that the Sites %s, not to select one', async (_name, sites, notice) => {
  const { pick } = await openForm([read], [], sites);
  await pick('범위 종류', 'Site·공정');
  const footer = screen.getByTestId('direct-grant-selected');
  await waitFor(() => expect(footer).toHaveTextContent(`Site·공정 조회 · ${notice}`));
  expect(footer).not.toHaveTextContent('선택하세요');
  expect(screen.getByRole('button', { name: '권한 부여' })).toHaveAccessibleDescription(`Site·공정 조회 · ${notice}`);
});

it('says in the footer that nothing is left to select where a later read takes the chosen Site away', async () => {
  let sites: object[] = [{ site: 'S1', label: 'S1', siteGranted: false, rooms: [{ room: 'R1', granted: false }] }];
  const { pick, client } = await openForm([read], [], () => Response.json({ sites }));
  await pick('범위 종류', 'Site·공정');
  await pick('Site', 'S1');
  await pick('공정', 'R1');
  const footer = screen.getByTestId('direct-grant-selected');
  expect(footer).toHaveTextContent('Site·공정 조회 · Site S1 · 공정 R1');
  sites = [];
  await act(async () => { await client.invalidateQueries(); });
  const cause = 'Site·공정 조회 · 선택할 수 있는 Site가 없습니다';
  await waitFor(() => expect(footer).toHaveTextContent(cause));
  expect(screen.getByRole('button', { name: '권한 부여' })).toHaveAccessibleDescription(cause);
});

it('blocks the grant on a deny of the chosen right', async () => {
  const { user, pick } = await openForm([read, candidate(EDIT, { ...kinds, preflight: { state: 'deny_lift', deny_ids: [ACTOR], lift_route: '/admin/permissions/grants?tab=denies' } })]);
  await pick('범위 종류', SITE_KIND);
  await user.click(await screen.findByRole('radio', { name: /샘플 편집/ }));
  await pick('Site', 'S1');
  fireEvent.change(screen.getByLabelText('사유 · 필수'), { target: { value: '업무에 필요합니다' } });
  expect(screen.getByRole('button', { name: '권한 부여' })).toBeDisabled();
  expect(screen.getByText('현재 차단을 먼저 해제한 뒤 권한 부여를 다시 진행해야 합니다.')).toBeInTheDocument();
});

it('leaves the Site·process right of a group out of the batch', async () => {
  const group = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: '샘플 업무', description: null, kind: 'operator', owner: { actor_id: ACTOR, display_name: '작성자' }, capabilities: ['workspace.read', EDIT], shared_with: [], grant_count: 0, can_edit: true, updated_at: '2026-11-17T00:00:00.000Z' };
  const { user, pick } = await openForm([workspace, read, candidate(EDIT, kinds)], [group]);
  await user.click(await screen.findByRole('button', { name: '샘플 업무' }));
  await pick('권한 그룹에 적용할 시스템', '전체');
  expect(await screen.findByText(/부여할 수 없음 · 빠짐: 샘플 편집/, { selector: 'p.text-xs' })).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('사유 · 필수'), { target: { value: '업무에 필요합니다' } });
  await user.click(screen.getByRole('button', { name: '권한 부여' }));
  await waitFor(() => expect(mutations.batch).toHaveBeenCalled());
  expect(mutations.batch.mock.calls[0]?.[0].body.items).toEqual([{ capability: 'workspace.read' }]);
});

const SCOPE_KEY = [...permissionScopeCandidatesKey, EDIT];
const OPTIONS_KEY = permissionGrantOptionsKey(ACTOR);
const SCOPE_LOADING = 'Site·공정 후보를 불러오는 중입니다.';
const SCOPE_FAILURE = 'Site·공정 후보를 불러오지 못했습니다.';
const OPTIONS_LOADING = '서버에서 허용한 권한 범위를 불러오는 중입니다.';
const OPTIONS_FAILURE = '권한 범위를 불러오지 못했습니다.';
const SELECTION = '선택: 샘플 편집 (ext.sample.edit) · Site S1 · 공정 R1';
const REASON = '업무에 필요합니다';
const reasonField = () => screen.getByLabelText('사유 · 필수');

async function openRoomGrant() {
  const { user, pick, client } = await openForm([read, candidate(EDIT, kinds)]);
  await pick('범위 종류', 'Site·공정');
  await user.click(await screen.findByRole('radio', { name: /샘플 편집/ }));
  await pick('Site', 'S1');
  await pick('공정', 'R1');
  fireEvent.change(reasonField(), { target: { value: REASON } });
  const submit = screen.getByRole('button', { name: '권한 부여' });
  await waitFor(() => expect(submit).toBeEnabled());
  return { user, client, submit };
}

async function expectClosed(submit: HTMLElement, description: string, footer = SELECTION) {
  await waitFor(() => expect(submit).toHaveAccessibleDescription(description));
  expect(submit).toBeDisabled();
  expect(screen.getByTestId('direct-grant-selected')).toHaveTextContent(footer);
  expect(reasonField()).toHaveValue(REASON);
  await act(async () => { fireEvent.click(submit); });
  expect(mutations.single).not.toHaveBeenCalled();
  expect(mutations.batch).not.toHaveBeenCalled();
}

function holdResponse() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>(release => { resolve = release; });
  return { promise, resolve };
}

function expectRoomChoice() {
  expect(screen.getByRole('combobox', { name: 'Site' })).toHaveTextContent('S1');
  expect(screen.getByRole('combobox', { name: '공정' })).toHaveTextContent('R1');
}

it('closes on a failed catalog refresh and retries with the same Site and process', async () => {
  const { user, client, submit } = await openRoomGrant();
  vi.mocked(fetch).mockResolvedValueOnce(new Response('{}', { status: 500 }));
  await act(async () => { await client.invalidateQueries({ queryKey: SCOPE_KEY }); });
  expect(await screen.findByRole('alert')).toHaveTextContent(SCOPE_FAILURE);
  expect(screen.queryByRole('combobox', { name: '공정' })).toBeNull();
  const failure = `샘플 편집 (ext.sample.edit) · ${SCOPE_FAILURE}`;
  await expectClosed(submit, failure, failure);
  await user.click(screen.getByRole('button', { name: '다시 시도' }));
  await waitFor(() => expect(submit).toBeEnabled());
  expectRoomChoice();
  await user.click(submit);
  expect(mutations.single.mock.calls[0]?.[0].body).toMatchObject({
    capability: EDIT, scope_site: 'S1', scope_room: 'R1', reason: REASON,
  });
});

it('keeps the same focused picker through refresh and releases the grant when it settles', async () => {
  const { client, submit } = await openRoomGrant();
  const focusedRoom = screen.getByRole('combobox', { name: '공정' });
  focusedRoom.focus();
  const held = holdResponse();
  const fetchScope = vi.mocked(fetch).getMockImplementation();
  if (!fetchScope) throw new Error('Scope response fixture was not installed');
  vi.mocked(fetch).mockReturnValueOnce(held.promise);
  let refresh: Promise<void> | undefined;
  await act(async () => { refresh = client.invalidateQueries({ queryKey: SCOPE_KEY }); });
  expectRoomChoice();
  expect(focusedRoom).toHaveFocus();
  await expectClosed(submit, SCOPE_LOADING);
  await act(async () => {
    held.resolve(await fetchScope(`${CANDIDATES}?capability=${EDIT}`));
    await refresh;
  });
  await waitFor(() => expect(submit).toBeEnabled());
  expect(focusedRoom).toHaveFocus();
  expectRoomChoice();
});

it('closes on an idle invalidation even though the selected process is still displayed', async () => {
  const { client, submit } = await openRoomGrant();
  await act(async () => { await client.invalidateQueries({ queryKey: SCOPE_KEY, refetchType: 'none' }); });
  expectRoomChoice();
  await expectClosed(submit, SCOPE_LOADING);
});

it.each(['options', 'scope'] as const)('waits for both reads when %s settles first', async (first) => {
  const { client, submit } = await openRoomGrant();
  const options = holdResponse();
  const scope = holdResponse();
  const respond = vi.mocked(fetch).getMockImplementation();
  if (!respond) throw new Error('Grant response fixture was not installed');
  const optionsPath = `/permissions/grant-options?actor_id=${ACTOR}`;
  const scopePath = `${CANDIDATES}?capability=${EDIT}`;
  vi.mocked(fetch).mockImplementation((input, init) => {
    if (String(input) === scopePath) return scope.promise;
    if (String(input).includes('grant-options')) return options.promise;
    return respond(input, init);
  });
  await act(async () => {
    void client.invalidateQueries({ queryKey: OPTIONS_KEY });
    void client.invalidateQueries({ queryKey: SCOPE_KEY });
  });
  expectRoomChoice();
  await expectClosed(submit, OPTIONS_LOADING);
  await act(async () => {
    if (first === 'options') options.resolve(await respond(optionsPath));
    else scope.resolve(await respond(scopePath));
  });
  expectRoomChoice();
  await expectClosed(submit, first === 'options' ? SCOPE_LOADING : OPTIONS_LOADING);
  await act(async () => {
    if (first === 'options') scope.resolve(await respond(scopePath));
    else options.resolve(await respond(optionsPath));
  });
  await waitFor(() => expect(submit).toBeEnabled());
  expectRoomChoice();
});

it('describes a failed options refresh while keeping a confirmed process visible', async () => {
  const { client, submit } = await openRoomGrant();
  vi.mocked(fetch).mockResolvedValueOnce(new Response('{}', { status: 500 }));
  await act(async () => { await client.invalidateQueries({ queryKey: OPTIONS_KEY }); });
  expectRoomChoice();
  await expectClosed(submit, OPTIONS_FAILURE);
});

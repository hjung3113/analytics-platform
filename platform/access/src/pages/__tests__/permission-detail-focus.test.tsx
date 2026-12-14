import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { featureQueryClient } from '@ap/feature-bridge';
import { setFeatureApi } from '@ap/feature-bridge/feature-api';
import { LAZY_MOUNT_WAIT, resetFeatureSessionForTests } from '@ap/feature-bridge/testing';
import { memoryStorage } from '@ap/kernel/testing';
import { mountAt, warmPages } from '../../test-support';

const ID = '11111111-1111-4111-8111-111111111111';
const ACTOR = '22222222-2222-4222-8222-222222222222';
const GROUP = '33333333-3333-4333-8333-333333333333';
const CREATED = '2026-11-27T00:00:00.000Z';

function mount(path: string) {
  mountAt(path, { extra: <main id="platform-main" tabIndex={-1} /> });
  Object.assign(screen.getByRole('main'), { scrollTo: vi.fn() });
}

beforeAll(() => Promise.all([warmPages(), import('../FeatureDepartmentRules')]), 60_000);
beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  resetFeatureSessionForTests();
  setFeatureApi({ basePath: '/api/features', onSessionLost: vi.fn() });
});
afterEach(() => {
  cleanup();
  setFeatureApi(null);
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

it('returns focus to main when deleting the selected department rule', async () => {
  const rule = {
    id: ID, department: '설비기술팀', permission_group_id: GROUP, group_name: '설비 조회',
    scope_kind: 'managed_system', includes_managed_system: true,
    managed_system_id: null, scope_site: null, scope_room: null, created_by_actor_id: ACTOR, created_at: CREATED,
  };
  let removed = false;
  let releaseRefresh!: () => void;
  const refreshed = new Promise<void>(resolve => { releaseRefresh = resolve; });
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname } = new URL(String(input), 'http://localhost');
    if (pathname.endsWith('/me/permissions/check')) return Response.json({ state: 'approved', decision: { allow: true } });
    if (pathname.endsWith(`/permissions/department-rules/${ID}`) && init?.method === 'DELETE') {
      removed = true;
      return new Response(null, { status: 204 });
    }
    if (pathname.endsWith('/permissions/department-rules')) {
      if (removed) await refreshed;
      return Response.json({ items: removed ? [] : [rule] });
    }
    if (pathname.endsWith('/actors/resolve')) return Response.json({ actors: [], teams: [] });
    return Response.json({ items: [] });
  }));
  mount('/operations/department-rules');

  const row = await screen.findByRole('button', { name: /설비기술팀/ }, LAZY_MOUNT_WAIT);
  row.focus();
  act(() => row.click());
  const drawer = within(await screen.findByRole('dialog', { name: '설비기술팀' }));
  const remove = drawer.getByRole('button', { name: '규칙 삭제' });
  remove.focus();
  act(() => remove.click());
  await waitFor(() => expect(removed).toBe(true));
  await act(async () => { releaseRefresh(); });

  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await waitFor(() => expect(row.isConnected).toBe(false));
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('main')));
});

it('returns focus to main when a 403 dismisses the selected grant', async () => {
  const grant = {
    id: ID, actor_id: ACTOR, capability: 'workspace.read', managed_system_id: null,
    granted_by_actor_id: ACTOR, granted_at: CREATED, expires_at: null,
  };
  let denied = false;
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const { pathname } = new URL(String(input), 'http://localhost');
    if (pathname.endsWith('/me/permissions/check')) {
      return Response.json({ state: denied ? 'blocked_non_requestable' : 'approved', decision: { allow: !denied } });
    }
    if (pathname.endsWith('/permissions/grants')) {
      if (denied) return Response.json({ code: 'permission.denied', message: 'denied' }, { status: 403 });
      return Response.json({ items: [grant] });
    }
    if (pathname.endsWith('/actors')) return Response.json({ actors: [] });
    return Response.json({ items: [] });
  }));
  mount('/operations/permission-grants');

  const list = await screen.findByTestId('permission-grants-list', undefined, LAZY_MOUNT_WAIT);
  const row = await within(list).findByRole('button');
  row.focus();
  act(() => row.click());
  const close = await within(await screen.findByRole('dialog')).findByRole('button', { name: '상세 닫기' });
  expect(document.activeElement).toBe(close);

  denied = true;
  await act(() => featureQueryClient.refetchQueries({ queryKey: ['permission-grants', 'admin'] }));

  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(row.isConnected).toBe(false);
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('main')));
});

it.each(['reason', 'retry', 'elsewhere'])('handles focus from %s when a 403 dismisses the batch', async focused => {
  let denied = false;
  const grant = {
    id: ID, actor_id: ACTOR, capability: 'workspace.read', managed_system_id: null,
    granted_by_actor_id: ACTOR, granted_at: CREATED, expires_at: null,
  };
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const { pathname } = new URL(String(input), 'http://localhost');
    if (pathname.endsWith('/me/permissions/check')) {
      return Response.json({ state: denied ? 'blocked_non_requestable' : 'approved', decision: { allow: !denied } });
    }
    if (pathname.endsWith('/permissions/grants')) {
      return denied
        ? Response.json({ code: 'permission.denied' }, { status: 403 })
        : Response.json({ items: [grant] });
    }
    if (pathname.endsWith('/revoke')) return Response.json({}, { status: 503 });
    return Response.json({ items: [] });
  }));
  mountAt('/operations/permission-grants', {
    extra: <main id="platform-main" tabIndex={-1}><button type="button">Outside the grants list</button></main>,
  });
  Object.assign(screen.getByRole('main'), { scrollTo: vi.fn() });

  const box = await screen.findByRole('checkbox', undefined, LAZY_MOUNT_WAIT);
  fireEvent.click(box);
  expect(screen.queryByRole('dialog')).toBeNull();
  const reason = screen.getByRole('textbox', { name: '사유' });
  reason.focus();
  let focusedControl = reason;
  if (focused === 'retry') {
    fireEvent.change(reason, { target: { value: '접근 검토' } });
    fireEvent.click(screen.getByRole('button', { name: '1개 권한 회수' }));
    focusedControl = await screen.findByRole('button', { name: '실패한 행만 다시 시도' });
    focusedControl.focus();
  }
  const main = screen.getByRole('main');
  const outside = screen.getByRole('button', { name: 'Outside the grants list' });
  if (focused === 'elsewhere') outside.focus();
  expect(document.activeElement).toBe(focused === 'elsewhere' ? outside : focusedControl);

  denied = true;
  await act(() => featureQueryClient.refetchQueries({ queryKey: ['permission-grants', 'admin'] }));
  await waitFor(() => expect(focusedControl.isConnected).toBe(false));
  const destination = focused === 'elsewhere' ? outside : main;
  await waitFor(() => expect(document.activeElement).toBe(destination));
});

it.each([1, 2])('closes and returns focus to main after delete confirmation despite a failed list refresh (%s activations)', async activations => {
  const rule = {
    id: ID, department: '설비기술팀', permission_group_id: GROUP, group_name: '설비 조회',
    scope_kind: 'managed_system', includes_managed_system: true,
    managed_system_id: null, scope_site: null, scope_room: null, created_by_actor_id: ACTOR, created_at: CREATED,
  };
  const other = { ...rule, id: '44444444-4444-4444-8444-444444444444', department: '공정기술팀' };
  let failRefresh!: (response: Response) => void;
  const failedRefresh = new Promise<Response>(resolve => { failRefresh = resolve; });
  let deletes = 0;
  let refreshes = 0;
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname } = new URL(String(input), 'http://localhost');
    if (pathname.endsWith('/me/permissions/check')) return Response.json({ state: 'approved', decision: { allow: true } });
    if (pathname.endsWith(`/permissions/department-rules/${ID}`) && init?.method === 'DELETE') {
      deletes += 1;
      return new Response(null, { status: 204 });
    }
    if (pathname.endsWith('/permissions/department-rules')) {
      if (!deletes) return Response.json({ items: [rule, other] });
      refreshes += 1;
      if (refreshes === 1) return failedRefresh;
      return Response.json({ items: [other] });
    }
    if (pathname.endsWith('/actors/resolve')) return Response.json({ actors: [], teams: [] });
    return Response.json({ items: [] });
  }));
  mount('/operations/department-rules');

  const row = await screen.findByRole('button', { name: /설비기술팀/ }, LAZY_MOUNT_WAIT);
  row.focus();
  act(() => row.click());
  const drawer = within(await screen.findByRole('dialog', { name: '설비기술팀' }));
  const remove = drawer.getByRole('button', { name: '규칙 삭제' });
  remove.focus();
  act(() => { for (let index = 0; index < activations; index += 1) remove.click(); });

  const key = ['permission-department-rules'];
  function expectClosedAndFocused() {
    expect(row.isConnected).toBe(false);
    expect(screen.getByRole('button', { name: /공정기술팀/ }).isConnected).toBe(true);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('main'));
  }
  try {
    await waitFor(() => expect(refreshes).toBe(1));
    await waitFor(expectClosedAndFocused);
    expect(deletes).toBe(1);
  } finally {
    await act(async () => failRefresh(Response.json({ code: 'internal.error', message: 'failed' }, { status: 500 })));
  }
  await waitFor(() => expect(featureQueryClient.getQueryState(key)?.status).toBe('error'));
  await screen.findByRole('button', { name: '다시 시도' });
  expectClosedAndFocused();

  await act(() => featureQueryClient.refetchQueries({ queryKey: key }));
  expect(featureQueryClient.getQueryState(key)?.status).toBe('success');
  expect(refreshes).toBe(2);
  await waitFor(() => expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull());
  expectClosedAndFocused();
});

it('adds no workspace-actors request when opening, closing and reopening grant or deny detail, and clears login IDs on a refused refresh', async () => {
  const grant = {
    id: ID, actor_id: ACTOR, capability: 'workspace.read', managed_system_id: null,
    granted_by_actor_id: GROUP, granted_at: CREATED, expires_at: null,
  };
  const deny = {
    id: '55555555-5555-4555-8555-555555555555', actor_id: ACTOR, capability: 'finding.manage',
    managed_system_id: null, reason: '외부 공유 차단', created_by_actor_id: GROUP, created_at: CREATED,
  };
  let actorCalls = 0;
  let refuseActors = false;
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const { pathname } = new URL(String(input), 'http://localhost');
    if (pathname.endsWith('/me/permissions/check')) return Response.json({ state: 'approved', decision: { allow: true } });
    if (pathname.endsWith('/permissions/grants')) return Response.json({ items: [grant] });
    if (pathname.endsWith('/permissions/denies')) return Response.json({ items: [deny] });
    if (pathname.endsWith('/actors')) {
      actorCalls += 1;
      if (refuseActors) return Response.json({ code: 'permission.denied', message: 'denied' }, { status: 403 });
      return Response.json({
        actors: [
          { id: ACTOR, display_name: '김대상', email: 'target.kim@example.com', role_level: 'user', actor_type: 'internal_member' },
          { id: GROUP, display_name: '', email: 'grantor.only@example.com', role_level: 'admin', actor_type: 'internal_member' },
        ],
      });
    }
    return Response.json({ items: [] });
  }));
  mount('/operations/permission-grants');

  const list = await screen.findByTestId('permission-grants-list', undefined, LAZY_MOUNT_WAIT);
  const row = await within(list).findByRole('button', { name: /김대상/ });
  expect(actorCalls).toBe(1);

  act(() => row.click());
  const firstDialog = within(await screen.findByRole('dialog'));
  expect(firstDialog.getByText('target.kim')).toBeTruthy();
  expect(firstDialog.getByText('grantor.only')).toBeTruthy();
  expect(actorCalls).toBe(1);

  act(() => firstDialog.getByRole('button', { name: '상세 닫기' }).click());
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

  act(() => row.click());
  const reopenedDialog = within(await screen.findByRole('dialog'));
  expect(reopenedDialog.getByText('target.kim')).toBeTruthy();
  expect(actorCalls).toBe(1);

  refuseActors = true;
  await act(() => featureQueryClient.refetchQueries({ queryKey: ['actors', 'workspace', 'current'] }));
  expect(actorCalls).toBe(2);
  await waitFor(() => {
    expect(reopenedDialog.queryByText('target.kim')).toBeNull();
    expect(reopenedDialog.queryByText('grantor.only')).toBeNull();
    expect(reopenedDialog.getAllByText('이름 확인 불가').length).toBeGreaterThanOrEqual(2);
  });

  refuseActors = false;
  await act(() => featureQueryClient.refetchQueries({ queryKey: ['actors', 'workspace', 'current'] }));
  expect(actorCalls).toBe(3);

  act(() => reopenedDialog.getByRole('button', { name: '상세 닫기' }).click());
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  act(() => screen.getByRole('tab', { name: /차단/ }).click());
  const denyRow = await within(list).findByRole('button', { name: /김대상/ });
  act(() => denyRow.click());
  const denyDialog = within(await screen.findByRole('dialog'));
  expect(denyDialog.getByText('target.kim')).toBeTruthy();
  expect(denyDialog.getByText('grantor.only')).toBeTruthy();
  expect(actorCalls).toBe(3);
  act(() => denyDialog.getByRole('button', { name: '상세 닫기' }).click());
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  act(() => denyRow.click());
  await screen.findByRole('dialog');
  expect(actorCalls).toBe(3);
});

it('shows «…» in the grant detail while the initial workspace-actors read is pending and resolves without a second request', async () => {
  const grant = {
    id: ID, actor_id: ACTOR, capability: 'workspace.read', managed_system_id: null,
    granted_by_actor_id: GROUP, granted_at: CREATED, expires_at: null,
  };
  let actorCalls = 0;
  let releaseActors!: (response: Response) => void;
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const { pathname } = new URL(String(input), 'http://localhost');
    if (pathname.endsWith('/me/permissions/check')) return Response.json({ state: 'approved', decision: { allow: true } });
    if (pathname.endsWith('/permissions/grants')) return Response.json({ items: [grant] });
    if (pathname.endsWith('/actors')) {
      actorCalls += 1;
      return new Promise<Response>(resolve => { releaseActors = resolve; });
    }
    return Response.json({ items: [] });
  }));
  mount(`/operations/permission-grants?focus=${ID}`);

  const dialog = within(await screen.findByRole('dialog', undefined, LAZY_MOUNT_WAIT));
  expect(dialog.getAllByText('…').length).toBeGreaterThanOrEqual(2);
  expect(dialog.queryByText('이름 확인 불가')).toBeNull();
  expect(actorCalls).toBe(1);

  await act(async () => {
    releaseActors(Response.json({
      actors: [
        { id: ACTOR, display_name: '김대상', email: 'target.kim@example.com', role_level: 'user', actor_type: 'internal_member' },
        { id: GROUP, display_name: '', email: 'grantor.only@example.com', role_level: 'admin', actor_type: 'internal_member' },
      ],
    }));
  });

  await waitFor(() => {
    expect(dialog.getByText('김대상')).toBeTruthy();
    expect(dialog.getByText('target.kim')).toBeTruthy();
    expect(dialog.getByText('grantor.only')).toBeTruthy();
  });
  expect(actorCalls).toBe(1);
});

import { StrictMode, Suspense, useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { KernelFormSurfaceHost } from '@ap/components';
import { featureQueryClient, setFeatureApi } from '@ap/feature-bridge';
import { settleFetch } from '@ap/feature-bridge/testing';
import { I18nProvider, PlatformProvider, usePlatform } from '@ap/kernel';
import { PaneScreenProvider, useHostPlatform, useLeaveRequest } from '@ap/kernel/host';
import { memoryStorage, testAdapter, testSession } from '@ap/kernel/testing';
import { DetailPanelSlotProvider, useDetailPanelSlotHost } from '@ap/ui';
import { EQUIPMENT_AXES } from '../../equipmentAxes';
import { registry } from '../../menus';

const ID_A = '11111111-1111-4111-8111-111111111111';
const ID_B = '22222222-2222-4222-8222-222222222222';
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { 'Content-Type': 'application/json' },
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

function stubFetch(handle: (url: string, method: string, init?: RequestInit) => Promise<Response>) {
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
    handle(String(input), init?.method ?? 'GET', init)));
}

const systems = ([[ID_A, 'Alpha'], [ID_B, 'Beta']] as const).map(([id, name]) => ({
  id, workspace_id: ID_A, slug: name.toLowerCase(), name, archived_at: null,
  external_key: null, default_owner_actor_id: null, default_owner_team_id: null,
  default_reviewer_actor_id: null, default_reviewer_team_id: null,
  archived_by_actor_id: null, created_at: '2026-11-17T00:00:00Z', updated_at: '2026-11-17T00:00:00Z',
}));

async function chooseSystem(name: string) {
  const scroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView');
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() });
  onTestFinished(() => {
    if (scroll) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', scroll);
    else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
  });
  fireEvent.click(await screen.findByRole('combobox', { name: '시스템' }));
  fireEvent.click(await screen.findByRole('option', { name }));
}

function switchableAdapter(initialUser: string, { featureAccess = false } = {}) {
  const listeners = new Set<() => void>();
  const sessionOf = (id: string) => testSession(featureAccess ? ['platform:view', 'features:access'] : ['platform:view'], { user: { id } });
  let session = sessionOf(initialUser);
  const adapter = testAdapter({
    session: () => session,
    subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
  });
  return {
    adapter,
    setUser: (id: string) => { session = sessionOf(id); },
    notify: () => listeners.forEach(listener => listener()),
  };
}

function TestRoutes() {
  const { route } = usePlatform();
  const Page = route?.menu.component;
  return route && Page && <Suspense fallback={null}><Page key={route.menu.id} params={route.params} /></Suspense>;
}

function LeaveQuestion() {
  const request = useLeaveRequest();
  return request && <div role="alertdialog" aria-label="Discard draft?">
    <button onClick={request.cancel}>Stay</button>
    <button onClick={request.confirm}>Leave</button>
  </div>;
}

beforeEach(() => { vi.stubGlobal('localStorage', memoryStorage()); });
afterEach(() => {
  cleanup();
  setFeatureApi(null);
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

describe('Permission request exit and draft lifecycle', () => {
  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  });
  const group = {
    id: ID_A, name: 'Workspace readers', description: null, kind: 'personal',
    owner: { actor_id: ID_B, display_name: 'Owner' }, capabilities: ['workspace.read'],
    shared_with: [], grant_count: null, can_edit: false, updated_at: '2026-11-17T00:00:00Z',
  };
  const reason = () => screen.getByRole('textbox', { name: /사유/ });
  function Leave() {
    const { navigate } = usePlatform();
    return <button onClick={() => navigate('/notifications')}>Go elsewhere</button>;
  }
  function RequestLocation({ main }: { main: boolean }) {
    const { setGlobal } = useHostPlatform();
    const [paneId, setPaneId] = useState('first-pane');
    return <>
      <button onClick={() => setGlobal({ scopeId: 'other-scope' })}>Change Scope</button>
      <button onClick={() => setPaneId('second-pane')}>Change pane</button>
      {main ? <TestRoutes /> : (
        <PaneScreenProvider paneId={paneId} screen={{ menuId: 'permission-requests', params: {}, query: 'capability=workspace.read' }}
          onChange={() => {}} onLeave={() => {}}>
          <TestRoutes />
        </PaneScreenProvider>
      )}
      <Leave />
    </>;
  }
  function mountRequest(query: string, options: {
    waitForMe?: () => Promise<void> | undefined;
    post?: (body: unknown) => Response;
    systems?: typeof systems;
    linkedGroup?: () => Promise<void>;
    check?: () => Promise<void>;
    meStatus?: () => number;
    declared?: () => Promise<Response>;
    alreadyHeld?: () => boolean;
    inPane?: boolean;
  } = {}) {
    setFeatureApi({ basePath: '/api/features', onSessionLost: vi.fn() });
    const session = switchableAdapter('developer');
    stubFetch(async (url, method, init) => {
      const { pathname } = new URL(url, window.location.origin);
      if (method === 'POST') return options.post?.(typeof init?.body === 'string' ? JSON.parse(init.body) : undefined) ?? json({}, 400);
      switch (pathname) {
        case '/api/features/me':
          await options.waitForMe?.();
          return json({ actor: { id: 'developer', external_id: 'developer', email: '', display_name: 'Developer', role_level: 'developer' }, workspace_id: 'workspace' }, options.meStatus?.());
        case '/api/features/managed-systems':
          return json({ items: options.systems ?? [], total: options.systems?.length ?? 0 });
        case '/api/features/me/permissions/declared-capabilities':
          return options.declared?.() ?? json({ items: [] });
        case '/api/features/permission-groups':
          return json({ items: [group] });
        case `/api/features/permission-groups/${ID_A}`:
          await options.linkedGroup?.();
          return json(group);
        case '/api/features/me/permissions/check': {
          const allow = options.alreadyHeld?.() ?? false;
          await options.check?.();
          return json({ state: 'request_access', decision: { allow } });
        }
        case '/api/features/permission-requests/mine':
          return json({ requests: [] });
        default:
          return json({});
      }
    });
    window.history.replaceState(null, '', `/permission-requests?${query}`);
    render(<StrictMode><I18nProvider><PlatformProvider adapter={session.adapter} registry={registry} equipmentAxes={EQUIPMENT_AXES}>
      <KernelFormSurfaceHost><RequestLocation main={!options.inPane} /><LeaveQuestion /></KernelFormSurfaceHost>
    </PlatformProvider></I18nProvider></StrictMode>);
    return session;
  }

  it.each(['untouched', 'edited'])('uses the linked group as the clean exit baseline (%s)', async state => {
    mountRequest(`permissionGroup=${ID_A}`);
    const capability = await screen.findByRole('checkbox', { name: '전체 읽기' });
    await waitFor(() => expect(capability.getAttribute('aria-checked')).toBe('true'));
    if (state === 'edited') {
      fireEvent.change(reason(), { target: { value: 'An explanation' } });
      fireEvent.keyDown(reason(), { key: 'Escape' });
      fireEvent.click(screen.getByRole('button', { name: '버리기' }));
      expect((reason() as HTMLTextAreaElement).value).toBe('');
      expect(capability.getAttribute('aria-checked')).toBe('true');
      fireEvent.change(reason(), { target: { value: 'Changed again' } });
    }
    fireEvent.click(screen.getByRole('button', { name: 'Go elsewhere' }));
    expect(window.location.pathname).toBe(state === 'untouched' ? '/notifications' : '/permission-requests');
    expect(screen.queryByRole('alertdialog', { name: 'Discard draft?' }) !== null).toBe(state === 'edited');
  });

  it('keeps an untouched linked group clean when its server exclusions are refreshed', async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let alreadyHeld = false;
    mountRequest(`permissionGroup=${ID_A}`, {
      alreadyHeld: () => alreadyHeld,
      declared: async () => {
        await gate;
        return json({ items: [{ id: 'ext.example.read', display_name: 'Declared read', sensitive: false, requestable: true }] });
      },
    });
    const capability = await screen.findByRole('checkbox', { name: '전체 읽기' });
    await waitFor(() => expect(capability.getAttribute('aria-checked')).toBe('true'));
    alreadyHeld = true;
    release();
    await settleFetch(vi.mocked(fetch), '/declared-capabilities');
    await waitFor(() => expect(screen.getByRole('checkbox', { name: '전체 읽기' }).getAttribute('aria-checked')).toBe('false'));
    fireEvent.click(screen.getByRole('button', { name: 'Go elsewhere' }));
    expect(window.location.pathname).toBe('/notifications');
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('keeps a manual capability and its System when a linked group resolves late', async () => {
    const link = deferred();
    const post = vi.fn(() => json({}, 409));
    mountRequest(`permissionGroup=${ID_A}`, { linkedGroup: () => link.promise, systems, post });
    fireEvent.click(await screen.findByRole('checkbox', { name: 'VOC 분류' }));
    link.resolve();
    await settleFetch(vi.mocked(fetch), '/me/permissions/check');

    expect(screen.getByRole('checkbox', { name: '전체 읽기' }).getAttribute('aria-checked')).toBe('false');
    await chooseSystem('Beta');
    fireEvent.change(reason(), { target: { value: 'For Beta' } });
    fireEvent.click(screen.getByRole('button', { name: '요청 보내기' }));
    await waitFor(() => expect(post).toHaveBeenCalledExactlyOnceWith({
      requested_capability: 'voc.triage', requested_managed_system_id: ID_B, reason: 'For Beta',
    }));
    await waitFor(() => expect(screen.getByRole('button', { name: '요청 보내기' }).getAttribute('aria-busy')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Go elsewhere' }));
    expect(screen.getByRole('alertdialog', { name: 'Discard draft?' })).toBeTruthy();
  });

  it('resolves the linked group against capabilities that change during its first access check', async () => {
    const firstCheck = deferred();
    const declared = deferred();
    const check = vi.fn().mockImplementationOnce(() => firstCheck.promise);
    let alreadyHeld = true;
    mountRequest(`permissionGroup=${ID_A}`, {
      check,
      alreadyHeld: () => alreadyHeld,
      declared: async () => {
        await declared.promise;
        return json({ items: [{ id: 'ext.example.read', display_name: 'Declared read', sensitive: false, requestable: true }] });
      },
    });
    await waitFor(() => expect(check).toHaveBeenCalledTimes(1));
    alreadyHeld = false;
    declared.resolve();
    await waitFor(() => expect(featureQueryClient.getQueryState(['permissions', 'declared-capabilities'])?.status).toBe('success'));
    await act(async () => { await new Promise<void>(resolve => { setTimeout(resolve, 0); }); });
    firstCheck.resolve();
    await settleFetch(vi.mocked(fetch), '/me/permissions/check');

    expect(screen.getByRole('checkbox', { name: '전체 읽기' }).getAttribute('aria-checked')).toBe('true');
  });

  it('keeps a changed System reason out of the ready opener after reconnect', async () => {
    const post = vi.fn(() => json({}, 409));
    const session = mountRequest(`capability=voc.read&managedSystem=${ID_A}`, { systems, post });
    await chooseSystem('Beta');
    fireEvent.change(reason(), { target: { value: 'Reason for Beta' } });
    expect((reason() as HTMLTextAreaElement).value).toBe('Reason for Beta');

    act(() => session.notify());
    await settleFetch(vi.mocked(fetch), '/managed-systems');
    await waitFor(() => expect(screen.getByRole('combobox', { name: '시스템' }).textContent).toContain('Alpha'));
    expect((reason() as HTMLTextAreaElement).value).toBe('');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '요청 보내기' })); });
    expect(reason().getAttribute('aria-invalid')).toBe('true');
    expect(post).not.toHaveBeenCalled();
  });

  it('masks the edited reason when the current access read fails after restoration', async () => {
    let meStatus = 200;
    const session = mountRequest('capability=workspace.read', { meStatus: () => meStatus });
    await screen.findByRole('heading', { name: '새 권한 요청' });
    fireEvent.change(reason(), { target: { value: 'From an earlier session' } });
    act(() => session.notify());
    await screen.findByText('이전에 작성하던 내용을 불러왔습니다.');
    fireEvent.change(reason(), { target: { value: 'From an earlier session, edited' } });

    meStatus = 403;
    await act(async () => {
      await featureQueryClient.invalidateQueries({ queryKey: ['me'], exact: true });
    });
    await waitFor(() => expect((reason() as HTMLTextAreaElement).value).toBe(''));
    expect(screen.queryByText('이전에 작성하던 내용을 불러왔습니다.')).toBeNull();
  });

  it.each(['same user', 'different user'])('restores a request reason only after current access and only for the same user (%s)', async owner => {
    let release!: () => void;
    let gate: Promise<void> | undefined;
    const session = mountRequest('capability=workspace.read', { waitForMe: () => gate });
    await screen.findByRole('heading', { name: '새 권한 요청' });
    await settleFetch(vi.mocked(fetch), '/api/features/me');
    fireEvent.change(reason(), { target: { value: 'Unfinished reason' } });
    expect((reason() as HTMLTextAreaElement).value).toBe('Unfinished reason');
    gate = new Promise<void>(resolve => { release = resolve; });
    if (owner === 'different user') session.setUser('next-user');
    act(() => session.notify());
    expect((reason() as HTMLTextAreaElement).value).toBe('');
    expect(screen.queryByText('이전에 작성하던 내용을 불러왔습니다.')).toBeNull();
    await act(async () => release());
    await settleFetch(vi.mocked(fetch), '/api/features/me');
    await waitFor(() => expect((reason() as HTMLTextAreaElement).value).toBe(owner === 'same user' ? 'Unfinished reason' : ''));
    if (owner === 'same user') {
      expect(await screen.findByText('이전에 작성하던 내용을 불러왔습니다.')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: '버리기' }));
      expect((reason() as HTMLTextAreaElement).value).toBe('');
    }
  });

  it.each([
    { change: 'Scope', inPane: false },
    { change: 'pane', inPane: true },
  ])('clears a reason when the same request moves to another $change', async ({ change, inPane }) => {
    mountRequest('capability=workspace.read', { inPane });
    await screen.findByRole('heading', { name: '새 권한 요청' });
    fireEvent.change(reason(), { target: { value: 'Only in this location' } });
    expect((reason() as HTMLTextAreaElement).value).toBe('Only in this location');
    fireEvent.click(screen.getByRole('button', { name: `Change ${change}` }));
    await waitFor(() => expect((reason() as HTMLTextAreaElement).value).toBe(''));
    expect(screen.queryByText('이전에 작성하던 내용을 불러왔습니다.')).toBeNull();
  });

  it('restores the reason after a feature 401 unmounts the form before the session reconnects', async () => {
    const session = mountRequest('capability=workspace.read', {
      post: () => json({ code: 'auth.expired', message: 'Expired' }, 401),
    });
    await screen.findByRole('heading', { name: '새 권한 요청' });
    fireEvent.change(reason(), { target: { value: 'Resume after expiry' } });
    fireEvent.click(screen.getByRole('button', { name: '요청 보내기' }));
    await waitFor(() => expect(screen.queryByRole('textbox', { name: /사유/ })).toBeNull());
    act(() => session.notify());
    await screen.findByRole('heading', { name: '새 권한 요청' });
    await waitFor(() => expect((reason() as HTMLTextAreaElement).value).toBe('Resume after expiry'));
  });
});

it('keeps a changed System purpose out of a reopened milestone under the same opener', async () => {
  function DetailSlot() {
    const { ref } = useDetailPanelSlotHost();
    return <aside ref={ref} />;
  }
  setFeatureApi({ basePath: '/api/features', onSessionLost: vi.fn() });
  const session = switchableAdapter('developer', { featureAccess: true });
  stubFetch(async url => {
    switch (new URL(url, window.location.origin).pathname) {
      case '/api/features/me':
        return json({ actor: { id: 'developer', external_id: 'developer', email: '', display_name: 'Developer', role_level: 'developer' }, workspace_id: ID_A });
      case '/api/features/me/permissions/check':
        return json({ state: 'approved', decision: { allow: true } });
      case '/api/features/managed-systems':
        return json({ items: systems, total: systems.length });
      case '/api/features/actors':
        return json({ actors: [] });
      case '/api/features/milestones':
        return json({ items: [] });
      default:
        return json({ items: [], total: 0 });
    }
  });
  window.history.replaceState(null, '', `/flow/milestones?managedSystem=${ID_A}`);
  render(<I18nProvider><PlatformProvider adapter={session.adapter} registry={registry} equipmentAxes={EQUIPMENT_AXES}>
    <DetailPanelSlotProvider><TestRoutes /><DetailSlot /></DetailPanelSlotProvider>
  </PlatformProvider></I18nProvider>);
  const open = async () => {
    fireEvent.click(await screen.findByRole('button', { name: '마일스톤 생성' }));
    await waitFor(() => expect(featureQueryClient.getQueryState(['permission-check', 'finding.manage', ID_A])?.status).toBe('success'));
    return screen.findByRole<HTMLTextAreaElement>('textbox', { name: '이 마일스톤의 목적' });
  };
  const purpose = await open();
  await chooseSystem('Beta');
  fireEvent.change(purpose, { target: { value: 'Purpose for Beta' } });
  expect(purpose.value).toBe('Purpose for Beta');

  act(() => session.notify());
  await waitFor(() => expect(purpose.isConnected).toBe(false));
  const reopened = await open();
  expect(screen.getByRole('combobox', { name: '시스템' }).textContent).toContain('Alpha');
  expect(reopened.value).toBe('');
});

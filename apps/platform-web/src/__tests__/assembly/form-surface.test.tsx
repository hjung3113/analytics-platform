import { StrictMode, Suspense } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { KernelFormSurfaceHost } from '@ap/components';
import { featureQueryClient, setFeatureApi } from '@ap/feature-bridge';
import { settleFetch } from '@ap/feature-bridge/testing';
import { I18nProvider, PlatformProvider, usePlatform } from '@ap/kernel';
import { useLeaveRequest } from '@ap/kernel/host';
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

async function openPicker(name: string) {
  const scroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView');
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() });
  onTestFinished(() => {
    if (scroll) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', scroll);
    else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
  });
  fireEvent.click(await screen.findByRole('combobox', { name }));
}

async function chooseSystem(name: string) {
  await openPicker('시스템');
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
  // The menu page is a `lazy` import of the whole feature-screens graph. Left to the first test it is paid inside that test's
  // 1 s `findByRole` window, which a loaded CI shard overruns (main run 48443415870: 1112 ms, role=checkbox not found). Pay it
  // here, outside any assertion wait, so each test measures the form and not the module load.
  beforeAll(async () => {
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    vi.stubGlobal('localStorage', memoryStorage());
    setFeatureApi({ basePath: '/api/features', onSessionLost: vi.fn() });
    const fixed = testSession(['platform:view'], { user: { id: 'developer' } });
    stubFetch(async () => json({}));
    window.history.replaceState(null, '', '/permission-requests');
    render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => fixed })} registry={registry} equipmentAxes={EQUIPMENT_AXES}><TestRoutes /></PlatformProvider></I18nProvider>);
    await screen.findByRole('tabpanel', { name: '새 권한 요청' }, { timeout: 60_000 });
    cleanup();
    setFeatureApi(null);
    vi.unstubAllGlobals();
    window.history.replaceState(null, '', '/');
  }, 90_000);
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
  function mountRequest(query: string, options: {
    post?: (body: unknown) => Response | Promise<Response>;
    systems?: typeof systems;
    linkedGroup?: () => Promise<void>;
    check?: () => Promise<void>;
    declared?: () => Promise<Response>;
    alreadyHeld?: () => boolean;
    editableGroup?: boolean;
    writeGroup?: (method: string, body: unknown) => Response | Promise<Response>;
  } = {}) {
    setFeatureApi({ basePath: '/api/features', onSessionLost: vi.fn() });
    const fixed = testSession(['platform:view'], { user: { id: 'developer' } });
    const session = { adapter: testAdapter({ session: () => fixed }) };
    stubFetch(async (url, method, init) => {
      const { pathname } = new URL(url, window.location.origin);
      if (options.writeGroup && method !== 'GET' && pathname.startsWith('/api/features/permission-groups')) {
        return options.writeGroup(method, typeof init?.body === 'string' ? JSON.parse(init.body) : undefined);
      }
      if (method === 'POST') return options.post?.(typeof init?.body === 'string' ? JSON.parse(init.body) : undefined) ?? json({}, 400);
      switch (pathname) {
        case '/api/features/me':
          return json({ actor: { id: 'developer', external_id: 'developer', email: '', display_name: 'Developer', role_level: 'developer' }, workspace_id: 'workspace' });
        case '/api/features/managed-systems':
          return json({ items: options.systems ?? [], total: options.systems?.length ?? 0 });
        case '/api/features/me/permissions/declared-capabilities':
          return options.declared?.() ?? json({ items: [] });
        case '/api/features/permission-groups':
          return json({ items: [options.editableGroup ? { ...group, can_edit: true } : group] });
        case '/api/features/actors':
          return json({ actors: [{ id: ID_A, display_name: 'Recipient', actor_type: 'human', role_level: 'user', email: '' }] });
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
      <KernelFormSurfaceHost><TestRoutes /><Leave /><LeaveQuestion /></KernelFormSurfaceHost>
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

  it('keeps a dirty request across addressed tabs and still guards leaving the menu', async () => {
    const user = userEvent.setup();
    mountRequest('capability=voc.read');
    await screen.findByRole('checkbox', { name: 'VOC 조회' });
    fireEvent.change(reason(), { target: { value: 'Keep my draft' } });
    await user.click(screen.getByRole('tab', { name: '내 권한 요청' }));
    expect(new URLSearchParams(window.location.search).get('tab')).toBe('history');
    expect(screen.getByRole('tabpanel', { name: '내 권한 요청' })).toBeTruthy();
    expect(screen.queryByRole('alertdialog')).toBeNull();

    await act(async () => { window.history.back(); });
    await screen.findByRole('tabpanel', { name: '새 권한 요청' });
    expect((reason() as HTMLTextAreaElement).value).toBe('Keep my draft');
    await act(async () => { window.history.forward(); });
    await screen.findByRole('tabpanel', { name: '내 권한 요청' });

    fireEvent.click(screen.getByRole('button', { name: 'Go elsewhere' }));
    expect(screen.getByRole('alertdialog', { name: 'Discard draft?' })).toBeTruthy();
    expect(window.location.pathname).toBe('/permission-requests');
  });

  it('closes the request discard confirmation on Back while keeping the draft guarded', async () => {
    const user = userEvent.setup();
    mountRequest('tab=history');
    await screen.findByRole('tabpanel', { name: '내 권한 요청' });
    await user.click(screen.getByRole('tab', { name: '새 권한 요청' }));
    const draft = 'Keep this reason';
    await user.type(reason(), draft);
    await user.keyboard('{Escape}');
    const localConfirmation = await screen.findByRole('alertdialog');

    await act(async () => { window.history.back(); });
    await waitFor(() => expect(new URLSearchParams(window.location.search).get('tab')).toBe('history'));
    expect(localConfirmation.isConnected).toBe(false);
    expect(screen.getByRole('tabpanel', { name: '내 권한 요청' })).toBeTruthy();

    await act(async () => { window.history.forward(); });
    await screen.findByRole('tabpanel', { name: '새 권한 요청' });
    expect((reason() as HTMLTextAreaElement).value).toBe(draft);
    expect(screen.queryByRole('alertdialog', { hidden: true })).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Go elsewhere' }));
    expect(screen.getByRole('alertdialog', { name: 'Discard draft?' })).toBeTruthy();
    expect(window.location.pathname).toBe('/permission-requests');
    await user.click(screen.getByRole('button', { name: 'Stay' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect((reason() as HTMLTextAreaElement).value).toBe(draft);

    await user.click(screen.getByRole('button', { name: 'Go elsewhere' }));
    await user.click(screen.getByRole('button', { name: 'Leave' }));
    expect(window.location.pathname).toBe('/notifications');
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('dismisses the request target picker on Back without reopening it on Forward', async () => {
    const user = userEvent.setup();
    mountRequest('tab=history');
    await screen.findByRole('tabpanel', { name: '내 권한 요청' });
    await user.click(screen.getByRole('tab', { name: '새 권한 요청' }));
    await openPicker('요청 대상');
    const picker = await screen.findByRole('listbox');

    await act(async () => { window.history.back(); });
    await waitFor(() => expect(new URLSearchParams(window.location.search).get('tab')).toBe('history'));
    expect(picker.isConnected).toBe(false);
    expect(screen.getByRole('tabpanel', { name: '내 권한 요청' })).toBeTruthy();

    await act(async () => { window.history.forward(); });
    await screen.findByRole('tabpanel', { name: '새 권한 요청' });
    expect(screen.queryByRole('listbox', { hidden: true })).toBeNull();
  });

  const createGroup = '내 권한 그룹 생성';

  it.each(['discard', 'select'])('focuses History after Back closes the request %s', async overlay => {
    const user = userEvent.setup();
    mountRequest('tab=history');
    await user.click(await screen.findByRole('tab', { name: '새 권한 요청' }));
    const draft = 'Keep this reason when going back';
    await user.type(reason(), draft);
    if (overlay === 'discard') await user.keyboard('{Escape}');
    else await openPicker('요청 대상');
    const popup = await screen.findByRole(overlay === 'discard' ? 'alertdialog' : 'listbox');
    await waitFor(() => expect(popup.contains(document.activeElement)).toBe(true));

    await act(async () => { window.history.back(); });
    const history = await screen.findByRole('tab', { name: '내 권한 요청', selected: true });
    expect(popup.isConnected).toBe(false);
    await waitFor(() => expect(document.activeElement).toBe(history));

    await act(async () => { window.history.forward(); });
    await screen.findByRole('tabpanel', { name: '새 권한 요청' });
    expect((reason() as HTMLTextAreaElement).value).toBe(draft);
  });

  it('hands off focused fields in both tab directions', async () => {
    const user = userEvent.setup();
    mountRequest('tab=history');
    const request = await screen.findByRole('tab', { name: '새 권한 요청' });
    await user.click(request);
    expect(document.activeElement).toBe(request);
    act(() => { reason().focus(); });

    await act(async () => { window.history.back(); });
    const historyPanel = await screen.findByRole('tabpanel', { name: '내 권한 요청' });
    const history = screen.getByRole('tab', { name: '내 권한 요청', selected: true });
    await waitFor(() => expect(document.activeElement).toBe(history));
    act(() => { historyPanel.focus(); });

    await act(async () => { window.history.forward(); });
    await screen.findByRole('tabpanel', { name: '새 권한 요청' });
    await waitFor(() => expect(document.activeElement).toBe(request));
  });

  it('keeps focus on a shell control during tab traversal', async () => {
    const user = userEvent.setup();
    mountRequest('tab=history');
    await user.click(await screen.findByRole('tab', { name: '새 권한 요청' }));
    const shellControl = screen.getByRole('button', { name: 'Go elsewhere' });
    act(() => { shellControl.focus(); });

    await act(async () => { window.history.back(); });
    await screen.findByRole('tabpanel', { name: '내 권한 요청' });
    await act(async () => { await new Promise(requestAnimationFrame); });
    expect(document.activeElement).toBe(shellControl);

    await act(async () => { window.history.forward(); });
    await screen.findByRole('tabpanel', { name: '새 권한 요청' });
    await act(async () => { await new Promise(requestAnimationFrame); });
    expect(document.activeElement).toBe(shellControl);
  });

  it('keeps ordinary tab clicks focused on the clicked tab', async () => {
    const user = userEvent.setup();
    mountRequest('');
    await screen.findByRole('radio', { name: /Workspace readers/ });
    const history = screen.getByRole('tab', { name: '내 권한 요청' });
    const request = screen.getByRole('tab', { name: '새 권한 요청' });
    await user.click(history);
    expect(document.activeElement).toBe(history);
    await user.click(request);
    await act(async () => { await new Promise(requestAnimationFrame); });
    expect(document.activeElement).toBe(request);
  });

  async function openGroupFromHistory(options: Parameters<typeof mountRequest>[1]) {
    const user = userEvent.setup();
    mountRequest('tab=history', options);
    await screen.findByRole('tabpanel', { name: '내 권한 요청' });
    await user.click(screen.getByRole('tab', { name: '새 권한 요청' }));
    await user.click(screen.getByRole('button', { name: createGroup }));
    return screen.findByRole('dialog', { name: createGroup });
  }

  async function expectHistoryWithoutGroupDialog(dialog: HTMLElement) {
    await act(async () => { window.history.back(); });
    await waitFor(() => expect(new URLSearchParams(window.location.search).get('tab')).toBe('history'));
    expect(dialog.isConnected).toBe(false);
    expect(screen.getByRole('tabpanel', { name: '내 권한 요청' })).toBeTruthy();
  }

  const groupActions = [
    { openerName: createGroup, method: 'POST' },
    { openerName: '«Workspace readers» 고치기', method: 'PATCH' },
    { openerName: '«Workspace readers» 공유', method: 'PUT' },
  ];

  async function openCatalogDialog(openerName: string, options: Parameters<typeof mountRequest>[1] = {}) {
    const user = userEvent.setup();
    mountRequest('tab=history', { ...options, editableGroup: true });
    await screen.findByRole('tabpanel', { name: '내 권한 요청' });
    await user.click(screen.getByRole('tab', { name: '새 권한 요청' }));
    const requestReason = reason();
    fireEvent.change(requestReason, { target: { value: 'Request draft' } });
    const opener = await screen.findByRole('button', { name: openerName });
    await user.click(opener);
    return { user, opener, requestReason, dialog: await screen.findByRole('dialog') };
  }

  async function restorePendingGroupDialog(dialog: HTMLElement) {
    await expectHistoryWithoutGroupDialog(dialog);
    await waitFor(() => expect(screen.getByRole('tab', { name: '내 권한 요청' })).toHaveFocus());
    await act(async () => { window.history.forward(); });
    const restored = await screen.findByRole('dialog');
    await act(async () => { await new Promise(requestAnimationFrame); });
    return restored;
  }

  async function saveGroupDialog(user: ReturnType<typeof userEvent.setup>, dialog: HTMLElement, method: string) {
    const fields = within(dialog);
    if (method === 'POST') {
      fireEvent.change(fields.getByRole('textbox', { name: '이름' }), { target: { value: 'New group' } });
      await user.click(fields.getByRole('checkbox', { name: '전체 읽기' }));
    }
    await user.click(fields.getByRole('button', { name: '저장' }));
  }

  it('keeps focus inside a restored Share while search is disabled and retains the rejected draft', async () => {
    const save = deferred();
    const writeGroup = vi.fn(async () => {
      await save.promise;
      return json({ code: 'internal.unexpected', message: 'Group save failed' }, 503);
    });
    const { user, dialog, requestReason } = await openCatalogDialog('«Workspace readers» 공유', { writeGroup });
    const search = within(dialog).getByRole('searchbox', { name: '사람 이름으로 추가' });
    expect(search).toHaveFocus();
    await user.type(search, 'Recipient');
    await user.click(await within(dialog).findByRole('button', { name: 'Recipient 추가' }));
    await user.click(within(dialog).getByRole('button', { name: '저장' }));

    try {
      await waitFor(() => expect(writeGroup).toHaveBeenCalledExactlyOnceWith('PUT', { actor_ids: [ID_A] }));
      const restored = await restorePendingGroupDialog(dialog);
      expect(within(restored).getByRole('searchbox')).toBeDisabled();
      expect(restored.contains(document.activeElement)).toBe(true);
      expect(document.activeElement).toBeEnabled();
    } finally {
      await act(async () => { save.resolve(); });
      await waitFor(() => expect(featureQueryClient.isMutating()).toBe(0));
    }
    const rejected = within(screen.getByRole('dialog'));
    expect(await rejected.findByRole('alert')).toHaveTextContent('일시적 오류가 발생했습니다.');
    expect(rejected.getByRole('button', { name: 'Recipient 공유 해제' })).toBeEnabled();
    expect(requestReason).toHaveValue('Request draft');
    expect(writeGroup).toHaveBeenCalledTimes(1);
  });

  it.each(groupActions)('keeps the request address after a restored $method succeeds', async ({ openerName, method }) => {
    const save = deferred();
    const writeGroup = vi.fn(async () => {
      await save.promise;
      return json({ ...group, can_edit: true });
    });
    const { user, dialog } = await openCatalogDialog(openerName, { writeGroup });
    await saveGroupDialog(user, dialog, method);

    let address: string;
    let historyLength: number;
    try {
      await waitFor(() => expect(writeGroup).toHaveBeenCalledTimes(1));
      const restored = await restorePendingGroupDialog(dialog);
      // Put focus inside Share even on the C3.1 baseline to isolate close autofocus.
      if (method === 'PUT') await user.click(within(restored).getByRole('textbox', { name: '링크' }));
      address = window.location.href;
      historyLength = window.history.length;
    } finally {
      await act(async () => { save.resolve(); });
      await waitFor(() => expect(featureQueryClient.isMutating()).toBe(0));
    }

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await act(async () => { await new Promise(requestAnimationFrame); });
    expect(window.location.href).toBe(address);
    expect(window.history.length).toBe(historyLength);
    const panel = screen.getByRole('tabpanel', { name: '새 권한 요청' });
    expect(panel.contains(document.activeElement)).toBe(true);
    expect(reason()).toHaveValue('Request draft');
    expect(writeGroup).toHaveBeenCalledExactlyOnceWith(method, expect.any(Object));
  });

  it.each(groupActions)('returns focus to the $method opener on ordinary cancel', async ({ openerName }) => {
    const writeGroup = vi.fn(() => json({}, 400));
    const { user, opener, dialog } = await openCatalogDialog(openerName, { writeGroup });
    await user.click(within(dialog).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(opener).toHaveFocus());
    expect(writeGroup).not.toHaveBeenCalled();
  });

  it.each(groupActions)('returns focus to the $method opener on ordinary save', async ({ openerName, method }) => {
    const writeGroup = vi.fn(() => json({ ...group, can_edit: true }));
    const { user, opener, dialog } = await openCatalogDialog(openerName, { writeGroup });
    await saveGroupDialog(user, dialog, method);
    await waitFor(() => expect(opener).toHaveFocus());
    expect(writeGroup).toHaveBeenCalledExactlyOnceWith(method, expect.any(Object));
  });

  it('keeps autofocus inside the restored personal group dialog while pending and after failure', async () => {
    const save = deferred();
    const post = vi.fn(async () => {
      await save.promise;
      return json({ code: 'conflict.permission_group_name_taken', message: 'Group save failed' }, 409);
    });
    const dialog = await openGroupFromHistory({ post });
    const editor = within(dialog);
    fireEvent.change(editor.getByRole('textbox', { name: '이름' }), { target: { value: 'Group being saved' } });
    fireEvent.click(editor.getByRole('checkbox', { name: '전체 읽기' }));
    fireEvent.click(editor.getByRole('button', { name: '저장' }));

    async function restoreDialog() {
      const focusTab = vi.spyOn(screen.getByRole('tab', { name: '새 권한 요청' }), 'focus');
      onTestFinished(() => { focusTab.mockRestore(); });
      await act(async () => { window.history.forward(); });
      const restored = await screen.findByRole('dialog', { name: createGroup });
      await act(async () => { await new Promise(requestAnimationFrame); });
      expect(restored.contains(document.activeElement)).toBe(true);
      expect(focusTab).not.toHaveBeenCalled();
      focusTab.mockRestore();
      return restored;
    }

    try {
      await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
      await expectHistoryWithoutGroupDialog(dialog);
      await expectHistoryWithoutGroupDialog(await restoreDialog());
    } finally {
      await act(async () => { save.resolve(); });
      await waitFor(() => expect(featureQueryClient.isMutating()).toBe(0));
    }
    expect(await within(await restoreDialog()).findByRole('alert')).toBeTruthy();
  });

  it('discards an unsaved personal group on Back and opens a fresh editor after Forward', async () => {
    const post = vi.fn(() => json({}, 400));
    const dialog = await openGroupFromHistory({ post });
    const editor = within(dialog);
    fireEvent.change(editor.getByRole('textbox', { name: '이름' }), { target: { value: 'Unsaved group' } });
    fireEvent.change(editor.getByRole('textbox', { name: '설명' }), { target: { value: 'Unsaved description' } });
    fireEvent.click(editor.getByRole('checkbox', { name: '전체 읽기' }));

    await expectHistoryWithoutGroupDialog(dialog);
    expect(screen.queryByRole('alertdialog', { hidden: true })).toBeNull();
    await act(async () => { window.history.forward(); });
    await screen.findByRole('tabpanel', { name: '새 권한 요청' });
    expect(screen.queryByRole('dialog', { hidden: true })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: createGroup }));
    const fresh = within(await screen.findByRole('dialog', { name: createGroup }));
    expect(fresh.getByRole<HTMLInputElement>('textbox', { name: '이름' }).value).toBe('');
    expect(fresh.getByRole<HTMLTextAreaElement>('textbox', { name: '설명' }).value).toBe('');
    expect(fresh.getByRole('checkbox', { name: '전체 읽기' }).getAttribute('aria-checked')).toBe('false');
    expect(post).not.toHaveBeenCalled();
  });

  it('asks on Back when a real guard blocks leaving the page with an unsaved personal group, and discards it on Leave', async () => {
    const user = userEvent.setup();
    setFeatureApi({ basePath: '/api/features', onSessionLost: vi.fn() });
    const fixed = testSession(['platform:view'], { user: { id: 'developer' } });
    stubFetch(async (url) => {
      const { pathname } = new URL(url, window.location.origin);
      switch (pathname) {
        case '/api/features/me':
          return json({ actor: { id: 'developer', external_id: 'developer', email: '', display_name: 'Developer', role_level: 'developer' }, workspace_id: 'workspace' });
        case '/api/features/managed-systems':
          return json({ items: [], total: 0 });
        case '/api/features/me/permissions/declared-capabilities':
          return json({ items: [] });
        case '/api/features/permission-groups':
          return json({ items: [group] });
        case '/api/features/actors':
          return json({ actors: [] });
        case '/api/features/permission-requests/mine':
          return json({ requests: [] });
        default:
          return json({});
      }
    });
    function GoRequests() {
      const { navigate } = usePlatform();
      return <button type="button" onClick={() => navigate('/permission-requests')}>Go requests</button>;
    }
    window.history.replaceState(null, '', '/notifications');
    render(<StrictMode><I18nProvider><PlatformProvider adapter={testAdapter({ session: () => fixed })} registry={registry} equipmentAxes={EQUIPMENT_AXES}>
      <KernelFormSurfaceHost><TestRoutes /><GoRequests /><LeaveQuestion /></KernelFormSurfaceHost>
    </PlatformProvider></I18nProvider></StrictMode>);

    await user.click(screen.getByRole('button', { name: 'Go requests' }));
    await user.click(await screen.findByRole('button', { name: createGroup }));
    const dialog = await screen.findByRole('dialog', { name: createGroup });
    fireEvent.change(within(dialog).getByRole('textbox', { name: '이름' }), { target: { value: 'Unsaved guarded group' } });

    await act(async () => { window.history.back(); });
    const leaveQuestion = await screen.findByRole('alertdialog', { name: 'Discard draft?' });
    fireEvent.click(within(leaveQuestion).getByRole('button', { name: 'Stay' }));
    expect(screen.queryByRole('alertdialog', { name: 'Discard draft?' })).toBeNull();
    expect(within(screen.getByRole('dialog', { name: createGroup })).getByRole<HTMLInputElement>('textbox', { name: '이름' }).value).toBe('Unsaved guarded group');

    await act(async () => { window.history.back(); });
    const leaveQuestion2 = await screen.findByRole('alertdialog', { name: 'Discard draft?' });
    fireEvent.click(within(leaveQuestion2).getByRole('button', { name: 'Leave' }));
    await waitFor(() => expect(window.location.pathname).toBe('/notifications'));
    expect(screen.queryByRole('dialog', { hidden: true })).toBeNull();

    await act(async () => { window.history.forward(); });
    await screen.findByRole('tabpanel', { name: '새 권한 요청' });
    expect(screen.queryByRole('dialog', { hidden: true })).toBeNull();
  });

  it.each([
    { status: 409, code: 'conflict.permission_group_name_taken', alert: '이미 사용 중인 권한 그룹 이름입니다.' },
    { status: 500, code: 'internal.unexpected', alert: '일시적 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.' },
    { status: 201 },
  ])('keeps one personal group save running off-tab and handles HTTP $status on Forward', async ({ status, code, alert }) => {
    const save = deferred();
    const draft = { name: 'Group being saved', description: 'Group description', capabilities: ['workspace.read'], kind: 'personal' };
    const post = vi.fn(async () => {
      await save.promise;
      return json(code ? { code, message: 'Group save failed' } : { ...group, ...draft, id: ID_B, can_edit: true }, status);
    });
    const dialog = await openGroupFromHistory({ post });
    const editor = within(dialog);
    fireEvent.change(editor.getByRole('textbox', { name: '이름' }), { target: { value: draft.name } });
    fireEvent.change(editor.getByRole('textbox', { name: '설명' }), { target: { value: draft.description } });
    fireEvent.click(editor.getByRole('checkbox', { name: '전체 읽기' }));
    fireEvent.click(editor.getByRole('button', { name: '저장' }));
    try {
      await waitFor(() => expect(post).toHaveBeenCalledExactlyOnceWith(draft));
      expect(fetch).toHaveBeenCalledWith('/api/features/permission-groups', expect.objectContaining({ method: 'POST' }));
      await expectHistoryWithoutGroupDialog(dialog);
      expect(featureQueryClient.isMutating()).toBe(1);
      expect(post).toHaveBeenCalledTimes(1);
    } finally {
      await act(async () => { save.resolve(); });
      await waitFor(() => expect(featureQueryClient.isMutating()).toBe(0));
    }
    expect(screen.queryByRole('dialog', { hidden: true })).toBeNull();
    expect(screen.getByRole('tabpanel', { name: '내 권한 요청' })).toBeTruthy();

    await act(async () => { window.history.forward(); });
    if (alert) {
      const returned = within(await screen.findByRole('dialog', { name: createGroup }));
      const error = await returned.findByRole('alert');
      expect(error.textContent).toBe(alert);
      expect(returned.getByRole<HTMLInputElement>('textbox', { name: '이름' }).value).toBe(draft.name);
      expect(returned.getByRole<HTMLTextAreaElement>('textbox', { name: '설명' }).value).toBe(draft.description);
      expect(returned.getByRole('checkbox', { name: '전체 읽기' }).getAttribute('aria-checked')).toBe('true');
    } else {
      await screen.findByRole('tabpanel', { name: '새 권한 요청' });
      expect(screen.queryByRole('dialog', { hidden: true })).toBeNull();
    }
    expect(post).toHaveBeenCalledExactlyOnceWith(draft);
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

  it('keeps the request reason while changing the System, capability and request kind', async () => {
    mountRequest(`capability=voc.read&managedSystem=${ID_A}`, { systems });
    await waitFor(() => expect(screen.getByRole('combobox', { name: '시스템' }).textContent).toContain('Alpha'));
    const explanation = 'Reason for requesting access';
    fireEvent.change(reason(), { target: { value: explanation } });

    await chooseSystem('Beta');
    expect.soft((reason() as HTMLTextAreaElement).value).toBe(explanation);
    const capability = await screen.findByRole('checkbox', { name: 'VOC 분류' });
    fireEvent.click(capability);
    expect(capability.getAttribute('aria-checked')).toBe('true');
    expect.soft((reason() as HTMLTextAreaElement).value).toBe(explanation);

    const target = screen.getByRole('combobox', { name: '요청 대상' });
    fireEvent.click(target);
    fireEvent.click(await screen.findByRole('option', { name: 'Site·공정' }));
    expect.soft((reason() as HTMLTextAreaElement).value).toBe(explanation);
    fireEvent.click(target);
    fireEvent.click(await screen.findByRole('option', { name: '기능' }));
    expect((reason() as HTMLTextAreaElement).value).toBe(explanation);
  });
});

it.each(['open', 'reopen'])('focuses the milestone title in the detail slot on %s', async opening => {
  function DetailSlot() {
    const { ref } = useDetailPanelSlotHost();
    return <aside ref={ref} />;
  }
  setFeatureApi({ basePath: '/api/features', onSessionLost: vi.fn() });
  const { adapter } = switchableAdapter('developer', { featureAccess: true });
  stubFetch(async url => {
    switch (new URL(url, window.location.origin).pathname) {
      case '/api/features/me':
        return json({ actor: { id: 'developer', external_id: 'developer', email: '', display_name: 'Developer', role_level: 'developer' }, workspace_id: ID_A });
      case '/api/features/me/permissions/check':
        return json({ state: 'approved', decision: { allow: true } });
      case '/api/features/actors':
        return json({ actors: [] });
      default:
        return json({ items: [], total: 0 });
    }
  });
  window.history.replaceState(null, '', '/flow/milestones');
  render(<StrictMode><I18nProvider><PlatformProvider adapter={adapter} registry={registry} equipmentAxes={EQUIPMENT_AXES}>
    <KernelFormSurfaceHost><DetailPanelSlotProvider><TestRoutes /><DetailSlot /></DetailPanelSlotProvider></KernelFormSurfaceHost>
  </PlatformProvider></I18nProvider></StrictMode>);

  const create = await screen.findByRole('button', { name: '마일스톤 생성' });
  act(() => create.focus());
  fireEvent.click(create);
  if (opening === 'reopen') {
    fireEvent.click(await screen.findByRole('button', { name: '상세 닫기' }));
    await waitFor(() => expect(screen.queryByRole('textbox', { name: '제목' })).toBeNull());
    expect.soft(document.activeElement).toBe(create);
    fireEvent.click(create);
  }
  const title = await screen.findByRole('textbox', { name: '제목' });
  expect(document.activeElement).toBe(title);
});

it('keeps the milestone purpose while changing the System and Analytics Area', async () => {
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
      case '/api/features/analytics-areas':
        return json({ items: [{ id: ID_A, name: 'Beta reports', managed_system_id: ID_B, archived_at: null }], total: 1 });
      case '/api/features/actors':
        return json({ actors: [] });
      default:
        return json({ items: [], total: 0 });
    }
  });
  window.history.replaceState(null, '', `/flow/milestones?managedSystem=${ID_A}`);
  render(<I18nProvider><PlatformProvider adapter={session.adapter} registry={registry} equipmentAxes={EQUIPMENT_AXES}>
    <DetailPanelSlotProvider><TestRoutes /><DetailSlot /></DetailPanelSlotProvider>
  </PlatformProvider></I18nProvider>);
  fireEvent.click(await screen.findByRole('button', { name: '마일스톤 생성' }));
  await waitFor(() => expect(screen.getByRole('combobox', { name: '시스템' }).textContent).toContain('Alpha'));
  const purpose = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: '이 마일스톤의 목적' });
  const explanation = 'Purpose for the milestone';
  fireEvent.change(purpose(), { target: { value: explanation } });

  await chooseSystem('Beta');
  expect.soft(purpose().value).toBe(explanation);
  const area = screen.getByRole('combobox', { name: '분석 영역' });
  fireEvent.click(area);
  fireEvent.click(await screen.findByRole('option', { name: 'Beta reports' }));
  expect(area.textContent).toContain('Beta reports');
  expect(purpose().value).toBe(explanation);
});

it('C10: keeps Finding A and its typed progress note when row B is cancelled and a search is committed', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  function DetailSlot() {
    const { ref } = useDetailPanelSlotHost();
    return <aside ref={ref} />;
  }
  const FINDING_A = {
    id: ID_A,
    workspace_id: ID_A,
    display_id: 'FND-101',
    primary_managed_system_id: ID_A,
    title: 'Finding Alpha',
    summary: 'Summary A',
    source_type: 'voc_cluster',
    source_id: ID_A,
    owner_actor_id: null,
    owner_team_id: null,
    evidence_count: 1,
    severity: 'high',
    confidence: 'medium',
    status: 'active',
    analytics_area_id: null,
    linked_task_id: null,
    linked_milestone_id: null,
    created_by: ID_A,
    created_at: '2026-11-17T00:00:00Z',
    updated_at: '2026-11-17T00:00:00Z',
    source: null,
  };
  const FINDING_B = {
    ...FINDING_A,
    id: ID_B,
    display_id: 'FND-102',
    title: 'Finding Beta',
    summary: 'Summary B',
  };
  setFeatureApi({ basePath: '/api/features', onSessionLost: vi.fn() });
  const { adapter } = switchableAdapter('developer', { featureAccess: true });
  stubFetch(async url => {
    const { pathname } = new URL(url, window.location.origin);
    if (pathname === '/api/features/me') {
      return json({ actor: { id: 'developer', external_id: 'developer', email: '', display_name: 'Developer', role_level: 'admin' }, workspace_id: ID_A });
    }
    if (pathname === '/api/features/me/permissions/check') {
      return json({ state: 'approved', decision: { allow: true } });
    }
    if (pathname === '/api/features/managed-systems') return json({ items: systems, total: systems.length });
    if (pathname === '/api/features/analytics-areas') return json({ items: [], total: 0 });
    if (pathname === '/api/features/actors') return json({ actors: [] });
    if (pathname === '/api/features/findings') return json({ items: [FINDING_A, FINDING_B], page: { total: 2, has_more: false } });
    if (pathname === `/api/features/findings/${ID_A}`) return json(FINDING_A);
    if (pathname === `/api/features/findings/${ID_B}`) return json(FINDING_B);
    if (pathname.endsWith('/comments')) return json({ items: [], page: { has_more: false } });
    if (pathname.endsWith('/evidence')) return json({ items: [] });
    return json({ items: [], total: 0 });
  });
  window.history.replaceState(null, '', `/flow/findings?managedSystem=${ID_A}&focus=${ID_A}`);
  render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry} equipmentAxes={EQUIPMENT_AXES}>
    <KernelFormSurfaceHost><DetailPanelSlotProvider><TestRoutes /><DetailSlot /><LeaveQuestion /></DetailPanelSlotProvider></KernelFormSurfaceHost>
  </PlatformProvider></I18nProvider>);

  await screen.findByText('Finding Beta');
  const composer = await screen.findByTestId('progress-notes-composer');
  await waitFor(() => expect(composer.querySelector('.ProseMirror')).not.toBeNull());
  const proseMirror = composer.querySelector('.ProseMirror') as HTMLElement & {
    editor: { commands: { setContent: (v: string) => void }; getText: () => string };
  };
  act(() => { proseMirror.editor.commands.setContent('Alpha unsaved note'); });

  // Click Finding B -> Kernel guard asks -> choose Stay (계속 작성).
  fireEvent.click(screen.getByText('Finding Beta'));
  const leaveQuestion = await screen.findByRole('alertdialog', { name: 'Discard draft?' });
  fireEvent.click(within(leaveQuestion).getByRole('button', { name: 'Stay' }));
  await waitFor(() => expect(screen.queryByRole('alertdialog', { name: 'Discard draft?' })).toBeNull());
  expect(new URLSearchParams(window.location.search).get('focus')).toBe(ID_A);

  // Commit a search term in Findings -> focus MUST stay Finding A and its note text MUST stay intact.
  const searchInput = screen.getByPlaceholderText('제목 또는 ID');
  fireEvent.change(searchInput, { target: { value: 'Alpha' } });
  fireEvent.keyDown(searchInput, { key: 'Enter' });

  await waitFor(() => expect(new URLSearchParams(window.location.search).get('q')).toBe('Alpha'));
  expect(new URLSearchParams(window.location.search).get('focus')).toBe(ID_A);
  const currentProseMirror = screen.getByTestId('progress-notes-composer').querySelector('.ProseMirror') as HTMLElement & {
    editor: { getText: () => string };
  };
  expect(currentProseMirror.editor.getText()).toBe('Alpha unsaved note');
});

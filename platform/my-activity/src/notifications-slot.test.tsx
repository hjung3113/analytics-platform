import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider, PlatformProvider } from '@ap/kernel';
import { memoryStorage, testAdapter } from '@ap/kernel/testing';
import { manifests } from './index';
import { setFeatureApi } from '@ap/feature-bridge/feature-api';
import Notifications from './pages/Notifications';
import { notificationsSlot } from '@ap/feature-bridge/notifications-slot';
import { featureQueryClient } from '@ap/feature-bridge';
import { ID_A, ID_B, improvementRegistry, json, listOf, notification, notificationRegistry, registry, stubFetch, switchableAdapter } from './feature/test-support';

const COUNT = '/api/features/notifications?unread=true&limit=1';
const countOf = (n: number) => json({ items: [], page: { has_more: false }, unread_count: n });

function Probe() {
  return <notificationsSlot.UnreadCount>{n => <button type="button">{n === null ? 'none' : `count ${n}`}</button>}</notificationsSlot.UnreadCount>;
}

function mount(adapter: ReturnType<typeof testAdapter>, children: React.ReactNode, withRegistry = registry) {
  return render(<I18nProvider><PlatformProvider adapter={adapter} registry={withRegistry}>{children}</PlatformProvider></I18nProvider>);
}

const onSessionLost = vi.fn();
beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  window.history.replaceState(null, '', '/notifications');
  onSessionLost.mockReset();
});
afterEach(() => { cleanup(); setFeatureApi(null); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

describe('notifications slot', () => {
  it('names the notifications manifest menu', () => {
    const manifest = manifests.find(menu => menu.id === notificationsSlot.menuId);
    expect(manifest?.path).toBe('/notifications');
  });

  it('without a feature API shows no count, 실서버 필요 in the popover body, and requests nothing', async () => {
    setFeatureApi(null);
    const calls = stubFetch(() => listOf());
    mount(switchableAdapter().adapter, <><Probe /><notificationsSlot.Recent /></>);
    expect(screen.getByRole('button').textContent).toBe('none');
    expect((await screen.findByRole('status')).textContent).toContain('실서버 필요');
    expect(calls).toEqual([]);
  });

  describe('with a feature API', () => {
    beforeEach(() => { setFeatureApi({ basePath: '/api/features', onSessionLost }); });

    it('shares one count request between two probes', async () => {
      const calls = stubFetch(() => countOf(3));
      mount(switchableAdapter().adapter, <><Probe /><Probe /></>);
      await waitFor(() => expect(screen.getAllByRole('button').map(b => b.textContent)).toEqual(['count 3', 'count 3']));
      expect(calls).toEqual([{ path: COUNT, method: 'GET', credentials: 'include' }]);
    });

    it('keeps the same element focused when the count arrives', async () => {
      let release: (response: Response) => void = () => {};
      stubFetch(() => new Promise<Response>(resolve => { release = resolve; }));
      mount(switchableAdapter().adapter, <Probe />);
      const button = screen.getByRole('button');
      button.focus();
      expect(button.textContent).toBe('none');
      await act(async () => { release(countOf(3)); });
      await waitFor(() => expect(screen.getByRole('button').textContent).toBe('count 3'));
      expect(screen.getByRole('button')).toBe(button);
      expect(document.activeElement).toBe(button);
    });

    it('marking a popover row read requests the count again', async () => {
      let unread = 3;
      const calls = stubFetch((path, method) => {
        if (method === 'POST') { unread = 2; return json(notification(ID_A, { read_at: '2026-07-28T00:00:00.000Z' })); }
        if (path === COUNT) return countOf(unread);
        return listOf(notification(ID_A), notification(ID_B));
      });
      mount(switchableAdapter().adapter, <><Probe /><notificationsSlot.Recent /></>);
      const row = await screen.findByTestId(`home-inbox-row-${ID_A}`);
      await screen.findByRole('button', { name: 'count 3' });
      expect(calls.map(c => `${c.method} ${c.path}`)).toContain('GET /api/features/notifications?limit=10');
      fireEvent.click(within(row).getByRole('button', { name: '읽음으로 표시' }));
      await waitFor(() => expect(calls.map(c => `${c.method} ${c.path}`)).toContain(`POST /api/features/notifications/${ID_A}/read`));
      await screen.findByRole('button', { name: 'count 2' });
    });

    it('links Task-request and permission rows in the recent bell body', async () => {
      stubFetch(() => listOf(
        notification(ID_A, { event_type: 'task_request.approved', subject_type: 'task_request', subject_id: ID_A, detail: { task_request_id: ID_A } }),
        notification(ID_B, { event_type: 'permission_request.decided', subject_type: 'permission_request', subject_id: ID_B, detail: { permission_request_id: ID_B } }),
      ));
      mount(switchableAdapter().adapter, <notificationsSlot.Recent />, notificationRegistry);
      const task = within(await screen.findByTestId(`home-inbox-row-${ID_A}`)).getByRole('link');
      const permission = within(await screen.findByTestId(`home-inbox-row-${ID_B}`)).getByRole('link');
      const taskHref = new URL(task.getAttribute('href')!, window.location.origin);
      expect(taskHref.pathname).toBe('/tasks');
      expect(taskHref.searchParams.get('focus')).toBe(ID_A);
      const permissionHref = new URL(permission.getAttribute('href')!, window.location.origin);
      expect(permissionHref.pathname).toBe('/permission-requests');
      expect(permissionHref.searchParams.get('tab')).toBe('history');
    });

    it('keeps read and archive actions when the mapped VOC inbox is absent from the registry', async () => {
      stubFetch(() => listOf(
        notification(ID_A, { event_type: 'voc.assigned_to_me', subject_id: ID_B, detail: { voc_id: ID_B } }),
      ));
      mount(switchableAdapter().adapter, <notificationsSlot.Recent />, improvementRegistry);
      const row = within(await screen.findByTestId(`home-inbox-row-${ID_A}`));
      expect(row.queryByRole('link')).toBeNull();
      expect(row.getAllByRole('button')).toHaveLength(2);
      expect(row.getByRole('button', { name: '읽음으로 표시' })).toBeTruthy();
      expect(row.getByRole('button', { name: '보관' })).toBeTruthy();
    });

    it.each([
      ['another user', 'user-b'],
      ['the same user after a revision bump', 'user-a'],
    ])('%s: the previous count is gone in the same act', async (_name, nextUser) => {
      const fixture = switchableAdapter('user-a');
      let held: ((response: Response) => void) | null = null;
      let holding = false;
      stubFetch(() => holding ? new Promise<Response>(resolve => { held = resolve; }) : countOf(3));
      mount(fixture.adapter, <Probe />);
      await screen.findByRole('button', { name: 'count 3' });
      await act(async () => { holding = true; fixture.setUser(nextUser); fixture.notify(); });
      expect(screen.getByRole('button').textContent).toBe('none');
      expect(held).not.toBeNull();
      await act(async () => { held!(countOf(5)); });
      await screen.findByRole('button', { name: 'count 5' });
    });

    it('a 401 from the count poll retires the page and the probe in one notification', async () => {
      let lost = false;
      stubFetch(path => {
        if (path === COUNT) return lost ? json({ code: 'auth.session_invalid', message: 'no session' }, 401) : countOf(3);
        return listOf(notification(ID_A));
      });
      const view = mount(switchableAdapter().adapter, <><Notifications /><Probe /></>);
      await screen.findByTestId(`home-inbox-row-${ID_A}`);
      await screen.findByRole('button', { name: 'count 3' });
      const calls = vi.mocked(fetch).mock.calls.length;
      lost = true;
      // The next poll answers 401: refetch the count the way its 60 s interval does.
      await act(async () => { await featureQueryClient.invalidateQueries({ queryKey: ['notifications', 'unread-count'] }); });
      await waitFor(() => expect(onSessionLost).toHaveBeenCalledTimes(1));
      await screen.findByText('세션이 만료되었습니다');
      expect(screen.queryByTestId(`home-inbox-row-${ID_A}`)).toBeNull();
      expect(screen.getByRole('button', { name: /^(none|count)/ }).textContent).toBe('none');
      expect(vi.mocked(fetch).mock.calls.slice(calls).map(([input]) => String(input)).filter(path => /(^|\/)(me|auth)(\/|$|\?)/.test(path))).toEqual([]);
      view.unmount();
    });
  });
});

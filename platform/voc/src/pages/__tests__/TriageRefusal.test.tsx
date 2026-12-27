import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { groupId, spaceId } from '@ap/contracts';
import { configureApiClient, FeatureScreenRoot, type HostSeam } from '@ap/feature-screens/global-screens/core';
import { TriageScreen } from '@ap/feature-screens/operator-screens/voc-triage';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { memoryStorage, testAdapter, testMenu, testSession, testSpace, useToastsForTest } from '@ap/kernel/testing';
import { FeatureBridge, featureQueryClient, retireFeatureSession } from '@ap/feature-bridge';
import { setFeatureApi } from '@ap/feature-bridge/feature-api';
import { notificationsSlot } from '@ap/feature-bridge/notifications-slot';
import { resetFeatureSessionForTests } from '@ap/feature-bridge/testing';

const VOC = '11111111-1111-4111-8111-111111111111';
const NEXT_VOC = '22222222-2222-4222-8222-222222222222';
const SYSTEM = '33333333-3333-4333-8333-333333333333';
const ACTOR = '44444444-4444-4444-8444-444444444444';
const OTHER_ACTOR = '55555555-5555-4555-8555-555555555555';
const AT = '2026-07-20T00:00:00.000Z';
const UPDATED = '2026-07-20T00:05:00.000Z';
const ROW = {
  id: VOC, display_id: 'VOC-0042', title: 'Synthetic triage row',
  reporter_facing_status: 'received', severity: null, owner_user_id: null, owner_team_id: null,
  analytics_area_id: null, primary_managed_system_id: SYSTEM, reporter_id: ACTOR, triage_state: 'untriaged',
  source_context: 'direct_use', created_at: AT, updated_at: AT, similar_count: 0,
  review_postponed_at: null, attachment_count: 0,
};
const DETAIL = {
  ...ROW, description_rich_content: { type: 'doc', content: [] }, attachments: [], next_actions: [],
  similar: { items: [] }, next_reporter_states: { allowed: [], forbidden: {} },
  linked_execution: { findingRef: null, taskRef: null, trails: [] },
  conversation_timeline: [], conversation_page: { has_more: false }, permission_decisions: {},
};
const NEXT_ROW = { ...ROW, id: NEXT_VOC, display_id: 'VOC-0043', title: 'Synthetic next row' };
const SEARCH = { view: 'triage', tab: 'untriaged', managedSystem: SYSTEM };
const useSearch = () => SEARCH;
const UNDO_REFUSAL = '실행 취소 중 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.';
const FORWARD_REFUSAL = '권한이 없습니다.';
const silentSeam: HostSeam = {
  Link: () => null, canLink: () => false, notifyError: () => undefined, notifySuccess: () => undefined,
};
const registry = createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('overview'), space: spaceId('mars'), icon: House, label: { ko: '개요', en: 'Overview' } }],
  menus: [testMenu()],
});

function Notices() {
  const toasts = useToastsForTest();
  return <ul aria-label="Notices">{toasts.map(({ id, text, action }) => (
    <li key={id}>{text}{action && <button type="button" onClick={action.onAction}>{action.label}</button>}</li>
  ))}</ul>;
}

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
});
afterEach(() => {
  cleanup();
  setFeatureApi(null);
  resetFeatureSessionForTests();
  featureQueryClient.clear();
  configureApiClient({ basePath: '' });
  vi.unstubAllGlobals();
});

function mountTriage(withUnreadCount = false) {
  let actor = ACTOR;
  let session = testSession(['platform:view', 'console:access'], { user: { id: actor } });
  let postponed = false;
  const signIn = { over: false };
  const api = (sessionState: { over: boolean }) => ({
    basePath: '/api/features', onSessionLost: () => undefined, isSessionOver: () => sessionState.over,
  });
  setFeatureApi(api(signIn));
  const listeners = new Set<() => void>();
  const adapter = testAdapter({
    session: () => session,
    subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
  });
  const patches: Array<{ version: string | null; answer: (response: Response) => void }> = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).replace('/api/features', '');
    if (path === `/vocs/${VOC}` && init?.method === 'PATCH') {
      return new Promise<Response>(answer => {
        patches.push({ version: new Headers(init.headers).get('If-Match'), answer });
      });
    }
    if (path === '/me') {
      return Response.json({ actor: { id: actor, external_id: 'x', email: 'synthetic@example.test', display_name: 'Synthetic actor', role_level: 'admin' }, workspace_id: SYSTEM });
    }
    if (path === `/vocs/${VOC}`) return Response.json(DETAIL);
    if (path === `/vocs/${NEXT_VOC}`) return Response.json({ ...DETAIL, ...NEXT_ROW });
    if (path.startsWith('/vocs?')) {
      return Response.json({ items: postponed ? [NEXT_ROW] : [ROW, NEXT_ROW], page: { has_more: false } });
    }
    if (path.startsWith('/me/permissions/check')) {
      return Response.json({ state: 'approved', decision: { allow: true } });
    }
    if (path.startsWith('/nav/counts')) return Response.json({ counts: {} });
    if (path.startsWith('/actors')) return Response.json({ actors: [] });
    if (path.includes('/conversation')) return Response.json({ items: [], page: { has_more: false } });
    return Response.json({ code: 'permission.denied', message: 'Synthetic refusal' }, { status: 403 });
  });

  const tree = ({ old = true, current = false, scope = false } = {}) => (
    <I18nProvider><PlatformProvider registry={registry} adapter={adapter}>
      <Notices />
      {withUnreadCount && <notificationsSlot.UnreadCount>{() => <p>Shell unread count</p>}</notificationsSlot.UnreadCount>}
      {old && <FeatureBridge key="old" useSearch={useSearch}><TriageScreen /></FeatureBridge>}
      {current && <FeatureBridge key="current"><p>Current host</p></FeatureBridge>}
      {scope && <FeatureScreenRoot key="scope" client={featureQueryClient} host={silentSeam}><p>Scope reader</p></FeatureScreenRoot>}
      {!old && !current && <p>Non-feature page</p>}
    </PlatformProvider></I18nProvider>
  );
  const view = render(tree());
  const publish = (nextActor: string) => {
    actor = nextActor;
    session = testSession(['platform:view'], { user: { id: actor } });
    listeners.forEach(listener => listener());
  };
  return {
    patches,
    refreshRights: () => act(() => publish(ACTOR)),
    replaceUser: () => act(() => publish(OTHER_ACTOR)),
    signInAgain: () => {
      act(() => {
        signIn.over = true;
        retireFeatureSession(adapter);
      });
      expect(screen.getByText('세션이 만료되었습니다')).toBeTruthy();
      act(() => {
        setFeatureApi(api({ over: false }));
        publish(ACTOR);
      });
    },
    leaveTriage: () => {
      view.rerender(tree({ old: false }));
      expect(screen.getByText('Non-feature page')).toBeTruthy();
      expect(screen.getByText('Shell unread count')).toBeTruthy();
    },
    mountSecondHost: () => {
      view.rerender(tree({ current: true }));
      expect(screen.getByText('Current host')).toBeTruthy();
    },
    leaveHost: (leave: 'older' | 'newer') => {
      view.rerender(tree({ old: leave === 'newer', current: leave === 'older', scope: true }));
      expect(screen.getByText('Scope reader')).toBeTruthy();
    },
    acceptForward: () => act(async () => {
      postponed = true;
      patches[0]!.answer(Response.json({ ...ROW, review_postponed_at: UPDATED, updated_at: UPDATED }));
    }),
    refuse: (index: number) => act(async () => {
      patches[index]!.answer(Response.json({ code: 'permission.denied', message: 'Synthetic refusal' }, { status: 403 }));
    }),
  };
}

const notices = () => within(screen.getByRole('list', { name: 'Notices' }));

async function postpone() {
  fireEvent.click(await screen.findByRole('button', { name: '보류' }, { timeout: 5000 }));
}
function undo() {
  fireEvent.click(notices().getByRole('button', { name: '실행 취소' }));
}
function expectOnlyNotice(message: string) {
  expect(notices().queryAllByRole('listitem').map(item => item.textContent)).toEqual([message]);
}

it.each(['early', 'settled'] as const)('shows one refusal when rights refresh during %s undo', async phase => {
  const host = mountTriage();
  await postpone();
  expect(host.patches).toHaveLength(1);

  if (phase === 'early') {
    undo();
    expect(host.patches).toHaveLength(1);
    host.refreshRights();
    await host.acceptForward();
  } else {
    await host.acceptForward();
    undo();
    expect(host.patches).toHaveLength(2);
    host.refreshRights();
  }
  expect(host.patches.map(patch => patch.version)).toEqual([AT, UPDATED]);
  await host.refuse(1);

  const queue = within(await screen.findByRole('tabpanel'));
  expect(await queue.findByText(NEXT_ROW.title)).toBeTruthy();
  expect(queue.queryByText(ROW.title)).toBeNull();
  expectOnlyNotice(UNDO_REFUSAL);
});

it('shows one refusal when rights refresh during a forward command', async () => {
  const host = mountTriage();
  await postpone();
  host.refreshRights();
  await host.refuse(0);
  expectOnlyNotice(FORWARD_REFUSAL);
});

it.each(['another user', 'a new sign-in for the same user'] as const)('drops a late undo refusal for %s', async boundary => {
  const host = mountTriage();
  await postpone();
  await host.acceptForward();
  undo();
  expect(host.patches).toHaveLength(2);

  if (boundary === 'another user') host.replaceUser();
  else host.signInAgain();
  await host.refuse(1);
  expect(notices().queryAllByRole('listitem')).toEqual([]);
});

it('shows one refusal when rights have stayed the same', async () => {
  const host = mountTriage();
  await postpone();
  await host.refuse(0);
  expectOnlyNotice(FORWARD_REFUSAL);
  await waitFor(() => expect(screen.getAllByText(ROW.title).length).toBeGreaterThan(0));
});

it.each(['older', 'newer'] as const)('shows one refusal when the %s feature host leaves and a silent root mounts', async leave => {
  const host = mountTriage();
  await postpone();
  if (leave === 'newer') host.mountSecondHost();
  host.refreshRights();
  if (leave === 'older') host.mountSecondHost();
  host.leaveHost(leave);
  await host.refuse(0);
  expectOnlyNotice(FORWARD_REFUSAL);
});

it.each([
  ['undo', 'navigate first'], ['undo', 'refresh first'],
  ['forward', 'navigate first'], ['forward', 'refresh first'],
] as const)('shows one %s refusal on a non-feature page when %s', async (command, order) => {
  const host = mountTriage(true);
  const unreadCount = screen.getByText('Shell unread count');
  await postpone();
  if (command === 'undo') {
    await host.acceptForward();
    undo();
    expect(host.patches.map(patch => patch.version)).toEqual([AT, UPDATED]);
  }
  if (order === 'navigate first') host.leaveTriage();
  host.refreshRights();
  if (order === 'refresh first') host.leaveTriage();
  expect(screen.getByText('Shell unread count')).toBe(unreadCount);
  await host.refuse(command === 'undo' ? 1 : 0);
  expectOnlyNotice(command === 'undo' ? UNDO_REFUSAL : FORWARD_REFUSAL);
});

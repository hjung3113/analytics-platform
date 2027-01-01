import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { House } from 'lucide-react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider, PlatformProvider, createRegistry, useSessionDraft, useUnsavedGuard } from '@ap/kernel';
import { useHostPlatform, useLeaveRequest, useMainTab, useScreenIdentity, type LeaveRequest } from '@ap/kernel/host';
import { noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { groupId, spaceId } from '@ap/contracts';
import { readTabLayoutSession } from '../../tabs/layout/session';
import { RouteOutlet } from '../RouteOutlet';

const noFeatures = { export: false, savedView: false, annotate: false, compare: false };
let guarded = false;
let platform: ReturnType<typeof useHostPlatform>;
let identity = '';
let tabs: ReturnType<typeof useMainTab>;
let leave: LeaveRequest | null = null;

function Page() {
  const [typed, setTyped] = useState('');
  const [kept, setKept] = useSessionDraft('input', '');
  useUnsavedGuard(guarded && typed !== '');
  platform = useHostPlatform();
  identity = useScreenIdentity();
  return <>
    <input aria-label="typed" value={typed} onChange={event => setTyped(event.target.value)} />
    <input aria-label="kept" value={kept} onChange={event => setKept(event.target.value)} />
  </>;
}
function Probe() {
  tabs = useMainTab();
  leave = useLeaveRequest();
  return null;
}
const entry = (id: string, over: object = {}) => ({
  id, group: groupId('home'), label: { ko: id, en: id }, description: { ko: '', en: '' }, path: `/${id}`, icon: House, permission: 'platform:view' as const,
  requiresScope: false, context: noContext, pageType: 'management' as const, features: noFeatures, pageKeys: ['q'], ...over,
});
const registry = createRegistry({
  spaces: [testSpace({ id: spaceId('mars'), homeMenuId: 'live' })],
  groups: [{ id: groupId('home'), label: { ko: '홈', en: 'Home' }, icon: House, space: spaceId('mars') }],
  menus: [
    entry('live', { primary: true, component: Page }),
    entry('apply', { component: Page, query: { mode: 'apply' as const }, context: { ...noContext, time: 'apply' as const } }),
  ],
});
const session = testSession(['platform:view']);
const boardKey = `platform:board:v2:${session.user.id}`;
const tabKey = `platform:tab:${session.user.id}`;

function mount(path: string) {
  window.history.replaceState(null, '', path);
  return render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry} mainTabs><Probe /><RouteOutlet /></PlatformProvider></I18nProvider>);
}
/** Runs `move` and waits until the browser has delivered `pops` traversals, after the Provider has handled each. */
const traverse = (move: () => void, pops = 1) => act(() => new Promise<void>(resolve => {
  let left = pops;
  const onPop = () => { if (--left === 0) { window.removeEventListener('popstate', onPop); resolve(); } };
  window.addEventListener('popstate', onPop);
  move();
}));
const back = () => traverse(() => window.history.back());
const field = (name: string) => screen.getByRole('textbox', { name }) as HTMLInputElement;
const type = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });
const values = () => [field('typed').value, field('kept').value];
const stampedTab = () => (window.history.state as { apTab?: { tab: string } } | null)?.apTab?.tab;

beforeEach(() => { guarded = false; localStorage.clear(); sessionStorage.clear(); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); window.history.replaceState(null, '', '/'); });

describe('two tabs on the main screen (#4523)', () => {
  it('remounts the same menu at the same address when its side screen becomes first', async () => {
    mount('/mars/live?v=1');
    act(() => { tabs.setSide({ menuId: 'live', params: {}, query: '?v=1' }); });
    const side = tabs.sides[0]!.id;
    const first = identity;
    type('typed', 'from the first screen');
    type('kept', 'from the first screen');
    act(() => { expect(tabs.closeFirst(side)).toBe(true); });
    expect(values()).toEqual(['', '']);
    expect(identity).not.toBe(first);
    type('typed', 'from the promoted screen');
    await back();
    expect(values()).toEqual(['', '']);
    expect(identity).toBe(first);
  });

  it('keeps text typed in one tab out of the other tab of the same menu, and asks before leaving unsaved input', async () => {
    guarded = true;
    mount('/mars/live');
    type('typed', 'from A');
    type('kept', 'from A');
    const first = identity;
    act(() => { tabs.activate('b', '/mars/live'); });
    expect(leave).not.toBeNull();
    expect(values()).toEqual(['from A', 'from A']);
    act(() => leave!.confirm());
    expect(values()).toEqual(['', '']);
    expect(identity).not.toBe(first);
    type('typed', 'from B');
    // Blocked: Back, then the correction.
    await traverse(() => window.history.back(), 2);
    expect(leave).not.toBeNull();
    expect(values()).toEqual(['from B', '']);
    await traverse(() => leave!.confirm());
    expect(values()).toEqual(['', '']);
    expect(identity).toBe(first);
  });

  it('keeps unapplied conditions with the tab they were made in', async () => {
    mount('/mars/apply');
    act(() => platform.queryDraft.setDraftPage({ q: 'from A' }));
    act(() => { tabs.activate('b', '/mars/apply'); });
    expect(platform.queryDraft.draft.page).toEqual([]);
    act(() => platform.queryDraft.setDraftPage({ q: 'from B' }));
    await back();
    expect(platform.queryDraft.draft.page).toEqual([['q', 'from A']]);
  });

  it('keeps the live tab of the window in sessionStorage and leaves a saved board as it was', async () => {
    const saved = JSON.stringify({
      v: 2, activeSheetId: 's1', sheets: [{
        id: 's1', name: 'Sheet 1', selectedPaneId: 'p1', tree: { type: 'group', panes: ['p1'], active: 'p1' },
        panes: [{ id: 'p1', screen: { menuId: 'live', params: {}, query: '' }, previous: null }],
      }],
    });
    localStorage.setItem(boardKey, saved);
    mount('/mars/live');
    const live = sessionStorage.getItem(tabKey);
    expect(live).not.toBeNull();
    act(() => { tabs.activate('b', '/mars/apply'); });
    await back();
    expect(stampedTab()).toBe(live);
    expect(localStorage.getItem(boardKey)).toBe(saved);
    expect(readTabLayoutSession(session.user.id, 'Sheet').doc).toEqual(JSON.parse(saved));
  });

  it('takes the live tab the window already holds after a reload', async () => {
    sessionStorage.setItem(tabKey, 't-held');
    mount('/mars/live');
    act(() => { tabs.activate('b', '/mars/apply'); });
    await back();
    expect(stampedTab()).toBe('t-held');
  });

  it('works as before when sessionStorage is blocked', async () => {
    vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(() => { throw new DOMException('blocked', 'SecurityError'); });
    mount('/mars/live');
    type('typed', 'still here');
    expect(values()).toEqual(['still here', '']);
    act(() => { tabs.activate('b', '/mars/apply'); });
    await back();
    expect(window.location.pathname).toBe('/mars/live');
    expect(values()).toEqual(['', '']);
  });
});

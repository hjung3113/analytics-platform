import { StrictMode, useLayoutEffect, useState } from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupId, spaceId, type MenuView, type Session } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry } from '../../index';
import {
  PaneScreenProvider,
  SavedViewPreview,
  SideScreenProvider,
  useHostPlatform,
  useLeaveRequest,
  useMainTabOptional,
  useTabDisplay,
  type LeaveRequest,
  type PaneScreen,
} from '../../host';
import { LentPanelPlatformContext } from '../contexts';
import { memoryStorage, noContext, testAdapter, testSavedView, testSession, testSpace } from '../../testing';

const menu = (id: string) => ({
  id, path: `/mars/${id}`, pageKeys: ['q'], group: groupId('g'), label: { ko: id, en: id }, description: { ko: '', en: '' }, icon: House,
  permission: 'platform:view' as const, requiresScope: false, context: { ...noContext, time: 'apply' as const }, savedViews: 'screen' as const, query: { mode: 'apply' as const }, pageType: 'analysis' as const,
  features: { export: false, savedView: true, annotate: false, compare: false, board: true },
});
const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'first' })],
  groups: [{ id: groupId('g'), label: { ko: 'G', en: 'G' }, icon: House, space: spaceId('mars') }],
  menus: [{ ...menu('first'), primary: true }, menu('second')],
});
const beside = (menuId: string): PaneScreen => ({ menuId, params: {}, query: '' });
const session = testSession(['platform:view']);
const previewView = testSavedView({
  id: 'v-preview', kind: 'menu-view', menuId: 'first', menuSchemaVersion: 1, page: [], chartOptions: {}, layout: null, panels: null,
}) as MenuView;

const HOPS = 6;
const settle = (move: () => void) => act(async () => {
  move();
  for (let i = 0; i < HOPS; i += 1) await new Promise(done => setTimeout(done, 0));
});

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  sessionStorage.setItem(`platform:tab:${session.user.id}`, 'a');
  window.history.replaceState(null, '', '/mars/first?v=1');
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

describe('useTabDisplay null places (#4754)', () => {
  function Probe({ onRead }: { onRead: (present: boolean) => void }) {
    const display = useTabDisplay<string>('ws');
    onRead(display !== null);
    return null;
  }

  it('returns null in a host without mainTabs', async () => {
    let present = true;
    render(<StrictMode><I18nProvider>
      <PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry} mainTabs={false}>
        <Probe onRead={value => { present = value; }} />
      </PlatformProvider>
    </I18nProvider></StrictMode>);
    await settle(() => {});
    expect(present).toBe(false);
  });

  it('returns null in a board pane', async () => {
    let present = true;
    render(<StrictMode><I18nProvider>
      <PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry} mainTabs>
        <PaneScreenProvider paneId="p" screen={beside('first')} onChange={() => {}} onLeave={() => {}}>
          <Probe onRead={value => { present = value; }} />
        </PaneScreenProvider>
      </PlatformProvider>
    </I18nProvider></StrictMode>);
    await settle(() => {});
    expect(present).toBe(false);
  });

  it('returns null in a lent panel', async () => {
    let present = true;
    render(<StrictMode><I18nProvider>
      <PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry} mainTabs>
        <LentPanelPlatformContext.Provider value={{ global: { scopeId: null } } as never}>
          <Probe onRead={value => { present = value; }} />
        </LentPanelPlatformContext.Provider>
      </PlatformProvider>
    </I18nProvider></StrictMode>);
    await settle(() => {});
    expect(present).toBe(false);
  });

  it('returns null in a saved view preview', async () => {
    let present = true;
    render(<StrictMode><I18nProvider>
      <PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry} mainTabs>
        <SavedViewPreview view={previewView} href="/mars/first?v=1" readOnly>
          <Probe onRead={value => { present = value; }} />
        </SavedViewPreview>
      </PlatformProvider>
    </I18nProvider></StrictMode>);
    await settle(() => {});
    expect(present).toBe(false);
  });
});

describe('useTabDisplay live tab isolation (#4754)', () => {
  it('keeps state per side id without sharing between two sides of the same menu, never guards leaving, and clears on session change', async () => {
    const owner = JSON.stringify([window.location.origin + '/', session.user.id]);
    window.history.replaceState({
      apIdx: 0, apSeg: 's',
      apTab: { v: 1, owner, tab: 'a', side: [beside('first'), { ...beside('first'), id: 'b' }] },
    }, '', '/mars/first?v=1');

    type Slot = { value: string | undefined; set: (next: string | undefined) => void };
    const slots: Record<string, Slot> = {};
    let tabs: NonNullable<ReturnType<typeof useMainTabOptional>>;
    let leave: LeaveRequest | null = null;

    function Reader({ id }: { id: string }) {
      const display = useTabDisplay<string>('ws');
      const [value, setValue] = useState<string | undefined>(() => display?.left);
      useLayoutEffect(() => { display?.keep(value); }, [display, value]);
      slots[id] = { value, set: setValue };
      return null;
    }
    function Outlet({ id }: { id: string }) {
      const { route } = useHostPlatform();
      const tab = useMainTabOptional()?.screenKey ?? '';
      return route ? <Reader key={`${tab}:${id}:${route.menu.id}`} id={id} /> : null;
    }
    function Host() {
      tabs = useMainTabOptional()!;
      leave = useLeaveRequest();
      return <>
        <Outlet id="main" />
        <SideScreenProvider side="side" onLeave={() => {}}><Outlet id="side" /></SideScreenProvider>
        <SideScreenProvider side="b" onLeave={() => {}}><Outlet id="b" /></SideScreenProvider>
      </>;
    }
    const renderApp = (currentSession: Session) => <StrictMode><I18nProvider>
      <PlatformProvider adapter={testAdapter({ session: () => currentSession })} registry={registry} mainTabs>
        <Host key={currentSession.user.id} />
      </PlatformProvider>
    </I18nProvider></StrictMode>;

    const view = render(renderApp(session));
    await settle(() => {});

    await settle(() => {
      slots.main!.set('main-tab');
      slots.side!.set('side-tab');
      slots.b!.set('side-b-tab');
    });

    // Switch to another main tab: no leave prompt, no beforeunload prompt.
    await settle(() => { tabs.activate('b', '/mars/second?v=1', []); });
    expect(leave).toBeNull();
    expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(true);

    // Return to tab `a` with both sides of the same menu: each place gets its own value back.
    await settle(() => {
      tabs.activate('a', '/mars/first?v=1', [
        { id: 'side', screen: beside('first') },
        { id: 'b', screen: beside('first') },
      ]);
    });
    expect([slots.main!.value, slots.side!.value, slots.b!.value]).toEqual(['main-tab', 'side-tab', 'side-b-tab']);

    // Session change clears display state.
    const nextSession = testSession(['platform:view'], { user: { id: 'other-user', name: 'Other' } });
    sessionStorage.setItem(`platform:tab:${nextSession.user.id}`, 'a');
    view.rerender(renderApp(nextSession));
    await settle(() => {});
    expect(slots.main!.value).toBeUndefined();
  });

  it('C4: refuses a late write from a closed tab owner even after reopening the same tab id, and from a replaced screen', async () => {
    let tabs: NonNullable<ReturnType<typeof useMainTabOptional>>;
    let host: ReturnType<typeof useHostPlatform>;
    let capturedKeep: ((value: string | undefined) => void) | null = null;
    let lastLeft: string | undefined;

    function Reader() {
      const display = useTabDisplay<string>('ws');
      lastLeft = display?.left;
      useLayoutEffect(() => {
        if (!display) return;
        capturedKeep = display.keep;
        if (display.left === undefined) display.keep('initial-from-a');
      }, [display]);
      return null;
    }
    function Screen() {
      host = useHostPlatform();
      tabs = useMainTabOptional()!;
      if (!host.route) return null;
      return <Reader key={`${tabs.screenKey}:${host.route.menu.id}`} />;
    }

    render(<StrictMode><I18nProvider>
      <PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry} mainTabs>
        <Screen />
      </PlatformProvider>
    </I18nProvider></StrictMode>);
    await settle(() => {});
    expect(capturedKeep).not.toBeNull();
    const oldKeepFromTabA = capturedKeep!;

    // Switch away to tab `b` and close tab `a` (`forget` calls `tabMemory.close`).
    await settle(() => { tabs.activate('b', '/mars/second?v=1', []); });
    act(() => { tabs.forget('a'); });

    // Late write from the closed tab's old owner must be refused.
    act(() => { oldKeepFromTabA('late-after-close'); });

    // Reopen tab `a` with the same id: must start fresh, not with the late write.
    await settle(() => { tabs.activate('a', '/mars/first?v=1', []); });
    expect(lastLeft).toBeUndefined();

    // Even after tab `a` is open again, the old owner from before close cannot write.
    act(() => { oldKeepFromTabA('late-after-reopen'); });
    await settle(() => { tabs.activate('b', '/mars/second?v=1', []); });
    await settle(() => { tabs.activate('a', '/mars/first?v=1', []); });
    expect(lastLeft).toBe('initial-from-a');

    // Place becomes another screen (`first` -> `second`) in tab `a`: old `first` owner cannot write back.
    const oldKeepFromFirst = capturedKeep!;
    await settle(() => { host.navigate('/mars/second?v=1'); });
    act(() => { oldKeepFromFirst('late-after-screen-change'); });
    await settle(() => { host.navigate('/mars/first?v=1'); });
    expect(lastLeft).toBeUndefined();
  });
});

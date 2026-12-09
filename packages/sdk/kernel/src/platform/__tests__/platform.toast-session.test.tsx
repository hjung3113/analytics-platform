import { act, cleanup, render, screen } from '@testing-library/react';
import { startTransition, StrictMode, Suspense, use, useEffect, useLayoutEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { House } from 'lucide-react';
import { groupId, type PlatformAdapter, type Session } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry } from '../../index';
import { useHostPlatform, useToastList, type HostPlatform } from '../../host';
import { ToastProbe, noContext, testAdapter, testMenu, testSession, testSpace } from '../../testing';

// #2075: toasts belong to one session generation (adapter, revision, user). The list is dropped on a new generation and a stale
// `toast` closure shows nothing, while a toast the new generation raises in the same commit (a layout effect on mount) stays.
const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'main' })],
  groups: [{ id: groupId('g'), label: { ko: '그룹', en: 'Group' }, icon: House, space: testSpace().id }],
  menus: [{ id: 'main', group: groupId('g'), primary: true, label: { ko: 'main', en: 'main' }, description: { ko: '', en: '' }, path: '/main', icon: House, permission: 'platform:view', requiresScope: false, context: noContext, pageType: 'overview', features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [] }],
});
let host!: HostPlatform;
function Probe() { host = useHostPlatform(); return null; }
function MountToast({ text }: { text: string }) {
  const { toast } = useHostPlatform();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- once per mount, like a screen announcing its arrival
  useLayoutEffect(() => { toast(text); }, []);
  return null;
}
function sessionAdapter(initial: Session) {
  let session = initial;
  const listeners = new Set<() => void>();
  const adapter = testAdapter({ session: () => session, subscribe: l => { listeners.add(l); return () => { listeners.delete(l); }; } });
  return { adapter, change: (next: Session) => act(async () => { session = next; listeners.forEach(l => l()); }) };
}
const tree = (adapter: PlatformAdapter, mountText?: string) => <I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
  <Probe />{mountText && <MountToast key={mountText} text={mountText} />}<ToastProbe />
</PlatformProvider></I18nProvider>;
const listed = () => screen.getByRole('list', { name: 'toasts' }).textContent;

afterEach(cleanup);

describe('toasts per session generation (#2075)', () => {
  it('drops the list on a change notice and refuses a stale toast closure', async () => {
    const { adapter, change } = sessionAdapter(testSession(['platform:view']));
    render(tree(adapter));
    act(() => { host.toast('u1 private'); });
    const stale = host.toast;
    await change(testSession(['platform:view'], { user: { id: 'u2', name: 'u2' } }));
    expect(listed()).toBe('');
    let id = 0;
    act(() => { id = stale('u1 late'); });
    expect(id).toBe(-1);
    expect(listed()).toBe('');
    act(() => { host.toast('u2 notice'); });
    expect(listed()).toBe('u2 notice');
  });

  it('on an adapter swap keeps the toast the new generation raises while mounting, and drops the old one', () => {
    const { rerender } = render(tree(sessionAdapter(testSession(['platform:view'])).adapter, 'first mount'));
    act(() => { host.toast('u1 private'); });
    expect(listed()).toBe('first mountu1 private');
    rerender(tree(sessionAdapter(testSession(['platform:view'])).adapter, 'second mount'));
    expect(listed()).toBe('second mount');
  });

  it('can raise a toast in the same generation after a parent Suspense boundary reveals the Provider', async () => {
    const { adapter } = sessionAdapter(testSession(['platform:view']));
    let reveal = () => {};
    const promise = new Promise<void>(resolve => { reveal = resolve; });
    function Suspend({ waiting }: { waiting: boolean }) {
      if (waiting) use(promise);
      return null;
    }
    const view = (waiting: boolean) => <Suspense fallback={<div>Loading</div>}>
      <I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
        <Probe /><ToastProbe /><Suspend waiting={waiting} />
      </PlatformProvider></I18nProvider>
    </Suspense>;
    const { rerender } = render(view(false));
    const { isCurrentGeneration, toast } = host;
    expect(isCurrentGeneration()).toBe(true);

    await act(async () => { rerender(view(true)); });
    expect(screen.getByText('Loading')).toBeVisible();
    await act(async () => { await Promise.resolve(); });
    expect(screen.getByText('Loading')).toBeVisible();

    await act(async () => { reveal(); });
    expect(screen.queryByText('Loading')).toBeNull();
    expect.soft(isCurrentGeneration()).toBe(true);
    let id = 0;
    act(() => { id = toast('after reveal'); });
    expect.soft(id).toBeGreaterThan(0);
    expect(listed()).toBe('after reveal');
  });

  it('commits a save toast with the completion state that triggers navigation', async () => {
    const { adapter } = sessionAdapter(testSession(['platform:view']));
    const group = groupId('g');
    const routes = createRegistry({
      spaces: [testSpace({ homeMenuId: 'main' })],
      groups: [{ id: group, label: { ko: '그룹', en: 'Group' }, icon: House, space: testSpace().id }],
      menus: [
        testMenu({ id: 'main', group, path: '/mars/main', primary: true, pageKeys: ['filter'], repeatedPageKeys: ['filter'] }),
        testMenu({ id: 'detail', group, path: '/mars/detail', primary: false }),
      ],
    });
    const commits: boolean[] = [];
    let completeSave = () => {};
    function Save() {
      const { linkTo, navigate, pathname, pageParams, setPage, toast } = useHostPlatform();
      const toasts = useToastList();
      const [saved, setSaved] = useState(false);
      const needsPreset = pathname === '/mars/main' && pageParams('filter').length === 0;
      useLayoutEffect(() => {
        completeSave = () => startTransition(() => {
          toast('Saved');
          setSaved(true);
        });
      }, [toast]);
      useLayoutEffect(() => {
        if (toasts.length > 0) commits.push(saved);
      }, [saved, toasts]);
      useEffect(() => {
        if (saved && pathname === '/mars/main') navigate(linkTo('detail'));
      }, [saved, pathname, navigate, linkTo]);
      useEffect(() => {
        if (needsPreset) setPage({ filter: ['one', 'two'] }, { replace: true });
      }, [needsPreset, setPage]);
      return null;
    }
    window.history.replaceState(null, '', '/mars/main?v=1');
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={routes}><Save /><ToastProbe /></PlatformProvider></I18nProvider>);
    expect(new URLSearchParams(window.location.search).getAll('filter')).toEqual(['one', 'two']);
    await act(async () => { await Promise.resolve(); completeSave(); });
    expect(window.location.pathname).toBe('/mars/detail');
    expect(new URLSearchParams(window.location.search).has('filter')).toBe(false);
    expect(listed()).toBe('Saved');
    expect(commits).toEqual([true]);
  });

  it.each([
    { operation: 'dismiss', urgent: (older: number) => { host.dismissToast(older); }, expected: 'Saved' },
    // The cap is two: the urgent toast evicts «Older» (the save toast stays).
    { operation: 'toast', urgent: () => { host.toast('Other'); }, expected: 'SavedOther' },
  ])('keeps the save toast pending during an urgent $operation', ({ urgent, expected }) => {
    const { adapter } = sessionAdapter(testSession(['platform:view']));
    const commits: boolean[] = [];
    let completeSave = () => {};
    function Save() {
      const { toast } = useHostPlatform();
      const toasts = useToastList();
      const [saved, setSaved] = useState(false);
      useLayoutEffect(() => {
        completeSave = () => startTransition(() => {
          toast('Saved');
          setSaved(true);
        });
      }, [toast]);
      useLayoutEffect(() => {
        if (toasts.some(entry => entry.text === 'Saved')) commits.push(saved);
      }, [saved, toasts]);
      return null;
    }
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
      <Probe /><Save /><ToastProbe />
    </PlatformProvider></I18nProvider>);
    let older = 0;
    act(() => { older = host.toast('Older'); });

    act(() => {
      completeSave();
      flushSync(() => urgent(older));
    });

    expect(commits).toEqual([true]);
    expect(listed()).toBe(expected);
  });

  // C3: StrictMode's replay releases the Provider's effects for a moment; a descendant's layout setup runs again before the Provider's.
  it('under StrictMode keeps the toast a current-generation layout effect raises again after its cleanup dismissed the first one', () => {
    const ids: number[] = [];
    function Raise() {
      const { toast, dismissToast } = useHostPlatform();
      useLayoutEffect(() => {
        const id = toast('현재 세대 알림');
        ids.push(id);
        return () => dismissToast(id);
      }, [toast, dismissToast]);
      return null;
    }
    render(<StrictMode><I18nProvider><PlatformProvider adapter={sessionAdapter(testSession(['platform:view'])).adapter} registry={registry}>
      <Raise /><ToastProbe />
    </PlatformProvider></I18nProvider></StrictMode>);
    expect(listed()).toBe('현재 세대 알림');
    expect(ids).toHaveLength(2);
    expect(ids.at(-1)).toBeGreaterThan(0);
  });

  it('keeps the newest two toasts: a third evicts the oldest and clears its timer', () => {
    vi.useFakeTimers();
    try {
      render(tree(sessionAdapter(testSession(['platform:view'])).adapter));
      const timers = vi.getTimerCount();
      act(() => { host.toast('첫째'); host.toast('둘째'); });
      act(() => { host.toast('셋째'); });
      expect(listed()).toBe('둘째셋째');
      expect(vi.getTimerCount()).toBe(timers + 2);
      act(() => { vi.advanceTimersByTime(5000); });
      expect(listed()).toBe('');
    } finally { vi.useRealTimers(); }
  });
  it('an urgent toast committed while an older one is still pending does not disarm it: it expires on schedule and still holds and releases', async () => {
    const { adapter, change } = sessionAdapter(testSession(['platform:view']));
    const commits: string[] = [];
    let completeSave = () => {};
    let savedId = -1;
    function Save() {
      const { toast } = useHostPlatform();
      const toasts = useToastList();
      const [saved, setSaved] = useState(false);
      useLayoutEffect(() => {
        completeSave = () => startTransition(() => { savedId = toast('Saved'); setSaved(true); });
      }, [toast]);
      useLayoutEffect(() => {
        if (toasts.some(entry => entry.text === 'Saved')) commits.push(toasts.map(entry => entry.text).join(','));
      }, [saved, toasts]);
      return null;
    }
    function Log() {
      const toasts = useToastList();
      useLayoutEffect(() => { commits.push(toasts.map(entry => entry.text).join(',')); }, [toasts]);
      return null;
    }
    vi.useFakeTimers();
    try {
      const view = render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
        <Probe /><Log /><Save /><ToastProbe />
      </PlatformProvider></I18nProvider>);
      const timers = vi.getTimerCount();
      act(() => { host.toast('Older'); });
      // Outside `act`: inside its scope React entangles the two list updates and commits them together.
      completeSave(); flushSync(() => host.toast('Other'));
      await act(async () => {});
      // The urgent commit came first and evicted «Older»; the pending «Saved» committed after it with its timer intact.
      expect(commits).toEqual(['', 'Older', 'Older,Other', 'Saved,Other', 'Saved,Other']);
      expect(listed()).toBe('SavedOther');
      act(() => { vi.advanceTimersByTime(4000); });
      expect(listed()).toBe('SavedOther');
      act(() => { host.holdToast(savedId, true); });
      act(() => { vi.advanceTimersByTime(2000); });
      // Held: «Saved» outlives its 5 s; «Other», raised about the same time and not held, is gone.
      expect(listed()).toBe('Saved');
      act(() => { host.holdToast(savedId, false); });
      act(() => { vi.advanceTimersByTime(4000); });
      expect(listed()).toBe('Saved');
      // Released: a fresh 5 s, then gone by its own timer.
      act(() => { vi.advanceTimersByTime(1000); });
      expect(listed()).toBe('');
      // No toast timer outlives the list: none after expiry, none after a session change, none after unmount.
      expect(vi.getTimerCount()).toBe(timers);
      let late = 0;
      act(() => { late = host.toast('늦게'); });
      await change(testSession(['platform:view'], { user: { id: 'u2', name: 'u2' } }));
      expect(vi.getTimerCount()).toBe(timers);
      act(() => { host.toast('새 세대'); });
      view.unmount();
      act(() => { vi.advanceTimersByTime(5000); });
      expect(vi.getTimerCount()).toBe(timers);
      expect(late).toBeGreaterThan(0);
    } finally { vi.useRealTimers(); }
  });


  it('a third toast queued by a transition that suspends does not disarm a toast still on screen', async () => {
    const { adapter } = sessionAdapter(testSession(['platform:view']));
    let raise = () => {};
    // Never resolves: «셋째» stays queued behind the suspension for the whole test.
    const gate = new Promise<void>(() => {});
    function Suspender() { use(gate); return null; }
    function Suspend() {
      const [waiting, setWaiting] = useState(false);
      useLayoutEffect(() => {
        raise = () => startTransition(() => { host.toast('셋째'); setWaiting(true); });
      }, []);
      return waiting ? <Suspender /> : null;
    }
    const commits: string[] = [];
    function Log() {
      const toasts = useToastList();
      useLayoutEffect(() => { commits.push(toasts.map(toast => toast.text).join(',')); }, [toasts]);
      return null;
    }
    vi.useFakeTimers();
    try {
      render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
        <Probe /><Log /><ToastProbe /><Suspense fallback={null}><Suspend /></Suspense>
      </PlatformProvider></I18nProvider>);
      act(() => { host.toast('첫째'); host.toast('둘째', { durationMs: 6000 }); });
      await act(async () => { raise(); });
      // «셋째» is queued behind a suspended transition: the screen still shows the first two, so the first keeps its timer.
      expect(commits.at(-1)).toBe('첫째,둘째');
      act(() => { vi.advanceTimersByTime(5000); });
      expect(commits.at(-1)).toBe('둘째');
    } finally { vi.useRealTimers(); }
  });
});

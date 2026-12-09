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

afterEach(() => { cleanup(); vi.useRealTimers(); });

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
});
describe('committed toast lifetimes', () => {
  function setup() {
    vi.useFakeTimers();
    const session = sessionAdapter(testSession(['platform:view']));
    const mounted = render(tree(session.adapter));
    act(() => { vi.runOnlyPendingTimers(); });
    return { ...session, ...mounted };
  }

  it('creates timers only for the two survivors of a three-toast batch', () => {
    setup();
    const base = vi.getTimerCount();
    let first = 0;
    act(() => {
      first = host.toast('First', { durationMs: 100 });
      host.toast('Second', { durationMs: 500 });
      host.toast('Third', { durationMs: 1000 });
    });
    expect.soft(listed()).toBe('SecondThird');
    expect(vi.getTimerCount()).toBe(base + 2);
    act(() => {
      host.holdToast(first, false);
      vi.advanceTimersByTime(100);
    });
    expect(listed()).toBe('SecondThird');
    expect(vi.getTimerCount()).toBe(base + 2);
    act(() => { vi.advanceTimersByTime(900); });
    expect(listed()).toBe('');
    expect(vi.getTimerCount()).toBe(base);
  });

  it('keeps the visible timer and starts the pending toast timer only after the transition commits', async () => {
    vi.useFakeTimers();
    const { adapter } = sessionAdapter(testSession(['platform:view']));
    let reveal = () => {};
    const gate = new Promise<void>(resolve => { reveal = resolve; });
    let beginSave = () => {};
    function Save() {
      const [waiting, setWaiting] = useState(false);
      useLayoutEffect(() => {
        beginSave = () => startTransition(() => {
          host.toast('Saved', { durationMs: 100 });
          setWaiting(true);
        });
      }, []);
      if (waiting) use(gate);
      return null;
    }
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
      <Probe /><Suspense><Save /><ToastProbe /></Suspense>
    </PlatformProvider></I18nProvider>);
    const base = vi.getTimerCount();
    act(() => { host.toast('Older', { durationMs: 300 }); });

    // Keep the urgent commit and the transition in separate React batches.
    const globals = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const previousActEnvironment = globals.IS_REACT_ACT_ENVIRONMENT;
    globals.IS_REACT_ACT_ENVIRONMENT = false;
    try {
      beginSave();
      flushSync(() => { host.toast('Other', { durationMs: 1000 }); });
    } finally {
      globals.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
    }
    expect(listed()).toBe('OlderOther');
    expect.soft(vi.getTimerCount()).toBe(base + 2);
    await act(async () => { vi.advanceTimersByTime(300); });
    expect(listed()).toBe('Other');
    const timersWhileBlocked = vi.getTimerCount();
    await act(async () => { reveal(); });
    expect(listed()).toBe('SavedOther');
    expect(vi.getTimerCount()).toBe(timersWhileBlocked + 1);
    act(() => { vi.advanceTimersByTime(99); });
    expect(listed()).toBe('SavedOther');
    act(() => { vi.advanceTimersByTime(1); });
    expect(listed()).toBe('Other');
  });

  it('retires a held eviction and ignores a later release of that id', () => {
    setup();
    const base = vi.getTimerCount();
    let first = 0;
    act(() => {
      first = host.toast('Held');
      host.toast('Second');
    });
    act(() => { host.holdToast(first, true); });
    expect(vi.getTimerCount()).toBe(base + 1);
    act(() => { host.toast('Third'); });
    expect.soft(listed()).toBe('SecondThird');
    act(() => { host.holdToast(first, false); });
    expect(vi.getTimerCount()).toBe(base + 2);
    act(() => { vi.advanceTimersByTime(5000); });
    expect(listed()).toBe('');
    expect(vi.getTimerCount()).toBe(base);
  });

  it.each([
    { tones: ['danger', 'info', 'info'], survivors: 'FirstThird' },
    { tones: ['danger', 'danger', 'info'], survivors: 'FirstSecond' },
    { tones: ['danger', 'danger', 'danger'], survivors: 'SecondThird' },
  ] as const)('handles overflow with tones $tones', ({ tones, survivors }) => {
    setup();
    act(() => {
      host.toast('First', { tone: tones[0] });
      host.toast('Second', { tone: tones[1] });
      host.toast('Third', { tone: tones[2] });
    });
    expect(listed()).toBe(survivors);
  });

  it.each(['session change', 'unmount'])('clears outstanding timers on %s', async boundary => {
    const { change, unmount } = setup();
    const base = vi.getTimerCount();
    act(() => {
      host.toast('First');
      host.toast('Second', { durationMs: 60000 });
    });
    expect(vi.getTimerCount()).toBe(base + 2);
    if (boundary === 'session change') {
      await change(testSession(['platform:view'], { user: { id: 'u2', name: 'u2' } }));
      expect(listed()).toBe('');
    } else {
      unmount();
    }
    expect(vi.getTimerCount()).toBe(base);
    act(() => { vi.advanceTimersByTime(60000); });
    expect(vi.getTimerCount()).toBe(base);
  });

  it('keeps an action toast without a duration through hold, release and elapsed time', () => {
    setup();
    const base = vi.getTimerCount();
    const onAction = vi.fn();
    let id = 0;
    act(() => { id = host.toast('Action', { action: { label: 'Undo', onAction } }); });
    act(() => { host.holdToast(id, true); });
    act(() => { host.holdToast(id, false); });
    expect(vi.getTimerCount()).toBe(base);
    act(() => { vi.advanceTimersByTime(60000); });
    expect(listed()).toBe('Action');
    expect(onAction).not.toHaveBeenCalled();
  });

  it('resumes only the remaining time when the hold is released', () => {
    setup();
    let id = 0;
    act(() => { id = host.toast('Timed'); });
    act(() => { vi.advanceTimersByTime(3000); });
    act(() => { host.holdToast(id, true); });
    act(() => { vi.advanceTimersByTime(10000); });
    expect(listed()).toBe('Timed');
    act(() => { host.holdToast(id, false); });
    act(() => { vi.advanceTimersByTime(1999); });
    expect(listed()).toBe('Timed');
    act(() => { vi.advanceTimersByTime(1); });
    expect(listed()).toBe('');
  });

  it.each(['backward', 'forward'] as const)('keeps the elapsed lifetime across a %s wall-clock jump', direction => {
    setup();
    let id = 0;
    act(() => { id = host.toast('Timed'); });
    act(() => { vi.advanceTimersByTime(3000); });
    vi.setSystemTime(Date.now() + (direction === 'backward' ? -1 : 1) * 3600000);

    // Adding a second entry reconciles the running timer before the hold captures its remaining time.
    act(() => { host.toast('Other', { action: { label: 'Other action', onAction: vi.fn() } }); });
    act(() => { vi.advanceTimersByTime(500); });
    expect(listed()).toBe('TimedOther');
    act(() => { host.holdToast(id, true); });
    act(() => { vi.advanceTimersByTime(10000); });
    expect(listed()).toBe('TimedOther');
    act(() => { host.holdToast(id, false); });
    act(() => { vi.advanceTimersByTime(1499); });
    expect(listed()).toBe('TimedOther');
    act(() => { vi.advanceTimersByTime(1); });
    expect(listed()).toBe('Other');
  });
});

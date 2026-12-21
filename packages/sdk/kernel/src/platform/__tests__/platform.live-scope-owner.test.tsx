import { act, cleanup, render } from '@testing-library/react';
import { House } from 'lucide-react';
import { Activity, useInsertionEffect, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { contextCapabilities, groupId, spaceId, type MenuView } from '@ap/contracts';
import { I18nProvider } from '../../i18n';
import { LentPanel, registerLentPanel, type LentPanelProps } from '../../registry/LentPanel';
import { createRegistry } from '../../registry/registry';
import { SavedViewPreview } from '../../saved-view/SavedViewPreview';
import { noContext, testAdapter, testMenu, testSavedView, testScreen, testSession, testSpace } from '../../testing';
import { PaneScreenProvider, PlatformProvider, type PaneScreen } from '../platform';
import { useHostPlatformSelector, useReadLiveScreenScope, useSubscribeScreen } from '../subscriptions';

const space = testSpace({ id: spaceId('mars'), homeMenuId: 'main-menu' });
const group = groupId('owner-group');
const LENT_SOURCE = 'live-scope-source/summary';
const context = contextCapabilities({ time: 'apply', selection: 'apply' });
const registry = createRegistry({
  spaces: [space],
  groups: [{ id: group, label: { ko: 'Owner', en: 'Owner' }, icon: House, space: space.id }],
  menus: [
    testMenu({
      id: 'main-menu', group, path: '/main-menu', primary: true, permission: 'platform:view',
      requiresScope: false, context: noContext, pageKeys: ['page'],
      features: { export: false, savedView: false, annotate: false, compare: false, board: true },
    }),
    testMenu({
      id: 'outer-pane', group, path: '/outer-pane', primary: false, permission: 'platform:view',
      requiresScope: true, context, pageKeys: ['page'],
      features: { export: false, savedView: false, annotate: false, compare: false, board: true },
    }),
    testMenu({
      id: 'inner-main', group, path: '/inner-main', primary: false, permission: 'platform:view',
      requiresScope: false, context: noContext, pageKeys: ['page'],
      features: { export: false, savedView: false, annotate: false, compare: false, board: true },
      lentPanels: [{
        source: LENT_SOURCE,
        context: {},
        page: { level: { kind: 'value', key: 'level' } },
      }],
    }),
    testMenu({
      id: 'preview-menu', group, path: '/preview-menu', primary: false, permission: 'platform:view',
      requiresScope: false, context: noContext, pageKeys: ['page'],
      features: { export: false, savedView: false, annotate: false, compare: false, board: true },
    }),
    testMenu({
      id: 'live-scope-source', group, path: '/live-scope-source', primary: false, permission: 'platform:view',
      requiresScope: false, context: noContext, pageKeys: ['level'], component: testScreen,
      panels: [{
        id: 'summary', title: { ko: '요약', en: 'Summary' }, queryInputs: { page: [{ key: 'level', required: true }] },
        displayInputs: {}, outputs: [], grain: 'dailyStat', endpoints: [],
      }],
    }),
  ],
});

const session = testSession(['platform:view'], {
  user: { id: 'u1' },
  scopes: [{ id: 'MEM', label: 'MEM', grantedRooms: 1, totalRooms: 1 }],
});
const makeAdapter = () => testAdapter({
  session: () => session,
  async validateScope() { return { status: 'valid', grantedRooms: [] }; },
});

const PERIOD = 'from=2026-01-01T00:00:00&to=2026-01-02T00:00:00';
const PANE_SCREEN: PaneScreen = { menuId: 'outer-pane', params: {}, query: `?v=1&scopeId=MEM&${PERIOD}&page=1` };
const PREVIEW_VIEW = testSavedView({
  id: 'pv-live', name: 'PV', kind: 'menu-view', menuId: 'preview-menu', menuSchemaVersion: 1,
  context: {}, page: [], chartOptions: {}, layout: null,
}) as MenuView;

const flushMicrotasks = () => new Promise<void>(resolve => queueMicrotask(() => queueMicrotask(resolve)));

afterEach(() => {
  cleanup();
  window.history.replaceState(null, '', '/');
});

describe('useReadLiveScreenScope nearest-owner resolution (recheck 5 finding 2)', () => {
  it('reads an inner PlatformProvider instead of an outer PaneScreenProvider and throws after inner unmount', async () => {
    window.history.replaceState(null, '', '/mars/inner-main?v=1&page=1');
    const adapter = makeAdapter();
    let readInner!: ReturnType<typeof useReadLiveScreenScope>;
    function InnerProbe() {
      const read = useReadLiveScreenScope();
      useLayoutEffect(() => { readInner = read; }, [read]);
      return null;
    }
    const tree = (showInner: boolean) => (
      <I18nProvider>
        <PlatformProvider adapter={adapter} registry={registry}>
          <PaneScreenProvider paneId="outer" screen={PANE_SCREEN} onChange={() => {}} onLeave={() => {}}>
            {showInner && (
              <PlatformProvider adapter={adapter} registry={registry}>
                <InnerProbe />
              </PlatformProvider>
            )}
          </PaneScreenProvider>
        </PlatformProvider>
      </I18nProvider>
    );
    const ui = render(tree(true));
    await act(async () => { await flushMicrotasks(); });
    expect(readInner().route?.menu.id).toBe('inner-main');
    expect(readInner().scope.scopeId).toBeNull();

    // Unmount the inner PlatformProvider while the outer PaneScreenProvider stays mounted.
    await act(async () => { ui.rerender(tree(false)); });
    expect(() => readInner()).toThrow('Platform screen is no longer mounted');
  });

  it('reads an inner SavedViewPreview inside an outer LentPanel and hands lent actions back to the nearest receiver', async () => {
    window.history.replaceState(null, '', `/mars/inner-main?v=1&scopeId=MEM&${PERIOD}&page=1`);
    const adapter = makeAdapter();
    let readLent!: ReturnType<typeof useReadLiveScreenScope>;
    let readPreview!: ReturnType<typeof useReadLiveScreenScope>;
    let readHeader!: ReturnType<typeof useReadLiveScreenScope>;

    function PreviewProbe() {
      const read = useReadLiveScreenScope();
      useLayoutEffect(() => { readPreview = read; }, [read]);
      return null;
    }
    function HeaderProbe() {
      const read = useReadLiveScreenScope();
      useLayoutEffect(() => { readHeader = read; }, [read]);
      return null;
    }
    registerLentPanel(LENT_SOURCE, ({ actions }: LentPanelProps) => {
      const read = useReadLiveScreenScope();
      useLayoutEffect(() => { readLent = read; }, [read]);
      return (
        <div>
          {actions}
          <SavedViewPreview view={PREVIEW_VIEW} href="/mars/preview-menu?v=1&page=1">
            <PreviewProbe />
          </SavedViewPreview>
        </div>
      );
    });

    render(
      <I18nProvider>
        <PlatformProvider adapter={adapter} registry={registry}>
          <LentPanel source={LENT_SOURCE} values={{ level: 'lvl-1' }} actions={<HeaderProbe />} />
        </PlatformProvider>
      </I18nProvider>,
    );
    await act(async () => { await flushMicrotasks(); });

    expect(readLent().route).toBeNull();
    expect(readLent().scope.status).toBe('none');
    expect(readPreview().route?.menu.id).toBe('preview-menu');
    expect(readHeader().route?.menu.id).toBe('inner-main');
    expect(readHeader().scope.scopeId).toBe('MEM');
  });
});

describe('useSubscribeScreen single publication path (DESIGN3)', () => {
  const paneScreen = (page: string): PaneScreen => ({
    menuId: 'main-menu',
    params: {},
    query: `?v=1&page=${page}`,
  });

  function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>(r => { resolve = r; });
    return { promise, resolve };
  }

  it('K1: publishes hidden controlled pane prop updates exactly once in order, nothing on hide or reveal', async () => {
    window.history.replaceState(null, '', '/mars/main-menu?v=1&page=1');
    const adapter = makeAdapter();
    const log: (string | null)[] = [];
    function Probe() {
      const subscribe = useSubscribeScreen();
      useInsertionEffect(() => subscribe(platform => { log.push(platform.pageParam('page')); }), [subscribe]);
      return null;
    }
    const tree = (mode: 'visible' | 'hidden', page: string) => (
      <I18nProvider>
        <PlatformProvider adapter={adapter} registry={registry}>
          <Activity mode={mode}>
            <PaneScreenProvider paneId="k1" screen={paneScreen(page)} onChange={() => {}} onLeave={() => {}}>
              <Probe />
            </PaneScreenProvider>
          </Activity>
        </PlatformProvider>
      </I18nProvider>
    );
    const ui = render(tree('visible', '2'));
    await act(async () => { await flushMicrotasks(); });
    log.length = 0;

    await act(async () => { ui.rerender(tree('hidden', '2')); });
    expect(log).toEqual([]);
    await act(async () => { ui.rerender(tree('hidden', '3')); });
    await act(async () => { ui.rerender(tree('hidden', '2')); });
    expect(log).toEqual(['3', '2']);

    await act(async () => { ui.rerender(tree('visible', '2')); await flushMicrotasks(); });
    expect(log).toEqual(['3', '2']);
  });

  it('K2: publishes main setPage synchronously before act flushes and exactly once', async () => {
    window.history.replaceState(null, '', '/mars/main-menu?v=1&page=1');
    const adapter = makeAdapter();
    const log: (string | null)[] = [];
    let setPage!: (next: Record<string, string>) => void;
    function Probe() {
      const subscribe = useSubscribeScreen();
      setPage = useHostPlatformSelector(p => p.setPage);
      useInsertionEffect(() => subscribe(platform => { log.push(platform.pageParam('page')); }), [subscribe]);
      return null;
    }
    render(
      <I18nProvider>
        <PlatformProvider adapter={adapter} registry={registry}>
          <Probe />
        </PlatformProvider>
      </I18nProvider>,
    );
    await act(async () => { await flushMicrotasks(); });
    log.length = 0;

    let insideAct: (string | null)[] = [];
    act(() => {
      setPage({ page: '2' });
      insideAct = [...log];
    });
    expect(insideAct).toEqual(['2']);
    expect(log).toEqual(['2']);
  });

  it('K3: publishes Scope verdict before React commits and deduplicates repeated status', async () => {
    window.history.replaceState(null, '', `/mars/outer-pane?v=1&scopeId=MEM&${PERIOD}&page=1`);
    const gate = deferred();
    const adapter = testAdapter({
      session: () => session,
      async validateScope() {
        await gate.promise;
        return { status: 'valid', grantedRooms: [] };
      },
    });
    const log: string[] = [];
    function Probe() {
      const subscribe = useSubscribeScreen();
      useInsertionEffect(() => subscribe(platform => { log.push(platform.scope.status); }), [subscribe]);
      return null;
    }
    render(
      <I18nProvider>
        <PlatformProvider adapter={adapter} registry={registry}>
          <Probe />
        </PlatformProvider>
      </I18nProvider>,
    );
    await act(async () => { await flushMicrotasks(); });
    log.length = 0;

    let beforeReturn: string[] = [];
    await act(async () => {
      gate.resolve();
      await flushMicrotasks();
      beforeReturn = [...log];
    });
    expect(beforeReturn.at(-1)).toBe('valid');
    expect(log.filter(status => status === 'valid')).toHaveLength(1);
  });

  it('K4: throws when registering after owner unmount and unsubscribe stays safe', async () => {
    window.history.replaceState(null, '', '/mars/main-menu?v=1&page=1');
    const adapter = makeAdapter();
    let retainedSubscribe!: ReturnType<typeof useSubscribeScreen>;
    let unsubscribe!: () => void;
    function Probe() {
      const subscribe = useSubscribeScreen();
      useInsertionEffect(() => {
        retainedSubscribe = subscribe;
        unsubscribe = subscribe(() => {});
        return unsubscribe;
      }, [subscribe]);
      return null;
    }
    const tree = (showPane: boolean) => (
      <I18nProvider>
        <PlatformProvider adapter={adapter} registry={registry}>
          {showPane && (
            <PaneScreenProvider paneId="k4" screen={paneScreen('1')} onChange={() => {}} onLeave={() => {}}>
              <Probe />
            </PaneScreenProvider>
          )}
        </PlatformProvider>
      </I18nProvider>
    );
    const ui = render(tree(true));
    await act(async () => { await flushMicrotasks(); });

    await act(async () => { ui.rerender(tree(false)); });
    expect(() => retainedSubscribe(() => {})).toThrow('Platform screen is no longer mounted');
    expect(() => unsubscribe()).not.toThrow();
  });

  it('K5: defers commit-time returned wake to a microtask without insertion-effect error', async () => {
    window.history.replaceState(null, '', '/mars/main-menu?v=1&page=1');
    const adapter = makeAdapter();
    const calls: (string | null)[] = [];
    function Probe() {
      const subscribe = useSubscribeScreen();
      const [page, setPage] = useState<string | null>('2');
      useInsertionEffect(() => subscribe(platform => {
        const next = platform.pageParam('page');
        calls.push(next);
        return () => { setPage(next); };
      }), [subscribe]);
      return <span data-testid="k5-page">{page}</span>;
    }
    const tree = (page: string) => (
      <I18nProvider>
        <PlatformProvider adapter={adapter} registry={registry}>
          <PaneScreenProvider paneId="k5" screen={paneScreen(page)} onChange={() => {}} onLeave={() => {}}>
            <Probe />
          </PaneScreenProvider>
        </PlatformProvider>
      </I18nProvider>
    );
    const ui = render(tree('2'));
    await act(async () => { await flushMicrotasks(); });
    calls.length = 0;

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    flushSync(() => { ui.rerender(tree('3')); });
    expect(calls).toEqual(['3']);
    const insertionErrors = errorSpy.mock.calls.filter(call => call.some(arg => String(arg).includes('useInsertionEffect must not schedule updates')));
    expect(insertionErrors).toEqual([]);
    errorSpy.mockRestore();

    await act(async () => { await flushMicrotasks(); });
    expect(ui.getByTestId('k5-page').textContent).toBe('3');
  });

  it('K6: delivers re-entrant acceptances in FIFO order', async () => {
    window.history.replaceState(null, '', '/mars/main-menu?v=1&page=1');
    const adapter = makeAdapter();
    const secondLog: (string | null)[] = [];
    let setPage!: (next: Record<string, string>) => void;
    function Probe() {
      const subscribe = useSubscribeScreen();
      setPage = useHostPlatformSelector(p => p.setPage);
      useInsertionEffect(() => {
        const unsub1 = subscribe(platform => {
          if (platform.pageParam('page') === '2') setPage({ page: '3' });
        });
        const unsub2 = subscribe(platform => {
          secondLog.push(platform.pageParam('page'));
        });
        return () => { unsub1(); unsub2(); };
      }, [subscribe]);
      return null;
    }
    render(
      <I18nProvider>
        <PlatformProvider adapter={adapter} registry={registry}>
          <Probe />
        </PlatformProvider>
      </I18nProvider>,
    );
    await act(async () => { await flushMicrotasks(); });
    secondLog.length = 0;

    act(() => { setPage({ page: '2' }); });
    expect(secondLog).toEqual(['2', '3']);
  });

  const formatState = (page: string | null, favorites: readonly string[]) => `${page}:${favorites.includes('main-menu') ? 1 : 0}`;

  describe('cross-phase returned notification ordering', () => {
    afterEach(() => {
      window.localStorage.clear();
    });

    it('K7: drains commit and following same-turn event returned notifications in acceptance order', async () => {
    window.history.replaceState(null, '', '/mars/main-menu?v=1&page=1');
    const adapter = makeAdapter();
    const trace: string[] = [];
    let toggleFavorite!: (menuId: string) => void;
    function Probe() {
      const subscribe = useSubscribeScreen();
      toggleFavorite = useHostPlatformSelector(p => p.toggleFavorite);
      const live = useHostPlatformSelector(p => formatState(p.pageParam('page'), p.favorites));
      const [rendered, setRendered] = useState('2:0');
      useInsertionEffect(() => subscribe(platform => {
        const next = formatState(platform.pageParam('page'), platform.favorites);
        trace.push(`accept ${next}`);
        return () => {
          trace.push(`wake ${next}`);
          setRendered(next);
        };
      }), [subscribe]);
      return (
        <>
          <span data-testid="k7-rendered">{rendered}</span>
          <span data-testid="k7-live">{live}</span>
        </>
      );
    }
    const tree = (page: string) => (
      <I18nProvider>
        <PlatformProvider adapter={adapter} registry={registry}>
          <PaneScreenProvider paneId="k7" screen={paneScreen(page)} onChange={() => {}} onLeave={() => {}}>
            <Probe />
          </PaneScreenProvider>
        </PlatformProvider>
      </I18nProvider>
    );
    const ui = render(tree('2'));
    await act(async () => { await flushMicrotasks(); });
    trace.length = 0;

    flushSync(() => { ui.rerender(tree('3')); });
    toggleFavorite('main-menu');

    await act(async () => { await flushMicrotasks(); });
    expect(ui.getByTestId('k7-live').textContent).toBe('3:1');
    expect(ui.getByTestId('k7-rendered').textContent).toBe('3:1');
    expect(trace).toEqual(['accept 3:0', 'accept 3:1', 'wake 3:0', 'wake 3:1']);
  });

  it('K8: drains commit and child layout-effect event returned notifications in acceptance order', async () => {
    window.history.replaceState(null, '', '/mars/main-menu?v=1&page=1');
    const adapter = makeAdapter();
    const trace: string[] = [];
    function Probe() {
      const subscribe = useSubscribeScreen();
      const toggleFavorite = useHostPlatformSelector(p => p.toggleFavorite);
      const live = useHostPlatformSelector(p => formatState(p.pageParam('page'), p.favorites));
      const toggled = useRef(false);
      const [rendered, setRendered] = useState('2:0');
      useInsertionEffect(() => subscribe(platform => {
        const next = formatState(platform.pageParam('page'), platform.favorites);
        trace.push(`accept ${next}`);
        return () => {
          trace.push(`wake ${next}`);
          setRendered(next);
        };
      }), [subscribe]);
      useLayoutEffect(() => {
        if (live === '3:0' && !toggled.current) {
          toggled.current = true;
          toggleFavorite('main-menu');
        }
      }, [live, toggleFavorite]);
      return (
        <>
          <span data-testid="k8-rendered">{rendered}</span>
          <span data-testid="k8-live">{live}</span>
        </>
      );
    }
    const tree = (page: string) => (
      <I18nProvider>
        <PlatformProvider adapter={adapter} registry={registry}>
          <PaneScreenProvider paneId="k8" screen={paneScreen(page)} onChange={() => {}} onLeave={() => {}}>
            <Probe />
          </PaneScreenProvider>
        </PlatformProvider>
      </I18nProvider>
    );
    const ui = render(tree('2'));
    await act(async () => { await flushMicrotasks(); });
    trace.length = 0;

    flushSync(() => { ui.rerender(tree('3')); });

    await act(async () => { await flushMicrotasks(); });
    expect(ui.getByTestId('k8-live').textContent).toBe('3:1');
    expect(ui.getByTestId('k8-rendered').textContent).toBe('3:1');
    expect(trace).toEqual(['accept 3:0', 'accept 3:1', 'wake 3:0', 'wake 3:1']);
  });

  it('K9: keeps returned notifications in acceptance order when a notification triggers another acceptance', async () => {
    window.history.replaceState(null, '', '/mars/main-menu?v=1&page=1');
    const adapter = makeAdapter();
    const wakeTrace: string[] = [];
    function Probe() {
      const subscribe = useSubscribeScreen();
      const toggleFavorite = useHostPlatformSelector(p => p.toggleFavorite);
      const [rendered, setRendered] = useState('2:0');
      useInsertionEffect(() => {
        const unsub1 = subscribe(platform => {
          const next = formatState(platform.pageParam('page'), platform.favorites);
          return () => {
            wakeTrace.push(`w1 ${next}`);
            if (next === '3:0') toggleFavorite('main-menu');
          };
        });
        const unsub2 = subscribe(platform => {
          const next = formatState(platform.pageParam('page'), platform.favorites);
          return () => {
            wakeTrace.push(`w2 ${next}`);
            setRendered(next);
          };
        });
        return () => { unsub1(); unsub2(); };
      }, [subscribe, toggleFavorite]);
      return <span data-testid="k9-rendered">{rendered}</span>;
    }
    const tree = (page: string) => (
      <I18nProvider>
        <PlatformProvider adapter={adapter} registry={registry}>
          <PaneScreenProvider paneId="k9" screen={paneScreen(page)} onChange={() => {}} onLeave={() => {}}>
            <Probe />
          </PaneScreenProvider>
        </PlatformProvider>
      </I18nProvider>
    );
    const ui = render(tree('2'));
    await act(async () => { await flushMicrotasks(); });
    wakeTrace.length = 0;

    flushSync(() => { ui.rerender(tree('3')); });
    await act(async () => { await flushMicrotasks(); });

    expect(ui.getByTestId('k9-rendered').textContent).toBe('3:1');
    expect(wakeTrace).toEqual(['w1 3:0', 'w2 3:0', 'w1 3:1', 'w2 3:1']);
    });
  });
});

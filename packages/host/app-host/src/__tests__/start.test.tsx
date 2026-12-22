import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { lazy, useEffect, useSyncExternalStore, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { menuPermission } from '@ap/contracts';
import { PlatformLink, usePlatform } from '@ap/kernel';
import { memoryStorage } from '@ap/kernel/testing';
import { removeStaleChunkNotice } from '../stale-chunk-notice';
import { startAppHost } from '../start';
import type { StartAppHostOptions } from '../types';
import { AXES, QUERY_HISTORY, testAssembly, testDeclarations, testMenu } from '../test-support';

/** What `@ap/shell` puts on `RouteOutlet` for the Host to start; the tests replace it. */
const shell = vi.hoisted(() => ({ start: undefined as undefined | ((menu?: unknown) => readonly Promise<unknown>[]), own: undefined as unknown }));
vi.mock('@ap/shell', async original => {
  const actual = await original<typeof import('@ap/shell')>();
  const key = Symbol.for('platform:shell-start-downloads');
  shell.own = Reflect.get(actual.RouteOutlet, key);
  const Outlet = () => <actual.RouteOutlet />;
  Object.defineProperty(Outlet, key, { value: (menu?: unknown) => shell.start?.(menu) ?? [] });
  return { ...actual, RouteOutlet: Outlet };
});

let container: HTMLElement;
beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  window.history.replaceState(null, '', '/first');
});
afterEach(() => { cleanup(); container.remove(); });

const start = (over: Partial<StartAppHostOptions> = {}) => startAppHost({ container, declarations: testDeclarations(), createAssembly: () => testAssembly(), equipmentAxes: AXES, queryHistory: QUERY_HISTORY, ...over });
const failure = () => screen.findByText('화면을 시작할 수 없습니다');

describe('startAppHost', () => {
  it('renders the app from a registry declaration and a mock-style assembly, with no slots', async () => {
    await start();
    expect(await screen.findByText('menu first')).toBeInTheDocument();
  });

  it.each([[true, 't-window'], [undefined, undefined]])('keeps live tabs on the main screen only when the host asks for them: mainTabs %s (#4523)', async (mainTabs, expected) => {
    sessionStorage.setItem('platform:tab:' + testAssembly().adapter.session().user.id, 't-window');
    onTestFinished(() => { sessionStorage.clear(); });
    let navigate: ReturnType<typeof usePlatform>['navigate'] | undefined;
    const Probe = () => { ({ navigate } = usePlatform()); return null; };
    await start({ mainTabs, children: () => <Probe /> });
    await screen.findByText('menu first');
    act(() => { navigate?.('/first?v=1', { replace: true }); });
    expect((window.history.state as { apTab?: { tab: string } } | null)?.apTab?.tab).toBe(expected);
  });

  it('passes the host option productName to the shell: the tab title ends with it (#1944)', async () => {
    await start({ productName: 'Synthetic Product' });
    expect(await screen.findByText('menu first', {}, { timeout: 30_000 })).toBeInTheDocument();
    await vi.waitFor(() => expect(document.title).toMatch(/ · Synthetic Product$/), { timeout: 30_000 });
  });

  it('{ redirect } calls the injected redirect once and renders nothing', async () => {
    const redirect = vi.fn();
    await start({ createAssembly: () => ({ redirect: '/login' }), redirect });
    expect(redirect).toHaveBeenCalledExactlyOnceWith('/login');
    expect(container).toBeEmptyDOMElement();
  });

  it('{ screen } renders the node without PlatformProvider', async () => {
    function Probe() {
      let inside = true;
      try { usePlatform(); } catch { inside = false; }
      return <p>{inside ? 'provider' : 'no provider'}</p>;
    }
    await start({ createAssembly: async () => ({ screen: <Probe /> as ReactNode }) });
    expect(await screen.findByText('no provider')).toBeInTheDocument();
  });

  it('a throwing createAssembly renders StartupFailure without the error text', async () => {
    await start({ createAssembly: () => { throw new Error('secret detail'); } });
    expect(await failure()).toBeInTheDocument();
    expect(screen.queryByText(/secret detail/)).toBeNull();
  });

  it.each([
    ['duplicate menu id', () => testDeclarations({ menus: [testMenu('first'), testMenu('first', { path: '/other' })] })],
    ['undeclared permission', () => testDeclarations({ permissions: [], menus: [testMenu('first', { permission: menuPermission('equipment:view') })] })],
  ])('a registry rejection (%s) renders StartupFailure and never reaches createAssembly', async (_name, declarations) => {
    const createAssembly = vi.fn(() => testAssembly());
    await start({ declarations: declarations(), createAssembly });
    expect(await failure()).toBeInTheDocument();
    expect(createAssembly).not.toHaveBeenCalled();
  });

  // A declaration error the Provider finds at render (after `await start()` resolved) still ends in StartupFailure, not a blank root (#1876).
  it.each([
    ['a Condition preset naming an undeclared axis', () => testDeclarations({ menus: [testMenu('first', {
      context: { ...testMenu('first').context, condition: 'apply' }, pageKeys: ['view'], conditionPreset: { key: 'view', default: 'a' },
      conditionPresets: [{ id: 'a', label: { ko: 'A', en: 'A' }, axes: ['fixture-axis-a'] }, { id: 'b', label: { ko: 'B', en: 'B' }, axes: ['fixture-axis-b'] }],
    })] })],
    ['a registry that declares no spaces', () => testDeclarations({ spaces: [], groups: [{ ...testDeclarations().groups[0]!, space: null }] })],
  ])('a render-time declaration error (%s) renders StartupFailure without the error text', async (_name, declarations) => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await start({ declarations: declarations() });
    expect(await failure()).toBeInTheDocument();
    expect(screen.queryByText(/equipmentAxes|declares no spaces/)).toBeNull();
    error.mockRestore();
  });

  it('injected slots win over the generic defaults', async () => {
    await start({ createAssembly: () => testAssembly({ topBarTools: <span>default tools</span> }), slots: () => ({ topBarTools: <span>injected tools</span> }) });
    await screen.findByText('menu first');
    expect(screen.getByText('injected tools')).toBeInTheDocument();
    expect(screen.queryByText('default tools')).toBeNull();
  });

  it('slots runs in the root render and a hook-driven change re-renders the shell with the new slots', async () => {
    let label = 'before';
    const listeners = new Set<() => void>();
    const store = { subscribe: (l: () => void) => { listeners.add(l); return () => listeners.delete(l); }, get: () => label };
    const useTestSlots = () => { const value = useSyncExternalStore(store.subscribe, store.get); return { topBarTools: <span>{value} tools</span> }; };
    await start({ slots: useTestSlots });
    expect(await screen.findByText('before tools')).toBeInTheDocument();
    await act(async () => { label = 'after'; listeners.forEach(l => l()); });
    expect(await screen.findByText('after tools')).toBeInTheDocument();
    expect(screen.queryByText('before tools')).toBeNull();
  });

  it('merges the assembly top-bar tools in as the default slot', async () => {
    await start({ createAssembly: () => testAssembly({ topBarTools: <span>default tools</span> }) });
    await screen.findByText('menu first');
    expect(screen.getByText('default tools')).toBeInTheDocument();
  });

  it('runs onAssembly with the assembly and registry before the first render', async () => {
    const order: string[] = [];
    const assembly = testAssembly();
    await start({
      createAssembly: () => assembly,
      onAssembly: (given, registry) => { order.push(`assembly:${given === assembly}:${registry.menus.length}`); },
      children: () => { order.push('render'); return null; },
    });
    await screen.findByText('menu first');
    expect(order[0]).toBe('assembly:true:1');
    expect(order).toContain('render');
  });

  it('mounts provider children inside the provider', async () => {
    function Child() { return <p>{`child sees ${usePlatform().registry.menus.length} menu`}</p>; }
    await start({ children: () => <Child /> });
    expect(await screen.findByText('child sees 1 menu')).toBeInTheDocument();
  });

  it('retires the mounted root and runs screen cleanup before retireApp returns', async () => {
    const stopWork = vi.fn();
    let retireApp: (() => void) | undefined;
    function Child() {
      useEffect(() => stopWork, []);
      return <p>Signed-in child</p>;
    }
    await start({
      createAssembly: input => { retireApp = input.retireApp; return testAssembly(); },
      children: () => <Child />,
    });
    expect(await screen.findByText('Signed-in child')).toBeInTheDocument();
    stopWork.mockClear(); // StrictMode rehearses the effect on mount.
    act(() => {
      expect(retireApp).toBeTypeOf('function');
      retireApp!();
      expect(container).toBeEmptyDOMElement();
      expect(stopWork).toHaveBeenCalledOnce();
      retireApp!();
      expect(stopWork).toHaveBeenCalledOnce();
    });
  });
});

describe('startAppHost start screen download', () => {
  type Preload = () => readonly Promise<unknown>[];
  const menus = (first: Preload, other: Preload = () => []) =>
    testDeclarations({ menus: [testMenu('first', { preload: first }), testMenu('other', { primary: false, preload: other })] });
  const chunkError = (name: string) => new TypeError(`Failed to fetch dynamically imported module: /assets/${name}.js`);
  /** Vite's order: the event carries the error, then the import rejects with it. */
  const failedImport = async (error: Error) => {
    await Promise.resolve();
    window.dispatchEvent(Object.assign(new Event('vite:preloadError', { cancelable: true }), { payload: error }));
    throw error;
  };
  const notice = () => document.querySelector('[data-stale-chunk-notice]');
  const turn = () => act(() => new Promise(resolve => { setTimeout(resolve, 5); }));
  afterEach(() => { removeStaleChunkNotice(); });

  it('starts the opened menu download before the session answers, and no other menu', async () => {
    const order: string[] = [];
    const other = vi.fn(() => []);
    await start({ declarations: menus(() => { order.push('download'); return []; }, other), createAssembly: () => { order.push('session'); return testAssembly(); } });
    expect(order).toEqual(['download', 'session']);
    expect(other).not.toHaveBeenCalled();
  });

  it.each([
    ['matched', '/first', expect.objectContaining({ id: 'first' }), 'menu first'],
    ['unmatched', '/unmatched-start', undefined, null],
  ])('starts shell downloads only for a matched start path (%s, #4443)', async (_kind, path, expected, text) => {
    window.history.replaceState(null, '', path);
    const startDownloads = vi.fn(() => []);
    shell.start = startDownloads;
    onTestFinished(() => { shell.start = undefined; });
    await start({ createAssembly: () => testAssembly() });
    if (text) expect(await screen.findByText(text)).toBeInTheDocument();
    if (expected === undefined) expect(startDownloads).not.toHaveBeenCalled();
    else expect(startDownloads).toHaveBeenCalledExactlyOnceWith(expected);
  });

  it("starts the shell's own chunks before the session answers, and their failure shows no new-version notice until a screen needs one (#4380)", async () => {
    expect(shell.own).toBeTypeOf('function');
    const order: string[] = [];
    shell.start = vi.fn(() => { order.push('shell'); return [failedImport(chunkError('frame')), failedImport(chunkError('bar'))]; });
    onTestFinished(() => { shell.start = undefined; });
    await start({ createAssembly: () => { order.push('session'); return testAssembly(); } });
    expect(await screen.findByText('menu first')).toBeInTheDocument();
    await turn();
    expect(order).toEqual(['shell', 'session']);
    expect(shell.start).toHaveBeenCalledOnce();
    expect(notice()).toBeNull();
    await act(() => failedImport(chunkError('frame')).catch(() => {}));
    await turn();
    expect(notice()).not.toBeNull();
  });

  it('finds the opened menu under a deployment base path', async () => {
    window.history.replaceState(null, '', '/demo/other?v=1');
    const first = vi.fn(() => []);
    const other = vi.fn(() => []);
    const startDownloads = vi.fn(() => []);
    shell.start = startDownloads;
    onTestFinished(() => { shell.start = undefined; });
    await start({ basePath: '/demo/', declarations: menus(first, other) });
    expect(other).toHaveBeenCalledOnce();
    expect(first).not.toHaveBeenCalled();
    expect(startDownloads).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'other' }));
  });

  it('still opens the screen when the menu preload throws at once', async () => {
    await start({ declarations: menus(() => { throw new Error('menu mistake'); }) });
    expect(await screen.findByText('menu first')).toBeInTheDocument();
  });

  it('a rest on a link to another menu starts that menu download, and its failure shows no new-version notice (#4380)', async () => {
    const other = vi.fn(() => [failedImport(chunkError('other'))]);
    await start({ declarations: menus(() => [], other), children: () => <PlatformLink data-testid="link" href="/other">other</PlatformLink> });
    const link = await screen.findByTestId('link');
    const before = window.location.href;
    act(() => { fireEvent.pointerEnter(link); });
    await waitFor(() => expect(other).toHaveBeenCalledOnce());
    await turn();
    await turn();
    expect(notice()).toBeNull();
    expect(window.location.href).toBe(before);
    expect(screen.getByTestId('link')).toBeInTheDocument();
  });

  it.each(['still downloading', 'downloaded'])('a link back to the start screen does not repeat its download that is %s', async state => {
    const scrollTo = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollTo');
    Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: vi.fn() });
    let finish = () => {};
    const download = new Promise<void>(resolve => { finish = resolve; });
    if (state === 'downloaded') finish();
    // The Host counts a pending download for the whole file, so it ends with this test.
    onTestFinished(async () => {
      if (scrollTo) Object.defineProperty(HTMLElement.prototype, 'scrollTo', scrollTo);
      else Reflect.deleteProperty(HTMLElement.prototype, 'scrollTo');
      finish();
      await download;
    });
    const first = vi.fn(() => [download]);
    const other = vi.fn(() => []);
    function Leave() {
      const { navigate } = usePlatform();
      return <button type="button" onClick={() => { navigate('/other'); }}>leave</button>;
    }
    await start({ declarations: menus(first, other), children: () => <><Leave /><PlatformLink data-testid="back" href="/first">back</PlatformLink></> });
    expect(first).toHaveBeenCalledOnce();
    const leave = await screen.findByRole('button', { name: 'leave' });
    act(() => { fireEvent.click(leave); });
    await screen.findByText('menu other');
    act(() => { fireEvent.pointerEnter(screen.getByTestId('back')); });
    await act(() => new Promise(resolve => { setTimeout(resolve, 80); }));
    expect(window.location.pathname).toBe('/mars/other');
    expect(first).toHaveBeenCalledOnce();
  });

  it('shows the notice for code needed now when two menus share the early download that fails with the same error', async () => {
    const error = new Error('Unable to preload CSS for /assets/shared.css');
    let fail = () => {};
    const stylesheet = new Promise<void>(resolve => { fail = resolve; });
    const shared = stylesheet.then(() => failedImport(error));
    const other = vi.fn(() => [shared]);
    await start({ declarations: menus(() => [shared], other), children: () => <PlatformLink data-testid="link" href="/other">other</PlatformLink> });
    const link = await screen.findByTestId('link');
    act(() => { fireEvent.pointerEnter(link); });
    await waitFor(() => expect(other).toHaveBeenCalledOnce());
    const needed = stylesheet.then(() => failedImport(error));
    needed.catch(() => {});
    fail();
    await turn();
    await turn();
    expect(notice()).not.toBeNull();
  });

  it('opens the screen with no new-version notice when only the early downloads fail, one after the other', async () => {
    let later: Promise<unknown> | undefined;
    await start({ declarations: menus(() => {
      later = new Promise(resolve => { setTimeout(resolve, 5); }).then(() => failedImport(chunkError('engine')));
      return [failedImport(chunkError('first')), later];
    }) });
    expect(await screen.findByText('menu first')).toBeInTheDocument();
    await expect(later).rejects.toThrow('engine');
    await turn();
    expect(notice()).toBeNull();
  });

  it('shows the notice with its reload button for another chunk that fails while an early download never ends', async () => {
    await start({ declarations: menus(() => [new Promise(() => {}), failedImport(chunkError('first'))]) });
    await screen.findByText('menu first');
    await turn();
    expect(notice()).toBeNull();
    await act(() => failedImport(chunkError('shell')).catch(() => {}));
    expect(await screen.findByRole('button', { name: '새로 고침' })).toBeInTheDocument();
  });

  it('shows the notice when the screen itself downloads the same file again and that fails too', async () => {
    await start({ declarations: menus(() => [failedImport(chunkError('first')), new Promise(() => {})]) });
    await turn();
    await act(() => failedImport(chunkError('first')).catch(() => {}));
    expect(await screen.findByRole('button', { name: '새로 고침' })).toBeInTheDocument();
  });

  it.each([['before', true], ['after', false]])('shows the notice when code needed now fails %s the early download, with the same error from a shared stylesheet', async (_when, first) => {
    const error = new Error('Unable to preload CSS for /assets/shared.css');
    let fail = () => {};
    const stylesheet = new Promise<void>(resolve => { fail = resolve; });
    const waiting = () => stylesheet.then(() => failedImport(error));
    const needed: Promise<unknown>[] = [];
    if (first) needed.push(waiting());
    await start({ declarations: menus(() => [waiting()]) });
    if (!first) needed.push(waiting());
    for (const load of needed) load.catch(() => {});
    fail();
    await turn();
    expect(notice()).not.toBeNull();
  });

  it('stays quiet when two early downloads fail with the same error', async () => {
    const error = new Error('Unable to preload CSS for /assets/shared.css');
    await start({ declarations: menus(() => [failedImport(error), failedImport(error)]) });
    await turn();
    expect(notice()).toBeNull();
  });

  it('forgets an early failure that came with no event, so the same error later shows the notice', async () => {
    const error = chunkError('first');
    await start({ declarations: menus(() => [Promise.reject(error)]) });
    await turn();
    await act(() => failedImport(error).catch(() => {}));
    await turn();
    expect(notice()).not.toBeNull();
  });

  it('drops a notice still being decided when the host is taken down', async () => {
    await start({ declarations: menus(() => [new Promise(() => {})]) });
    await failedImport(chunkError('shell')).catch(() => {});
    removeStaleChunkNotice();
    await turn();
    expect(notice()).toBeNull();
  });
});

describe('startAppHost invalidation', () => {
  it('subscribes the assembly invalidation source once the app is mounted', async () => {
    const unsubscribe = vi.fn();
    const subscribe = vi.fn(() => unsubscribe);
    await start({ createAssembly: () => testAssembly({ invalidation: { subscribe } }) });
    await screen.findByText('menu first');
    expect(subscribe).toHaveBeenCalled();
  });
});

describe('startAppHost stale chunk notice (#1981)', () => {
  beforeEach(() => { vi.stubGlobal('localStorage', memoryStorage()); vi.stubGlobal('sessionStorage', memoryStorage()); });
  afterEach(() => { removeStaleChunkNotice(); vi.unstubAllGlobals(); });

  it('installs the global notice: a vite:preloadError after start shows the reload button', async () => {
    await start();
    await screen.findByText('menu first', {}, { timeout: 10_000 });
    act(() => { window.dispatchEvent(new Event('vite:preloadError', { cancelable: true })); });
    expect(await screen.findByRole('button', { name: '새로 고침' }, { timeout: 10_000 })).toBeInTheDocument();
  });

  it('a menu chunk failure that RouteErrorBoundary catches shows its own retry and no second notice', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const component = lazy(() => Promise.reject(new TypeError('Failed to fetch dynamically imported module: /assets/fixture-chunk.js')));
    await start({ declarations: testDeclarations({ menus: [testMenu('first', { component })] }) });
    expect(await screen.findByRole('button', { name: '다시 시도' }, { timeout: 10_000 })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '새로 고침' })).toBeNull();
    error.mockRestore();
  });
});

it.each(['assembly', 'render'])('reports a %s startup error through the injected hook (#2028 SHE-14)', async kind => {
  const problem = new Error('private startup details');
  const onStartupError = vi.fn();
  function Broken(): never { throw problem; }
  const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
  await start({ onStartupError, createAssembly: () => {
    if (kind === 'assembly') throw problem;
    return { screen: <Broken /> };
  } });
  expect(await failure()).toBeInTheDocument();
  expect(onStartupError).toHaveBeenCalledExactlyOnceWith(problem);
  expect(screen.queryByText(problem.message)).toBeNull();
  consoleError.mockRestore();
});

it.each([
  { basePath: '/demo/', expected: '/demo/' },
  { basePath: undefined, expected: '/' },
])('hands createAssembly the deployment base path ($expected)', async ({ basePath, expected }) => {
  const seen: unknown[] = [];
  await start({ ...(basePath === undefined ? {} : { basePath }), createAssembly: (input) => { seen.push(input); return { redirect: '/login' }; }, redirect: () => undefined });
  expect(seen).toEqual([expect.objectContaining({ basePath: expected })]);
});

it('starts in v1 when state mode is requested without an address store', async () => {
  window.history.replaceState(null, '', '/first?v=1&fixture=one');
  const onStartupError = vi.fn();
  await start({ createAssembly: () => testAssembly({ addressMode: 'state' }), onStartupError });
  expect(await screen.findByText('menu first')).toBeInTheDocument();
  expect(window.location.search).toBe('?v=1&fixture=one');
  expect(onStartupError).not.toHaveBeenCalled();
});

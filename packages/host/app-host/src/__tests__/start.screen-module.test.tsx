import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { lazy, useLayoutEffect, useRef } from 'react';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { PlatformLink, screenModule, usePlatform, useUnsavedGuard } from '@ap/kernel';
import { screenModuleFor, useArrivalFocus } from '@ap/kernel/host';
import { StartupPending } from '../startup-pending';
import { menuPermission, type MenuPermission } from '@ap/contracts';
import { testAdapter, testSession } from '@ap/kernel/testing';
import { startAppHost } from '../start';
import { removeStaleChunkNotice } from '../stale-chunk-notice';
import { AXES, QUERY_HISTORY, testAssembly, testDeclarations, testMenu } from '../test-support';
import type { HostAssembly, StartAppHostOptions } from '../types';

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
};

function fixture(
  component: NonNullable<ReturnType<typeof testMenu>['component']>,
  permission: MenuPermission = menuPermission('platform:view'),
  extraMenus: ReturnType<typeof testMenu>[] = [],
) {
  window.history.replaceState(null, '', '/mars/first?v=1');
  const container = document.createElement('div');
  document.body.append(container);
  const assembly = deferred<HostAssembly>();
  let retire: (() => void) | undefined;
  const start = (options: Partial<StartAppHostOptions> = {}) => startAppHost({
    container, equipmentAxes: AXES, queryHistory: QUERY_HISTORY,
    declarations: testDeclarations({ menus: [testMenu('first', { component, permission }), ...extraMenus] }),
    createAssembly: input => { retire = input.retireApp; return assembly.promise; },
    ...options,
  });
  return { start, assembly, container, retire: () => { retire?.(); container.remove(); } };
}

const originalScrollTo = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollTo');
beforeEach(() => {
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: vi.fn() });
});
afterEach(() => {
  if (originalScrollTo) Object.defineProperty(HTMLElement.prototype, 'scrollTo', originalScrollTo);
  else Reflect.deleteProperty(HTMLElement.prototype, 'scrollTo');
  removeStaleChunkNotice();
  vi.restoreAllMocks();
});

it('commits a ready screen with the shell on their first commit', async ({ onTestFinished }) => {
  const commits: boolean[] = [];
  const loader = vi.fn(async () => ({ default: () => <h1>Managed screen</h1> }));
  const app = fixture(screenModule(loader));
  const observer = new MutationObserver(() => {
    if (app.container.querySelector('main')) commits.push(Boolean(app.container.querySelector('h1')));
  });
  observer.observe(app.container, { subtree: true, childList: true });
  onTestFinished(() => { observer.disconnect(); act(app.retire); });
  const started = app.start();
  expect(loader).not.toHaveBeenCalled();
  await act(async () => { app.assembly.resolve(testAssembly()); await started; });
  await screen.findByRole('heading', { name: 'Managed screen' });
  expect(commits[0]).toBe(true);
  expect(loader).toHaveBeenCalledOnce();
});

it('keeps a truly late module in an accessible screen placeholder until it arrives', async ({ onTestFinished }) => {
  const module = deferred<{ default: () => React.JSX.Element }>();
  const app = fixture(screenModule(() => module.promise));
  onTestFinished(() => act(app.retire));
  const started = app.start();
  await act(async () => { app.assembly.resolve(testAssembly()); await started; });
  expect(app.container.querySelector('main [aria-busy="true"]')).toBeInTheDocument();
  expect(screen.queryByText('Late screen')).toBeNull();
  await act(async () => { module.resolve({ default: () => <h1>Late screen</h1> }); });
  expect(screen.getByRole('heading', { name: 'Late screen' })).toBeInTheDocument();
  expect(app.container.querySelector('main [aria-busy="true"]')).toBeNull();
});

it('never loads, mounts or reads a denied managed screen', async ({ onTestFinished }) => {
  const read = vi.fn();
  const render = vi.fn();
  function DeniedScreen() {
    render();
    useLayoutEffect(() => { read(); }, []);
    return <h1>Denied fixture</h1>;
  }
  const loader = vi.fn(async () => ({ default: DeniedScreen }));
  const url = '/assets/fixture-screen.js';
  const app = fixture(screenModule(loader, url), menuPermission('equipment:view'));
  onTestFinished(() => act(app.retire));
  const started = app.start();
  const preload = document.head.querySelector(`link[rel="modulepreload"][href="${url}"]`);
  onTestFinished(() => preload?.remove());
  expect(preload).toBeInTheDocument();
  expect(loader).not.toHaveBeenCalled();
  const session = testSession(['platform:view']);
  await act(async () => { app.assembly.resolve(testAssembly({ adapter: testAdapter({ session: () => session }) })); await started; });
  expect(screen.getByText('이 메뉴에 대한 권한이 없습니다')).toBeInTheDocument();
  expect(loader).not.toHaveBeenCalled();
  expect(render).not.toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();
});

it('keeps the 1,000 ms session message while the matched file is being fetched', async ({ onTestFinished }) => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const app = fixture(screenModule(async () => ({ default: () => <h1>Session ready</h1> })));
  onTestFinished(() => { vi.useRealTimers(); act(app.retire); });
  const started = app.start({ pendingScreen: <StartupPending /> });
  await act(async () => { await vi.advanceTimersByTimeAsync(999); });
  expect(app.container).toBeEmptyDOMElement();
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  expect(screen.getByText('서버에 연결하는 중입니다')).toBeInTheDocument();
  vi.useRealTimers();
  await act(async () => { app.assembly.resolve(testAssembly()); await started; });
  expect(screen.getByRole('heading', { name: 'Session ready' })).toBeInTheDocument();
  expect(screen.queryByText('서버에 연결하는 중입니다')).toBeNull();
});

it('retries a managed loader failure inside the screen box', async ({ onTestFinished }) => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const loader = vi.fn(async () => ({ default: () => <h1>Recovered screen</h1> }))
    .mockRejectedValueOnce(new Error('fixture import failed'));
  const app = fixture(screenModule(loader));
  onTestFinished(() => act(app.retire));
  const started = app.start();
  await act(async () => { app.assembly.resolve(testAssembly()); await started; });
  const main = within(screen.getByRole('main'));
  expect(main.getByText('이 화면에서 오류가 발생했습니다')).toBeInTheDocument();
  expect(loader).toHaveBeenCalledOnce();
  fireEvent.click(main.getByRole('button', { name: '다시 시도' }));
  expect(await main.findByRole('heading', { name: 'Recovered screen' })).toBeInTheDocument();
  expect(loader).toHaveBeenCalledTimes(2);
});

it('keeps a managed stale chunk in its screen box and shows the version notice', async ({ onTestFinished }) => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const app = fixture(screenModule(async () => {
    const error = new TypeError('Failed to fetch dynamically imported module: /assets/fixture.js');
    window.dispatchEvent(Object.assign(new Event('vite:preloadError', { cancelable: true }), { payload: error }));
    throw error;
  }));
  onTestFinished(() => act(app.retire));
  const started = app.start();
  await act(async () => { app.assembly.resolve(testAssembly()); await started; });
  expect(within(screen.getByRole('main')).getByRole('button', { name: '다시 시도' })).toBeInTheDocument();
  expect(await screen.findByText('새 버전이 배포되었습니다')).toBeInTheDocument();
});

function Navigation() {
  const { navigate } = usePlatform();
  return <nav aria-label="Fixture navigation">
    <button onClick={() => navigate('/mars/first?v=1', { focus: 'page' })}>go A</button>
    <PlatformLink href="/mars/second?v=1">go B</PlatformLink>
  </nav>;
}
const go = (name: string) => fireEvent.click(within(screen.getByRole('navigation', { name: 'Fixture navigation' })).getByText(name));

it('checks the unsaved guard before starting the destination and moves focus to its late heading only after accepting', async ({ onTestFinished }) => {
  const discard = vi.fn();
  function Draft() {
    useUnsavedGuard(true, { onDiscard: discard });
    return <h1>Fixture draft</h1>;
  }
  function Destination() {
    const heading = useRef<HTMLHeadingElement>(null);
    useArrivalFocus(() => heading.current?.focus());
    return <h1 ref={heading} tabIndex={-1}>Fixture destination</h1>;
  }
  const module = deferred<{ default: typeof Destination }>();
  const loader = vi.fn(() => module.promise);
  const app = fixture(screenModule(async () => ({ default: Draft })), undefined, [
    testMenu('second', { primary: false, component: screenModule(loader) }),
  ]);
  onTestFinished(() => act(app.retire));
  const started = app.start({ children: () => <Navigation /> });
  await act(async () => { app.assembly.resolve(testAssembly()); await started; });
  await screen.findByRole('heading', { name: 'Fixture draft' });
  go('go B');
  expect(window.location.pathname).toBe('/mars/first');
  expect(loader).not.toHaveBeenCalled();
  fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '변경 버리고 이동' }));
  expect(discard).toHaveBeenCalledOnce();
  await waitFor(() => expect(loader).toHaveBeenCalledOnce());
  await act(async () => { module.resolve({ default: Destination }); });
  expect(await screen.findByRole('heading', { name: 'Fixture destination' })).toHaveFocus();
});

it('ignores a late B after A, B, A and keeps the browser history entries traversable', async ({ onTestFinished }) => {
  const mountedB = vi.fn();
  function B() {
    useLayoutEffect(() => { mountedB(); }, []);
    return <h1>Screen B</h1>;
  }
  const module = deferred<{ default: typeof B }>();
  const load = vi.fn(() => module.promise);
  const app = fixture(screenModule(async () => ({ default: () => <h1>Screen A</h1> })), undefined, [
    testMenu('second', { primary: false, component: screenModule(load) }),
  ]);
  onTestFinished(() => act(app.retire));
  const started = app.start({ children: () => <Navigation /> });
  await act(async () => { app.assembly.resolve(testAssembly()); await started; });
  await screen.findByRole('heading', { name: 'Screen A' });
  const index = window.history.state?.apIdx ?? 0;
  go('go B');
  await waitFor(() => expect(load).toHaveBeenCalledOnce());
  go('go A');
  await screen.findByRole('heading', { name: 'Screen A' });
  await act(async () => { module.resolve({ default: B }); });
  expect(screen.queryByRole('heading', { name: 'Screen B' })).toBeNull();
  expect(mountedB).not.toHaveBeenCalled();
  expect(window.history.state.apIdx).toBe(index + 2);
  await act(async () => { window.history.back(); });
  expect(await screen.findByRole('heading', { name: 'Screen B' })).toBeInTheDocument();
  expect(window.history.state.apIdx).toBe(index + 1);
  await act(async () => { window.history.forward(); });
  expect(await screen.findByRole('heading', { name: 'Screen A' })).toBeInTheDocument();
  expect(window.history.state.apIdx).toBe(index + 2);
  expect(load).toHaveBeenCalledOnce();
});

it('still opens components declared with plain React.lazy', async ({ onTestFinished }) => {
  const loader = vi.fn(async () => ({ default: () => <h1>Legacy screen</h1> }));
  const app = fixture(lazy(loader));
  onTestFinished(() => act(app.retire));
  await act(async () => { app.assembly.resolve(testAssembly()); await app.start(); });
  expect(await screen.findByRole('heading', { name: 'Legacy screen' })).toBeInTheDocument();
  expect(loader).toHaveBeenCalledOnce();
});

it('reuses a screen imported by a resting link without committing a placeholder or mounting it early', async ({ onTestFinished }) => {
  const rendered = vi.fn();
  const load = vi.fn(async () => ({ default: function Destination() {
    rendered();
    return <h1>Warmed destination</h1>;
  } }));
  const app = fixture(screenModule(async () => ({ default: () => <h1>Fixture origin</h1> })), undefined, [
    testMenu('second', { primary: false, component: screenModule(load) }),
  ]);
  onTestFinished(() => act(app.retire));
  const started = app.start({ children: () => <Navigation /> });
  await act(async () => { app.assembly.resolve(testAssembly()); await started; });
  await screen.findByRole('heading', { name: 'Fixture origin' });
  const link = within(screen.getByRole('navigation', { name: 'Fixture navigation' })).getByRole('link', { name: 'go B' });
  fireEvent.pointerEnter(link);
  await waitFor(() => expect(load).toHaveBeenCalledOnce());
  expect(window.location.pathname).toBe('/mars/first');
  expect(rendered).not.toHaveBeenCalled();

  fireEvent.click(link);
  expect(screen.getByRole('heading', { name: 'Warmed destination' })).toBeInTheDocument();
  expect(app.container.querySelector('main [aria-busy="true"]')).toBeNull();
  expect(load).toHaveBeenCalledOnce();
});

it.each([true, false])('fetches the page and declared engines before session settlement (allowed: %s)', async allowed => {
  const order: string[] = [];
  const loadPage = vi.fn(async () => {
    order.push('evaluate page');
    return { default: () => <h1>Protected fixture</h1> };
  });
  const preload = Object.assign(vi.fn(() => {
    order.push('evaluate engines');
    return [];
  }), { [Symbol.for('platform:fetch-screen-assets')]: () => { order.push('fetch engines'); } });
  const component = screenModule(loadPage, () => { order.push('fetch page'); });
  const app = fixture(component);
  onTestFinished(() => act(app.retire));
  window.history.replaceState(null, '', '/preview/mars/first?v=1');
  const started = app.start({
    basePath: '/preview/',
    declarations: testDeclarations({ menus: [testMenu('first', { component, permission: menuPermission('equipment:view'), preload })] }),
  });
  expect(order).toEqual(['fetch page', 'fetch engines']);
  const session = testSession(allowed ? ['platform:view', 'equipment:view'] : ['platform:view']);
  order.push('session settles');
  await act(async () => { app.assembly.resolve(testAssembly({ adapter: testAdapter({ session: () => session }) })); await started; });
  if (allowed) {
    expect(order.slice(3)).toEqual(['evaluate engines', 'evaluate page']);
    expect(screen.getByRole('heading', { name: 'Protected fixture' })).toBeInTheDocument();
  } else {
    expect(order).toHaveLength(3);
    expect(screen.getByText('이 메뉴에 대한 권한이 없습니다')).toBeInTheDocument();
  }
});

it.each(['retirement', 'grant change', 'session replacement', 'address change'] as const)(
  'releases the startup attempt when %s precedes evaluation',
  async change => {
    const load = vi.fn(async () => ({ default: () => <h1>Protected fixture</h1> }));
    const component = screenModule(load);
    const menu = testMenu('first', { component, permission: menuPermission('equipment:view') });
    const module = screenModuleFor(menu);
    const states: string[] = [];
    const unsubscribe = module!.subscribe(() => { states.push(module!.status().status); });
    onTestFinished(unsubscribe);
    const app = fixture(component);
    onTestFinished(() => act(app.retire));
    let session = testSession(['platform:view', 'equipment:view']);
    const adapter = testAdapter({ session: () => session });
    const started = app.start({
      declarations: testDeclarations({ menus: [menu] }),
      onAssembly() {
        queueMicrotask(() => {
          if (change === 'retirement') app.retire();
          if (change === 'grant change') session = testSession(['platform:view']);
          if (change === 'session replacement') session = { ...session };
          if (change === 'address change') window.history.replaceState(null, '', '/mars/first?v=1&fixture=other');
          // Capture the time before a newly authorized outlet can demand this declaration.
          queueMicrotask(() => { states.push('checkpoint:' + module!.status().status); });
        });
      },
    });
    await act(async () => {
      app.assembly.resolve(testAssembly({ adapter }));
      await started;
    });
    expect(states).toContain('checkpoint:idle');
    if (change === 'retirement' || change === 'grant change') {
      expect(module!.status().status).toBe('idle');
      expect(load).not.toHaveBeenCalled();
    }
  },
);

it.each(['page', 'engine'] as const)('isolates a throwing %s hint from startup and the other hint', async failing => {
  const pageHint = vi.fn(() => { if (failing === 'page') throw new Error('Fixture page hint'); });
  const engineHint = vi.fn(() => { if (failing === 'engine') throw new Error('Fixture engine hint'); });
  const load = vi.fn(async () => ({ default: () => <h1>Fixture page with hints</h1> }));
  const component = screenModule(load, pageHint);
  const preload = Object.assign(() => [], { [Symbol.for('platform:fetch-screen-assets')]: engineHint });
  const app = fixture(component);
  onTestFinished(() => act(app.retire));
  const started = app.start({ declarations: testDeclarations({ menus: [testMenu('first', { component, preload })] }) });
  expect(pageHint).toHaveBeenCalledOnce();
  expect(engineHint).toHaveBeenCalledOnce();
  expect(load).not.toHaveBeenCalled();
  await act(async () => { app.assembly.resolve(testAssembly()); await started; });
  expect(screen.getByRole('heading', { name: 'Fixture page with hints' })).toBeInTheDocument();
  expect(load).toHaveBeenCalledOnce();
});

it('retries a rejecting link import while the authorized outlet is waiting for it', async () => {
  let reject!: (reason: Error) => void;
  const speculative = new Promise<never>((_resolve, fail) => { reject = fail; });
  const load = vi.fn(async () => ({ default: () => <h1>Fixture retry destination</h1> })).mockReturnValueOnce(speculative);
  const app = fixture(screenModule(async () => ({ default: () => <h1>Fixture retry origin</h1> })), undefined, [
    testMenu('second', { primary: false, component: screenModule(load) }),
  ]);
  onTestFinished(() => act(app.retire));
  const started = app.start({ children: () => <Navigation /> });
  await act(async () => { app.assembly.resolve(testAssembly()); await started; });
  const link = within(screen.getByRole('navigation', { name: 'Fixture navigation' })).getByRole('link', { name: 'go B' });
  fireEvent.pointerEnter(link);
  await waitFor(() => expect(load).toHaveBeenCalledOnce());
  fireEvent.click(link);
  expect(app.container.querySelector('main [aria-busy="true"]')).toBeInTheDocument();

  await act(async () => { reject(new Error('Fixture link import failed')); });
  expect(screen.getByRole('heading', { name: 'Fixture retry destination' })).toBeInTheDocument();
  expect(load).toHaveBeenCalledTimes(2);
});

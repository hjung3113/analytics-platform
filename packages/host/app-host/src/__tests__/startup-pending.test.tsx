import { act, cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startAppHost } from '../start';
import { StartupPending } from '../startup-pending';
import type { HostAssemblyOutcome, StartAppHostOptions } from '../types';
import { AXES, QUERY_HISTORY, testAssembly, testDeclarations, testMenu } from '../test-support';

/** An assembly the test settles by hand, like a real bootstrap waiting on a backend that does not answer (#3559). */
function deferredAssembly() {
  let settle!: (outcome: HostAssemblyOutcome | Error) => void;
  const outcome = new Promise<HostAssemblyOutcome>((resolve, reject) => {
    settle = (value) => (value instanceof Error ? reject(value) : resolve(value));
  });
  return { createAssembly: () => outcome, settle };
}

let container: HTMLElement;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  container = document.createElement('div');
  document.body.append(container);
  window.history.replaceState(null, '', '/first');
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
  container.remove();
});

const start = (over: Partial<StartAppHostOptions> = {}) => startAppHost({ container, declarations: testDeclarations(), createAssembly: () => testAssembly(), equipmentAxes: AXES, queryHistory: QUERY_HISTORY, ...over });
const pendingTitle = '서버에 연결하는 중입니다';
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

describe('StartupPending (#3559 variant A)', () => {
  it('is a busy status region with fixed copy and a disabled progress button in the failure screen\'s place', () => {
    render(<StartupPending />);
    const status = screen.getByRole('status');
    expect(within(status).getByText(pendingTitle)).toBeInTheDocument();
    expect(within(status).getByText('응답을 기다리고 있습니다. 연결되지 않으면 이 자리에 안내가 나옵니다.')).toBeInTheDocument();
    expect(screen.getByRole('main')).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByRole('button', { name: /연결하는 중/ })).toBeDisabled();
  });
});

describe('startAppHost pendingScreen (#3559)', () => {
  it('shows the pending screen once the assembly is still unsettled after 1 s, and not before', async () => {
    const assembly = deferredAssembly();
    void start({ createAssembly: assembly.createAssembly, pendingScreen: <StartupPending /> });
    await advance(999);
    expect(container).toBeEmptyDOMElement();
    await advance(1);
    expect(screen.getByText(pendingTitle)).toBeInTheDocument();
  });

  it('the settled assembly replaces the pending screen in place', async () => {
    const assembly = deferredAssembly();
    const started = start({ createAssembly: assembly.createAssembly, pendingScreen: <StartupPending /> });
    await advance(1000);
    expect(screen.getByText(pendingTitle)).toBeInTheDocument();
    assembly.settle({ screen: <p>unavailable screen</p> });
    await act(() => started);
    expect(screen.getByText('unavailable screen')).toBeInTheDocument();
    expect(screen.queryByText(pendingTitle)).toBeNull();
  });

  it('a rejection after the pending screen renders StartupFailure in its place', async () => {
    const assembly = deferredAssembly();
    const started = start({ createAssembly: assembly.createAssembly, pendingScreen: <StartupPending />, onStartupError: () => {} });
    await advance(1000);
    assembly.settle(new Error('secret detail'));
    await act(() => started);
    expect(screen.getByText('화면을 시작할 수 없습니다')).toBeInTheDocument();
    expect(screen.queryByText(pendingTitle)).toBeNull();
  });

  it('an assembly that settles within 1 s never shows the pending screen, also after the delay has passed', async () => {
    const assembly = deferredAssembly();
    const started = start({ createAssembly: assembly.createAssembly, pendingScreen: <StartupPending /> });
    await advance(500);
    assembly.settle({ screen: <p>unavailable screen</p> });
    await act(() => started);
    await advance(5000);
    expect(screen.getByText('unavailable screen')).toBeInTheDocument();
    expect(screen.queryByText(pendingTitle)).toBeNull();
  });

  it('without pendingScreen the root stays empty while the assembly waits (default unchanged)', async () => {
    const assembly = deferredAssembly();
    void start({ createAssembly: assembly.createAssembly });
    await advance(30_000);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('startAppHost pendingScreen never paints over a failure (#3559)', () => {
  it.each([
    ['createAssembly throws synchronously', { createAssembly: () => { throw new Error('secret detail'); } }],
    ['the declarations do not build a Registry (duplicate menu id)', { declarations: testDeclarations({ menus: [testMenu('first'), testMenu('first', { path: '/other' })] }) }],
  ])('%s: StartupFailure stays after the delay has passed', async (_name, over) => {
    await act(() => start({ ...over, pendingScreen: <StartupPending />, onStartupError: () => {} }));
    await advance(5000);
    expect(screen.getByText('화면을 시작할 수 없습니다')).toBeInTheDocument();
    expect(screen.queryByText(pendingTitle)).toBeNull();
  });
});

describe('startAppHost pendingScreen hand-over (#3559 review round 1)', () => {
  it('a ready assembly replaces the pending screen with the app', async () => {
    const assembly = deferredAssembly();
    const started = start({ createAssembly: assembly.createAssembly, pendingScreen: <StartupPending /> });
    await advance(1000);
    expect(screen.getByText(pendingTitle)).toBeInTheDocument();
    // The mounted app runs its own timers; only the 1 s hand-off needed the fake clock.
    vi.useRealTimers();
    assembly.settle(testAssembly());
    await act(() => started);
    expect(await screen.findByText('menu first')).toBeInTheDocument();
    expect(screen.queryByText(pendingTitle)).toBeNull();
  });

  it('a { redirect } after the pending screen calls redirect once and leaves the root empty', async () => {
    const assembly = deferredAssembly();
    const redirect = vi.fn();
    const started = start({ createAssembly: assembly.createAssembly, pendingScreen: <StartupPending />, redirect });
    await advance(1000);
    expect(screen.getByText(pendingTitle)).toBeInTheDocument();
    assembly.settle({ redirect: '/login' });
    await act(() => started);
    expect(redirect).toHaveBeenCalledExactlyOnceWith('/login');
    expect(container).toBeEmptyDOMElement();
  });

  it('a pending node that throws renders StartupFailure and reports it; the settled outcome still replaces it', async () => {
    function Broken(): never { throw new Error('secret detail'); }
    const onStartupError = vi.fn();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const assembly = deferredAssembly();
    const started = start({ createAssembly: assembly.createAssembly, pendingScreen: <Broken />, onStartupError });
    await advance(1000);
    expect(screen.getByText('화면을 시작할 수 없습니다')).toBeInTheDocument();
    expect(onStartupError).toHaveBeenCalled();
    assembly.settle({ screen: <p>unavailable screen</p> });
    await act(() => started);
    expect(screen.getByText('unavailable screen')).toBeInTheDocument();
    expect(screen.queryByText('화면을 시작할 수 없습니다')).toBeNull();
  });
});

describe('retirement during startup', () => {
  it.each([
    ['a ready assembly', () => testAssembly()],
    ['a redirect', () => ({ redirect: '/login' })],
    ['a rejection', () => new Error('late bootstrap failure')],
  ] as const)('leaves the Host empty when %s arrives after retirement', async (_name, lateOutcome) => {
    const assembly = deferredAssembly();
    const onAssembly = vi.fn();
    const onStartupError = vi.fn();
    const redirect = vi.fn();
    let retireApp: (() => void) | undefined;
    const started = start({
      createAssembly: input => { retireApp = input.retireApp; return assembly.createAssembly(); },
      pendingScreen: <StartupPending />,
      onAssembly,
      onStartupError,
      redirect,
    });
    await advance(1000);
    expect(screen.getByText(pendingTitle)).toBeInTheDocument();

    act(() => retireApp?.());
    expect(container).toBeEmptyDOMElement();
    assembly.settle(lateOutcome());
    await act(() => started);

    expect(container).toBeEmptyDOMElement();
    expect(onAssembly).not.toHaveBeenCalled();
    expect(onStartupError).not.toHaveBeenCalled();
    expect(redirect).not.toHaveBeenCalled();
  });
});

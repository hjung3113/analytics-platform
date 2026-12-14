import { act, cleanup, render } from '@testing-library/react';
import { StrictMode, useEffect, useLayoutEffect, type ReactNode } from 'react';
import { onlineManager, QueryClient } from '@tanstack/react-query';
import { House } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineEndpoint, groupId, spaceId, type ApiResponse, type EntityAuditPage, type MenuQuery, type PlatformAdapter, type Session } from '@ap/contracts';
import { I18nProvider } from '../../i18n';
import { PaneScreenProvider, PlatformProvider, useHostPlatform, useQueryEngine } from '../../platform/platform';
import { useAdapterRequest, useEntityAudit, useMenuQuery, usePlatformQuery, type QueryState } from '../query';
import { createRegistry } from '../../registry/registry';
import { noContext, settleQueries, testAdapter, testSession, testSpace } from '../../testing';

// Kernel query engine on TanStack Query (ADR-0086): shared keys, generations, guarded refetch, cancel on disable.

type Params = { page: number };
const endpoint = (id: string) => defineEndpoint<Params, { n: number }>({ id, menuId: 'home', paramKeys: { page: true }, permission: 'platform:view', requiresScope: false, context: {}, kinds: [], mergeTimeDomain: false });
const listEndpoint = endpoint('fx.list');
const otherEndpoint = endpoint('fx.other');

const meta = { description: { ko: '', en: '' }, icon: House, permission: 'platform:view' as const, requiresScope: false, pageType: 'analysis' as const, query: { mode: 'live' as const }, pageKeys: [] };
const features = { export: false, savedView: false, annotate: false, compare: false, board: true };
const group = { id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') };
const registry = createRegistry({ spaces: [testSpace()], groups: [group], menus: [{ ...meta, id: 'home', group: group.id, primary: true, label: { ko: '홈', en: 'Home' }, path: '/', context: noContext, features }] });
const applyRegistry = createRegistry({ spaces: [testSpace()], groups: [group], menus: [{ ...meta, id: 'home', group: group.id, primary: true, label: { ko: '홈', en: 'Home' }, path: '/', context: { ...noContext, time: 'apply' as const }, features, query: { mode: 'apply' as const } }] });

const flush = settleQueries;

type Call = { request: MenuQuery; signal: AbortSignal | undefined; resolve: (n: number) => void; forbid: () => void; reject: (error: unknown) => void };

function harness(over: Partial<PlatformAdapter> = {}) {
  const calls: Call[] = [];
  const listeners = new Set<() => void>();
  const sessions = Object.fromEntries(['u1', 'u2'].map((id): [string, Session] => [id, testSession(['platform:view'], { user: { id, name: id, title: { ko: id, en: id } } })]));
  let current = sessions.u1!;
  const adapter = testAdapter({
    session: () => current,
    subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    menuQuery: vi.fn((request: MenuQuery, signal?: AbortSignal) => new Promise<ApiResponse<unknown>>((resolve, reject) => {
      calls.push({ request, signal, reject, forbid: () => resolve({ outcome: 'forbidden', data: null, assessments: [], trust: null, correlationId: 'denied' }), resolve: n => resolve({ outcome: 'ok', data: { n }, assessments: [], trust: null, correlationId: `c${n}` }) });
    })) as never,
    ...over,
  });
  return {
    adapter, calls,
    switchUser: (id: 'u1' | 'u2') => act(() => { current = sessions[id]!; listeners.forEach(listener => listener()); }),
    bumpRevision: () => act(() => { listeners.forEach(listener => listener()); }),
  };
}

function tree(adapter: PlatformAdapter, ui: ReactNode, chosen = registry) {
  return <I18nProvider><PlatformProvider adapter={adapter} registry={chosen}>{ui}</PlatformProvider></I18nProvider>;
}

const seen = new Map<string, QueryState<{ n: number }>>();
const trail = new Map<string, number[]>();
function Menu({ id, spec = listEndpoint, page = 1, enabled = true }: { id: string; spec?: typeof listEndpoint; page?: number; enabled?: boolean }) {
  const state = useMenuQuery(spec, { page }, enabled);
  useLayoutEffect(() => {
    seen.set(id, state);
    if (state.response?.data) trail.set(id, [...(trail.get(id) ?? []), state.response.data.n]);
  });
  return null;
}
const state = (id: string) => seen.get(id)!;

beforeEach(() => { window.history.replaceState(null, '', '/'); seen.clear(); trail.clear(); });
afterEach(cleanup);

describe('Kernel query engine (ADR-0086)', () => {
  it('settleQueries (#907): a reply resolved outside act is on screen once it settles', async () => {
    const h = harness();
    render(tree(h.adapter, <Menu id="x" />));
    await settleQueries();
    h.calls[0]!.resolve(5);
    expect(state('x').response?.data?.n).toBeUndefined();
    await settleQueries();
    expect(state('x').response?.data?.n).toBe(5);
  });

  it('settleQueries (#907): runs as an act environment without the flag set and restores the flag afterwards', async () => {
    const flagged = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const before = flagged.IS_REACT_ACT_ENVIRONMENT;
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      delete flagged.IS_REACT_ACT_ENVIRONMENT;
      const h = harness();
      render(tree(h.adapter, <Menu id="x" />));
      await settleQueries();
      h.calls[0]!.resolve(6);
      await settleQueries();
      expect(state('x').response?.data?.n).toBe(6);
      expect(flagged.IS_REACT_ACT_ENVIRONMENT).toBeUndefined();
      expect(errors.mock.calls.filter(call => String(call[0]).includes('not configured to support act'))).toEqual([]);
    } finally {
      errors.mockRestore();
      flagged.IS_REACT_ACT_ENVIRONMENT = before;
    }
  });

  it('A1: observers of one shared key share one request; the signal aborts only when the last one leaves', async () => {
    const h = harness();
    const view = render(tree(h.adapter, <><Menu id="x" /><Menu id="y" /></>));
    await flush();
    expect(h.calls).toHaveLength(1);
    await act(async () => { h.calls[0]!.resolve(1); });
    await flush();
    expect(state('x').response).toBe(state('y').response);
    expect(state('x').response?.data?.n).toBe(1);

    const h2 = harness();
    const second = render(tree(h2.adapter, <><Menu id="x" /><Menu id="y" /></>));
    await flush();
    second.rerender(tree(h2.adapter, <Menu id="x" />));
    await flush();
    expect(h2.calls[0]!.signal?.aborted).toBe(false);
    second.rerender(tree(h2.adapter, null));
    await flush();
    expect(h2.calls[0]!.signal?.aborted).toBe(true);
    view.unmount();
  });

  it('pauses one observer without aborting its peer and aborts when the last observer cancels', async () => {
    const h = harness();
    render(tree(h.adapter, <><Menu id="x" /><Menu id="y" /></>));
    await flush();
    act(() => state('x').cancel?.());
    expect(state('x').cancelled).toBe(true);
    expect(h.calls[0]!.signal?.aborted).toBe(false);
    act(() => state('y').cancel?.());
    await flush();
    expect(h.calls[0]!.signal?.aborted).toBe(true);
    act(() => state('x').refetch());
    await flush();
    expect(h.calls).toHaveLength(2);
    expect(state('x').cancelled).toBeUndefined();
    expect(state('y').cancelled).toBe(true);
  });

  it('discards the old cache answer only for the observer whose gate closed', async () => {
    const h = harness();
    const ui = (enabled: boolean) => tree(h.adapter, <><Menu id="x" enabled={enabled} /><Menu id="y" /></>);
    const view = render(ui(true));
    await flush();
    h.calls[0]!.resolve(5);
    await flush();
    view.rerender(ui(false));
    view.rerender(ui(true));
    await flush();
    expect(state('x').response).toBeNull();
    expect(state('y').response?.data?.n).toBe(5);
    h.calls[1]!.reject(new Error('unavailable'));
    await flush();
    expect(state('x').response?.outcome).toBe('error');
    expect(state('x').previousResult).toBeUndefined();
    expect(state('y').previousResult?.response.data?.n).toBe(5);
  });

  it('discards a cancelled observer’s accepted data on a peer’s permission denial', async () => {
    const h = harness();
    render(tree(h.adapter, <><Menu id="x" /><Menu id="y" /></>));
    await flush();
    h.calls[0]!.resolve(5);
    await flush();
    act(() => state('y').refetch());
    await flush();
    act(() => state('x').cancel?.());
    expect(state('x').response?.data?.n).toBe(5);
    h.calls[1]!.forbid();
    await flush();
    expect(state('x').response?.outcome).toBe('forbidden');
    expect(state('x').previousResult).toBeUndefined();
    expect(state('y').response?.outcome).toBe('forbidden');
  });

  it('offers the last success on error only within the same query identity and session generation', async () => {
    const h = harness();
    render(tree(h.adapter, <Menu id="x" />));
    await flush();
    await act(async () => { h.calls[0]!.resolve(5); });
    await flush();
    act(() => state('x').refetch());
    await flush();
    await act(async () => { h.calls[1]!.reject(new DOMException('network', 'NetworkError')); });
    await flush();
    expect(state('x').response?.outcome).toBe('error');
    expect(state('x').previousResult?.response.data).toEqual({ n: 5 });
    h.switchUser('u2');
    await flush();
    await act(async () => { h.calls[2]!.reject(new DOMException('network', 'NetworkError')); });
    await flush();
    expect(state('x').response?.outcome).toBe('error');
    expect(state('x').previousResult).toBeUndefined();
  });

  it('A2: two panes of one menu and Context send one request', async () => {
    const h = harness();
    const pane = (id: string) => <PaneScreenProvider paneId={id} screen={{ menuId: 'home', params: {}, query: '' }} onChange={() => {}} onLeave={() => {}}><Menu id={id} /></PaneScreenProvider>;
    render(tree(h.adapter, <>{pane('a')}{pane('b')}</>));
    await flush();
    expect(h.calls).toHaveLength(1);
    await act(async () => { h.calls[0]!.resolve(7); });
    await flush();
    expect([state('a').response?.data?.n, state('b').response?.data?.n]).toEqual([7, 7]);
  });

  it('A3: an identity change hides the prior result at once and the late reply of the old key is never shown', async () => {
    const h = harness();
    const view = render(tree(h.adapter, <Menu id="x" page={1} />));
    await flush();
    await act(async () => { h.calls[0]!.resolve(1); });
    await flush();
    expect(state('x').status).toBe('done');
    view.rerender(tree(h.adapter, <Menu id="x" page={2} />));
    expect(state('x')).toMatchObject({ status: 'loading', response: null, completedAt: null });
    await flush();
    await act(async () => { h.calls[0]!.resolve(99); });
    await flush();
    expect(state('x').response).toBeNull();
    expect(trail.get('x')).not.toContain(99);
  });

  it('A4: back to a key still in memory shows its own result as refreshing with the old completedAt, then done', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(1_000);
      const h = harness();
      const view = render(tree(h.adapter, <Menu id="x" page={1} />));
      await flush();
      await act(async () => { h.calls[0]!.resolve(1); });
      await flush();
      const first = state('x').completedAt;
      expect(first).toBe(1_000);
      view.rerender(tree(h.adapter, <Menu id="x" page={2} />));
      await flush();
      await act(async () => { h.calls[1]!.resolve(2); });
      await flush();
      vi.setSystemTime(5_000);
      view.rerender(tree(h.adapter, <Menu id="x" page={1} />));
      await flush();
      expect(h.calls).toHaveLength(3);
      expect(state('x')).toMatchObject({ status: 'refreshing', completedAt: first });
      expect(state('x').response?.data?.n).toBe(1);
      await act(async () => { h.calls[2]!.resolve(3); });
      await flush();
      expect(state('x')).toMatchObject({ status: 'done', completedAt: 5_000 });
      expect(state('x').response?.data?.n).toBe(3);
    } finally { vi.useRealTimers(); }
  });

  it.each([
    ['user switch', (h: ReturnType<typeof harness>) => h.switchUser('u2')],
    ['revision bump', (h: ReturnType<typeof harness>) => h.bumpRevision()],
  ])('A5: a %s drops the cache and no result of the old generation is rendered again', async (_name, change) => {
    const h = harness();
    let keys: () => unknown[];
    function Keys() { const { client } = useQueryEngine(); keys = () => client.getQueryCache().getAll().map(query => query.queryKey[1]); return null; }
    const view = render(tree(h.adapter, <><Menu id="x" /><Keys /></>));
    await flush();
    await act(async () => { h.calls[0]!.resolve(1); });
    await flush();
    expect(state('x').response?.data?.n).toBe(1);
    const before = new Set(keys!());
    await change(h);
    expect(state('x')).toMatchObject({ status: 'loading', response: null });
    await flush();
    expect(new Set(keys!()).size).toBe(1);
    expect([...keys!()].some(key => before.has(key))).toBe(false);
    await act(async () => { h.calls.at(-1)!.resolve(2); });
    await flush();
    expect(trail.get('x')).toEqual([1, 2].slice(0, trail.get('x')!.length));
    expect(trail.get('x')!.at(-1)).toBe(2);
    expect(trail.get('x')!.filter(n => n === 1).length).toBeGreaterThan(0);
    view.unmount();
  });

  it('A6: a write invalidation refetches only that endpoint and keeps the prior result as refreshing', async () => {
    const h = harness();
    let epochs: ReturnType<typeof useHostPlatform>['refreshEpochs'];
    function Epochs() { epochs = useHostPlatform().refreshEpochs; return null; }
    render(tree(h.adapter, <><Menu id="list" /><Menu id="other" spec={otherEndpoint} /><Epochs /></>));
    await flush();
    await act(async () => { h.calls[0]!.resolve(1); h.calls[1]!.resolve(2); });
    await flush();
    const prior = state('list').response;
    act(() => epochs!.bump(['fx.list']));
    await flush();
    expect(h.calls).toHaveLength(3);
    expect(h.calls[2]!.request.endpoint).toBe('fx.list');
    expect(state('list')).toMatchObject({ status: 'refreshing', response: prior });
    expect(state('other').status).toBe('done');
  });

  it('A7: an adapter-internal AbortError is an error envelope, not a superseded request', async () => {
    const h = harness();
    render(tree(h.adapter, <Menu id="x" />));
    await flush();
    await act(async () => { h.calls[0]!.reject(new DOMException('timeout', 'AbortError')); });
    await flush();
    expect(h.calls[0]!.signal?.aborted).toBe(false);
    expect(state('x').status).toBe('done');
    expect(state('x').response).toMatchObject({ outcome: 'error', message: 'AbortError: timeout' });
  });

  it('A8: two timelines on one ref share the first-page read and stay consistent', async () => {
    const page: EntityAuditPage = { events: [], nextCursor: null };
    const entityAudit = vi.fn(async () => ({ outcome: 'ok' as const, data: page, assessments: [], trust: null, correlationId: 'a' }));
    const h = harness({ entityAudit: entityAudit as never });
    const ref = { type: 'equipment', id: 'E1', scopeId: null } as never;
    function Audit({ id }: { id: string }) { const { query } = useEntityAudit(ref); useLayoutEffect(() => { seen.set(id, query as never); }); return null; }
    render(tree(h.adapter, <><Audit id="a" /><Audit id="b" /></>));
    await flush();
    expect(entityAudit).toHaveBeenCalledTimes(1);
    expect(state('a').response).toBe(state('b').response);
    expect(state('a').response?.data).toBe(page as never);
  });

  it('A11a: usePlatformQuery instances with equal pageInputs and different run never share data', async () => {
    const ok = (data: string) => ({ outcome: 'ok' as const, data, assessments: [], trust: null, correlationId: data });
    const runs = { a: vi.fn(async () => ok('A')), b: vi.fn(async () => ok('B')) };
    function Platform({ id }: { id: 'a' | 'b' }) { const query = usePlatformQuery(runs[id], { pageInputs: 'same' }); useLayoutEffect(() => { seen.set(id, query as never); }); return null; }
    render(tree(harness().adapter, <><Platform id="a" /><Platform id="b" /></>));
    await flush();
    expect(runs.a).toHaveBeenCalledTimes(1);
    expect(runs.b).toHaveBeenCalledTimes(1);
    expect([state('a').response?.data, state('b').response?.data]).toEqual(['A', 'B'] as never);
  });

  it('A11b: a new adapter never returns the old adapter\'s data', async () => {
    const h1 = harness();
    const h2 = harness();
    const view = render(tree(h1.adapter, <Menu id="x" />));
    await flush();
    await act(async () => { h1.calls[0]!.resolve(1); });
    await flush();
    view.rerender(tree(h2.adapter, <Menu id="x" />));
    expect(state('x')).toMatchObject({ status: 'loading', response: null });
    await flush();
    expect(h2.calls).toHaveLength(1);
    await act(async () => { h2.calls[0]!.resolve(2); });
    await flush();
    expect(state('x').response?.data?.n).toBe(2);
    expect(trail.get('x')!.slice(1)).not.toContain(1);
  });

  it('A11c: a not-ready pane next to a ready pane with the same key stays loading and sends no request of its own', async () => {
    const h = harness();
    const pane = (id: string, enabled: boolean) => <PaneScreenProvider paneId={id} screen={{ menuId: 'home', params: {}, query: '' }} onChange={() => {}} onLeave={() => {}}><Menu id={id} enabled={enabled} /></PaneScreenProvider>;
    render(tree(h.adapter, <>{pane('ready', true)}{pane('waiting', false)}</>));
    await flush();
    await act(async () => { h.calls[0]!.resolve(1); });
    await flush();
    expect(h.calls).toHaveLength(1);
    expect(state('ready').status).toBe('done');
    expect(state('waiting')).toMatchObject({ status: 'loading', response: null });
  });

  it('A11d: refetch() and a refreshEpoch change send nothing while the hook is disabled or idle', async () => {
    const h = harness();
    let disabled!: QueryState<unknown>;
    const run = vi.fn(async () => ({ outcome: 'ok' as const, data: 1, assessments: [], trust: null, correlationId: 'x' }));
    function Disabled({ epoch }: { epoch: number }) { disabled = usePlatformQuery(run, { enabled: false, refreshEpoch: epoch }); return null; }
    const view = render(tree(h.adapter, <Disabled epoch={0} />));
    await flush();
    act(() => disabled.refetch());
    view.rerender(tree(h.adapter, <Disabled epoch={1} />));
    await flush();
    expect(run).not.toHaveBeenCalled();
    expect(disabled.status).toBe('loading');

    const idle = harness();
    render(tree(idle.adapter, <Menu id="idle" />, applyRegistry));
    await flush();
    expect(state('idle').status).toBe('idle');
    act(() => state('idle').refetch());
    await flush();
    expect(idle.calls).toHaveLength(0);
    expect(state('idle').status).toBe('idle');
  });

  it.each([
    { scenario: 'rises when the open query is idle', rises: 1 },
    { scenario: 'rises during a read', rises: 1, inFlight: true },
    { scenario: 'rises twice during one read', rises: 2, inFlight: true },
    { scenario: 'rises while disabled', rises: 1, disabled: true },
    { scenario: 'rises after user cancellation and reopens the query', rises: 1, cancelled: true },
  ])('S4: refreshEpoch $scenario', async ({ rises, inFlight, disabled, cancelled }) => {
    const { adapter } = harness();
    const reads: { signal: AbortSignal; finish: (data: number) => void }[] = [];
    const run = (signal: AbortSignal) => new Promise<ApiResponse<number>>(resolve => {
      reads.push({ signal, finish: data => resolve({ outcome: 'ok', data, assessments: [], trust: null, correlationId: String(data) }) });
    });
    let query!: QueryState<number>;
    const commits: { status: QueryState<number>['status']; data: number | undefined }[] = [];
    function Probe({ epoch, enabled }: { epoch: number; enabled: boolean }) {
      const result = usePlatformQuery(run, { enabled, refreshEpoch: epoch });
      useLayoutEffect(() => { query = result; commits.push({ status: result.status, data: result.response?.data ?? undefined }); });
      return null;
    }
    const ui = (epoch: number, enabled = true) => tree(adapter, <Probe epoch={epoch} enabled={enabled} />);
    const view = render(ui(0));
    await flush();
    expect(reads).toHaveLength(1);
    reads[0]!.finish(1);
    await flush();
    expect(query).toMatchObject({ status: 'done', response: { data: 1 } });
    commits.length = 0;

    if (disabled) {
      view.rerender(ui(0, false));
      view.rerender(ui(1, false));
      await flush();
      expect(reads).toHaveLength(1);
      return;
    }

    if (inFlight || cancelled) {
      act(() => query.refetch());
      await flush();
      expect(reads).toHaveLength(2);
      expect(query).toMatchObject({ status: 'refreshing', response: { data: 1 } });
    }
    if (cancelled) {
      act(() => query.cancel!());
      await flush();
      expect(query.cancelled).toBe(true);
      expect(reads[1]!.signal.aborted).toBe(true);
      expect(reads).toHaveLength(2);
    }
    for (let epoch = 1; epoch <= rises; epoch++) {
      view.rerender(ui(epoch));
      await flush();
    }
    if (inFlight) {
      expect(reads).toHaveLength(2);
      expect(reads[1]!.signal.aborted).toBe(false);
      reads[1]!.finish(2);
      await flush();
      expect(reads).toHaveLength(3);
    }

    const count = inFlight || cancelled ? 3 : 2;
    expect(reads).toHaveLength(count);
    expect(query.status).toBe('refreshing');
    expect(query.response?.data).toBeDefined();
    expect(commits).not.toContainEqual({ status: 'done', data: 2 });
    expect(commits.every(commit => commit.status !== 'loading' && commit.data !== undefined)).toBe(true);
    reads[count - 1]!.finish(3);
    await flush();
    expect(query).toMatchObject({ status: 'done', response: { data: 3 } });
    expect(query.cancelled).toBeUndefined();
    expect(reads).toHaveLength(count);
  });

  it('A11e: a reply landing after the hook was disabled is never shown, and the request is cancelled when no enabled observer is left', async () => {
    const h = harness();
    const view = render(tree(h.adapter, <Menu id="x" enabled />));
    await flush();
    view.rerender(tree(h.adapter, <Menu id="x" enabled={false} />));
    await flush();
    expect(h.calls[0]!.signal?.aborted).toBe(true);
    await act(async () => { h.calls[0]!.resolve(5); });
    await flush();
    expect(state('x')).toMatchObject({ status: 'loading', response: null });
    expect(trail.get('x')).toBeUndefined();
  });

  it('A13: observers of one shared key that all call refetch() share one request and none is aborted', async () => {
    const h = harness();
    render(tree(h.adapter, <><Menu id="x" /><Menu id="y" /></>));
    await flush();
    await act(async () => { h.calls[0]!.resolve(1); });
    await flush();
    act(() => { state('x').refetch(); state('y').refetch(); });
    await flush();
    expect(h.calls).toHaveLength(2);
    expect(h.calls[1]!.signal?.aborted).toBe(false);
    expect(h.calls[0]!.signal?.aborted).toBe(false);
    await act(async () => { h.calls[1]!.resolve(2); });
    await flush();
    expect([state('x').status, state('y').status]).toEqual(['done', 'done']);
    expect(state('x').response?.data?.n).toBe(2);
  });

  it('F5: a late reply of an old key that was still unresolved at the identity switch is never committed', async () => {
    const h = harness();
    const view = render(tree(h.adapter, <Menu id="x" page={1} />));
    await flush();
    expect(h.calls).toHaveLength(1);
    view.rerender(tree(h.adapter, <Menu id="x" page={2} />));
    await flush();
    expect(h.calls).toHaveLength(2);
    expect(h.calls[0]!.signal?.aborted).toBe(true);
    await act(async () => { h.calls[0]!.resolve(99); });
    await flush();
    expect(state('x')).toMatchObject({ status: 'loading', response: null });
    await act(async () => { h.calls[1]!.resolve(2); });
    await flush();
    expect(state('x').response?.data?.n).toBe(2);
    expect(trail.get('x')).not.toContain(99);
  });

  it.each([
    ['disabled observer first', true],
    ['enabled observer first', false],
  ])('F2: the enabled observer of a shared key unmounts while a disabled one stays (%s): the request is aborted', async (_name, disabledFirst) => {
    const h = harness();
    const off = <Menu id="off" enabled={false} />;
    const on = <Menu id="on" />;
    const view = render(tree(h.adapter, disabledFirst ? <>{off}{on}</> : <>{on}{off}</>));
    await flush();
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]!.signal?.aborted).toBe(false);
    view.rerender(tree(h.adapter, off));
    await flush();
    expect(h.calls[0]!.signal?.aborted).toBe(true);
  });

  it('F3: a Kernel request started offline runs once when the connection returns, with another client mounted', async () => {
    const other = new QueryClient();
    other.mount();
    onlineManager.setOnline(false);
    try {
      const h = harness();
      render(tree(h.adapter, <Menu id="x" />));
      await flush();
      expect(h.calls).toHaveLength(0);
      act(() => onlineManager.setOnline(true));
      await flush();
      expect(h.calls).toHaveLength(1);
      await act(async () => { h.calls[0]!.resolve(1); });
      await flush();
      expect(state('x')).toMatchObject({ status: 'done' });
      expect(state('x').response?.data?.n).toBe(1);
    } finally {
      onlineManager.setOnline(true);
      other.unmount();
    }
  });

  it.each([
    ['the enabled observer unmounts while a disabled one stays', false],
    ['the sole enabled observer becomes disabled', true],
  ])('C1: while offline-paused, when %s the request never reaches the adapter after the connection returns', async (_name, disable) => {
    onlineManager.setOnline(false);
    try {
      const h = harness();
      const off = <Menu id="off" enabled={false} />;
      const view = render(tree(h.adapter, disable ? <Menu id="on" /> : <><Menu id="on" />{off}</>));
      await flush();
      expect(h.calls).toHaveLength(0);
      view.rerender(tree(h.adapter, disable ? <Menu id="on" enabled={false} /> : off));
      await flush();
      act(() => onlineManager.setOnline(true));
      await flush();
      expect(h.calls).toHaveLength(0);
    } finally {
      onlineManager.setOnline(true);
    }
  });

  it('C2: a group Retry right after a write bump shares one fresh request that the deferred invalidation does not abort', async () => {
    const h = harness();
    let epochs!: ReturnType<typeof useHostPlatform>['refreshEpochs'];
    function Epochs() { epochs = useHostPlatform().refreshEpochs; return null; }
    render(tree(h.adapter, <><Menu id="x" /><Menu id="y" /><Epochs /></>));
    await flush();
    await act(async () => { h.calls[0]!.resolve(1); });
    await flush();
    expect(h.calls).toHaveLength(1);
    act(() => { epochs.bump(['fx.list']); state('x').refetch(); state('y').refetch(); });
    await flush();
    expect(h.calls).toHaveLength(2);
    expect(h.calls[1]!.signal?.aborted).toBe(false);
    await act(async () => { h.calls[1]!.resolve(2); });
    await flush();
    expect([state('x').status, state('y').status]).toEqual(['done', 'done']);
    expect(state('x').response?.data?.n).toBe(2);
  });

  it('F4: a bump from a descendant effect before the Provider effects ran still causes a post-bump read', async () => {
    const h = harness();
    function Bumper() { const { refreshEpochs } = useHostPlatform(); useEffect(() => { refreshEpochs.bump(['fx.list']); }, [refreshEpochs]); return null; }
    render(tree(h.adapter, <><Menu id="x" /><Bumper /></>));
    await flush();
    expect(h.calls).toHaveLength(2);
    expect(h.calls[0]!.signal?.aborted).toBe(true);
    await act(async () => { h.calls[1]!.resolve(2); });
    await flush();
    expect(state('x').response?.data?.n).toBe(2);
  });

  // A pre-write reply could overwrite a just-saved value. One follow-up read is enough to settle the new value.
  it('F7: a write bump while the first read is pending supersedes it; its late pre-write reply is never shown; other endpoints are untouched', async () => {
    const h = harness();
    let epochs!: ReturnType<typeof useHostPlatform>['refreshEpochs'];
    function Epochs() { epochs = useHostPlatform().refreshEpochs; return null; }
    render(tree(h.adapter, <><Menu id="list" /><Menu id="other" spec={otherEndpoint} /><Epochs /></>));
    await flush();
    expect(h.calls).toHaveLength(2);
    act(() => epochs.bump(['fx.list']));
    await flush();
    expect(h.calls).toHaveLength(3);
    expect(h.calls[2]!.request.endpoint).toBe('fx.list');
    await act(async () => { h.calls[0]!.resolve(1); });
    await flush();
    expect(state('list').response).toBeNull();
    await act(async () => { h.calls[2]!.resolve(2); h.calls[1]!.resolve(5); });
    await flush();
    expect(state('list').response?.data?.n).toBe(2);
    expect(trail.get('list')).not.toContain(1);
    expect(state('other').response?.data?.n).toBe(5);
    expect(h.calls).toHaveLength(3);
    expect(h.calls[1]!.signal?.aborted).toBe(false);
  });

  it('F6: an identical response object read again at t2 keeps t2 as the accepted time after the hook is disabled', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(1_000);
      const same = { outcome: 'ok' as const, data: 1, assessments: [], trust: null, correlationId: 'same' };
      const run = vi.fn(async () => same);
      let current!: QueryState<number>;
      function Probe({ enabled }: { enabled: boolean }) { current = usePlatformQuery<number>(run, { enabled }); return null; }
      const { adapter } = harness();
      const view = render(tree(adapter, <Probe enabled />));
      await flush();
      expect(current.completedAt).toBe(1_000);
      vi.setSystemTime(2_000);
      act(() => current.refetch());
      await flush();
      expect(run).toHaveBeenCalledTimes(2);
      expect(current.completedAt).toBe(2_000);
      view.rerender(tree(adapter, <Probe enabled={false} />));
      await flush();
      expect(current.completedAt).toBe(2_000);
    } finally { vi.useRealTimers(); }
  });

  it('useAdapterRequest: retry hides the data, then loads again; a rejection is the error state', async () => {
    let n = 0;
    let request!: ReturnType<typeof useAdapterRequest<number>>;
    function Req() { request = useAdapterRequest(async () => { n++; if (n === 1) throw new Error('boom'); return n; }, 'k'); return null; }
    render(tree(harness().adapter, <Req />));
    await flush();
    expect(request).toMatchObject({ status: 'error', data: null });
    act(() => request.retry());
    await flush();
    expect(request).toMatchObject({ status: 'done', data: 2 });
  });

  type ProtectedSnapshot<T> = {
    status: QueryState<T>['status'];
    outcome: ApiResponse<T>['outcome'] | null;
    data: T | null;
    completedAt: number | null;
    previousResult: QueryState<T>['previousResult'];
    cancelled: QueryState<T>['cancelled'];
  };
  const snapshotOf = <T,>(state: QueryState<T>): ProtectedSnapshot<T> => ({
    status: state.status,
    outcome: state.response?.outcome ?? null,
    data: state.response?.data ?? null,
    completedAt: state.completedAt,
    previousResult: state.previousResult,
    cancelled: state.cancelled,
  });
  const loadingSnapshot: ProtectedSnapshot<never> = {
    status: 'loading',
    outcome: null,
    data: null,
    completedAt: null,
    previousResult: undefined,
    cancelled: undefined,
  };
  const cancelledSnapshot: ProtectedSnapshot<never> = {
    status: 'done',
    outcome: null,
    data: null,
    completedAt: null,
    previousResult: undefined,
    cancelled: true,
  };
  const expectAllLoading = <T,>(commits: readonly ProtectedSnapshot<T>[]) => {
    expect(commits.length).toBeGreaterThan(0);
    for (const commit of commits) expect(commit).toEqual(loadingSnapshot);
  };
  const expectTransitionTo = <T,>(commits: readonly ProtectedSnapshot<T>[], settled: ProtectedSnapshot<T>) => {
    expect(commits.length).toBeGreaterThanOrEqual(2);
    for (const commit of commits.slice(0, -1)) expect(commit).toEqual(loadingSnapshot);
    expect(commits.at(-1)).toEqual(settled);
  };

  it('coalesces protected refreshes behind a running read and evicts its activation', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(1_000);
      const { adapter, calls } = harness();
      const commits: ProtectedSnapshot<{ n: number }>[] = [];
      let client!: QueryClient;
      let refetch!: () => void;
      let mounted = 0;
      function Probe({ epoch, enabled }: { epoch: number; enabled: boolean }) {
        const engine = useQueryEngine();
        const query = usePlatformQuery(signal => adapter.menuQuery({} as MenuQuery, signal) as Promise<ApiResponse<{ n: number }>>, {
          enabled, refreshEpoch: epoch, freshOnActivation: true,
        });
        useLayoutEffect(() => {
          client = engine.client;
          refetch = query.refetch;
          commits.push(snapshotOf(query));
        });
        useEffect(() => { mounted += 1; }, []);
        return null;
      }
      const ui = (epoch: number, enabled = true) => <StrictMode>{tree(adapter, <Probe epoch={epoch} enabled={enabled} />)}</StrictMode>;
      const view = render(ui(0));
      await flush();
      expect(calls.length).toBeGreaterThan(0);
      expect(mounted).toBe(2);
      expectAllLoading(commits);
      const initialCalls = calls.length;
      const previous = client.getQueryCache().findAll({ queryKey: ['platform'] })[0]!;
      for (const epoch of [1, 2, 3]) {
        view.rerender(ui(epoch));
        await flush();
      }
      act(() => { refetch(); refetch(); });
      await flush();
      expect(calls).toHaveLength(initialCalls);
      for (const call of calls) call.resolve(1);
      await flush();
      expectAllLoading(commits);
      expect(calls).toHaveLength(initialCalls + 1);
      expect(client.getQueryCache().get(previous.queryHash)).toBeUndefined();
      expect(client.getQueryCache().findAll({ queryKey: ['platform'] })).toHaveLength(1);

      commits.length = 0;
      vi.setSystemTime(2_000);
      calls.at(-1)!.resolve(2);
      await flush();
      expect(commits.at(-1)).toEqual({ status: 'done', outcome: 'ok', data: { n: 2 }, completedAt: 2_000, previousResult: undefined, cancelled: undefined });
      for (const commit of commits.slice(0, -1)) expect(commit).toEqual(loadingSnapshot);

      commits.length = 0;
      view.rerender(ui(3, false));
      expectAllLoading(commits);
      commits.length = 0;
      vi.setSystemTime(3_000);
      view.rerender(ui(3));
      await flush();
      expectAllLoading(commits);
      expect(calls).toHaveLength(initialCalls + 2);
      calls.at(-1)!.resolve(3);
      await flush();
      expectTransitionTo(commits, { status: 'done', outcome: 'ok', data: { n: 3 }, completedAt: 3_000, previousResult: undefined, cancelled: undefined });

      // A settled error after a successful read suppresses previousResult and records the error completion time.
      commits.length = 0;
      vi.setSystemTime(4_000);
      act(() => { refetch(); });
      await flush();
      expectAllLoading(commits);
      expect(calls).toHaveLength(initialCalls + 3);
      calls.at(-1)!.reject(new Error('boom'));
      await flush();
      expectTransitionTo(commits, { status: 'done', outcome: 'error', data: null, completedAt: 4_000, previousResult: undefined, cancelled: undefined });

      view.unmount();
      await flush();
      expect(client.getQueryCache().findAll({ queryKey: ['platform'] })).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('freshOnActivation (#4164 M2): returning to earlier pageInputs, bumping refreshEpoch, or refetching offline never replays a cached answer and settles on reconnect', async () => {
    const setOnline = (online: boolean) => {
      Object.defineProperty(window.navigator, 'onLine', { configurable: true, get: () => online });
      window.dispatchEvent(new Event(online ? 'online' : 'offline'));
    };
    vi.useFakeTimers({ toFake: ['Date'] });
    const { adapter } = harness();
    let seq = 0;
    let nextOutcome: 'ok' | 'forbidden' | 'error' = 'ok';
    const run = vi.fn(async (_signal: AbortSignal, filter: string): Promise<ApiResponse<string>> => {
      seq += 1;
      if (nextOutcome === 'error') throw new Error(`boom-${seq}`);
      return nextOutcome === 'forbidden'
        ? { outcome: 'forbidden', data: null, assessments: [], trust: null, correlationId: `c-${seq}` }
        : { outcome: 'ok', data: `${filter}#${seq}`, assessments: [], trust: null, correlationId: `c-${seq}` };
    });
    const commits: ProtectedSnapshot<string>[] = [];
    let current!: QueryState<string>;
    let client!: QueryClient;
    function Probe({ filter, epoch = 0, enabled = true }: { filter: string; epoch?: number; enabled?: boolean }) {
      const engine = useQueryEngine();
      const query = usePlatformQuery<string>(signal => run(signal, filter), {
        pageInputs: filter,
        identity: 'session',
        enabled,
        refreshEpoch: epoch,
        freshOnActivation: true,
      });
      useLayoutEffect(() => {
        client = engine.client;
        current = query;
        commits.push(snapshotOf(query));
      });
      return null;
    }

    try {
      setOnline(true);
      vi.setSystemTime(1_000);
      const view = render(tree(adapter, <Probe filter="A" />));
      await flush();
      expectTransitionTo(commits, { status: 'done', outcome: 'ok', data: 'A#1', completedAt: 1_000, previousResult: undefined, cancelled: undefined });

      // Move to B online
      commits.length = 0;
      vi.setSystemTime(2_000);
      view.rerender(tree(adapter, <Probe filter="B" />));
      await flush();
      expectTransitionTo(commits, { status: 'done', outcome: 'ok', data: 'B#2', completedAt: 2_000, previousResult: undefined, cancelled: undefined });

      // Go offline and return to earlier input A: must NOT replay cached A#1 while paused
      commits.length = 0;
      setOnline(false);
      view.rerender(tree(adapter, <Probe filter="A" />));
      await flush();
      expect(run).toHaveBeenCalledTimes(2);
      expectAllLoading(commits);

      // Reconnect: fresh fetch runs and answers A#3
      commits.length = 0;
      vi.setSystemTime(3_000);
      setOnline(true);
      await flush();
      expect(run).toHaveBeenCalledTimes(3);
      expect(commits.at(-1)).toEqual({ status: 'done', outcome: 'ok', data: 'A#3', completedAt: 3_000, previousResult: undefined, cancelled: undefined });
      for (const commit of commits.slice(0, -1)) expect(commit).toEqual(loadingSnapshot);

      // Unrelated re-render keeps the settled answer without refetching
      commits.length = 0;
      view.rerender(tree(adapter, <Probe filter="A" />));
      await flush();
      expect(run).toHaveBeenCalledTimes(3);
      expect(commits).toEqual([{ status: 'done', outcome: 'ok', data: 'A#3', completedAt: 3_000, previousResult: undefined, cancelled: undefined }]);

      // Offline refreshEpoch bump hides A#3 immediately and resolves to forbidden on reconnect
      commits.length = 0;
      setOnline(false);
      nextOutcome = 'forbidden';
      view.rerender(tree(adapter, <Probe filter="A" epoch={1} />));
      await flush();
      expectAllLoading(commits);

      commits.length = 0;
      vi.setSystemTime(4_000);
      setOnline(true);
      await flush();
      expect(run).toHaveBeenCalledTimes(4);
      expect(commits.at(-1)).toEqual({ status: 'done', outcome: 'forbidden', data: null, completedAt: 4_000, previousResult: undefined, cancelled: undefined });
      for (const commit of commits.slice(0, -1)) expect(commit).toEqual(loadingSnapshot);

      // Offline refetch() hides prior response immediately and settles fresh on reconnect
      commits.length = 0;
      nextOutcome = 'ok';
      setOnline(false);
      act(() => current.refetch());
      await flush();
      expectAllLoading(commits);

      commits.length = 0;
      vi.setSystemTime(5_000);
      setOnline(true);
      await flush();
      expect(run).toHaveBeenCalledTimes(5);
      expect(commits.at(-1)).toEqual({ status: 'done', outcome: 'ok', data: 'A#5', completedAt: 5_000, previousResult: undefined, cancelled: undefined });
      for (const commit of commits.slice(0, -1)) expect(commit).toEqual(loadingSnapshot);

      // Settled error after successful read A#5 must never expose previousResult
      commits.length = 0;
      nextOutcome = 'error';
      vi.setSystemTime(6_000);
      act(() => current.refetch());
      await flush();
      expect(run).toHaveBeenCalledTimes(6);
      expectTransitionTo(commits, { status: 'done', outcome: 'error', data: null, completedAt: 6_000, previousResult: undefined, cancelled: undefined });

      // Disabling hides immediately without keeping prior protected response
      commits.length = 0;
      view.rerender(tree(adapter, <Probe filter="A" epoch={1} enabled={false} />));
      await flush();
      expectAllLoading(commits);

      view.unmount();
      await flush();
      expect(client.getQueryCache().findAll({ queryKey: ['platform'] })).toEqual([]);
    } finally {
      setOnline(true);
      vi.useRealTimers();
    }
  });

  it('freshOnActivation (#4164 C1): cancel clears queued refreshes without starting them, and later refetch or refreshEpoch restarts', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(1_000);
      const { adapter, calls } = harness();
      const commits: ProtectedSnapshot<{ n: number }>[] = [];
      let current!: QueryState<{ n: number }>;
      let client!: QueryClient;
      function Probe({ epoch }: { epoch: number }) {
        const engine = useQueryEngine();
        const query = usePlatformQuery(signal => adapter.menuQuery({} as MenuQuery, signal) as Promise<ApiResponse<{ n: number }>>, {
          refreshEpoch: epoch,
          freshOnActivation: true,
        });
        useLayoutEffect(() => {
          client = engine.client;
          current = query;
          commits.push(snapshotOf(query));
        });
        return null;
      }

      const view = render(tree(adapter, <Probe epoch={0} />));
      await flush();
      expect(calls).toHaveLength(1);
      expect(current.cancel).toBeTypeOf('function');
      expectAllLoading(commits);

      // 1. Queue a refetch behind the running read, then cancel: queued work must not start and cancelled must stay true.
      commits.length = 0;
      act(() => { current.refetch(); });
      act(() => { current.cancel?.(); });
      await flush();
      expect(calls).toHaveLength(1);
      expect(calls[0]!.signal?.aborted).toBe(true);
      expect(commits.at(-1)).toEqual(cancelledSnapshot);
      expect(commits.every(c => c.data === null && c.completedAt === null && c.previousResult === undefined)).toBe(true);

      // 2. A later refetch() on the cancelled read restarts it and settles fresh.
      commits.length = 0;
      vi.setSystemTime(2_000);
      act(() => { current.refetch(); });
      await flush();
      expect(calls).toHaveLength(2);
      expectAllLoading(commits);
      calls[1]!.resolve(2);
      await flush();
      expectTransitionTo(commits, { status: 'done', outcome: 'ok', data: { n: 2 }, completedAt: 2_000, previousResult: undefined, cancelled: undefined });

      // 3. Queue a refreshEpoch bump behind an in-flight refetch, then cancel: queued epoch refresh must not start.
      commits.length = 0;
      act(() => { current.refetch(); });
      await flush();
      expect(calls).toHaveLength(3);
      view.rerender(tree(adapter, <Probe epoch={1} />));
      await flush();
      expect(calls).toHaveLength(3);
      act(() => { current.cancel?.(); });
      await flush();
      expect(calls).toHaveLength(3);
      expect(calls[2]!.signal?.aborted).toBe(true);
      expect(commits.at(-1)).toEqual(cancelledSnapshot);
      expect(commits.every(c => c.data === null && c.completedAt === null && c.previousResult === undefined)).toBe(true);

      // 4. A later refreshEpoch change restarts the cancelled read and settles fresh.
      commits.length = 0;
      vi.setSystemTime(3_000);
      view.rerender(tree(adapter, <Probe epoch={2} />));
      await flush();
      expect(calls).toHaveLength(4);
      expectAllLoading(commits);
      calls[3]!.resolve(3);
      await flush();
      expectTransitionTo(commits, { status: 'done', outcome: 'ok', data: { n: 3 }, completedAt: 3_000, previousResult: undefined, cancelled: undefined });

      view.unmount();
      await flush();
      expect(client.getQueryCache().findAll({ queryKey: ['platform'] })).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('freshOnActivation (#4164 row 1b, input change): late cancel from an earlier input does not clear the current cancelled state or start a read', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(1_000);
      const { adapter, calls } = harness();
      const commits: ProtectedSnapshot<{ n: number }>[] = [];
      let current!: QueryState<{ n: number }>;
      let client!: QueryClient;
      function Probe({ filter }: { filter: string }) {
        const engine = useQueryEngine();
        const query = usePlatformQuery(signal => adapter.menuQuery({} as MenuQuery, signal) as Promise<ApiResponse<{ n: number }>>, {
          pageInputs: filter,
          identity: 'session',
          freshOnActivation: true,
        });
        useLayoutEffect(() => {
          client = engine.client;
          current = query;
          commits.push(snapshotOf(query));
        });
        return null;
      }

      const view = render(tree(adapter, <Probe filter="A" />));
      await flush();
      expect(calls).toHaveLength(1);
      expect(current.cancel).toBeTypeOf('function');
      const cancelA = current.cancel!;

      view.rerender(tree(adapter, <Probe filter="B" />));
      await flush();
      expect(calls).toHaveLength(2);
      expect(calls[0]!.signal?.aborted).toBe(true);
      expect(calls[1]!.signal?.aborted).toBe(false);

      commits.length = 0;
      act(() => { current.cancel?.(); });
      await flush();
      expect(calls).toHaveLength(2);
      expect(calls[1]!.signal?.aborted).toBe(true);
      expect(commits.at(-1)).toEqual(cancelledSnapshot);

      commits.length = 0;
      act(() => { cancelA(); });
      await flush();
      expect(calls).toHaveLength(2);
      expect(snapshotOf(current)).toEqual(cancelledSnapshot);
      expect(commits.every(c => c.status !== 'loading')).toBe(true);
      if (commits.length > 0) expect(commits.at(-1)).toEqual(cancelledSnapshot);

      commits.length = 0;
      calls[1]!.resolve(2);
      await flush();
      expect(calls).toHaveLength(2);
      expect(snapshotOf(current)).toEqual(cancelledSnapshot);
      expect(commits.every(c => c.status !== 'loading')).toBe(true);

      commits.length = 0;
      vi.setSystemTime(2_000);
      act(() => { current.refetch(); });
      await flush();
      expect(calls).toHaveLength(3);
      expectAllLoading(commits);
      calls[2]!.resolve(3);
      await flush();
      expectTransitionTo(commits, { status: 'done', outcome: 'ok', data: { n: 3 }, completedAt: 2_000, previousResult: undefined, cancelled: undefined });
      expect(client.getQueryCache().findAll({ queryKey: ['platform'] })).toHaveLength(1);

      view.unmount();
      await flush();
      expect(client.getQueryCache().findAll({ queryKey: ['platform'] })).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('freshOnActivation (#4164 row 1b, same input): late cancel from an earlier activation of the same input does not clear the current cancelled state', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(1_000);
      const { adapter, calls } = harness();
      const commits: ProtectedSnapshot<{ n: number }>[] = [];
      let current!: QueryState<{ n: number }>;
      let client!: QueryClient;
      function Probe() {
        const engine = useQueryEngine();
        const query = usePlatformQuery(signal => adapter.menuQuery({} as MenuQuery, signal) as Promise<ApiResponse<{ n: number }>>, {
          pageInputs: 'A',
          identity: 'session',
          freshOnActivation: true,
        });
        useLayoutEffect(() => {
          client = engine.client;
          current = query;
          commits.push(snapshotOf(query));
        });
        return null;
      }

      const view = render(tree(adapter, <Probe />));
      await flush();
      expect(calls).toHaveLength(1);
      const cancel1 = current.cancel!;
      calls[0]!.resolve(1);
      await flush();
      expect(snapshotOf(current)).toEqual({ status: 'done', outcome: 'ok', data: { n: 1 }, completedAt: 1_000, previousResult: undefined, cancelled: undefined });

      commits.length = 0;
      act(() => { current.refetch(); });
      await flush();
      expect(calls).toHaveLength(2);
      act(() => { current.cancel?.(); });
      await flush();
      expect(calls).toHaveLength(2);
      expect(calls[1]!.signal?.aborted).toBe(true);
      expect(commits.at(-1)).toEqual(cancelledSnapshot);

      commits.length = 0;
      act(() => { cancel1(); });
      await flush();
      expect(calls).toHaveLength(2);
      expect(snapshotOf(current)).toEqual(cancelledSnapshot);
      expect(commits.every(c => c.status !== 'loading')).toBe(true);
      if (commits.length > 0) expect(commits.at(-1)).toEqual(cancelledSnapshot);

      calls[1]!.resolve(2);
      await flush();
      expect(calls).toHaveLength(2);
      expect(snapshotOf(current)).toEqual(cancelledSnapshot);
      expect(client.getQueryCache().findAll({ queryKey: ['platform'] })).toHaveLength(1);

      view.unmount();
      await flush();
      expect(client.getQueryCache().findAll({ queryKey: ['platform'] })).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('freshOnActivation (#4164 row 1a, input change): late cancel from an earlier input does not clear the current queued refresh', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(1_000);
      const { adapter, calls } = harness();
      const commits: ProtectedSnapshot<{ n: number }>[] = [];
      let current!: QueryState<{ n: number }>;
      let client!: QueryClient;
      function Probe({ filter }: { filter: string }) {
        const engine = useQueryEngine();
        const query = usePlatformQuery(signal => adapter.menuQuery({} as MenuQuery, signal) as Promise<ApiResponse<{ n: number }>>, {
          pageInputs: filter,
          identity: 'session',
          freshOnActivation: true,
        });
        useLayoutEffect(() => {
          client = engine.client;
          current = query;
          commits.push(snapshotOf(query));
        });
        return null;
      }

      const view = render(tree(adapter, <Probe filter="A" />));
      await flush();
      expect(calls).toHaveLength(1);
      const cancelA = current.cancel!;

      view.rerender(tree(adapter, <Probe filter="B" />));
      await flush();
      expect(calls).toHaveLength(2);
      expect(calls[0]!.signal?.aborted).toBe(true);
      expect(calls[1]!.signal?.aborted).toBe(false);

      commits.length = 0;
      act(() => { current.refetch(); });
      await flush();
      expect(calls).toHaveLength(2);

      act(() => { cancelA(); });
      await flush();
      expect(calls).toHaveLength(2);
      expect(calls[1]!.signal?.aborted).toBe(false);
      expectAllLoading(commits);

      const commitsBeforeLateResolve = commits.length;
      calls[0]!.resolve(1);
      await flush();
      expect(commits).toHaveLength(commitsBeforeLateResolve);
      expect(calls).toHaveLength(2);

      vi.setSystemTime(2_000);
      calls[1]!.resolve(2);
      await flush();
      expectAllLoading(commits);
      expect(calls).toHaveLength(3);

      vi.setSystemTime(3_000);
      calls[2]!.resolve(3);
      await flush();
      expectTransitionTo(commits, { status: 'done', outcome: 'ok', data: { n: 3 }, completedAt: 3_000, previousResult: undefined, cancelled: undefined });
      expect(client.getQueryCache().findAll({ queryKey: ['platform'] })).toHaveLength(1);

      view.unmount();
      await flush();
      expect(client.getQueryCache().findAll({ queryKey: ['platform'] })).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('freshOnActivation (#4164 row 1a, same input): late cancel from an earlier activation of the same input does not clear a queued refresh', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(1_000);
      const { adapter, calls } = harness();
      const commits: ProtectedSnapshot<{ n: number }>[] = [];
      let current!: QueryState<{ n: number }>;
      let client!: QueryClient;
      function Probe() {
        const engine = useQueryEngine();
        const query = usePlatformQuery(signal => adapter.menuQuery({} as MenuQuery, signal) as Promise<ApiResponse<{ n: number }>>, {
          pageInputs: 'A',
          identity: 'session',
          freshOnActivation: true,
        });
        useLayoutEffect(() => {
          client = engine.client;
          current = query;
          commits.push(snapshotOf(query));
        });
        return null;
      }

      const view = render(tree(adapter, <Probe />));
      await flush();
      expect(calls).toHaveLength(1);
      const cancel1 = current.cancel!;
      calls[0]!.resolve(1);
      await flush();
      expect(snapshotOf(current)).toEqual({ status: 'done', outcome: 'ok', data: { n: 1 }, completedAt: 1_000, previousResult: undefined, cancelled: undefined });

      commits.length = 0;
      act(() => { current.refetch(); });
      await flush();
      expect(calls).toHaveLength(2);
      act(() => { current.refetch(); });
      await flush();
      expect(calls).toHaveLength(2);

      act(() => { cancel1(); });
      await flush();
      expect(calls).toHaveLength(2);
      expect(calls[1]!.signal?.aborted).toBe(false);
      expectAllLoading(commits);

      vi.setSystemTime(2_000);
      calls[1]!.resolve(2);
      await flush();
      expectAllLoading(commits);
      expect(calls).toHaveLength(3);

      vi.setSystemTime(3_000);
      calls[2]!.resolve(3);
      await flush();
      expectTransitionTo(commits, { status: 'done', outcome: 'ok', data: { n: 3 }, completedAt: 3_000, previousResult: undefined, cancelled: undefined });
      expect(client.getQueryCache().findAll({ queryKey: ['platform'] })).toHaveLength(1);

      view.unmount();
      await flush();
      expect(client.getQueryCache().findAll({ queryKey: ['platform'] })).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('freshOnActivation (#4164 row 2): retained refetch keeps the same reference across activations, only adds demand, and never strands a read', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(1_000);
      const { adapter, calls } = harness();
      const commits: ProtectedSnapshot<{ n: number }>[] = [];
      let current!: QueryState<{ n: number }>;
      let client!: QueryClient;
      function Probe({ filter, enabled = true }: { filter: string; enabled?: boolean }) {
        const engine = useQueryEngine();
        const query = usePlatformQuery(signal => adapter.menuQuery({} as MenuQuery, signal) as Promise<ApiResponse<{ n: number }>>, {
          pageInputs: filter,
          identity: 'session',
          enabled,
          freshOnActivation: true,
        });
        useLayoutEffect(() => {
          client = engine.client;
          current = query;
          commits.push(snapshotOf(query));
        });
        return null;
      }

      const view = render(tree(adapter, <Probe filter="A" />));
      await flush();
      expect(calls).toHaveLength(1);
      const refetchA = current.refetch;

      view.rerender(tree(adapter, <Probe filter="B" />));
      await flush();
      expect(calls).toHaveLength(2);
      expect(calls[0]!.signal?.aborted).toBe(true);
      expect(calls[1]!.signal?.aborted).toBe(false);
      expect(current.refetch).toBe(refetchA);

      // Late call through A's retained refetch queues behind B's running read without aborting or stranding it.
      commits.length = 0;
      act(() => { refetchA(); });
      await flush();
      expect(calls).toHaveLength(2);
      expect(calls[1]!.signal?.aborted).toBe(false);
      expectAllLoading(commits);

      calls[0]!.resolve(1);
      await flush();
      expect(calls).toHaveLength(2);
      expectAllLoading(commits);

      vi.setSystemTime(2_000);
      calls[1]!.resolve(2);
      await flush();
      expectAllLoading(commits);
      expect(calls).toHaveLength(3);

      vi.setSystemTime(3_000);
      calls[2]!.resolve(3);
      await flush();
      expectTransitionTo(commits, { status: 'done', outcome: 'ok', data: { n: 3 }, completedAt: 3_000, previousResult: undefined, cancelled: undefined });

      // Across a refetch-started activation, the reference stays identical and a late call resumes a cancelled read.
      const refetchBefore = current.refetch;
      expect(refetchBefore).toBe(refetchA);
      commits.length = 0;
      act(() => { current.refetch(); });
      await flush();
      expect(calls).toHaveLength(4);
      expect(current.refetch).toBe(refetchBefore);

      act(() => { current.cancel?.(); });
      await flush();
      expect(calls).toHaveLength(4);
      expect(calls[3]!.signal?.aborted).toBe(true);
      expect(commits.at(-1)).toEqual(cancelledSnapshot);

      commits.length = 0;
      vi.setSystemTime(4_000);
      act(() => { refetchBefore(); });
      await flush();
      expect(calls).toHaveLength(5);
      expectAllLoading(commits);

      calls[3]!.resolve(4);
      await flush();
      expect(calls).toHaveLength(5);
      expectAllLoading(commits);

      calls[4]!.resolve(5);
      await flush();
      expectTransitionTo(commits, { status: 'done', outcome: 'ok', data: { n: 5 }, completedAt: 4_000, previousResult: undefined, cancelled: undefined });

      // A closed gate ignores the retained refetch without starting a request.
      commits.length = 0;
      view.rerender(tree(adapter, <Probe filter="B" enabled={false} />));
      await flush();
      expectAllLoading(commits);
      act(() => { refetchA(); });
      await flush();
      expect(calls).toHaveLength(5);
      expectAllLoading(commits);
      expect(client.getQueryCache().findAll({ queryKey: ['platform'] })).toHaveLength(1);

      view.unmount();
      await flush();
      expect(client.getQueryCache().findAll({ queryKey: ['platform'] })).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('freshOnActivation (protected -> default -> protected): switching mode retires the protected cancellation and starts a fresh activation on return', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(1_000);
      const { adapter, calls } = harness();
      const commits: ProtectedSnapshot<{ n: number }>[] = [];
      let current!: QueryState<{ n: number }>;
      let client!: QueryClient;
      function Probe({ freshOnActivation }: { freshOnActivation: boolean }) {
        const engine = useQueryEngine();
        const query = usePlatformQuery(signal => adapter.menuQuery({} as MenuQuery, signal) as Promise<ApiResponse<{ n: number }>>, {
          pageInputs: 'A',
          identity: 'session',
          freshOnActivation,
        });
        useLayoutEffect(() => {
          client = engine.client;
          current = query;
          commits.push(snapshotOf(query));
        });
        return null;
      }

      const view = render(tree(adapter, <Probe freshOnActivation />));
      await flush();
      expect(calls).toHaveLength(1);
      expect(current.cancel).toBeTypeOf('function');
      const cancelFirstProtected = current.cancel!;

      commits.length = 0;
      act(() => { current.cancel?.(); });
      await flush();
      expect(calls).toHaveLength(1);
      expect(calls[0]!.signal?.aborted).toBe(true);
      expect(commits.at(-1)).toEqual(cancelledSnapshot);

      // Leave protected mode: default read starts and settles, while the retired protected entry is evicted.
      commits.length = 0;
      vi.setSystemTime(2_000);
      view.rerender(tree(adapter, <Probe freshOnActivation={false} />));
      await flush();
      expect(calls).toHaveLength(2);
      expect(client.getQueryCache().findAll({ queryKey: ['platform'], predicate: q => q.queryKey.length > 6 })).toEqual([]);
      calls[1]!.resolve(2);
      await flush();
      expect(commits.at(-1)).toEqual({ status: 'done', outcome: 'ok', data: { n: 2 }, completedAt: 2_000, previousResult: undefined, cancelled: undefined });

      // Return to protected mode with the same inputs: must start a fresh read, not restore the expired cancellation.
      commits.length = 0;
      vi.setSystemTime(3_000);
      view.rerender(tree(adapter, <Probe freshOnActivation />));
      await flush();
      expect(calls).toHaveLength(3);
      expectAllLoading(commits);

      // Late cancel from the retired protected activation must not cancel the new one.
      act(() => { cancelFirstProtected(); });
      await flush();
      expect(calls).toHaveLength(3);
      expect(calls[2]!.signal?.aborted).toBe(false);
      expectAllLoading(commits);

      calls[2]!.resolve(3);
      await flush();
      expectTransitionTo(commits, { status: 'done', outcome: 'ok', data: { n: 3 }, completedAt: 3_000, previousResult: undefined, cancelled: undefined });
      expect(client.getQueryCache().findAll({ queryKey: ['platform'], predicate: q => q.queryKey.length > 6 })).toHaveLength(1);

      view.unmount();
      await flush();
      expect(client.getQueryCache().findAll({ queryKey: ['platform'], predicate: q => q.queryKey.length > 6 })).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('freshOnActivation (default -> protected -> default): leaving default mode expires its cancellation so returning starts a fresh read', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(1_000);
      const { adapter, calls } = harness();
      const commits: ProtectedSnapshot<{ n: number }>[] = [];
      let current!: QueryState<{ n: number }>;
      let client!: QueryClient;
      function Probe({ freshOnActivation }: { freshOnActivation: boolean }) {
        const engine = useQueryEngine();
        const query = usePlatformQuery(signal => adapter.menuQuery({} as MenuQuery, signal) as Promise<ApiResponse<{ n: number }>>, {
          pageInputs: 'A',
          identity: 'session',
          freshOnActivation,
        });
        useLayoutEffect(() => {
          client = engine.client;
          current = query;
          commits.push(snapshotOf(query));
        });
        return null;
      }

      const view = render(tree(adapter, <Probe freshOnActivation={false} />));
      await flush();
      expect(calls).toHaveLength(1);
      expect(current.cancel).toBeTypeOf('function');

      commits.length = 0;
      act(() => { current.cancel?.(); });
      await flush();
      expect(calls).toHaveLength(1);
      expect(calls[0]!.signal?.aborted).toBe(true);
      expect(commits.at(-1)).toEqual(cancelledSnapshot);

      // Enter protected mode: fresh read starts and settles.
      commits.length = 0;
      vi.setSystemTime(2_000);
      view.rerender(tree(adapter, <Probe freshOnActivation />));
      await flush();
      expect(calls).toHaveLength(2);
      expectAllLoading(commits);
      calls[1]!.resolve(2);
      await flush();
      expectTransitionTo(commits, { status: 'done', outcome: 'ok', data: { n: 2 }, completedAt: 2_000, previousResult: undefined, cancelled: undefined });

      // Return to default mode with the same inputs: expired default cancellation must not reappear.
      commits.length = 0;
      vi.setSystemTime(3_000);
      view.rerender(tree(adapter, <Probe freshOnActivation={false} />));
      await flush();
      expect(calls).toHaveLength(3);
      expect(current.cancelled).toBeUndefined();
      expect(client.getQueryCache().findAll({ queryKey: ['platform'], predicate: q => q.queryKey.length > 6 })).toEqual([]);
      calls[2]!.resolve(3);
      await flush();
      expect(commits.at(-1)).toEqual({ status: 'done', outcome: 'ok', data: { n: 3 }, completedAt: 3_000, previousResult: undefined, cancelled: undefined });

      view.unmount();
      await flush();
      expect(client.getQueryCache().findAll({ queryKey: ['platform'], predicate: q => q.queryKey.length > 6 })).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('query lifecycle generated sequences preserve liveness, cancel stability, input isolation and cache eviction', async () => {
    const SEED = 0x4164_0003;
    const SEQUENCES = 36;
    const STEPS_PER_SEQUENCE = 18;
    let prng = SEED >>> 0;
    const nextInt = (max: number) => {
      prng = (prng + 0x6d2b79f5) >>> 0;
      let t = Math.imul(prng ^ (prng >>> 15), 1 | prng);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) % max;
    };

    type Payload = { callId: number; input: 'A' | 'B' };
    type PendingCall = {
      id: number;
      input: 'A' | 'B';
      mode: boolean;
      activation: number;
      signal: AbortSignal;
      settled: boolean;
      resolve: () => void;
      reject: () => void;
    };
    type RetainedCancel = {
      fn: () => void;
      input: 'A' | 'B';
      mode: boolean;
      activation: number;
      label: string;
    };

    let knownDefaultCrossInputHits = 0;
    let protectedCancelRoundTripHits = 0;
    let defaultCancelRoundTripHits = 0;
    let livenessChecks = 0;
    let cancelStabilityChecks = 0;

    for (let seqIndex = 0; seqIndex < SEQUENCES; seqIndex++) {
      const steps: string[] = [];
      const calls: PendingCall[] = [];
      const retainedCancels: RetainedCancel[] = [];
      const { adapter } = harness();

      let filter: 'A' | 'B' = nextInt(2) === 0 ? 'A' : 'B';
      let epoch = 0;
      let enabled = true;
      let freshOnActivation = nextInt(2) === 0;

      // Independent oracle state.
      let oracleActivation = 1;
      let oracleCancelled = false;
      let oracleQueued = false;
      let minProtectedCallId = 0;
      const defaultCachedInputs = new Set<'A' | 'B'>();
      let leftCancelledProtectedFor: 'A' | 'B' | null = null;
      let leftCancelledDefaultFor: 'A' | 'B' | null = null;

      let current!: QueryState<Payload>;
      let client!: QueryClient;
      let activeRenderProps = { filter, freshOnActivation, enabled, minProtectedCallId };
      const commitViolations: string[] = [];

      const run = (signal: AbortSignal, callInput: 'A' | 'B', callMode: boolean) => new Promise<ApiResponse<Payload>>((resolve, reject) => {
        const id = calls.length + 1;
        const entry: PendingCall = {
          id,
          input: callInput,
          mode: callMode,
          activation: oracleActivation,
          signal,
          settled: false,
          resolve: () => {
            entry.settled = true;
            resolve({ outcome: 'ok', data: { callId: id, input: callInput }, assessments: [], trust: null, correlationId: `g-${id}` });
          },
          reject: () => {
            entry.settled = true;
            reject(new Error(`err-${id}`));
          },
        };
        calls.push(entry);
      });

      function Probe({ input, refreshEpoch, isEnabled, isProtected }: { input: 'A' | 'B'; refreshEpoch: number; isEnabled: boolean; isProtected: boolean }) {
        const engine = useQueryEngine();
        const query = usePlatformQuery<Payload>(signal => run(signal, input, isProtected), {
          pageInputs: input,
          identity: 'session',
          enabled: isEnabled,
          refreshEpoch,
          freshOnActivation: isProtected,
        });
        useLayoutEffect(() => {
          client = engine.client;
          current = query;
          const data = query.response?.data;
          if (data) {
            if (data.input !== input) {
              commitViolations.push(`shown data from input ${data.input} (call#${data.callId}) while current input is ${input}`);
            }
            if (isProtected && data.callId <= activeRenderProps.minProtectedCallId) {
              commitViolations.push(`protected mode showed old call#${data.callId} <= cutoff ${activeRenderProps.minProtectedCallId}`);
            }
            if (isProtected && !isEnabled) {
              commitViolations.push(`protected mode showed data call#${data.callId} while disabled`);
            }
          }
          if (isProtected && query.previousResult !== undefined) {
            commitViolations.push('protected mode exposed previousResult');
          }
        });
        return null;
      }

      const fail = (reason: string): never => {
        throw new Error(`Generated sequence failed (seed=0x${SEED.toString(16)}, seq=${seqIndex}): ${reason}\nSteps:\n${steps.map((s, i) => `  ${i + 1}. ${s}`).join('\n')}`);
      };

      const renderCurrent = () => {
        activeRenderProps = { filter, freshOnActivation, enabled, minProtectedCallId };
        return tree(adapter, <Probe input={filter} refreshEpoch={epoch} isEnabled={enabled} isProtected={freshOnActivation} />);
      };

      const recordRetainedCancel = () => {
        if (!current.cancel) return;
        if (retainedCancels.some(item => item.fn === current.cancel)) return;
        retainedCancels.push({
          fn: current.cancel,
          input: filter,
          mode: freshOnActivation,
          activation: oracleActivation,
          label: `cancel(in=${filter},mode=${freshOnActivation ? 'P' : 'D'},act=${oracleActivation})`,
        });
      };

      const hasInFlightCurrentProtected = () =>
        freshOnActivation && enabled && !oracleCancelled &&
        calls.some(c => !c.settled && !c.signal.aborted && c.mode && c.activation === oracleActivation);

      const replaceActivation = () => {
        oracleActivation += 1;
        oracleQueued = false;
        oracleCancelled = false;
        minProtectedCallId = calls.length;
      };

      steps.push(`mount(in=${filter},mode=${freshOnActivation ? 'P' : 'D'},enabled=${enabled})`);
      const view = render(renderCurrent());
      await flush();
      recordRetainedCancel();
      const retainedRefetch = current.refetch;

      try {
        for (let step = 0; step < STEPS_PER_SEQUENCE; step++) {
          const callsBefore = calls.length;
          const roll = nextInt(100);
          let stepStartedDemand = false;
          let knownCrossInputResume = false;

          if (roll < 14) {
            // Input change
            filter = filter === 'A' ? 'B' : 'A';
            replaceActivation();
            stepStartedDemand = true;
            steps.push(`input(${filter})`);
            view.rerender(renderCurrent());
            await flush();
          } else if (roll < 28) {
            // Mode switch
            const prevMode = freshOnActivation;
            const wasCancelled = enabled && oracleCancelled;
            freshOnActivation = !freshOnActivation;
            if (prevMode && wasCancelled) leftCancelledProtectedFor = filter;
            if (!prevMode && wasCancelled) leftCancelledDefaultFor = filter;
            if (!prevMode && freshOnActivation && enabled && leftCancelledProtectedFor === filter) {
              protectedCancelRoundTripHits += 1;
              leftCancelledProtectedFor = null;
            }
            if (prevMode && !freshOnActivation && enabled && leftCancelledDefaultFor === filter) {
              defaultCancelRoundTripHits += 1;
              leftCancelledDefaultFor = null;
            }
            replaceActivation();
            stepStartedDemand = true;
            steps.push(`mode(${freshOnActivation ? 'P' : 'D'})`);
            view.rerender(renderCurrent());
            await flush();
          } else if (roll < 39) {
            // Epoch bump
            epoch += 1;
            if (enabled) {
              stepStartedDemand = true;
              if (freshOnActivation) {
                if (hasInFlightCurrentProtected()) {
                  oracleQueued = true;
                  minProtectedCallId = calls.length;
                } else {
                  replaceActivation();
                }
              } else {
                oracleCancelled = false;
              }
            }
            steps.push(`epoch(${epoch})`);
            view.rerender(renderCurrent());
            await flush();
          } else if (roll < 49) {
            // Gate toggle
            const wasEnabled = enabled;
            enabled = !enabled;
            if (enabled && !wasEnabled) {
              replaceActivation();
              stepStartedDemand = true;
            } else {
              oracleCancelled = false;
              oracleQueued = false;
            }
            steps.push(`gate(${enabled ? 'open' : 'close'})`);
            view.rerender(renderCurrent());
            await flush();
          } else if (roll < 61) {
            // Refetch (mix current and retained refetch references)
            const useRetained = nextInt(2) === 0;
            if (enabled) {
              stepStartedDemand = true;
              if (freshOnActivation) {
                if (hasInFlightCurrentProtected()) {
                  oracleQueued = true;
                  minProtectedCallId = calls.length;
                } else {
                  replaceActivation();
                }
              } else {
                oracleCancelled = false;
              }
            }
            steps.push(useRetained ? 'refetch(retained)' : 'refetch()');
            act(() => { (useRetained ? retainedRefetch : current.refetch)(); });
            await flush();
          } else if (roll < 74) {
            // Current cancel (if available)
            if (current.cancel) {
              oracleCancelled = true;
              oracleQueued = false;
              steps.push(`cancelCurrent(in=${filter},mode=${freshOnActivation ? 'P' : 'D'},act=${oracleActivation})`);
              act(() => { current.cancel?.(); });
              await flush();
            } else {
              steps.push('cancelCurrent(unavailable)');
            }
          } else if (roll < 86 && retainedCancels.length > 0) {
            // Late cancel (prefer cross-input default when currently cancelled in default mode to exercise the known path)
            const crossInputDefault = !freshOnActivation && enabled && oracleCancelled
              ? retainedCancels.find(c => !c.mode && c.input !== filter)
              : undefined;
            const staleProtected = freshOnActivation
              ? retainedCancels.find(c => c.mode && c.activation !== oracleActivation)
              : undefined;
            const chosen = crossInputDefault ?? (nextInt(2) === 0 && staleProtected ? staleProtected : retainedCancels[nextInt(retainedCancels.length)]!);
            steps.push(`cancelLate(${chosen.label})`);

            // Explicit handling of the existing default-mode cross-input late cancel behaviour:
            // default `pause` writes `setCancelledKey(hash)` without identity guarding, so a retained
            // callback from another input overwrites the current default cancelled mark and resumes the read.
            if (!freshOnActivation && enabled && oracleCancelled && !chosen.mode && chosen.input !== filter) {
              knownCrossInputResume = true;
              knownDefaultCrossInputHits += 1;
              oracleCancelled = false;
            } else if (!freshOnActivation && enabled && !chosen.mode && chosen.input === filter) {
              oracleCancelled = true;
            } else if (freshOnActivation && enabled && chosen.mode && chosen.activation === oracleActivation) {
              oracleCancelled = true;
              oracleQueued = false;
            }

            act(() => { chosen.fn(); });
            await flush();

            if (knownCrossInputResume) {
              // Explicitly assert the existing default-mode behaviour rather than skipping it.
              if (current.cancelled !== undefined) {
                fail(`expected default cross-input late cancel to clear cancelled, got cancelled=${String(current.cancelled)}`);
              }
            }
          } else {
            // Resolve or reject an unsettled call (including late and out-of-order calls)
            const unsettled = calls.filter(c => !c.settled);
            if (unsettled.length > 0) {
              const chosen = unsettled[nextInt(unsettled.length)]!;
              const doReject = nextInt(5) === 0;
              steps.push(`${doReject ? 'reject' : 'resolve'}(call#${chosen.id},in=${chosen.input},mode=${chosen.mode ? 'P' : 'D'},aborted=${chosen.signal.aborted})`);
              const wasActiveInFlight = freshOnActivation && enabled && !oracleCancelled && chosen.mode && chosen.activation === oracleActivation && !chosen.signal.aborted;
              if (doReject) chosen.reject();
              else chosen.resolve();
              if (!chosen.mode && !chosen.signal.aborted && !doReject) defaultCachedInputs.add(chosen.input);
              await flush();
              // If the resolved call was the active protected read with a queued follow-up, the queue drains into a new activation.
              if (wasActiveInFlight && oracleQueued) {
                oracleActivation += 1;
                oracleQueued = false;
              }
            } else {
              steps.push('settle(none)');
            }
          }

          recordRetainedCancel();

          if (commitViolations.length > 0) {
            fail(commitViolations[0]!);
          }

          // Invariant 2 check on every step: while cancelled and no new demand (and not the explicit known default path),
          // no new adapter call may start and the cancelled state must persist.
          if (enabled && oracleCancelled && !stepStartedDemand && !knownCrossInputResume) {
            if (calls.length !== callsBefore) {
              fail(`cancelled read started adapter call#${calls.length} without new demand (was ${callsBefore})`);
            }
            if (current.cancelled !== true) {
              fail(`expected cancelled=true while cancelled without new demand, got status=${current.status} cancelled=${String(current.cancelled)}`);
            }
          }

          // Check that an expired cancellation never resurrects when uncancelled.
          if (enabled && !oracleCancelled && current.cancelled === true) {
            fail(`unexpected cancelled=true when oracle expects active/uncancelled (mode=${freshOnActivation ? 'P' : 'D'})`);
          }
        }

        // End-of-sequence checks.
        if (enabled && oracleCancelled) {
          cancelStabilityChecks += 1;
          // Invariant 2: draining remaining late responses while cancelled must start nothing.
          const countBeforeDrain = calls.length;
          for (const pending of calls.filter(c => !c.settled)) {
            steps.push(`drainCancelled(call#${pending.id})`);
            pending.resolve();
            await flush();
          }
          if (calls.length !== countBeforeDrain) {
            fail(`cancelled read started call after draining pending calls (${countBeforeDrain} -> ${calls.length})`);
          }
          if (current.cancelled !== true) {
            fail(`cancelled state lost after draining pending calls`);
          }
        } else if (enabled && !oracleCancelled) {
          livenessChecks += 1;
          // Invariant 1: while ready, online and uncancelled, resolving all pending calls (including any queued follow-up)
          // must never leave the hook stuck in `loading`, and must show an answer for the current inputs.
          for (let round = 0; round < 6; round++) {
            const pending = calls.filter(c => !c.settled);
            if (pending.length === 0) break;
            for (const item of pending) {
              steps.push(`drain(call#${item.id})`);
              item.resolve();
            }
            await flush();
          }
          if (current.status === 'loading') {
            fail(`stuck in loading while ready, online and uncancelled (calls=${calls.length}, mode=${freshOnActivation ? 'P' : 'D'})`);
          }
          if (current.cancelled !== undefined) {
            fail(`unexpected cancelled=${String(current.cancelled)} after drain while uncancelled`);
          }
          const response = current.response;
          if (response === null) {
            fail(`response is null after drain while ready, online and uncancelled`);
            return;
          }
          if (response.data && response.data.input !== filter) {
            fail(`shown answer for ${response.data.input} instead of current input ${filter}`);
          }
        }

        if (commitViolations.length > 0) {
          fail(commitViolations[0]!);
        }

        // Invariant 4: unmount must leave no protected cache entry behind.
        view.unmount();
        await flush();
        const leftoverProtected = client.getQueryCache().findAll({ queryKey: ['platform'], predicate: q => q.queryKey.length > 6 });
        if (leftoverProtected.length > 0) {
          fail(`unmount left ${leftoverProtected.length} protected cache entries behind`);
        }
        // If default mode was never used in this sequence, zero platform entries may remain at all.
        if (defaultCachedInputs.size === 0 && !steps.some(s => s.includes('mode(D)') || s.includes('mode=D'))) {
          const leftoverAll = client.getQueryCache().findAll({ queryKey: ['platform'] });
          if (leftoverAll.length > 0) {
            fail(`unmount left ${leftoverAll.length} platform cache entries behind in protected-only sequence`);
          }
        }
      } finally {
        view.unmount();
      }
    }

    // Verify the generator exercised both mode-switch round-trip directions, liveness, cancel stability, and the default cross-input path.
    expect(protectedCancelRoundTripHits).toBeGreaterThan(0);
    expect(defaultCancelRoundTripHits).toBeGreaterThan(0);
    expect(livenessChecks).toBeGreaterThan(0);
    expect(cancelStabilityChecks).toBeGreaterThan(0);
    expect(knownDefaultCrossInputHits).toBeGreaterThan(0);
  });
});

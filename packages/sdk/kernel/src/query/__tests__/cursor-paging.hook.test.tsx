import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { onlineManager } from '@tanstack/react-query';
import { Suspense, use, useLayoutEffect, useState, useTransition, type ContextType } from 'react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineAction, defineEndpoint, emptyGlobal, groupId, spaceId, type ActionResponse, type ApiResponse, type MenuQuery, type PlatformAdapter } from '@ap/contracts';
import { I18nProvider } from '../../i18n';
import { PlatformProvider, useHostPlatform, useQueryEngine, useScopeValidationId } from '../../platform/platform';
import { useHierarchyRefreshSubscription, useScreenReadRetry } from '../../platform/hierarchy-refresh';
import { createRegistry } from '../../registry/registry';
import { memoryStorage, testAdapter, testSession, testSpace } from '../../testing';
import { LentPanelQueryContext } from '../lent-panel-context';
import { useMenuAction } from '../action';
import { useProtectedCursorList, type ProtectedCursorList } from '../cursor-paging';

type Page = { rows: string[]; nextCursor: string | null };
type Params = { filter: string; cursor?: string; otherCursor?: string };
type Stack = 'list' | 'other';
type List = ProtectedCursorList<Stack, Page>;
const endpoint = defineEndpoint<Params, Page>({
  id: 'fixture.protected', menuId: 'home', paramKeys: { filter: true, cursor: true, otherCursor: true }, permission: 'platform:view',
  requiresScope: false, context: {}, kinds: ['collection'], mergeTimeDomain: false,
});
const additionalEndpoint = 'fixture.additional';
const empty: Page = { rows: [], nextCursor: null };
const stacks = ['list'] as const;
const bothStacks = ['list', 'other'] as const;
const label = { ko: '홈', en: 'Home' };
const registry = createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('overview'), label, icon: House, space: spaceId('mars') }],
  menus: [{
    id: 'home', group: groupId('overview'), primary: true, label, description: { ko: '', en: '' },
    path: '/', icon: House, permission: 'platform:view', requiresScope: false,
    context: {
      time: 'unsupported', roomNames: 'unsupported', line: 'apply', prcGroup: 'unsupported', condition: 'unsupported',
      selection: 'unsupported', lot: 'unsupported', ppid: 'unsupported', recipe: 'unsupported', metric: 'unsupported',
    },
    pageType: 'overview', features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [],
  }],
});
const gateRegistry = createRegistry({
  spaces: registry.spaces,
  groups: registry.groups,
  menus: registry.menus.map(menu => ({
    ...menu,
    query: { mode: 'apply' },
    context: { ...menu.context, time: 'apply' },
    pageKeys: ['filter', 'drillModule', 'drillMotion'],
    contextResetKeys: ['drillModule', 'drillMotion'],
    pageConditions: { categories: [{ id: 'filter', label, required: true, kind: { type: 'search', key: 'filter' } }] },
    drill: { levels: [{ key: 'drillModule', label }, { key: 'drillMotion', label }] },
  })),
});

const ok = (row: string, nextCursor: string | null = null): ApiResponse<Page> =>
  ({ outcome: 'ok', data: { rows: [row], nextCursor }, assessments: [{ kind: 'collection', state: 'clear' }], trust: null, correlationId: 'ok' });
const forbidden: ApiResponse<Page> = { outcome: 'forbidden', data: null, assessments: [], trust: null, correlationId: 'trace-9' };
const invalid: ApiResponse<Page> = { outcome: 'error', data: null, assessments: [], trust: null, correlationId: 'invalid', message: 'cursor_invalid' };
const first = { filter: 'a' };
const second = { filter: 'a', cursor: 'c2' };
const appliedUrl = '/?v=1&from=2026-09-25T09:00:00&to=2026-09-26T00:00:00&filter=selected';

type Answer = (request: MenuQuery, call: number) => ApiResponse<Page> | Promise<ApiResponse<Page>>;

function holdAnswer<T = ApiResponse<Page>>() {
  let resolve!: (response: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

function Suspend({ until }: { until: Promise<void> }) {
  use(until);
  return null;
}

type ProbeInputs = {
  spec: typeof endpoint;
  roster: readonly Stack[];
  lent: ContextType<typeof LentPanelQueryContext>;
  watch: readonly string[];
};

function lentPanel(instanceId: string): NonNullable<ProbeInputs['lent']> {
  return {
    instanceId, context: emptyGlobal, signal: new AbortController().signal, current: () => true,
    source: {
      id: 'list', title: label, grain: 'row', menuId: 'home', permissions: ['platform:view'],
      queryInputs: {}, displayInputs: {}, outputs: [], endpoints: [endpoint], disabledReason: () => undefined,
    },
  };
}

function mount(answer: Answer, {
  spec = endpoint, roster = stacks, lent = null, selectedRegistry = registry, suspendPageOne,
  writeProbe, menuAction,
  validateScope = async () => ({ status: 'valid', grantedRooms: [] }),
}: Partial<Omit<ProbeInputs, 'watch'>> & {
  selectedRegistry?: typeof registry;
  suspendPageOne?: () => Promise<void> | undefined;
  validateScope?: PlatformAdapter['validateScope'];
  writeProbe?: React.ReactNode;
  menuAction?: PlatformAdapter['menuAction'];
} = {}) {
  const requests: MenuQuery[] = [];
  const commits: List[] = [];
  let session = testSession(['platform:view']);
  const subscribers = new Set<() => void>();
  const adapter = testAdapter({
    menuQuery: async request => {
      requests.push(request);
      return await answer(request, requests.length) as ApiResponse<never>;
    },
    session: () => session,
    subscribe: listener => { subscribers.add(listener); return () => { subscribers.delete(listener); }; },
    validateScope,
    ...(menuAction ? { menuAction } : {}),
  });
  let latest!: List;
  let retryFromControl!: () => void;
  let transition!: ReturnType<typeof useTransition>[1];
  let platform!: ReturnType<typeof useHostPlatform>;
  let queryClient!: ReturnType<typeof useQueryEngine>['client'];
  let validationId!: ReturnType<typeof useScopeValidationId>;
  let mountIdentity!: object;
  function Probe({ name, filter, spec, roster, watch }: ProbeInputs & { name: string; filter: string }) {
    const host = useHostPlatform();
    const { client } = useQueryEngine();
    const scopeValidationId = useScopeValidationId();
    const [identity] = useState(() => ({}));
    const [pending, startTransition] = useTransition();
    const list = useProtectedCursorList(spec, {
      stacks: roster, empty, alsoInvalidatedBy: watch, params: cursor => ({
        filter,
        ...(cursor.list === undefined ? {} : { cursor: cursor.list }),
        ...(cursor.other === undefined ? {} : { otherCursor: cursor.other }),
      }),
    });
    const manualRetry = useScreenReadRetry(list.retry);
    useLayoutEffect(() => {
      if (name === 'one') {
        latest = list;
        retryFromControl = manualRetry;
        transition = startTransition;
        platform = host;
        queryClient = client;
        validationId = scopeValidationId;
        mountIdentity = identity;
        commits.push(list);
      }
    });
    const value = list.status === 'answered' ? list.data.rows.join(',') : list.status;
    const until = list.page.list === 1 ? suspendPageOne?.() : undefined;
    return <p data-testid={name}>{value}{pending && <span>transition pending</span>}{until && <Suspend until={until} />}</p>;
  }

  let inputs: ProbeInputs = { spec, roster, lent, watch: [] };
  const tree = (filter: string, two: boolean) => (
    <I18nProvider>
      <PlatformProvider adapter={adapter} registry={selectedRegistry}>
        {writeProbe}
        <LentPanelQueryContext.Provider value={inputs.lent}>
          <Suspense><Probe name="one" filter={filter} {...inputs} /></Suspense>
          {two && <Probe name="two" filter={filter} {...inputs} />}
        </LentPanelQueryContext.Provider>
      </PlatformProvider>
    </I18nProvider>
  );
  const view = render(tree('a', false));
  const changeInputs = (changes: Partial<ProbeInputs>) => {
    inputs = { ...inputs, ...changes };
    view.rerender(tree('a', false));
  };
  return {
    commits,
    sent: () => requests.map(({ params }) => params),
    contexts: () => requests.map(({ context }) => context),
    endpoints: () => requests.map(({ endpoint }) => endpoint),
    list: () => latest,
    platform: () => platform,
    activeReadKeys: () => queryClient.getQueryCache().findAll({ queryKey: ['menu-isolated'], type: 'active' }).map(query => query.queryKey),
    validationId: () => validationId,
    mountIdentity: () => mountIdentity,
    show: (filter: string, two = false) => view.rerender(tree(filter, two)),
    changeInputs,
    changeSession: () => act(() => {
      session = { ...session };
      for (const notify of subscribers) notify();
    }),
    transition: (action: () => void) => act(async () => transition(action)),
    next: () => act(() => latest.next('list', 'c2')),
    manualRetry: () => act(() => retryFromControl()),
    bump: (id = inputs.spec.id) => act(() => platform.refreshEpochs.bump([id])),
    watch: (...ids: string[]) => changeInputs({ watch: ids }),
  };
}

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  window.history.replaceState(null, '', '/');
});
afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
  vi.unstubAllGlobals();
});

describe('protected cursor list requests', () => {
  it('G1/G4 discards a held denial after invalidation and rereads the current page', async () => {
    const held = holdAnswer();
    const f = mount((_request, call) => {
      if (call === 1) return ok('first', 'c2');
      if (call === 2) return held.promise;
      return ok('fresh second');
    });
    await screen.findByText('first');
    f.next();
    await waitFor(() => expect(f.sent()).toEqual([first, second]));
    f.bump();
    await screen.findByText('fresh second');
    await act(async () => held.resolve(forbidden));
    expect(f.list()).toMatchObject({ status: 'answered', page: { list: 2 } });
    expect(f.sent()).toEqual([first, second, second]);
  });

  it('G1/G4 does not replay an old watched page offline when endpoint membership returns', async () => {
    let row = 'initial';
    const f = mount(() => ok(row));
    await screen.findByText('initial');
    row = 'original page 2';
    f.next();
    await screen.findByText('original page 2');
    f.watch(additionalEndpoint);
    row = 'invalidated page 2';
    f.bump(additionalEndpoint);
    await screen.findByText('invalidated page 2');
    const reads = f.sent().length;

    act(() => onlineManager.setOnline(false));
    f.watch();
    expect(f.list()).toMatchObject({ status: 'loading', page: { list: 2 } });
    expect(f.sent()).toHaveLength(reads);

    row = 'reconnected page 2';
    act(() => onlineManager.setOnline(true));
    await screen.findByText('reconnected page 2');
    expect(f.sent().slice(reads)).toEqual([second]);
  });

  it('G1 does not replay page 1 when paging back offline', async () => {
    const f = mount((_request, call) => ok(call === 1 ? 'first' : 'second'));
    await screen.findByText('first');
    f.next();
    await screen.findByText('second');
    act(() => onlineManager.setOnline(false));
    act(() => f.list().prev('list'));
    expect(f.list()).toMatchObject({ status: 'loading', page: { list: 1 } });
    expect(f.sent()).toEqual([first, second]);
  });

  it('G3 accepts one navigation from two calls to the same captured next', async () => {
    const f = mount((_request, call) => ok(call === 1 ? 'first' : 'second'));
    await screen.findByText('first');
    const { next } = f.list();
    act(() => {
      next('list', 'c2');
      next('list', 'c2');
    });
    await screen.findByText('second');
    expect(f.list().page).toEqual({ list: 2 });
    expect(f.sent()).toEqual([first, second]);
  });

  it('clears a protected page when the read after a declared write refusal is denied', async () => {
    const change = defineAction<Record<string, never>, unknown>({
      id: 'fixture.change', menuId: 'home', inputKeys: {}, permission: 'platform:view',
      concurrency: 'none', requiresScope: false, invalidates: [endpoint], invalidatesOnRefusal: { outcomes: ['forbidden'] },
    });
    const refused: ActionResponse<unknown> = {
      outcome: 'forbidden', data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'write',
    };
    const menuAction = vi.fn(async () => refused);
    let run!: () => Promise<unknown>;
    function Writer() {
      const { run: write } = useMenuAction(change);
      useLayoutEffect(() => { run = () => write({}); }, [write]);
      return null;
    }
    const f = mount((_request, call) => call === 1 ? ok('protected row') : forbidden, { writeProbe: <Writer />, menuAction });
    expect(await screen.findByText('protected row')).toBeVisible();
    await act(async () => { await run(); });
    expect(await screen.findByText('denied')).toBeVisible();
    expect(screen.queryByText('protected row')).toBeNull();
    expect(f.list()).toMatchObject({ status: 'denied', response: forbidden });
  });

  it('D1/D2 retains the forbidden response and sends only the new first page on retry', async () => {
    window.history.replaceState(null, '', appliedUrl);
    const f = mount((_request, call) => {
      if (call === 1) return ok('first');
      if (call === 2) return forbidden;
      return ok('reopened');
    }, { selectedRegistry: gateRegistry });
    await screen.findByText('first');
    f.next();
    await screen.findByText('denied');
    expect(f.list()).toMatchObject({ status: 'denied', response: forbidden, page: { list: 2 } });
    f.bump();
    f.show('b');
    act(() => f.platform().setPage({ drillMotion: 'M2' }));
    expect(f.list()).toMatchObject({ status: 'loading', page: { list: 1 } });
    act(() => f.platform().setPage({ drillModule: 'M1' }));
    await act(async () => {});
    expect(f.list()).toMatchObject({ status: 'denied', response: forbidden, page: { list: 1 } });
    expect(f.sent()).toEqual([first, second]);
    act(() => f.list().retry());
    await screen.findByText('reopened');
    expect(f.sent()).toEqual([first, second, { filter: 'b' }]);
  });

  it('D1–D3 keeps a committed denial when a suspended prev transition resumes', async () => {
    const held = holdAnswer();
    let release!: () => void;
    const suspended = new Promise<void>(resolve => { release = resolve; });
    const suspendPageOne = vi.fn<() => Promise<void> | undefined>(() => undefined);
    const f = mount((_request, call) => {
      if (call === 3) return held.promise;
      return ok('answer ' + call);
    }, { suspendPageOne });
    await screen.findByText('answer 1');
    f.next();
    await screen.findByText('answer 2');
    f.bump();
    await waitFor(() => expect(f.sent()).toEqual([first, second, second]));

    suspendPageOne.mockClear();
    suspendPageOne.mockReturnValue(suspended);
    const { prev } = f.list();
    await f.transition(() => prev('list'));
    expect(suspendPageOne).toHaveBeenCalled();
    expect(f.list().page).toEqual({ list: 2 });
    expect(screen.getByText('transition pending')).toBeVisible();

    await act(async () => held.resolve(forbidden));
    await screen.findByText('denied');
    expect(f.list()).toMatchObject({ status: 'denied', page: { list: 2 } });
    expect(f.sent()).toEqual([first, second, second]);

    await act(async () => release());
    await waitFor(() => expect(screen.queryByText('transition pending')).toBeNull());
    expect(f.list()).toMatchObject({ status: 'denied', page: { list: 2 } });
    expect(f.sent()).toEqual([first, second, second]);

    act(() => f.list().retry());
    await screen.findByText('answer 4');
    expect(f.sent()).toEqual([first, second, second, second]);
  });

  it('C1 resets an invalid cursor without committing the error or an empty answer', async () => {
    const held = holdAnswer();
    const f = mount((_request, call) => {
      if (call === 1) return ok('first');
      if (call === 2) return held.promise;
      return ok('reset first');
    });
    await screen.findByText('first');
    f.next();
    await waitFor(() => expect(f.sent()).toEqual([first, second]));
    const waiting = f.commits.length;
    await act(async () => held.resolve(invalid));
    await screen.findByText('reset first');
    expect(f.list()).toMatchObject({ status: 'answered', cursorReset: true, page: { list: 1 } });
    expect(f.sent()).toEqual([first, second, first]);
    expect(f.commits.slice(waiting).map(frame => frame.page.list)).not.toContain(2);
    expect(f.commits.map(frame => frame.status)).not.toContain('error');
    expect(f.commits.filter(frame => frame.status === 'answered').every(frame => frame.data.rows.length > 0)).toBe(true);
  });

  it('B3 sends a changed filter only with its own cursors', async () => {
    const f = mount((_request, call) => ok(['first', 'second', 'new filter'][call - 1] ?? 'unexpected'));
    await screen.findByText('first');
    f.next();
    await screen.findByText('second');
    f.show('b');
    await screen.findByText('new filter');
    expect(f.list().page).toEqual({ list: 1 });
    expect(f.sent()).toEqual([first, second, { filter: 'b' }]);
  });

  it('B2/B3 resets on Scope changes both on page 2 and while denied', async () => {
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
    const spec = { ...endpoint, requiresScope: true, context: { line: 'apply' as const } };
    const f = mount((_request, call) => call === 4 ? forbidden : ok('answer ' + call), { spec });
    await screen.findByText('answer 1');
    f.next();
    await screen.findByText('answer 2');
    act(() => f.platform().setGlobal({ scopeId: 'XIA' }));
    await screen.findByText('answer 3');
    expect(f.list().page).toEqual({ list: 1 });
    f.next();
    await screen.findByText('denied');
    act(() => f.platform().setGlobal({ scopeId: 'MEM' }));
    await screen.findByText('answer 5');
    expect(f.list()).toMatchObject({ status: 'answered', page: { list: 1 } });
    expect(f.sent()).toEqual([first, second, first, second, first]);
    expect(f.contexts().map(({ scopeId }) => scopeId)).toEqual(['MEM', 'MEM', 'XIA', 'XIA', 'MEM']);
  });

  it('G1/B2/D2 uses the same-Scope validation ID only for read freshness', async () => {
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
    type Validation = Awaited<ReturnType<PlatformAdapter['validateScope']>>;
    const valid: Validation = { status: 'valid', grantedRooms: [] };
    let held = holdAnswer<Validation>();
    held.resolve(valid);
    const spec = { ...endpoint, requiresScope: true };
    const f = mount((_request, call) => call === 4 ? forbidden : ok('answer ' + call), {
      spec, validateScope: () => held.promise,
    });
    await screen.findByText('answer 1');
    f.next();
    await screen.findByText('answer 2');
    const validation = f.validationId();
    const [key = []] = f.activeReadKeys();
    expect(validation).not.toBeNull();
    expect(key).toContain(validation);

    held = holdAnswer<Validation>();
    await act(async () => f.platform().retryScope());
    expect(f.list()).toMatchObject({ status: 'loading', page: { list: 2 } });
    expect(f.sent()).toEqual([first, second]);
    await act(async () => held.resolve(valid));
    await screen.findByText('answer 3');
    const nextValidation = f.validationId();
    expect(nextValidation).not.toBeNull();
    expect(nextValidation).not.toBe(validation);
    expect(f.activeReadKeys()).toEqual([key.map(part => part === validation ? nextValidation : part)]);
    expect(f.list().page).toEqual({ list: 2 });
    expect(f.sent()).toEqual([first, second, second]);

    f.bump();
    await screen.findByText('denied');
    held = holdAnswer<Validation>();
    await act(async () => f.platform().retryScope());
    expect(f.list()).toMatchObject({ status: 'loading', page: { list: 2 } });
    await act(async () => held.resolve(valid));
    await screen.findByText('denied');
    expect(f.list()).toMatchObject({ response: forbidden, page: { list: 2 } });
    expect(f.sent()).toEqual([first, second, second, second]);
  });

  const alternate = { ...endpoint, id: 'fixture.alternate' };
  it.each([
    { boundary: 'session generation', change: (f: ReturnType<typeof mount>) => f.changeSession() },
    { boundary: 'endpoint ID', change: (f: ReturnType<typeof mount>) => f.changeInputs({ spec: alternate }) },
    { boundary: 'lent instance ID', setup: { lent: lentPanel('panel-a') },
      change: (f: ReturnType<typeof mount>) => f.changeInputs({ lent: lentPanel('panel-b') }) },
    { boundary: 'stack roster', setup: { roster: bothStacks },
      change: (f: ReturnType<typeof mount>) => f.changeInputs({ roster: stacks }) },
    { boundary: 'applied Context', setup: { spec: { ...endpoint, context: { line: 'apply' as const } } },
      change: (f: ReturnType<typeof mount>) => act(() => f.platform().setGlobal({ lineNames: ['L2'] })) },
  ])('B2/B3 resets the mounted denied page on a change of $boundary', async ({ boundary, setup, change }) => {
    const f = mount((_request, call) => call === 2 ? forbidden : ok('answer ' + call), setup);
    await screen.findByText('answer 1');
    const instance = f.mountIdentity();
    f.next();
    await screen.findByText('denied');
    expect(f.list().page.list).toBe(2);
    act(() => f.list().prev('list'));
    expect(f.sent()).toEqual([first, second]);

    change(f);
    expect(f.mountIdentity()).toBe(instance);
    expect(f.list().page).toEqual({ list: 1 });
    await screen.findByText('answer 3');
    expect(f.sent()).toEqual([first, second, first]);
    expect(f.endpoints().at(-1)).toBe(boundary === 'endpoint ID' ? alternate.id : endpoint.id);
    if (boundary === 'applied Context') expect(f.contexts().at(-1)?.lineNames).toEqual(['L2']);
  });

  it('G4 rereads once on a watched bump, ignoring unrelated bumps and preserving current navigation', async () => {
    const f = mount((_request, call) => ok('answer ' + call));
    await screen.findByText('answer 1');
    f.next();
    await screen.findByText('answer 2');
    const { prev } = f.list();
    f.watch(additionalEndpoint);
    await waitFor(() => expect(f.sent()).toEqual([first, second, second]));
    await screen.findByText('answer 3');

    await act(async () => f.bump('fixture.unrelated'));
    expect(f.sent()).toEqual([first, second, second]);
    f.bump(additionalEndpoint);
    await waitFor(() => expect(f.sent()).toEqual([first, second, second, second]));
    await screen.findByText('answer 4');

    act(() => prev('list'));
    await waitFor(() => expect(f.sent()).toEqual([first, second, second, second, first]));
    await screen.findByText('answer 5');
  });

  it('C1 empties both populated stacks on an expired cursor', async () => {
    const f = mount((_request, call) => call === 3 ? invalid : ok('answer ' + call), { roster: bothStacks });
    await screen.findByText('answer 1');
    f.next();
    await screen.findByText('answer 2');
    const beforeExpiry = f.commits.length;
    act(() => f.list().next('other', 'other2'));
    await screen.findByText('answer 4');
    expect(f.list()).toMatchObject({
      status: 'answered', page: { list: 1, other: 1 }, cursor: { list: undefined, other: undefined }, cursorReset: true,
    });
    expect(f.sent()).toEqual([first, second, { ...second, otherCursor: 'other2' }, first]);
    expect(f.commits.slice(beforeExpiry).map(frame => frame.status)).not.toContain('error');
  });

  it.each([endpoint, { ...endpoint, menuId: 'other' }])('R1 withdraws the answer behind the screen gate ($menuId)', async spec => {
    window.history.replaceState(null, '', appliedUrl);
    const f = mount((_request, call) => ok('answer ' + call), { spec, selectedRegistry: gateRegistry });
    await screen.findByText('answer 1');
    act(() => f.platform().setPage({ drillMotion: 'M2' }));
    expect(f.list().status).toBe('loading');
    await act(async () => {});
    expect(f.sent()).toEqual([first]);
    act(() => f.platform().setPage({ drillModule: 'M1' }));
    await screen.findByText('answer 2');
    act(() => f.platform().setPage({ filter: null }));
    expect(f.list()).toMatchObject({ status: 'idle', missing: [expect.objectContaining({ key: 'filter' })] });
    await act(async () => {});
    expect(f.sent()).toEqual([first, first]);
  });

  it('G1 never shares a held answer between instances with identical inputs', async () => {
    const held = holdAnswer();
    const f = mount((_request, call) => call === 1 ? held.promise : ok('other answer'));
    await waitFor(() => expect(f.sent()).toEqual([first]));
    f.show('a', true);
    await act(async () => held.resolve(ok('first answer')));
    await screen.findByText('other answer');
    expect(screen.getByTestId('one').textContent).toBe('first answer');
    expect(screen.getByTestId('two').textContent).toBe('other answer');
    expect(f.sent()).toEqual([first, first]);
  });
});


it('publishes only the accepted cursor refusal and the explicit cursor retry', async () => {
  const treeRegistry = createRegistry({
    spaces: registry.spaces, groups: registry.groups,
    menus: registry.menus.map(menu => menu.module !== undefined ? menu : {
      ...menu, navTree: { label, Source: () => null },
    }),
  });
  const refresh = vi.fn();
  function Subscribe() {
    const subscribe = useHierarchyRefreshSubscription();
    useLayoutEffect(() => subscribe(refresh), [subscribe]);
    return null;
  }
  const f = mount((_request, call) => call === 3 ? forbidden : ok('visible', 'c2'),
    { selectedRegistry: treeRegistry, writeProbe: <Subscribe /> });
  await screen.findByText('visible');
  act(() => f.list().retry());
  await waitFor(() => expect(f.sent()).toHaveLength(2));
  await screen.findByText('visible');
  expect(refresh).not.toHaveBeenCalled();
  f.next();
  await screen.findByText('denied');
  expect(refresh.mock.calls).toEqual([[{ reason: 'screen-refusal', menuId: 'home' }]]);
  f.show('b');
  f.bump();
  expect(f.sent()).toHaveLength(3);
  expect(refresh).toHaveBeenCalledTimes(1);
  f.manualRetry();
  expect(refresh.mock.calls.at(-1)).toEqual([{ reason: 'screen-refresh', menuId: 'home' }]);
  await screen.findByText('visible');
  expect(f.sent()).toHaveLength(4);
  expect(refresh).toHaveBeenCalledTimes(2);
});

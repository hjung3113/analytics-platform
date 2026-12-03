import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { onlineManager } from '@tanstack/react-query';
import { useLayoutEffect } from 'react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineEndpoint, groupId, spaceId, type ApiResponse, type MenuQuery } from '@ap/contracts';
import { I18nProvider } from '../../i18n';
import { PlatformProvider, useHostPlatform } from '../../platform/platform';
import { createRegistry } from '../../registry/registry';
import { memoryStorage, testAdapter, testSession, testSpace } from '../../testing';
import { useProtectedCursorList, type ProtectedCursorList } from '../cursor-paging';

type Page = { rows: string[]; nextCursor: string | null };
type Params = { filter: string; cursor?: string };
type List = ProtectedCursorList<'list', Page>;
const endpoint = defineEndpoint<Params, Page>({
  id: 'fixture.protected', menuId: 'home', paramKeys: { filter: true, cursor: true }, permission: 'platform:view',
  requiresScope: false, context: {}, kinds: ['collection'], mergeTimeDomain: false,
});
const empty: Page = { rows: [], nextCursor: null };
const stacks = ['list'] as const;
const label = { ko: '홈', en: 'Home' };
const registry = createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('overview'), label, icon: House, space: spaceId('mars') }],
  menus: [{
    id: 'home', group: groupId('overview'), primary: true, label, description: { ko: '', en: '' },
    path: '/', icon: House, permission: 'platform:view', requiresScope: false,
    context: {
      time: 'unsupported', roomNames: 'unsupported', line: 'unsupported', prcGroup: 'unsupported', condition: 'unsupported',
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

function holdAnswer() {
  let resolve!: (response: ApiResponse<Page>) => void;
  const promise = new Promise<ApiResponse<Page>>(done => { resolve = done; });
  return { promise, resolve };
}

function mount(answer: Answer, { spec = endpoint, selectedRegistry = registry } = {}) {
  const requests: MenuQuery[] = [];
  const commits: List[] = [];
  const session = testSession(['platform:view']);
  const adapter = testAdapter({
    menuQuery: async request => {
      requests.push(request);
      return await answer(request, requests.length) as ApiResponse<never>;
    },
    session: () => session,
    validateScope: async () => ({ status: 'valid', grantedRooms: [] }),
  });
  let latest!: List;
  let platform!: ReturnType<typeof useHostPlatform>;
  function Probe({ name, filter }: { name: string; filter: string }) {
    const host = useHostPlatform();
    const list = useProtectedCursorList(spec, {
      stacks, empty, params: cursor => ({ filter, ...(cursor.list === undefined ? {} : { cursor: cursor.list }) }),
    });
    useLayoutEffect(() => {
      if (name === 'one') {
        latest = list;
        platform = host;
        commits.push(list);
      }
    });
    const value = list.status === 'answered' ? list.data.rows.join(',') : list.status;
    return <p data-testid={name}>{value}</p>;
  }

  const tree = (filter: string, two: boolean) => (
    <I18nProvider>
      <PlatformProvider adapter={adapter} registry={selectedRegistry}>
        <Probe name="one" filter={filter} />
        {two && <Probe name="two" filter={filter} />}
      </PlatformProvider>
    </I18nProvider>
  );
  const view = render(tree('a', false));
  return {
    commits,
    sent: () => requests.map(({ params }) => params),
    contexts: () => requests.map(({ context }) => context),
    list: () => latest,
    platform: () => platform,
    show: (filter: string, two = false) => view.rerender(tree(filter, two)),
    next: () => act(() => latest.next('list', 'c2')),
    bump: () => act(() => platform.refreshEpochs.bump([spec.id])),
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

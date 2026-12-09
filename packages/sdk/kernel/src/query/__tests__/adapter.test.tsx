import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../i18n';
import { PlatformProvider, useHostPlatform, useRecentVisits, useToastList } from '../../platform/platform';
import { useAdapterRequest, useEntityQuery, usePlatformQuery } from '../query';
import { createRegistry } from '../../registry/registry';
import { memoryStorage, noContext, testAdapter, testSession, testSpace, testScreen } from '../../testing';
import { House } from 'lucide-react';
import { groupId, spaceId, type ApiResponse, type PlatformAdapter, type SelectionEvaluation, type Session } from '@ap/contracts';

const registry = createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [{ id: 'home', group: groupId('overview'), primary: true, label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' }, path: '/', icon: House, component: testScreen, permission: 'platform:view', requiresScope: false, context: noContext, pageType: 'overview', features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [] }],
});

/** Fixture adapter: no mock server, so these tests pin the kernel side of the port (platform-packages.md §4). */
function fixture(getEntity?: PlatformAdapter['getEntity']) {
  const make = (id: string): Session => testSession(['platform:view'], { user: { id, name: id, title: { ko: id, en: id } } });
  const sessions = { a: make('user-a'), b: make('user-b') };
  let current: Session = sessions.a;
  const listeners = new Set<() => void>();
  const adapter = testAdapter({
    session: () => current,
    getEntity: getEntity ?? (async () => ({ outcome: 'empty', data: null, assessments: [], trust: null, correlationId: 'fixture' })),
    subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
  });
  return {
    adapter,
    switchTo: (key: keyof typeof sessions) => { current = sessions[key]; listeners.forEach(l => l()); },
    serverChanged: () => listeners.forEach(l => l()),
  };
}

let calls = 0;
function Probe() {
  const { user } = useHostPlatform();
  const query = usePlatformQuery<string>(async () => {
    calls++;
    const response: ApiResponse<string> = { outcome: 'ok', data: `${user.id}#${calls}`, assessments: [], trust: null, correlationId: 'c' };
    return response;
  });
  return <p data-testid="probe">{query.status}:{query.response?.data ?? '-'}</p>;
}

function mount(adapter: PlatformAdapter) {
  return render(<I18nProvider><PlatformProvider equipmentAxes={equipmentAxes} adapter={adapter} registry={registry}><Probe /></PlatformProvider></I18nProvider>);
}

// Node's own (file-less) localStorage shadows jsdom's here, so give each test an in-memory store.
beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
});
afterEach(() => { cleanup(); calls = 0; vi.unstubAllGlobals(); });

describe('PlatformAdapter subscribe → query invalidation', () => {
  it('hides the previous result in the same render a server-side change is announced', async () => {
    const f = fixture();
    mount(f.adapter);
    expect(await screen.findByText('done:user-a#1')).toBeTruthy();
    act(() => f.serverChanged());
    expect(screen.getByTestId('probe').textContent).toBe('loading:-');
    expect(await screen.findByText('done:user-a#2')).toBeTruthy();
  });

  it('hides the previous user\'s result immediately on a session switch', async () => {
    const f = fixture();
    mount(f.adapter);
    expect(await screen.findByText('done:user-a#1')).toBeTruthy();
    act(() => f.switchTo('b'));
    expect(screen.getByTestId('probe').textContent).toBe('loading:-');
    expect(await screen.findByText('done:user-b#2')).toBeTruthy();
  });
});

describe('per-user kernel state', () => {
  it('swaps favorites with the session', async () => {
    localStorage.setItem('platform:favorites:user-a', JSON.stringify(['m-a']));
    localStorage.setItem('platform:favorites:user-b', JSON.stringify(['m-b']));
    const f = fixture();
    function Favs() { return <p data-testid="favs">{useHostPlatform().favorites.join(',')}</p>; }
    render(<I18nProvider><PlatformProvider equipmentAxes={equipmentAxes} adapter={f.adapter} registry={registry}><Favs /></PlatformProvider></I18nProvider>);
    expect(screen.getByTestId('favs').textContent).toBe('m-a');
    act(() => f.switchTo('b'));
    expect(screen.getByTestId('favs').textContent).toBe('m-b');
  });

  it('falls back from corrupted stored favorites, recents and scope instead of throwing', async () => {
    localStorage.setItem('platform:favorites:user-a', JSON.stringify({ not: 'a list' }));
    localStorage.setItem('platform:recent:user-a', JSON.stringify(42));
    localStorage.setItem('platform:lastScope:user-a', JSON.stringify(7));
    localStorage.setItem('platform:favorites:user-b', JSON.stringify(['m-b', 3, null]));
    localStorage.setItem('platform:recent:user-b', JSON.stringify([
      { menuId: 'm-b', url: '/b', at: 1 }, { menuId: 5, url: '/x', at: 2 }, { menuId: 'm-c', url: 'https://evil.example/', at: 3 }, 'junk',
    ]));
    const f = fixture();
    let platform: ReturnType<typeof useHostPlatform> | null = null;
    let visits: ReturnType<typeof useRecentVisits> = [];
    // The probe only captures state, so a throw can come from the kernel alone.
    function State() { platform = useHostPlatform(); visits = useRecentVisits(); return null; }
    const state = () => ({ favorites: platform!.favorites, recent: visits.map(r => `${r.menuId}@${r.url}`), lastScope: platform!.lastScope });
    render(<I18nProvider><PlatformProvider equipmentAxes={equipmentAxes} adapter={f.adapter} registry={registry}><State /></PlatformProvider></I18nProvider>);
    // The home route records a visit on mount: it must start from an empty list, not the stored number.
    expect(state()).toEqual({ favorites: [], recent: ['home@/mars/home'], lastScope: null });
    act(() => platform!.toggleFavorite('home'));
    expect(state().favorites).toEqual(['home']);
    // Per entry: valid entries survive, malformed ones and an off-app URL are dropped; the visit to home still records.
    act(() => f.switchTo('b'));
    expect(state()).toEqual({ favorites: ['m-b'], recent: ['home@/mars/home', 'm-b@/b'], lastScope: null });
  });
});

describe('adapter shape', () => {
  it('works with a class-based adapter whose methods use `this`', async () => {
    class ServerAdapter implements PlatformAdapter {
      private listeners = new Set<() => void>();
      private current: Session = { user: { id: 'cls', name: 'cls', title: { ko: 'c', en: 'c' }, permissions: ['platform:view'] }, scopes: [] };
      session() { return this.current; }
      async validateScope() { return { status: 'valid' as const, grantedRooms: [] }; }
      publishedMetrics() { return []; }
      defaultRangeTo() { return '2026-09-26T09:00:00'; }
      async listAxisOptions() { return { items: [], nextCursor: null }; }
      async searchEquipment() { return { items: [], nextCursor: null }; }
      async resolveSelection() { return { items: [] }; }
      async contextOptions() { return { stgroup: [], team: [], makerModel: [] }; }
      async evaluateSelection() { return { inCondition: [], outOfCondition: [] }; }
      async getEntity() { return { outcome: 'empty' as const, data: null, assessments: [], trust: null, correlationId: 'cls' }; }
      async menuQuery() { return { outcome: 'forbidden' as const, data: null, assessments: [], trust: null, correlationId: 'cls' }; }
      async menuAction() { return { outcome: 'error' as const, data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'cls' }; }
      async auditTrail() { return { outcome: 'forbidden' as const, data: null, assessments: [], trust: null, correlationId: 'cls' }; }
      async entityAudit() { return { outcome: 'forbidden' as const, data: null, assessments: [], trust: null, correlationId: 'cls' }; }
      async accessDirectory() { return { outcome: 'forbidden' as const, data: null, assessments: [], trust: null, correlationId: 'cls' }; }
      async recordUsage() { return { accepted: 0 }; }
      async listAnnotations() { return { outcome: 'empty' as const, data: null, assessments: [], trust: null, correlationId: 'cls' }; }
      async saveAnnotation() { return { outcome: 'forbidden' as const, data: null, assessments: [], trust: null, correlationId: 'cls' }; }
      async deleteAnnotation() { return { outcome: 'forbidden' as const, data: null, assessments: [], trust: null, correlationId: 'cls' }; }
      async reportClientError() { return { accepted: true }; }
      async usageSummary() { return { outcome: 'forbidden' as const, data: null, assessments: [], trust: null, correlationId: 'cls' }; }
      async usageNextScreens() { return { outcome: 'forbidden' as const, data: null, assessments: [], trust: null, correlationId: 'cls' }; }
      async readPreferences() { return { outcome: 'forbidden' as const, data: null, assessments: [], trust: null, correlationId: 'cls' }; }
      async patchPreferences() { return { outcome: 'forbidden' as const, data: null, assessments: [], trust: null, correlationId: 'cls' }; }
      async importPreferences() { return { outcome: 'forbidden' as const, data: null, assessments: [], trust: null, correlationId: 'cls' }; }
      async lookupPeople() { return []; }
      async listNotices() { return { outcome: 'forbidden' as const, data: null, assessments: [], trust: null, correlationId: 'cls' }; }
      async saveNotice() { return { outcome: 'error' as const, data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'cls' }; }
      async deleteNotice() { return { outcome: 'error' as const, data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'cls' }; }
      async restoreNotice() { return { outcome: 'error' as const, data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'cls' }; }
      subscribe(listener: () => void) { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
    }
    mount(new ServerAdapter());
    expect(await screen.findByText('done:cls#1')).toBeTruthy();
  });
});

describe('useAdapterRequest', () => {
  it('hides the previous data as soon as its key changes', async () => {
    const f = fixture();
    let setKey: (k: string) => void = () => {};
    function Req() {
      const [key, set] = useState('a');
      setKey = set;
      const r = useAdapterRequest(async () => `data-${key}`, key);
      return <p data-testid="req">{r.status}:{r.data ?? '-'}</p>;
    }
    render(<I18nProvider><PlatformProvider equipmentAxes={equipmentAxes} adapter={f.adapter} registry={registry}><Req /></PlatformProvider></I18nProvider>);
    expect(await screen.findByText('done:data-a')).toBeTruthy();
    act(() => setKey('b'));
    expect(screen.getByTestId('req').textContent).toBe('loading:-');
    expect(await screen.findByText('done:data-b')).toBeTruthy();
    act(() => f.serverChanged());
    expect(screen.getByTestId('req').textContent).toBe('loading:-');
  });
});

describe('useAdapterRequest error', () => {
  it('reports errors and retries on demand', async () => {
    const f = fixture();
    let fail = true;
    function Req() {
      const r = useAdapterRequest(async () => { if (fail) throw new Error('down'); return 'ok'; }, 'k');
      return <button type="button" data-testid="r" onClick={r.retry}>{r.status}:{r.data ?? '-'}</button>;
    }
    render(<I18nProvider><PlatformProvider equipmentAxes={equipmentAxes} adapter={f.adapter} registry={registry}><Req /></PlatformProvider></I18nProvider>);
    expect(await screen.findByText('error:-')).toBeTruthy();
    fail = false;
    act(() => screen.getByTestId('r').click());
    expect(await screen.findByText('done:ok')).toBeTruthy();
  });
});

describe('useEntityQuery (session identity)', () => {
  /** Row probe: a global period change (button) must not refetch; ref/revision changes must. */
  function RowProbe(props: { id: string }) {
    const { setGlobal } = useHostPlatform();
    const query = useEntityQuery<string>({ type: 'device', id: props.id, scopeId: null }, 'header');
    return (
      <button type="button" data-testid="ent" onClick={() => setGlobal({ from: '2026-09-25T09:00:00', to: '2026-09-26T09:00:00' })}>
        {query.status}:{query.response?.data ?? '-'}
      </button>
    );
  }

  function RowSwitch(props: { onId: (set: (id: string) => void) => void }) {
    const [id, setId] = useState('d-1');
    props.onId(setId);
    return <RowProbe id={id} />;
  }

  it('returns ok and a global period change neither refetches nor hides the row', async () => {
    let calls = 0;
    const f = fixture(async ref => {
      calls++;
      return { outcome: 'ok', data: `row-${ref.id}`, assessments: [], trust: null, correlationId: 'e' };
    });
    render(<I18nProvider><PlatformProvider equipmentAxes={equipmentAxes} adapter={f.adapter} registry={registry}><RowProbe id="d-1" /></PlatformProvider></I18nProvider>);
    expect(await screen.findByText('done:row-d-1')).toBeTruthy();
    expect(calls).toBe(1);
    act(() => screen.getByTestId('ent').click());
    expect(screen.getByTestId('ent').textContent).toBe('done:row-d-1');
    await act(async () => {}); // a stray refetch would surface here
    expect(calls).toBe(1);
  });

  it('hides the row immediately when ref.id changes, then shows the new id', async () => {
    let calls = 0;
    const f = fixture(async ref => {
      calls++;
      return { outcome: 'ok', data: `row-${ref.id}`, assessments: [], trust: null, correlationId: 'e' };
    });
    let setId: (id: string) => void = () => {};
    render(<I18nProvider><PlatformProvider equipmentAxes={equipmentAxes} adapter={f.adapter} registry={registry}><RowSwitch onId={set => { setId = set; }} /></PlatformProvider></I18nProvider>);
    expect(await screen.findByText('done:row-d-1')).toBeTruthy();
    act(() => setId('d-2'));
    expect(screen.getByTestId('ent').textContent).toBe('loading:-');
    expect(await screen.findByText('done:row-d-2')).toBeTruthy();
    expect(calls).toBe(2);
  });

  it('hides the row immediately when the server announces a change', async () => {
    let calls = 0;
    const f = fixture(async ref => {
      calls++;
      return { outcome: 'ok', data: `row-${ref.id}`, assessments: [], trust: null, correlationId: 'e' };
    });
    render(<I18nProvider><PlatformProvider equipmentAxes={equipmentAxes} adapter={f.adapter} registry={registry}><RowProbe id="d-1" /></PlatformProvider></I18nProvider>);
    expect(await screen.findByText('done:row-d-1')).toBeTruthy();
    act(() => f.serverChanged());
    expect(screen.getByTestId('ent').textContent).toBe('loading:-');
    expect(await screen.findByText('done:row-d-1')).toBeTruthy();
    expect(calls).toBe(2);
  });
});

describe('setGlobal drops contextResetKeys in the same navigation (06 §6.4)', () => {
  const stateful = createRegistry({
    spaces: [testSpace()],
    groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
    menus: [{ id: 'home', group: groupId('overview'), primary: true, label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' }, path: '/', icon: House, component: testScreen, permission: 'platform:view', requiresScope: false, context: noContext, pageType: 'overview', features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: ['sort', 'page', 'bucket'], contextResetKeys: ['page', 'bucket'] }],
  });

  function UrlProbe() {
    const { global, pageParam, setGlobal, navigate } = useHostPlatform();
    return <div>
      <button type="button" data-testid="switch" onClick={() => setGlobal({ scopeId: 'FDRY' })}>switch</button>
      <button type="button" data-testid="noop" onClick={() => setGlobal({ scopeId: 'MEM' })}>noop</button>
      <button type="button" data-testid="deep" onClick={() => navigate('/?v=1&scopeId=MEM&page=3&bucket=b9')}>deep</button>
      <p data-testid="url">{window.location.search}</p>
      <p data-testid="page">{pageParam('page') ?? '-'}</p>
      <p data-testid="bucket">{pageParam('bucket') ?? '-'}</p>
      <p data-testid="sort">{pageParam('sort') ?? '-'}</p>
    </div>;
  }

  const mountStateful = () => render(
    <I18nProvider><PlatformProvider equipmentAxes={equipmentAxes} adapter={fixture().adapter} registry={stateful}><UrlProbe /></PlatformProvider></I18nProvider>,
  );

  it('drops declared keys, keeps others, and history.back() restores the earlier URL exactly', async () => {
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM&page=2&bucket=b1&sort=cycleMin');
    mountStateful();
    expect(screen.getByTestId('page').textContent).toBe('2');
    expect(screen.getByTestId('bucket').textContent).toBe('b1');
    expect(screen.getByTestId('sort').textContent).toBe('cycleMin');

    act(() => screen.getByTestId('switch').click());
    // page/bucket are dropped by setGlobal itself (one entry, no follow-up replace); sort is kept.
    expect(window.location.search).toBe('?v=1&scopeId=FDRY&sort=cycleMin');
    expect(screen.getByTestId('page').textContent).toBe('-');
    expect(screen.getByTestId('bucket').textContent).toBe('-');
    expect(screen.getByTestId('sort').textContent).toBe('cycleMin');

    await act(async () => {
      window.history.back();
      await waitFor(() => expect(window.location.search).toBe('?v=1&scopeId=MEM&page=2&bucket=b1&sort=cycleMin'));
    });
    expect(window.location.search).toBe('?v=1&scopeId=MEM&page=2&bucket=b1&sort=cycleMin');
    expect(screen.getByTestId('page').textContent).toBe('2');
    expect(screen.getByTestId('bucket').textContent).toBe('b1');
  });

  it('keeps declared keys on a no-op setGlobal and on navigate() to a URL carrying them', () => {
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM&page=2&bucket=b1');
    mountStateful();
    act(() => screen.getByTestId('noop').click());
    // The global Context did not actually change — nothing is dropped.
    expect(window.location.search).toBe('?v=1&scopeId=MEM&page=2&bucket=b1');
    act(() => screen.getByTestId('deep').click());
    // popstate and navigate() never drop: restored/entered URLs keep their keys verbatim.
    expect(window.location.search).toBe('?v=1&scopeId=MEM&page=3&bucket=b9');
    expect(screen.getByTestId('page').textContent).toBe('3');
    expect(screen.getByTestId('bucket').textContent).toBe('b9');
  });
});

describe('useAdapterRequest with an adapter-internal AbortError (#183: only the Kernel signal cancels)', () => {
  // jsdom's DOMException is not `instanceof Error`, so both shapes are covered; the DOMException variant is
  // the one the pre-#183 check (`error instanceof DOMException && error.name === 'AbortError'`) discarded.
  it.each([
    ['a DOMException AbortError', () => new DOMException('timeout', 'AbortError')],
    ['an Error named AbortError', () => Object.assign(new Error('timeout'), { name: 'AbortError' })],
  ])('reports %s from the adapter as an error with retry, not a discarded result', async (_label, make) => {
    const f = fixture();
    let calls = 0;
    function Req() {
      const r = useAdapterRequest(async () => { calls++; if (calls === 1) throw make(); return `ok-${calls}`; }, 'k');
      return <button type="button" data-testid="r" onClick={r.retry}>{r.status}:{r.data ?? '-'}</button>;
    }
    render(<I18nProvider><PlatformProvider equipmentAxes={equipmentAxes} adapter={f.adapter} registry={registry}><Req /></PlatformProvider></I18nProvider>);
    expect(await screen.findByText('error:-')).toBeTruthy();
    act(() => screen.getByTestId('r').click());
    expect(await screen.findByText('done:ok-2')).toBeTruthy();
  });

  it('stays silent when the Kernel itself aborts an evaluateSelection call mid-flight (key change)', async () => {
    const f = fixture();
    let calls = 0;
    // Like fetch against a server: the adapter hangs until aborted, then rejects with an AbortError.
    // new Promise form: @ap/tsconfig base lib is ES2022, so Promise.withResolvers is unavailable.
    f.adapter.evaluateSelection = (_input, signal) => {
      calls++;
      if (calls > 1) return Promise.resolve({ inCondition: [], outOfCondition: [] });
      return new Promise<SelectionEvaluation>((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      });
    };
    let setKey: (k: string) => void = () => {};
    function Req() {
      const [key, set] = useState('a');
      setKey = set;
      const r = useAdapterRequest(async signal => { await f.adapter.evaluateSelection({ scopeId: null, roomNames: null, condition: null, lineNames: null, prcGroups: null, membershipBasis: null, selection: null }, signal); return `ok-${key}`; }, key);
      return <p data-testid="req">{r.status}:{r.data ?? '-'}</p>;
    }
    render(<I18nProvider><PlatformProvider equipmentAxes={equipmentAxes} adapter={f.adapter} registry={registry}><Req /></PlatformProvider></I18nProvider>);
    await act(async () => {}); // the first call hangs until the Kernel aborts it
    act(() => setKey('b'));
    expect(screen.getByTestId('req').textContent).toBe('loading:-');
    expect(await screen.findByText('done:ok-b')).toBeTruthy();
    expect(screen.getByTestId('req').textContent).not.toContain('error');
  });

  it('stays silent when the Kernel aborts an in-flight call because enabled went false (identity unchanged)', async () => {
    const f = fixture();
    let calls = 0;
    // Like fetch against a server: the call hangs until the Kernel aborts it, then rejects with an AbortError.
    // Unlike the key change above, no replacement request follows — the hook is disabled, so the identity of
    // 'k' never changes and a recorded result would stay visible.
    const run = (signal: AbortSignal): Promise<string> => {
      calls++;
      // new Promise form: @ap/tsconfig base lib is ES2022, so Promise.withResolvers is unavailable.
      return new Promise<string>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      });
    };
    function Req() {
      const [enabled, setEnabled] = useState(true);
      const r = useAdapterRequest(run, 'k', enabled);
      return (
        <>
          <p data-testid="req">{r.status}:{r.data ?? '-'}</p>
          <button type="button" data-testid="off" onClick={() => setEnabled(false)}>off</button>
        </>
      );
    }
    render(<I18nProvider><PlatformProvider equipmentAxes={equipmentAxes} adapter={f.adapter} registry={registry}><Req /></PlatformProvider></I18nProvider>);
    await act(async () => {}); // the call hangs until the Kernel aborts it
    expect(calls).toBe(1);
    act(() => screen.getByTestId('off').click());
    // A disabled hook shows no result at all (the fallback `loading:-`); recording the rejection as
    // `error:-` on the unchanged identity is the regression this pins.
    await act(async () => {});
    expect(screen.getByTestId('req').textContent).toBe('loading:-');
  });
});

describe('injected equipment axes (#552)', () => {
  function ErrorProbe() { const p = useHostPlatform(); return <p data-testid="axis-error">{p.contractError?.code ?? 'ok'}</p>; }
  it.each([
    [[], { alpha: ['A'] }, '', 'invalid_condition'],
    [[{ id: 'alpha', label: { ko: '분류', en: 'Axis' }, membershipHistory: false }], { alpha: ['A'] }, '&membershipBasis=asOf', 'membership_basis_unsupported'],
    [[{ id: 'alpha', label: { ko: '분류', en: 'Axis' }, membershipHistory: true }], { alpha: ['A'] }, '&membershipBasis=asOf', 'ok'],
  ])('validates URL axes and history support', (equipmentAxes, condition, tail, expected) => {
    window.history.replaceState(null, '', `/?equipmentGroup=${encodeURIComponent(JSON.stringify(condition))}${tail}`);
    render(<I18nProvider><PlatformProvider adapter={fixture().adapter} registry={registry} equipmentAxes={equipmentAxes}><ErrorProbe /></PlatformProvider></I18nProvider>);
    expect(screen.getByTestId('axis-error').textContent).toBe(expected);
  });
});

const equipmentAxes = [
  { id: 'stgroup', label: { ko: 'StGroup', en: 'StGroup' }, membershipHistory: false },
  { id: 'team', label: { ko: '분임조', en: 'Team' }, membershipHistory: false },
  { id: 'maker', label: { ko: 'Maker', en: 'Maker' }, membershipHistory: false },
  { id: 'model', label: { ko: 'Model', en: 'Model' }, membershipHistory: false, dependsOn: 'maker' },
];

describe('site-bound map fields (#552)', () => {
  function Probe() {
    const p = useHostPlatform();
    return <><p data-testid="site-global">{JSON.stringify(p.global)}</p><p data-testid="site-error">{p.contractError?.code ?? 'ok'}</p><button onClick={() => p.setGlobal({ scopeId: 'FDRY' })}>change-site</button></>;
  }
  it('default descriptors reject every supplied Condition', () => {
    window.history.replaceState(null, '', '/?equipmentGroup=%7B%22alpha%22%3A%5B%22A%22%5D%7D');
    render(<I18nProvider><PlatformProvider adapter={fixture().adapter} registry={registry}><Probe /></PlatformProvider></I18nProvider>);
    expect(screen.getByTestId('site-error').textContent).toBe('invalid_condition');
  });
  it('scope change clears Condition, basis, Line and PRC together', () => {
    const historyAxes = [{ id: 'alpha', label: { ko: '분류', en: 'Axis' }, membershipHistory: true }];
    window.history.replaceState(null, '', '/?scopeId=MEM&equipmentGroup=%7B%22alpha%22%3A%5B%22A%22%5D%7D&membershipBasis=asOf&lineNames=L&prcGroups=P');
    render(<I18nProvider><PlatformProvider equipmentAxes={historyAxes} adapter={fixture().adapter} registry={registry}><Probe /></PlatformProvider></I18nProvider>);
    expect(screen.getByTestId('site-error').textContent).toBe('ok');
    act(() => screen.getByRole('button', { name: 'change-site' }).click());
    expect(JSON.parse(screen.getByTestId('site-global').textContent!)).toMatchObject({ scopeId: 'FDRY', condition: null, membershipBasis: null, lineNames: null, prcGroups: null });
    expect(window.location.search).not.toContain('membershipBasis');
  });
  it('a Scope change keeps the site-bound values passed in the same patch and clears only the carried ones (#2008 KER-9)', () => {
    window.history.replaceState(null, '', '/?scopeId=MEM&lineNames=OLD&prcGroups=P&roomNames=R1');
    function PatchProbe() {
      const p = useHostPlatform();
      const toasts = useToastList();
      return <><p data-testid="patch-global">{JSON.stringify(p.global)}</p><p data-testid="patch-toast">{toasts.map(x => x.text).join('')}</p><button onClick={() => p.setGlobal({ scopeId: 'FDRY', lineNames: ['NEW'] })}>change-with-line</button></>;
    }
    render(<I18nProvider><PlatformProvider adapter={fixture().adapter} registry={registry}><PatchProbe /></PlatformProvider></I18nProvider>);
    act(() => screen.getByRole('button', { name: 'change-with-line' }).click());
    expect(JSON.parse(screen.getByTestId('patch-global').textContent!)).toMatchObject({ scopeId: 'FDRY', lineNames: ['NEW'], prcGroups: null, roomNames: null });
    expect(screen.getByTestId('patch-toast').textContent).toContain('이번 변경에 함께 준 값은 유지했습니다');
  });
  it.each([
    ['ko', 'Scope 변경: 공정·Line·PRC 그룹·설비 조건·선택·Lot·Recipe·PPID를 초기화했습니다 (Site 경계).'],
    ['en', 'Scope changed: Process, Line, PRC groups, condition, selection, Lot, Recipe and PPID were cleared (site boundary).'],
  ])('names Line, PRC groups and PPID in the %s Scope reset toast', (lang, expected) => {
    localStorage.setItem('platform:lang', lang);
    window.history.replaceState(null, '', '/?scopeId=MEM&lineNames=L&prcGroups=P');
    function ToastProbe() {
      const p = useHostPlatform();
      const toasts = useToastList();
      return <><button onClick={() => p.setGlobal({ scopeId: 'FDRY' })}>change-site</button><p data-testid="reset-toast">{toasts.map(t => t.text).join('')}</p></>;
    }
    render(<I18nProvider><PlatformProvider adapter={fixture().adapter} registry={registry}><ToastProbe /></PlatformProvider></I18nProvider>);
    act(() => screen.getByRole('button', { name: 'change-site' }).click());
    expect(screen.getByTestId('reset-toast').textContent).toBe(expected);
  });
  it('accepts PRC-only asOf without any equipment descriptors', () => {
    window.history.replaceState(null, '', '/?prcGroups=P&membershipBasis=asOf');
    render(<I18nProvider><PlatformProvider adapter={fixture().adapter} registry={registry}><Probe /></PlatformProvider></I18nProvider>);
    expect(screen.getByTestId('site-error').textContent).toBe('ok');
  });
});

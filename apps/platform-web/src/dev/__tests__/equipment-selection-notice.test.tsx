import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { addressStateId, menuPermissions, parseQuery, type AddressMode, type AddressStateOpenResult, type SavedViewStore, type ScopeCheck } from '@ap/contracts';
import { ReturnLink } from '@ap/components';
import { setFeatureApi } from '@ap/feature-bridge';
import { createBasePathLocation, I18nProvider, PlatformLink, PlatformProvider, usePlatform } from '@ap/kernel';
import { createLocalSavedViewStore, getRole, setRole } from '@ap/mock-server';
import { AppShell, AppSidebar, GlobalContextBar, RouteOutlet } from '@ap/shell';
import { createAssembly, type Assembly } from '#platform-assembly';
import { EQUIPMENT_AXES } from '../../equipmentAxes';
import { featureSlot } from '../../feature-systems';
import { registry } from '../../menus';
import { spaceSystems } from '../../space-systems';

const previousRole = getRole();
const base = '/preview';
const master = '/mars/equipment-master';
const detail = '/mars/equipment-detail/PHOTO0103';
const scope = '?v=1&scopeId=MEM';
const applied = '&selectedEquipmentIds=PHOTO0105';
const from = '2026-09-25T09:00:00';
const to = '2026-09-26T09:00:00';
const periodAndRoom = `&from=${from}&to=${to}&roomNames=PHOTO`;
const replaces = '설비 선택이 바뀝니다.';
const clears = '설비 선택이 해제됩니다.';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

type PinnedView = { selection?: string[]; scopeId?: string | null; menuId?: string; menuSchemaVersion?: number };

async function pinnedViewStore(assembly: Assembly, { selection, scopeId = 'MEM', menuId = 'cycle-time', menuSchemaVersion = 2 }: PinnedView) {
  const entries = new Map<string, string>();
  const storage = {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => { entries.set(key, value); },
    removeItem: (key: string) => { entries.delete(key); },
    key: (index: number) => [...entries.keys()][index] ?? null,
    get length() { return entries.size; },
  };
  const store = createLocalSavedViewStore({
    getStorage: () => storage, locks: { request: async (_name, write) => write() },
    getActor: () => {
      const { user } = assembly.adapter.session();
      return { userId: user.id, permissions: user.permissions, admin: false, rooms: ['PHOTO'] };
    },
    menuPermissionsOf: id => registry.has(id) ? menuPermissions(registry.menuById(id)) : undefined,
  });
  expect(await store.save({
    schemaVersion: 1, kind: 'menu-view', name: '설비 뷰', menuId, myMenu: true,
    ...(scopeId === null ? {} : { savedScopeId: scopeId }),
    menuSchemaVersion, page: {}, chartOptions: {}, layout: null, panels: null,
    context: { from, to, roomNames: ['PHOTO'], ...(selection === undefined ? {} : { selection }) },
  })).toMatchObject({ ok: true });
  return store;
}

async function mount(href: string, { shell = false, children, mode = 'v1', prepare, pinned }: {
  shell?: boolean; children?: React.ReactNode; mode?: AddressMode; prepare?: (assembly: Assembly, store?: SavedViewStore) => Promise<void> | void; pinned?: PinnedView;
} = {}) {
  if (shell) setRole('admin');
  const assembly = await createAssembly({ registry }) as Assembly;
  const savedViews = pinned && await pinnedViewStore(assembly, pinned);
  await prepare?.(assembly, savedViews);
  window.history.replaceState(null, '', base + href);
  if (shell && assembly.spaceSystems) {
    const search = assembly.spaceSystems;
    spaceSystems.start(['section22'], search);
  }
  const content = children ?? <RouteOutlet />;
  render(<I18nProvider>
    <PlatformProvider registry={registry} adapter={assembly.adapter} equipmentAxes={EQUIPMENT_AXES}
      location={createBasePathLocation(base)} addressMode={mode} addressStates={assembly.addressStates} savedViews={savedViews}
      slots={shell ? { features: featureSlot(), ...(pinned && { contextBar: <GlobalContextBar /> }) } : undefined}>
      {shell ? <AppShell>{content}</AppShell> : content}
    </PlatformProvider>
  </I18nProvider>);
  return savedViews;
}

afterEach(() => {
  cleanup();
  setFeatureApi(null);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  spaceSystems.reset();
  setRole(previousRole);
  window.history.replaceState(null, '', '/');
});

function AppliedSelection() {
  const { global } = usePlatform();
  return <output aria-label="Applied equipment">{global.selection?.join(', ')}</output>;
}

function address(link: HTMLElement) {
  const href = link.getAttribute('href');
  expect(href).toMatch(/^\/preview\//);
  return new URL(href!, window.location.origin);
}

function expectNotice(link: HTMLElement, notice: string) {
  expect(link).toHaveAccessibleDescription(expect.stringContaining(notice));
  expect(within(link).getByText(notice)).toBeVisible();
}

describe('§22 equipment selection changes', () => {
  it('describes the replacement on Equipment Detail and preserves the query requirement', async () => {
    await mount(detail + scope + applied + '&tab=analysis');
    const link = await screen.findByRole('link', { name: '이 설비로 사이클타임 상세' });
    expect(address(link).pathname).toBe(base + '/mars/cycle-time');
    expect(parseQuery(address(link).search).global.selection).toEqual(['PHOTO0103']);
    expectNotice(link, replaces);
    expect(link.getAttribute('aria-describedby')?.split(/\s+/).length).toBeGreaterThan(1);
  });

  it('guards the bulk analysis link after selecting a different equipment row', async () => {
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(900);
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1440);
    await mount(master + scope + applied + '&selectedEquipmentIds=PHOTO0103&q=PHOTO0103');
    const row = await screen.findByRole('row', { name: /PHOTO0103/ });
    fireEvent.click(within(row).getByRole('checkbox'));
    const link = await screen.findByRole('link', { name: '선택 설비로 분석' });
    expect(address(link).pathname).toBe(base + '/mars/productivity-overview');
    expect(parseQuery(address(link).search).global.selection).toEqual(['PHOTO0103']);
    expectNotice(link, replaces);
  });

  it('guards all per-equipment Cycle Time destinations and preserves their titles', async () => {
    const period = '&from=2026-09-25T09:00:00&to=2026-09-26T09:00:00';
    await mount('/mars/productivity-overview' + scope + period + '&roomNames=PHOTO');
    const links = await screen.findAllByRole('link', { name: '사이클타임 상세' });
    for (const link of links) {
      const url = address(link);
      const row = link.closest('li');
      expect(url.pathname).toBe(base + '/mars/cycle-time');
      const { selection } = parseQuery(url.search).global;
      expect(selection).toHaveLength(1);
      expect(row).toHaveTextContent(selection![0]);
      expect(link).toHaveAttribute('title', '사이클타임 상세');
      expectNotice(link, replaces);
    }
  });

  it('keeps the Overview Cycle Time title accurate when the only applied equipment already matches', async () => {
    const period = '&from=2026-09-25T09:00:00&to=2026-09-26T09:00:00';
    await mount('/mars/productivity-overview' + scope + period + '&roomNames=PHOTO&selectedEquipmentIds=PHOTO0103');
    const links = await screen.findAllByRole('link', { name: '사이클타임 상세' });
    for (const link of links) {
      expect(parseQuery(address(link).search).global.selection).toEqual(['PHOTO0103']);
      expect(link).toHaveAttribute('title', '사이클타임 상세');
      expect(link).not.toHaveAccessibleDescription(expect.stringContaining(replaces));
    }
  });

  const viewName = '설비 뷰 · 사이클타임 상세';
  const mayReplace = '저장된 뷰를 열면 설비 선택이 바뀔 수 있습니다.';
  const mayClear = '저장된 뷰를 열면 설비 선택이 해제될 수 있습니다.';
  const validScope: ScopeCheck = { status: 'valid', grantedRooms: ['PHOTO'] };

  function MyMenusFixture() {
    const { scope } = usePlatform();
    return <><AppSidebar onToggle={() => {}} /><GlobalContextBar /><RouteOutlet />
      <output aria-label="Scope validation">{scope.status}</output></>;
  }

  it.each([
    { kind: 'replacement', source: applied, selection: ['PHOTO0103'], notice: mayReplace, restored: ['PHOTO0103'] },
    { kind: 'absent saved selection', source: applied, notice: mayClear, restored: null },
    { kind: 'out-of-Scope saved selection', source: applied, selection: ['PHOTO0103'], savedScope: 'FDRY', notice: mayClear, restored: null },
    { kind: 'explicit empty saved selection', source: applied, selection: [], notice: mayClear, restored: [] },
    { kind: 'reordered matching set', source: '&selectedEquipmentIds=PHOTO0103' + applied, selection: ['PHOTO0105', 'PHOTO0103'], restored: ['PHOTO0103', 'PHOTO0105'] },
    { kind: 'known absent source selection', source: '', selection: ['PHOTO0103'], notice: mayReplace, restored: ['PHOTO0103'] },
    { kind: 'matching explicit empty selections', source: '&equipmentSelection=none', selection: [], restored: [] },
  ])('forecasts $kind before an ordinary My Menus pick during Scope validation', async ({ kind, source, selection, savedScope, notice, restored }) => {
    const validation = deferred<ScopeCheck>();
    const store = await mount(master + scope + source + periodAndRoom, {
      pinned: { selection, scopeId: savedScope }, children: <MyMenusFixture />,
      prepare: ({ adapter }) => { vi.spyOn(adapter, 'validateScope').mockReturnValue(validation.promise); },
    });
    const link = await screen.findByRole('link', { name: viewName });
    const href = base + '/mars/cycle-time' + scope + periodAndRoom.replaceAll(':', '%3A') + source;
    expect(link).toHaveAttribute('href', href);
    expect(screen.getByLabelText('Scope validation')).toHaveTextContent('validating');
    if (notice) expectNotice(link, notice);
    else expect(link).not.toHaveAccessibleDescription();

    const get = vi.spyOn(store!, 'get');
    if (kind === 'replacement') {
      const nativeDefault = vi.fn((event: MouseEvent) => {
        const prevented = event.defaultPrevented;
        event.preventDefault(); // jsdom cannot follow native navigation.
        return prevented;
      });
      for (const [event, init] of [
        ['click', { ctrlKey: true }], ['click', { metaKey: true }], ['click', { shiftKey: true }],
        ['click', { altKey: true }], ['click', { button: 1 }], ['auxclick', { button: 1 }], ['auxclick', { button: 2 }],
      ] as const) {
        nativeDefault.mockClear();
        document.addEventListener(event, nativeDefault, { once: true });
        fireEvent(link, new MouseEvent(event, { bubbles: true, cancelable: true, ...init }));
        expect(nativeDefault).toHaveBeenCalledTimes(1);
        expect(nativeDefault).toHaveLastReturnedWith(false);
        expect(window.location.pathname).toBe(base + master);
      }
      link.focus();
      await userEvent.setup().keyboard('{Enter}');
    } else {
      fireEvent.click(link);
    }

    await screen.findByRole('heading', { level: 1, name: '사이클타임 상세' });
    expect(window.location.pathname + window.location.search).toBe(href);
    expect(screen.getByLabelText('Scope validation')).toHaveTextContent('validating');
    expect(get).not.toHaveBeenCalled();
    await act(async () => validation.resolve(validScope));
    await waitFor(() => {
      expect(get).toHaveBeenCalledTimes(1);
      expect(parseQuery(window.location.search).global.selection).toEqual(restored);
    });
  });

  function RouteErrorMyMenusFixture() {
    const { scope } = usePlatform();
    return <><RouteOutlet /><AppliedSelection /><output aria-label="Scope validation">{scope.status}</output></>;
  }

  it.each(['validating', 'valid'] as const)('forecasts a My Menus restore from readable Context with an incomplete metric pair and %s Scope', async status => {
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    const validation = deferred<ScopeCheck>();
    const finishRead = deferred<void>();
    const metric = '&metricId=cycle_time';
    const store = await mount(master + scope + applied + periodAndRoom + metric, {
      shell: true, pinned: { selection: ['PHOTO0103'] }, children: <RouteErrorMyMenusFixture />,
      prepare: ({ adapter }) => { vi.spyOn(adapter, 'validateScope').mockReturnValue(validation.promise); },
    });
    if (status === 'valid') await act(async () => validation.resolve(validScope));

    const main = screen.getByRole('main');
    expect(within(main).getByText(/^지표만 있고 버전이 없습니다\./)).toBeVisible();
    expect(screen.getByLabelText('Scope validation').textContent).toBe(status);
    expect(screen.getByLabelText('Applied equipment')).toHaveTextContent('PHOTO0105');
    const toggle = screen.getByRole('button', { name: '설비관리' });
    if (toggle.getAttribute('aria-expanded') === 'false') fireEvent.click(toggle);
    const myMenus = await screen.findByRole('region', { name: '내 메뉴' });
    const link = within(myMenus).getByRole('link', { name: viewName });
    const href = base + '/mars/cycle-time' + scope + periodAndRoom.replaceAll(':', '%3A') + applied + metric;
    expect(link).toHaveAttribute('href', href);
    expectNotice(link, mayReplace);

    const read = store!.get.bind(store);
    const get = vi.spyOn(store!, 'get').mockImplementation(async id => {
      const result = await read(id);
      await finishRead.promise;
      return result;
    });
    Object.defineProperty(main, 'scrollTo', { value: vi.fn() });
    fireEvent.click(link);
    await screen.findByRole('heading', { level: 1, name: '사이클타임 상세' });
    expect(window.location.pathname).toBe(base + '/mars/cycle-time');
    if (status === 'validating') {
      expect(screen.getByLabelText('Applied equipment')).toHaveTextContent('PHOTO0105');
      expect(screen.getByLabelText('Scope validation')).toHaveTextContent('validating');
      expect(get).not.toHaveBeenCalled();
      await act(async () => validation.resolve(validScope));
    }
    await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
    expect(screen.getByLabelText('Scope validation').textContent).toBe('valid');
    expect(screen.getByLabelText('Applied equipment')).toHaveTextContent('PHOTO0105');
    await act(async () => finishRead.resolve());
    await waitFor(() => expect(screen.getByLabelText('Applied equipment')).toHaveTextContent('PHOTO0103'));
    expect(parseQuery(window.location.search).global.selection).toEqual(['PHOTO0103']);
  });

  it.each([
    {
      menuId: 'hw-time', menuSchemaVersion: 1, name: '설비 뷰 · HW Time', metricId: 'cycle_time',
      error: '주소에 쓸 수 없는 값이 있습니다', body: /^지표만 있고 버전이 없습니다\./,
    },
    {
      menuId: 'cycle-time', menuSchemaVersion: 2, name: viewName, metricId: 'review_unknown_metric',
      error: '지표를 확인하지 못했습니다', body: 'review_unknown_metric 지표를 열 수 없습니다. 지우고 다시 고르세요.',
    },
    {
      menuId: 'cycle-time', menuSchemaVersion: 2, name: viewName, metricId: 'queue_time',
      error: '발행 버전이 없습니다', body: '발행된 버전이 없습니다. 다른 지표를 고르세요.',
    },
    {
      source: '/mars/cycle-time', sourceBody: 'review_unknown_metric 지표를 열 수 없습니다. 지우고 다시 고르세요.',
      menuId: 'hw-time', menuSchemaVersion: 1, name: '설비 뷰 · HW Time', metricId: 'review_unknown_metric',
      error: '주소에 쓸 수 없는 값이 있습니다', body: /^지표만 있고 버전이 없습니다\./,
    },
  ])('omits the My Menus forecast when $metricId blocks the $menuId destination', async ({
    source = master, sourceBody = /^지표만 있고 버전이 없습니다\./, menuId, menuSchemaVersion, name, metricId, error, body,
  }) => {
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    const metric = '&metricId=' + metricId;
    const store = await mount(source + scope + applied + periodAndRoom + metric, {
      shell: true, pinned: { selection: ['PHOTO0103'], menuId, menuSchemaVersion }, children: <RouteErrorMyMenusFixture />,
      prepare: ({ adapter }) => { vi.spyOn(adapter, 'validateScope').mockResolvedValue(validScope); },
    });
    await waitFor(() => expect(screen.getByLabelText('Scope validation').textContent).toBe('valid'));
    const main = within(screen.getByRole('main'));
    expect(main.getByText(sourceBody)).toBeVisible();
    expect(screen.getByLabelText('Applied equipment')).toHaveTextContent('PHOTO0105');

    const rail = within(screen.getByRole('group', { name: '시스템 섹션' }));
    const toggle = rail.getByRole('button', { current: true });
    if (toggle.getAttribute('aria-expanded') === 'false') fireEvent.click(toggle);
    const myMenus = await screen.findByRole('region', { name: '내 메뉴' });
    const link = within(myMenus).getByRole('link', { name });
    const href = base + '/mars/' + menuId + scope + periodAndRoom.replaceAll(':', '%3A') + applied + metric;
    expect(link).toHaveAttribute('href', href);
    expect.soft(link).not.toHaveAccessibleDescription();
    expect.soft(within(link).queryByText(mayReplace)).not.toBeInTheDocument();
    expect.soft(within(link).queryByText(mayClear)).not.toBeInTheDocument();

    const get = vi.spyOn(store!, 'get');
    Object.defineProperty(screen.getByRole('main'), 'scrollTo', { value: vi.fn() });
    fireEvent.click(link);
    expect(window.location.pathname + window.location.search).toBe(href);
    // The contract-error state repeats its label in the page heading and the message.
    expect((await main.findAllByText(error))[0]).toBeVisible();
    expect(main.getByText(body)).toBeVisible();
    expect(screen.getByLabelText('Applied equipment')).toHaveTextContent('PHOTO0105');
    expect(get).not.toHaveBeenCalled();
  });

  it.each(['forbidden', 'unknown_scope', 'error'] as const)('removes a pending forecast and skips restore on a %s Scope verdict', async status => {
    const validation = deferred<ScopeCheck>();
    const store = await mount(master + scope + applied + periodAndRoom, {
      pinned: { selection: ['PHOTO0103'] }, children: <MyMenusFixture />,
      prepare: ({ adapter }) => { vi.spyOn(adapter, 'validateScope').mockReturnValue(validation.promise); },
    });
    const link = await screen.findByRole('link', { name: viewName });
    expectNotice(link, mayReplace);
    const get = vi.spyOn(store!, 'get');
    fireEvent.click(link);
    await screen.findByRole('heading', { level: 1, name: '사이클타임 상세' });
    expect(window.location.pathname).toBe(base + '/mars/cycle-time');
    await act(async () => {
      if (status === 'error') validation.reject(new Error('Scope offline'));
      else validation.resolve({ status, grantedRooms: [] });
    });

    expect(screen.getByLabelText('Scope validation')).toHaveTextContent(status);
    expect(screen.getByRole('link', { name: viewName })).not.toHaveAccessibleDescription();
    expect(get).not.toHaveBeenCalled();
    expect(parseQuery(window.location.search).global.selection).toEqual(['PHOTO0105']);
  });

  it.each(['unreadable', 'unresolved'] as const)('does not infer absent selection from %s Context', async kind => {
    const origin = master + scope + applied + periodAndRoom;
    const href = kind === 'unreadable' ? master + '?v=2' : master + '?s=' + addressStateId(origin);
    const opening = deferred<AddressStateOpenResult>();
    await mount(href, {
      mode: 'state', pinned: { selection: ['PHOTO0103'], scopeId: null }, children: <MyMenusFixture />,
      prepare: ({ addressStates }) => {
        if (kind === 'unresolved') vi.spyOn(addressStates!, 'open').mockReturnValue(opening.promise);
      },
    });
    expect(await screen.findByRole('link', { name: viewName })).not.toHaveAccessibleDescription();
  });

  it('does not forecast a pending Scope without a current session grant', async () => {
    const validation = deferred<ScopeCheck>();
    await mount(master + scope + applied + periodAndRoom, {
      pinned: { selection: ['PHOTO0103'] }, children: <MyMenusFixture />,
      prepare: ({ adapter }) => {
        const session = { ...adapter.session(), scopes: [] };
        vi.spyOn(adapter, 'session').mockReturnValue(session);
        vi.spyOn(adapter, 'validateScope').mockReturnValue(validation.promise);
      },
    });
    const link = await screen.findByRole('link', { name: viewName });
    expect(screen.getByLabelText('Scope validation')).toHaveTextContent('validating');
    expect(link).not.toHaveAccessibleDescription();
  });

  it('keeps a late My Menus list from the previous actor out of the pending forecast', async () => {
    setRole('admin');
    const validation = deferred<ScopeCheck>();
    const delivery = deferred<void>();
    const currentName = '다른 설비 뷰';
    await mount(master + scope + applied + periodAndRoom, {
      pinned: { selection: ['PHOTO0103'] }, children: <MyMenusFixture />,
      prepare: async ({ adapter }, store) => {
        vi.spyOn(adapter, 'validateScope').mockReturnValue(validation.promise);
        const actor = adapter.session().user.id;
        const [previous] = await store!.listMyMenus!(actor);
        if (!previous) throw new Error('Expected an authorized pinned view for the original actor');
        vi.spyOn(store!, 'listMyMenus').mockImplementation(async userId => {
          if (userId !== actor) {
            return [{ ...previous, view: { ...previous.view, id: 'other-view', ownerId: userId, name: currentName } }];
          }
          await delivery.promise;
          return [previous];
        });
      },
    });
    await act(async () => setRole('engineer'));
    expect(screen.getByLabelText('Scope validation')).toHaveTextContent('validating');
    const current = await screen.findByRole('link', { name: currentName + ' · 사이클타임 상세' });
    expectNotice(current, mayReplace);
    await act(async () => delivery.resolve());
    expect(screen.queryByRole('link', { name: viewName })).not.toBeInTheDocument();
    expect(current).toBeInTheDocument();
    expectNotice(current, mayReplace);
  });

  it('shows compact copy in the AuditTrail action and composes its tooltip with the full description', async () => {
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(900);
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1440);
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(740);
    setRole('admin');
    await mount('/operations/admin-audit?v=1&selectedEquipmentIds=PHOTO0105&filter=targetType:equals:equipment');
    const grid = await screen.findByRole('grid', { name: /변경 감사 목록/ });
    const link = (await within(grid).findAllByRole('link'))[0]!;
    expect(address(link).pathname).toMatch(/^\/preview\/mars\/equipment-detail\//);
    expect(link.querySelector('svg')).toBeInTheDocument();
    expect(within(link).getByText('선택 해제')).toBeVisible();
    expect(link).toHaveAccessibleDescription(clears);
    link.focus();
    const tooltip = await screen.findByRole('tooltip');
    expect(link).toHaveAccessibleDescription(expect.stringContaining(tooltip.textContent!));
    expect(link).toHaveAccessibleDescription(expect.stringContaining(clears));
  });

  it('keeps all three scoped feature destinations cleared and retains their return address', async () => {
    await mount(master + scope + applied, { shell: true });
    const toggle = await screen.findByRole('button', { name: '설비관리' });
    if (toggle.getAttribute('aria-expanded') === 'false') fireEvent.click(toggle);
    const features = await screen.findByRole('navigation', { name: '기능 · MARS' });
    const links = within(features).getAllByRole('link');
    expect(links).toHaveLength(3);
    for (const link of links) {
      const url = address(link);
      expect(parseQuery(url.search).global.selection).toBeNull();
      const origin = new URL(url.searchParams.get('returnTo')!, window.location.origin);
      expect(origin.pathname).toBe(master);
      expect(parseQuery(origin.search).global.selection).toEqual(['PHOTO0105']);
      expectNotice(link, clears);
    }
    Object.defineProperty(screen.getByRole('main'), 'scrollTo', { value: vi.fn() });
    fireEvent.click(within(features).getByRole('link', { name: 'Task · MARS, 기능' }));
    const back = await screen.findByRole('link', { name: '← 설비 마스터로 돌아가기' });
    expect(parseQuery(address(back).search).global.selection).toEqual(['PHOTO0105']);
    expectNotice(back, replaces);
  });

  it('describes the clear on the home exit for a forbidden scope', async () => {
    await mount(master + '?v=1&scopeId=XIA' + applied);
    const link = await screen.findByRole('link', { name: '홈으로' });
    expect(address(link).pathname).toBe(base + '/home');
    expect(parseQuery(address(link).search).global).toMatchObject({ scopeId: null, selection: null });
    expectNotice(link, clears);
  });

  it.each(['v1', 'state'] as const)('describes an accepted address-only return in %s mode and restores the original selection', async mode => {
    const origin = master + scope + '&selectedEquipmentIds=PHOTO0103';
    await mount(detail + scope + applied + '&returnTo=' + encodeURIComponent(origin), {
      mode, children: <><RouteOutlet /><AppliedSelection /></>,
    });
    const link = await screen.findByRole('link', { name: '← 이전 화면으로 돌아가기' });
    expect(address(link).pathname).toBe(base + master);
    expect(parseQuery(address(link).search).global.selection).toEqual(['PHOTO0103']);
    expectNotice(link, replaces);
    fireEvent.click(link);
    await waitFor(() => expect(screen.getByLabelText('Applied equipment')).toHaveTextContent('PHOTO0103'));
    expect(window.location.pathname).toBe(base + master);
  });

  it.each(['body', 'drill'] as const)('describes an accepted persisted short address on the %s return', async surface => {
    const origin = master + scope + '&selectedEquipmentIds=PHOTO0103';
    const id = addressStateId(origin);
    const short = `${master}?s=${id}`;
    const addressWithReturn = detail + scope + applied + '&returnTo=' + encodeURIComponent(short);
    function Screen() {
      const { pathname } = usePlatform();
      return <>
        {surface === 'drill' && pathname === detail ? <ReturnLink /> : <RouteOutlet />}
        {pathname === master && <PlatformLink href={addressWithReturn}>Open detail</PlatformLink>}
        <AppliedSelection />
      </>;
    }
    await mount(short, {
      mode: 'state', children: <Screen />,
      prepare: async ({ addressStates }) => { expect(await addressStates?.put(origin)).toEqual({ ok: true, value: { id } }); },
    });
    await waitFor(() => expect(screen.getByLabelText('Applied equipment')).toHaveTextContent('PHOTO0103'));
    fireEvent.click(screen.getByRole('link', { name: 'Open detail' }));
    const link = await screen.findByRole('link', { name: surface === 'body' ? '← 이전 화면으로 돌아가기' : '← 이전 화면' });
    expect(link).toHaveAttribute('href', base + short);
    await waitFor(() => expectNotice(link, replaces));
    fireEvent.click(link);
    await waitFor(() => expect(screen.getByLabelText('Applied equipment')).toHaveTextContent('PHOTO0103'));
    expect(window.location.pathname).toBe(base + master);
  });

  it.each([
    ['History', '/permission-requests?v=1&tab=history'],
    ['Inbox', '/notifications?v=1'],
  ])('describes the approved %s return to a persisted short address', async (_surface, path) => {
    const origin = master + scope + '&selectedEquipmentIds=PHOTO0103';
    const id = addressStateId(origin);
    const short = `${master}?s=${id}`;
    const requestId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const actorId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const time = '2026-09-25T09:00:00.000Z';
    const request = {
      id: requestId, requested_capability: 'workspace.read', requested_managed_system_id: null, reason: 'Request fixture',
      requested_object_type: null, requested_object_id: null, source_object_type: null, source_object_id: null, source_action_id: null,
      revision: 1, requested_expiration: null, updated_at: time, created_at: time, return_route_intent: short, status: 'approved',
    };
    const notification = {
      id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', event_type: 'permission_request.decided', subject_type: 'permission_request',
      subject_id: requestId, detail: { permission_request_id: requestId, status: 'approved' }, summary: 'Approved fixture',
      created_at: time, read_at: null, archived_at: null,
    };
    async function prepare({ addressStates }: Assembly) {
      expect(await addressStates?.put(origin)).toEqual({ ok: true, value: { id } });
      setFeatureApi({ basePath: '/api/features', onSessionLost: vi.fn() });
      vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
      vi.stubGlobal('fetch', vi.fn(async (url: string) => {
        switch (new URL(url, window.location.origin).pathname) {
          case '/api/features/permission-requests/mine': return Response.json({ requests: [request] });
          case `/api/features/permission-requests/${requestId}`: return Response.json({
            ...request, requester_actor_id: actorId, source_summary: null, latest_admin_question: null, editable_scope_candidates: [], allowed_actions: [],
          });
          case '/api/features/notifications': return Response.json({ items: [notification], page: { has_more: false }, unread_count: 1 });
          case `/api/features/notifications/${notification.id}/read`: return Response.json({ ...notification, read_at: time });
          default: return Response.json({ items: [], total: 0 });
        }
      }));
    }
    function Screen() {
      const { pathname } = usePlatform();
      return <><RouteOutlet />
        {pathname === master && <PlatformLink href={path + applied}>Open approval</PlatformLink>}
        <AppliedSelection />
      </>;
    }
    await mount(short, { mode: 'state', children: <Screen />, prepare });
    await waitFor(() => expect(screen.getByLabelText('Applied equipment')).toHaveTextContent('PHOTO0103'));
    fireEvent.click(screen.getByRole('link', { name: 'Open approval' }));
    const button = await screen.findByRole('button', { name: '원래 화면으로' });
    expectNotice(button, replaces);
    fireEvent.click(button);
    await waitFor(() => expect(screen.getByLabelText('Applied equipment')).toHaveTextContent('PHOTO0103'));
    expect(window.location.pathname + window.location.search).toBe(base + short);
  });

  it('does not describe a same-equipment Cycle Time destination', async () => {
    await mount(detail + scope + '&equipmentIds=PHOTO0103&tab=analysis');
    const link = await screen.findByRole('link', { name: '이 설비로 사이클타임 상세' });
    expect(parseQuery(address(link).search).global.selection).toEqual(['PHOTO0103']);
    expect(link).not.toHaveAccessibleDescription(expect.stringContaining(replaces));
  });

  it('compares the applied set and independent object ID, and follows the latest applied context', async () => {
    function Links() {
      const { linkTo, setGlobal } = usePlatform();
      return <>
        <PlatformLink href={linkTo('equipment-detail', { params: { equipmentId: 'PHOTO0103' } })}>Object</PlatformLink>
        <PlatformLink href={linkTo('cycle-time', { global: { selection: ['PHOTO0105', 'PHOTO0103'] } })}>Same set</PlatformLink>
        <PlatformLink href={linkTo('cycle-time', { global: { selection: [] } })}>Empty selection</PlatformLink>
        <button type="button" onClick={() => setGlobal({ selection: [] })}>Apply empty</button>
      </>;
    }
    await mount(master + scope + '&selectedEquipmentIds=PHOTO0103&selectedEquipmentIds=PHOTO0105', { children: <Links /> });
    for (const name of ['Object', 'Same set']) {
      const link = screen.getByRole('link', { name });
      expect(parseQuery(address(link).search).global.selection).toEqual(['PHOTO0103', 'PHOTO0105']);
      expect(link).not.toHaveAccessibleDescription();
    }
    const empty = screen.getByRole('link', { name: 'Empty selection' });
    expect(address(empty).searchParams.get('equipmentSelection')).toBe('none');
    expectNotice(empty, clears);
    fireEvent.click(screen.getByRole('button', { name: 'Apply empty' }));
    expect(empty).not.toHaveAccessibleDescription();
    expectNotice(screen.getByRole('link', { name: 'Same set' }), replaces);
  });
});

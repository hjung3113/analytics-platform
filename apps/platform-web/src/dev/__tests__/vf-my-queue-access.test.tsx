// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { StartAppHostOptions } from '@ap/app-host';
import { menuPermission, type Permission } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { manifests as standaloneMenus } from '@ap/menu-log-my-work';
import { createMockAdapter, getRole, setRole } from '@ap/mock-server';
import { AppShell, RouteOutlet } from '@ap/shell';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { Assembly } from '#platform-assembly';
import { stubCompactTableGeometry } from '../../__tests__/dev/test-support';
import { EQUIPMENT_AXES } from '../../equipmentAxes';
import { GROUPS, registry } from '../../menus';
import { MOCK_ENDPOINTS } from '../mock-assembly';

const CANONICAL = '/log-dev/log-my-queue';
const ADDRESSES = ['/log/my-queue', CANONICAL];
const CAPABILITY = 'lifecycle.item.decide';
const DECIDE = menuPermission('lifecycle:item-decide');
const BLOCKED = '이 메뉴에 대한 권한이 없습니다';
const originalRole = getRole();
let restoreGeometry: () => void;
let app: StartAppHostOptions<Assembly>;
let assembly: Assembly;

vi.mock('@ap/app-host', () => ({
  startAppHost: async (options: StartAppHostOptions<Assembly>) => { app = options; },
}));

beforeAll(async () => {
  const root = document.createElement('div');
  root.id = 'root';
  document.body.append(root);
  try {
    await import('../../main');
  } finally {
    root.remove();
  }
}, 30_000);

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('innerWidth', 1440);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  restoreGeometry = stubCompactTableGeometry(1200);
});

afterEach(() => {
  cleanup();
  if (assembly) app.onAssembly?.({ ...assembly, featureApi: undefined }, registry);
  setRole(originalRole);
  restoreGeometry();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  history.replaceState(null, '', '/');
});

function open(path: string, {
  permissions = ['platform:view'],
  pending = false,
  ungrantable = false,
}: { permissions?: Permission[]; pending?: boolean; ungrantable?: boolean } = {}) {
  history.replaceState(null, '', path + '?v=1');
  setRole(permissions.includes(DECIDE) ? 'engineer' : 'viewer');
  const data = createMockAdapter({
    equipmentAxes: EQUIPMENT_AXES, endpoints: MOCK_ENDPOINTS, registry,
    permissions: registry.permissions, latency: 0,
  });
  const mockSession = data.session();
  const session = {
    ...mockSession,
    user: { ...mockSession.user, permissions },
    ...(ungrantable ? { grantablePermissions: ['platform:view'] as const } : {}),
  };
  const menuQuery = vi.fn(data.menuQuery);
  const adapter = { ...data, session: () => session, menuQuery };
  const featureApi = { basePath: '/api/features', onSessionLost: vi.fn() };
  const hostAssembly = { adapter, topBarTools: null, featureApi };
  assembly = hostAssembly;
  app.onAssembly?.(hostAssembly, registry);
  const fetchFeature = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), location.origin);
    if (url.pathname.endsWith('/me')) return Response.json({ workspace_id: 'ws-1', actor: {
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', external_id: 'reader',
      email: 'reader@example.test', display_name: 'Reader', role_level: 'user',
    } });
    if (url.pathname.endsWith('/me/permissions/check')) return Response.json({
      decision: { allow: false, reason: 'no_grant' },
      state: url.searchParams.get('capability') === CAPABILITY
        ? (pending ? 'pending_request' : 'request_access')
        : 'blocked_non_requestable',
    });
    if (url.pathname.endsWith('/permission-requests/mine')) return Response.json({ requests: [] });
    throw new Error('Unexpected feature API request: ' + url.pathname);
  });
  vi.stubGlobal('fetch', fetchFeature);
  const useSlots = app.slots;
  function AppRoute() {
    const slots = useSlots?.(hostAssembly);
    return <PlatformProvider registry={registry} adapter={adapter} equipmentAxes={EQUIPMENT_AXES} slots={slots}>
      <RouteOutlet />
    </PlatformProvider>;
  }
  render(
    <I18nProvider>
      <AppRoute />
    </I18nProvider>,
  );
  return { menuQuery, fetchFeature };
}

function expectRequiredCapability() {
  expect(screen.getByRole('heading', { level: 2, name: BLOCKED })).toBeVisible();
  const label = screen.getByText('필요한 권한');
  expect(within(label.parentElement!).getByText('로그 검증 항목 결정')).toBeVisible();
}

it.each(ADDRESSES)('names the missing capability and prefills the request at %s', async path => {
  const { menuQuery } = open(path);
  const link = await screen.findByRole<HTMLAnchorElement>('link', { name: '권한 요청' });
  const target = new URL(link.href);
  expect(target.pathname).toBe('/permission-requests');
  expect.soft(target.searchParams.get('capability')).toBe(CAPABILITY);
  expect.soft(target.searchParams.get('returnTo')).toBe(CANONICAL + '?v=1');
  expectRequiredCapability();
  expect(screen.queryByTestId('vf-my-queue')).toBeNull();
  expect(menuQuery.mock.calls.map(([query]) => query.endpoint)).not.toContain('logLifecycle.vfMyQueue');
});

it.each(ADDRESSES)('links to the pending request at %s', async path => {
  open(path, { pending: true });
  const link = await screen.findByRole<HTMLAnchorElement>('link', { name: '내 권한 요청 보기' });
  expect(new URL(link.href).pathname).toBe('/permission-requests');
  expect(screen.getByText('보낸 권한 요청을 검토하고 있습니다.')).toBeVisible();
  expect(screen.queryByRole('link', { name: '권한 요청' })).toBeNull();
  expectRequiredCapability();
});

it('omits the request when the server cannot grant decision access', async () => {
  const { menuQuery, fetchFeature } = open(CANONICAL, { ungrantable: true });
  expect(await screen.findByRole('heading', { level: 2, name: '이 서버에서는 아직 열 수 없는 메뉴입니다' })).toBeVisible();
  expect(screen.queryByRole('link', { name: '권한 요청' })).toBeNull();
  expect(fetchFeature).not.toHaveBeenCalled();
  expect(menuQuery.mock.calls.map(([query]) => query.endpoint)).not.toContain('logLifecycle.vfMyQueue');
});

it.each(ADDRESSES)('opens the queue for a reviewer at %s', async path => {
  open(path, { permissions: ['platform:view', DECIDE] });
  expect(await screen.findByRole('link', { name: '로그 검증 항목 VF-002 열기' }, { timeout: 5000 })).toBeVisible();
  expect(screen.queryByRole('heading', { level: 2, name: BLOCKED })).toBeNull();
});

it('blocks direct entry when the reviewer lacks platform view access', async () => {
  const { menuQuery } = open(CANONICAL, { permissions: [DECIDE] });
  expect(await screen.findByRole('heading', { level: 2, name: BLOCKED })).toBeVisible();
  expect(menuQuery.mock.calls.map(([query]) => query.endpoint)).not.toContain('logLifecycle.vfMyQueue');
});

it.each([
  ['standalone viewer', false, false],
  ['assembled viewer', true, false],
  ['assembled reviewer', true, true],
] as const)('shows the expected queue navigation for the %s', (_, assembled, canReview) => {
  const board = registry.menuById('log-start-board');
  const navigation = assembled ? registry : createRegistry({
    spaces: registry.spaces.filter(space => space.id === 'log-dev'),
    groups: GROUPS.filter(group => group.id === board.group || group.id === standaloneMenus[0]!.group),
    menus: [board, ...standaloneMenus],
  });
  const data = createMockAdapter({
    equipmentAxes: EQUIPMENT_AXES, endpoints: [], registry: navigation, permissions: navigation.permissions, latency: 0,
  });
  const mockSession = data.session();
  const permissions: Permission[] = canReview ? ['platform:view', DECIDE] : ['platform:view'];
  const session = { ...mockSession, user: { ...mockSession.user, permissions } };
  const adapter = { ...data, session: () => session };
  history.replaceState(null, '', assembled ? '/log-dev/log-start-board?v=1' : '/log/my-queue?v=1');
  render(<I18nProvider><PlatformProvider registry={navigation} adapter={adapter} equipmentAxes={EQUIPMENT_AXES}>
    <AppShell>{null}</AppShell>
  </PlatformProvider></I18nProvider>);
  Object.assign(screen.getByRole('main'), { scrollTo: vi.fn() });

  const rail = within(screen.getByRole('navigation', { name: '시스템 레일' }));
  if (!assembled) {
    expect(rail.queryByRole('button', { name: '내 작업' })).toBeNull();
    const sidebar = within(screen.getByRole('navigation', { name: '주 메뉴' }));
    expect(sidebar.queryByRole('link', { name: '검수 대기' })).toBeNull();
    return;
  }
  const queues = rail.getByRole('button', { name: '대기열' });
  fireEvent.click(queues);
  if (queues.getAttribute('aria-expanded') === 'false') fireEvent.click(queues);
  const sidebar = within(screen.getByRole('navigation', { name: '주 메뉴' }));
  expect(location.pathname).toBe(canReview ? CANONICAL : '/log-dev/log-validation-requests');
  if (canReview) expect(sidebar.getByRole('link', { name: '검수 대기' })).toBeVisible();
  else expect(sidebar.queryByRole('link', { name: '검수 대기' })).toBeNull();
});

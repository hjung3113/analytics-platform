import { cleanup, render, screen, within } from '@testing-library/react';
import { House } from 'lucide-react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupId, menuPermission, spaceId, type Permission, type Session } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider, type AccessRequestSlot, type AccessRequestState } from '@ap/kernel';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { ScreenOutlet } from '../RouteOutlet';

// A direct address to a menu whose permission this server never gives (ADR-0069, before site and room grants): the wall says so and offers
// no request, because the request page cannot ask for it. A permission the server can give keeps the request button (#3764 owner decision).
const features = { export: false, savedView: false, annotate: false, compare: false };
const entry = (id: string, path: string, label: string, permission: Permission) => ({
  id, group: groupId('overview'), path, label: { ko: label, en: label }, description: { ko: '', en: '' }, icon: House,
  permission, requiresScope: false, context: noContext, pageType: 'overview' as const, features, pageKeys: [],
});
const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'home' })],
  permissions: [menuPermission('analytics:view'), menuPermission('equipment:view')],
  groups: [{ id: groupId('overview'), space: spaceId('mars'), label: { ko: '개요', en: 'Overview' }, icon: House }],
  menus: [
    { ...entry('home', '/home', '홈', 'platform:view'), primary: true },
    entry('analysis', '/analysis', '분석 화면', menuPermission('analytics:view')),
    // Needs the requestable permission first and the never-given one as an additional requirement.
    { ...entry('composite', '/composite', '복합 화면', menuPermission('equipment:view')), additionalPermissions: [menuPermission('analytics:view')] },
    // Accepts a metric id without a version; a server that publishes no metric blocks the pair.
    { ...entry('metric', '/metric', '지표 화면', menuPermission('analytics:view')), initializesMetric: true, context: { ...noContext, metric: 'apply' as const } },
  ],
});

const pendingMounts = vi.fn();
const pendingTargets: unknown[] = [];
const slot: AccessRequestSlot = {
  Pending: ({ target, children }: { target: unknown; children: (state: AccessRequestState) => ReactNode }) => {
    pendingMounts();
    pendingTargets.push(target);
    return <>{children({ pending: null, statusHref: '/permission-requests', requestHref: '/permission-requests' })}</>;
  },
  Dialog: () => null,
};

function mount(over: Partial<Session> = {}, url = '/mars/analysis?v=1') {
  window.history.replaceState(null, '', url);
  const session: Session = { ...testSession(['platform:view']), ...over };
  return render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry} slots={{ accessRequest: slot }}>
    <main id="platform-main" tabIndex={-1}><ScreenOutlet /></main>
  </PlatformProvider></I18nProvider>);
}

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  pendingMounts.mockReset();
  pendingTargets.length = 0;
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

describe('menu wall for a permission the server never gives', () => {
  it('says the menu cannot be opened on this server, with a reason, and offers no request', () => {
    mount({ grantablePermissions: ['platform:view', 'console:access'] });
    const main = within(screen.getByRole('main'));
    expect(main.getByText('이 서버에서는 아직 열 수 없는 메뉴입니다')).toBeInTheDocument();
    expect(main.getByText(/아직 부여되지 않아 요청해도 받을 수 없습니다/)).toBeInTheDocument();
    expect(main.queryByRole('link', { name: /권한 요청/ })).toBeNull();
    expect(main.getByRole('link', { name: '홈으로' })).toBeInTheDocument();
    expect(pendingMounts).not.toHaveBeenCalled();
  });

  it('keeps the request button when the server can give the permission', () => {
    mount({ grantablePermissions: ['platform:view', 'analytics:view'] });
    const main = within(screen.getByRole('main'));
    expect(main.getByText('이 메뉴에 대한 권한이 없습니다')).toBeInTheDocument();
    expect(main.getByRole('link', { name: /권한 요청/ })).toBeInTheDocument();
    expect(main.queryByText('이 서버에서는 아직 열 수 없는 메뉴입니다')).toBeNull();
  });

  it('keeps today\'s wall when the server sends no list (mock server)', () => {
    mount();
    const main = within(screen.getByRole('main'));
    expect(main.getByText('이 메뉴에 대한 권한이 없습니다')).toBeInTheDocument();
    expect(main.getByRole('link', { name: /권한 요청/ })).toBeInTheDocument();
  });

  it('names the server limit when any missing requirement can never be given, even if the first one can', () => {
    mount({ grantablePermissions: ['platform:view', 'equipment:view'] }, '/mars/composite?v=1');
    const main = within(screen.getByRole('main'));
    expect(main.getByText('이 서버에서는 아직 열 수 없는 메뉴입니다')).toBeInTheDocument();
    expect(main.queryByRole('link', { name: /권한 요청/ })).toBeNull();
    expect(pendingMounts).not.toHaveBeenCalled();
  });

  it('asks for the first missing requirement when every missing one can be given', () => {
    mount({ grantablePermissions: ['platform:view', 'equipment:view', 'analytics:view'] }, '/mars/composite?v=1');
    expect(within(screen.getByRole('main')).getByRole('link', { name: /권한 요청/ })).toBeInTheDocument();
    expect(pendingTargets).toContainEqual({ kind: 'permission', permission: 'equipment:view' });
  });

  it('shows the server limit before the metric pair is judged, so «이 지표 쌍 지우기» never leads to a menu that cannot open', () => {
    mount({ grantablePermissions: ['platform:view'] }, '/mars/metric?v=1&metricId=CT');
    const main = within(screen.getByRole('main'));
    expect(main.getByText('이 서버에서는 아직 열 수 없는 메뉴입니다')).toBeInTheDocument();
    expect(main.queryByRole('button', { name: /지표 쌍 지우기/ })).toBeNull();
  });
});

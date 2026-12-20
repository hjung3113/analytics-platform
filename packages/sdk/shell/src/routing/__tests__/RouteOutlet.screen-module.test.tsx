import { act, cleanup, render, screen } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, expect, it, vi } from 'vitest';
import { groupId, menuPermission, spaceId } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider, screenModule } from '@ap/kernel';
import { noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { RouteOutlet } from '../RouteOutlet';
import { GlobalContextBar } from '../../context/LazyGlobalContextBar';

const contextBar = vi.hoisted(() => {
  let finish!: () => void;
  const promise = new Promise<void>(resolve => { finish = resolve; });
  return { finish, promise };
});
vi.mock('../../context/GlobalContextBar', async () => {
  await contextBar.promise;
  return { GlobalContextBar: () => <p>Fixture bar</p> };
});

const features = { export: false, savedView: false, annotate: false, compare: false };
const label = (text: string) => ({ ko: text, en: text });
const base = {
  id: 'first', primary: true, path: '/first', group: groupId('fixture'), label: label('Fixture menu'), description: label(''),
  icon: House, permission: menuPermission('platform:view'), requiresScope: false, pageType: 'overview' as const, features, pageKeys: [],
};
function fixture({ component, path = '/mars/first?v=1', gatedSpace = false, needsBar = false }: {
  component: ReturnType<typeof screenModule>;
  path?: string;
  gatedSpace?: boolean;
  needsBar?: boolean;
}) {
  const context = needsBar ? { ...noContext, time: 'apply' as const } : { ...noContext, metric: 'apply' as const };
  const registry = createRegistry({
    spaces: [testSpace({ homeMenuId: 'home', ...(gatedSpace && { permission: 'console:access' }) })],
    groups: [{ id: base.group, label: base.label, icon: House, space: spaceId('mars') }],
    permissions: [menuPermission('analytics:view')],
    menus: [
      { ...base, id: 'home', path: '/home', permission: menuPermission(gatedSpace ? 'console:access' : 'platform:view'), context: noContext },
      { ...base, primary: false, component, context, ...(!needsBar && { initializesMetric: true, permission: menuPermission('analytics:view') }) },
    ],
  });
  window.history.replaceState(null, '', path);
  const session = { ...testSession(['platform:view']), grantablePermissions: ['platform:view' as const] };
  return render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry}
    slots={needsBar ? { contextBar: <GlobalContextBar /> } : {}}><main><RouteOutlet /></main></PlatformProvider></I18nProvider>);
}
afterEach(() => { cleanup(); window.history.replaceState(null, '', '/'); });

it.each([
  ['/mars/first?from=garbage&metricId=CT', true, '주소에 쓸 수 없는 값이 있습니다'],
  ['/mars/first?v=1&metricId=CT', true, '이 업무 시스템에 들어갈 수 없습니다'],
  ['/mars/first?v=1&metricId=CT', false, '이 서버에서는 아직 열 수 없는 메뉴입니다'],
])('keeps URL, space and server-grant gates ahead of the screen (%s, gated space %s)', async (path, gatedSpace, message) => {
  const load = vi.fn(async () => ({ default: () => <p>Fixture content</p> }));
  fixture({ component: screenModule(load), path, gatedSpace });
  expect((await screen.findAllByText(message)).length).toBeGreaterThan(0);
  expect(load).not.toHaveBeenCalled();
});

it('mounts the managed screen and its built-in context bar together after the bar arrives', async () => {
  const renders = vi.fn();
  const component = screenModule(async () => ({ default: function Page() {
    renders();
    return <><h1>Fixture content</h1><GlobalContextBar /></>;
  } }));
  const { container } = fixture({ component, needsBar: true });
  await act(async () => {});
  expect(container.querySelector('main [aria-busy="true"]')).toBeInTheDocument();
  expect(renders).not.toHaveBeenCalled();
  await act(async () => { contextBar.finish(); });
  expect(screen.getByRole('heading', { name: 'Fixture content' })).toBeInTheDocument();
  expect(screen.getByText('Fixture bar')).toBeInTheDocument();
  expect(container.querySelector('main [aria-busy="true"]')).toBeNull();
});

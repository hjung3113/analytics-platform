import { lazy, type ComponentType } from 'react';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupId, spaceId } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { useMainTab } from '@ap/kernel/host';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { PlatformPage } from '@ap/components';
import { AppShell } from '../AppShell';
import { RouteOutlet } from '../../routing/RouteOutlet';

// #915: a side pane whose menu screen is a lazy chunk still loading shows its own skeleton while keeping the main screen drawn.
const features = { export: false, savedView: false, annotate: false, compare: false, board: true };
const apply = { ...noContext, time: 'apply' as const };
const entry = (id: string, path: string, over: Record<string, unknown>) => ({
  id, group: groupId('equipment'), label: { ko: id, en: id }, description: { ko: '', en: '' }, path, icon: House, permission: 'platform:view' as const,
  requiresScope: false, context: apply, pageType: 'analysis' as const, features, pageKeys: [], contextResetKeys: [], ...over,
});
function Ready() {
  return <PlatformPage><p>ready pane</p></PlatformPage>;
}
const Loading = lazy(() => new Promise<{ default: ComponentType }>(() => {}));
const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'ready' })],
  groups: [{ id: groupId('equipment'), label: { ko: '그룹', en: 'Group' }, icon: House, space: spaceId('mars') }],
  menus: [{ ...entry('ready', '/ready', { component: Ready }), primary: true }, entry('loading', '/loading', { component: Loading })],
});
const period = 'from=2026-09-01T00:00:00&to=2026-09-02T00:00:00';
let mainTab: ReturnType<typeof useMainTab>;
function Probe() { mainTab = useMainTab(); return null; }

beforeEach(() => {
  for (const name of ['localStorage', 'sessionStorage'] as const) vi.stubGlobal(name, memoryStorage());
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: vi.fn() });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

describe('a side pane whose screen is still loading (#915)', () => {
  it('shows the skeleton in that pane only and keeps the main screen drawn', async () => {
    window.history.replaceState(null, '', `/mars/ready?${period}`);
    const session = testSession(['platform:view']);
    render(
      <I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry} mainTabs>
        <Probe /><AppShell><RouteOutlet /></AppShell>
      </PlatformProvider></I18nProvider>,
    );
    expect(await screen.findByText('ready pane')).toBeInTheDocument();
    await act(async () => { mainTab.setSide({ menuId: 'loading', params: {}, query: `?${period}` }); });
    const loadingPane = document.querySelector<HTMLElement>('[data-side-screen]')!;
    expect(within(loadingPane).getByRole('status')).toHaveAttribute('aria-busy', 'true');
    expect(within(screen.getByRole('main')).queryByRole('status')).toBeNull();
    expect(screen.getByText('ready pane')).toBeInTheDocument();
  });
});

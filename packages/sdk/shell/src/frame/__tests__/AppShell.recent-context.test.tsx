import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { carrySetId, groupId, spaceId } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { useHostPlatform } from '@ap/kernel/host';
import { memoryStorage, noContext, testAdapter, testMenu, testScreen, testSession, testSpace } from '@ap/kernel/testing';
import { AppSidebar } from '../AppSidebar';

const SHARED_SET = carrySetId('shared');

const recentContextRegistry = createRegistry({
  carrySets: [{ id: SHARED_SET, pageKeys: ['managedSystem'] }],
  spaces: [testSpace({ id: spaceId('mars'), label: { ko: '분석', en: 'Analytics' }, homeMenuId: 'analysis' })],
  groups: [{ id: groupId('analytics'), label: { ko: '분석', en: 'Analysis' }, icon: House, space: spaceId('mars') }],
  menus: [
    {
      id: 'analysis',
      group: groupId('analytics'),
      primary: true,
      label: { ko: '분석 화면', en: 'Analysis' },
      description: { ko: '', en: '' },
      path: '/analysis',
      icon: House,
      component: testScreen,
      permission: 'platform:view',
      requiresScope: false,
      // Intentionally leaves line and selection unsupported to verify unregistered-on-target globals stay preserved.
      context: { ...noContext, time: 'apply' },
      pageType: 'analysis',
      features: { export: false, savedView: false, annotate: false, compare: false },
      pageKeys: ['tab', 'step1', 'managedSystem', 'returnTo'],
      contextResetKeys: ['step1'],
      drill: { levels: [{ key: 'step1', label: { ko: '1단계', en: 'Step 1' } }] },
      carrySet: SHARED_SET,
    },
    {
      id: 'other',
      group: groupId('analytics'),
      label: { ko: '다른 화면', en: 'Other' },
      description: { ko: '', en: '' },
      path: '/other',
      icon: House,
      component: testScreen,
      permission: 'platform:view',
      requiresScope: false,
      context: { ...noContext, time: 'apply', line: 'apply', selection: 'apply' },
      pageType: 'analysis',
      features: { export: false, savedView: false, annotate: false, compare: false },
      pageKeys: ['managedSystem', 'returnTo'],
      carrySet: SHARED_SET,
    },
  ],
});

let host: ReturnType<typeof useHostPlatform>;
function Probe() {
  host = useHostPlatform();
  return null;
}

function mount(initialUrl: string, registry = recentContextRegistry) {
  window.history.replaceState(null, '', initialUrl);
  const session = testSession(['platform:view']);
  const adapter = testAdapter({ session: () => session });
  return render(
    <I18nProvider>
      <PlatformProvider adapter={adapter} registry={registry}>
        <Probe />
        <AppSidebar onToggle={() => {}} />
      </PlatformProvider>
    </I18nProvider>,
  );
}

beforeEach(() => {
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: vi.fn() });
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('sidebar recent visits follow current global Context (#3504)', () => {
  it.each([
    ['a literal lone surrogate', '\uD800'],
    ['a percent-encoded lone surrogate', '%ED%A0%80'],
  ])('skips a saved route with %s and renders the following links', async (_label, segment) => {
    const menuIds = ['current', 'detail', 'first', 'second'];
    const groups = [{ id: groupId('analytics'), label: { ko: '분석', en: 'Analysis' }, icon: House, space: spaceId('mars') }];
    const registry = createRegistry({
      spaces: [testSpace({ id: spaceId('mars'), homeMenuId: 'current' })],
      groups,
      menus: menuIds.map(id => testMenu({
        id,
        group: groupId('analytics'),
        primary: id === 'current',
        path: id === 'detail' ? '/detail/:equipmentId' : `/${id}`,
        component: testScreen,
        ...(id === 'detail' ? { navHidden: true, parent: 'current' } : {}),
      })),
    });
    localStorage.setItem('platform:recent:u1', JSON.stringify([
      { menuId: 'current', url: '/mars/current?v=1', at: 4 },
      { menuId: 'detail', url: `/mars/detail/${segment}?v=1`, at: 3 },
      { menuId: 'first', url: '/mars/first?v=1', at: 2 },
      { menuId: 'second', url: '/mars/second?v=1', at: 1 },
    ]));

    mount('/mars/current?v=1', registry);

    const recent = within(await screen.findByRole('region', { name: '최근 방문' }));
    expect(host.visibleMenus.map(menu => menu.id)).toContain('detail');
    expect(recent.getAllByRole('link').map(link => link.getAttribute('href'))).toEqual([
      '/mars/current?v=1',
      '/mars/first?v=1',
      '/mars/second?v=1',
    ]);
  });

  it('shows the first five valid links in order after rejecting a visit for a mismatched menu', async () => {
    const menuIds = ['current', 'mismatched', 'third', 'fourth', 'fifth', 'sixth', 'seventh'];
    const registry = createRegistry({
      spaces: [testSpace({ id: spaceId('mars'), homeMenuId: 'current' })],
      groups: [{ id: groupId('analytics'), label: { ko: '분석', en: 'Analysis' }, icon: House, space: spaceId('mars') }],
      menus: menuIds.map(id => testMenu({
        id,
        group: groupId('analytics'),
        primary: id === 'current',
        label: { ko: id, en: id },
        path: `/${id}`,
        icon: House,
        component: testScreen,
      })),
    });
    const visits = menuIds.map((menuId, index) => ({
      menuId,
      url: `/mars/${menuId === 'mismatched' ? 'third' : menuId}?v=1`,
      at: menuIds.length - index,
    }));
    localStorage.setItem('platform:recent:u1', JSON.stringify(visits));
    mount('/mars/current?v=1', registry);

    const recent = within(await screen.findByRole('region', { name: '최근 방문' }));
    expect(host.visibleMenus.map(menu => menu.id)).toContain('mismatched');
    expect(host.readRecent()).toContainEqual(visits[1]);
    expect(recent.queryByRole('link', { name: '최근 방문: mismatched' })).toBeNull();
    expect(recent.getAllByRole('link').map(link => link.getAttribute('href'))).toEqual([
      '/mars/current?v=1',
      '/mars/third?v=1',
      '/mars/fourth?v=1',
      '/mars/fifth?v=1',
      '/mars/sixth?v=1',
    ]);
  });

  it('carries current line, equipment selection and period while restoring the menu page state (tab and drill step)', async () => {
    mount('/mars/analysis?v=1&scopeId=MEM&lineNames=L1&selectedEquipmentIds=EQ1&from=2026-09-01T00:00:00&to=2026-09-02T00:00:00&tab=summary&step1=S1');

    act(() => { host.navigate(host.linkTo('other')); });
    act(() => {
      host.setGlobal({
        lineNames: ['L2'],
        selection: ['EQ2'],
        from: '2026-10-10T00:00:00',
        to: '2026-10-11T00:00:00',
      });
    });

    const recent = await screen.findByRole('region', { name: '최근 방문' });
    const link = within(recent).getByRole('link', { name: '최근 방문: 분석 화면' });
    const href = new URL(link.getAttribute('href') ?? '', 'http://x');

    expect(href.pathname).toBe('/mars/analysis');
    expect(href.searchParams.get('scopeId')).toBe('MEM');
    expect(href.searchParams.getAll('lineNames')).toEqual(['L2']);
    expect(href.searchParams.getAll('selectedEquipmentIds')).toEqual(['EQ2']);
    expect(href.searchParams.get('from')).toBe('2026-10-10T00:00:00');
    expect(href.searchParams.get('to')).toBe('2026-10-11T00:00:00');
    expect(href.searchParams.get('tab')).toBe('summary');
    expect(href.searchParams.get('step1')).toBe('S1');

    fireEvent.click(link);

    expect(host.route?.menu.id).toBe('analysis');
    expect(host.global.scopeId).toBe('MEM');
    expect(host.global.lineNames).toEqual(['L2']);
    expect(host.global.selection).toEqual(['EQ2']);
    expect(host.global.from).toBe('2026-10-10T00:00:00');
    expect(host.global.to).toBe('2026-10-11T00:00:00');
    expect(host.pageParam('tab')).toBe('summary');
    expect(host.pageParam('step1')).toBe('S1');
  });

  it('drops carry-set keys, returnTo and expand from the saved URL and does not borrow current carry-set keys', async () => {
    const saved = '/mars/analysis?v=1&scopeId=MEM&lineNames=L1&tab=detail&managedSystem=ms-old&expand=1&returnTo=' + encodeURIComponent('/mars/other?v=1');
    localStorage.setItem('platform:recent:u1', JSON.stringify([{ menuId: 'analysis', url: saved, at: 1 }]));
    mount('/mars/other?v=1&scopeId=MEM&lineNames=L2&managedSystem=ms-current&expand=1');

    const recent = await screen.findByRole('region', { name: '최근 방문' });
    const link = within(recent).getByRole('link', { name: '최근 방문: 분석 화면' });
    const href = new URL(link.getAttribute('href') ?? '', 'http://x');

    expect(href.pathname).toBe('/mars/analysis');
    expect(href.searchParams.getAll('lineNames')).toEqual(['L2']);
    expect(href.searchParams.get('tab')).toBe('detail');
    expect(href.searchParams.has('managedSystem')).toBe(false);
    expect(href.searchParams.has('returnTo')).toBe(false);
    expect(href.searchParams.has('expand')).toBe(false);

    fireEvent.click(link);

    expect(host.route?.menu.id).toBe('analysis');
    expect(host.global.lineNames).toEqual(['L2']);
    expect(host.pageParam('tab')).toBe('detail');
    expect(host.pageParam('managedSystem')).toBeNull();
    expect(host.pageParam('returnTo')).toBeNull();
    expect(host.detailExpanded).toBe(false);
  });

  it('follows withoutSiteBound when Scope changed since the visit', async () => {
    mount('/mars/analysis?v=1&scopeId=MEM&lineNames=L1&selectedEquipmentIds=EQ1&lotIds=LOT1&from=2026-09-01T00:00:00&to=2026-09-02T00:00:00&tab=summary');

    act(() => { host.navigate(host.linkTo('other')); });
    act(() => { host.setGlobal({ scopeId: 'FOUNDRY' }); });

    const recent = await screen.findByRole('region', { name: '최근 방문' });
    const link = within(recent).getByRole('link', { name: '최근 방문: 분석 화면' });
    const href = new URL(link.getAttribute('href') ?? '', 'http://x');

    expect(href.pathname).toBe('/mars/analysis');
    expect(href.searchParams.get('scopeId')).toBe('FOUNDRY');
    expect(href.searchParams.get('from')).toBe('2026-09-01T00:00:00');
    expect(href.searchParams.get('to')).toBe('2026-09-02T00:00:00');
    expect(href.searchParams.has('lineNames')).toBe(false);
    expect(href.searchParams.has('selectedEquipmentIds')).toBe(false);
    expect(href.searchParams.has('lotIds')).toBe(false);
    expect(href.searchParams.get('tab')).toBe('summary');

    fireEvent.click(link);

    expect(host.global.scopeId).toBe('FOUNDRY');
    expect(host.global.from).toBe('2026-09-01T00:00:00');
    expect(host.global.to).toBe('2026-09-02T00:00:00');
    expect(host.global.lineNames).toBeNull();
    expect(host.global.selection).toBeNull();
    expect(host.global.lotIds).toBeNull();
    expect(host.pageParam('tab')).toBe('summary');
  });
});

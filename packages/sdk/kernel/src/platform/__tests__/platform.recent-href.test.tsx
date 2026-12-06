import { act, cleanup, render } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { carrySetId, groupId, menuPermission, spaceId, type Session, type SpaceDef } from '@ap/contracts';
import { I18nProvider } from '../../i18n';
import { PaneScreenProvider, PlatformProvider, useHostPlatform, usePlatform, useRecentLinks, type HostPlatform, type MenuPlatform } from '../platform';
import { createRegistry } from '../../registry/registry';
import { memoryStorage, noContext, testAdapter, testMenu, testScreen, testSession, testSpace } from '../../testing';

const SHARED_SET = carrySetId('shared');
const noFeatures = { export: false, savedView: false, annotate: false, compare: false };
const spaces: SpaceDef[] = [
  testSpace({ id: spaceId('mars'), homeMenuId: 'analysis' }),
  testSpace({ id: spaceId('operations'), label: { ko: '운영 콘솔', en: 'Operations' }, permission: 'console:access', homeMenuId: 'ops' }),
];
const registry = createRegistry({
  permissions: [menuPermission('analytics:view')],
  carrySets: [{ id: SHARED_SET, pageKeys: ['managedSystem'] }],
  spaces,
  groups: [
    { id: groupId('analytics'), label: { ko: '분석', en: 'Analysis' }, icon: House, space: spaceId('mars') },
    { id: groupId('admin'), label: { ko: '관리', en: 'Admin' }, icon: House, space: spaceId('operations') },
  ],
  menus: [
    {
      id: 'analysis',
      group: groupId('analytics'),
      primary: true,
      label: { ko: '분석', en: 'Analysis' },
      description: { ko: '', en: '' },
      path: '/analysis',
      icon: House,
      component: testScreen,
      permission: 'platform:view',
      requiresScope: false,
      context: { ...noContext, time: 'apply' },
      pageType: 'analysis',
      features: { ...noFeatures, board: true },
      pageKeys: ['tab', 'step1', 'tag', 'managedSystem', 'returnTo'],
      repeatedPageKeys: ['tag'],
      contextResetKeys: ['step1'],
      drill: { levels: [{ key: 'step1', label: { ko: '1단계', en: 'Step 1' } }] },
      carrySet: SHARED_SET,
    },
    {
      id: 'detail',
      group: groupId('analytics'),
      label: { ko: '상세', en: 'Detail' },
      description: { ko: '', en: '' },
      path: '/detail/:equipmentId',
      icon: House,
      component: testScreen,
      permission: 'platform:view',
      requiresScope: false,
      context: noContext,
      pageType: 'analysis',
      query: { mode: 'live' },
      features: noFeatures,
      pageKeys: ['tab', 'returnTo'],
      navHidden: true,
      parent: 'analysis',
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
      features: noFeatures,
      pageKeys: ['managedSystem', 'returnTo'],
      carrySet: SHARED_SET,
    },
    {
      id: 'ops',
      group: groupId('admin'),
      primary: true,
      label: { ko: '운영', en: 'Ops' },
      description: { ko: '', en: '' },
      path: '/ops',
      icon: House,
      component: testScreen,
      permission: 'console:access',
      requiresScope: false,
      context: noContext,
      pageType: 'management',
      features: noFeatures,
      pageKeys: [],
    },
  ],
});

let host: ReturnType<typeof useHostPlatform>;
function Probe() {
  host = useHostPlatform();
  return null;
}

function mountAt(url: string, permissions: Session['user']['permissions'] = ['platform:view'], menuRegistry = registry) {
  window.history.replaceState(null, '', url);
  const session = testSession(permissions);
  const adapter = testAdapter({ session: () => session });
  render(
    <I18nProvider>
      <PlatformProvider adapter={adapter} registry={menuRegistry}>
        <Probe />
      </PlatformProvider>
    </I18nProvider>,
  );
}

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('HostPlatform.recentHref (shared resume rule, #3504)', () => {
  it('restores exactly the stored value of a singleton constructor page key', () => {
    const menuRegistry = createRegistry({
      spaces: [testSpace()],
      groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
      menus: [testMenu({ path: '/home', pageKeys: ['constructor'], component: testScreen })],
    });
    mountAt('/mars/home?v=1', ['platform:view'], menuRegistry);

    const url = '/mars/home?v=1&constructor=stored';
    sessionStorage.setItem('platform:space-last:u1', JSON.stringify({ mars: url }));
    const href = host.recentHref({ menuId: 'home', url });

    expect(href).not.toBeNull();
    expect(new URL(href!, 'http://x').searchParams.getAll('constructor')).toEqual(['stored']);
    expect(host.spaceResume(spaceId('mars'))?.href).toBe('/mars/home?v=1&constructor=stored');
  });

  describe.each([
    ['a literal lone surrogate', '/mars/detail/\uD800?v=1'],
    ['a percent-encoded lone surrogate', '/mars/detail/%ED%A0%80?v=1'],
    ['a literal lone surrogate in a page value', '/mars/detail/EQ-42?v=1&tab=\uD800'],
    ['a percent-encoded lone surrogate in a page value', '/mars/detail/EQ-42?v=1&tab=%ED%A0%80'],
  ])('stored address with %s', (_label, url) => {
    beforeEach(() => { mountAt('/mars/other?v=1'); });

    it('returns null from recentHref', () => {
      expect(host.recentHref({ menuId: 'detail', url })).toBeNull();
    });

    it('returns null from spaceResume', () => {
      sessionStorage.setItem('platform:space-last:u1', JSON.stringify({ mars: url }));
      expect(host.spaceResume(spaceId('mars'))).toBeNull();
    });
  });

  it('agrees with spaceResume on the same stored URL, preserving current globals and own page state', () => {
    const stored = '/analysis?v=1&scopeId=OLD&lineNames=L1&selectedEquipmentIds=EQ1&from=2026-09-01T00:00:00&to=2026-09-02T00:00:00&tab=summary&step1=S1&tag=a&tag=b&managedSystem=ms-old&extra=drop&expand=1&returnTo=' + encodeURIComponent('/mars/other?v=1');
    sessionStorage.setItem('platform:space-last:u1', JSON.stringify({ mars: stored }));
    mountAt('/operations/ops?v=1&scopeId=MEM&lineNames=L2&selectedEquipmentIds=EQ2&from=2026-10-10T00:00:00&to=2026-10-11T00:00:00', ['platform:view', 'console:access']);

    const resumed = host.spaceResume(spaceId('mars'));
    const recent = host.recentHref({ menuId: 'analysis', url: stored });

    expect(recent).not.toBeNull();
    expect(recent).toBe(resumed?.href);

    const parsed = new URL(recent!, 'http://x');
    expect(parsed.pathname).toBe('/mars/analysis');
    expect(parsed.searchParams.get('scopeId')).toBe('MEM');
    expect(parsed.searchParams.getAll('lineNames')).toEqual(['L2']);
    expect(parsed.searchParams.getAll('selectedEquipmentIds')).toEqual(['EQ2']);
    expect(parsed.searchParams.get('from')).toBe('2026-10-10T00:00:00');
    expect(parsed.searchParams.get('to')).toBe('2026-10-11T00:00:00');
    expect(parsed.searchParams.get('tab')).toBe('summary');
    expect(parsed.searchParams.get('step1')).toBe('S1');
    expect(parsed.searchParams.getAll('tag')).toEqual(['a', 'b']);
    expect(parsed.searchParams.has('managedSystem')).toBe(false);
    expect(parsed.searchParams.has('extra')).toBe(false);
    expect(parsed.searchParams.has('returnTo')).toBe(false);
    expect(parsed.searchParams.has('expand')).toBe(false);
  });

  it('never borrows a same-carry-set key from the current screen', () => {
    mountAt('/mars/other?v=1&scopeId=MEM&managedSystem=ms-current');
    const href = host.recentHref({ menuId: 'analysis', url: '/mars/analysis?v=1&tab=detail&managedSystem=ms-old' });
    expect(href).toBe('/mars/analysis?v=1&scopeId=MEM&tab=detail');
  });

  it('preserves route parameters from the stored recent URL', () => {
    mountAt('/mars/other?v=1&scopeId=MEM&lineNames=L2');
    const href = host.recentHref({ menuId: 'detail', url: '/detail/EQ-42?v=1&scopeId=OLD&tab=audit&expand=1' });
    expect(href).toBe('/mars/detail/EQ-42?v=1&scopeId=MEM&lineNames=L2&tab=audit');
  });

  it('keeps current non-site-bound globals and clears old site-bound globals after a Scope change', () => {
    mountAt('/mars/other?v=1&scopeId=MEM&lineNames=L1&selectedEquipmentIds=EQ1&from=2026-09-01T00:00:00&to=2026-09-02T00:00:00');
    act(() => { host.setGlobal({ scopeId: 'FOUNDRY' }); });

    const href = host.recentHref({
      menuId: 'analysis',
      url: '/mars/analysis?v=1&scopeId=MEM&lineNames=L1&selectedEquipmentIds=EQ1&from=2026-08-01T00:00:00&to=2026-08-02T00:00:00&tab=summary',
    });
    expect(href).not.toBeNull();
    const parsed = new URL(href!, 'http://x');
    expect(parsed.searchParams.get('scopeId')).toBe('FOUNDRY');
    expect(parsed.searchParams.get('from')).toBe('2026-09-01T00:00:00');
    expect(parsed.searchParams.get('to')).toBe('2026-09-02T00:00:00');
    expect(parsed.searchParams.has('lineNames')).toBe(false);
    expect(parsed.searchParams.has('selectedEquipmentIds')).toBe(false);
    expect(parsed.searchParams.get('tab')).toBe('summary');
  });

  it.each([
    ['mismatched menuId', 'analysis', '/mars/other?v=1'],
    ['denied permission', 'ops', '/operations/ops?v=1'],
    ['unregistered path', 'analysis', '/missing?v=1'],
    ['contract error', 'analysis', '/mars/analysis?from=only'],
    ['incomplete metric pair', 'analysis', '/mars/analysis?v=1&metricId=M1'],
    ['dot segment', 'detail', '/mars/detail/%2e%2e'],
    ['protocol-relative URL', 'analysis', '//evil.example/x'],
    ['raw fragment', 'analysis', '/mars/analysis?v=1#x'],
  ])('returns null for %s', (_label, menuId, url) => {
    mountAt('/mars/other?v=1&scopeId=MEM');
    expect(host.recentHref({ menuId, url })).toBeNull();
  });

  it('stays on HostPlatform and off MenuPlatform', () => {
    expectTypeOf<HostPlatform>().toHaveProperty('recentHref');
    expectTypeOf<MenuPlatform>().not.toHaveProperty('recentHref');
  });
});

it('resolves recent links with the main Context and gives a pane a stable empty list', () => {
  window.history.replaceState(null, '', '/mars/other?v=1&scopeId=MEM&lineNames=L2');
  localStorage.setItem('platform:recent:u1', JSON.stringify([
    { menuId: 'analysis', url: '/mars/analysis?v=1&scopeId=MEM&lineNames=L1&tab=summary', at: 1 },
  ]));
  const session = testSession(['platform:view']);
  const adapter = testAdapter({ session: () => session });
  const observe = vi.fn<(mount: 'main' | 'pane', line: string | undefined, links: ReturnType<typeof useRecentLinks>) => void>();

  function RecentProbe({ mount }: { mount: 'main' | 'pane' }) {
    const { global } = usePlatform();
    observe(mount, global.lineNames?.[0], useRecentLinks());
    return null;
  }

  const tree = (line: string) => (
    <I18nProvider>
      <PlatformProvider adapter={adapter} registry={registry}>
        <RecentProbe mount="main" />
        <PaneScreenProvider paneId="recent-pane" screen={{ menuId: 'analysis', params: {}, query: `v=1&scopeId=MEM&lineNames=${line}` }} onChange={() => {}} onLeave={() => {}}>
          <RecentProbe mount="pane" />
        </PaneScreenProvider>
      </PlatformProvider>
    </I18nProvider>
  );
  const { rerender } = render(tree('L1'));
  expect(observe).toHaveBeenCalledWith('main', 'L2', [
    { menu: registry.menuById('analysis'), href: '/mars/analysis?v=1&scopeId=MEM&lineNames=L2&tab=summary', at: 1 },
  ]);
  const firstPane = observe.mock.calls.find(([mount]) => mount === 'pane');
  expect(firstPane?.[1]).toBe('L1');
  expect(firstPane?.[2]).toHaveLength(0);

  observe.mockClear();
  rerender(tree('L3'));
  const updatedPane = observe.mock.calls.filter(([mount]) => mount === 'pane').at(-1);
  expect(updatedPane).toEqual(['pane', 'L3', []]);
  expect(updatedPane?.[2]).toBe(firstPane?.[2]);
});

import { act, cleanup, render, screen } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../i18n';
import { PlatformProvider, useHostPlatform, useRecentVisits } from '../platform';
import { createRegistry, type MenuEntry, type PlatformMenuEntry } from '../../registry/registry';
import { memoryStorage, noContext, testAdapter, testSession, testSpace, testScreen } from '../../testing';
import { groupId, spaceId, type ClientErrorReport, type Session, type SpaceDef, type UsageEvent } from '@ap/contracts';

const noFeatures = { export: false, savedView: false, annotate: false, compare: false };

const spaces: SpaceDef[] = [
  testSpace({ id: spaceId('mars'), homeMenuId: 'equipment' }),
  testSpace({ id: spaceId('operations'), label: { ko: '운영 콘솔', en: 'Operations console' }, permission: 'console:access', homeMenuId: 'admin-roles' }),
];

function menu(over: Partial<PlatformMenuEntry> & Pick<PlatformMenuEntry, 'id' | 'group' | 'path' | 'permission'>): MenuEntry {
  return {
    label: { ko: over.id, en: over.id }, description: { ko: '', en: '' }, icon: House, requiresScope: false,
    context: noContext, component: testScreen, pageType: 'catalog', features: noFeatures, pageKeys: [], ...over,
  };
}

const registry = createRegistry({
  spaces,
  groups: [
    { id: groupId('equipment'), label: { ko: '설비관리', en: 'Equipment' }, icon: House, space: spaceId('mars') },
    { id: groupId('admin'), label: { ko: '관리·감사', en: 'Administration' }, icon: House, space: spaceId('operations') },
    { id: groupId('noticeVoc'), label: { ko: '공지·VOC', en: 'Notice & VOC' }, icon: House, space: null },
  ],
  menus: [
    menu({ id: 'equipment', group: groupId('equipment'), path: '/equipment', permission: 'platform:view', primary: true, label: { ko: '설비', en: 'Equipment' } }),
    menu({ id: 'admin-roles', group: groupId('admin'), path: '/admin/roles', permission: 'console:access', primary: true }),
    menu({ id: 'admin-child', group: groupId('admin'), path: '/admin/child', permission: 'platform:view' }),
    menu({ id: 'notices', group: groupId('noticeVoc'), path: '/notices', permission: 'notice:view', primary: true, label: { ko: '공지', en: 'Notices' } }),
    menu({ id: 'notices-detail', group: groupId('noticeVoc'), path: '/notices/:id', permission: 'notice:view', navHidden: true, parent: 'notices' }),
    menu({ id: 'voc', group: groupId('noticeVoc'), path: '/voc', permission: 'voc:view', label: { ko: 'VOC', en: 'VOC' } }),
  ],
});

const WITH_SPACE: Session['user']['permissions'] = ['platform:view', 'notice:view'];
const GLOBAL_ONLY: Session['user']['permissions'] = ['notice:view'];

function fixture(permissions: Session['user']['permissions']) {
  const session = testSession(permissions);
  const events: UsageEvent[] = [];
  const reports: ClientErrorReport[] = [];
  const adapter = testAdapter({
    session: () => session,
    recordUsage: async batch => { events.push(...batch); return { accepted: batch.length }; },
    reportClientError: async report => { reports.push(report); return { accepted: true }; },
  });
  return { adapter, events, reports };
}

function Probe() {
  const { currentSpace, sidebarSpace, accessibleSpaces, visibleMenus, globalMenus, resolveLink, reportError, reportShellError } = useHostPlatform();
  const recent = useRecentVisits();
  return <div>
    <p data-testid="current">{currentSpace?.id ?? 'null'}</p>
    <p data-testid="sidebar">{sidebarSpace?.id ?? 'null'}</p>
    <p data-testid="accessible">{accessibleSpaces.map(s => s.id).join(',')}</p>
    <p data-testid="visible">{visibleMenus.map(m => m.id).join(',')}</p>
    <p data-testid="global">{globalMenus.map(m => m.id).join(',')}</p>
    <p data-testid="recent">{recent.map(r => r.menuId).join(',')}</p>
    <p data-testid="notices-allowed">{String(resolveLink('notices').allowed)}</p>
    <p data-testid="child-allowed">{String(resolveLink('admin-child').allowed)}</p>
    <button type="button" data-testid="report" onClick={() => reportError(new Error('x'))}>report</button>
    <button type="button" data-testid="report-board" onClick={() => reportShellError(new Error('x'), 'board')}>report the board</button>
  </div>;
}

function mountAt(url: string, permissions: Session['user']['permissions']) {
  window.history.replaceState(null, '', url);
  const bag = fixture(permissions);
  const view = render(<I18nProvider><PlatformProvider adapter={bag.adapter} registry={registry}><Probe /></PlatformProvider></I18nProvider>);
  return { ...bag, ...view };
}

const settle = async () => { await act(async () => { await new Promise(r => setTimeout(r, 0)); }); };

beforeEach(() => {
  for (const name of ['localStorage', 'sessionStorage'] as const) {
    vi.stubGlobal(name, memoryStorage());
  }
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('global utility menus (06 §9.1)', () => {
  it('admits a global menu on menu permission alone, keeps currentSpace null, and leaves it out of the space lists', () => {
    mountAt('/notices?v=1', WITH_SPACE);
    expect(screen.getByTestId('current').textContent).toBe('null');
    expect(screen.getByTestId('notices-allowed').textContent).toBe('true');
    expect(screen.getByTestId('child-allowed').textContent).toBe('false');
    expect(screen.getByTestId('accessible').textContent).toBe('mars');
    expect(screen.getByTestId('visible').textContent).toBe('equipment');
    expect(screen.getByTestId('global').textContent).toBe('notices,notices-detail');
    expect(screen.getByTestId('sidebar').textContent).toBe('mars');
    expect(screen.getByTestId('recent').textContent).toBe('notices');
    expect(JSON.parse(localStorage.getItem('platform:recent:u1') ?? 'null')).toEqual([
      { menuId: 'notices', url: '/notices?v=1', at: expect.any(Number) },
    ]);
  });

  it('with no accessible space, sidebarSpace is null and nothing throws', async () => {
    const { events, reports, unmount } = mountAt('/notices?v=1', GLOBAL_ONLY);
    expect(screen.getByTestId('accessible').textContent).toBe('');
    expect(screen.getByTestId('sidebar').textContent).toBe('null');
    expect(screen.getByTestId('visible').textContent).toBe('');
    expect(screen.getByTestId('current').textContent).toBe('null');
    expect(screen.getByTestId('global').textContent).toBe('notices,notices-detail');
    expect(screen.getByTestId('recent').textContent).toBe('notices');

    await settle();
    expect(events).toEqual([expect.objectContaining({ name: 'entry', menuId: 'notices', spaceId: null, path: '/notices' })]);
    unmount();
    expect(events.map(e => e.name)).toEqual(['entry', 'dwell']);
    expect(events[1]).toEqual(expect.objectContaining({ name: 'dwell', menuId: 'notices', spaceId: null, path: '/notices' }));

    const again = mountAt('/notices?v=1', GLOBAL_ONLY);
    act(() => screen.getByTestId('report').click());
    expect(again.reports).toEqual([expect.objectContaining({ menuId: 'notices', spaceId: null, path: '/notices' })]);
    expect(reports).toEqual([]);
  });

  it('throws only when the registry itself declares no spaces', () => {
    const empty = createRegistry({
      spaces: [],
      groups: [{ id: groupId('noticeVoc'), label: { ko: '공지', en: 'Notice' }, icon: House, space: null }],
      menus: [menu({ id: 'notices', group: groupId('noticeVoc'), path: '/notices', permission: 'notice:view', primary: true })],
    });
    window.history.replaceState(null, '', '/notices');
    expect(() => render(<I18nProvider><PlatformProvider adapter={fixture(GLOBAL_ONLY).adapter} registry={empty}><p>ok</p></PlatformProvider></I18nProvider>))
      .toThrow(/registry declares no spaces/);
  });
});

describe('error report of the analysis board and at an address without a menu (#4641)', () => {
  it.each(['/board?v=1&sheet=2', '/equipment?v=1', '/nowhere/at-all'])('reports a failure the board says is its own under the reserved id and path, at %s', url => {
    const { reports } = mountAt(url, WITH_SPACE);
    act(() => screen.getByTestId('report-board').click());
    expect(reports).toEqual([{ correlationId: expect.stringMatching(/^client-/), menuId: 'board', spaceId: null, path: '/board', name: 'Error' }]);
  });

  // The address alone says nothing of who failed: at `/board` a rail part can fail beside a healthy board.
  it.each(['/nowhere/at-all', '/share/abc', '/board?v=1'])('sends nothing for %s, whose address names no menu, when nobody says whose failure it is', url => {
    const { reports } = mountAt(url, WITH_SPACE);
    act(() => screen.getByTestId('report').click());
    expect(reports).toEqual([]);
  });
});

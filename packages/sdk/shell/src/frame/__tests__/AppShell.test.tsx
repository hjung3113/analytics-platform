import userEvent from '@testing-library/user-event';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { DetailDrawer } from '@ap/components';
import { House, ListTodo, MessagesSquare, MessageSquarePlus, Rocket, Star } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider, PlatformProvider, createBasePathLocation, createRegistry, useI18n } from '@ap/kernel';
import { useHostPlatform, useToastList, type HostPlatform } from '@ap/kernel/host';
import type { FeatureSlot, PlatformSlots } from '@ap/kernel';
import { AppShell } from '../AppShell';
import { AppRail } from '../AppRail';
import { AppSidebar } from '../AppSidebar';
import { memoryStorage, noContext, testAdapter, testSession, testSpace, testScreen } from '@ap/kernel/testing';
import { carrySetId, groupId, menuPermission, spaceId, type ApiResponse, type GroupId, type Permission, type PlatformAdapter, type PreferencesSnapshot, type Session } from '@ap/contracts';
import { startTransition, Suspense, use, useEffect, useLayoutEffect, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';

vi.mock('../../settings/Preview', () => ({ Preview: () => <p>preview</p> }));

function menu(id: string, group: GroupId, path: string, permission: Permission) {
  return { id, group, path, permission, primary: true, label: { ko: '운영 홈', en: 'Operations home' }, description: { ko: '', en: '' }, icon: House, requiresScope: false, context: noContext, pageType: 'overview' as const, features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [] };
}
/** `homeScreen`: the home menu has a screen (a menu without one is «planned» and is never remembered as a recent visit, #1944). */
function makeRegistry(homeScreen: boolean) { return createRegistry({
  permissions: [menuPermission('equipment:view')],
  spaces: [testSpace({ id: spaceId('mars'), label: { ko: '분석', en: 'Analytics' }, subtitle: { ko: '기능 검사 전용 시스템 부제', en: 'feature fixture system subtitle' }, homeMenuId: 'home' }), testSpace({ id: spaceId('operations'), label: { ko: '운영 콘솔', en: 'Operations' }, homeMenuId: 'ops', permission: 'console:access' })],
  groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars'), hideLabelWhenSingle: true }, { id: groupId('admin'), label: { ko: '관리', en: 'Admin' }, icon: House, space: spaceId('operations') }],
  menus: [menu('ops', groupId('admin'), '/ops', 'console:access'), { id: 'home', group: groupId('overview'), primary: true, label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' }, path: '/', icon: House, permission: 'platform:view', requiresScope: false, context: noContext, pageType: 'overview', features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: ['focus', 'tab'], ...(homeScreen ? { component: testScreen } : {}) }],
}); }
const registry = makeRegistry(false);

const forbidden = { outcome: 'forbidden' as const, data: null, assessments: [], trust: null, correlationId: 'fixture' };
function adapterWith(permissions: Session['user']['permissions'] = ['platform:view']): PlatformAdapter {
  const session = testSession(permissions);
  return testAdapter({
    session: () => session,
    getEntity: async () => forbidden,
    listAnnotations: async () => forbidden,
  });
}

function sidebarRegistry(groupId: GroupId, groupLabel: string, menuIds: string[], hideLabelWhenSingle = false) {
  const menus = menuIds.map((id, index) => ({
    ...menu(id, groupId, `/${id}`, 'platform:view'),
    label: { ko: `메뉴 ${index + 1}`, en: `Menu ${index + 1}` },
    primary: index === 0,
  }));
  return createRegistry({
    permissions: [menuPermission('equipment:view')],
    spaces: [testSpace({ homeMenuId: menuIds[0] })],
    groups: [{
      id: groupId,
      label: { ko: groupLabel, en: groupLabel },
      icon: House,
      space: spaceId('mars'),
      ...(hideLabelWhenSingle ? { hideLabelWhenSingle: true } : {}),
    }],
    menus,
  });
}


beforeEach(() => {
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: vi.fn() });
  vi.stubGlobal('localStorage', memoryStorage());
  // Admitted space routes now write platform:space-last. A shared jsdom sessionStorage would make a later
  // switchSpace resume that URL instead of the space home these tests assert.
  vi.stubGlobal('sessionStorage', memoryStorage());
  window.history.replaceState(null, '', '/?v=1&scopeId=MEM&lotIds=kept');
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function FavoriteControl() {
  const { toggleFavorite } = useHostPlatform();
  return <button onClick={() => toggleFavorite('home')}>save favorite</button>;
}

function mount(permissions: Session['user']['permissions'] = ['platform:view'], shell = true, registryForRender = registry, slots: PlatformSlots = {}) {
  return render(<I18nProvider><PlatformProvider adapter={adapterWith(permissions)} registry={registryForRender} slots={{ topBarTools: <button>injected tool</button>, ...slots }}>
    {shell ? <AppShell><input aria-label="editor" /><FavoriteControl /></AppShell> : <><AppRail /><AppSidebar onToggle={() => {}} /></>}
  </PlatformProvider></I18nProvider>);
}

function openSwitcher() {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  fireEvent.click(screen.getByRole('button', { name: /^시스템 및 플랫폼 메뉴/ }));
  return screen.getByRole('dialog', { name: '시스템 및 플랫폼 메뉴' });
}

async function openUserMenu() {
  await userEvent.setup().click(within(screen.getByRole('navigation', { name: '시스템 레일' })).getByRole('button', { name: '사용자 메뉴' }));
  return screen.getByRole('menu');
}

/** The settings window, opened from the user menu, with its contents loaded. */
async function openSettings() {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const user = userEvent.setup();
  await user.click(within(await openUserMenu()).getByRole('menuitem', { name: '개인 설정' }));
  const settings = await screen.findByRole('dialog', { name: '개인 설정' });
  await within(settings).findByRole('radiogroup', { name: '움직임' });
  return { user, settings };
}

describe('rail space navigation', () => {
  it('omits all space buttons with only one accessible space and keeps global tools', () => {
    mount();
    expect(screen.queryByRole('button', { name: /^공간:/ })).toBeNull();
    const rail = screen.getByRole('navigation', { name: '시스템 레일' });
    expect(within(rail).getByRole('button', { name: '시스템 및 플랫폼 메뉴 · 현재: 분석' })).toBeTruthy();
    expect(within(rail).getByRole('button', { name: '메뉴 검색…' })).toBeTruthy();
    expect(within(rail).getByRole('button', { name: 'injected tool' })).toBeTruthy();
    expect(within(rail).getByRole('button', { name: '도움말' })).toBeTruthy();
    expect(within(rail).getByRole('button', { name: '사용자 메뉴' })).toBeTruthy();
  });

  it('uses Kernel space navigation from the switcher, preserving globals and pushing history with aria-current', async () => {
    mount(['platform:view', 'console:access']);
    const push = vi.spyOn(window.history, 'pushState');
    const dialog = openSwitcher();
    expect(within(dialog).getByRole('button', { name: /분석/ }).getAttribute('aria-current')).toBe('true');
    expect(within(dialog).getByRole('button', { name: /운영 콘솔/ }).hasAttribute('aria-current')).toBe(false);
    fireEvent.click(within(dialog).getByRole('button', { name: /운영 콘솔/ }));
    await waitFor(() => expect(window.location.pathname).toBe('/operations/ops'));
    expect(new URLSearchParams(window.location.search).get('lotIds')).toBe('kept');
    expect(new URLSearchParams(window.location.search).get('scopeId')).toBe('MEM');
    expect(push).toHaveBeenCalledTimes(1);
    // pathname changes at pushState, before React re-renders the switcher label: wait for the DOM, not the URL.
    expect(await screen.findByRole('button', { name: '시스템 및 플랫폼 메뉴 · 현재: 운영 콘솔' })).toBeTruthy();
    const rail = screen.getByRole('navigation', { name: '시스템 레일' });
    expect(within(rail).getByRole('button', { name: '관리 · 예정' }).getAttribute('aria-current')).toBe('true');
    const nav = screen.getByRole('navigation', { name: '주 메뉴' });
    expect(within(nav).queryByRole('link', { name: '홈' })).toBeNull();
    expect(within(nav).getByRole('link', { name: '운영 홈' })).toBeTruthy();
  });
});

describe('skip links (#1942)', () => {
  it('offers 메뉴로 건너뛰기 as the second Tab stop and Enter focuses the first menu link', async () => {
    mount();
    const user = userEvent.setup();
    await user.tab();
    expect(screen.getByRole('link', { name: '본문으로 건너뛰기' })).toHaveFocus();
    await user.tab();
    const skip = screen.getByRole('link', { name: '메뉴로 건너뛰기' });
    expect(skip).toHaveFocus();
    await user.keyboard('{Enter}');
    const nav = screen.getByRole('navigation', { name: '주 메뉴' });
    expect(within(nav).getAllByRole('link')[0]).toHaveFocus();
  });
});

describe('light sidebar', () => {
  it('toggles with the button and [, persists the existing key, and ignores text editing', () => {
    localStorage.setItem('platform:sidebar-collapsed:v1:u1:', 'false');
    mount();
    const open = () => document.getElementById('platform-sidebar') !== null;
    expect(open()).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '사이드바 접기' }));
    // Collapsed leaves the rail alone: no 56px menu column (#2727).
    expect(open()).toBe(false);
    expect(screen.queryByRole('navigation', { name: '주 메뉴' })).toBeNull();
    expect(localStorage.getItem('platform:sidebar-collapsed:v1:u1:')).toBe('true');
    fireEvent.keyDown(window, { key: '[' });
    expect(open()).toBe(true);
    expect(localStorage.getItem('platform:sidebar-collapsed:v1:u1:')).toBe('false');
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'editor' }), { key: '[' });
    expect(open()).toBe(true);
    cleanup();
    mount();
    expect(open()).toBe(true);
  });

  it('hands focus to the rail button that reopens the sidebar when «사이드바 접기» closes it (#2727)', () => {
    localStorage.setItem('platform:sidebar-collapsed:v1:u1:', 'false');
    mount();
    const collapse = screen.getByRole('button', { name: '사이드바 접기' });
    collapse.focus();
    fireEvent.click(collapse);
    const reopen = document.activeElement as HTMLElement;
    expect(reopen.closest('nav')).toHaveAttribute('aria-label', '시스템 레일');
    expect(reopen).toHaveAttribute('aria-current', 'true');
    expect(reopen).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(reopen);
    expect(document.getElementById('platform-sidebar')).not.toBeNull();
    expect(document.activeElement).toBe(reopen);
    expect(reopen).toHaveAttribute('aria-expanded', 'true');
  });

  it('uses the existing viewport default only when no persisted value exists', () => {
    const open = (width: number) => { Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: width }); const shown = mount().container.querySelector('#platform-sidebar') !== null; cleanup(); return shown; };
    expect(open(1199)).toBe(false);
    expect(open(1200)).toBe(true);
    // The 1280px laptop starts open (#1944); a saved choice still wins at any width.
    expect(open(1280)).toBe(true);
    localStorage.setItem('platform:sidebar-collapsed:v1:u1:', 'true');
    expect(open(1280)).toBe(false);
  });

  it('marks a menu without a screen as planned in the sidebar', () => {
    localStorage.setItem('platform:sidebar-collapsed:v1:u1:', 'false');
    mount();
    expect(within(screen.getByRole('navigation', { name: '주 메뉴' })).getAllByText('예정').length).toBeGreaterThan(0);
  });

  it('renders flat sections, favorites and recent links following current Context without a menu filter', async () => {
    localStorage.setItem('platform:sidebar-collapsed:v1:u1:', 'false');
    localStorage.setItem('platform:favorites:u1', JSON.stringify(['ops']));
    localStorage.setItem('platform:recent:u1', JSON.stringify([{ menuId: 'ops', url: '/ops?v=1&scopeId=MEM', at: 1 }]));
    mount(['platform:view'], true, makeRegistry(true));
    const nav = screen.getByRole('navigation', { name: '주 메뉴' });
    expect(within(nav).queryByRole('link', { name: /운영 홈/ })).toBeNull();
    expect(within(nav).getByRole('group', { name: '개요' })).toBeTruthy();
    expect(within(nav).queryByRole('textbox')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'save favorite' }));
    const favorites = screen.getByRole('region', { name: '즐겨찾기' });
    expect(within(favorites).getByRole('link', { name: '홈' })).toBeTruthy();
    const recent = await screen.findByRole('region', { name: '최근 방문' });
    const recentHref = within(recent).getByRole('link', { name: '최근 방문: 홈' }).getAttribute('href')!;
    expect(recentHref).toContain('/mars/home');
    expect(recentHref).toContain('scopeId=MEM');
    expect(recentHref).toContain('lotIds=kept');
    expect(within(recent).queryByRole('link', { name: /운영 홈/ })).toBeNull();
  });
});

describe('declared single-menu sidebar group labels', () => {
  it('omits the label for a non-overview group when declared and showing one menu', () => {
    const view = sidebarRegistry(groupId('equipment'), '설비관리', ['equipment-home'], true);
    mount(['platform:view'], false, view);

    const group = screen.getByRole('group', { name: '설비관리' });
    expect(within(group).queryByText('설비관리')).toBeNull();
    expect(within(group).getByRole('link', { name: '메뉴 1' })).toBeTruthy();
  });

  it('shows the label for overview when the group has no declaration', () => {
    const view = sidebarRegistry(groupId('overview'), '운영 개요', ['overview-home']);
    mount(['platform:view'], false, view);

    const group = screen.getByRole('group', { name: '운영 개요' });
    expect(within(group).getByText('운영 개요')).toBeTruthy();
  });

  it('shows the label for a declared group when two menus are visible', () => {
    const view = sidebarRegistry(groupId('equipment'), '설비관리', ['equipment-home', 'equipment-list'], true);
    mount(['platform:view'], false, view);

    const group = screen.getByRole('group', { name: '설비관리' });
    expect(within(group).getByText('설비관리')).toBeTruthy();
    expect(within(group).getAllByRole('link')).toHaveLength(2);
  });
});


describe('primary navigation boundary (#194 FIX1)', () => {
  it.each([false, true])('keeps favorite and recent links outside the registry menu tree (collapsed=%s)', async collapsed => {
    localStorage.setItem('platform:sidebar-collapsed:v1:u1:', collapsed ? 'true' : 'false');
    localStorage.setItem('platform:favorites:u1', JSON.stringify(['home', 'ops']));
    localStorage.setItem('platform:recent:u1', JSON.stringify([{ menuId: 'home', url: '/?v=1&scopeId=MEM&lotIds=previous' }, { menuId: 'ops', url: '/ops' }]));
    mount(['platform:view'], true, makeRegistry(true));
    if (collapsed) {
      expect(screen.queryByRole('navigation', { name: '주 메뉴' })).toBeNull();
      expect(screen.queryByRole('region', { name: '즐겨찾기' })).toBeNull();
      expect(screen.queryByRole('region', { name: '최근 방문' })).toBeNull();
      return;
    }
    const primary = screen.getByRole('navigation', { name: '주 메뉴' });
    const favorites = screen.getByRole('region', { name: '즐겨찾기' });
    const recent = await screen.findByRole('region', { name: '최근 방문' });
    expect(within(favorites).getByRole('link', { name: '홈' })).not.toHaveAttribute('aria-current');
    expect(favorites.querySelector('[data-current-marker]')).toBeNull();
    expect(recent.querySelector('[data-current-marker]')).toBeNull();
    // Only the primary nav marks the home menu (the rail has no logo link any more); favorites and recent still do not.
    expect(document.querySelectorAll('a[aria-current=page]')).toHaveLength(1);
    // Match by substring, like Playwright's default name matching in the contract suite.
    expect(within(primary).getAllByRole('link', { name: /홈/ })).toHaveLength(1);
    expect(within(primary).getAllByRole('link')).toHaveLength(1);
    expect(primary.contains(favorites)).toBe(false);
    expect(primary.contains(recent)).toBe(false);
    expect(within(primary).queryByRole('link', { name: /최근 방문/ })).toBeNull();
    expect(within(favorites).getByRole('link', { name: '홈' })).toBeTruthy();
    expect(within(recent).getByRole('link', { name: '최근 방문: 홈' })).toBeTruthy();
    expect(within(favorites).queryByRole('link', { name: /운영 홈/ })).toBeNull();
    expect(within(recent).queryByRole('link', { name: /운영 홈/ })).toBeNull();
  });
});


describe('shell accessibility (#194 FIX2)', () => {
  it('uses no sidebar space for empty favorites while keeping recent guidance', () => {
    window.history.replaceState(null, '', '/unregistered?v=1');
    localStorage.setItem('platform:sidebar-collapsed:v1:u1:', 'false');
    mount();
    expect(screen.queryByRole('region', { name: '즐겨찾기' })).toBeNull();
    const recent = screen.getByRole('region', { name: '최근 방문' });
    expect(within(recent).getByText('최근 방문한 화면이 없습니다.')).toBeTruthy();
    expect(within(recent).queryByRole('link')).toBeNull();
  });

  it('shows the favorites section when the first favorite is added and removes it with the last', () => {
    localStorage.setItem('platform:sidebar-collapsed:v1:u1:', 'false');
    mount();
    expect(screen.queryByRole('region', { name: '즐겨찾기' })).toBeNull();
    const toggle = screen.getByRole('button', { name: 'save favorite' });
    fireEvent.click(toggle);
    expect(within(screen.getByRole('region', { name: '즐겨찾기' })).getByRole('link', { name: '홈' })).toBeTruthy();
    fireEvent.click(toggle);
    expect(screen.queryByRole('region', { name: '즐겨찾기' })).toBeNull();
  });

  it('wraps the recent empty-state guidance at word boundaries', () => {
    window.history.replaceState(null, '', '/unregistered?v=1');
    localStorage.setItem('platform:sidebar-collapsed:v1:u1:', 'false');
    mount();
    expect(within(screen.getByRole('region', { name: '최근 방문' })).getByText('최근 방문한 화면이 없습니다.')).toHaveClass('break-keep');
  });

  it('keeps the language choice in the settings window of the user menu, which stays open after switching', async () => {
    mount();
    expect(within(screen.getByRole('navigation', { name: '시스템 레일' })).queryByRole('button', { name: /언어|Language/ })).toBeNull();
    const { user, settings } = await openSettings();
    await user.click(within(settings).getByRole('radio', { name: 'English' }));
    expect(settings).toBeInTheDocument();
    expect(within(settings).getByRole('radiogroup', { name: 'Language' })).toBeInTheDocument();
    expect(document.documentElement.lang).toBe('en');
  });

  it.each([
    ['follow', '컴퓨터 설정 따르기', 'Follow computer setting'],
    ['on', '움직임 켜기', 'Turn on motion'],
    ['reduce', '움직임 줄이기', 'Reduce motion'],
  ])('marks the stored %s motion choice in both languages', async (choice, koreanName, englishName) => {
    localStorage.setItem('platform:motion', choice);
    mount();
    const { user, settings } = await openSettings();
    const chosen = (group: string) => within(within(settings).getByRole('radiogroup', { name: group })).getByRole('radio', { checked: true });
    expect(chosen('움직임')).toHaveAccessibleName(koreanName);
    await user.click(within(settings).getByRole('radio', { name: 'English' }));
    expect(chosen('Motion')).toHaveAccessibleName(englishName);
  });

  it('gives the settings row a hidden leading icon sized and spaced like the sign-out icon', async () => {
    mount();
    const menu = await openUserMenu();
    const icons = [/^개인 설정/, /^로그아웃/].map(name => within(menu).getByRole('menuitem', { name }).firstElementChild);
    for (const icon of icons) {
      expect(icon).toHaveClass('mr-2', 'size-3.5');
      expect(icon).toHaveAttribute('aria-hidden', 'true');
    }
  });

  it('updates the marked motion choice when the account preference arrives', async () => {
    let resolveAccount!: (response: ApiResponse<PreferencesSnapshot>) => void;
    const read = new Promise<ApiResponse<PreferencesSnapshot>>(resolve => { resolveAccount = resolve; });
    const adapter = testAdapter({ readPreferences: () => read });
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry} serverPreferences>
      <AppShell><input aria-label="editor" /></AppShell>
    </PlatformProvider></I18nProvider>);
    const { settings } = await openSettings();
    expect(within(settings).getByRole('radio', { name: '컴퓨터 설정 따르기' })).toBeChecked();
    resolveAccount({ outcome: 'ok', data: { values: { motion: 'reduce' }, importedAt: '2026-10-29T00:00:00Z' }, assessments: [], trust: null, correlationId: 'fixture' });
    await waitFor(() => expect(within(settings).getByRole('radio', { name: '움직임 줄이기' })).toBeChecked());
  });

  it('opens the settings from the user menu with the keyboard, moves between motion choices with arrows, and closes with Escape', async () => {
    mount();
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    const user = userEvent.setup();
    const profile = screen.getByRole('button', { name: '사용자 메뉴' });
    await act(() => profile.focus());
    await user.keyboard('{Enter}{Home}');
    expect(screen.getByRole('menuitem', { name: '개인 설정' })).toHaveFocus();
    await user.keyboard('{Enter}');
    const follow = await screen.findByRole('radio', { name: '컴퓨터 설정 따르기' });
    await act(() => follow.focus());
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('radio', { name: '움직임 켜기' })).toHaveFocus();
    await user.keyboard('{ArrowUp}');
    expect(follow).toHaveFocus();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '개인 설정' })).not.toBeInTheDocument());
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(profile).toHaveFocus();
  });

  it('keeps the settings open and marks the new motion choice after selection', async () => {
    mount();
    const { user, settings } = await openSettings();
    const follow = within(settings).getByRole('radio', { name: '컴퓨터 설정 따르기' });
    const reduce = within(settings).getByRole('radio', { name: '움직임 줄이기' });
    expect(follow).toBeChecked();
    await user.click(reduce);
    expect(settings).toBeInTheDocument();
    expect(reduce).toBeInTheDocument();
    expect(reduce).toBeChecked();
    expect(follow).not.toBeChecked();
    expect(localStorage.getItem('platform:motion')).toBe('reduce');
  });

  it('marks only the current menu and section with a persistent shape, and keeps groups out of region/headings', async () => {
    localStorage.setItem('platform:sidebar-collapsed:v1:u1:', 'false');
    mount(['platform:view', 'console:access']);
    const primary = screen.getByRole('navigation', { name: '주 메뉴' });
    const home = within(primary).getByRole('link', { name: '홈' });
    expect(home.querySelector('[data-current-marker]')).toHaveAttribute('aria-hidden', 'true');
    expect(home.querySelector('[data-current-marker]')).toHaveClass('w-0.5');
    expect(within(primary).getByText('예정')).toHaveClass('text-text-secondary');
    expect(within(primary).queryByRole('region')).toBeNull();
    expect(within(primary).queryByRole('heading')).toBeNull();
    const rail = screen.getByRole('navigation', { name: '시스템 레일' });
    // aria-current="page" is the current menu only; the section button says "true" (06 §26).
    expect(home.getAttribute('aria-current')).toBe('page');
    expect(within(rail).getByRole('button', { name: '개요 · 예정' }).getAttribute('aria-current')).toBe('true');
    expect(within(rail).getByRole('button', { name: '개요 · 예정' }).querySelector('[data-current-marker]')).toHaveClass('w-0.5');
    expect(within(rail).queryByRole('button', { name: '관리 · 예정' })).toBeNull();
    fireEvent.click(within(openSwitcher()).getByRole('button', { name: /운영 콘솔/ }));
    await waitFor(() => expect(within(screen.getByRole('navigation', { name: '시스템 레일' })).getByRole('button', { name: '관리 · 예정' }).querySelector('[data-current-marker]')).toBeTruthy());
    expect(within(screen.getByRole('navigation', { name: '시스템 레일' })).queryByRole('button', { name: '개요 · 예정' })).toBeNull();
    expect(within(screen.getByRole('navigation', { name: '주 메뉴' })).getByRole('link', { name: '운영 홈' }).querySelector('[data-current-marker]')).toBeTruthy();
  });
});


describe('CommandPalette text pairings (DESIGN.md)', () => {
  it('keeps the sunken navigation hint readable', async () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: '메뉴 검색…' }));
    const hint = await screen.findByText(/이동 시 전역 Context를 보존합니다/);
    expect(hint.className).toContain('bg-surface-sunken');
    expect(hint.className).toContain('text-text-secondary');
    expect(hint.className).not.toContain('text-text-muted');
  });

  it('keeps active option metadata readable through keyboard selection', async () => {
    mount(['platform:view', 'console:access']);
    fireEvent.click(screen.getByRole('button', { name: '메뉴 검색…' }));
    const input = await screen.findByRole('combobox');
    const activeMetadata = () => {
      const option = screen.getAllByRole('option').find(row => row.getAttribute('aria-selected') === 'true')!;
      expect(option.className).toContain('bg-accent-primary-soft');
      const metadata = within(option).getByText(/ · /);
      expect(metadata.className).toContain('text-text-secondary');
      expect(metadata.className).not.toContain('text-text-muted');
    };
    activeMetadata();
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    activeMetadata();
  });
});

function DetailPage() {
  const { pageParam, setPage } = useHostPlatform();
  return <><button onClick={() => setPage({ focus: 'entity' })}>open detail</button>
    {pageParam('focus') && <DetailDrawer title="Detail" onClose={() => setPage({ focus: null })}
      tab={pageParam('tab') ?? undefined} onTabChange={tab => setPage({ tab })}
      tabs={[{ id: 'a', label: 'Attributes', content: 'content' }, { id: 'audit', label: 'Audit', content: 'audit content' }]} />}</>;
}

it('owns a full-height named aside beside main, with a clamped theme width and hidden host when empty', () => {
  const view = render(<I18nProvider><PlatformProvider adapter={adapterWith()} registry={registry}>
    <AppShell><DetailPage /></AppShell>
  </PlatformProvider></I18nProvider>);
  const slot = view.container.querySelector<HTMLElement>('aside[aria-label="상세 패널"]')!;
  expect(slot.hidden).toBe(true);
  expect(screen.queryByRole('complementary', { name: '상세 패널' })).toBeNull();
  const main = screen.getByRole('main');
  expect(slot.classList.contains('w-0')).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'open detail' }));
  expect(slot.hidden).toBe(false);
  expect(screen.getByRole('complementary', { name: '상세 패널' })).toBe(slot);
  expect(slot.classList.contains('w-[clamp(360px,var(--detail-panel-width,440px),520px)]')).toBe(true);
  expect(slot.classList.contains('min-w-[360px]')).toBe(true);
  expect(slot.classList.contains('max-w-[520px]')).toBe(true);
  expect(slot.classList.contains('border-l')).toBe(true);
  expect(slot.classList.contains('h-full')).toBe(true);
  expect(slot.classList.contains('shrink-0')).toBe(true);
  expect(main.parentElement?.parentElement?.parentElement).toBe(slot.parentElement); // main sits in the board window's area box (893d2)
  expect(slot.contains(screen.getByRole('dialog', { name: 'Detail' }))).toBe(true);
  expect(main.contains(screen.getByRole('dialog'))).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: '상세 닫기' }));
  expect(slot.classList.contains('w-0')).toBe(true);
  expect(slot.classList.contains('border-l-0')).toBe(true);
  expect(slot.childElementCount).toBe(0);
  expect(slot.hidden).toBe(true);
  expect(screen.queryByRole('complementary', { name: '상세 패널' })).toBeNull();
});

it('opens the named slot and selected tab from URL focus/tab and clears focus on Esc', () => {
  window.history.replaceState(null, '', '/?v=1&focus=entity&tab=audit');
  render(<I18nProvider><PlatformProvider adapter={adapterWith()} registry={registry}>
    <AppShell><DetailPage /></AppShell>
  </PlatformProvider></I18nProvider>);
  expect(screen.getByRole('tab', { name: 'Audit' }).getAttribute('aria-selected')).toBe('true');
  const close = screen.getByRole('button', { name: '상세 닫기' });
  // First load restores the panel and leaves focus where the browser put it (ADR-0032).
  expect(close).not.toBe(document.activeElement);
  close.focus();
  fireEvent.keyDown(close, { key: 'Escape' });
  expect(new URLSearchParams(window.location.search).has('focus')).toBe(false);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.getByRole('main')).toBe(document.activeElement);
  for (const token of ['focus-visible:ring-2', 'focus-visible:ring-inset', 'focus-visible:ring-focus-ring']) {
    expect(screen.getByRole('main').classList.contains(token)).toBe(true);
  }
});

const feedbackSlot: FeatureSlot = {
  entriesFor: spaceId => spaceId === 'mars' ? [
    { key: 'task', icon: ListTodo, label: { ko: 'Task', en: 'Task' }, menuId: 'home' },
    { key: 'voc-create', icon: MessageSquarePlus, label: { ko: 'VOC 등록', en: 'File a VOC' }, menuId: 'home' },
  ] : spaceId === 'operations' ? [] : null,
};

function globalShellRegistry(equipmentPermission: Permission = 'platform:view', { withSidebarHidden = false } = {}) {
  return createRegistry({
    platformHomeMenuId: 'home',
    permissions: [menuPermission('equipment:view')],
    spaces: [
      testSpace({ id: spaceId('mars'), label: { ko: '분석', en: 'Analytics' }, homeMenuId: 'equipment' }),
      testSpace({ id: spaceId('operations'), label: { ko: '운영 콘솔', en: 'Operations' }, homeMenuId: 'ops', permission: 'console:access' }),
    ],
    groups: [
      { id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: null },
      { id: groupId('equipment'), label: { ko: '설비', en: 'Equipment' }, icon: House, space: spaceId('mars') },
      { id: groupId('admin'), label: { ko: '관리', en: 'Admin' }, icon: House, space: spaceId('operations') },
    ],
    menus: [
      { id: 'home', group: groupId('overview'), primary: true, label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' }, path: '/', icon: House, permission: 'platform:view', requiresScope: false, context: noContext, pageType: 'overview', features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [] },
      ...(withSidebarHidden ? [
        { ...menu('hidden-global', groupId('overview'), '/hidden-global', 'platform:view'), primary: false, label: { ko: 'hidden-global', en: 'hidden-global' }, sidebarHidden: true },
        { ...menu('hidden-space', groupId('equipment'), '/hidden-space', equipmentPermission), primary: false, label: { ko: 'hidden-space', en: 'hidden-space' }, sidebarHidden: true },
      ] : []),
      menu('equipment', groupId('equipment'), '/equipment', equipmentPermission),
      menu('ops', groupId('admin'), '/ops', 'console:access'),
    ],
  });
}

function logoRegistry() {
  return createRegistry({
    platformHomeMenuId: 'home',
    permissions: [menuPermission('equipment:view')],
    spaces: [testSpace({ homeMenuId: 'equipment' })],
    groups: [
      { id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: null },
      { id: groupId('noticeVoc'), label: { ko: '공지', en: 'Notices' }, icon: House, space: null },
      { id: groupId('equipment'), label: { ko: '설비', en: 'Equipment' }, icon: House, space: spaceId('mars') },
    ],
    menus: [
      { id: 'home', group: groupId('overview'), primary: true, label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' }, path: '/', icon: House, permission: 'platform:view', requiresScope: false, context: noContext, pageType: 'overview', features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [] },
      { id: 'notices', group: groupId('noticeVoc'), primary: true, label: { ko: '공지', en: 'Notices' }, description: { ko: '', en: '' }, path: '/notices', icon: House, permission: 'notice:view', requiresScope: false, context: noContext, pageType: 'overview', features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [] },
      menu('equipment', groupId('equipment'), '/equipment', 'platform:view'),
    ],
  });
}

describe('workspace shell layout (15 §3.1)', () => {
  it('offers the platform home inside the switcher, not as a rail logo link, and shows a plain mark when / is unregistered', () => {
    mount(['platform:view'], true, logoRegistry());
    const rail = screen.getByRole('navigation', { name: '시스템 레일' });
    expect(within(rail).queryByRole('link', { name: '플랫폼 홈' })).toBeNull();
    const home = within(within(openSwitcher()).getByRole('navigation', { name: '플랫폼 메뉴' })).getByRole('link', { name: '홈' });
    expect(home.getAttribute('href')).toMatch(/^\//);
    expect(screen.queryByRole('link', { name: '플랫폼 홈' })).toBeNull();
    cleanup();
    mount(['platform:view'], false, sidebarRegistry(groupId('equipment'), '설비관리', ['equipment-home']));
    openSwitcher();
    expect(screen.queryByRole('link', { name: '홈' })).toBeNull();
    expect(screen.queryByRole('navigation', { name: '플랫폼 메뉴' })).toBeNull();
  });

  it('omits the switcher home link when / is registered but cannot be opened', () => {
    window.history.replaceState(null, '', '/?v=1');
    mount(['notice:view'], true, logoRegistry());
    expect(screen.getByRole('button', { name: '시스템 및 플랫폼 메뉴' })).toBeTruthy();
    openSwitcher();
    expect(screen.queryByRole('link', { name: '홈' })).toBeNull();
    expect(screen.queryByRole('link', { name: '플랫폼 홈' })).toBeNull();
  });

  it.each([
    ['home', '/?v=1', '시스템 및 플랫폼 메뉴'],
    ['notices', '/notices?v=1', '시스템 및 플랫폼 메뉴'],
    ['space', '/equipment?v=1', '시스템 및 플랫폼 메뉴 · 현재: 분석'],
  ])('names the switcher by the current system only inside a space (%s)', (_label, url, name) => {
    window.history.replaceState(null, '', url);
    mount(['platform:view', 'notice:view'], true, logoRegistry());
    const rail = screen.getByRole('navigation', { name: '시스템 레일' });
    expect(within(rail).getByRole('button', { name })).toBeTruthy();
    expect(within(rail).queryByRole('link', { name: '플랫폼 홈' })).toBeNull();
    expect(rail.querySelector('a[aria-current]')).toBeNull();
  });

  it('draws each feature entry with the icon the slot passes, whatever its key (ADR-0072)', () => {
    mount(['platform:view'], true, registry, { features: { entriesFor: id => id === 'mars' ? [
      { key: 'first', icon: Star, label: { ko: '첫째', en: 'First' }, menuId: 'home' },
      { key: 'task', icon: Rocket, label: { ko: '둘째', en: 'Second' }, menuId: 'home' },
    ] : null } });
    const block = screen.getByRole('navigation', { name: '기능 · 분석' });
    const [first, second] = within(block).getAllByRole('link').map(link => link.querySelector('svg')!);

    expect(first.classList.contains('lucide-star')).toBe(true);
    expect(second.classList.contains('lucide-rocket')).toBe(true);
  });

  it('renders feature entries in slot order outside the scroll region', () => {
    mount(['platform:view', 'features:access'], true, registry, { features: feedbackSlot });
    const block = screen.getByRole('navigation', { name: '기능 · 분석' });
    const scroll = document.querySelector('.shell-scroll');
    expect(scroll?.contains(block)).toBe(false);
    const links = within(block).getAllByRole('link');
    expect(links.map(link => link.getAttribute('aria-label'))).toEqual([
      'Task · 분석, 기능',
      'VOC 등록 · 분석, 기능',
    ]);
    expect([block.getAttribute('aria-label'), ...links.map(link => link.getAttribute('aria-label'))].join(' ')).not.toContain('기능 검사 전용 시스템 부제');
    for (const link of links) {
      expect(link.hasAttribute('target')).toBe(false);
      expect(link.hasAttribute('aria-current')).toBe(false);
      expect(link.querySelectorAll('svg')).toHaveLength(1);
    }
    expect(within(block).queryByText('기능 화면으로 이동합니다')).toBeNull();
  });

  it('draws no feature block while the sidebar is collapsed (#2727)', () => {
    localStorage.setItem('platform:sidebar-collapsed:v1:u1:', 'true');
    mount(['platform:view'], true, registry, { features: feedbackSlot });
    expect(screen.queryByRole('navigation', { name: /^기능/ })).toBeNull();
  });

  describe('in-shell VOC entry (#760, ADR-0081 decision 7)', () => {
    const featureRegistry = createRegistry({
      permissions: [menuPermission('equipment:view')],
      spaces: registry.spaces,
      groups: registry.groups,
      menus: [...registry.menus, { ...menu('feature-inbox', groupId('overview'), '/operations/vocs', 'platform:view'), primary: false, pageKeys: ['managedSystem', 'returnTo'] }],
    });
    const SYSTEM = '4f1b2c3d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
    const vocEntry = { key: 'voc', icon: MessagesSquare, label: { ko: 'VOC', en: 'VOC' }, menuId: 'feature-inbox', page: { managedSystem: SYSTEM } };
    const taskEntry = { key: 'task', icon: ListTodo, label: { ko: 'Task', en: 'Task' }, menuId: 'home' };
    const slotOf = (entries: FeatureSlot['entriesFor'] extends (...args: never[]) => infer R ? R : never, permission?: Permission): FeatureSlot => ({ entriesFor: id => id === 'mars' ? entries : null, ...(permission ? { permission } : {}) });

    it('opens VOC in the same tab with only v, managedSystem and returnTo; omits the redundant caption', () => {
      window.history.replaceState(null, '', '/mars/home?v=1&from=2026-10-01T00:00:00&to=2026-10-02T00:00:00&scopeId=MEM');
      mount(['platform:view', 'features:access'], true, featureRegistry, { features: slotOf([vocEntry, taskEntry], 'features:access') });
      const block = screen.getByRole('navigation', { name: '기능 · 분석' });
      const [voc, task] = within(block).getAllByRole('link');
      expect(voc.getAttribute('aria-label')).toBe('VOC · 분석, 기능');
      expect(voc.hasAttribute('target')).toBe(false);
      expect(voc.querySelectorAll('svg')).toHaveLength(1);
      const href = new URL(voc.getAttribute('href')!, 'http://x');
      expect(href.pathname).toBe('/mars/feature-inbox');
      expect([...href.searchParams.keys()].sort()).toEqual(['managedSystem', 'returnTo', 'v']);
      expect(href.searchParams.get('managedSystem')).toBe(SYSTEM);
      expect(href.searchParams.get('returnTo')).toBe('/mars/home?v=1&from=2026-10-01T00:00:00&to=2026-10-02T00:00:00&scopeId=MEM');
      expect(task.getAttribute('aria-label')).toBe('Task · 분석, 기능');
      expect(task.hasAttribute('target')).toBe(false);
      expect(within(block).queryByText('기능 화면으로 이동합니다')).toBeNull();
    });

    it('omits the caption and the VOC link opens the registered menu', () => {
      mount(['platform:view', 'features:access'], true, featureRegistry, { features: slotOf([vocEntry]) });
      const block = screen.getByRole('navigation', { name: '기능 · 분석' });
      expect(within(block).queryByText('기능 화면으로 이동합니다')).toBeNull();
      expect(within(block).getByRole('link', { name: 'VOC · 분석, 기능' }).getAttribute('href')).toContain('/mars/feature-inbox');
    });

    it('draws no block at all without the slot permission, and both entries with names with it', () => {
      mount(['platform:view'], true, featureRegistry, { features: slotOf([vocEntry, taskEntry], 'features:access') });
      expect(screen.queryByRole('navigation', { name: /^기능/ })).toBeNull();
      cleanup();
      mount(['platform:view', 'features:access'], true, featureRegistry, { features: slotOf([vocEntry, taskEntry], 'features:access') });
      const block = screen.getByRole('navigation', { name: '기능 · 분석' });
      expect(within(block).getAllByRole('link').map(link => link.getAttribute('aria-label'))).toEqual(['VOC · 분석, 기능', 'Task · 분석, 기능']);
    });

    it('omits an in-shell entry whose menu the user cannot open', () => {
      mount(['platform:view'], true, featureRegistry, { features: slotOf([{ ...vocEntry, menuId: 'ops' }, taskEntry]) });
      const block = screen.getByRole('navigation', { name: '기능 · 분석' });
      expect(within(block).getAllByRole('link').map(link => link.getAttribute('aria-label'))).toEqual(['Task · 분석, 기능']);
    });
  });

  it.each([
    ['null', null],
    ['empty', [] as const],
  ])('omits the block when entriesFor returns %s', (_label, entries) => {
    mount(['platform:view'], true, registry, { features: { entriesFor: () => entries } });
    expect(screen.queryByRole('navigation', { name: /^기능/ })).toBeNull();
  });

  it('hides the sidebar, the rail sections and the current card on a global screen', () => {
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
    mount(['platform:view', 'console:access'], true, globalShellRegistry());
    expect(screen.queryByRole('navigation', { name: '주 메뉴' })).toBeNull();
    expect(screen.queryByRole('group', { name: '시스템 섹션' })).toBeNull();
    const dialog = openSwitcher();
    expect(within(dialog).getByRole('button', { name: /분석/ }).hasAttribute('aria-current')).toBe(false);
    expect(within(dialog).getByRole('button', { name: /운영 콘솔/ }).hasAttribute('aria-current')).toBe(false);
  });

  it('draws the platform sidebar instead of the business one when no space is accessible', () => {
    window.history.replaceState(null, '', '/?v=1');
    mount(['platform:view'], true, globalShellRegistry(menuPermission('equipment:view')));
    expect(screen.queryByRole('navigation', { name: '주 메뉴' })).toBeNull();
    expect(screen.getByRole('navigation', { name: '플랫폼 메뉴' })).toBeTruthy();
  });

  it('excludes sidebar-only hidden items from fallback and platform navigation', () => {
    window.history.replaceState(null, '', '/unregistered?v=1');
    const first = mount(['platform:view'], true, globalShellRegistry('platform:view', { withSidebarHidden: true }));
    const fallback = within(screen.getByRole('navigation', { name: '주 메뉴' }));
    expect(fallback.queryByRole('link', { name: 'hidden-space' })).toBeNull();
    cleanup();

    window.history.replaceState(null, '', '/?v=1');
    mount(['platform:view'], true, globalShellRegistry(menuPermission('equipment:view'), { withSidebarHidden: true }));
    const platform = within(screen.getByRole('navigation', { name: '플랫폼 메뉴' }));
    expect(platform.getByRole('link', { name: '홈' })).toBeVisible();
    expect(platform.queryByRole('link', { name: 'hidden-global' })).toBeNull();
  });

  it('keeps the fallback sidebar on an unmatched path and still withholds the rail sections, the current card and the feature block', () => {
    window.history.replaceState(null, '', '/unregistered?v=1');
    mount(['platform:view', 'console:access'], true, globalShellRegistry(), { features: feedbackSlot });
    expect(screen.getByRole('navigation', { name: '주 메뉴' })).toBeTruthy();
    expect(screen.queryByRole('group', { name: '시스템 섹션' })).toBeNull();
    expect(screen.queryByRole('navigation', { name: /^기능/ })).toBeNull();
    const dialog = openSwitcher();
    expect(within(dialog).getByRole('button', { name: /분석/ }).hasAttribute('aria-current')).toBe(false);
  });

  it('omits feature entries on a space-denied direct URL and does not query that space', () => {
    const seen: string[] = [];
    window.history.replaceState(null, '', '/ops?v=1');
    mount(['platform:view'], true, registry, { features: {
      entriesFor: spaceId => { seen.push(spaceId); return [{ key: 'task', icon: ListTodo, label: { ko: 'Task', en: 'Task' }, menuId: 'home' }]; },
    } });
    expect(screen.queryByRole('navigation', { name: /^기능/ })).toBeNull();
    expect(seen).not.toContain('operations');
  });

  it('drops the feature block when space entry is revoked on the same route', () => {
    const listeners = new Set<() => void>();
    const seen: string[] = [];
    let session = testSession(['platform:view', 'console:access']);
    const adapter: PlatformAdapter = {
      ...adapterWith(['platform:view', 'console:access']),
      session: () => session,
      subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    };
    window.history.replaceState(null, '', '/ops?v=1');
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry} slots={{ features: {
      entriesFor: spaceId => { seen.push(spaceId); return [{ key: 'task', icon: ListTodo, label: { ko: 'Task', en: 'Task' }, menuId: 'home' }]; },
    } }}>
      <AppShell><input aria-label="editor" /></AppShell>
    </PlatformProvider></I18nProvider>);
    expect(screen.getByRole('navigation', { name: '기능 · 운영 콘솔' })).toBeTruthy();
    seen.length = 0;
    act(() => {
      session = { ...session, user: { ...session.user, permissions: ['platform:view'] } };
      for (const listener of listeners) listener();
    });
    expect(screen.queryByRole('navigation', { name: /^기능/ })).toBeNull();
    expect(seen).not.toContain('operations');
  });

  it('omits feature entries on an unregistered path even when the fallback space has entries', () => {
    const seen: string[] = [];
    window.history.replaceState(null, '', '/unregistered?v=1');
    mount(['platform:view', 'console:access'], true, registry, { features: {
      entriesFor: spaceId => { seen.push(spaceId); return [{ key: 'task', icon: ListTodo, label: { ko: 'Task', en: 'Task' }, menuId: 'home' }]; },
    } });
    expect(screen.queryByRole('navigation', { name: /^기능/ })).toBeNull();
    expect(seen).toEqual([]);
  });
});

// #304 F2: a toast can carry the server original as named detail; the shell draws it like StateMessage's 서버 세부.
describe('toast detail', () => {
  it('renders the toast detail as a note named 서버 세부, beneath the body text', () => {
    function DetailToastProbe() {
      const { toast } = useHostPlatform();
      return <button type="button" onClick={() => toast('내보내기를 수행하지 못했습니다. 다시 시도하고, 반복되면 관리자에게 문의하세요.', { tone: 'warning', detail: '시간 도메인이 다른 실행을 함께 내보낼 수 없습니다 (correlationId: corr-7)' })}>fire toast</button>;
    }
    render(<I18nProvider><PlatformProvider adapter={adapterWith()} registry={registry}>
      <AppShell><DetailToastProbe /></AppShell>
    </PlatformProvider></I18nProvider>);
    fireEvent.click(screen.getByRole('button', { name: 'fire toast' }));
    const note = screen.getByRole('note', { name: '서버 세부' });
    expect(note.textContent).toContain('시간 도메인이 다른 실행을 함께 내보낼 수 없습니다');
    expect(note.textContent).toContain('correlationId: corr-7');
    expect(note.textContent).not.toContain('내보내기를 수행하지 못했습니다');
  });
});

describe('toast action and caller-driven dismiss (#761 k2)', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });
  function ActionProbe({ onAction, durationMs, onId }: { onAction: () => void; durationMs?: number; onId?: (id: number) => void }) {
    const { toast, dismissToast } = useHostPlatform();
    const [id, setId] = useState(0);
    return <>
      <button type="button" onClick={() => { const n = toast('분류했습니다.', { action: { label: '되돌리기', onAction }, ...(durationMs === undefined ? {} : { durationMs }) }); setId(n); onId?.(n); }}>fire</button>
      <button type="button" onClick={() => dismissToast(id)}>dismiss by id</button>
    </>;
  }
  const mount = (probe: ReactNode) => render(<I18nProvider><PlatformProvider adapter={adapterWith()} registry={registry}><AppShell>{probe}</AppShell></PlatformProvider></I18nProvider>);

  it('runs onAction once and removes the toast', () => {
    const onAction = vi.fn();
    mount(<ActionProbe onAction={onAction} />);
    fireEvent.click(screen.getByRole('button', { name: 'fire' }));
    fireEvent.click(screen.getByRole('button', { name: '되돌리기' }));
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('분류했습니다.')).toBeNull();
  });
  it('dismissToast(id) with the returned id removes the toast', () => {
    mount(<ActionProbe onAction={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'fire' }));
    expect(screen.getByText('분류했습니다.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'dismiss by id' }));
    expect(screen.queryByText('분류했습니다.')).toBeNull();
  });
  it('honours durationMs', () => {
    mount(<ActionProbe onAction={vi.fn()} durationMs={9000} />);
    fireEvent.click(screen.getByRole('button', { name: 'fire' }));
    act(() => { vi.advanceTimersByTime(8000); });
    expect(screen.getByText('분류했습니다.')).toBeInTheDocument();
    act(() => { vi.advanceTimersByTime(1100); });
    expect(screen.queryByText('분류했습니다.')).toBeNull();
  });
  it('waits while the action button has focus and resumes after blur', () => {
    mount(<ActionProbe onAction={vi.fn()} durationMs={8000} />);
    fireEvent.click(screen.getByRole('button', { name: 'fire' }));
    const action = screen.getByRole('button', { name: '되돌리기' });
    act(() => { action.focus(); });
    act(() => { vi.advanceTimersByTime(20000); });
    expect(screen.getByText('분류했습니다.')).toBeInTheDocument();
    act(() => { action.blur(); });
    act(() => { vi.advanceTimersByTime(7900); });
    expect(screen.getByText('분류했습니다.')).toBeInTheDocument();
    act(() => { vi.advanceTimersByTime(200); });
    expect(screen.queryByText('분류했습니다.')).toBeNull();
  });
  it('an action toast without durationMs never auto-dismisses and holds no timer (#886)', () => {
    mount(<ActionProbe onAction={vi.fn()} />);
    const base = vi.getTimerCount();
    fireEvent.click(screen.getByRole('button', { name: 'fire' }));
    expect(vi.getTimerCount()).toBe(base);
    act(() => { vi.advanceTimersByTime(10 * 60 * 1000); });
    expect(screen.getByText('분류했습니다.')).toBeInTheDocument();
    const action = screen.getByRole('button', { name: '되돌리기' });
    act(() => { action.focus(); });
    act(() => { action.blur(); });
    act(() => { vi.advanceTimersByTime(10 * 60 * 1000); });
    expect(screen.getByText('분류했습니다.')).toBeInTheDocument();
  });
  it('a plain toast pauses while the pointer is inside and resumes its remaining time (#886)', () => {
    function Plain() { const { toast } = useHostPlatform(); return <button type="button" onClick={() => toast('안내')}>plain</button>; }
    mount(<Plain />);
    fireEvent.click(screen.getByRole('button', { name: 'plain' }));
    const item = screen.getByText('안내').closest('[data-toast-item]')!;
    act(() => { vi.advanceTimersByTime(1500); });
    fireEvent.pointerEnter(item);
    act(() => { vi.advanceTimersByTime(30000); });
    expect(screen.getByText('안내')).toBeInTheDocument();
    fireEvent.pointerLeave(item);
    act(() => { vi.advanceTimersByTime(3400); });
    expect(screen.getByText('안내')).toBeInTheDocument();
    act(() => { vi.advanceTimersByTime(200); });
    expect(screen.queryByText('안내')).toBeNull();
  });
  it('evicting a held toast by the 2-item cap leaves nothing that resurrects or lingers', () => {
    mount(<ActionProbe onAction={vi.fn()} durationMs={8000} />);
    const fire = screen.getByRole('button', { name: 'fire' });
    fireEvent.click(fire);
    act(() => { screen.getByRole('button', { name: '되돌리기' }).focus(); });
    for (let i = 0; i < 2; i += 1) fireEvent.click(fire);
    expect(screen.getAllByRole('button', { name: '되돌리기' })).toHaveLength(2);
    act(() => { vi.advanceTimersByTime(8100); });
    expect(screen.queryAllByRole('button', { name: '되돌리기' })).toHaveLength(0);
    act(() => { vi.advanceTimersByTime(60000); });
    expect(screen.queryAllByRole('button', { name: '되돌리기' })).toHaveLength(0);
  });
  it('a focused toast that newer ones push out gives the focus to the first screen', async () => {
    vi.useRealTimers();
    mount(<ActionProbe onAction={vi.fn()} durationMs={8000} />);
    const fire = screen.getByRole('button', { name: 'fire' });
    fireEvent.click(fire);
    const action = screen.getByRole('button', { name: '되돌리기' });
    act(() => { action.focus(); });
    for (let i = 0; i < 2; i += 1) fireEvent.click(fire);
    expect(action).not.toBeInTheDocument();
    await waitFor(() => { expect(document.activeElement?.id).toBe('platform-main'); });
  });
  it('evicting an unheld long-duration toast retires its timer', () => {
    mount(<ActionProbe onAction={vi.fn()} durationMs={600000} />);
    const fire = screen.getByRole('button', { name: 'fire' });
    const base = vi.getTimerCount();
    for (let i = 0; i < 3; i += 1) fireEvent.click(fire);
    expect(vi.getTimerCount()).toBe(base + 2);
  });
  it('keeps a committed eviction final when React replays an urgent add after a pending dismissal', async () => {
    let reveal = () => {};
    const gate = new Promise<void>(resolve => { reveal = resolve; });
    let beginDismiss = () => {};
    let host!: HostPlatform;
    let second = 0;
    const commits: number[][] = [];
    function Probe() {
      const currentHost = useHostPlatform();
      const toasts = useToastList();
      useLayoutEffect(() => {
        host = currentHost;
        commits.push(toasts.map(toast => toast.id));
      }, [currentHost, toasts]);
      return null;
    }
    function Dismiss() {
      const [waiting, setWaiting] = useState(false);
      useLayoutEffect(() => {
        beginDismiss = () => startTransition(() => {
          host.dismissToast(second);
          setWaiting(true);
        });
      }, []);
      return waiting ? <DismissGate /> : null;
    }
    function DismissGate() {
      use(gate);
      return <div>Dismissal committed</div>;
    }
    mount(<><Probe /><Suspense><Dismiss /></Suspense></>);
    act(() => { vi.runOnlyPendingTimers(); });
    const base = vi.getTimerCount();
    // Restore the spies before the suite switches back to real timers.
    using timerSpies = { [Symbol.dispose]: () => { vi.restoreAllMocks(); } };
    const schedule = vi.spyOn(globalThis, 'setTimeout');
    const cancel = vi.spyOn(globalThis, 'clearTimeout');
    const onAction = vi.fn();
    let first = 0;
    let third = 0;
    act(() => {
      first = host.toast('First notice', { action: { label: 'Undo first', onAction }, durationMs: 100 });
      second = host.toast('Second notice', { durationMs: 500 });
    });
    const stack = document.querySelector('[data-toast-stack]')!;
    const announcements = () => Array.from(stack.querySelectorAll('[aria-live="polite"] p'), entry => entry.textContent);
    expect(commits.at(-1)).toEqual([first, second]);
    expect(vi.getTimerCount()).toBe(base + 2);
    const firstTimer = schedule.mock.results[schedule.mock.calls.findIndex(([, delay]) => delay === 100)]?.value;
    expect(firstTimer).toBeDefined();

    const globals = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const previous = globals.IS_REACT_ACT_ENVIRONMENT;
    globals.IS_REACT_ACT_ENVIRONMENT = false;
    try {
      beginDismiss();
      flushSync(() => { third = host.toast('Third notice', { durationMs: 1000 }); });
    } finally {
      globals.IS_REACT_ACT_ENVIRONMENT = previous;
    }
    expect(commits.at(-1)).toEqual([second, third]);
    expect(screen.queryByText('Dismissal committed')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Undo first' })).toBeNull();
    expect(vi.getTimerCount()).toBe(base + 2);
    const afterEviction = commits.length;
    await act(async () => { reveal(); });
    expect(screen.getByText('Dismissal committed')).toBeInTheDocument();
    expect.soft(commits.at(-1)).toEqual([third]);
    expect.soft(commits.slice(afterEviction).flat()).not.toContain(first);
    expect.soft(screen.queryByRole('button', { name: 'Undo first' })).toBeNull();
    expect.soft(vi.getTimerCount()).toBe(base + 1);
    expect(cancel.mock.calls.filter(([timer]) => timer === firstTimer)).toHaveLength(1);
    expect(schedule.mock.calls.filter(([, delay]) => delay === 100)).toHaveLength(1);
    expect.soft(announcements().map(message => message?.split(': ')[1])).toEqual(['First notice', 'Second notice', 'Third notice']);
    expect(onAction).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(1000); });
    expect(vi.getTimerCount()).toBe(base);
  });
  it.each([
    { control: '되돌리기', movesAway: false },
    { control: '닫기', movesAway: false },
    { control: '되돌리기', movesAway: true },
  ])('hands off focus on eviction ($control, moved away: $movesAway)', async ({ control, movesAway }) => {
    mount(<ActionProbe onAction={vi.fn()} />);
    const fire = screen.getByRole('button', { name: 'fire' });
    fireEvent.click(fire);
    const item = document.querySelector<HTMLElement>('[data-toast-item]')!;
    const focused = within(item).getByRole('button', { name: control });
    act(() => { focused.focus(); });
    expect(focused).toHaveFocus();
    if (movesAway) act(() => { fire.focus(); });
    const main = document.getElementById('platform-main')!;
    using focusMain = vi.spyOn(main, 'focus');
    fireEvent.click(fire);
    fireEvent.click(fire);
    expect(item).not.toBeInTheDocument();
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(movesAway ? fire : main).toHaveFocus();
    expect(focusMain).toHaveBeenCalledTimes(movesAway ? 0 : 1);
  });
  it('a held toast whose shell unmounts releases the hold and still expires', () => {
    function Host() {
      const [shown, setShown] = useState(true);
      // One adapter for the Host's life: a new adapter is a new session generation, which drops every toast (#2075).
      const [adapter] = useState(() => adapterWith());
      return <I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
        <ActionProbe onAction={vi.fn()} durationMs={8000} />
        <button type="button" onClick={() => setShown(false)}>drop shell</button>
        {shown && <AppShell>{null}</AppShell>}
      </PlatformProvider></I18nProvider>;
    }
    render(<Host />);
    fireEvent.click(screen.getByRole('button', { name: 'fire' }));
    act(() => { screen.getByRole('button', { name: '되돌리기' }).focus(); });
    act(() => { vi.advanceTimersByTime(20000); });
    expect(screen.getByRole('button', { name: '되돌리기' })).toBeInTheDocument();
    // Measured while held, after mount-time timers have run: the held toast has no timer, and dropping the shell arms exactly one.
    const held = vi.getTimerCount();
    fireEvent.click(screen.getByRole('button', { name: 'drop shell' }));
    expect(vi.getTimerCount()).toBe(held + 1);
  });
  it('a toast without action still auto-dismisses after 5 s and has no action button', () => {
    function Plain() { const { toast } = useHostPlatform(); return <button type="button" onClick={() => toast('안내')}>plain</button>; }
    mount(<Plain />);
    fireEvent.click(screen.getByRole('button', { name: 'plain' }));
    expect(screen.queryByRole('button', { name: '되돌리기' })).toBeNull();
    act(() => { vi.advanceTimersByTime(5100); });
    expect(screen.queryByText('안내')).toBeNull();
  });
});

// #310: the palette scrim rose to z-60; the toast layer must stay above it or the scrim swallows Dismiss clicks.
describe('toast layer above palette scrim (#310)', () => {
  it('keeps the toast container above the open palette overlay', () => {
    function PaletteToastProbe() {
      const { toast, setPaletteOpen } = useHostPlatform();
      return <>
        <button type="button" onClick={() => setPaletteOpen(true)}>open palette</button>
        <button type="button" onClick={() => toast('내보내기를 시작합니다.')}>fire toast</button>
      </>;
    }
    render(<I18nProvider><PlatformProvider adapter={adapterWith()} registry={registry}>
      <AppShell><PaletteToastProbe /></AppShell>
    </PlatformProvider></I18nProvider>);
    // Radix's modal Dialog aria-hides outside content, so grab both buttons before opening.
    const fireToast = screen.getByRole('button', { name: 'fire toast' });
    fireEvent.click(screen.getByRole('button', { name: 'open palette' }));
    fireEvent.click(fireToast);
    const overlay = document.querySelector('[data-state="open"][class*="inset-0"]');
    expect(overlay).toBeInTheDocument();
    const toastHost = screen.getByText('내보내기를 시작합니다.').closest('[data-toast-stack]');
    expect(toastHost).toBeInTheDocument();
    expect(Number(toastHost!.className.match(/z-\[?(\d+)\]?/)![1])).toBeGreaterThan(Number(overlay!.className.match(/z-\[?(\d+)\]?/)![1]));
  });
});

function platformSidebarRegistry() {
  const entry = (id: string, group: GroupId, path: string, label: string, permission: Permission, primary: boolean) => ({ ...menu(id, group, path, permission), label: { ko: label, en: label }, primary });
  return createRegistry({
    platformHomeMenuId: 'home',
    permissions: [menuPermission('equipment:view')],
    spaces: [testSpace({ homeMenuId: 'equipment' })],
    groups: [
      { id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: null, hideLabelWhenSingle: true },
      { id: groupId('myActivity'), label: { ko: '내 활동', en: 'My activity' }, icon: House, space: null },
      { id: groupId('noticeVoc'), label: { ko: '공지', en: 'Notices' }, icon: House, space: null, hideLabelWhenSingle: true },
      { id: groupId('equipment'), label: { ko: '설비', en: 'Equipment' }, icon: House, space: spaceId('mars') },
    ],
    menus: [
      entry('notices', groupId('noticeVoc'), '/notices', '공지', 'notice:view', true),
      entry('alerts', groupId('myActivity'), '/alerts', '알림', 'platform:view', true),
      entry('surveys', groupId('myActivity'), '/surveys', '설문', menuPermission('equipment:view'), false),
      entry('home', groupId('overview'), '/', '플랫폼 홈', 'platform:view', true),
      entry('equipment', groupId('equipment'), '/equipment', '설비 목록', 'platform:view', true),
    ],
  });
}
const PLATFORM_PERMISSIONS: Permission[] = ['platform:view', 'notice:view', menuPermission('equipment:view')];

describe('platform sidebar (ADR-0070)', () => {
  beforeEach(() => { localStorage.setItem('platform:sidebar-collapsed:v1:u1:', 'false'); });

  it.each([['/?v=1'], ['/alerts?v=1'], ['/notices?v=1']])('replaces the business sidebar on the global screen %s', url => {
    window.history.replaceState(null, '', url);
    mount(PLATFORM_PERMISSIONS, true, platformSidebarRegistry());
    const nav = screen.getByRole('navigation', { name: '플랫폼 메뉴' });
    expect(screen.queryByRole('navigation', { name: '주 메뉴' })).toBeNull();
    expect(within(nav).getAllByRole('group').map(group => group.getAttribute('aria-label'))).toEqual(['개요', '내 활동', '공지']);
    expect(within(nav).getAllByRole('link').map(link => link.getAttribute('aria-label'))).toEqual(['홈', '알림', '설문', '공지']);
    expect(within(nav).getByText('내 활동')).toBeTruthy();
    expect(within(nav).queryByText('개요')).toBeNull();
    expect(within(nav).getAllByText('공지')).toHaveLength(1);
    expect(within(nav).getAllByRole('link').filter(link => link.getAttribute('aria-current') === 'page')).toHaveLength(1);
    expect(within(nav).getByRole('link', { name: url.startsWith('/alerts') ? '알림' : url.startsWith('/notices') ? '공지' : '홈' })).toHaveAttribute('aria-current', 'page');
    expect(screen.queryByRole('region', { name: '즐겨찾기' })).toBeNull();
    expect(screen.queryByRole('navigation', { name: /^기능/ })).toBeNull();
  });

  it('omits a destination whose menu permission the user lacks', () => {
    window.history.replaceState(null, '', '/?v=1');
    mount(['platform:view', 'notice:view'], true, platformSidebarRegistry());
    const nav = screen.getByRole('navigation', { name: '플랫폼 메뉴' });
    expect(within(nav).queryByRole('link', { name: '설문' })).toBeNull();
    expect(within(nav).getByRole('link', { name: '알림' })).toBeTruthy();
  });

  it('keeps the business sidebar on a space screen and draws neither sidebar on an unmatched share screen', () => {
    window.history.replaceState(null, '', '/equipment?v=1');
    mount(PLATFORM_PERMISSIONS, true, platformSidebarRegistry());
    expect(screen.getByRole('navigation', { name: '주 메뉴' })).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: '플랫폼 메뉴' })).toBeNull();
    cleanup();
    window.history.replaceState(null, '', '/share/abc');
    mount(PLATFORM_PERMISSIONS, true, platformSidebarRegistry());
    expect(screen.queryByRole('navigation', { name: '주 메뉴' })).toBeNull();
    expect(screen.queryByRole('navigation', { name: '플랫폼 메뉴' })).toBeNull();
  });

  it('offers 메뉴로 건너뛰기 only where a sidebar renders; a share screen keeps just 본문으로 건너뛰기 (#1942)', () => {
    window.history.replaceState(null, '', '/equipment?v=1');
    mount(PLATFORM_PERMISSIONS, true, platformSidebarRegistry());
    expect(screen.getByRole('link', { name: '메뉴로 건너뛰기' })).toBeTruthy();
    cleanup();
    window.history.replaceState(null, '', '/share/abc');
    mount(PLATFORM_PERMISSIONS, true, platformSidebarRegistry());
    expect(screen.getByRole('link', { name: '본문으로 건너뛰기' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: '메뉴로 건너뛰기' })).toBeNull();
  });

  it('shares one collapse state with the business sidebar: button and [ key toggle platform:sidebar-collapsed:v1:u1:', () => {
    window.history.replaceState(null, '', '/?v=1');
    mount(PLATFORM_PERMISSIONS, true, platformSidebarRegistry());
    fireEvent.click(screen.getByRole('button', { name: '사이드바 접기' }));
    expect(localStorage.getItem('platform:sidebar-collapsed:v1:u1:')).toBe('true');
    expect(screen.queryByRole('navigation', { name: '플랫폼 메뉴' })).toBeNull();
    fireEvent.keyDown(document.body, { key: '[' });
    expect(localStorage.getItem('platform:sidebar-collapsed:v1:u1:')).toBe('false');
    expect(screen.getByRole('navigation', { name: '플랫폼 메뉴' })).toBeTruthy();
    fireEvent.keyDown(document.body, { key: '[' });
    cleanup();
    window.history.replaceState(null, '', '/equipment?v=1');
    mount(PLATFORM_PERMISSIONS, true, platformSidebarRegistry());
    expect(screen.queryByRole('navigation', { name: '주 메뉴' })).toBeNull();
  });

  it('moves focus to the rail «홈» when the platform sidebar closes under it (#2727)', () => {
    window.history.replaceState(null, '', '/?v=1');
    mount(PLATFORM_PERMISSIONS, true, platformSidebarRegistry());
    const collapse = screen.getByRole('button', { name: '사이드바 접기' });
    collapse.focus();
    fireEvent.keyDown(collapse, { key: '[' });
    expect(document.activeElement).toBe(within(screen.getByRole('navigation', { name: '시스템 레일' })).getByRole('button', { name: '홈' }));
  });

  it('opens and closes the platform sidebar from the rail «홈» button (#2727)', () => {
    window.history.replaceState(null, '', '/?v=1');
    mount(PLATFORM_PERMISSIONS, true, platformSidebarRegistry());
    const home = within(screen.getByRole('navigation', { name: '시스템 레일' })).getByRole('button', { name: '홈' });
    expect(home).toHaveAttribute('aria-expanded', 'true');
    expect(home).toHaveAttribute('aria-controls', 'platform-sidebar');
    fireEvent.click(home);
    expect(screen.queryByRole('navigation', { name: '플랫폼 메뉴' })).toBeNull();
    expect(home).toHaveAttribute('aria-expanded', 'false');
    expect(home).not.toHaveAttribute('aria-controls');
    expect(localStorage.getItem('platform:sidebar-collapsed:v1:u1:')).toBe('true');
    fireEvent.click(home);
    expect(screen.getByRole('navigation', { name: '플랫폼 메뉴' })).toBeTruthy();
    cleanup();
    window.history.replaceState(null, '', '/equipment?v=1');
    mount(PLATFORM_PERMISSIONS, true, platformSidebarRegistry());
    expect(within(screen.getByRole('navigation', { name: '시스템 레일' })).queryByRole('button', { name: '홈' })).toBeNull();
  });
});

// Sidebar sub-items, count badges and the space section (06 §8, #761). The fixture slots are module-level so their identity is stable.
function navViewsRegistry(second?: boolean) {
  const base = (id: string, path: string, over: object = {}) => ({ ...menu(id, groupId('overview'), path, 'platform:view'), label: { ko: id === 'inbox' ? '수신함' : '다른 메뉴', en: id === 'inbox' ? 'Inbox' : 'Other' }, primary: id === 'inbox', ...over });
  return createRegistry({
    spaces: [testSpace({ id: spaceId('mars'), homeMenuId: 'inbox' }), ...(second ? [testSpace({ id: spaceId('operations'), label: { ko: '운영 콘솔', en: 'Operations' }, homeMenuId: 'ops', permission: 'console:access' })] : [])],
    groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }, ...(second ? [{ id: groupId('admin'), label: { ko: '관리', en: 'Admin' }, icon: House, space: spaceId('operations') }] : [])],
    menus: [
      base('inbox', '/inbox', { pageKeys: ['tab'], navViews: [{ id: 'mine', label: { ko: '내 것', en: 'Mine' }, page: { tab: 'mine' } }, { id: 'all', label: { ko: '전체', en: 'All' }, page: { tab: 'all' } }] }),
      base('other', '/other'),
      ...(second ? [{ ...menu('ops', groupId('admin'), '/ops', 'console:access') }] : []),
    ],
  });
}
// Holds a real hook so a slot component called inline in the sidebar (instead of rendered as an element) would change the sidebar's hook order.
const CountsA = ({ children }: { children: (counts: Readonly<Record<string, number>> | null) => ReactNode }) => {
  const [counts] = useState<Readonly<Record<string, number>>>({ inbox: 48, 'inbox/mine': 7, other: 0 });
  useEffect(() => {}, []);
  return <>{children(counts)}</>;
};
const CountsNull = ({ children }: { children: (counts: Readonly<Record<string, number>> | null) => ReactNode }) => <>{children(null)}</>;
const SectionBody = () => <p>saved views body</p>;

describe('sidebar navViews, navCounts and spaceNavSection (#761)', () => {
  beforeEach(() => { localStorage.setItem('platform:sidebar-collapsed:v1:u1:', 'false'); });
  const primary = () => screen.getByRole('navigation', { name: '주 메뉴' });

  it('draws views under their menu and marks only the matching view current', () => {
    window.history.replaceState(null, '', '/inbox?v=1&tab=mine');
    mount(['platform:view'], true, navViewsRegistry());
    expect(within(primary()).getAllByRole('link').map(link => link.getAttribute('aria-label'))).toEqual(['수신함', '내 것', '전체', '다른 메뉴']);
    expect(document.querySelectorAll('a[aria-current=page]')).toHaveLength(1);
    expect(within(primary()).getByRole('link', { name: '내 것' })).toHaveAttribute('aria-current', 'page');
    expect(within(primary()).getByRole('link', { name: '수신함' })).not.toHaveAttribute('aria-current');
    expect(within(primary()).getByRole('link', { name: '전체' })).toHaveAttribute('href', expect.stringContaining('tab=all'));
  });

  it('keeps the parent row current when no view matches', () => {
    window.history.replaceState(null, '', '/inbox?v=1&tab=other');
    mount(['platform:view'], true, navViewsRegistry());
    expect(document.querySelectorAll('a[aria-current=page]')).toHaveLength(1);
    expect(within(primary()).getByRole('link', { name: '수신함' })).toHaveAttribute('aria-current', 'page');
  });

  it('draws no sub-items, counts or space section while the sidebar is collapsed (#2727)', () => {
    localStorage.setItem('platform:sidebar-collapsed:v1:u1:', 'true');
    window.history.replaceState(null, '', '/inbox?v=1&tab=mine');
    mount(['platform:view'], true, navViewsRegistry(), { navCounts: { For: () => CountsA }, spaceNavSection: { For: () => ({ label: { ko: '저장된 보기', en: 'Saved' }, Body: SectionBody }) } });
    expect(screen.queryByRole('navigation', { name: '주 메뉴' })).toBeNull();
    expect(screen.queryByRole('link', { name: /내 것/ })).toBeNull();
    expect(screen.queryByRole('region', { name: '저장된 보기' })).toBeNull();
  });

  it('shows count badges inside the accessible name, with no collapsed dot, and nothing for a null or absent count', () => {
    window.history.replaceState(null, '', '/other?v=1');
    mount(['platform:view'], true, navViewsRegistry(), { navCounts: { For: () => CountsA } });
    const nav = within(primary());
    expect(nav.getByRole('link', { name: '수신함, 48건' })).toHaveTextContent('48');
    expect(nav.getByRole('link', { name: '내 것, 7건' })).toHaveTextContent('7');
    expect(nav.getByRole('link', { name: '전체' })).not.toHaveTextContent(/\d/);
    expect(nav.getByRole('link', { name: '다른 메뉴, 0건' })).toHaveTextContent('0');
    cleanup();
    mount(['platform:view'], true, navViewsRegistry(), { navCounts: { For: () => CountsNull } });
    expect(within(primary()).getByRole('link', { name: '수신함' })).not.toHaveTextContent(/\d/);
    cleanup();
    localStorage.setItem('platform:sidebar-collapsed:v1:u1:', 'true');
    const collapsed = mount(['platform:view'], true, navViewsRegistry(), { navCounts: { For: () => CountsA } });
    expect(collapsed.container.querySelector('a[aria-label="수신함, 48건"] [class*="bg-accent-danger"]')).toBeNull();
  });

  it('draws the space section only when expanded, after the primary menu and before favorites', () => {
    window.history.replaceState(null, '', '/other?v=1');
    localStorage.setItem('platform:favorites:u1', JSON.stringify(['other']));
    mount(['platform:view'], true, navViewsRegistry(), { spaceNavSection: { For: () => ({ label: { ko: '저장된 보기', en: 'Saved' }, Body: SectionBody }) } });
    const section = screen.getByRole('region', { name: '저장된 보기' });
    expect(within(section).getByText('saved views body')).toBeTruthy();
    expect(primary().compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(section.compareDocumentPosition(screen.getByRole('region', { name: '즐겨찾기' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('resolves the three sidebar slots by the space and the current route menu, and draws no section heading when the slot declines that menu (#1099c)', () => {
    window.history.replaceState(null, '', '/other?v=1');
    const seen: Array<[string, string | null]> = [];
    const slots: PlatformSlots = {
      scopeControl: { For: (id, menu) => { seen.push([`scope:${id}`, menu?.id ?? null]); return null; } },
      navCounts: { For: (id, menu) => { seen.push([`counts:${id}`, menu?.id ?? null]); return null; } },
      spaceNavSection: { For: (id, menu) => { seen.push([`section:${id}`, menu?.id ?? null]); return menu?.primary === true ? { label: { ko: '저장된 보기', en: 'Saved' }, Body: SectionBody } : null; } },
    };
    mount(['platform:view'], true, navViewsRegistry(), slots);
    expect(seen.length).toBeGreaterThanOrEqual(3);
    expect(new Set(seen.map(([, menu]) => menu))).toEqual(new Set(['other']));
    expect(screen.queryByRole('region', { name: '저장된 보기' })).toBeNull();
    expect(screen.queryByText('저장된 보기')).toBeNull();
  });

  it('switches space without a hook-order error when the next space has no counts or section', async () => {
    window.history.replaceState(null, '', '/other?v=1');
    const slots: PlatformSlots = {
      navCounts: { For: id => (id === 'mars' ? CountsA : null) },
      spaceNavSection: { For: id => (id === 'mars' ? { label: { ko: '저장된 보기', en: 'Saved' }, Body: SectionBody } : null) },
    };
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    mount(['platform:view', 'console:access'], true, navViewsRegistry(true), slots);
    expect(within(primary()).getByRole('link', { name: '수신함, 48건' })).toBeTruthy();
    expect(screen.getByRole('region', { name: '저장된 보기' })).toBeTruthy();
    fireEvent.click(within(openSwitcher()).getByRole('button', { name: /운영 콘솔/ }));
    await waitFor(() => expect(screen.queryByRole('region', { name: '저장된 보기' })).toBeNull());
    expect(within(primary()).queryByRole('link', { name: /48건/ })).toBeNull();
    expect(error.mock.calls.flat().join(' ')).not.toMatch(/hook|Rendered (more|fewer)/i);
    fireEvent.click(within(openSwitcher()).getByRole('button', { name: /분석/ }));
    await waitFor(() => expect(screen.getByRole('region', { name: '저장된 보기' })).toBeTruthy());
    expect(within(primary()).getByRole('link', { name: '수신함, 48건' })).toBeTruthy();
    expect(error.mock.calls.flat().join(' ')).not.toMatch(/hook|Rendered (more|fewer)/i);
  });

  it('removes and restores the slots on a mounted provider without a hook-order error', () => {
    window.history.replaceState(null, '', '/other?v=1');
    const registryForRender = navViewsRegistry();
    const withSlots: PlatformSlots = { navCounts: { For: () => CountsA }, spaceNavSection: { For: () => ({ label: { ko: '저장된 보기', en: 'Saved' }, Body: SectionBody }) } };
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const tree = (slots: PlatformSlots) => <I18nProvider><PlatformProvider adapter={adapterWith(['platform:view'])} registry={registryForRender} slots={slots}><AppShell><input aria-label="editor" /></AppShell></PlatformProvider></I18nProvider>;
    const view = render(tree(withSlots));
    expect(within(primary()).getByRole('link', { name: '수신함, 48건' })).toBeTruthy();
    view.rerender(tree({}));
    expect(within(primary()).getByRole('link', { name: '수신함' })).not.toHaveTextContent(/\d/);
    expect(screen.queryByRole('region', { name: '저장된 보기' })).toBeNull();
    view.rerender(tree(withSlots));
    expect(within(primary()).getByRole('link', { name: '수신함, 48건' })).toBeTruthy();
    expect(screen.getByRole('region', { name: '저장된 보기' })).toBeTruthy();
    expect(error.mock.calls.flat().join(' ')).not.toMatch(/hook|Rendered (more|fewer)/i);
  });

  describe('which row is current', () => {
    const nested = () => {
      const m = (id: string, path: string, over: object = {}) => ({ ...menu(id, groupId('overview'), path, 'platform:view'), label: { ko: id, en: id }, primary: id === 'a', ...over });
      const v = (id: string, page: Record<string, string>) => ({ id, label: { ko: `v-${id}`, en: id }, page });
      return createRegistry({
        spaces: [testSpace({ id: spaceId('mars'), homeMenuId: 'a' })],
        groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
        menus: [
          m('a', '/a', { pageKeys: ['tab', 'sub'], navViews: [v('broad', { tab: 'mine' }), v('narrow', { tab: 'mine', sub: 'x' })] }),
          m('b', '/b', { pageKeys: ['tab'], navViews: [v('b-mine', { tab: 'mine' })] }),
        ],
      });
    };
    it.each([
      ['/a?v=1&tab=mine&sub=x', 'v-narrow'],
      ['/a?v=1&tab=mine', 'v-broad'],
      ['/a?v=1&tab=other', 'a'],
      ['/b?v=1&tab=mine', 'v-b-mine'],
    ])('%s marks exactly %s', (url, name) => {
      window.history.replaceState(null, '', url);
      mount(['platform:view'], true, nested());
      const current = document.querySelectorAll('a[aria-current=page]');
      expect(current).toHaveLength(1);
      expect(current[0]).toHaveAttribute('aria-label', name);
    });
  });
});

// A matched menu the actor cannot open must not mount any operator sidebar slot, even when another member keeps the space reachable (#1099c).
describe('sidebar slots on a matched route the actor cannot open (#1099c)', () => {
  const mounted: string[] = [];
  const resolved: string[] = [];
  const Probe = ({ name }: { name: string }) => { useEffect(() => { mounted.push(name); }, [name]); return null; };
  const ScopeProbe = () => <><Probe name="scope" /><p>operator scope</p></>;
  const CountsProbe = ({ children }: { children: (counts: null) => ReactNode }) => <><Probe name="counts" />{children(null)}</>;
  const SectionProbe = () => <><Probe name="section" /><p>operator saved views</p></>;
  const slots: PlatformSlots = {
    scopeControl: { For: () => { resolved.push('scope'); return ScopeProbe; } },
    navCounts: { For: () => { resolved.push('counts'); return CountsProbe; } },
    spaceNavSection: { For: () => { resolved.push('section'); return { label: { ko: '저장된 보기', en: 'Saved' }, Body: SectionProbe }; } },
  };
  // `inbox` stays openable for the actor; `locked` shares the space and needs a grant the actor lacks. Only kernel permissions are used, so none is declared.
  const lockedRegistry = (inbox: Permission, locked: Permission, additional?: Permission[]) => createRegistry({
    spaces: [testSpace({ id: spaceId('mars'), homeMenuId: 'inbox' })],
    groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
    menus: [
      { ...menu('inbox', groupId('overview'), '/inbox', inbox), label: { ko: '수신함', en: 'Inbox' } },
      { ...menu('locked', groupId('overview'), '/locked', locked), ...(additional ? { additionalPermissions: additional } : {}), primary: false, label: { ko: '잠김', en: 'Locked' } },
    ],
  });
  const noOperatorUi = () => {
    expect(mounted).toEqual([]);
    expect(resolved).toEqual([]);
    expect(screen.queryByText('operator scope')).toBeNull();
    expect(screen.queryByText('operator saved views')).toBeNull();
    expect(screen.queryByRole('region', { name: '저장된 보기' })).toBeNull();
  };
  beforeEach(() => { mounted.length = 0; resolved.length = 0; localStorage.setItem('platform:sidebar-collapsed:v1:u1:', 'false'); });

  it.each([
    ['a C-only actor on a denied operator (F) link', ['platform:view', 'console:access'], 'console:access', 'features:access', undefined],
    ['an F-only actor on a denied feature-admin (C plus additional F) link', ['platform:view', 'features:access'], 'features:access', 'console:access', ['features:access']],
  ] as [string, Permission[], Permission, Permission, Permission[] | undefined][])('resolves and mounts no operator slot for %s', (_name, permissions, inbox, locked, additional) => {
    window.history.replaceState(null, '', '/locked?v=1');
    mount(permissions, true, lockedRegistry(inbox, locked, additional), slots);
    noOperatorUi();
  });

  it('still resolves and mounts the slots on an openable route of the same space', () => {
    window.history.replaceState(null, '', '/inbox?v=1');
    mount(['platform:view', 'console:access'], true, lockedRegistry('console:access', 'features:access'), slots);
    expect(new Set(mounted)).toEqual(new Set(['scope', 'counts', 'section']));
    expect(new Set(resolved)).toEqual(new Set(['scope', 'counts', 'section']));
    expect(screen.getByText('operator saved views')).toBeTruthy();
  });

  it('removes the slots when F is revoked from a C-plus-F link on the same route while C keeps the space accessible', async () => {
    window.history.replaceState(null, '', '/locked?v=1');
    const reg = lockedRegistry('console:access', 'console:access', ['features:access']);
    const tree = (permissions: Session['user']['permissions']) => <I18nProvider><PlatformProvider adapter={adapterWith(permissions)} registry={reg} slots={slots}><AppShell><input aria-label="editor" /></AppShell></PlatformProvider></I18nProvider>;
    const view = render(tree(['platform:view', 'console:access', 'features:access']));
    await waitFor(() => expect(screen.getByText('operator saved views')).toBeTruthy());
    expect(new Set(resolved)).toEqual(new Set(['scope', 'counts', 'section']));
    mounted.length = 0;
    resolved.length = 0;
    view.rerender(tree(['platform:view', 'console:access']));
    await waitFor(() => expect(screen.queryByText('operator saved views')).toBeNull());
    expect(screen.queryByText('operator scope')).toBeNull();
    expect(mounted).toEqual([]);
    expect(resolved).toEqual([]);
  });
});

// #886 UX-6: the stack is anchored in the content column, with one persistent live region per politeness and no nesting.
describe('toast stack placement and live regions (#886)', () => {
  function Fire() {
    const { toast } = useHostPlatform();
    const { setLang } = useI18n();
    return <>
      <button type="button" onClick={() => toast('안내')}>fire info</button>
      <button type="button" onClick={() => toast('실패', { tone: 'danger' })}>fire danger</button>
      <button type="button" onClick={() => setLang('en')}>to english</button>
    </>;
  }
  const mount = () => render(<I18nProvider><PlatformProvider adapter={adapterWith()} registry={registry}>
    <AppShell><Fire /></AppShell>
  </PlatformProvider></I18nProvider>);

  it('keeps one never-remounting stack in the content column bottom anchor, outside the detail aside', () => {
    mount();
    const stack = document.querySelector('[data-toast-stack]')!;
    const anchor = stack.parentElement!;
    const column = anchor.parentElement!;
    expect(anchor).toHaveAttribute('data-toast-anchor');
    expect(anchor).toHaveClass('relative', 'h-0');
    expect(column).toHaveAttribute('data-shell-content');
    // The column itself stays unpositioned so absolute content inside main keeps main as its clip (#886 E2E PageFilterBar).
    expect(column).not.toHaveClass('relative');
    expect(column.contains(document.getElementById('platform-main'))).toBe(true);
    expect(stack).toHaveClass('absolute', 'inset-x-4', 'mx-auto', 'max-w-[420px]', 'bottom-4', 'z-[100]');
    expect(stack).not.toHaveClass('fixed');
    expect(stack.closest('aside')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'fire info' }));
    expect(document.querySelector('[data-toast-stack]')).toBe(stack);
  });
  it('announces each toast once: two persistent sr-only live regions, a non-live visible list', () => {
    mount();
    const live = () => [...document.querySelectorAll('[data-toast-stack] [aria-live]')];
    const before = live();
    expect(before.map(e => e.getAttribute('aria-live'))).toEqual(['polite', 'assertive']);
    for (const el of before) expect(el).toHaveClass('sr-only');
    fireEvent.click(screen.getByRole('button', { name: 'fire info' }));
    fireEvent.click(screen.getByRole('button', { name: 'fire danger' }));
    expect(live()).toEqual(before);
    expect(before[0]!.textContent).toBe('알림: 안내');
    expect(before[1]!.textContent).toBe('오류: 실패');
    // The visible list and its items carry no liveness, and nothing is announced inside another live region.
    const list = document.querySelector('[data-toast-item]')!.parentElement!;
    expect(list.closest('[aria-live]')).toBeNull();
    expect(list.querySelector('[aria-live], [role="alert"], [role="status"]')).toBeNull();
    expect(list.getAttribute('role')).toBeNull();
    // A dismissal re-announces nothing.
    fireEvent.click(screen.getAllByRole('button', { name: '닫기' })[0]!);
    expect(before[0]!.textContent).toBe('알림: 안내');
    expect(before[1]!.textContent).toBe('오류: 실패');
    // A language switch rewrites nothing already said; a toast raised after it is said in the new language (#886 G2).
    fireEvent.click(screen.getByRole('button', { name: 'to english' }));
    expect(before[0]!.textContent).toBe('알림: 안내');
    expect(before[1]!.textContent).toBe('오류: 실패');
    fireEvent.click(screen.getByRole('button', { name: 'fire info' }));
    expect(before[0]!.textContent).toBe('알림: 안내Notice: 안내');
  });
  it('hands focus to main when a focused toast closes, not to <body> (#886 UX-3)', async () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'fire info' }));
    const close = within(document.querySelector<HTMLElement>('[data-toast-item]')!).getByRole('button', { name: '닫기' });
    close.focus();
    fireEvent.click(close);
    expect(document.querySelector('[data-toast-item]')).toBeNull();
    await waitFor(() => { expect(document.activeElement).toBe(document.getElementById('platform-main')); });
  });
  it('keeps newest at the bottom across tones: danger A then info B puts B below A', () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'fire danger' }));
    fireEvent.click(screen.getByRole('button', { name: 'fire info' }));
    const items = [...document.querySelectorAll('[data-toast-item]')].map(e => e.textContent);
    expect(items[0]).toContain('실패');
    expect(items[1]).toContain('안내');
  });
});


describe('favorites inside a carry set (#1099b)', () => {
  const SET = carrySetId('shared');
  const setMenu = (id: string, path: string, primary: boolean) => ({ ...menu(id, groupId('overview'), path, 'platform:view'), primary, label: { ko: id, en: id }, pageKeys: ['managedSystem', 'returnTo'], carrySet: SET });
  const carryRegistry = createRegistry({
    carrySets: [{ id: SET, pageKeys: ['managedSystem', 'returnTo'] }],
    spaces: [testSpace({ id: spaceId('mars'), label: { ko: '분석', en: 'Analytics' }, homeMenuId: 'list' })],
    groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
    menus: [setMenu('list', '/list', true), setMenu('other', '/other', false)],
  });

  it('a same-set sidebar favorite opens the default view without managedSystem or returnTo, while a recent keeps its stored URL', () => {
    localStorage.setItem('platform:favorites:u1', JSON.stringify(['other']));
    window.history.replaceState(null, '', '/mars/list?v=1&managedSystem=ms1&returnTo=' + encodeURIComponent('/somewhere?v=1'));
    mount(['platform:view'], false, carryRegistry);
    const favorites = screen.getByRole('region', { name: '즐겨찾기' });
    const href = within(favorites).getByRole('link', { name: 'other' }).getAttribute('href')!;
    expect(href).toContain('/mars/other');
    expect(href).not.toContain('managedSystem');
    expect(href).not.toContain('returnTo');
    // The plain menu row still carries within the set.
    const primary = screen.getByRole('navigation', { name: '주 메뉴' });
    expect(within(primary).getByRole('link', { name: 'other' }).getAttribute('href')).toContain('managedSystem=ms1');
  });
});

// #1967: a stored recent URL becomes a sidebar link, so a hostile stored value must never reach an `href`.
describe('recent links from stored values (#1967)', () => {
  const recentRegistry = createRegistry({
    permissions: [menuPermission('equipment:view')],
    spaces: [testSpace({ homeMenuId: 'm-a' })],
    groups: [{ id: groupId('equipment'), label: { ko: '설비관리', en: '설비관리' }, icon: House, space: spaceId('mars') }],
    menus: [
      { ...menu('m-a', groupId('equipment'), '/m-a', 'platform:view'), label: { ko: '메뉴 1', en: 'Menu 1' }, primary: true },
      { ...menu('m-b', groupId('equipment'), '/m-b', 'platform:view'), label: { ko: '메뉴 2', en: 'Menu 2' }, primary: false, pageKeys: ['page'], component: testScreen },
    ],
  });
  function mountRecent(stored: string, base?: string) {
    localStorage.setItem('platform:sidebar-collapsed:v1:u1:', 'false');
    localStorage.setItem('platform:recent:u1', JSON.stringify([{ menuId: 'm-b', url: stored, at: 1 }]));
    window.history.replaceState(null, '', `${base ?? ''}/m-a`);
    const location = base ? createBasePathLocation(base) : undefined;
    render(<I18nProvider><PlatformProvider adapter={adapterWith()} registry={recentRegistry} location={location}><AppSidebar onToggle={() => {}} /></PlatformProvider></I18nProvider>);
  }
  const recentLink = async () => within(await screen.findByRole('region', { name: '최근 방문' })).queryByRole('link', { name: '최근 방문: 메뉴 2' });

  it.each([
    ['a protocol-relative URL', '//evil.example/x'],
    ['an absolute URL', 'https://evil.example'],
    ['a backslash host', '/\\evil.example'],
    ['a script URL', 'javascript:alert(1)'],
    ['a raw fragment', '/m-b#x'],
    ['a fragment in the query', '/m-b?v=1#x'],
    ['a control character', '/m-b?v=1\u0007'],
    ['an encoded protocol-relative path', '/%2Fevil.example'],
  ])('drops %s instead of linking to it', async (_label, stored) => {
    mountRecent(stored);
    expect(await recentLink()).toBeNull();
    for (const link of screen.getAllByRole('link')) expect(link.getAttribute('href')).not.toMatch(/evil|javascript|#/);
  });

  it.each([
    ['at the root', undefined, '/mars/m-b?v=1&page=2'],
    ['under a base path', '/app', '/app/mars/m-b?v=1&page=2'],
  ])('keeps a valid stored path with its declared page query %s', async (_label, base, expected) => {
    mountRecent('/m-b?v=1&page=2', base);
    expect((await recentLink())?.getAttribute('href')).toBe(expected);
  });
});

describe('tab title and planned sections (#1944)', () => {
  const titleRegistry = (withScreen: boolean) => createRegistry({
    spaces: [testSpace({ id: spaceId('mars'), label: { ko: '분석', en: 'Analytics' }, homeMenuId: 'ready' })],
    groups: [{ id: groupId('live'), label: { ko: '살아 있는 섹션', en: 'Live' }, icon: House, space: spaceId('mars') }, { id: groupId('soon'), label: { ko: '예정 섹션', en: 'Soon' }, icon: House, space: spaceId('mars') }],
    menus: [
      { ...menu('ready', groupId('live'), '/ready', 'platform:view'), label: { ko: '준비된 메뉴', en: 'Ready' }, ...(withScreen ? { component: testScreen } : {}) },
      { ...menu('later', groupId('soon'), '/later', 'platform:view'), label: { ko: '나중 메뉴', en: 'Later' }, primary: true },
    ],
  });

  it.each([
    ['/ready?v=1', '분석 · 준비된 메뉴 · 샘플 제품'],
    ['/nowhere?v=1', '없는 화면 · 샘플 제품'],
  ])('writes the tab title for %s', async (url, title) => {
    window.history.replaceState(null, '', url);
    render(<I18nProvider><PlatformProvider adapter={adapterWith()} registry={titleRegistry(true)}><AppShell productName="샘플 제품"><p>x</p></AppShell></PlatformProvider></I18nProvider>);
    await waitFor(() => expect(document.title).toContain(title.replace(' · 샘플 제품', '')));
    expect(document.title.endsWith(' · 샘플 제품')).toBe(true);
  });

  it('uses the English unknown-route heading in the tab title (#1995)', async () => {
    localStorage.setItem('platform:lang', 'en');
    window.history.replaceState(null, '', '/nowhere?v=1');
    render(<I18nProvider><PlatformProvider adapter={adapterWith()} registry={titleRegistry(true)}><AppShell productName="Sample product"><p>x</p></AppShell></PlatformProvider></I18nProvider>);
    await waitFor(() => expect(document.title).toBe('Page not found · Sample product'));
  });

  it('writes no product name when the host passes none', async () => {
    window.history.replaceState(null, '', '/ready?v=1');
    render(<I18nProvider><PlatformProvider adapter={adapterWith()} registry={titleRegistry(true)}><AppShell><p>x</p></AppShell></PlatformProvider></I18nProvider>);
    await waitFor(() => expect(document.title).toBe('분석 · 준비된 메뉴'));
  });

  it('dims a rail section that has only planned menus and says so in its name', () => {
    window.history.replaceState(null, '', '/ready?v=1');
    render(<I18nProvider><PlatformProvider adapter={adapterWith()} registry={titleRegistry(true)}><AppShell><p>x</p></AppShell></PlatformProvider></I18nProvider>);
    const rail = screen.getByRole('navigation', { name: '시스템 레일' });
    expect(within(rail).getByRole('button', { name: '예정 섹션 · 예정' }).getAttribute('data-section-planned')).toBe('true');
    expect(within(rail).getByRole('button', { name: '살아 있는 섹션' }).getAttribute('data-section-planned')).toBeNull();
  });
});

import { groupId, spaceId } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider, type MenuEntry } from '@ap/kernel';
import { memoryStorage, testAdapter, testMenu, testScreen, testSession, testSpace } from '@ap/kernel/testing';
import { Activity, House } from 'lucide-react';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import OperationsHome from '../OperationsHome';

const mars = testSpace({
  homeMenuId: 'equipment',
  label: { ko: 'MARS', en: 'MARS' },
  subtitle: { ko: '설비 생산성', en: 'Equipment productivity' },
  description: { ko: '설비별 생산성', en: 'Productivity by equipment' },
});
const bravo = testSpace({ id: spaceId('bravo'), homeMenuId: 'catalog', label: { ko: 'BRAVO', en: 'BRAVO' } });
const analysis = { id: 'analysis', label: { ko: '분석', en: 'Analysis' }, spaces: [mars.id, bravo.id] };

function mount(lang = 'ko', grouped = true) {
  const storage = memoryStorage();
  storage.setItem('platform:lang', lang);
  storage.setItem('platform:recent:u1', JSON.stringify([{ menuId: 'trends', url: '/mars/trends?page=2', at: Date.now() }]));
  storage.setItem('platform:favorites:u1', JSON.stringify(['trends']));
  const tabStorage = memoryStorage();
  tabStorage.setItem('platform:space-last:u1', JSON.stringify({ mars: '/mars/trends?page=2' }));
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('sessionStorage', tabStorage);
  window.history.replaceState(null, '', '/?v=1');
  const registry = createRegistry({
    platformHomeMenuId: 'home',
    spaces: [mars, bravo],
    groups: [
      { id: groupId('overview'), label: { ko: '홈', en: 'Home' }, icon: House, space: null },
      { id: groupId('equipment'), label: mars.label, icon: House, space: mars.id },
      { id: groupId('catalog'), label: bravo.label, icon: House, space: bravo.id },
    ],
    menus: [
      testMenu({ label: { ko: '플랫폼 홈', en: 'Platform home' }, component: testScreen }),
      testMenu({ id: 'equipment', group: groupId('equipment'), path: '/equipment', icon: Activity, component: testScreen }),
      testMenu({ id: 'trends', group: groupId('equipment'), path: '/trends', label: { ko: '추세', en: 'Trends' }, primary: false, pageKeys: ['page'], component: testScreen }),
      // Exercise an entry with a missing icon at runtime despite the declared icon type.
      { ...testMenu({ id: 'catalog', group: groupId('catalog'), path: '/catalog', component: testScreen }), icon: undefined as unknown as MenuEntry['icon'] },
    ],
  });
  const session = testSession(['platform:view']);
  render(<I18nProvider><PlatformProvider registry={registry} adapter={testAdapter({ session: () => session })}
    slots={{ homeTodo: { sources: [{ id: 'work', Todo: () => <section aria-label="My work">My work</section> }] } }}>
    <OperationsHome launcherGroups={grouped ? [analysis] : undefined} />
  </PlatformProvider></I18nProvider>);
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('keeps to-do, recent visits, favorites, systems and notices in reading order', async () => {
  mount();
  const ordered = [
    screen.getByRole('region', { name: 'My work' }),
    (await screen.findByRole('heading', { name: '최근 방문' })).closest('section')!,
    screen.getByRole('heading', { name: '즐겨찾기' }).closest('section')!,
    screen.getByRole('region', { name: '업무 시스템' }),
    screen.getByRole('region', { name: '공지' }),
  ];
  for (const [index, section] of ordered.slice(1).entries()) {
    expect(ordered[index].compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  }
});

it('places recent visits and favorites together beside to-do at wide widths', async () => {
  mount();
  const todo = screen.getByRole('region', { name: 'My work' });
  const recent = (await screen.findByRole('heading', { name: '최근 방문' })).closest('section')!;
  const favorites = screen.getByRole('heading', { name: '즐겨찾기' }).closest('section')!;
  const work = todo.closest('[data-home-work]');
  const personal = recent.closest('[data-home-personal]');
  expect(work?.nextElementSibling).toBe(personal);
  expect(personal?.contains(favorites)).toBe(true);
  expect(work?.parentElement?.className).toContain('@xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]');
});

it.each([true, false])('uses responsive two-column system rows and labels only configured groups (grouped=%s)', async grouped => {
  mount('ko', grouped);
  const systems = within(await screen.findByRole('region', { name: '업무 시스템' }));
  const list = systems.getByRole('list');
  expect(list.classList.contains('@3xl:grid-cols-2')).toBe(true);
  expect(list.classList.contains('grid-cols-2')).toBe(false);
  if (grouped) expect(systems.getByRole('heading', { name: '분석' }).classList.contains('t-card-title')).toBe(true);
  else expect(systems.queryByRole('heading')).toBeNull();
});

it('shows the home menu icon, subtitle, description and resume together and keeps iconless systems', async () => {
  mount();
  const marsLink = await screen.findByRole('link', { name: 'MARS 설비 생산성 설비별 생산성 이어서: 추세' });
  const icon = marsLink.firstElementChild;
  expect(icon?.matches('svg.lucide-activity[aria-hidden="true"]')).toBe(true);
  expect(marsLink.closest('li')?.hasAttribute('data-list-row')).toBe(true);
  expect(within(marsLink).getByText('설비별 생산성').classList.contains('row-meta')).toBe(true);
  const bravoLink = screen.getByRole('link', { name: 'BRAVO 목적' });
  expect(bravoLink.querySelector('svg')).toBeNull();
  expect(bravoLink.children).toHaveLength(1);
});

it.each([
  ['ko', '최근 방문', '즐겨찾기', '추세', '지금 조회 조건으로 그때 보던 화면을 엽니다.', '그 화면의 기본 보기로 이동합니다.'],
  ['en', 'Recent', 'Favorites', 'Trends', 'Opens previously visited screens', 'Opens the screen\'s default view'],
])('explains the two navigation modes on help buttons beside the titles (%s)', async (lang, recent, favorites, label, recentHint, favoriteHint) => {
  mount(lang);
  const recentTitle = await screen.findByRole('heading', { name: recent });
  const favoriteTitle = screen.getByRole('heading', { name: favorites });
  for (const [title, hint] of [[recentTitle, recentHint], [favoriteTitle, favoriteHint]] as const) {
    const help = within(title.closest('section')!).getByRole('button', { description: new RegExp(hint) });
    act(() => { help.focus(); });
    expect((await screen.findByRole('tooltip')).textContent).toContain(hint);
    act(() => { help.blur(); });
  }
  expect(within(recentTitle.closest('section')!).getByRole('link', { name: label }).getAttribute('href')).toContain('page=2');
  const favoriteHref = within(favoriteTitle.closest('section')!).getByRole('link', { name: label }).getAttribute('href');
  expect(favoriteHref).toContain('/mars/trends');
  expect(favoriteHref).not.toContain('page=');
});

it('uses list-row metadata and a shared, named remove icon in the personal lists', async () => {
  mount();
  const recent = within((await screen.findByRole('heading', { name: '최근 방문' })).closest('section')!);
  const favorites = within(screen.getByRole('heading', { name: '즐겨찾기' }).closest('section')!);
  for (const list of [recent, favorites]) {
    expect(list.getByRole('listitem').hasAttribute('data-list-row')).toBe(true);
    expect(list.getByRole('link').querySelector('.truncate')).toBeNull();
    expect(list.getByText('MARS').classList.contains('row-meta')).toBe(true);
  }
  expect(recent.getByText('방금').classList.contains('row-meta')).toBe(true);
  const remove = favorites.getByRole('button', { name: '즐겨찾기에서 제거' });
  expect(remove.querySelector('svg[aria-hidden="true"]')).toBeTruthy();
  expect(remove.classList.contains('focus-visible:ring-focus-ring')).toBe(true);
});

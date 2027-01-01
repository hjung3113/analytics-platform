import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { House } from 'lucide-react';
import { StrictMode, type ComponentType } from 'react';
import { expect, it } from 'vitest';
import { contextCapabilities, groupId, spaceId } from '@ap/contracts';
import { PlatformPage } from '@ap/components';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { testAdapter, testSpace } from '@ap/kernel/testing';
import { AppShell } from '../../frame/AppShell';
import { RouteOutlet } from '../../routing/RouteOutlet';
import { eachTabsApp, session, settle } from './test-support';

/** What «탭 배치» says of a screen whose menu the person may not open (#4523): neither its name nor its period. */
eachTabsApp();

const entry = (id: string, permission: 'platform:view' | 'console:access') => ({
  id, path: `/mars/${id}`, group: groupId('g'), label: { ko: `메뉴 ${id}`, en: id }, description: { ko: '', en: '' }, icon: House, primary: id === 'a',
  component: (() => <PlatformPage>{id}</PlatformPage>) as unknown as React.LazyExoticComponent<ComponentType<{ params: Record<string, string> }>>,
  permission, requiresScope: false, context: contextCapabilities({ time: 'apply' }), pageType: 'management' as const,
  features: { export: false, savedView: false, annotate: false, compare: false, board: true }, pageKeys: [],
});
const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'a' })], groups: [{ id: groupId('g'), label: { ko: '그룹', en: 'G' }, icon: House, space: spaceId('mars') }],
  menus: [entry('a', 'platform:view'), entry('closed', 'console:access')],
});
const pane = (id: string, menuId: string, day: string) => ({ id, screen: { menuId, params: {}, query: `?v=1&from=2026-09-${day}T00%3A00%3A00&to=2026-09-${day}T12%3A00%3A00` }, previous: null });
const group = (id: string) => ({ type: 'group', panes: [id], active: id });
const one = (id: string, name: string, menuId: string, day: string) => ({ id, name, panes: [pane('p0', menuId, day)], selectedPaneId: 'p0', tree: group('p0') });

const panel = () => screen.getByRole('dialog', { name: '탭 배치 저장 및 열기' });
const rows = () => [...panel().querySelectorAll<HTMLElement>('[data-layout]')];
async function openPanel(sheets: object[], at = '/mars/a?v=1') {
  localStorage.setItem(`platform:board:v2:${session.user.id}`, JSON.stringify({ v: 2, activeSheetId: 's0', sheets }));
  window.history.replaceState(null, '', at);
  render(<StrictMode><I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry} mainTabs><AppShell><RouteOutlet /></AppShell></PlatformProvider></I18nProvider></StrictMode>);
  await screen.findAllByRole('heading', { level: 1 });
  fireEvent.click(await screen.findByRole('button', { name: /^탭 배치 저장 및 열기/ }));
  await waitFor(() => { expect(panel()).toBeTruthy(); });
  await settle();
}

it('reads «권한이 없는 화면» without a period in the row, its tooltip and the name of its menu; the layout keeps its own name', async () => {
  await openPanel([
    one('s0', '아침', 'closed', '11'), one('s1', '아침', 'a', '12'),
    { ...one('s2', '나란히', 'a', '13'), panes: [pane('p0', 'a', '13'), pane('p1', 'closed', '21')], tree: { type: 'branch', dir: 'row', sizes: [50, 50], children: [group('p0'), group('p1')] } },
  ]);
  const [denied, , beside] = rows();
  expect([denied.getAttribute('aria-label'), denied.title, denied.textContent]).toEqual(['아침, 권한이 없는 화면, 열 수 있는 화면 없음', '아침\n권한이 없는 화면', '아침열 수 있는 화면 없음권한이 없는 화면']);
  expect(within(panel()).getByRole('button', { name: '아침 (권한이 없는 화면) 배치 메뉴' })).toBeTruthy();
  expect(beside.title).toMatch(/^나란히\n메뉴 a \| 권한이 없는 화면 · 2026-09-13/);
  expect(panel().innerHTML).not.toMatch(/메뉴 closed|2026-09-(11|21)/);
});

it('is found by those words, not by the name of the menu or its period', async () => {
  await openPanel([one('s0', '첫째', 'closed', '11'), ...Array.from({ length: 6 }, (_, i) => one(`s${i + 1}`, `배치 ${i}`, 'a', '12'))]);
  const find = (text: string) => { fireEvent.change(within(panel()).getByRole('textbox', { name: '배치 이름이나 화면 이름으로 찾기' }), { target: { value: text } }); return rows().map(row => row.dataset.layout); };
  expect(['closed', '09-11', '권한이 없는', '첫째'].map(find)).toEqual([[], [], ['s0'], ['s0']]);
});

it('is what the name of a new layout starts from, as the list shows that name later', async () => {
  await openPanel([one('s0', '아침', 'a', '12')], '/mars/closed?v=1');
  expect(within(panel()).getByRole<HTMLInputElement>('textbox', { name: '배치 이름' }).value).toBe('권한이 없는 화면');
});

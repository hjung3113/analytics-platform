import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { contextCapabilities, groupId, spaceId } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry, usePlatform, type MenuPlatform } from '@ap/kernel';
import { memoryStorage, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { PlatformPage } from '../PlatformPage';
import { DrillLayout, DrillPath, type DrillLayoutProps } from '../DrillLayout';

/** «최근 본 화면» left of the path (06 §12.7, #4381): what is listed is the Kernel's record; what a row says of its domain is the menu's. */
const step = (key: string, ko: string) => ({ key, label: { ko, en: key } });
const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'a' })],
  groups: [{ id: groupId('g'), label: { ko: '그룹', en: 'G' }, icon: House, space: spaceId('mars') }],
  menus: [{
    id: 'a', path: '/a', primary: true, group: groupId('g'), label: { ko: '메뉴', en: 'Menu' }, description: { ko: '', en: '' }, icon: House,
    permission: 'platform:view', requiresScope: false, context: contextCapabilities({ time: 'apply' }), pageType: 'analysis',
    features: { export: false, savedView: false, annotate: false, compare: false },
    pageKeys: ['type', 'module', 'basis', 'source', 'picked'], repeatedPageKeys: ['picked'], contextResetKeys: ['type', 'module', 'basis'],
    drill: {
      levels: [step('type', '타입'), { ...step('module', '모듈'), basisKey: 'basis', bases: [{ id: 'day', label: () => '일별' }], valueLabel: value => `${value}호` }],
      resetKeys: ['source', 'picked'], viewKeys: ['source'],
    },
  }],
});
const session = testSession(['platform:view']);
const adapter = testAdapter({ session: () => session });
let platform: MenuPlatform;
function Page(props: DrillLayoutProps) {
  platform = usePlatform();
  return <PlatformPage><DrillLayout {...props}>본문</DrillLayout></PlatformPage>;
}
const PERIOD = 'from=2026-09-24T00%3A00%3A00&to=2026-09-26T00%3A00%3A00';
const describeRow: DrillLayoutProps['recentScreens'] = ({ page }) => ({
  view: page.some(([key]) => key === 'source') ? '원본' : undefined,
  selection: `설비 ${page.filter(([key]) => key === 'picked').length}대`,
});
const mount = (node = <Page recentScreens={describeRow} />, more = '') => {
  window.history.replaceState(null, '', `/mars/a?v=1&${PERIOD}${more}`);
  return render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}>{node}</PlatformProvider></I18nProvider>);
};
const setPage = (patch: Parameters<MenuPlatform['setPage']>[0]) => { act(() => { platform.setPage(patch); }); };
const trigger = () => screen.getByRole('button', { name: '최근 본 화면' });
const open = async () => { fireEvent.keyDown(trigger(), { key: 'Enter' }); return within(await screen.findByRole('menu', { name: '최근 본 화면' })); };
const rows = (list: Awaited<ReturnType<typeof open>>) => list.getAllByRole('menuitem').map(item => [...item.firstElementChild!.children].map(line => line.textContent));
const pairs = () => new URLSearchParams(window.location.search);

beforeEach(() => { vi.stubGlobal('localStorage', memoryStorage()); vi.stubGlobal('sessionStorage', memoryStorage()); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

describe('«최근 본 화면»', () => {
  it('is not there unless the menu gives the option', () => {
    mount(<Page />);
    setPage({ type: 'PM' });
    expect(screen.queryByRole('button', { name: '최근 본 화면' })).toBeNull();
    expect(screen.getByRole('navigation', { name: '드릴 경로' }).previousElementSibling).toBeNull();
  });

  it('stands left of the path, and at the summary too', () => {
    mount();
    const button = trigger();
    setPage({ type: 'PM' });
    expect(trigger()).toBe(button);
    expect(screen.getByRole('navigation', { name: '드릴 경로' }).previousElementSibling).toBe(button);
  });

  it('keeps its button in a path of its own that has a summary', () => {
    function Alone() { platform = usePlatform(); return <DrillPath recentScreens={describeRow} summary="요약" />; }
    mount(<Alone />);
    const button = trigger();
    setPage({ type: 'PM' });
    expect(trigger()).toBe(button);
  });

  it('lists the shown screen first, each with its steps, selection and period', async () => {
    mount();
    setPage({ type: 'PM' });
    setPage({ module: '1', basis: 'day' });
    setPage({ picked: ['x', 'y'] });
    setPage({ source: 'runs' });
    const list = await open();
    const period = '2026-09-24 → 2026-09-25 (2일)';
    expect(rows(list).map(([title]) => title)).toEqual(['PM › 1호 · 일별 › 원본 현재 화면', 'PM › 1호 · 일별 본 화면', 'PM 본 화면', '전체 본 화면']);
    expect(rows(list)[1]?.[1]).toBe(`설비 2대 · ${period}`);
    expect(list.getAllByRole('menuitem').map(item => item.getAttribute('aria-current'))).toEqual(['page', null, null, null]);
  });

  it('opens a row as one Back step and moves focus to its step, as a drill does', async () => {
    mount();
    setPage({ type: 'PM' });
    setPage({ picked: ['x', 'y'] });
    setPage({ type: 'TR' });
    const length = window.history.length;
    const list = await open();
    fireEvent.click(list.getByRole('menuitem', { name: /^PM/ }));
    expect([pairs().get('type'), pairs().getAll('picked'), window.history.length]).toEqual(['PM', ['x', 'y'], length + 1]);
    await waitFor(() => { expect(document.activeElement).toBe(screen.getByRole('button', { name: '타입: PM' })); });
  });

  it('keeps focus on the button when the list closes without a pick', async () => {
    mount();
    setPage({ type: 'PM' });
    const list = await open();
    fireEvent.keyDown(list.getAllByRole('menuitem')[0]!, { key: 'Escape' });
    await waitFor(() => { expect(document.activeElement).toBe(trigger()); });
  });

  it.each([
    ['the menu says is missing', 'missing' as const, '현재 조회 조건에 없는 항목입니다.'],
    ['the menu cannot tell yet', 'checking' as const, '조회 결과 확인 중'],
  ])('does not open a row whose target %s, and says why', async (_, target, reason) => {
    mount(<Page recentScreens={() => ({ target })} />);
    setPage({ type: 'PM' });
    const list = await open();
    const row = list.getByRole('menuitem', { name: /^전체/ });
    expect(rows(list)[1]).toEqual(['전체 본 화면', '2026-09-24 → 2026-09-25 (2일)', reason]);
    expect(row.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(row);
    expect([pairs().get('type'), screen.queryByRole('menu') !== null]).toEqual(['PM', true]);
  });

  it('does not open a row seen under other conditions, and says why', async () => {
    mount();
    setPage({ type: 'PM' });
    act(() => { platform.setGlobal({ from: '2026-09-25T00:00:00' }); });
    setPage({ type: 'TR' });
    const list = await open();
    const last = list.getAllByRole('menuitem').at(-1)!;
    expect(rows(list).at(-1)?.at(-1)).toBe('이전 조회 조건에서 본 화면입니다.');
    fireEvent.click(last);
    expect(pairs().get('type')).toBe('TR');
  });
});

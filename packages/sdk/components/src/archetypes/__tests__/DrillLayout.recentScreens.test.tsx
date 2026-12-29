import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { House } from 'lucide-react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { contextCapabilities, groupId, spaceId } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry, usePlatform, useUnsavedGuard, type MenuPlatform } from '@ap/kernel';
import { PaneScreenProvider, SideScreenProvider, useLeaveRequest, useMainTab, type PaneScreen } from '@ap/kernel/host';
import { memoryStorage, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { PlatformPage } from '../PlatformPage';
import { DrillLayout, DrillPath, type DrillLayoutProps } from '../DrillLayout';

/** The bases the menu refuses now. */
const refused = new Set<string>();
/** The step values whose label was asked for. */
const labelled: string[] = [];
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
      levels: [step('type', '타입'), { ...step('module', '모듈'), basisKey: 'basis', bases: [{ id: 'day', label: () => '일별' }], valueLabel: value => { labelled.push(value); return `${value}호`; } }],
      resetKeys: ['source', 'picked'], viewKeys: ['source'], viewLabel: page => page.some(([key, value]) => key === 'source' && value === 'named') ? '선언한 보기' : undefined, isBasisAvailable: (_, id) => !refused.has(id),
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
afterEach(() => { cleanup(); refused.clear(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

describe('«최근 본 화면»', () => {
  it('is not there unless the menu gives the option', () => {
    mount(<Page />);
    setPage({ type: 'PM' });
    expect(screen.queryByRole('button', { name: '최근 본 화면' })).toBeNull();
    expect(screen.getByRole('navigation', { name: '드릴 경로' }).previousElementSibling).toBeNull();
  });

  it('takes no room at the summary until there is another screen to go back to', () => {
    mount();
    const button = () => screen.queryByRole('button', { name: '최근 본 화면' });
    expect(button()).toBeNull();
    setPage({ picked: ['x'] });
    expect(button()).toBeNull();
    setPage({ type: 'PM' });
    expect(button()).not.toBeNull();
  });

  it('has its place beside a path from the first render, unavailable with a reason, and opens nothing', () => {
    mount(undefined, '&type=PM');
    const button = trigger();
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(button.hasAttribute('disabled')).toBe(false);
    expect(button.title).toBe('돌아갈 화면 없음');
    expect(document.getElementById(button.getAttribute('aria-describedby')!)?.textContent).toBe('돌아갈 화면 없음');
    fireEvent.pointerDown(button, { button: 0, ctrlKey: false });
    for (const key of ['Enter', ' ', 'ArrowDown']) fireEvent.keyDown(button, { key });
    fireEvent.click(button);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(button.getAttribute('aria-expanded')).toBe('false');
  });

  it('turns available and unavailable in place, with the focus and the path kept', async () => {
    mount(undefined, '&type=PM');
    const path = screen.getByRole('navigation', { name: '드릴 경로' });
    const button = trigger();
    button.focus();
    setPage({ type: 'TR' });
    expect(trigger()).toBe(button);
    expect([button.getAttribute('aria-disabled'), button.title, button.hasAttribute('aria-describedby')]).toEqual([null, '', false]);
    expect((await open()).getAllByRole('menuitem')).toHaveLength(2);
    // Another Scope empties the record, with the list open.
    act(() => { platform.setGlobal({ scopeId: 'OTHER' }); platform.setPage({ type: 'TR' }); });
    await waitFor(() => { expect(screen.queryByRole('menu')).toBeNull(); });
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(trigger()).toBe(button);
    expect(screen.getByRole('navigation', { name: '드릴 경로' })).toBe(path);
    await waitFor(() => { expect(document.activeElement).toBe(button); });
    setPage({ type: 'PM' });
    expect(button.getAttribute('aria-disabled')).toBeNull();
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('stands left of the path, and at the summary too, without mounting the path again', () => {
    mount(undefined, '&type=PM');
    const path = screen.getByRole('navigation', { name: '드릴 경로' });
    setPage({ type: 'TR' });
    const button = trigger();
    expect(screen.getByRole('navigation', { name: '드릴 경로' })).toBe(path);
    expect(path.previousElementSibling).toBe(button);
    setPage({ type: null });
    expect(trigger()).toBe(button);
  });

  it('keeps its button in a path of its own that has a summary', () => {
    function Alone() { platform = usePlatform(); return <DrillPath recentScreens={describeRow} summary="요약" />; }
    mount(<Alone />);
    setPage({ type: 'PM' });
    const button = trigger();
    setPage({ type: null });
    expect(trigger()).toBe(button);
  });

  it('computes no row while the list is closed', async () => {
    mount();
    setPage({ type: 'PM', module: '1' });
    setPage({ type: 'TR', module: null });
    labelled.length = 0;
    setPage({ picked: ['x'] });
    expect(labelled).toEqual([]);
    await open();
    expect(labelled).toContain('1');
  });

  it('lists the shown screen first, each with its steps and selection', async () => {
    mount();
    setPage({ type: 'PM' });
    setPage({ module: '1', basis: 'day' });
    setPage({ picked: ['x', 'y'] });
    setPage({ source: 'runs' });
    const list = await open();
    expect(rows(list).map(([title]) => title)).toEqual(['PM › 1호 · 일별 › 원본 현재 화면', 'PM › 1호 · 일별 ', 'PM ', '전체 '].map(title => title.trimEnd()));
    expect(rows(list)[1]?.[1]).toBe('설비 2대');
    expect(list.getAllByRole('menuitem').map(item => item.getAttribute('aria-current'))).toEqual(['page', null, null, null]);
  });

  it('takes the name of a view from the declaration of the menu before the one a row gives (#4748)', async () => {
    mount();
    setPage({ type: 'PM' });
    setPage({ source: 'named' });
    expect(rows(await open()).map(([title]) => title)).toEqual(['PM › 선언한 보기 현재 화면', 'PM', '전체']);
  });

  it('tells the period of a row only where it differs from the one on view', async () => {
    mount();
    setPage({ type: 'PM' });
    setPage({ type: 'TR' });
    act(() => { platform.setGlobal({ from: '2026-09-25T00:00:00' }); platform.setPage({ type: 'TR' }); });
    const list = await open();
    expect(rows(list)).toEqual([
      ['TR 현재 화면', '설비 0대'],
      ['전체', '설비 0대'],
      ['PM', '설비 0대 · 2026-09-24 → 2026-09-25 (2일)', '이전 조회 조건에서 본 화면입니다.'],
      ['전체', '설비 0대 · 2026-09-24 → 2026-09-25 (2일)', '이전 조회 조건에서 본 화면입니다.'],
    ]);
  });

  it('compares the period a menu words itself in the same way', async () => {
    mount(<Page recentScreens={({ page }) => ({ period: page.some(([, value]) => value === 'PM') ? '어제' : '오늘' })} />);
    setPage({ type: 'PM' });
    setPage({ type: 'TR' });
    expect(rows(await open())).toEqual([['TR 현재 화면'], ['PM', '어제'], ['전체']]);
  });

  it('opens a row as one Back step', async () => {
    mount();
    setPage({ type: 'PM' });
    setPage({ picked: ['x', 'y'] });
    setPage({ type: 'TR' });
    const length = window.history.length;
    const list = await open();
    fireEvent.click(list.getByRole('menuitem', { name: /^PM/ }));
    expect([pairs().get('type'), pairs().getAll('picked'), window.history.length]).toEqual(['PM', ['x', 'y'], length + 1]);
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
    expect(rows(list)[1]).toEqual(['전체', reason]);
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

  it('does not open a row whose basis the person may no longer use, and says why', async () => {
    mount();
    setPage({ type: 'PM', module: '1', basis: 'day' });
    setPage({ type: 'TR', module: null, basis: null });
    refused.add('day');
    const list = await open();
    expect(rows(list)[1]).toEqual(['PM › 1호 · 일별', '설비 0대', '나누기 기준을 사용할 수 없습니다.']);
    const row = list.getByRole('menuitem', { name: /^PM/ });
    expect(row.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(row);
    expect([pairs().get('type'), screen.queryByRole('menu') !== null]).toEqual(['TR', true]);
  });

  /** Every place a drill can stand in, with a step to show and at level 0. The main screen is at a step of its own beside the other places, and comes first in the document. */
  it.each([
    ['a page of the main screen', 'main', 'step'], ['a page of the main screen', 'main', 'title'],
    ['a page of the side screen', 'side', 'step'], ['a page of the side screen', 'side', 'title'],
    ['a path of its own in the side screen', 'path', 'step'], ['a path of its own in the side screen', 'path', 'place'],
    ['a board pane', 'pane', 'step'], ['a board pane', 'pane', 'place'],
  ] as const)('keeps focus in %s (%s): its %s', async (_, place, target) => {
    const start = target === 'step' ? '&type=PM' : '';
    let tabs: ReturnType<typeof useMainTab>;
    let own: MenuPlatform;
    function Body({ here, alone }: { here: boolean; alone?: boolean }) {
      const screenOf = usePlatform();
      if (here) own = screenOf;
      return alone ? <DrillPath recentScreens={describeRow} /> : <PlatformPage><DrillLayout recentScreens={describeRow}>
        <button onClick={() => { screenOf.setPage({ type: 'PM' }, { focus: 'drill' }); }}>들어가기</button></DrillLayout></PlatformPage>;
    }
    function Board() {
      const [pane, setPane] = useState<PaneScreen>({ menuId: 'a', params: {}, query: `?v=1&${PERIOD}${target === 'step' ? '' : '&type=PM'}` });
      return <div data-pane-id="p" data-testid="pane" tabIndex={-1}><PaneScreenProvider paneId="p" screen={pane} onChange={setPane} onLeave={vi.fn()}><Body here /></PaneScreenProvider></div>;
    }
    function Split() {
      tabs = useMainTab();
      return <><main tabIndex={-1} data-testid="main"><Body here={place === 'main'} />{place === 'pane' && <Board />}</main>
        <SideScreenProvider onLeave={vi.fn()}><section data-side-screen tabIndex={-1} data-testid="side"><Body here={place === 'side' || place === 'path'} alone={place === 'path'} /></section></SideScreenProvider></>;
    }
    window.history.replaceState(null, '', `/mars/a?v=1&${PERIOD}${place === 'main' ? start : '&type=MAIN'}`);
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry} mainTabs><Split /></PlatformProvider></I18nProvider>);
    if (place === 'side' || place === 'path') act(() => { tabs.setSide({ menuId: 'a', params: {}, query: `?v=1&${PERIOD}${start}` }); });
    const root = screen.getByTestId(place === 'path' ? 'side' : place);
    if (place === 'pane') {
      const button = within(root).getByRole('button', { name: target === 'step' ? '들어가기' : '전체' });
      button.focus();
      fireEvent.click(button);
    } else {
      act(() => { own.setPage({ type: 'TR' }); });
      fireEvent.keyDown(within(root).getByRole('button', { name: '최근 본 화면' }), { key: 'Enter' });
      fireEvent.click((await screen.findAllByRole('menuitem'))[1]!);
    }
    await waitFor(() => {
      expect(document.activeElement).toBe(target === 'step' ? within(root).getByRole('button', { name: '타입: PM' }) : target === 'title' ? within(root).getByRole('heading', { name: '메뉴' }) : root);
    });
  });

  it.each(['pane', 'side'] as const)('keeps its place beside a path only where the screens are recorded: %s', place => {
    let tabs: ReturnType<typeof useMainTab>;
    const body = <DrillPath recentScreens={describeRow} />;
    const query = `?v=1&${PERIOD}&type=PM`;
    function Host() {
      tabs = useMainTab();
      return <div data-testid="place">{place === 'pane'
        ? <PaneScreenProvider paneId="p" screen={{ menuId: 'a', params: {}, query }} onChange={vi.fn()} onLeave={vi.fn()}>{body}</PaneScreenProvider>
        : <SideScreenProvider onLeave={vi.fn()}>{body}</SideScreenProvider>}</div>;
    }
    window.history.replaceState(null, '', `/mars/a?v=1&${PERIOD}`);
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry} mainTabs><Host /></PlatformProvider></I18nProvider>);
    if (place === 'side') act(() => { tabs.setSide({ menuId: 'a', params: {}, query }); });
    const root = within(screen.getByTestId('place'));
    expect(root.getByRole('navigation', { name: '드릴 경로' })).toBeTruthy();
    expect(root.queryAllByRole('button', { name: '최근 본 화면' }).map(button => button.getAttribute('aria-disabled'))).toEqual(place === 'side' ? ['true'] : []);
  });

  it('leaves the next closing of the list alone when a pick was written after its own list had closed', async () => {
    let edit: (dirty: boolean) => void;
    let leave: ReturnType<typeof useLeaveRequest>;
    function Guarded() {
      const [dirty, setDirty] = useState(false);
      useUnsavedGuard(dirty, { leaves: 'address' });
      edit = setDirty;
      leave = useLeaveRequest();
      return <Page recentScreens={describeRow} />;
    }
    mount(<Guarded />);
    setPage({ type: 'PM' });
    setPage({ type: 'TR' });
    act(() => { edit(true); });
    fireEvent.click((await open()).getByRole('menuitem', { name: /^PM/ }));
    await waitFor(() => { expect(screen.queryByRole('menu')).toBeNull(); });
    expect(pairs().get('type')).toBe('TR');
    act(() => { leave!.confirm(); });
    await waitFor(() => { expect(document.activeElement).toBe(screen.getByRole('button', { name: '타입: PM' })); });
    act(() => { edit(false); });
    fireEvent.keyDown((await open()).getAllByRole('menuitem')[0]!, { key: 'Escape' });
    await waitFor(() => { expect(document.activeElement).toBe(trigger()); });
  });
});

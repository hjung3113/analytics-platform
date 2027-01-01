import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { PaneScreen } from '@ap/kernel/host';
import type { LayoutNode, Sheet, TabLayoutDoc } from '../layout/model';
import { resetTabLayoutSessionsForTests } from '../layout/session';
import { liveTabsKey, resetLiveTabsForTests } from '../liveTabsSession';
import { beside, card, cards, click, eachTabsApp, go, host, main, mount, names, open, reported, session, settle, start, title } from './test-support';

/** Saved layouts and restored live tabs follow a retired menu to its successor (#4523, #2330). */
eachTabsApp();

const BOARD_KEY = `platform:board:v2:${session.user.id}`;
const TABS_KEY = liveTabsKey(`${window.location.origin}/ ${session.user.id}`);
const at = (menuId: string, more = '', params: Record<string, string> = {}): PaneScreen => ({
  menuId, params, query: `?v=1&from=2026-09-25T00%3A00%3A00&to=2026-09-26T00%3A00%3A00${more}`,
});
function sheet(id: string, name: string, ...screens: PaneScreen[]): Sheet {
  const panes = (screens.length > 0 ? screens : [null]).map((one, i) => ({ id: `p${i}`, screen: one, previous: null }));
  const groups = panes.map((pane): LayoutNode => ({ type: 'group', panes: [pane.id], active: pane.id }));
  return { id, name, panes, selectedPaneId: 'p0', tree: groups.length === 1 ? groups[0] : { type: 'branch', dir: 'row', sizes: groups.map(() => 100 / groups.length), children: groups } };
}
const writeBoard = (...sheets: Sheet[]) => {
  const raw = JSON.stringify({ v: 2, activeSheetId: sheets[0].id, sheets } satisfies TabLayoutDoc);
  localStorage.setItem(BOARD_KEY, raw);
  return raw;
};
const readBoard = () => JSON.parse(localStorage.getItem(BOARD_KEY)!) as TabLayoutDoc;

const trigger = () => screen.getByRole('button', { name: /^탭 배치 저장 및 열기/ });
const panel = () => screen.queryByRole('dialog', { name: '탭 배치 저장 및 열기' });
const inPanel = () => within(panel()!);
const press = async (element: HTMLElement) => { act(() => { element.focus(); }); await click(element); };
const openPanel = async () => { await press(trigger()); await waitFor(() => { expect(panel()).toBeTruthy(); }); await settle(); };
const rows = () => [...panel()!.querySelectorAll<HTMLElement>('[data-layout]')].map(one => one.getAttribute('aria-label'));
const layoutRow = (name: RegExp) => inPanel().getAllByRole('button', { name }).find(one => one.dataset.layout !== undefined)!;
const pressIn = (name: string) => press(inPanel().getByRole('button', { name }));
const rowMenu = async (name: string, item: string) => {
  const button = inPanel().getByRole('button', { name: new RegExp(`^${name}.*배치 메뉴$`) });
  act(() => { button.focus(); });
  fireEvent.keyDown(button, { key: 'Enter' });
  await click(await screen.findByRole('menuitem', { name: item }));
  await settle();
};
const mark = (name: string) => card(name).querySelector('[data-tab-layout]')?.getAttribute('data-tab-layout') ?? null;
const toasts = () => [...document.querySelectorAll('[data-toast-item]')].map(one => one.textContent).join('\n');
const undo = async () => { await click([...document.querySelectorAll<HTMLElement>('[data-toast-item] button')].filter(one => one.textContent === '실행 취소').at(-1)!); };
const change = async (part: string) => { await act(async () => { host.setPage({ part }); }); await settle(); };

describe('saved layouts follow a retired menu to its successor (#4523)', () => {
  it('lists a retired menu with its successor title, opens it, and leaves raw localStorage identical', async () => {
    const raw = writeBoard(sheet('s1', '옛 배치', at('old-b')));
    await start('/mars/a?v=1');
    await openPanel();
    expect(rows()).toEqual([expect.stringMatching(/^옛 배치, 메뉴 b .*, 새 탭에서 열기$/)]);
    expect(localStorage.getItem(BOARD_KEY)).toBe(raw);
    await press(layoutRow(/^옛 배치/));
    await waitFor(() => { expect(title()).toBe('메뉴 b'); });
    expect(window.location.pathname).toBe('/mars/b');
    expect(localStorage.getItem(BOARD_KEY)).toBe(raw);
  });

  it('opens a layout where one of several screens is retired, applying its page preset without writing localStorage', async () => {
    const raw = writeBoard(sheet('s1', '나란히', at('a'), at('old-c')));
    await start('/mars/a?v=1');
    await openPanel();
    expect(rows()).toEqual([expect.stringMatching(/^나란히, 메뉴 a \| 메뉴 c .*, 새 탭에서 열기$/)]);
    expect(rows()[0]).not.toMatch(/없어진 화면/);
    await press(layoutRow(/^나란히/));
    await waitFor(() => { expect(screen.getByRole('textbox', { name: 'c note' })).toBeTruthy(); });
    expect(title()).toBe('메뉴 a');
    expect(main.sides.map(({ screen: s }) => [s.menuId, new URLSearchParams(s.query).get('part')])).toEqual([['c', 'preset']]);
    expect(localStorage.getItem(BOARD_KEY)).toBe(raw);
  });

  it('renames retired route params and adds the page preset when absent, leaving raw localStorage identical', async () => {
    const raw = writeBoard(
      sheet('s1', '상세 기본', at('old-item', '', { legacyId: 'EQ-1' })),
      sheet('s2', '상세 지정', at('old-item', '&part=custom', { legacyId: 'EQ-2' })),
    );
    await start('/mars/a?v=1');
    await openPanel();
    expect(rows()).toEqual([
      expect.stringMatching(/^상세 기본, 메뉴 item .*, 새 탭에서 열기$/),
      expect.stringMatching(/^상세 지정, 메뉴 item .*, 새 탭에서 열기$/),
    ]);
    await press(layoutRow(/^상세 기본/));
    await waitFor(() => { expect(window.location.pathname).toBe('/mars/item/EQ-1'); });
    expect(new URLSearchParams(window.location.search).get('part')).toBe('preset');
    expect(localStorage.getItem(BOARD_KEY)).toBe(raw);

    await openPanel();
    await press(layoutRow(/^상세 지정/));
    await waitFor(() => { expect(window.location.pathname).toBe('/mars/item/EQ-2'); });
    expect(new URLSearchParams(window.location.search).get('part')).toBe('custom');
    expect(localStorage.getItem(BOARD_KEY)).toBe(raw);
  });

  it('writes moved screens on rename and delete/undo, and writes nothing on an unchanged rename', async () => {
    const raw = writeBoard(sheet('s1', '옛 배치', at('old-b')));
    await start('/mars/a?v=1');
    await openPanel();
    // Unchanged rename writes nothing.
    await rowMenu('옛 배치', '이름 바꾸기');
    await pressIn('이름 저장');
    expect(localStorage.getItem(BOARD_KEY)).toBe(raw);

    // Real rename writes the new name with the successor screen.
    await rowMenu('옛 배치', '이름 바꾸기');
    fireEvent.change(within(panel()!.querySelector('li')!).getByRole('textbox', { name: '배치 이름' }), { target: { value: '새 배치' } });
    await pressIn('이름 저장');
    await waitFor(() => { expect(rows()).toEqual([expect.stringMatching(/^새 배치, 메뉴 b/)]); });
    expect(readBoard().sheets[0]!.panes[0]!.screen!.menuId).toBe('b');

    // Delete and undo keeps the moved successor screen.
    await rowMenu('새 배치', '삭제');
    expect(toasts()).toContain('«새 배치» 배치를 삭제했습니다');
    await undo();
    expect(readBoard().sheets[0]!.panes[0]!.screen!.menuId).toBe('b');
    expect(readBoard().sheets[0]!.name).toBe('새 배치');
  });

  it('does not mark a pre-update linked tab as changed and lets save-over and its undo succeed without conflict', async () => {
    await start('/mars/a?v=1');
    await open('b');
    await click(card('메뉴 a'));
    cleanup(); resetLiveTabsForTests(); resetTabLayoutSessionsForTests();

    const savedScreen = at('old-c');
    const rawBoard = writeBoard(sheet('s1', '연결 배치', savedScreen));
    const live = JSON.parse(sessionStorage.getItem(TABS_KEY)!) as { v: number; board: TabLayoutDoc; closed: unknown[]; links?: unknown[] };
    const [tab1, tab2] = live.board.sheets;
    const retiredTab2: Sheet = { ...tab2!, panes: [{ id: 'p0', screen: savedScreen, previous: null }], selectedPaneId: 'p0', tree: { type: 'group', panes: ['p0'], active: 'p0' } };
    sessionStorage.setItem(TABS_KEY, JSON.stringify({
      ...live,
      board: { ...live.board, sheets: [tab1!, retiredTab2] },
      links: [{ tab: tab2!.id, sheet: 's1', seen: { screens: [savedScreen], share: 50 } }],
    }));

    mount();
    await screen.findAllByRole('heading', { level: 1 });
    await settle();

    // Linked tab shows successor title (with its preset drill level) and is NOT marked as changed.
    expect(names()).toEqual(['*메뉴 a', '메뉴 cpreset']);
    expect(mark('메뉴 cpreset')).toBe('saved');
    expect(localStorage.getItem(BOARD_KEY)).toBe(rawBoard);

    // Switch to the linked tab: still saved, save button disabled, localStorage untouched.
    await click(card('메뉴 cpreset'));
    await waitFor(() => { expect(title()).toBe('메뉴 c'); });
    expect(mark('메뉴 cpreset')).toBe('saved');
    await openPanel();
    expect(panel()).toHaveTextContent('저장한 배치와 같습니다');
    expect(inPanel().getByRole('button', { name: '배치 저장' })).toBeDisabled();
    expect(localStorage.getItem(BOARD_KEY)).toBe(rawBoard);
    await act(async () => { fireEvent.keyDown(document.activeElement!, { key: 'Escape' }); });

    // Edit and save over: succeeds without conflict, and undo restores the moved successor screen.
    await change('edited');
    expect(mark('메뉴 cedited')).toBe('changed');
    await openPanel();
    await pressIn('배치 저장');
    expect(toasts()).toContain('«연결 배치» 배치를 저장했습니다');
    expect(readBoard().sheets[0]!.panes[0]!.screen!.menuId).toBe('c');
    expect(readBoard().sheets[0]!.panes[0]!.screen!.query).toContain('part=edited');
    expect(mark('메뉴 cedited')).toBe('saved');

    await undo();
    expect(readBoard().sheets[0]!.panes[0]!.screen!.menuId).toBe('c');
    expect(readBoard().sheets[0]!.panes[0]!.screen!.query).toContain('part=preset');
    expect(mark('메뉴 cedited')).toBe('changed');
  });

  it('restores a window after an update with a retired side screen and a retired closed tab', async () => {
    await start('/mars/a?v=1');
    await open('b');
    await click(card('메뉴 a'));
    cleanup(); resetLiveTabsForTests(); resetTabLayoutSessionsForTests();

    const live = JSON.parse(sessionStorage.getItem(TABS_KEY)!) as { v: number; board: TabLayoutDoc; closed: unknown[] };
    const [tab1, tab2] = live.board.sheets;
    const withRetiredSide = sheet(tab2!.id, '', at('a'), at('old-c'));
    const closedTab = sheet('t3', '', at('old-b'));
    sessionStorage.setItem(TABS_KEY, JSON.stringify({
      ...live,
      board: { ...live.board, sheets: [tab1!, withRetiredSide] },
      closed: [{ sheet: closedTab, index: 2 }],
    }));

    mount();
    await screen.findAllByRole('heading', { level: 1 });
    await settle();

    // Hidden tab with retired side screen shows successor name and opens both screens.
    expect(cards().map(c => c.textContent)).toEqual(['메뉴 a', '메뉴 a메뉴 cpreset']);
    await click(card('메뉴 a메뉴 cpreset'));
    await waitFor(() => { expect(screen.getByRole('textbox', { name: 'c note' })).toBeTruthy(); });
    expect(main.sides.map(({ screen: s }) => [s.menuId, new URLSearchParams(s.query).get('part')])).toEqual([['c', 'preset']]);

    // Closed tab with retired menu shows successor name in closed list and reopens to the successor.
    await press(screen.getByRole('button', { name: /^탭 목록/ }));
    const closedOption = await screen.findByRole('option', { name: /메뉴 b/ });
    await click(closedOption);
    await waitFor(() => { expect(title()).toBe('메뉴 b'); });
    expect(window.location.pathname).toBe('/mars/b');
  });

  it('keeps a menu removed without a successor behaving as before', async () => {
    const raw = writeBoard(sheet('s1', '없어진 배치', at('ghost')));
    await start('/mars/a?v=1');
    await open('b');
    await openPanel();
    expect(rows()).toEqual([expect.stringMatching(/^없어진 배치, .*열 수 있는 화면 없음/)]);
    await press(layoutRow(/^없어진 배치/));
    expect(toasts()).toContain('이 배치의 화면이 모두 없어져 열 수 없습니다.');
    expect(title()).toBe('메뉴 b');
    expect(localStorage.getItem(BOARD_KEY)).toBe(raw);
  });

  it('deletes a sheet whose stored screens are still retired and undoes to its successor', async () => {
    writeBoard(sheet('s1', '옛 배치', at('old-b')));
    await start('/mars/a?v=1');
    await openPanel();
    expect(rows()).toEqual([expect.stringMatching(/^옛 배치, 메뉴 b/)]);
    await rowMenu('옛 배치', '삭제');
    expect(toasts()).toContain('«옛 배치» 배치를 삭제했습니다');
    await undo();
    expect(readBoard().sheets[0]!.name).toBe('옛 배치');
    expect(readBoard().sheets[0]!.panes[0]!.screen!.menuId).toBe('b');
    expect(reported).not.toHaveBeenCalled();
  });

  it('restores the active tab when its retired side screen is in both history.state and the stored list without looping', async () => {
    await start('/mars/a?v=1');
    await open('b');
    await beside('c');
    cleanup(); resetLiveTabsForTests(); resetTabLayoutSessionsForTests();

    const retiredState = JSON.parse(JSON.stringify(window.history.state).replaceAll('"menuId":"c"', '"menuId":"old-c"')) as unknown;
    window.history.replaceState(retiredState, '', window.location.pathname + window.location.search);
    sessionStorage.setItem(TABS_KEY, sessionStorage.getItem(TABS_KEY)!.replaceAll('"menuId":"c"', '"menuId":"old-c"'));

    const writes = vi.spyOn(sessionStorage, 'setItem');
    mount();
    await screen.findAllByRole('heading', { level: 1 });
    await settle();

    expect(reported).not.toHaveBeenCalled();
    expect(title()).toBe('메뉴 b');
    expect(main.sides.map(({ screen: s }) => [s.menuId, new URLSearchParams(s.query).get('part')])).toEqual([['c', 'preset']]);
    expect(names()).toEqual(['메뉴 a', '*메뉴 b메뉴 cpreset']);
    expect(screen.getByRole('textbox', { name: 'c note' })).toBeTruthy();
    const listWrites = writes.mock.calls.filter(([key]) => key === TABS_KEY).length;
    expect(listWrites).toBeLessThanOrEqual(1);
    writes.mockRestore();
  });

  it('restores a retired side screen present only in history.state with no stored list, without rewriting history on read', async () => {
    await start('/mars/a?v=1');
    await beside('c');
    cleanup(); resetLiveTabsForTests(); resetTabLayoutSessionsForTests();

    const retiredState = JSON.parse(JSON.stringify(window.history.state).replaceAll('"menuId":"c"', '"menuId":"old-c"')) as unknown;
    window.history.replaceState(retiredState, '', window.location.pathname + window.location.search);
    sessionStorage.clear();

    mount();
    await screen.findAllByRole('heading', { level: 1 });
    await settle();

    expect(reported).not.toHaveBeenCalled();
    expect(title()).toBe('메뉴 a');
    expect(main.sides.map(({ screen: s }) => [s.menuId, new URLSearchParams(s.query).get('part')])).toEqual([['c', 'preset']]);
    expect(screen.getByRole('textbox', { name: 'c note' })).toBeTruthy();
    expect(JSON.stringify(window.history.state)).toContain('"menuId":"old-c"');
  });

  it('resolves a retired side screen on Back and Forward history traversal', async () => {
    await start('/mars/a?v=1');
    await open('b');
    await beside('c');
    const retiredState = JSON.parse(JSON.stringify(window.history.state).replaceAll('"menuId":"c"', '"menuId":"old-c"')) as unknown;
    window.history.replaceState(retiredState, '', window.location.pathname + window.location.search);
    await click(card('메뉴 a'));
    await waitFor(() => { expect(title()).toBe('메뉴 a'); });

    // Back to the entry whose history.state holds old-c.
    await go(() => { window.history.back(); });
    await waitFor(() => { expect(title()).toBe('메뉴 b'); });
    expect(reported).not.toHaveBeenCalled();
    expect(main.sides.map(({ screen: s }) => [s.menuId, new URLSearchParams(s.query).get('part')])).toEqual([['c', 'preset']]);
    expect(screen.getByRole('textbox', { name: 'c note' })).toBeTruthy();

    // Go back to b (without side screen), then Forward back to the entry with old-c.
    await go(() => { window.history.back(); });
    await waitFor(() => { expect(main.sides).toEqual([]); });
    await go(() => { window.history.forward(); });
    await waitFor(() => { expect(main.sides.map(({ screen: s }) => [s.menuId, new URLSearchParams(s.query).get('part')])).toEqual([['c', 'preset']]); });
    expect(reported).not.toHaveBeenCalled();
    expect(title()).toBe('메뉴 b');
    expect(screen.getByRole('textbox', { name: 'c note' })).toBeTruthy();
  });

  it('opens and closes the settings window over an entry with a retired side screen without looping or losing the side', async () => {
    await start('/mars/a?v=1');
    await open('b');
    await beside('c');
    cleanup(); resetLiveTabsForTests(); resetTabLayoutSessionsForTests();

    const retiredState = JSON.parse(JSON.stringify(window.history.state).replaceAll('"menuId":"c"', '"menuId":"old-c"')) as unknown;
    window.history.replaceState(retiredState, '', window.location.pathname + window.location.search);
    sessionStorage.setItem(TABS_KEY, sessionStorage.getItem(TABS_KEY)!.replaceAll('"menuId":"c"', '"menuId":"old-c"'));

    mount();
    await screen.findAllByRole('heading', { level: 1 });
    await settle();

    await act(async () => { host.setSettingsOpen(true); });
    await settle();
    expect(host.settingsOpen).toBe(true);
    const replaced = vi.spyOn(window.history, 'replaceState');
    await go(() => { host.setSettingsOpen(false); });
    // The entry behind already says what is shown, under the old id: closing only looks at it.
    expect(replaced).not.toHaveBeenCalled();
    replaced.mockRestore();
    expect(host.settingsOpen).toBe(false);
    expect(reported).not.toHaveBeenCalled();
    expect(title()).toBe('메뉴 b');
    expect(main.sides.map(({ screen: s }) => [s.menuId, new URLSearchParams(s.query).get('part')])).toEqual([['c', 'preset']]);
    expect(screen.getByRole('textbox', { name: 'c note' })).toBeTruthy();
  });
});

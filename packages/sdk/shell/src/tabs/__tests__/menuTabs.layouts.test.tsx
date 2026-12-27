import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { PaneScreen } from '@ap/kernel/host';
import type { Board, LayoutNode, Sheet } from '../../board/boardModel';
import { card, cards, click, eachTabsApp, go, host, main, names, open, row, session, settle, start, title } from './test-support';

/** «탭 배치» on the assembled shell (#4523): what a save writes and says, how a layout opens, what a card shows of its layout, and where focus is after each. */
eachTabsApp();

const KEY = `platform:board:v2:${session.user.id}`;
/** As a tab holds it: Kernel gives a screen without a period one as it arrives, which a layout saved from a tab therefore always has. */
const at = (menuId: string, more = ''): PaneScreen => ({ menuId, params: {}, query: `?v=1&from=2026-09-25T00%3A00%3A00&to=2026-09-26T00%3A00%3A00${more}` });
function sheet(id: string, name: string, ...screens: PaneScreen[]): Sheet {
  const panes = (screens.length > 0 ? screens : [null]).map((one, i) => ({ id: `p${i}`, screen: one, previous: null }));
  const groups = panes.map((pane): LayoutNode => ({ type: 'group', panes: [pane.id], active: pane.id }));
  return { id, name, panes, selectedPaneId: 'p0', tree: groups.length === 1 ? groups[0] : { type: 'branch', dir: 'row', sizes: groups.map(() => 100 / groups.length), children: groups } };
}
const write = (...sheets: Sheet[]) => { localStorage.setItem(KEY, JSON.stringify({ v: 2, activeSheetId: sheets[0].id, sheets } satisfies Board)); };
const board = () => JSON.parse(localStorage.getItem(KEY) ?? '{"sheets":[]}') as Board;
/** The stored layouts: name and menus. */
const saved = () => board().sheets.filter(one => one.panes.some(pane => pane.screen)).map(one => `${one.name}: ${one.panes.map(pane => pane.screen?.menuId).join('+')}`);
/** Another window writes it. The event tells this one, as a browser does; without `told` it is still on its way. */
const elsewhere = async (sheets: Sheet[], told = true) => {
  write(...sheets);
  if (told) await act(async () => { window.dispatchEvent(new StorageEvent('storage', { key: KEY, newValue: localStorage.getItem(KEY) })); });
};

const trigger = () => screen.getByRole('button', { name: /^탭 배치 저장 및 열기/ });
const panel = () => screen.queryByRole('dialog', { name: '탭 배치 저장 및 열기' });
const inPanel = () => within(panel()!);
/** Presses with the mouse or a key: focus is on it first. */
const press = async (element: HTMLElement) => { act(() => { element.focus(); }); await click(element); };
const openPanel = async () => { await press(trigger()); await waitFor(() => { expect(panel()).toBeTruthy(); }); await settle(); };
const field = () => inPanel().getByRole<HTMLInputElement>('textbox', { name: '배치 이름' });
const type = (text: string) => { fireEvent.change(field(), { target: { value: text } }); };
const pressIn = (name: string) => press(inPanel().getByRole('button', { name }));
const layoutRow = (name: RegExp) => inPanel().getAllByRole('button', { name }).find(one => one.dataset.layout !== undefined)!;
const rows = () => [...panel()!.querySelectorAll<HTMLElement>('[data-layout]')].map(one => one.getAttribute('aria-label'));
const reason = () => [...panel()!.querySelectorAll('[role="alert"]')].map(one => one.textContent).join('');
const rowMenu = async (name: string, item: string) => {
  const button = inPanel().getByRole('button', { name: `${name} 배치 메뉴` });
  act(() => { button.focus(); });
  fireEvent.keyDown(button, { key: 'Enter' });
  await click(await screen.findByRole('menuitem', { name: item }));
  await settle();
};
const toasts = () => [...document.querySelectorAll('[data-toast-item]')].map(one => one.textContent).join('\n');
const undo = async () => { await click([...document.querySelectorAll<HTMLElement>('[data-toast-item] button')].filter(one => one.textContent === '실행 취소').at(-1)!); };
const mark = (name: string) => card(name).querySelector('[data-tab-layout]')?.getAttribute('data-tab-layout') ?? null;
const labelOf = (name: string) => card(name).getAttribute('aria-label');
/** Saves the shown tab under the name it is offered. */
const saveFirst = async () => { await openPanel(); await pressIn('배치 저장'); };
/** The shown tab `b`, and `a` beside it. */
const two = async () => { await start('/mars/a?v=1'); await open('b'); };
const change = async (part: string) => { await act(async () => { host.setPage({ part }); }); await settle(); };
const refusing = () => vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('full'); });

describe('saving the shown tab', () => {
  it('saves a tab without a layout under the name it offers, marks its card, and says so once it is stored', async () => {
    await two();
    await openPanel();
    expect([field().value, document.activeElement === field(), field().selectionStart, field().selectionEnd]).toEqual(['메뉴 b', true, 0, 4]);
    expect(panel()).toHaveTextContent('이 탭의 화면과 적용한 조회 조건을 저장합니다.');
    expect(panel()).toHaveTextContent('이 브라우저에만 저장');
    expect(panel()).toHaveTextContent('저장한 배치가 없습니다');
    await pressIn('배치 저장');
    expect(saved()).toEqual(['메뉴 b: b']);
    expect(toasts()).toContain('«메뉴 b» 배치를 저장했습니다');
    expect([panel(), document.activeElement]).toEqual([null, trigger()]);
    expect([mark('메뉴 b'), mark('메뉴 a'), names()]).toEqual(['saved', null, ['메뉴 a', '*메뉴 b']]);
    expect(labelOf('메뉴 b')).toMatch(/^메뉴 b.*, 저장한 배치$/);
  });

  it('saves both screens of a tab and their width, and says that it does', async () => {
    await two();
    await act(async () => { main.setSide(at('c')); });
    await settle();
    await openPanel();
    expect(panel()).toHaveTextContent('이 탭의 두 화면과 각 화면에 적용한 조회 조건, 화면 너비 비율을 저장합니다.');
    type('나란히');
    await pressIn('배치 저장');
    expect(saved()).toEqual(['나란히: b+c']);
    expect(cards()[1].getAttribute('aria-label')).toMatch(/저장한 배치 «나란히»$/);
  });

  it('saves over the layout of the tab only once the tab changed, and the undo puts the earlier one back', async () => {
    await two();
    await saveFirst();
    await openPanel();
    expect(panel()).toHaveTextContent('저장한 배치와 같습니다');
    expect(inPanel().getByRole('button', { name: '배치 저장' })).toBeDisabled();
    expect(document.activeElement).toBe(inPanel().getByRole('button', { name: '새 배치로 저장' }));
    await act(async () => { fireEvent.keyDown(document.activeElement!, { key: 'Escape' }); });
    await change('x');
    expect([mark('메뉴 b'), /, 저장한 배치, 수정됨$/.test(labelOf('메뉴 b')!)]).toEqual(['changed', true]);
    await openPanel();
    expect(panel()).toHaveTextContent('저장한 뒤 바뀌었습니다');
    await pressIn('배치 저장');
    expect([saved(), board().sheets.at(-1)!.panes[0].screen!.query.includes('part=x'), mark('메뉴 b')]).toEqual([['메뉴 b: b'], true, 'saved']);
    await undo();
    expect([board().sheets.at(-1)!.panes[0].screen!.query.includes('part=x'), mark('메뉴 b')]).toEqual([false, 'changed']);
  });

  it('saves a tab with a layout as a new one, which it has from then on', async () => {
    await two();
    await saveFirst();
    await openPanel();
    await pressIn('새 배치로 저장');
    expect([field().value, document.activeElement === field()]).toEqual(['메뉴 b (2)', true]);
    await pressIn('취소');
    expect(document.activeElement).toBe(inPanel().getByRole('button', { name: '새 배치로 저장' }));
    await pressIn('새 배치로 저장');
    type('둘째');
    await pressIn('배치 저장');
    expect(saved()).toEqual(['메뉴 b: b', '둘째: b']);
    expect(labelOf('메뉴 b')).toMatch(/저장한 배치 «둘째»$/);
    await undo();
    expect([saved(), labelOf('메뉴 b')]).toEqual([['메뉴 b: b'], expect.stringMatching(/, 저장한 배치$/)]);
  });

  it('keeps the mark on the card of a tab that is not shown', async () => {
    await two();
    await saveFirst();
    await change('x');
    await click(card('메뉴 a'));
    expect([title(), mark('메뉴 b'), mark('메뉴 a')]).toEqual(['메뉴 a', 'changed', null]);
  });

  it('stands in the rail with the mark of the one tab there is, also before there is a list', async () => {
    await start('/mars/a?v=1');
    const rail = document.querySelector<HTMLElement>('nav[aria-label="시스템 레일"]')!;
    expect([rail.contains(trigger()), trigger().textContent]).toEqual([true, '']);
    await openPanel();
    expect(document.activeElement).toBe(field());
    await pressIn('배치 저장');
    expect([saved(), cards()]).toEqual([['메뉴 a: a'], []]);
    await waitFor(() => { expect(document.activeElement).toBe(trigger()); });
    expect([trigger().getAttribute('aria-label'), trigger().querySelector('[data-tab-layout]')?.getAttribute('data-tab-layout')]).toEqual([expect.stringMatching(/^탭 배치 저장 및 열기, 메뉴 a.*, 저장한 배치$/), 'saved']);
    await change('x');
    expect(trigger().getAttribute('aria-label')).toMatch(/, 저장한 배치, 수정됨$/);
    await open('b');
    expect([rail.contains(trigger()), trigger().textContent, mark('메뉴 a')]).toEqual([false, '탭 배치', 'changed']);
  });

  it('offers only the list on the board, where there is no tab to save', async () => {
    await two();
    await saveFirst();
    await act(async () => { host.navigate('/board'); });
    await settle();
    await openPanel();
    expect([inPanel().queryByRole('button', { name: /배치 저장/ }), rows()]).toEqual([null, [expect.stringMatching(/^메뉴 b, .*열린 탭으로 이동$/)]]);
  });
});

describe('a save that is refused keeps the text and the focus, and says why', () => {
  const twenty = Array.from({ length: 20 }, (_, i) => sheet(`s${i}`, `배치 ${i}`, at('a')));
  it.each([
    { name: 'blank', given: [], text: '  ', why: '배치 이름을 입력하세요.' },
    { name: 'duplicate', given: [sheet('s1', '아침', at('a'))], text: '아침', why: '같은 이름의 배치가 있습니다. 다른 이름을 입력하세요.' },
    { name: 'full', given: twenty, text: '하나 더', why: '배치는 20개까지 저장할 수 있습니다. 쓰지 않는 배치를 삭제한 뒤 다시 저장하세요.' },
    { name: 'full with an empty sheet', given: [sheet('s0', '시트 1'), ...twenty.slice(1)], text: '하나 더', why: '배치는 20개까지 저장할 수 있습니다. 쓰지 않는 배치를 삭제한 뒤 다시 저장하세요. 분석 보드의 빈 시트도 이 수에 들어갑니다.' },
  ])('$name', async ({ given, text, why }) => {
    if (given.length > 0) write(...given);
    await two();
    await openPanel();
    const before = localStorage.getItem(KEY);
    type(text);
    act(() => { field().focus(); });
    fireEvent.submit(field());
    await settle();
    expect([reason(), field().value, document.activeElement === field(), localStorage.getItem(KEY), toasts()]).toEqual([why, text, true, before, '']);
  });

  it('failed: says nothing of a success, and «다시 시도» saves the same text', async () => {
    await two();
    await openPanel();
    type('밤');
    const blocked = refusing();
    act(() => { field().focus(); });
    fireEvent.submit(field());
    await settle();
    expect([reason(), field().value, document.activeElement === field(), toasts(), mark('메뉴 b')]).toEqual(['배치를 저장하지 못했습니다. 이 탭의 변경 내용은 남아 있습니다.', '밤', true, '', null]);
    blocked.mockRestore();
    await pressIn('다시 시도');
    expect([saved(), panel(), toasts().includes('«밤» 배치를 저장했습니다')]).toEqual([['밤: b'], null, true]);
  });

  it('«다시 시도» saves the name that is in the field by then', async () => {
    await two();
    await openPanel();
    type('밤');
    const blocked = refusing();
    fireEvent.submit(field());
    await settle();
    type('새벽');
    blocked.mockRestore();
    await pressIn('다시 시도');
    expect([saved(), toasts().includes('«새벽» 배치를 저장했습니다')]).toEqual([['새벽: b'], true]);
  });

  it('«다시 시도» of a name that is refused by then says why, with focus in the field', async () => {
    await two();
    await openPanel();
    const blocked = refusing();
    fireEvent.submit(field());
    await settle();
    type(' ');
    blocked.mockRestore();
    await pressIn('다시 시도');
    expect([saved(), reason(), document.activeElement]).toEqual([[], '배치 이름을 입력하세요.', field()]);
  });

  it('removed: a layout with a screen whose menu is gone is not saved over, and can be saved as a new one', async () => {
    await two();
    await saveFirst();
    const [mine] = board().sheets.slice(-1);
    await elsewhere([{ ...sheet(mine.id, mine.name, at('b'), at('lost')) }]);
    await openPanel();
    const before = localStorage.getItem(KEY);
    await pressIn('배치 저장');
    expect([reason(), localStorage.getItem(KEY)]).toEqual(['이 배치에는 더는 열 수 없는 화면이 있습니다. 새 배치로 저장하세요.', before]);
    await pressIn('새 배치로 저장');
    await pressIn('배치 저장');
    expect(saved()).toEqual(['메뉴 b: b+lost', '메뉴 b (2): b']);
  });

  it('newer: in the words of the board, with nothing to try again', async () => {
    await two();
    await openPanel();
    localStorage.setItem(KEY, JSON.stringify({ v: 9, sheets: [] }));
    fireEvent.submit(field());
    await settle();
    expect(reason()).toBe('더 새 버전에서 저장한 보드 · 이 화면에서는 조회 전용');
    expect(inPanel().queryByRole('button', { name: '다시 시도' })).toBeNull();
    expect(localStorage.getItem(KEY)).toBe('{"v":9,"sheets":[]}');
  });

  it('conflict: another window changed the layout first', async () => {
    await two();
    await saveFirst();
    const [mine] = board().sheets.slice(-1);
    await change('x');
    await openPanel();
    await elsewhere([{ ...mine, panes: [{ ...mine.panes[0], screen: at('c') }] }], false);
    await pressIn('배치 저장');
    expect([reason(), saved(), document.activeElement?.textContent]).toEqual(['다른 창이나 분석 보드에서 이 배치를 변경했습니다. 새 배치로 저장하세요.', ['메뉴 b: c'], '배치 저장']);
  });

  it('needs a name: another window deleted the layout, so the field for a new one is there', async () => {
    await two();
    await saveFirst();
    await change('x');
    await openPanel();
    await elsewhere([sheet('s9', '시트 1')], false);
    await pressIn('배치 저장');
    expect([reason(), document.activeElement]).toEqual(['저장한 배치가 삭제되어 덮어쓸 수 없습니다. 이름을 정해 새로 저장하세요.', field()]);
  });

  it('an undo after the layout changed again puts nothing back, and says so', async () => {
    await two();
    await saveFirst();
    const [mine] = board().sheets.slice(-1);
    await elsewhere([{ ...mine, name: '다른 이름' }]);
    await undo();
    expect([saved(), toasts().includes('그 뒤에 저장한 배치 목록이 바뀌어 되돌리지 못했습니다.')]).toEqual([['다른 이름: b'], true]);
  });
});

describe('the list', () => {
  const three = () => { write(sheet('s1', '아침', at('a')), sheet('s2', '점심', at('c')), sheet('s3', '저녁', at('news'))); };

  it('opens a layout that no tab has in a new tab, one Back step from where the person was', async () => {
    write(sheet('s1', '아침', at('c', '&part=x'), at('b')));
    await two();
    await openPanel();
    expect(rows()).toEqual([expect.stringMatching(/^아침, 메뉴 c \| 메뉴 b.*, 새 탭에서 열기$/)]);
    await press(layoutRow(/^아침/));
    await waitFor(() => { expect(title()).toBe('메뉴 c'); });
    expect([names(), host.pageParam('part'), main.side?.menuId]).toEqual([['메뉴 a', '메뉴 b', '*메뉴 c메뉴 b'], 'x', 'b']);
    expect([panel(), labelOf('메뉴 c메뉴 b')]).toEqual([null, expect.stringMatching(/저장한 배치 «아침»$/)]);
    expect(document.activeElement).toBe(card('메뉴 c메뉴 b'));
    await go(() => { window.history.back(); });
    expect(title()).toBe('메뉴 b');
  });

  it('goes to the tab that has it, as that one is now: the stored copy is not read back', async () => {
    await two();
    await saveFirst();
    await change('x');
    await click(card('메뉴 a'));
    await openPanel();
    expect(rows()).toEqual([expect.stringMatching(/^메뉴 b, .*, 수정됨 · 열린 탭으로 이동$/)]);
    await press(layoutRow(/^메뉴 b,/));
    await waitFor(() => { expect(title()).toBe('메뉴 b'); });
    expect([names(), host.pageParam('part'), mark('메뉴 b')]).toEqual([['메뉴 a', '*메뉴 b'], 'x', 'changed']);
  });

  it('opens one of three screens on the board', async () => {
    write(sheet('s0', '시트 1'), sheet('s1', '셋', at('a'), at('b'), at('c')));
    await two();
    await openPanel();
    await press(layoutRow(/^셋, .*화면 3개 · 분석 보드에서 열기$/));
    await waitFor(() => { expect(window.location.pathname).toBe('/board'); });
    expect([window.location.search, panel(), names()]).toEqual([expect.stringContaining('s1'), null, ['메뉴 a', '메뉴 b']]);
    await go(() => { window.history.back(); });
    expect(title()).toBe('메뉴 b');
  });

  it('opens one with a screen whose menu is gone on the board, which shows that pane as unavailable beside the other', async () => {
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    write(sheet('s0', '시트 1'), sheet('s1', '아침', at('a'), at('lost')));
    await two();
    await openPanel();
    await press(layoutRow(/^아침, 메뉴 a \| 없어진 화면.*, 없어진 화면 포함 · 분석 보드에서 열기$/));
    await waitFor(() => { expect(window.location.pathname).toBe('/board'); });
    expect([window.location.search, names()]).toEqual([expect.stringContaining('s1'), ['메뉴 a', '메뉴 b']]);
    expect(await screen.findAllByText('더는 보드에서 열 수 없는 화면')).toHaveLength(1);
    expect(await screen.findByLabelText('a note')).toBeTruthy();
    expect(saved()).toEqual(['아침: a+lost']);
  });

  it('treats a screen that no longer fits the path of its menu as a removed one, in the row and on opening', async () => {
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    write(sheet('s0', '시트 1'), sheet('s1', '낱개', { ...at('item'), params: { itemId: '7' } }), sheet('s2', '값 없음', at('item')), sheet('s3', '값 남음', { ...at('a'), params: { old: '1' } }));
    await two();
    await openPanel();
    expect(rows().map(one => one?.replace(/^([^,]*),.*, /, '$1: '))).toEqual(['낱개: 새 탭에서 열기', '값 없음: 없어진 화면 포함 · 분석 보드에서 열기', '값 남음: 없어진 화면 포함 · 분석 보드에서 열기']);
    await press(layoutRow(/^값 없음/));
    await waitFor(() => { expect(window.location.pathname).toBe('/board'); });
    expect([window.location.search, names()]).toEqual([expect.stringContaining('s2'), ['메뉴 a', '메뉴 b']]);
  });

  it('says both of a layout that has more screens than a tab and a removed one', async () => {
    write(sheet('s1', '넷', at('a'), at('b'), at('c'), at('lost')));
    await two();
    await openPanel();
    expect(rows()).toEqual([expect.stringMatching(/, 화면 4개, 없어진 화면 포함 · 분석 보드에서 열기$/)]);
  });

  it('asks before it leaves unsaved input, and stays with it on «머무르기»', async () => {
    write(sheet('s1', '아침', at('c')));
    await two();
    fireEvent.change(screen.getByLabelText('b note'), { target: { value: '메모' } });
    await openPanel();
    await press(layoutRow(/^아침/));
    await click(await screen.findByRole('button', { name: '머무르기' }));
    expect([title(), cards().length]).toEqual(['메뉴 b', 2]);
  });

  it('says so when another window deleted the layout before it was opened', async () => {
    three();
    await two();
    await openPanel();
    await elsewhere([sheet('s2', '점심', at('c'))], false);
    await press(layoutRow(/^아침/));
    expect([names(), toasts().includes('이미 삭제된 배치입니다.')]).toEqual([['메뉴 a', '*메뉴 b'], true]);
  });

  it('renames in place: a refusal keeps the text, Escape gives only the field up, and focus is back on the row', async () => {
    three();
    await two();
    await openPanel();
    const inRow = () => panel()!.querySelector<HTMLInputElement>('li input')!;
    await rowMenu('점심', '이름 바꾸기');
    expect([inRow().value, document.activeElement]).toEqual(['점심', inRow()]);
    fireEvent.change(inRow(), { target: { value: '아침' } });
    fireEvent.submit(inRow());
    await settle();
    expect([reason(), inRow().value, document.activeElement]).toEqual(['같은 이름의 배치가 있습니다. 다른 이름을 입력하세요.', '아침', inRow()]);
    await act(async () => { fireEvent.keyDown(inRow(), { key: 'Escape' }); });
    expect([panel() !== null, inRow(), document.activeElement, saved()[1]]).toEqual([true, null, layoutRow(/^점심/), '점심: c']);
    await rowMenu('점심', '이름 바꾸기');
    fireEvent.change(inRow(), { target: { value: '한낮' } });
    fireEvent.submit(inRow());
    await settle();
    expect([saved()[1], document.activeElement]).toEqual(['한낮: c', layoutRow(/^한낮/)]);
  });

  it.each([
    { name: 'left as it was', typed: [], expected: '다른 창에서 저장: c' },
    { name: 'edited and put back', typed: ['한낮', '점심'], expected: '다른 창에서 저장: c' },
    { name: 'edited', typed: ['한낮'], expected: '한낮: c' },
  ])('a name $name is submitted after another window renamed the layout: $expected', async ({ typed, expected }) => {
    write(sheet('s1', '점심', at('c')));
    await two();
    await openPanel();
    await rowMenu('점심', '이름 바꾸기');
    const inRow = () => panel()!.querySelector<HTMLInputElement>('li input')!;
    await elsewhere([sheet('s1', '다른 창에서 저장', at('c'))]);
    for (const value of typed) fireEvent.change(inRow(), { target: { value } });
    fireEvent.submit(inRow());
    await settle();
    expect([saved(), inRow(), reason()]).toEqual([[expected], null, '']);
  });

  it('«다시 시도» of a delete names the layout as another window renamed it, and goes to its neighbour', async () => {
    const four = ['하나', '둘', '셋', '넷'].map((name, i) => sheet(`s${i}`, name, at('a')));
    write(...four);
    await two();
    await openPanel();
    const blocked = refusing();
    await rowMenu('셋', '삭제');
    blocked.mockRestore();
    await elsewhere(four.map(one => (one.name === '셋' ? { ...one, name: '새 이름' } : one)));
    await pressIn('다시 시도');
    expect([saved(), toasts().includes('«새 이름» 배치를 삭제했습니다'), document.activeElement?.closest<HTMLElement>('[data-layout]')?.dataset.layout]).toEqual([['하나: a', '둘: a', '넷: a'], true, 's3']);
  });

  it('keeps the row that is being renamed, with its text, while the person searches for another', async () => {
    write(...Array.from({ length: 7 }, (_, i) => sheet(`s${i}`, i === 5 ? '여섯째' : `배치 ${i}`, at('a'))));
    await two();
    await openPanel();
    const inRow = () => panel()!.querySelector<HTMLInputElement>('li input');
    await rowMenu('배치 2', '이름 바꾸기');
    fireEvent.change(inRow()!, { target: { value: '한낮' } });
    fireEvent.change(inPanel().getByRole('textbox', { name: '배치 이름이나 화면 이름으로 찾기' }), { target: { value: '여섯째' } });
    expect([inRow()?.value, rows()]).toEqual(['한낮', [expect.stringMatching(/^여섯째/)]]);
    fireEvent.submit(inRow()!);
    await settle();
    expect(saved()[2]).toBe('한낮: a');
  });

  it('«다시 시도» renames to the name that is in the field by then', async () => {
    three();
    await two();
    await openPanel();
    await rowMenu('점심', '이름 바꾸기');
    const inRow = panel()!.querySelector<HTMLInputElement>('li input')!;
    fireEvent.change(inRow, { target: { value: '한낮' } });
    const blocked = refusing();
    fireEvent.submit(inRow);
    await settle();
    expect(reason()).toBe('배치 이름을 바꾸지 못했습니다.');
    fireEvent.change(inRow, { target: { value: '오후' } });
    blocked.mockRestore();
    await pressIn('다시 시도');
    expect([saved()[1], document.activeElement]).toEqual(['오후: c', layoutRow(/^오후/)]);
  });

  it('says what a delete takes along before it is pressed', async () => {
    three();
    await two();
    await openPanel();
    const button = inPanel().getByRole('button', { name: '점심 배치 메뉴' });
    act(() => { button.focus(); });
    fireEvent.keyDown(button, { key: 'Enter' });
    const item = await screen.findByRole('menuitem', { name: '삭제' });
    const what = '열려 있는 탭은 남고, 분석 보드의 시트도 함께 사라집니다.';
    expect(item).toHaveAccessibleDescription(what);
    expect([within(item).getByText(what).classList.contains('sr-only'), saved().length]).toEqual([false, 3]);
  });

  it('deletes at once, with focus on the neighbouring row; open tabs stay, and the undo brings it back', async () => {
    three();
    await two();
    await openPanel();
    await press(layoutRow(/^점심/));
    await waitFor(() => { expect(title()).toBe('메뉴 c'); });
    await openPanel();
    await rowMenu('점심', '삭제');
    expect([saved(), document.activeElement]).toEqual([['아침: a', '저녁: news'], layoutRow(/^저녁/)]);
    expect(toasts()).toContain('«점심» 배치를 삭제했습니다. 열려 있는 탭은 그대로 남습니다.');
    expect([names(), mark('메뉴 c')]).toEqual([['메뉴 a', '메뉴 b', '*메뉴 c'], null]);
    await undo();
    expect([saved(), mark('메뉴 c')]).toEqual([['아침: a', '점심: c', '저녁: news'], 'saved']);
  });

  it('a delete that the browser refuses leaves the row, with «다시 시도»', async () => {
    three();
    await two();
    await openPanel();
    const blocked = refusing();
    await rowMenu('점심', '삭제');
    expect([reason(), rows().length, toasts()]).toEqual(['배치를 삭제하지 못했습니다.', 3, '']);
    blocked.mockRestore();
    await pressIn('다시 시도');
    expect([saved(), document.activeElement]).toEqual([['아침: a', '저녁: news'], layoutRow(/^저녁/)]);
  });

  it('gives the screens and the period a line of their own, and cuts the screens before the period', async () => {
    write(sheet('s1', '아침', at('a'), at('b'), at('c')));
    await two();
    await openPanel();
    const button = layoutRow(/^아침/);
    const [first, second] = [...button.querySelectorAll('[data-line]')];
    const [screens, period] = [...second?.children ?? []];
    expect([first?.textContent, screens?.textContent, period?.textContent]).toEqual(['아침화면 3개 · 분석 보드에서 열기', '메뉴 a | 메뉴 b | 메뉴 c', expect.stringMatching(/^ · 2026-09-25/)]);
    expect([screens.classList.contains('truncate'), period.classList.contains('truncate'), period.classList.contains('shrink-0')]).toEqual([true, false, true]);
    // Both names still say it in one piece.
    const about = `${screens.textContent}${period.textContent}`;
    expect([button.getAttribute('aria-label'), button.title]).toEqual([`아침, ${about}, 화면 3개 · 분석 보드에서 열기`, `아침\n${about}`]);
  });

  it('has a search over names and screens for more than six, and tells two of one name apart', async () => {
    write(...Array.from({ length: 5 }, (_, i) => sheet(`s${i}`, `배치 ${i}`, at('a'))), sheet('t1', '같은', at('b')), sheet('t2', '같은', at('c')));
    await two();
    await openPanel();
    const search = inPanel().getByRole<HTMLInputElement>('textbox', { name: '배치 이름이나 화면 이름으로 찾기' });
    expect(inPanel().getByRole('button', { name: /^같은 \(메뉴 c.*\) 배치 메뉴$/ })).toBeTruthy();
    fireEvent.change(search, { target: { value: '메뉴 c' } });
    expect(rows()).toEqual([expect.stringMatching(/^같은, 메뉴 c/)]);
    fireEvent.change(search, { target: { value: '없는 이름' } });
    expect([rows(), panel()!.textContent.includes('검색 결과가 없습니다'), panel()!.textContent.includes('저장한 배치가 없습니다')]).toEqual([[], true, false]);
    await pressIn('검색어 지우기');
    expect([rows().length, document.activeElement]).toEqual([7, search]);
  });

  it('numbers rows that read the same, in the row and in the name of its menu, and keeps the number of a row while it has a twin', async () => {
    write(sheet('t1', '같은', at('a')), sheet('t2', '같은', at('a', '&part=x')), sheet('t3', '같은', at('a', '&part=y')), sheet('u1', '다른', at('a')), sheet('u2', '같은', at('b')));
    await two();
    await openPanel();
    const label = (name: string, number: string) => expect.stringMatching(new RegExp(`^${name}${number} · 2026`));
    const menus = () => [...panel()!.querySelectorAll('li [aria-haspopup="menu"]')].map(one => one.getAttribute('aria-label'));
    expect(rows()).toEqual([label('같은, 메뉴 a', ' \\(1\\)'), label('같은, 메뉴 a', ' \\(2\\)'), label('같은, 메뉴 a', ' \\(3\\)'), label('다른, 메뉴 a', ''), label('같은, 메뉴 b', '')]);
    expect(menus().slice(0, 3)).toEqual([1, 2, 3].map(n => expect.stringMatching(new RegExp(`^같은 \\(메뉴 a \\(${n}\\) · 2026.*\\) 배치 메뉴$`))));
    expect([layoutRow(/\(2\)/).textContent, layoutRow(/\(2\)/).title]).toEqual([expect.stringContaining('메뉴 a (2) · 2026'), expect.stringMatching(/^같은\n메뉴 a \(2\) · 2026/)]);
    await elsewhere([sheet('t2', '같은', at('a', '&part=x')), sheet('t3', '같은', at('a', '&part=y'))]);
    expect(rows()).toEqual([label('같은, 메뉴 a', ' \\(2\\)'), label('같은, 메뉴 a', ' \\(3\\)')]);
  });

  it('says that it cannot read the layouts, not that there are none', async () => {
    localStorage.setItem(KEY, '{broken');
    await two();
    await openPanel();
    expect([panel()!.textContent.includes('저장된 보드를 읽을 수 없어'), panel()!.textContent.includes('저장한 배치가 없습니다')]).toEqual([true, false]);
  });
});

describe('the keyboard', () => {
  it('an Enter that ends a Korean syllable does not save, and an Escape there closes nothing', async () => {
    await two();
    await openPanel();
    fireEvent.compositionStart(field());
    // False: the browser is told not to submit.
    expect(fireEvent.keyDown(field(), { key: 'Enter', isComposing: true })).toBe(false);
    await act(async () => { fireEvent.keyDown(field(), { key: 'Escape', isComposing: true }); });
    expect([panel() !== null, saved()]).toEqual([true, []]);
    fireEvent.compositionEnd(field());
    expect(fireEvent.keyDown(field(), { key: 'Enter' })).toBe(false);
    expect(fireEvent.keyDown(field(), { key: 'Enter' })).toBe(true);
  });

  it('Escape gives up the field for a new layout, then the popover, and focus is on its button', async () => {
    await two();
    await saveFirst();
    await openPanel();
    await pressIn('새 배치로 저장');
    await act(async () => { fireEvent.keyDown(field(), { key: 'Escape' }); });
    expect([panel() !== null, document.activeElement?.textContent]).toEqual([true, '새 배치로 저장']);
    await act(async () => { fireEvent.keyDown(document.activeElement!, { key: 'Escape' }); });
    await settle();
    expect([panel(), document.activeElement]).toEqual([null, trigger()]);
  });

  const arrow = (key: 'ArrowDown' | 'ArrowUp', more: object = {}) => fireEvent.keyDown(document.activeElement!, { key, ...more });
  const seven = () => { write(...Array.from({ length: 7 }, (_, i) => sheet(`s${i}`, `배치 ${i}`, at('a')))); };
  const spot = () => (document.activeElement as HTMLElement).dataset.layout ?? (document.activeElement as HTMLElement).dataset.spot;

  it('the arrows go from the search to the rows and back, and bring the row into view', async () => {
    seven();
    await two();
    await openPanel();
    act(() => { inPanel().getByRole('textbox', { name: '배치 이름이나 화면 이름으로 찾기' }).focus(); });
    const seen = vi.spyOn(Element.prototype, 'scrollIntoView');
    // False: the browser is told not to scroll the list or move the caret.
    expect([arrow('ArrowDown'), spot()]).toEqual([false, 's0']);
    expect([seen.mock.contexts.at(-1), seen.mock.lastCall]).toEqual([document.activeElement, [{ block: 'nearest' }]]);
    arrow('ArrowDown');
    expect(spot()).toBe('s1');
    arrow('ArrowUp'); arrow('ArrowUp');
    expect(spot()).toBe('search');
    expect([arrow('ArrowUp'), spot()]).toEqual([true, 'search']);
    act(() => { layoutRow(/^배치 6/).focus(); });
    arrow('ArrowDown');
    expect(spot()).toBe('s6');
    expect([...panel()!.querySelectorAll('[data-layout], [data-spot="search"]')].some(one => one.hasAttribute('tabindex'))).toBe(false);
  });

  it('an arrow goes over the rows that match only, and does nothing while a syllable is composed or with a modifier', async () => {
    seven();
    await two();
    await openPanel();
    const search = inPanel().getByRole('textbox', { name: '배치 이름이나 화면 이름으로 찾기' });
    act(() => { search.focus(); });
    fireEvent.change(search, { target: { value: '배치 4' } });
    for (const more of [{ isComposing: true }, { keyCode: 229 }, { shiftKey: true }, { altKey: true }]) expect([arrow('ArrowDown', more), spot()]).toEqual([true, 'search']);
    arrow('ArrowDown');
    expect(spot()).toBe('s4');
  });

  it('a menu picked from the sidebar closes it', async () => {
    await two();
    await openPanel();
    await click(row('c'));
    await waitFor(() => { expect(title()).toBe('메뉴 c'); });
    expect(panel()).toBeNull();
  });
});

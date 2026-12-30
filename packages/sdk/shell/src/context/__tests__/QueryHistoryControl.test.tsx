import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Activity, Profiler, StrictMode, useLayoutEffect, useState } from 'react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { buildQuery, emptyGlobal, type QueryHistoryEntry, type QueryHistoryStore, groupId, spaceId } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider, useQueryDraft } from '@ap/kernel';
import { createFakeSavedViewStore, memoryStorage, noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { QueryBarExtensionContext } from '@ap/components';
import { CONDITION_MESSAGES } from '../text';
import { GlobalContextBar } from '../GlobalContextBar';
const menu = { id: 'home', group: groupId('overview'), primary: true, path: '/', icon: House, label: { ko: '조회', en: 'Query' }, description: { ko: '', en: '' }, permission: 'platform:view' as const, requiresScope: false, context: { ...noContext, time: 'apply' as const }, pageType: 'analysis' as const, features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: ['filter'], query: { mode: 'apply' as const } };
const registry = createRegistry({ spaces: [testSpace()], groups: [{ id: groupId('overview'), label: menu.label, icon: House, space: spaceId('mars') }], menus: [menu] });
const global = { ...emptyGlobal, from: '2026-09-01T00:00:00', to: '2026-09-02T00:00:00' };
const historyPeriodName = /기간 2026-09-01 → 2026-09-01 \(1일\)/;
let draft: ReturnType<typeof useQueryDraft>;
function Probe() { draft = useQueryDraft(); return null; }
async function openHistory(user: ReturnType<typeof userEvent.setup>) {
  const trigger = screen.getByRole('button', { name: '조회 조건 동작' });
  await user.click(trigger);
  await user.click(screen.getByRole('menuitem', { name: '최근 조건' }));
  return trigger;
}
const entries = [
  { id: 'a', query: buildQuery(global, [['filter', 'own-history']]), schemaVersion: 1 as const, count: 1, lastAppliedAt: 2 },
  { id: 'b', query: buildQuery({ ...global, roomNames: ['SECRET'] }), schemaVersion: 1 as const, count: 1, lastAppliedAt: 1 },
];
function mount(enabled = true, rows = entries) {
  const store: QueryHistoryStore = { list: vi.fn(async () => rows), record: vi.fn(async () => {}), remove: vi.fn(async () => {}), clear: vi.fn(async () => {}) };
  const session = testSession(['platform:view']);
  window.history.replaceState(null, '', '/' + buildQuery(global));
  render(<I18nProvider><PlatformProvider registry={registry} adapter={testAdapter({ session: () => session })} queryHistory={enabled ? store : undefined}><Probe /><GlobalContextBar /></PlatformProvider></I18nProvider>);
  return store;
}
beforeEach(() => { vi.stubGlobal('localStorage', memoryStorage()); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
it('opens history directly from the folded overflow and restores focus', async () => {
  const user = userEvent.setup();
  mount();
  const overflow = await openHistory(user);
  expect(await screen.findByRole('button', { name: historyPeriodName })).toBeVisible();
  expect(screen.queryByRole('button', { name: '최근 조건' })).toBeNull();
  await user.keyboard('{Escape}');
  await waitFor(() => expect(overflow).toHaveFocus());
});
it.each(['Enter', 'Space'] as const)('restores a clean draft with %s and returns focus on Escape', async key => {
  mount();
  const user = userEvent.setup();
  const trigger = await openHistory(user);
  const restore = await screen.findByRole('button', { name: historyPeriodName });
  act(() => restore.focus());
  await user.keyboard(key === 'Enter' ? '{Enter}' : ' ');
  await waitFor(() => expect(draft.draft.page).toEqual([['filter', 'own-history']]));
  expect(window.location.search).not.toContain('own-history');
  await waitFor(() => expect(trigger).toHaveFocus());
  await openHistory(user);
  fireEvent.keyDown(await screen.findByRole('list', { name: '최근 조회 조건' }), { key: 'Escape' });
  await waitFor(() => expect(trigger).toHaveFocus());
});
it('does not expose raw page keys in history summaries', async () => {
  mount();
  await openHistory(userEvent.setup());
  const restore = await screen.findByRole('button', { name: historyPeriodName });
  expect(restore).not.toHaveTextContent('filter');
  expect(restore).not.toHaveTextContent('own-history');
});
it('masks unavailable values and cancels clear confirmation', async () => {
  const store = mount();
  await openHistory(userEvent.setup());
  const unavailable = await screen.findByRole('button', { name: /현재 사용할 수 없음/ });
  expect(unavailable).toHaveAttribute('aria-disabled', 'true');
  fireEvent.click(unavailable);
  expect(draft.draft.page).toEqual([]);
  expect(document.body.innerHTML).not.toContain('SECRET');
  fireEvent.click(screen.getByRole('button', { name: '모두 지우기' }));
  fireEvent.click(screen.getByRole('button', { name: '취소' }));
  expect(store.clear).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '모두 지우기' }));
  fireEvent.click(screen.getByRole('button', { name: '지우기 확인' }));
  await waitFor(() => expect(store.clear).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getAllByRole('button', { name: /조건 삭제/ })[0]);
  await waitFor(() => expect(store.remove).toHaveBeenCalledWith(expect.anything(), 'a'));
});
it('has no control without an injected store', () => {
  mount(false); expect(screen.queryByRole('button', { name: '최근 조건' })).toBeNull();
});

it('labels a history entry from less than a minute ago as just now', async () => {
  mount(true, [{ ...entries[0], lastAppliedAt: Date.now() - 20_000 }]);
  await openHistory(userEvent.setup());
  await screen.findByRole('button', { name: historyPeriodName });
  expect(screen.getByText('방금')).toBeVisible();
});

it('keeps keyboard focus through clear confirmation, cancellation and the empty list', async () => {
  const store = mount();
  vi.mocked(store.clear).mockImplementation(async () => { vi.mocked(store.list).mockResolvedValue([]); });
  await openHistory(userEvent.setup());
  await screen.findByRole('button', { name: historyPeriodName });
  const clear = screen.getByRole('button', { name: '모두 지우기' });
  act(() => clear.focus());
  fireEvent.click(clear);
  const cancel = screen.getByRole('button', { name: '취소' });
  expect(cancel).toHaveFocus();
  fireEvent.click(cancel);
  expect(screen.getByRole('button', { name: '모두 지우기' })).toHaveFocus();
  expect(store.clear).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '모두 지우기' }));
  const confirm = screen.getByRole('button', { name: '지우기 확인' });
  act(() => confirm.focus());
  fireEvent.click(confirm);
  await screen.findByText('최근 조회 조건이 없습니다.');
  expect(store.clear).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('list', { name: '최근 조회 조건' })).toHaveFocus();
});

it.each(['click', 'Enter'] as const)('confirms replacing a dirty draft selected by %s', async gesture => {
  mount();
  const user = userEvent.setup();
  const trigger = await openHistory(user);
  const restore = await screen.findByRole('button', { name: historyPeriodName });
  act(() => draft.setDraftPage({ filter: 'unapplied' }));
  const choose = async () => {
    if (gesture === 'click') await user.click(restore);
    else { act(() => restore.focus()); await user.keyboard('{Enter}'); }
  };

  await choose();
  expect(screen.getByRole('group', { name: '적용하지 않은 변경이 있습니다. 이 조건으로 바꿀까요?' })).toBeVisible();
  expect(draft.draft.page).toEqual([['filter', 'unapplied']]);
  const cancel = screen.getByRole('button', { name: '취소' });
  expect(cancel).toHaveFocus();
  await user.click(cancel);
  expect(draft.draft.page).toEqual([['filter', 'unapplied']]);
  expect(screen.queryByRole('button', { name: '바꾸기' })).toBeNull();
  expect(restore).toHaveFocus();

  await choose();
  await user.click(screen.getByRole('button', { name: '바꾸기' }));
  await waitFor(() => expect(draft.draft.page).toEqual([['filter', 'own-history']]));
  expect(window.location.search).not.toContain('own-history');
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(trigger).toHaveFocus();
});

it('names the history dialog', async () => {
  mount();
  await openHistory(userEvent.setup());
  expect(await screen.findByRole('dialog', { name: '최근 조건' })).toBeVisible();
});

it('pairs each restore button with its delete button and focuses the surviving row after deletion', async () => {
  const store = mount();
  vi.mocked(store.remove).mockImplementation(async () => { vi.mocked(store.list).mockResolvedValue([entries[1]]); });
  const user = userEvent.setup();
  await openHistory(user);
  const first = await screen.findByRole('button', { name: historyPeriodName });
  const last = await screen.findByRole('button', { name: /현재 사용할 수 없음/ });
  const list = screen.getByRole('list', { name: '최근 조회 조건' });
  const [firstRow, lastRow] = within(list).getAllByRole('listitem');
  const remove = within(firstRow).getByRole('button', { name: '1번째 조건 삭제' });
  expect(firstRow).toContainElement(first);
  expect(lastRow).toContainElement(last);
  expect(within(lastRow).getByRole('button', { name: '2번째 조건 삭제' })).toBeVisible();
  expect(list).toHaveFocus();
  await user.tab();
  expect(first).toHaveFocus();
  await user.tab();
  expect(remove).toHaveFocus();
  await user.keyboard('{Enter}');
  await waitFor(() => expect(store.remove).toHaveBeenCalledWith(expect.anything(), 'a'));
  await waitFor(() => expect(screen.getByRole('button', { name: '1번째 조건 삭제' })).toHaveFocus());
});

it('focuses the next, previous, then list when removing middle, last and only history rows', async () => {
  let current = [
    entries[0]!,
    { id: 'mid', query: buildQuery(global, [['filter', 'm']]), schemaVersion: 1 as const, count: 1, lastAppliedAt: 2 },
    entries[1]!,
  ];
  const store = mount(true, current);
  vi.mocked(store.list).mockImplementation(async () => current);
  vi.mocked(store.remove).mockImplementation(async (_, id) => { current = current.filter(row => row.id !== id); });
  const user = userEvent.setup();
  await openHistory(user);
  await screen.findByRole('button', { name: '3번째 조건 삭제' });
  const remove2 = screen.getByRole('button', { name: '2번째 조건 삭제' });
  act(() => remove2.focus());
  await user.keyboard('{Enter}');
  await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(2));
  expect(screen.getByRole('button', { name: '2번째 조건 삭제' })).toHaveFocus();
  await user.keyboard('{Enter}');
  await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(1));
  expect(screen.getByRole('button', { name: '1번째 조건 삭제' })).toHaveFocus();
  await user.keyboard('{Enter}');
  await waitFor(() => expect(screen.queryAllByRole('listitem')).toHaveLength(0));
  expect(screen.getByRole('list', { name: '최근 조회 조건' })).toHaveFocus();
});

it('keeps the focus the person moved to another history row while one above it leaves', async () => {
  let current = [entries[0]!, { id: 'mid', query: buildQuery(global, [['filter', 'm']]), schemaVersion: 1 as const, count: 1, lastAppliedAt: 2 }, entries[1]!];
  const store = mount(true, current);
  vi.mocked(store.list).mockImplementation(async () => current);
  let release!: () => void;
  vi.mocked(store.remove).mockImplementation((_, id) => new Promise<void>(resolve => { release = () => { current = current.filter(row => row.id !== id); resolve(); }; }));
  await openHistory(userEvent.setup());
  const first = await screen.findByRole('button', { name: '1번째 조건 삭제' });
  act(() => first.focus());
  fireEvent.click(first);
  const third = screen.getByRole('button', { name: '3번째 조건 삭제' });
  fireEvent.keyDown(first, { key: 'Tab' });
  act(() => third.focus());
  await act(async () => { release(); });
  await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(2));
  expect(document.activeElement === third).toBe(true);
});

it('restores the condition the person focused after rows with one stored id change their order', async () => {
  const saved = (value: string, lastAppliedAt: number) => ({ id: 'same', query: buildQuery(global, [['filter', value]]), schemaVersion: 1 as const, count: 1, lastAppliedAt });
  let current = [saved('own-history', 3), saved('other-history', 2), { ...saved('gone', 1), id: 'gone' }];
  const store = mount(true, current);
  vi.mocked(store.list).mockImplementation(async () => current);
  vi.mocked(store.remove).mockImplementation(async () => { current = [saved('other-history', 4), saved('own-history', 3)]; });
  await openHistory(userEvent.setup());
  await waitFor(() => expect(screen.getAllByRole('button', { name: historyPeriodName })).toHaveLength(3));
  const own = screen.getAllByRole('button', { name: historyPeriodName })[0]!;
  fireEvent.click(screen.getByRole('button', { name: '3번째 조건 삭제' }));
  act(() => own.focus());
  await waitFor(() => expect(screen.getAllByRole('button', { name: historyPeriodName })).toHaveLength(2));
  expect(document.activeElement === own).toBe(true);
  expect(screen.getAllByRole('button', { name: historyPeriodName }).indexOf(own)).toBe(1);
  await userEvent.keyboard('{Enter}');
  await waitFor(() => expect(draft.draft.page).toEqual([['filter', 'own-history']]));
});

it('keeps the rows and tells the failure beside them when a removal is refused (#5092)', async () => {
  const store = mount();
  vi.mocked(store.remove).mockRejectedValue(new Error('refused'));
  await openHistory(userEvent.setup());
  const row = await screen.findByRole('button', { name: historyPeriodName });
  fireEvent.click(screen.getByRole('button', { name: '1번째 조건 삭제' }));
  expect(await screen.findByText('최근 조건을 불러오거나 바꾸지 못했습니다.')).toHaveAttribute('role', 'status');
  expect(row).toBeVisible();
  expect(screen.getAllByRole('listitem')).toHaveLength(2);
});

it('leaves no rows when the read of an opened list fails, and the next opening brings the list (#5092)', async () => {
  const store = mount();
  await waitFor(() => expect(store.list).toHaveBeenCalled());
  await act(async () => {});
  vi.mocked(store.list).mockRejectedValue(new Error('refused'));
  const user = userEvent.setup();
  await openHistory(user);
  const notice = await screen.findByText('최근 조건을 불러오거나 바꾸지 못했습니다.');
  expect(notice).toHaveAttribute('role', 'status');
  expect(notice).toBeVisible();
  expect(screen.queryByRole('listitem')).toBeNull();
  vi.mocked(store.list).mockResolvedValue(entries);
  await user.keyboard('{Escape}');
  await openHistory(user);
  expect(await screen.findByRole('button', { name: historyPeriodName })).not.toHaveAttribute('aria-disabled');
});

/** What the list draws at a moment: whether it is drawn, its rows, and how many of them show a value. */
type Drawn = { list: boolean; rows: number; values: number };
/** Records what the list draws each time it takes the focus. */
function ListFocus({ into }: { into: Drawn[] }) {
  useLayoutEffect(() => {
    const onFocusIn = (event: FocusEvent) => {
      if (event.target instanceof Element && event.target.matches('[role="list"][aria-label="최근 조회 조건"]')) into.push({ list: true, rows: document.querySelectorAll('[data-history-restore]').length, values: document.querySelectorAll('[data-history-restore]:not([aria-disabled])').length });
    };
    document.addEventListener('focusin', onFocusIn);
    return () => { document.removeEventListener('focusin', onFocusIn); };
  }, [into]);
  return null;
}
/** A bar that records what the list draws at each of its commits. */
function mountObserved(url = '/' + buildQuery(global)) {
  const store: QueryHistoryStore = { list: vi.fn(async () => entries), record: vi.fn(async () => {}), remove: vi.fn(async () => {}), clear: vi.fn(async () => {}) };
  const session = testSession(['platform:view']);
  const commits: Drawn[] = [];
  const focused: Drawn[] = [];
  window.history.replaceState(null, '', url);
  render(<I18nProvider><PlatformProvider registry={registry} adapter={testAdapter({ session: () => session })} queryHistory={store}><Probe /><Profiler id="context-bar" onRender={() => { commits.push({ list: screen.queryByRole('list', { name: '최근 조회 조건' }) !== null, rows: document.querySelectorAll('[data-history-restore]').length, values: document.querySelectorAll('[data-history-restore]:not([aria-disabled])').length }); }}><GlobalContextBar /><ListFocus into={focused} /></Profiler></PlatformProvider></I18nProvider>);
  return { store, commits, focused };
}
it.each(['own button', 'folded'] as const)('reopening reads the list again, and no commit shows a value of the earlier list (%s) (#5092)', async form => {
  const { store, commits, focused } = mountObserved(form === 'own button' ? '/' : undefined);
  const user = userEvent.setup();
  const open = () => form === 'own button' ? user.click(screen.getByRole('button', { name: '최근 조건' })) : openHistory(user);
  await open();
  await screen.findByRole('button', { name: historyPeriodName });
  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  // new Promise form: @ap/tsconfig base lib is ES2022, so Promise.withResolvers is unavailable.
  let answer!: (rows: QueryHistoryEntry[]) => void;
  const read = new Promise<QueryHistoryEntry[]>(resolve => { answer = resolve; });
  vi.mocked(store.list).mockImplementationOnce(() => read);
  const before = vi.mocked(store.list).mock.calls.length;
  commits.length = 0;
  focused.length = 0;
  await open();
  await screen.findByRole('dialog', { name: '최근 조건' });
  const drawn = commits.filter(commit => commit.list);
  expect(drawn.length).toBeGreaterThan(0);
  // While the read of this opening is under way, no commit that draws the list shows a row's value.
  expect(drawn.every(commit => commit.values === 0)).toBe(true);
  // The commit that opens asks for the read before the popover takes the focus: the list is already drawn, its rows unchecked.
  expect(focused.at(-1)).toEqual({ list: true, rows: 2, values: 0 });
  expect(vi.mocked(store.list).mock.calls.length).toBe(before + 1);
  expect(screen.queryByRole('button', { name: historyPeriodName })).toBeNull();
  await act(async () => { answer(entries); });
  await screen.findByRole('button', { name: historyPeriodName });
  expect(commits.at(-1)).toEqual({ list: true, rows: 2, values: 1 });
});
/** What a commit draws of the list, with how many of its rows say they are being checked. */
type DrawnRows = Drawn & { checking: number };
const scopedValues = { ...global, scopeId: 'MEM' };
const noCondition = '/' + buildQuery({ ...emptyGlobal, scopeId: 'MEM' });
/** The address each form of the control needs: the own button shows for a bar that is not folded, the folded one for a bar with an applied period. */
const addresses = { 'own button': '/' + buildQuery({ ...emptyGlobal, scopeId: 'MEM' }, [['filter', 'applied']]), folded: '/' + buildQuery(scopedValues) };
/**
 * A bar of a Scope, with a row of a room, under `Activity`: only the bar is hidden, so the Kernel provider stays and no change of session
 * or Scope is told. It records what the list draws at each of its commits.
 */
function mountScopedBar(url: string) {
  const scoped = createRegistry({ spaces: [testSpace()], groups: [{ id: groupId('overview'), label: menu.label, icon: House, space: spaceId('mars') }], menus: [{ ...menu, requiresScope: true }] });
  const rows = [
    { ...entries[0]!, query: buildQuery(scopedValues, [['filter', 'own-history']]) },
    { id: 'photo', query: buildQuery({ ...scopedValues, roomNames: ['PHOTO'] }, [['filter', 'photo']]), schemaVersion: 1 as const, count: 1, lastAppliedAt: 1 },
  ];
  const store: QueryHistoryStore = { list: vi.fn(async () => rows), record: vi.fn(async () => {}), remove: vi.fn(async () => {}), clear: vi.fn(async () => {}) };
  const session = testSession(['platform:view']);
  const granted = { rooms: ['PHOTO'] };
  const commits: DrawnRows[] = [];
  let setMode!: (mode: 'visible' | 'hidden') => void;
  function Bar() {
    const [mode, set] = useState<'visible' | 'hidden'>('visible');
    setMode = set;
    return <Activity mode={mode}><Profiler id="context-bar" onRender={() => {
      const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-history-restore]'));
      commits.push({ list: screen.queryByRole('list', { name: '최근 조회 조건' }) !== null, rows: buttons.length, values: buttons.filter(button => !button.hasAttribute('aria-disabled')).length, checking: buttons.filter(button => button.textContent?.includes(CONDITION_MESSAGES.historyChecking.ko)).length });
    }}><GlobalContextBar /></Profiler></Activity>;
  }
  window.history.replaceState(null, '', url);
  render(<I18nProvider><PlatformProvider registry={scoped} adapter={testAdapter({ session: () => session, validateScope: async () => ({ status: 'valid', grantedRooms: granted.rooms }) })} queryHistory={store}><Probe /><Bar /></PlatformProvider></I18nProvider>);
  return { store, rows, granted, commits, hide: () => act(async () => { setMode('hidden'); }), show: () => act(async () => { setMode('visible'); }) };
}
const openForm = async (form: 'own button' | 'folded', user: ReturnType<typeof userEvent.setup>) => {
  if (form === 'own button') await user.click(screen.getByRole('button', { name: '최근 조건' }));
  else await openHistory(user);
};
/** Waits for the close autofocus that Radix's focus scope sends a tick after its effects are destroyed. */
const autofocusSent = () => act(async () => { await new Promise<void>(resolve => { setTimeout(resolve, 0); }); });
/** Holds the exit of the history popover, which jsdom does not animate: its content leaves only when the returned `leave` is called. */
function holdExit() {
  const getStyles = window.getComputedStyle.bind(window);
  const spy = vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) => {
    const styles = getStyles(element, pseudo);
    if (element instanceof Element && element.getAttribute('aria-label') === '최근 조건') Object.defineProperty(styles, 'animationName', { get: () => element.getAttribute('data-state') === 'closed' ? 'history-exit' : 'history-enter' });
    return styles;
  });
  return {
    leave: (dialog: HTMLElement) => fireEvent(dialog, Object.defineProperty(new Event('animationend', { bubbles: true }), 'animationName', { value: 'history-exit' })),
    release: () => spy.mockRestore(),
  };
}

it.each([
  ['own button', 'applied conditions', addresses['own button']],
  ['own button', 'no condition', noCondition],
  ['folded', 'applied conditions', addresses.folded],
] as const)('a bar hidden and shown again with the popover open begins a new opening (%s, %s): no commit draws a value until its read answered, and the list is read once (#5092)', async (form, _conditions, url) => {
  const { store, rows, granted, commits, hide, show } = mountScopedBar(url);
  await openForm(form, userEvent.setup());
  await screen.findByRole('button', { name: /PHOTO/ });
  const reads = vi.mocked(store.list).mock.calls.length;
  await hide();
  // jsdom focuses the hidden bar's trigger, which a browser refuses; the folded popover would take that for a dismissal.
  await autofocusSent();
  // The room is taken away while the bar is hidden, and the read of the next opening waits.
  granted.rooms = [];
  // new Promise form: @ap/tsconfig base lib is ES2022, so Promise.withResolvers is unavailable.
  let answer!: (rows: QueryHistoryEntry[]) => void;
  const read = new Promise<QueryHistoryEntry[]>(resolve => { answer = resolve; });
  vi.mocked(store.list).mockImplementationOnce(() => read);
  commits.length = 0;
  await show();
  // The popover is open again, so a new opening began: from the first commit after the show no commit draws a value, and the list is read once.
  expect(screen.getByRole('dialog', { name: '최근 조건' })).toBeVisible();
  const drawn = commits.filter(commit => commit.list);
  expect(drawn.length).toBeGreaterThan(0);
  expect(drawn.every(commit => commit.values === 0)).toBe(true);
  expect(vi.mocked(store.list).mock.calls.length).toBe(reads + 1);
  await act(async () => { answer(rows); });
  // The row of the room that was taken away is not available and does not show its name; the other row is.
  expect(await screen.findByRole('button', { name: /현재 사용할 수 없음/ })).not.toHaveTextContent('PHOTO');
  expect(await screen.findByRole('button', { name: historyPeriodName })).not.toHaveAttribute('aria-disabled');
});

it.each(['own button', 'folded'] as const)('while the popover closes, no commit turns its rows into «확인 중» before the content is gone (%s) (#5092)', async form => {
  const { commits } = mountScopedBar(addresses[form]);
  const exit = holdExit();
  try {
    await openForm(form, userEvent.setup());
    const dialog = await screen.findByRole('dialog', { name: '최근 조건' });
    await screen.findByRole('button', { name: /PHOTO/ });
    commits.length = 0;
    fireEvent.keyDown(screen.getByRole('list', { name: '최근 조회 조건' }), { key: 'Escape' });
    await waitFor(() => expect(dialog).toHaveAttribute('data-state', 'closed'));
    // The exit is held, so the content is still on the screen: its rows keep what they show until it leaves.
    await autofocusSent();
    const drawn = commits.filter(commit => commit.list);
    expect(drawn.length).toBeGreaterThan(0);
    expect(drawn.every(commit => commit.checking === 0 && commit.rows === 2)).toBe(true);
    expect(commits.filter(commit => !commit.list)).toEqual([]);
    exit.leave(dialog);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '최근 조건' })).toBeNull());
  } finally { exit.release(); }
});

it('an opening that begins before the closing content has left reads the list again (#5092)', async () => {
  const { store, rows, commits } = mountScopedBar(addresses['own button']);
  const exit = holdExit();
  try {
    const trigger = screen.getByRole('button', { name: '최근 조건' });
    await userEvent.setup().click(trigger);
    const dialog = await screen.findByRole('dialog', { name: '최근 조건' });
    await screen.findByRole('button', { name: /PHOTO/ });
    const reads = vi.mocked(store.list).mock.calls.length;
    fireEvent.keyDown(screen.getByRole('list', { name: '최근 조회 조건' }), { key: 'Escape' });
    await waitFor(() => expect(dialog).toHaveAttribute('data-state', 'closed'));
    expect(dialog.isConnected).toBe(true);
    // Opened again while its content has not left: this is an opening, so it reads the list again, and no value is drawn meanwhile.
    // new Promise form: @ap/tsconfig base lib is ES2022, so Promise.withResolvers is unavailable.
    let answer!: (rows: QueryHistoryEntry[]) => void;
    const read = new Promise<QueryHistoryEntry[]>(resolve => { answer = resolve; });
    vi.mocked(store.list).mockImplementationOnce(() => read);
    commits.length = 0;
    fireEvent.click(trigger);
    await waitFor(() => expect(dialog).toHaveAttribute('data-state', 'open'));
    expect(vi.mocked(store.list).mock.calls.length).toBe(reads + 1);
    // The commit that opens draws what the closing content still showed; from the commit that begins the opening no value is drawn until its read answered.
    const drawn = commits.filter(commit => commit.list);
    expect(drawn.length).toBeGreaterThan(1);
    expect(drawn.slice(1).every(commit => commit.values === 0)).toBe(true);
    await act(async () => { answer(rows); });
    expect(await screen.findByRole('button', { name: /PHOTO/ })).toBeVisible();
  } finally { exit.release(); }
});

it.each((['folded', 'own button'] as const).flatMap(form => (['outside', 'inside'] as const).map(where => [form, where] as const)))('a restore that answers late (%s) leaves the focus where the person moved it (%s), or returns it to the trigger from the popover (#5092)', async (form, where) => {
  const scoped = createRegistry({ spaces: [testSpace()], groups: [{ id: groupId('overview'), label: menu.label, icon: House, space: spaceId('mars') }], menus: [{ ...menu, requiresScope: true }] });
  const rows = [{ ...entries[0]!, query: buildQuery({ ...global, scopeId: 'MEM' }, [['filter', 'own-history']]) }];
  const store: QueryHistoryStore = { list: vi.fn(async () => rows), record: vi.fn(async () => {}), remove: vi.fn(async () => {}), clear: vi.fn(async () => {}) };
  const session = testSession(['platform:view']);
  let answerCheck!: (value: { status: 'valid'; grantedRooms: string[] }) => void;
  const check = new Promise<{ status: 'valid'; grantedRooms: string[] }>(resolve => { answerCheck = resolve; });
  let held = false;
  // An applied condition keeps the draft clean, so the restore needs no confirmation; the own button shows for a bar that is not folded.
  const applied = form === 'own button' ? buildQuery({ ...emptyGlobal, scopeId: 'MEM' }, [['filter', 'applied']]) : buildQuery({ ...global, scopeId: 'MEM' });
  window.history.replaceState(null, '', '/' + applied);
  render(<I18nProvider><PlatformProvider registry={scoped} adapter={testAdapter({ session: () => session, validateScope: () => held ? check : Promise.resolve({ status: 'valid', grantedRooms: [] }) })} queryHistory={store}><Probe /><GlobalContextBar /><button type="button">outside</button></PlatformProvider></I18nProvider>);
  const user = userEvent.setup();
  const outside = screen.getByRole('button', { name: 'outside' });
  let trigger: HTMLElement;
  if (form === 'own button') { trigger = screen.getByRole('button', { name: '최근 조건' }); await user.click(trigger); }
  else trigger = await openHistory(user);
  const restore = await screen.findByRole('button', { name: historyPeriodName });
  held = true;
  act(() => restore.focus());
  fireEvent.click(restore);
  if (where === 'outside') act(() => outside.focus());
  await act(async () => { answerCheck({ status: 'valid', grantedRooms: [] }); });
  await waitFor(() => expect(draft.draft.page).toEqual([['filter', 'own-history']]));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  const focused = document.activeElement === (where === 'outside' ? outside : trigger);
  expect(focused).toBe(true);
});

it('a restore that ends after Escape closed its popover for the view tool leaves that tool open with the focus (#5092)', async () => {
  const views = createRegistry({ spaces: [testSpace()], groups: [{ id: groupId('overview'), label: menu.label, icon: House, space: spaceId('mars') }], menus: [{ ...menu, requiresScope: true, features: { ...menu.features, savedView: true }, savedViewSupport: { menuId: 'home', menuSchemaVersion: 1, contextKeys: ['time' as const], pageKeys: ['filter'] } }] });
  const rows = [{ ...entries[0]!, query: buildQuery({ ...global, scopeId: 'MEM' }, [['filter', 'own-history']]) }];
  const store: QueryHistoryStore = { list: vi.fn(async () => rows), record: vi.fn(async () => {}), remove: vi.fn(async () => {}), clear: vi.fn(async () => {}) };
  const session = testSession(['platform:view']);
  let answerCheck!: (value: { status: 'valid'; grantedRooms: string[] }) => void;
  const check = new Promise<{ status: 'valid'; grantedRooms: string[] }>(resolve => { answerCheck = resolve; });
  let held = false;
  window.history.replaceState(null, '', '/' + buildQuery({ ...global, scopeId: 'MEM' }));
  render(<I18nProvider><PlatformProvider registry={views} adapter={testAdapter({ session: () => session, validateScope: () => held ? check : Promise.resolve({ status: 'valid', grantedRooms: [] }) })} queryHistory={store} savedViews={createFakeSavedViewStore()}><Probe /><GlobalContextBar /></PlatformProvider></I18nProvider>);
  const user = userEvent.setup();
  const trigger = await openHistory(user);
  const restore = await screen.findByRole('button', { name: historyPeriodName });
  held = true;
  act(() => restore.focus());
  fireEvent.click(restore);
  // The restore waits for its check; the person closes the history and opens the view tool in the same folded bar.
  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '최근 조건' })).toBeNull());
  await user.click(trigger);
  await user.click(await screen.findByRole('menuitem', { name: '뷰 선택' }));
  expect(await screen.findByRole('searchbox', { name: '뷰 이름 검색' })).toHaveFocus();
  await act(async () => { answerCheck({ status: 'valid', grantedRooms: [] }); });
  await waitFor(() => expect(draft.draft.page).toEqual([['filter', 'own-history']]));
  // The draft is restored; the view tool that took the place of the history stays open and keeps the focus.
  expect(screen.getByRole('searchbox', { name: '뷰 이름 검색' })).toHaveFocus();
  expect(screen.queryByRole('dialog', { name: '최근 조건' })).toBeNull();
});

it('does not replace the draft with a row whose removal succeeded when the read after it fails (#5092)', async () => {
  const store = mount();
  await openHistory(userEvent.setup());
  const row = await screen.findByRole('button', { name: historyPeriodName });
  act(() => draft.setDraftPage({ filter: 'unapplied' }));
  fireEvent.click(row);
  const replace = screen.getByRole('button', { name: '바꾸기' });
  vi.mocked(store.list).mockRejectedValue(new Error('refused'));
  fireEvent.click(screen.getByRole('button', { name: '1번째 조건 삭제' }));
  expect(await screen.findByText('최근 조건을 불러오거나 바꾸지 못했습니다.')).toBeVisible();
  fireEvent.click(replace);
  await act(async () => {});
  expect(draft.draft.page).toEqual([['filter', 'unapplied']]);
  expect(screen.queryByRole('listitem')).toBeNull();
});

it.each(['removed', 'read again'] as const)('does not replace the draft with a row that was %s while the question stood (#5092)', async change => {
  const rows = [entries[0], { ...entries[0], id: 'c', query: buildQuery(global, [['filter', 'other']]), lastAppliedAt: 1 }].flatMap(row => row ? [row] : []);
  const store = mount(true, rows);
  await openHistory(userEvent.setup());
  const [row] = await screen.findAllByRole('button', { name: historyPeriodName });
  act(() => draft.setDraftPage({ filter: 'unapplied' }));
  if (row) fireEvent.click(row);
  const replace = screen.getByRole('button', { name: '바꾸기' });
  let answer!: () => void;
  vi.mocked(store.list).mockImplementation(() => new Promise(resolve => { answer = () => { resolve(rows.slice(change === 'removed' ? 1 : 0)); }; }));
  fireEvent.click(screen.getByRole('button', { name: change === 'removed' ? '1번째 조건 삭제' : '2번째 조건 삭제' }));
  await waitFor(() => expect(replace).toHaveAttribute('aria-disabled', 'true'));
  fireEvent.click(replace);
  await act(async () => {});
  expect(draft.draft.page).toEqual([['filter', 'unapplied']]);
  await act(async () => { answer(); });
  await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(change === 'removed' ? 1 : 2));
  if (change === 'read again') await waitFor(() => expect(replace).not.toHaveAttribute('aria-disabled'));
  fireEvent.click(replace);
  await act(async () => {});
  await waitFor(() => expect(draft.draft.page).toEqual([['filter', change === 'removed' ? 'unapplied' : 'own-history']]));
});

it('removes one history row while Enter is held', async () => {
  let current = [entries[0]!, { id: 'mid', query: buildQuery(global, [['filter', 'm']]), schemaVersion: 1 as const, count: 1, lastAppliedAt: 2 }, entries[1]!];
  const store = mount(true, current);
  vi.mocked(store.list).mockImplementation(async () => current);
  vi.mocked(store.remove).mockImplementation(async (_, id) => { current = current.filter(row => row.id !== id); });
  await openHistory(userEvent.setup());
  const first = await screen.findByRole('button', { name: '1번째 조건 삭제' });
  act(() => first.focus());
  // A browser presses the focused button again with each repeat of a held Enter.
  const enter = (repeat: boolean) => act(async () => {
    const on = document.activeElement as HTMLElement;
    if (fireEvent.keyDown(on, { key: 'Enter', repeat })) on.click();
  });
  await enter(false);
  await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(2));
  await enter(true);
  await enter(true);
  expect(store.remove).toHaveBeenCalledTimes(1);
});

it('keeps focus the person moved meanwhile while a history row removal is pending', async () => {
  let current = [...entries];
  let release!: () => void;
  const store = mount(true, current);
  vi.mocked(store.list).mockImplementation(async () => current);
  vi.mocked(store.remove).mockImplementation((_, id) => new Promise<void>(resolve => {
    release = () => { current = current.filter(row => row.id !== id); resolve(); };
  }));
  const user = userEvent.setup();
  await openHistory(user);
  const remove1 = await screen.findByRole('button', { name: '1번째 조건 삭제' });
  act(() => remove1.focus());
  fireEvent.click(remove1);
  const clear = screen.getByRole('button', { name: '모두 지우기' });
  act(() => clear.focus());
  await act(async () => { release(); });
  await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(1));
  expect(clear).toHaveFocus();
});

it.each([
  ['ArrowUp', null, 1], ['ArrowDown', null, 0],
  ['ArrowUp', 1, 0], ['ArrowDown', 0, 1], ['Home', 1, 0], ['End', 0, 1],
] as const)('%s moves focus from %s to restore button %s', async (key, from, to) => {
  mount();
  const user = userEvent.setup();
  await openHistory(user);
  const first = await screen.findByRole('button', { name: historyPeriodName });
  const last = await screen.findByRole('button', { name: /현재 사용할 수 없음/ });
  const buttons = [first, last];
  const start = from === null ? screen.getByRole('list', { name: '최근 조회 조건' }) : buttons[from];
  act(() => start.focus());
  await user.keyboard(`{${key}}`);
  expect(buttons[to]).toHaveFocus();
});
it('leads a history row with the declared drill steps only when the page opts in (#2770)', async () => {
  const drillMenu = { ...menu, pageKeys: ['line', 'tool', 'filter'], contextResetKeys: ['line', 'tool'], drill: { levels: [
    { key: 'line', label: { ko: '라인', en: 'Line' } },
    { key: 'tool', label: { ko: '설비', en: 'Tool' }, valueLabel: (value: string) => `설비 ${value.toUpperCase()}` },
  ] } };
  const drillRegistry = createRegistry({ spaces: [testSpace()], groups: [{ id: groupId('overview'), label: menu.label, icon: House, space: spaceId('mars') }], menus: [drillMenu] });
  const rows = [{ id: 'd', query: buildQuery(global, [['tool', 'eq7'], ['filter', 'x'], ['line', 'L1']]), schemaVersion: 1 as const, count: 1, lastAppliedAt: 2 }];
  const store: QueryHistoryStore = { list: vi.fn(async () => rows), record: vi.fn(async () => {}), remove: vi.fn(async () => {}), clear: vi.fn(async () => {}) };
  const session = testSession(['platform:view']);
  // A menu item for a declared step key (raw `tool`) must not replace the level's `valueLabel` name.
  const own = () => [{ key: 'tool', label: '설비', value: 'eq7' }, { key: 'filter', label: '필터', value: 'x' }];
  const mountWith = (historyDrill: boolean | undefined) => {
    window.history.replaceState(null, '', '/' + buildQuery(global));
    return render(<I18nProvider><PlatformProvider registry={drillRegistry} adapter={testAdapter({ session: () => session })} queryHistory={store}>
      <QueryBarExtensionContext.Provider value={historyDrill === undefined ? { historyPageSummary: own } : { historyDrill, historyPageSummary: own }}><GlobalContextBar /></QueryBarExtensionContext.Provider>
    </PlatformProvider></I18nProvider>);
  };
  const user = userEvent.setup();
  mountWith(true);
  await openHistory(user);
  const row = await screen.findByRole('button', { name: historyPeriodName });
  // Declared order (line → tool), not the candidate's pair order; the step keeps its `valueLabel` name over the menu's raw item.
  expect(row).toHaveTextContent(/라인 L1 · 설비 설비 EQ7 · 필터 x/);
  expect(row).not.toHaveTextContent('설비 eq7');
  for (const off of [undefined, false]) {
    cleanup();
    mountWith(off);
    await openHistory(user);
    const plain = await screen.findByRole('button', { name: historyPeriodName });
    expect(plain).toHaveTextContent('설비 eq7 · 필터 x');
    expect(plain).not.toHaveTextContent('라인');
    expect(plain).not.toHaveTextContent('EQ7');
  }
});

it('retires a pending removal when a restore closes its popover', async () => {
  let answer!: () => void;
  const store = mount();
  vi.mocked(store.remove).mockImplementation(() => new Promise<void>(resolve => { answer = resolve; }));
  const trigger = await openHistory(userEvent.setup());
  const restore = await screen.findByRole('button', { name: historyPeriodName });
  const removeRow = screen.getByRole('button', { name: '1번째 조건 삭제' });
  const add = vi.spyOn(document, 'addEventListener');
  const remove = vi.spyOn(document, 'removeEventListener');
  try {
    // Restore awaits revalidation. Claim the removal while that check is outstanding.
    await act(async () => {
      restore.click();
      removeRow.click();
    });
    await waitFor(() => expect(screen.queryByRole('list', { name: '최근 조회 조건' })).toBeNull());
    const ownerListener = add.mock.calls.find(([name, , capture]) => name === 'pointerdown' && capture === true);
    expect(ownerListener).toBeDefined();
    expect(remove.mock.calls).toContainEqual(ownerListener);
    vi.mocked(store.list).mockResolvedValue(entries.slice(1));
    await act(async () => { answer(); });
    expect(trigger).toHaveFocus();
  } finally {
    add.mockRestore();
    remove.mockRestore();
  }
});
/** A bar of the menu without a Scope under Strict Mode, which replays the layout effects of what just mounted. */
function mountStrict(url = '/' + buildQuery(global)) {
  const store: QueryHistoryStore = { list: vi.fn(async () => entries), record: vi.fn(async () => {}), remove: vi.fn(async () => {}), clear: vi.fn(async () => {}) };
  const session = testSession(['platform:view']);
  window.history.replaceState(null, '', url);
  render(<StrictMode><I18nProvider><PlatformProvider registry={registry} adapter={testAdapter({ session: () => session })} queryHistory={store}><Probe /><GlobalContextBar /></PlatformProvider></I18nProvider></StrictMode>);
  return store;
}
it.each(['own button', 'folded'] as const)('under Strict Mode an opening stands: the rows become values, one restores, and the next opening reads the list again (%s)', async form => {
  // An applied page condition keeps the own button's bar unfolded and the revisit from restoring the newest row by itself.
  const store = mountStrict(form === 'own button' ? '/' + buildQuery(emptyGlobal, [['filter', 'applied']]) : undefined);
  const user = userEvent.setup();
  const open = () => form === 'own button' ? user.click(screen.getByRole('button', { name: '최근 조건' })) : openHistory(user);
  const reads = () => vi.mocked(store.list).mock.calls.length;
  // The list is read at the mount; from there every opening reads it once more.
  await waitFor(() => expect(store.list).toHaveBeenCalled());
  await act(async () => {});
  const mounted = reads();
  await open();
  // The content that just mounted has its effect replayed: its cleanup ends the opening and its body begins one, which joins the read under way,
  // so the rows become values.
  const restore = await screen.findByRole('button', { name: historyPeriodName });
  expect(reads()).toBe(mounted + 1);
  await user.click(restore);
  await waitFor(() => expect(draft.draft.page).toEqual([['filter', 'own-history']]));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  const closed = reads();
  await open();
  await waitFor(() => expect(reads()).toBe(closed + 1));
  expect(await screen.findByRole('button', { name: historyPeriodName })).not.toHaveAttribute('aria-disabled');
});

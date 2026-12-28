import { act, cleanup, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

/** Back to an arrangement that only the tab list knows, while its code is on the way (#4523). Each test loads the shell anew, because loaded code stays. */
let shell: typeof import('./test-support');
let tidy: () => void;
let held: Promise<boolean> | null;
let answer: (ok: boolean) => void;
const load = async () => {
  vi.resetModules();
  vi.doMock('../WindowTabs', async () => {
    if (held && !await held) throw new TypeError('Failed to fetch dynamically imported module: /assets/fixture-chunk.js');
    return vi.importActual('../WindowTabs');
  });
  shell = await import('./test-support');
};
beforeEach(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  held = null;
  await load();
  tidy = shell.setUpTabsApp();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => { tidy(); vi.doUnmock('../WindowTabs'); vi.restoreAllMocks(); });

const first = () => document.getElementById('platform-main')!;
const note = () => within(first()).getByRole('textbox', { hidden: true });
const tabs = () => [...document.querySelectorAll('[data-pane-dock] [role="tab"]')].map(tab => tab.getAttribute('aria-selected'));

/** The first screen `a` alone, reloaded with the focus in it, then Back to `a` and `b` in one group with `b` in front. */
const backBeforeTheList = async () => {
  const query = '?v=1&from=2026-09-25T00%3A00%3A00&to=2026-09-26T00%3A00%3A00';
  const panes = ['a', 'b'].map((menuId, i) => ({ id: `p${i}`, screen: { menuId, params: {}, query }, previous: null }));
  const saved = { id: 's1', name: '한 칸', panes, selectedPaneId: 'p0', tree: { type: 'group', panes: ['p1', 'p0'], active: 'p1' } };
  localStorage.setItem(`platform:board:v2:${shell.session.user.id}`, JSON.stringify({ v: 2, activeSheetId: 's1', sheets: [saved] }));
  await shell.start('/mars/a?v=1');
  await shell.click(screen.getByRole('button', { name: /^탭 배치 저장 및 열기/ }));
  await waitFor(() => { expect(document.querySelector('[data-layout="s1"]')).toBeTruthy(); });
  await shell.click(document.querySelector<HTMLElement>('[data-layout="s1"]')!);
  await waitFor(() => { expect(tabs()).toHaveLength(2); });
  await shell.click(within(document.getElementById('platform-side-p1')!).getByRole('button', { name: '옆 화면 닫기' }));
  await shell.settle();
  cleanup();
  held = new Promise(resolve => { answer = resolve; });
  await load();
  shell.mount();
  await shell.settle();
  act(() => { note().focus(); });
  await shell.go(() => { window.history.back(); });
  await shell.settle();
  expect(shell.main.sides.map(({ id }) => id)).toEqual(['p1']);
};

it('L40: the request waits for the list, and the first screen with the focus is then the one in front', async () => {
  await backBeforeTheList();
  expect(shell.main.focusRequest).toMatchObject({ pane: '', focus: 'keep' });
  await act(async () => { answer(true); await held; });
  await waitFor(() => { expect(tabs()).toHaveLength(2); });
  await shell.settle();
  expect([first().hidden, tabs(), document.activeElement === note(), shell.main.focusRequest]).toEqual([false, ['false', 'true'], true, null]);
});

it('L43: the code of the list fails, and the request ends with the pair that is drawn', async () => {
  await backBeforeTheList();
  await act(async () => { answer(false); await held; });
  await waitFor(() => { expect(shell.main.focusRequest).toBeNull(); });
  expect([first().hidden, document.getElementById('platform-side-p1')!.hidden, document.activeElement === note()]).toEqual([false, false, true]);
});

it('L44: a list that still says otherwise is drawn as it says, and does not take back the focus the person has by then', async () => {
  held = new Promise(resolve => { answer = resolve; });
  await load();
  await shell.start('/mars/a?v=1');
  await act(async () => { shell.main.setSide({ menuId: 'c', params: {}, query: '?v=1' }); });
  const side = shell.main.sides[0]!, card = document.getElementById(`platform-side-${side.id}`)!;
  // Side by side for certain, as nothing is stored: the opened screen has the focus before the list is there.
  expect([card.contains(document.activeElement), shell.main.focusRequest]).toEqual([true, null]);
  act(() => { note().focus(); });
  const { liveTabsKey } = await import('../liveTabsKey');
  const tab = shell.main.tab;
  const panes = [{ id: 'p0', screen: { menuId: 'a', params: {}, query: '?v=1' }, previous: null }, { id: side.id, screen: side.screen, previous: null }];
  sessionStorage.setItem(liveTabsKey(`${window.location.origin}/ ${shell.session.user.id}`), JSON.stringify({
    v: 1, closed: [], board: { v: 2, activeSheetId: tab, sheets: [{ id: tab, name: '', panes, selectedPaneId: side.id, tree: { type: 'group', panes: ['p0', side.id], active: side.id } }] },
  }));
  await act(async () => { answer(true); await held; });
  await waitFor(() => { expect(tabs()).toEqual(['false', 'true']); });
  await shell.settle();
  expect([document.activeElement === note(), card.contains(document.activeElement)]).toEqual([true, false]);
});

import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

/** A screen that is to have the focus waits for its place while the dock's code is on its way (#4523). Each test loads the shell anew, because loaded code stays. */
let shell: typeof import('./test-support');
let tidy: () => void;
let load: () => Promise<void>;
let fail: () => Promise<void>;
beforeEach(async () => {
  vi.resetModules();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  let answer = (_ok: boolean) => {};
  const held = new Promise<boolean>(resolve => { answer = resolve; });
  vi.doMock('../../frame/TabDock', async () => {
    if (!await held) throw new TypeError('Failed to fetch dynamically imported module: /assets/fixture-chunk.js');
    return vi.importActual('../../frame/TabDock');
  });
  shell = await import('./test-support');
  tidy = shell.setUpTabsApp();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  load = async () => {
    await act(async () => { answer(true); await vi.importActual('../../frame/TabDock'); });
    await waitFor(() => { expect(document.querySelectorAll('[data-pane-dock] [role="tab"]')).toHaveLength(3); });
    await shell.settle();
  };
  fail = async () => {
    await act(async () => { answer(false); });
    await screen.findByRole('button', { name: '다시 시도' });
  };
});
afterEach(() => { tidy(); vi.doUnmock('../../frame/TabDock'); vi.restoreAllMocks(); });

const beside = (id: string, menuId: string) => ({ id, menuId, params: {}, query: '?v=1&from=2026-09-25T00%3A00%3A00&to=2026-09-26T00%3A00%3A00' });
/** One history step further, to these side screens. */
const show = async (...side: ReturnType<typeof beside>[]) => {
  await act(async () => {
    const entry = window.history.state;
    window.history.pushState({ ...entry, apIdx: (entry.apIdx ?? 0) + 1, apTab: { ...entry.apTab, side } }, '');
    window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }));
  });
  await shell.settle();
  expect(shell.main.sides.map(({ id }) => id)).toEqual(side.map(({ id }) => id));
};
const pane = (id: string) => document.getElementById(`platform-side-${id}`)!;
const link = () => screen.getByRole('link', { name: '본문으로 건너뛰기' });
/** The name of what has the focus: a failed comparison of the elements themselves prints the whole page. */
const focused = () => { const at = document.activeElement; return at?.getAttribute('aria-label') ?? at?.textContent?.slice(0, 20); };

/** Each leaves the screen `p1` waiting for its place. */
const waits = {
  'a screen opened': async () => {
    await show(beside('p2', 'c'));
    await show(beside('p1', 'b'), beside('p2', 'c'));
  },
  Back: async () => {
    await show(beside('p1', 'b'), beside('p2', 'c'));
    await show(beside('again', 'b'));
    act(() => { pane('again').focus(); });
    await shell.go(() => { window.history.back(); });
  },
  'a menu picked': async () => {
    await show(beside('p1', 'b'), beside('p2', 'c'));
    await shell.search('b');
    // The search is gone and its pick has landed.
    await waitFor(() => { expect([link().hidden, pane('p1').dataset.working]).toEqual([false, 'true']); });
  },
};
const each = it.each(Object.entries(waits));

each('%s: the screen has the focus once it has its place', async (_, wait) => {
  await shell.start('/mars/a?v=1');
  await wait();
  await load();
  expect([pane('p1').hidden, focused()]).toEqual([false, '옆 화면 메뉴 b']);
});

each('%s: the focus stays where the person moved it meanwhile', async (_, wait) => {
  await shell.start('/mars/a?v=1');
  await wait();
  act(() => { link().focus(); });
  await load();
  expect([pane('p1').hidden, focused()]).toEqual([false, '본문으로 건너뛰기']);
});

each('%s: a press beside every control ends the wait too', async (_, wait) => {
  await shell.start('/mars/a?v=1');
  await wait();
  await userEvent.click(document.body);
  await load();
  expect([pane('p1').hidden, document.activeElement === document.body]).toEqual([false, true]);
});

each('%s: the wait ends when the dock’s code fails, and the screen does not take the focus as it is shown later', async (_, wait) => {
  await shell.start('/mars/a?v=1');
  await wait();
  await fail();
  await show(beside('p1', 'b'));
  expect([pane('p1').hidden, pane('p1').contains(document.activeElement)]).toEqual([false, false]);
});

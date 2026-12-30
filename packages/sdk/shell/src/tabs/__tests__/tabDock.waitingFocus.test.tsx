import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

/** A screen that is to have the focus waits for its place while the dock's code is on its way (#4523). Each test loads the shell anew, because loaded code stays. */
let shell: typeof import('./test-support');
let tidy: () => void;
let load: (panes?: number) => Promise<void>;
let narrow: () => void;
let fail: () => Promise<void>;
let settleDownload: (ok: boolean) => void;
/** The dock fails as it is drawn, not its code. */
let broken = false;
const reloadApp = vi.fn();
beforeEach(async () => {
  broken = false;
  vi.resetModules();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  let answer = (_ok: boolean) => {};
  const held = new Promise<boolean>(resolve => { answer = resolve; });
  vi.doMock('../../frame/TabDock', async () => {
    if (!await held) throw new TypeError('Failed to fetch dynamically imported module: /assets/fixture-chunk.js');
    const part = await vi.importActual<typeof import('../../frame/TabDock')>('../../frame/TabDock');
    return broken ? { ...part, TabDock: () => { throw new Error('the dock failed'); } } : part;
  });
  vi.doMock('../../frame/reload', () => ({ reloadApp }));
  shell = await import('./test-support');
  tidy = shell.setUpTabsApp();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  narrow = () => {
    vi.stubGlobal('ResizeObserver', class {
      constructor(private readonly tell: ResizeObserverCallback) {}
      observe(target: Element) { this.tell([{ target, contentRect: { width: 500, height: 700, top: 0, left: 0, right: 500, bottom: 700, x: 0, y: 0 } } as ResizeObserverEntry], this as unknown as ResizeObserver); }
      unobserve() {} disconnect() {}
    });
  };
  load = async (panes = shell.main.sides.length + 1) => {
    await act(async () => { answer(true); await vi.importActual('../../frame/TabDock'); });
    await waitFor(() => { expect(document.querySelectorAll('[data-pane-dock] [role="tab"]')).toHaveLength(panes); });
    await shell.settle();
  };
  settleDownload = ok => { answer(ok); };
  fail = async () => {
    await act(async () => { answer(false); });
    await screen.findByRole('button', { name: '다시 시도' });
  };
});
afterEach(async () => {
  // A download that a test leaves on its way would arrive in the next one, and draw the dock that is to fail there.
  settleDownload(true);
  await vi.dynamicImportSettled();
  tidy();
  reloadApp.mockClear();
  vi.doUnmock('../../frame/reload');
  vi.doUnmock('../../frame/TabDock');
  vi.restoreAllMocks();
});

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

/** A real opening («옆에 열기»). */
const opening = async (menuId: string) => { await shell.beside(menuId); return shell.main.sides.at(-1)!.id; };

/** Each leaves the screen it names waiting for its place. */
const waits = {
  'a screen opened': async () => {
    await show(beside('p2', 'c'), beside('p3', 'c'));
    return opening('b');
  },
  Back: async () => {
    await show(beside('p1', 'b'), beside('p2', 'c'));
    await show(beside('p1~again', 'b'));
    act(() => { pane('p1~again').focus(); });
    await shell.go(() => { window.history.back(); });
    return 'p1';
  },
  'a menu picked': async () => {
    await show(beside('p1', 'b'), beside('p2', 'c'));
    await shell.search('b');
    // The search is gone and its pick has landed.
    await waitFor(() => { expect(link().hidden).toBe(false); });
    await shell.settle();
    return 'p1';
  },
};
const each = it.each(Object.entries(waits));
const has = (id: string) => [pane(id).hidden, focused()];

each('%s: the screen has the focus once it has its place', async (_, wait) => {
  await shell.start('/mars/a?v=1');
  const id = await wait();
  await load();
  expect(has(id)).toEqual([false, '옆 화면 메뉴 b']);
});

each('%s, in a narrow window: the screen is the one shown and has the focus', async (_, wait) => {
  narrow();
  await shell.start('/mars/a?v=1');
  const id = await wait();
  await load();
  expect(has(id)).toEqual([false, '옆 화면 메뉴 b']);
});

each('%s: a part that gives the focus back late does not end the wait', async (_, wait) => {
  await shell.start('/mars/a?v=1');
  const id = await wait();
  // As the menu that opened it, a dialog or the approval review do.
  act(() => { within(screen.getByRole('main')).getByRole('textbox').focus(); });
  await load();
  expect(has(id)).toEqual([false, '옆 화면 메뉴 b']);
});

each('%s, in a narrow window: nor does the first screen then stay in front', async (_, wait) => {
  narrow();
  await shell.start('/mars/a?v=1');
  const id = await wait();
  act(() => { within(screen.getByRole('main')).getByRole('textbox').focus(); });
  await load();
  expect(has(id)).toEqual([false, '옆 화면 메뉴 b']);
});

each('%s: the focus stays where the person moved it with a key meanwhile', async (_, wait) => {
  await shell.start('/mars/a?v=1');
  const id = await wait();
  await userEvent.tab();
  act(() => { link().focus(); });
  await load();
  expect(has(id)).toEqual([false, '본문으로 건너뛰기']);
});

each('%s: typing in the first screen goes on', async (_, wait) => {
  await shell.start('/mars/a?v=1');
  await wait();
  const note = within(screen.getByRole('main')).getByRole<HTMLInputElement>('textbox');
  act(() => { note.focus(); });
  await userEvent.keyboard('x');
  await load();
  expect([document.activeElement === note, note.value]).toEqual([true, 'x']);
});

each('%s: a modifier alone and a held key do not end the wait', async (_, wait) => {
  await shell.start('/mars/a?v=1');
  const id = await wait();
  for (const key of ['Shift', 'CapsLock', 'NumLock', 'ScrollLock']) fireEvent.keyDown(document.body, { key });
  fireEvent.keyDown(document.body, { key: 'Enter', repeat: true });
  await load();
  expect(has(id)).toEqual([false, '옆 화면 메뉴 b']);
});

each('%s: a press beside every control ends the wait too', async (_, wait) => {
  await shell.start('/mars/a?v=1');
  const id = await wait();
  await userEvent.click(document.body);
  await load();
  expect([pane(id).hidden, document.activeElement === document.body]).toEqual([false, true]);
});

each('%s: after the dock’s code has failed, a history step ends the wait, and the screen does not take the focus as it is shown later', async (_, wait) => {
  await shell.start('/mars/a?v=1');
  const id = await wait();
  await fail();
  await show(beside(id, 'b'));
  expect([pane(id).hidden, pane(id).contains(document.activeElement)]).toEqual([false, false]);
});

it('a later request takes the place of the one that waits', async () => {
  await shell.start('/mars/a?v=1');
  await show(beside('p1', 'b'), beside('p2', 'b'));
  await opening('c');
  await shell.search('b');
  await load(4);
  expect(focused()).toBe('옆 화면 메뉴 b');
});

it('a closed screen takes its request along', async () => {
  await shell.start('/mars/a?v=1');
  await show(beside('p1', 'b'), beside('p2', 'b'));
  await opening('c');
  act(() => { link().focus(); });
  await shell.go(() => { window.history.back(); });
  await load();
  expect(focused()).toBe('본문으로 건너뛰기');
});

it('L18: a screen that Back closes takes its request along, also where Forward brings it back before the page is drawn', async () => {
  await shell.start('/mars/a?v=1');
  await show(beside('p1', 'b'), beside('p2', 'b'));
  const before = window.history.state;
  await opening('c');
  const opened = window.history.state;
  act(() => { link().focus(); });
  act(() => {
    for (const state of [before, opened]) {
      window.history.replaceState(state, '');
      window.dispatchEvent(new PopStateEvent('popstate', { state }));
    }
  });
  await shell.settle();
  expect(shell.main.sides).toHaveLength(3);
  await load();
  expect(focused()).toBe('본문으로 건너뛰기');
});

it('another tab takes the request along, and it does not come back with its tab', async () => {
  await shell.start('/mars/a?v=1');
  await show(beside('p1', 'b'), beside('p2', 'c'));
  await opening('b');
  await shell.search('news');
  await waitFor(() => { expect(shell.cards()).toHaveLength(2); });
  await shell.click(shell.cards()[0]);
  await waitFor(() => { expect(shell.main.sides).toHaveLength(2); });
  act(() => { link().focus(); });
  await load();
  expect(focused()).toBe('본문으로 건너뛰기');
});

it('a screen picked from another tab has the focus once it has its place there', async () => {
  await shell.start('/mars/a?v=1');
  await show(beside('p1', 'b'), beside('p2', 'c'));
  await shell.search('news');
  await waitFor(() => { expect(shell.cards()).toHaveLength(2); });
  await shell.search('b');
  await waitFor(() => { expect(shell.main.sides).toHaveLength(2); });
  await load();
  expect(has('p1')).toEqual([false, '옆 화면 메뉴 b']);
});

it('a screen that history brings asks for nothing', async () => {
  await shell.start('/mars/a?v=1');
  await show(beside('p2', 'c'));
  act(() => { link().focus(); });
  await show(beside('p1', 'b'), beside('p2', 'c'));
  await load();
  expect(focused()).toBe('본문으로 건너뛰기');
});

it('an approval review closed while the dock is on its way leaves the focus on the first screen, and the one that was picked under it takes it once it has its place', async () => {
  const { OpenApprovalReview } = await import('../../saved-view/approvalReview');
  const { REVIEW_PARTS } = await import('../../saved-view/reviewParts');
  const { testSavedView } = await import('@ap/kernel/testing');
  const { useContext } = await import('react');
  let openReview: import('react').ContextType<typeof OpenApprovalReview>;
  const Reviewer = () => { openReview = useContext(OpenApprovalReview); return null; };
  shell.inPage.draw = name => name === 'a' && <Reviewer />;
  await shell.start('/mars/a?v=1');
  await show(beside('p1', 'b'), beside('p2', 'c'));
  const view = testSavedView({ id: 'v1', kind: 'menu-view', menuId: 'a', page: [], chartOptions: {}, layout: null, panels: [], context: {} } as never) as never;
  act(() => {
    openReview!({
      proposal: { view, reason: '열 수 없는 뷰' }, requester: 'u9', origin: { visit: shell.host.visit, entry: shell.host.appliedUrl },
      parts: REVIEW_PARTS, frame: { scope: 'MEM', canDecide: true, canApprove: true, canWithdraw: false, onAction: async () => ({ ok: true as const, value: null }) },
    });
  });
  await shell.search('b');
  // The place of the first screen, under the review, holds the focus that the menu search lost.
  await waitFor(() => { expect(document.activeElement?.id).toBe('platform-main'); });
  fireEvent.click(within(screen.getByRole('region', { name: '승인 검토' })).getByRole('button', { name: /닫기/ }));
  await act(async () => { await new Promise(done => { requestAnimationFrame(() => { setTimeout(done, 0); }); }); });
  // The dock is still on its way: the first screen, all that is seen, keeps the focus.
  expect([document.activeElement?.id, document.querySelector('[data-pane-dock]')]).toEqual(['platform-main', null]);
  expect(screen.getByRole('main')).toBeVisible();
  await load();
  expect(focused()).toBe('옆 화면 메뉴 b');
});

it('L28: «다시 시도» ends the request, and the page that comes back with the dock does not give the screen the focus', async () => {
  await shell.start('/mars/a?v=1');
  await show(beside('p1', 'b'), beside('p2', 'c'));
  await shell.search('c');
  await waitFor(() => { expect(shell.main.focusRequest?.pane).toBe('p2'); });
  await fail();
  expect(shell.main.focusRequest?.pane).toBe('p2');
  await userEvent.click(screen.getByRole('button', { name: '다시 시도' }));
  expect([shell.main.focusRequest, reloadApp.mock.calls.length]).toEqual([null, 1]);
  cleanup();
  vi.resetModules();
  vi.doUnmock('../../frame/TabDock');
  shell = await import('./test-support');
  shell.mount();
  await waitFor(() => { expect(document.querySelectorAll('[data-pane-dock] [role="tab"]')).toHaveLength(3); });
  await shell.settle();
  expect([shell.main.focusRequest, pane('p2').contains(document.activeElement)]).toEqual([null, false]);
});

it.each([false, true])('L27: the first screen of another tab, picked where it stands behind, takes the focus also as the dock fails (fails: %s)', async fails => {
  const query = '?v=1&from=2026-09-25T00%3A00%3A00&to=2026-09-26T00%3A00%3A00';
  const panes = ['a', 'b', 'c'].map((menuId, i) => ({ id: i ? `p${i}` : 'm', screen: { menuId, params: {}, query }, previous: null }));
  const three = { id: 's1', name: '셋', panes, selectedPaneId: 'p1', tree: { type: 'branch', dir: 'row', sizes: [50, 50], children: [{ type: 'group', panes: ['m', 'p1'], active: 'p1' }, { type: 'group', panes: ['p2'], active: 'p2' }] } };
  localStorage.setItem(`platform:board:v2:${shell.session.user.id}`, JSON.stringify({ v: 2, activeSheetId: 's1', sheets: [three] }));
  await shell.start('/mars/d?v=1');
  await shell.click(screen.getByRole('button', { name: /^탭 배치 저장 및 열기/ }));
  await waitFor(() => { expect(document.querySelector('[data-layout="s1"]')).toBeTruthy(); });
  await shell.click(document.querySelector<HTMLElement>('[data-layout="s1"]')!);
  await shell.settle();
  const threeTab = shell.main.tab;
  await shell.click(within(screen.getByRole('tablist', { name: /탭/ })).getAllByRole('tab')[0]!);
  await shell.settle();
  expect(shell.main.tab).not.toBe(threeTab);
  await shell.search('a');
  await shell.settle();
  expect([shell.main.tab === threeTab, shell.main.focusRequest?.pane]).toEqual([true, '']);
  if (fails) await fail(); else await load(3);
  await waitFor(() => { expect(document.activeElement?.id).toBe('platform-main'); });
});

it.each<[string, () => Promise<void>, boolean]>([
  ['a pair, as the dock of another layout fails', async () => { await show(beside('p1', 'b')); }, true],
  ['a pair, and nothing fails', async () => { await show(beside('p1', 'b')); }, false],
  ['a pair that stays while the dock for one screen more fails', async () => { await show(beside('p1', 'b')); await show(beside('p1', 'b'), beside('p2', 'c')); }, true],
])('L26: a screen picked under a review takes the focus as the review closes: %s', async (_, shown, fails) => {
  const { OpenApprovalReview } = await import('../../saved-view/approvalReview');
  const { REVIEW_PARTS } = await import('../../saved-view/reviewParts');
  const { testSavedView } = await import('@ap/kernel/testing');
  const { useContext } = await import('react');
  let openReview: import('react').ContextType<typeof OpenApprovalReview>;
  const Reviewer = () => { openReview = useContext(OpenApprovalReview); return null; };
  shell.inPage.draw = name => name === 'a' && <Reviewer />;
  await shell.start('/mars/a?v=1');
  await show(beside('p1', 'b'), beside('p2', 'c'));
  await shown();
  const view = testSavedView({ id: 'v1', kind: 'menu-view', menuId: 'a', page: [], chartOptions: {}, layout: null, panels: [], context: {} } as never) as never;
  act(() => {
    openReview!({
      proposal: { view, reason: '열 수 없는 뷰' }, requester: 'u9', origin: { visit: shell.host.visit, entry: shell.host.appliedUrl },
      parts: REVIEW_PARTS, frame: { scope: 'MEM', canDecide: true, canApprove: true, canWithdraw: false, onAction: async () => ({ ok: true as const, value: null }) },
    });
  });
  const review = await screen.findByRole('region', { name: '승인 검토' });
  await shell.search('b');
  if (fails) { await act(async () => { settleDownload(false); }); await shell.settle(); }
  fireEvent.click(within(review).getByRole('button', { name: /닫기/ }));
  await waitFor(() => { expect(focused()).toBe('옆 화면 메뉴 b'); });
});

/** The screen `p1` goes with the focus inside while the dock for the others is on its way. */
const leaves = async (...left: ReturnType<typeof beside>[]) => {
  await shell.start('/mars/a?v=1');
  await show(beside('p1', 'b'));
  await show(beside('p1', 'b'), beside('p2', 'c'), beside('p3', 'c'));
  act(() => { pane('p1').focus(); });
  await show(...left);
};
const TWO = [beside('p2', 'c'), beside('p3', 'c')];
const main = () => document.activeElement?.matches('#platform-main');

it('L35: the screen with the focus goes, and the first screen has the focus once the dock is drawn, not before', async () => {
  await leaves(...TWO);
  expect(document.activeElement === document.body).toBe(true);
  await load();
  expect(main()).toBe(true);
});

it('L36: a focus put elsewhere meanwhile stays there', async () => {
  await leaves(...TWO);
  act(() => { link().focus(); });
  await load();
  expect(focused()).toBe('본문으로 건너뛰기');
});

it.each<[string, () => unknown, boolean]>([
  ['a press beside every control', () => userEvent.click(document.body), true],
  ['a key', () => fireEvent.keyDown(document.body, { key: 'ArrowDown' }), true],
  ['the key that closed the screen, still held', () => fireEvent.keyDown(document.body, { key: 'Enter', repeat: true }), false],
  ['a modifier alone', () => fireEvent.keyDown(document.body, { key: 'Shift' }), false],
])('L36: %s, while nobody has the focus', async (_, act, ends) => {
  await leaves(...TWO);
  await act();
  await load();
  expect([document.activeElement === document.body, main()]).toEqual([ends, !ends]);
});

it.each(['its code', 'the dock itself'])('L37: %s fails, and the first screen has the focus', async what => {
  broken = what === 'the dock itself';
  await leaves(...TWO);
  if (broken) await act(async () => { settleDownload(true); }); else await fail();
  await shell.settle();
  await waitFor(() => { expect(main()).toBe(true); });
});

it.each([['one', [TWO[0]!]], ['none', []]])('L38: with %s of the side screens left no dock is needed, and the first screen has the focus at once', async (_, left) => {
  await leaves(...TWO);
  await show(...left);
  expect(main()).toBe(true);
});

it('L38: at an address without a menu, where no dock is drawn, the title of that page has the focus', async () => {
  await leaves(...TWO);
  await act(async () => {
    const entry = window.history.state;
    window.history.pushState({ ...entry, apIdx: entry.apIdx + 1 }, '', '/nowhere');
    window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }));
  });
  await shell.settle();
  expect([shell.main.sides.length, focused()]).toEqual([2, '없는 화면']);
});

it('L39: another tab shown meanwhile has the focus, and the dock does not take it later', async () => {
  await leaves(...TWO);
  await shell.search('news');
  await waitFor(() => { expect(shell.cards()).toHaveLength(2); });
  await shell.settle();
  expect(document.activeElement === document.body).toBe(false);
  act(() => { link().focus(); });
  await act(async () => { settleDownload(true); });
  await shell.settle();
  expect(focused()).toBe('본문으로 건너뛰기');
});


it('keeps the pair beside the dock download failure and draws all three screens after retry reloads', async () => {
  await shell.start('/mars/a?v=1');
  await show(beside('p1', 'b'));
  expect(pane('p1')).toBeVisible();
  await show(beside('p1', 'b'), beside('p2', 'c'));
  await fail();
  expect(document.getElementById('platform-main')).toBeVisible();
  expect(pane('p1')).toBeVisible();
  expect(pane('p2')).not.toBeVisible();
  await userEvent.click(screen.getByRole('button', { name: '다시 시도' }));
  expect(reloadApp).toHaveBeenCalledTimes(1);
  cleanup();
  vi.resetModules();
  vi.doUnmock('../../frame/TabDock');
  shell = await import('./test-support');
  shell.mount();
  await waitFor(() => {
    expect(document.getElementById('platform-main')).toBeVisible();
    expect(pane('p1')).toBeVisible();
    expect(pane('p2')).toBeVisible();
  });
  expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
});

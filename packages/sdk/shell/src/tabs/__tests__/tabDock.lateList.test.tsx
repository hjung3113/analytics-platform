import { act, cleanup, fireEvent, screen, waitFor, within, type RenderResult } from '@testing-library/react';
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
afterEach(() => { tidy(); vi.doUnmock('../WindowTabs'); vi.doUnmock('../../frame/TabDock'); vi.restoreAllMocks(); });

const first = () => document.getElementById('platform-main')!;
const note = () => within(first()).getByRole('textbox', { hidden: true });
const tabs = () => [...document.querySelectorAll('[data-pane-dock] [role="tab"]')].map(tab => tab.getAttribute('aria-selected'));

let view: RenderResult;
/** The first screen `a` alone, reloaded, by default with the focus in it, then Back to `a` and `b` in one group with `b` in front. `before` runs ahead of Back. */
const backBeforeTheList = async (before: () => void | Promise<void> = () => { act(() => { note().focus(); }); }) => {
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
  view = shell.mount();
  await shell.settle();
  await before();
  await shell.go(() => { window.history.back(); });
  await shell.settle();
  expect(shell.main.sides.map(({ id }) => id)).toEqual(['p1']);
};

it('L40: the request waits for the list, and the first screen with the focus is then the one in front', async () => {
  await backBeforeTheList();
  expect(shell.main.focusRequest).toMatchObject({ place: 'main', focus: 'keep' });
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

it('the dock without a list keeps the requested tab in its own arrangement', async () => {
  held = new Promise(resolve => { answer = resolve; });
  const reports: string[][] = [];
  vi.doMock('../../frame/TabDock', async importOriginal => {
    const actual = await importOriginal<typeof import('../../frame/TabDock')>();
    const { useLayoutEffect } = await import('react');
    return { ...actual, TabDock: function ObservedDock(props: Parameters<typeof actual.TabDock>[0]) {
      useLayoutEffect(() => {
        const { places } = props.drawing.layout;
        reports.push(Object.keys(places).filter(id => places[id].visible));
      }, [props.drawing]);
      return <actual.TabDock {...props} />;
    } };
  });
  await load();
  await shell.start('/mars/a?v=1');
  const current = history.state;
  const sides = ['b', 'c', 'a', 'b'].map((menuId, i) => ({ id: `p${i + 1}`, menuId, params: {}, query: '?v=1' }));
  act(() => {
    const state = { ...current, apIdx: current.apIdx + 1, apTab: { ...current.apTab, side: sides } };
    history.pushState(state, '');
    window.dispatchEvent(new PopStateEvent('popstate', { state }));
  });
  await act(async () => { answer(false); await held; });
  await waitFor(() => { expect(tabs()).toHaveLength(5); });
  const card = (id: string) => document.getElementById(`platform-side-${id}`)!;
  const selected = (id: string) => document.querySelector(`[data-pane-dock] [data-tab-panel-id="${id}"]`)?.getAttribute('aria-selected');
  expect([selected('p3'), selected('p4')]).toEqual(['true', 'false']);
  const mutations: string[] = [];
  const record = (records: MutationRecord[]) => { mutations.push(...records.map(one => one.attributeName!)); };
  const observer = new MutationObserver(record);
  for (const pane of [first(), card('p1'), card('p2')]) observer.observe(pane, { attributes: true, attributeFilter: ['hidden', 'inert'] });
  reports.length = 0;
  await act(async () => { shell.main.sideFocus.ask('p4'); });
  expect(reports[0]).toEqual(expect.arrayContaining(['p4']));
  expect([selected('p3'), selected('p4'), card('p4').hidden, shell.main.focusRequest]).toEqual(['false', 'true', false, null]);
  expect(document.activeElement).toBe(card('p4'));
  record(observer.takeRecords());
  observer.disconnect();
  expect(mutations).toEqual([]);
});

it('L44: a list that still says otherwise is drawn as it says, and the focus in a screen that this hides goes to the one in front', async () => {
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
  expect([first().hidden, document.activeElement === card]).toEqual([true, true]);
});

const second = () => document.getElementById('platform-side-p1')!;
const listComes = async () => {
  await act(async () => { answer(true); await held; });
  await waitFor(() => { expect(tabs()).toHaveLength(2); });
  await shell.settle();
};
/** Which screen has the focus, in sight or not: jsdom leaves it in a hidden one, a browser does not. */
const focusIn = () => {
  const at = document.activeElement;
  if (at === null || at === document.body) return 'nobody';
  const name = first().contains(at) ? 'first' : second().contains(at) ? 'second' : 'elsewhere';
  return at.closest('[hidden], [inert]') ? `${name}, hidden` : name;
};
const nowhere = () => { act(() => { (document.activeElement as HTMLElement).blur(); }); };
/** A message that is closed with the focus on its button. */
const closeMessage = async () => {
  await act(async () => { shell.host.toast('알림'); });
  const close = [...document.querySelectorAll<HTMLElement>('[data-toast-item] button')].at(-1)!;
  act(() => { close.focus(); });
  await shell.click(close);
};
const openReview = async () => {
  const { OpenApprovalReview } = await import('../../saved-view/approvalReview');
  const { REVIEW_PARTS } = await import('../../saved-view/reviewParts');
  const { testSavedView } = await import('@ap/kernel/testing');
  const { useContext } = await import('react');
  let open: import('react').ContextType<typeof OpenApprovalReview>;
  const Reviewer = () => { open = useContext(OpenApprovalReview); return null; };
  shell.inPage.draw = name => name === 'a' && <Reviewer />;
  view.rerender(shell.app());
  await shell.settle();
  const saved = testSavedView({ id: 'v1', kind: 'menu-view', menuId: 'a', page: [], chartOptions: {}, layout: null, panels: [], context: {} } as never) as never;
  act(() => {
    open!({
      proposal: { view: saved, reason: '열 수 없는 뷰' }, requester: 'u9', origin: { visit: shell.host.visit, entry: shell.host.appliedUrl },
      parts: REVIEW_PARTS, frame: { scope: 'MEM', canDecide: true, canApprove: true, canWithdraw: false, onAction: async () => ({ ok: true as const, value: null }) },
    });
  });
};
const frames = () => act(async () => { await new Promise(done => { requestAnimationFrame(() => { setTimeout(done, 0); }); }); });
const closeReview = async () => {
  fireEvent.click(within(screen.getByRole('region', { name: '승인 검토' })).getByRole('button', { name: /닫기/ }));
  await frames();
};

it('P1: a message closed before the arrangement is final gives the focus to nobody, then to the screen in front', async () => {
  await backBeforeTheList(nowhere);
  await closeMessage();
  expect(focusIn()).toBe('nobody');
  await listComes();
  expect([focusIn(), first().hidden]).toEqual(['second', true]);
});

it('P1: that wait ends as the code of the list fails', async () => {
  await backBeforeTheList(nowhere);
  await closeMessage();
  await act(async () => { answer(false); await held; });
  await waitFor(() => { expect(focusIn()).toBe('first'); });
});

it('P1: that wait ends as the person acts, and the list does not give the focus later', async () => {
  await backBeforeTheList(nowhere);
  await closeMessage();
  fireEvent.pointerDown(document.body);
  await listComes();
  expect(focusIn()).toBe('nobody');
});

it('P2: the screen that a person types in while the list is on its way stays in front', async () => {
  await backBeforeTheList();
  fireEvent.pointerDown(note());
  fireEvent.keyDown(note(), { key: 'x' });
  expect(shell.main.focusRequest).toMatchObject({ place: 'main', focus: 'keep' });
  await listComes();
  expect([focusIn(), first().hidden, shell.main.focusRequest]).toEqual(['first', false, null]);
});

it('P2: a press on the other screen ends that', async () => {
  await backBeforeTheList();
  fireEvent.pointerDown(second());
  expect(shell.main.focusRequest).toBeNull();
});

it('P3: a message closed where the first screen stands behind gives the focus to the one in front', async () => {
  await backBeforeTheList(nowhere);
  await listComes();
  await closeMessage();
  await waitFor(() => { expect(focusIn()).toBe('second'); });
  expect(first().hidden).toBe(true);
});

it('P4: so does the menu search, opened from nowhere and closed with Escape', async () => {
  await backBeforeTheList(nowhere);
  await listComes();
  await act(async () => { shell.host.setPaletteOpen(true); });
  await waitFor(() => { expect(screen.getByRole('dialog')).toBeTruthy(); });
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull(); });
  await shell.settle();
  expect(focusIn()).toBe('second');
});

it('P5: so does «머무르기» after Back', async () => {
  await backBeforeTheList(nowhere);
  await listComes();
  fireEvent.change(within(second()).getByRole('textbox'), { target: { value: '적던 글' } });
  await shell.settle();
  nowhere();
  await act(async () => { window.history.forward(); });
  await shell.click(await screen.findByRole('button', { name: '머무르기' }));
  await waitFor(() => { expect(screen.queryByRole('alertdialog')).toBeNull(); });
  await shell.settle();
  expect(focusIn()).toBe('second');
});

it('P6: a shell that is hidden with the focus in a screen and shown again gives the focus to nobody', async () => {
  await backBeforeTheList(nowhere);
  await listComes();
  act(() => { within(second()).getByRole('textbox').focus(); });
  view.rerender(shell.app(shell.session, { mode: 'hidden' }));
  await shell.settle();
  nowhere();
  view.rerender(shell.app());
  await shell.settle();
  expect(focusIn()).toBe('nobody');
});

it('P7: an approval review closed before the arrangement is final gives the focus to nobody, then to the screen in front', async () => {
  await backBeforeTheList(openReview);
  await closeReview();
  expect(focusIn()).toBe('nobody');
  await listComes();
  expect([focusIn(), first().hidden]).toEqual(['second', true]);
});

it('a message closed under an approval review gives the focus to the first screen, which shows what is reviewed', async () => {
  await backBeforeTheList(openReview);
  await closeMessage();
  await waitFor(() => { expect(focusIn()).toBe('first'); });
});

import { useContext, type ContextType } from 'react';
import { testSavedView } from '@ap/kernel/testing';
import { OpenApprovalReview } from '../../saved-view/approvalReview';
import { REVIEW_PARTS } from '../../saved-view/reviewParts';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { LayoutNode, Sheet } from '../../board/boardModel';
import * as shell from '../../tabs/__tests__/test-support';
import { tabDockModule } from '../usePanes';
import type { PanePlaces } from '../../tabs/menuPick';

const probe = vi.hoisted(() => ({ reports: [] as PanePlaces[], holdList: false, breakDock: false, releaseList: undefined as (() => void) | undefined }));
vi.mock('../../tabs/WindowTabs', async importOriginal => {
  const actual = await importOriginal<typeof import('../../tabs/WindowTabs')>();
  const React = await import('react');
  return { ...actual, LiveTabs: function HeldList(props: Parameters<typeof actual.LiveTabs>[0]) {
    const tell = props.onArranged;
    const onArranged = React.useCallback((next: Parameters<typeof tell>[0]) => {
      if (probe.holdList) probe.releaseList = () => { tell(next); };
      else tell(next);
    }, [tell]);
    return <actual.LiveTabs {...props} onArranged={onArranged} />;
  } };
});
vi.mock('../TabDock', async importOriginal => {
  const actual = await importOriginal<typeof import('../TabDock')>();
  const React = await import('react');
  return { ...actual, TabDock: function ReportedDock(props: Parameters<typeof actual.TabDock>[0]) {
    const tell = props.onPlaces;
    const onPlaces = React.useCallback((...args: Parameters<typeof tell>) => {
      probe.reports.push(args[1]);
      tell(...args);
    }, [tell]);
    if (probe.breakDock) throw new Error('fixture dock render failed');
    return <actual.TabDock {...props} onPlaces={onPlaces} />;
  } };
});

const group = (panes: string[], active = panes[0]): LayoutNode => ({ type: 'group', panes, active });
const split = (...children: LayoutNode[]): LayoutNode => ({ type: 'branch', dir: 'row', sizes: children.map(() => 100 / children.length), children });
const address = (menuId: string) => ({ menuId, params: {}, query: '?v=1' });
const first = () => document.getElementById('platform-main')!;
const side = (id: string) => document.getElementById(`platform-side-${id}`)!;
const dock = () => document.querySelector<HTMLElement>('[data-pane-dock]');
const pushSides = (sides: readonly { id: string; screen: ReturnType<typeof address> }[]) => {
  const from = history.state;
  const to = { ...from, apIdx: from.apIdx + 1, apTab: { ...from.apTab, side: sides.map(({ id, screen }) => ({ id, ...screen })) } };
  history.pushState(to, '', location.href);
  window.dispatchEvent(new PopStateEvent('popstate', { state: to }));
};
const addThird = () => pushSides([
  ...shell.main.sides,
  { id: 's2', screen: address('c') },
]);
const shown = (places: PanePlaces) => Object.keys(places).filter(pane => places[pane].visible);
let width = 1208;
let deferObserver = false;
let observers: Map<ResizeObserverCallback, Set<Element>>;
let tidy: () => void;

function resize(next: number) {
  width = next;
  act(() => {
    for (const [callback, elements] of observers) {
      callback([...elements].map(target => ({ target, contentRect: new DOMRect(0, 0, next, 700) }) as ResizeObserverEntry), {} as ResizeObserver);
    }
  });
}
beforeEach(async () => {
  tidy = shell.setUpTabsApp();
  width = 1208;
  deferObserver = false;
  observers = new Map();
  probe.reports.length = 0;
  probe.holdList = false;
  probe.breakDock = false;
  probe.releaseList = undefined;
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 0, width, 700));
  vi.stubGlobal('ResizeObserver', class {
    constructor(private readonly callback: ResizeObserverCallback) {}
    observe(target: Element) {
      const targets = observers.get(this.callback) ?? new Set<Element>();
      targets.add(target);
      observers.set(this.callback, targets);
      if (!deferObserver) this.callback([{ target, contentRect: new DOMRect(0, 0, width, 700) } as ResizeObserverEntry], this as unknown as ResizeObserver);
    }
    unobserve(target: Element) { observers.get(this.callback)?.delete(target); }
    disconnect() { observers.delete(this.callback); }
  });
  await tabDockModule.load();
});
afterEach(() => { tidy(); vi.restoreAllMocks(); });

function seed(tree: LayoutNode, ids: string[], arrangements?: LayoutNode[], selectedPaneId = 'p0') {
  const panes = ['p0', ...ids].map((id, index) => ({ id, screen: address(['a', 'b', 'c', 'b-detail'][index]), previous: null }));
  const sheet: Sheet = { id: 'tab', name: '', panes, selectedPaneId, tree, arrangements };
  const origin = `${window.location.origin}/`;
  sessionStorage.setItem(`platform:tabs:${origin} ${shell.session.user.id}`, JSON.stringify({
    v: 1, board: { v: 2, activeSheetId: sheet.id, sheets: [sheet] }, closed: [],
  }));
  window.history.replaceState({
    apIdx: 0,
    apTab: { v: 1, owner: JSON.stringify([origin, shell.session.user.id]), tab: sheet.id, side: panes.slice(1).map(pane => ({ id: pane.id, ...pane.screen })) },
  }, '', '/mars/a?v=1');
  return shell.mount();
}

function watch(element: Element, attribute: string) {
  const oldValues: (string | null)[] = [];
  const add = (records: MutationRecord[]) => { oldValues.push(...records.map(record => record.oldValue)); };
  const observer = new MutationObserver(add);
  observer.observe(element, { attributes: true, attributeOldValue: true, attributeFilter: [attribute] });
  return () => { add(observer.takeRecords()); observer.disconnect(); return oldValues; };
}

it('reloads one screen without a dock or cover', async () => {
  seed(group(['p0']), []);
  await screen.findByRole('textbox', { name: 'a note' });
  expect([first().hidden, dock(), document.querySelector('[data-pane-loading]')]).toEqual([false, null, null]);
});

it('reloads a 30% plain pair and keeps its width until the dock reports', async () => {
  seed({ ...split(group(['p0']), group(['s1'])), sizes: [30, 70] } as LayoutNode, ['s1']);
  const grip = await screen.findByRole('separator', { name: '두 화면 너비 조절' });
  expect(grip.getAttribute('aria-valuenow')).toBe('30');
  const stop = watch(grip, 'aria-valuenow');
  const basis = watch(document.querySelector('[data-board-window-area]')!, 'style');
  const hidden = watch(first(), 'hidden');
  await act(async () => { addThird(); });
  await waitFor(() => { expect(dock()).toBeTruthy(); });
  expect(stop()).toEqual([]);
  expect(basis().filter(value => value?.includes('--split-basis:') && !value.includes('* 0.3)'))).toEqual([]);
  expect(hidden()).toEqual([]);
});

it('a narrow reload only reports and mounts the working pane', async () => {
  width = 500;
  seed(split(group(['p0', 's1']), group(['s2'])), ['s1', 's2']);
  await waitFor(() => { expect(probe.reports.length).toBeGreaterThan(0); });
  expect(probe.reports.map(shown)).toEqual(probe.reports.map(() => ['']));
  expect(side('s1').querySelector('input')).toBeNull();
  expect(side('s2').querySelector('input')).toBeNull();
});

it('Back after closing a maximized stacked side never hides the first screen', async () => {
  seed({ type: 'branch', dir: 'column', sizes: [50, 50], children: [group(['p0']), group(['s1'])] }, ['s1']);
  await waitFor(() => { expect(side('s1').querySelector('[data-pane-maximize]')).toBeTruthy(); });
  fireEvent.click(side('s1').querySelector('[data-pane-maximize]')!);
  expect(first().hidden).toBe(true);
  await act(async () => { shell.main.closeSide('s1'); });
  expect(first().hidden).toBe(false);
  const stop = watch(first(), 'hidden');
  await shell.go(() => { history.back(); });
  expect(first().hidden).toBe(false);
  expect(stop()).not.toContain('');
});

it('a hidden dock keeps its wide places and maximized pane on return', async () => {
  const view = seed(split(group(['p0']), group(['s1']), group(['s2'])), ['s1', 's2']);
  await waitFor(() => { expect(first().querySelector('[data-pane-maximize]')).toBeTruthy(); });
  fireEvent.click(first().querySelector('[data-pane-maximize]')!);
  const instance = dock();
  view.rerender(shell.app(shell.session, { mode: 'hidden' }));
  resize(0);
  probe.reports.length = 0;
  view.rerender(shell.app(shell.session));
  expect(dock()).toBe(instance);
  expect(probe.reports[0]).toMatchObject({ '': { visible: true, lone: true } });
  expect(side('s1').hidden).toBe(true);
});

function reviewer() {
  let open: ContextType<typeof OpenApprovalReview>;
  function Reviewer() { open = useContext(OpenApprovalReview); return null; }
  shell.inPage.draw = name => name === 'a' && <Reviewer />;
  return async () => {
    const view = testSavedView({ id: 'v1', kind: 'menu-view', menuId: 'a', page: [], chartOptions: {}, layout: null, panels: [], context: {} } as never) as never;
    act(() => {
      open!({
        proposal: { view, reason: '검토' }, requester: 'u9', origin: { visit: shell.host.visit, entry: shell.host.appliedUrl },
        parts: REVIEW_PARTS, frame: { scope: 'MEM', canDecide: true, canApprove: true, canWithdraw: false, onAction: async () => ({ ok: true as const, value: null }) },
      });
    });
    return within(await screen.findByRole('region', { name: '승인 검토' })).getByRole('button', { name: /닫기/ });
  };
}

it.each([
  { before: 1208, after: 500, visible: [''], maximize: true },
  { before: 1208, after: 500, visible: [''], maximize: false },
  { before: 500, after: 1208, visible: ['', 's1', 's2'], maximize: false },
  { before: 1208, after: 0, visible: [''], maximize: true },
])('review reveal measures $after before the first report (was $before, maximized $maximize)', async ({ before, after, visible, maximize }) => {
  const review = reviewer();
  width = before;
  seed(split(group(['p0']), group(['s1']), group(['s2'])), ['s1', 's2']);
  await screen.findByRole('textbox', { name: 'a note' });
  if (maximize) fireEvent.click(first().querySelector('[data-pane-maximize]')!);
  const close = await review();
  const cards = ['s1', 's2'].flatMap(id => ['hidden', 'inert'].map(attr => watch(side(id), attr)));
  deferObserver = true;
  resize(0);
  width = after;
  // A separate reader on the area would still have its pre-review width.
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    return new DOMRect(0, 0, this.hasAttribute('data-board-window-area') ? before : width, 700);
  });
  probe.reports.length = 0;
  fireEvent.click(close);
  await waitFor(() => { expect(probe.reports.length).toBeGreaterThan(0); });
  expect(probe.reports.map(shown)).toEqual(probe.reports.map(() => visible));
  expect(probe.reports.map(places => places[''].lone)).toEqual(probe.reports.map(() => after !== 500));
  for (const stop of cards) expect(stop()).toEqual(after > 700 ? [''] : []);
  expect([first(), dock()!.querySelector('[data-tab-panel-id="p0"]')]).toContain(document.activeElement);
  if (after === 500) {
    expect(first().querySelector('[data-pane-maximize]')).toBeNull();
    resize(1208);
    expect([first().hidden, side('s1').hidden, side('s2').hidden]).toEqual([false, false, false]);
  }
});

it('switching tabs under review reports the destination arrangement', async () => {
  const review = reviewer();
  seed(split(group(['p0']), group(['s1']), group(['s2'])), ['s1', 's2']);
  await screen.findByRole('textbox', { name: 'a note' });
  await review();
  const from = history.state;
  const to = { ...from, apIdx: from.apIdx + 1, apTab: { ...from.apTab, tab: 'other' } };
  width = 500;
  deferObserver = true;
  probe.reports.length = 0;
  await act(async () => {
    history.pushState(to, '');
    window.dispatchEvent(new PopStateEvent('popstate', { state: to }));
  });
  expect(shell.main.tab).toBe('other');
  expect(screen.queryByRole('region', { name: '승인 검토' })).toBeNull();
  await waitFor(() => { expect(probe.reports.length).toBeGreaterThan(0); });
  expect(probe.reports.map(shown)).toEqual(probe.reports.map(() => ['']));
  expect([first().hidden, side('s1').hidden, side('s2').hidden]).toEqual([false, true, true]);
});

it('Back from the board remounts the dock without reusing maximized places', async () => {
  seed(split(group(['p0']), group(['s1']), group(['s2'])), ['s1', 's2']);
  await waitFor(() => { expect(side('s1').querySelector('[data-pane-maximize]')).toBeTruthy(); });
  const instance = dock();
  fireEvent.click(side('s1').querySelector('[data-pane-maximize]')!);
  expect(first().hidden).toBe(true);
  await act(async () => { shell.host.navigate('/board'); });
  expect(dock()).toBeNull();
  const stop = watch(first(), 'hidden');
  await shell.go(() => { history.back(); });
  expect(dock()).not.toBe(instance);
  expect(first().hidden).toBe(false);
  expect(stop()).not.toContain('');
});

it('the splitter follows the pointer and a condition change keeps the dock', async () => {
  seed(split(group(['p0']), group(['s1'])), ['s1']);
  const grip = await screen.findByRole('separator', { name: '두 화면 너비 조절' });
  grip.setPointerCapture = () => {};
  grip.hasPointerCapture = () => false;
  const move = (type: string, clientX: number) => {
    const event = new MouseEvent(type, { bubbles: true, button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX });
    Object.defineProperty(event, 'pointerId', { value: 7 });
    fireEvent(grip, event);
  };
  move('pointerdown', 600);
  for (const x of [630, 660, 690]) move('pointermove', x);
  move('pointerup', 690);
  expect(Number(grip.getAttribute('aria-valuenow'))).toBeGreaterThan(50);
  await act(async () => { addThird(); });
  await waitFor(() => { expect(dock()).toBeTruthy(); });
  const instance = dock();
  await act(async () => { shell.host.navigate('/mars/a?v=1&part=2'); });
  expect(dock()).toBe(instance);
});

it('closing to one group ends maximize without restarting the dock', async () => {
  seed(split(group(['p0', 's1']), group(['s2'])), ['s1', 's2'], [group(['p0', 's1'])]);
  await waitFor(() => { expect(first().querySelector('[data-pane-maximize]')).toBeTruthy(); });
  fireEvent.click(first().querySelector('[data-pane-maximize]')!);
  const instance = dock();
  await act(async () => { shell.main.closeSide('s2'); });
  expect(dock()).toBe(instance);
  expect(first().querySelector('[data-pane-maximize]')).toBeNull();
  await act(async () => { addThird(); });
  await waitFor(() => { expect(side('s2')?.hidden).toBe(false); });
});

it('crossing the width limit ends maximize and a narrow tab selection shows that pane', async () => {
  seed(split(group(['p0']), group(['s1']), group(['s2'])), ['s1', 's2']);
  await waitFor(() => { expect(first().querySelector('[data-pane-maximize]')).toBeTruthy(); });
  fireEvent.click(first().querySelector('[data-pane-maximize]')!);
  resize(500);
  expect(first().querySelector('[data-pane-maximize]')).toBeNull();
  const stable = ['hidden', 'inert'].map(attr => watch(side('s2'), attr));
  await userEvent.click(dock()!.querySelector('[data-tab-panel-id="s1"]')!);
  expect([first().hidden, side('s1').hidden, side('s2').hidden]).toEqual([true, false, true]);
  for (const stop of stable) expect(stop()).toEqual([]);
  resize(1208);
  expect([first().hidden, side('s1').hidden, side('s2').hidden]).toEqual([false, false, false]);
});

it('a same-person session update keeps the maximized dock', async () => {
  const view = seed(split(group(['p0']), group(['s1']), group(['s2'])), ['s1', 's2']);
  await waitFor(() => { expect(first().querySelector('[data-pane-maximize]')).toBeTruthy(); });
  fireEvent.click(first().querySelector('[data-pane-maximize]')!);
  const instance = dock();
  view.rerender(shell.app({ ...shell.session }));
  shell.publish();
  expect(dock()).toBe(instance);
  expect(side('s2').hidden).toBe(true);
});

it('the restore button and Escape both bring back the dock places', async () => {
  seed(split(group(['p0']), group(['s1']), group(['s2'])), ['s1', 's2']);
  await waitFor(() => { expect(first().querySelector('[data-pane-maximize]')).toBeTruthy(); });
  fireEvent.click(first().querySelector('[data-pane-maximize]')!);
  expect(side('s2').hidden).toBe(true);
  fireEvent.click(first().querySelector('[data-pane-maximize]')!);
  expect(side('s2').hidden).toBe(false);
  fireEvent.click(first().querySelector('[data-pane-maximize]')!);
  fireEvent.keyDown(screen.getByRole('textbox', { name: 'a note' }), { key: 'Escape' });
  expect(side('s2').hidden).toBe(false);
});

it('a narrow grouped pair mounts only the working screen even when the saved tree fronts its side', async () => {
  width = 500;
  seed(group(['p0', 's1'], 's1'), ['s1'], undefined, 's1');
  await screen.findByRole('textbox', { name: 'a note' });
  expect(probe.reports[0] && shown(probe.reports[0])).toEqual(['']);
  expect(side('s1').querySelector('input')).toBeNull();
});

it.each([1208, 500])('opening a fourth pane keeps the current group in front at width %i', async widthInTest => {
  width = widthInTest;
  seed(split(group(['p0']), group(['s1']), group(['s2'])), ['s1', 's2']);
  await screen.findByRole('textbox', { name: 'a note' });
  if (widthInTest > 700) fireEvent.click(first().querySelector('[data-pane-maximize]')!);
  const instance = dock();
  const stop = [first(), side('s1'), side('s2')].flatMap(card => ['hidden', 'inert'].map(attr => watch(card, attr)));
  await act(async () => { pushSides([...shell.main.sides, { id: 's3', screen: address('b-detail') }]); });
  expect(dock()).toBe(instance);
  expect(side('s3').hidden).toBe(true);
  expect(side('s3').querySelector('input')).toBeNull();
  for (const changes of stop) expect(changes()).toEqual([]);
});

it('closing the maximized pane ends maximize and exposes the remaining places', async () => {
  seed(split(group(['p0']), group(['s1']), group(['s2']), group(['s3'])), ['s1', 's2', 's3']);
  await waitFor(() => { expect(side('s3').querySelector('[data-pane-maximize]')).toBeTruthy(); });
  fireEvent.click(side('s3').querySelector('[data-pane-maximize]')!);
  expect(first().hidden).toBe(true);
  await act(async () => { shell.main.closeSide('s3'); });
  expect([first().hidden, side('s1').hidden, side('s2').hidden]).toEqual([false, false, false]);
});

it('a request draws the requested tab while the list report is held', async () => {
  seed(split(group(['p0', 's1']), group(['s2'])), ['s1', 's2']);
  await screen.findByRole('textbox', { name: 'a note' });
  const stable = ['hidden', 'inert'].map(attr => watch(side('s2'), attr));
  probe.holdList = true;
  await act(async () => { shell.main.sideFocus.ask('s1'); });
  expect(side('s1').hidden).toBe(false);
  expect(shell.main.focusRequest?.pane).toBe('s1');
  const front = ['hidden', 'inert'].map(attr => watch(side('s1'), attr));
  expect(probe.releaseList).toBeTypeOf('function');
  probe.holdList = false;
  await act(async () => { probe.releaseList!(); });
  expect(shell.main.focusRequest).toBeNull();
  expect(document.activeElement).toBe(side('s1'));
  for (const stop of [...stable, ...front]) expect(stop()).toEqual([]);
});

it('picking a pane by name brings it forward, ends another maximize and focuses its card', async () => {
  seed(split(group(['p0', 's1']), group(['s2'])), ['s1', 's2']);
  await waitFor(() => { expect(side('s2').querySelector('[data-pane-maximize]')).toBeTruthy(); });
  fireEvent.click(side('s2').querySelector('[data-pane-maximize]')!);
  expect(first().hidden).toBe(true);
  probe.reports.length = 0;
  const stable = ['hidden', 'inert'].map(attr => watch(side('s2'), attr));
  await shell.search('b');
  expect(probe.reports.map(shown)).toEqual(probe.reports.map(() => ['s1', 's2']));
  for (const stop of stable) expect(stop()).toEqual([]);
  expect(side('s1').hidden).toBe(false);
  expect(document.activeElement).toBe(side('s1'));
  expect(side('s2').querySelector('[data-pane-maximize]')?.getAttribute('aria-label')).toBe('최대화');
});

it('a narrow pair keeps the first screen in front as the dock opens', async () => {
  width = 500;
  seed(split(group(['p0']), group(['s1'])), ['s1']);
  const main = await screen.findByRole('textbox', { name: 'a note' });
  act(() => { main.focus(); });
  const stop = watch(first(), 'hidden');
  await act(async () => { addThird(); });
  expect(dock()).toBeTruthy();
  expect([first().hidden, side('s2').hidden, document.activeElement]).toEqual([false, true, main]);
  expect(stop()).toEqual([]);
});

it('closing to a plain pair moves focus from the dock handle to a remaining card', async () => {
  seed(split(group(['p0']), group(['s1']), group(['s2'])), ['s1', 's2'], [split(group(['p0']), group(['s1']))]);
  await waitFor(() => { expect(dock()?.querySelector('[data-dock-separator]')).toBeTruthy(); });
  const handle = dock()!.querySelector<HTMLElement>('[data-dock-separator]')!;
  act(() => { handle.focus(); });
  await act(async () => { shell.main.closeSide('s2'); });
  expect(dock()).toBeNull();
  expect(screen.getByRole('separator', { name: '두 화면 너비 조절' })).toBeTruthy();
  expect(document.activeElement).toBe(first());
});

it.each([1208, 500])('Back and Forward keep the group in front at width %i', async widthInTest => {
  width = widthInTest;
  seed({ type: 'branch', dir: 'column', sizes: [50, 50], children: [group(['p0']), group(['s1'])] }, ['s1']);
  await screen.findByRole('textbox', { name: 'a note' });
  await act(async () => { addThird(); });
  if (widthInTest > 700) fireEvent.click(first().querySelector('[data-pane-maximize]')!);
  const instance = dock();
  const stable = [first(), side('s1')].flatMap(card => ['hidden', 'inert'].map(attr => watch(card, attr)));
  await shell.go(() => { history.back(); });
  expect(dock()).toBe(instance);
  expect(side('s2')).toBeNull();
  expect(side('s1').hidden).toBe(true);
  await shell.go(() => { history.forward(); });
  expect(dock()).toBe(instance);
  expect([first().hidden, side('s1').hidden, side('s2').hidden]).toEqual([false, true, true]);
  for (const stop of stable) expect(stop()).toEqual([]);
});

it('selecting a new tab keeps the other group in front throughout the handoff', async () => {
  seed(split(group(['p0', 's1'], 's1'), group(['s2'])), ['s1', 's2'], undefined, 's1');
  await waitFor(() => { expect(dock()?.querySelector('[data-tab-panel-id="p0"]')).toBeTruthy(); });
  const stop = ['hidden', 'inert'].map(attr => watch(side('s2'), attr));
  fireEvent.keyDown(dock()!.querySelector('[data-tab-panel-id="s1"]')!, { key: 'ArrowLeft' });
  expect([first().hidden, side('s1').hidden, side('s2').hidden]).toEqual([false, true, false]);
  for (const changes of stop) expect(changes()).toEqual([]);
});

it('an unmeasured pair is side by side at its share and has no splitter', async () => {
  width = 0;
  seed({ type: 'branch', dir: 'row', sizes: [30, 70], children: [group(['p0']), group(['s1'])] }, ['s1']);
  await screen.findByRole('textbox', { name: 'a note' });
  expect(first().className).toContain('basis-(--split-basis)');
  expect(document.querySelector<HTMLElement>('[data-board-window-area]')?.style.getPropertyValue('--split-basis')).toBe('calc((100% - 8px) * 0.3)');
  expect(screen.queryByRole('separator', { name: '두 화면 너비 조절' })).toBeNull();
});

it('opening a pair shows both screens and the measured splitter at its width', async () => {
  seed(group(['p0']), []);
  await screen.findByRole('textbox', { name: 'a note' });
  await act(async () => { shell.main.setSide(address('b')); });
  expect((await screen.findByRole('separator', { name: '두 화면 너비 조절' })).getAttribute('aria-valuenow')).toBe('50');
  expect(screen.getByRole('textbox', { name: 'b note' })).toBeTruthy();
});

it('replacing the side of a pair goes straight to that set’s width', async () => {
  seed({ type: 'branch', dir: 'row', sizes: [30, 70], children: [group(['p0']), group(['s1'])] }, ['s1'], [
    { type: 'branch', dir: 'row', sizes: [60, 40], children: [group(['p0']), group(['s2'])] },
  ]);
  const before = await screen.findByRole('separator', { name: '두 화면 너비 조절' });
  const stop = watch(before, 'aria-valuenow');
  expect(before.getAttribute('aria-valuenow')).toBe('30');
  await act(async () => { pushSides([{ id: 's2', screen: address('c') }]); });
  expect(screen.getByRole('separator', { name: '두 화면 너비 조절' }).getAttribute('aria-valuenow')).toBe('60');
  expect(stop()).toEqual(['30']);
});

it('switching to a dock with the same side ids resets maximize to the new tab’s places', async () => {
  seed(split(group(['p0']), group(['s1']), group(['s2'])), ['s1', 's2']);
  await waitFor(() => { expect(side('s1').querySelector('[data-pane-maximize]')).toBeTruthy(); });
  const before = dock();
  fireEvent.click(side('s1').querySelector('[data-pane-maximize]')!);
  const sides = shell.main.sides;
  await act(async () => { shell.main.open('other', '/mars/a?v=1', { side: sides }); });
  expect(shell.main.tab).toBe('other');
  expect(dock()).not.toBe(before);
  expect([first().hidden, side('s1').hidden, side('s2').hidden]).toEqual([false, false, false]);
});

it('skipping back from four panes restores a pair whose side was absent', async () => {
  seed({ type: 'branch', dir: 'row', sizes: [30, 70], children: [group(['p0']), group(['saved'])] }, ['saved']);
  await screen.findByRole('separator', { name: '두 화면 너비 조절' });
  const middle = [{ id: 's1', screen: address('b') }, { id: 's2', screen: address('c') }];
  await act(async () => { pushSides(middle); });
  await act(async () => { pushSides([...middle, { id: 's3', screen: address('b-detail') }]); });
  expect(dock()?.querySelectorAll('[data-tab-panel-id]')).toHaveLength(4);
  expect(side('saved')).toBeNull();
  const stop = watch(first(), 'hidden');
  await shell.go(() => { history.go(-2); });
  expect(side('saved').hidden).toBe(false);
  expect(screen.getByRole('separator', { name: '두 화면 너비 조절' }).getAttribute('aria-valuenow')).toBe('30');
  expect(stop()).toEqual([]);
});

it('a returning plain pair starts at its share when the area widened while docked', async () => {
  width = 500;
  seed({ type: 'branch', dir: 'row', sizes: [30, 70], children: [group(['p0']), group(['s1'])] }, ['s1']);
  await screen.findByRole('textbox', { name: 'a note' });
  expect(first().className).toContain('min-h-(--stacked-min-height)');
  await act(async () => { addThird(); });
  await waitFor(() => { expect(dock()).toBeTruthy(); });
  resize(1208);
  const stop = watch(first(), 'class');
  await act(async () => { shell.main.closeSide('s2'); });
  expect(screen.getByRole('separator', { name: '두 화면 너비 조절' }).getAttribute('aria-valuenow')).toBe('30');
  expect(stop().some(value => value?.includes('min-h-(--stacked-min-height)'))).toBe(false);
});


const storedLayout = () => {
  const { board } = JSON.parse(sessionStorage.getItem(`platform:tabs:${window.location.origin}/ ${shell.session.user.id}`)!) as { board: { sheets: Sheet[] } };
  const { tree, arrangements, gridMemory } = board.sheets.find(sheet => sheet.id === shell.main.tab)!;
  return { tree, arrangements, gridMemory };
};
const pointer = (element: HTMLElement | Document, type: string, clientX: number) => {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX });
  fireEvent(element, Object.assign(event, { pointerId: 7 }));
};

it.each(['pointer', 'keyboard'])('a kept pair ignores a new %s resize and preserves focus and all stored arrangements', async method => {
  const pair = { ...split(group(['p0']), group(['s1'])), sizes: [40, 60] } as LayoutNode;
  seed(pair, ['s1'], [split(group(['p0']), group(['saved']))]);
  const grip = await screen.findByRole('separator', { name: '두 화면 너비 조절' });
  await shell.settle();
  probe.holdList = true;
  await act(async () => { addThird(); });
  await shell.settle();
  const before = storedLayout();
  expect(before.arrangements).toContainEqual(pair);
  expect(side('s2')).toHaveAttribute('hidden');
  act(() => { grip.focus(); });
  if (method === 'pointer') {
    grip.setPointerCapture = () => {};
    grip.hasPointerCapture = () => false;
    pointer(grip, 'pointerdown', 488);
    pointer(grip, 'pointermove', 548);
    pointer(grip, 'pointerup', 548);
  } else {
    fireEvent.keyDown(grip, { key: 'ArrowRight' });
  }
  await shell.settle();
  expect(storedLayout()).toEqual(before);
  expect(document.activeElement).toBe(grip);
});

const dockTab = (id: string) => dock()!.querySelector<HTMLElement>(`[data-tab-panel-id="${id}"]`)!;
function dropOnFirstGroup() {
  const body = dockTab('p0').closest('[data-dock-group]')!.querySelector('.dv-content-container')!;
  vi.spyOn(body, 'getBoundingClientRect').mockReturnValue(new DOMRect(40, 80, 450, 600));
  const event = new MouseEvent('drop', { bubbles: true, cancelable: true, clientX: 265, clientY: 380 });
  fireEvent(body, event);
  expect(event.defaultPrevented).toBe(true);
}

it.each(['pick tab', 'drag tab', 'drag group handle', 'drag resize handle', 'arrow on resize handle', 'Delete'])(
  'a kept dock preserves all stored arrangements on %s', async gesture => {
    const oldTree = split(group(['p0', 's1']), group(['s2', 's3']));
    seed(oldTree, ['s1', 's2', 's3'], [split(group(['p0']), group(['saved']))]);
    await waitFor(() => { expect(dockTab('s3')).toBeTruthy(); });
    await shell.settle();
    probe.holdList = true;
    await act(async () => { pushSides(shell.main.sides.filter(({ id }) => id !== 's3')); });
    await shell.settle();
    const before = storedLayout();
    expect(before.arrangements).toContainEqual(oldTree);
    expect(side('s3')).toBeNull();
    const handle = dock()!.querySelector<HTMLElement>('[data-dock-separator]')!;
    const gone = dockTab('s3');
    if (gesture === 'pick tab') await userEvent.click(dockTab('s1'));
    else if (gesture === 'drag tab' || gesture === 'drag group handle') {
      fireEvent.dragStart(gesture === 'drag tab' ? dockTab('s2') : dockTab('s2').closest('[data-dock-group]')!.querySelector('.dv-void-container')!);
      dropOnFirstGroup();
    }
    else if (gesture === 'drag resize handle') {
      pointer(handle, 'pointerdown', 604);
      pointer(document, 'pointermove', 664);
      pointer(document, 'pointerup', 664);
    } else if (gesture === 'arrow on resize handle') fireEvent.keyDown(handle, { key: 'ArrowRight' });
    else {
      act(() => { gone.focus(); });
      fireEvent.keyDown(gone, { key: 'Delete' });
      expect(document.activeElement).toBe(gone);
    }
    await shell.settle();
    expect(storedLayout()).toEqual(before);
    expect(shell.main.sides.map(({ id }) => id)).toEqual(['s1', 's2']);
    probe.holdList = false;
    await act(async () => { probe.releaseList?.(); });
    await waitFor(() => { expect(dockTab('s3')).toBeNull(); });
    const live = storedLayout();
    await userEvent.click(dockTab('s1'));
    await waitFor(() => { expect(storedLayout().tree).not.toEqual(live.tree); });
  },
);


it.each(['pair', 'dock sash', 'dock tab'])('a %s drag begun before the step writes to its own set', async grip => {
  const ids = grip === 'pair' ? ['s1'] : ['s1', 's2'];
  const previous = grip === 'pair' ? split(group(['p0']), group(['s1'])) : split(group(['p0', 's1']), group(['s2']));
  seed(previous, ids);
  await shell.settle();
  const handle = grip === 'pair' ? await screen.findByRole('separator', { name: '두 화면 너비 조절' })
    : dock()!.querySelector<HTMLElement>('[data-dock-separator]')!;
  if (grip === 'dock tab') fireEvent.dragStart(dockTab('s2'));
  else {
    handle.setPointerCapture = () => {};
    handle.hasPointerCapture = () => false;
    pointer(handle, 'pointerdown', 604);
  }

  probe.holdList = true;
  await act(async () => { pushSides([...shell.main.sides, { id: 'new', screen: address('b-detail') }]); });
  await shell.settle();
  const before = storedLayout();
  expect(before.arrangements).toContainEqual(previous);
  if (grip === 'dock tab') dropOnFirstGroup();
  else {
    const target = grip === 'pair' ? handle : document;
    pointer(target, 'pointermove', 664);
    pointer(target, 'pointerup', 664);
  }
  await shell.settle();
  expect(storedLayout().tree).toEqual(before.tree);
  expect(storedLayout().arrangements).not.toContainEqual(previous);
});

it.each([false, true])('keeps the addressed cards of a drawn dock beside its render failure and replaces them on retry (removed maximized group: %s)', async maximized => {
  seed(split(group(['p0']), group(['s1']), group(['s2'])), ['s1', 's2']);
  await waitFor(() => { expect(side('s2')).toBeVisible(); });
  if (maximized) fireEvent.click(side('s2').querySelector('[data-pane-maximize]')!);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  probe.breakDock = true;
  await act(async () => { pushSides([shell.main.sides[0], { id: 'new', screen: address('b-detail') }]); });
  const retry = await screen.findByRole('button', { name: '다시 시도' });
  expect(first().hidden).toBe(maximized);
  expect(side('s1').hidden).toBe(maximized);
  expect(side('s2')).toBeNull();
  expect(side('new')).not.toBeVisible();
  probe.breakDock = false;
  await userEvent.click(retry);
  await waitFor(() => { expect(side('new')).toBeVisible(); });
});

import { Profiler, useContext, type ContextType } from 'react';
import { PlatformPageOneLineHead } from '@ap/components';
import { testSavedView } from '@ap/kernel/testing';
import { OpenApprovalReview } from '../../saved-view/approvalReview';
import { REVIEW_PARTS } from '../../saved-view/reviewParts';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { LayoutNode, Sheet } from '../../board/boardModel';
import * as shell from '../../tabs/__tests__/test-support';
import { tabDockModule } from '../usePanes';
import type { PanePlaces } from '../../tabs/menuPick';

const probe = vi.hoisted(() => ({ shellCommits: 0, reports: [] as PanePlaces[], holdList: false, breakDock: false, breakForPane: null as string | null, releaseList: undefined as (() => void) | undefined, strip: null as { stacked: boolean; inFront: readonly string[] } | null }));
vi.mock('../usePanes', async importOriginal => {
  const actual = await importOriginal<typeof import('../usePanes')>();
  const { useLayoutEffect } = await import('react');
  return { ...actual, usePanes: (...args: Parameters<typeof actual.usePanes>) => {
    const panes = actual.usePanes(...args);
    useLayoutEffect(() => { probe.shellCommits += 1; });
    return panes;
  } };
});
vi.mock('../../tabs/WindowTabs', async importOriginal => {
  const actual = await importOriginal<typeof import('../../tabs/WindowTabs')>();
  const React = await import('react');
  return { ...actual, LiveTabs: function HeldList(props: Parameters<typeof actual.LiveTabs>[0]) {
    const tell = props.onArranged;
    const onArranged = React.useCallback((next: Parameters<typeof tell>[0]) => {
      if (probe.holdList) probe.releaseList = () => { tell(next); };
      else tell(next);
    }, [tell]);
    React.useLayoutEffect(() => {
      probe.strip = { stacked: props.stacked, inFront: props.inFront };
      return () => { probe.strip = null; };
    });
    return <actual.LiveTabs {...props} onArranged={onArranged} />;
  } };
});
vi.mock('../TabDock', async importOriginal => {
  const actual = await importOriginal<typeof import('../TabDock')>();
  const React = await import('react');
  return { ...actual, TabDock: function ObservedDock(props: Parameters<typeof actual.TabDock>[0]) {
    React.useLayoutEffect(() => {
      if (!props.hidden) probe.reports.push(props.drawing.layout.places);
    }, [props.drawing, props.hidden]);
    if (probe.breakDock || (probe.breakForPane !== null && props.drawing.ids.includes(probe.breakForPane))) {
      throw new Error('fixture dock render failed');
    }
    return <actual.TabDock {...props} />;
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
  probe.breakForPane = null;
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

function seed(tree: LayoutNode, ids: string[], arrangements?: LayoutNode[], selectedPaneId = 'p0', secondTab = false) {
  const panes = ['p0', ...ids].map((id, index) => ({ id, screen: address(['a', 'b', 'c', 'b-detail'][index]), previous: null }));
  const sheet: Sheet = { id: 'tab', name: '', panes, selectedPaneId, tree, arrangements };
  const origin = `${window.location.origin}/`;
  sessionStorage.setItem(`platform:tabs:${origin} ${shell.session.user.id}`, JSON.stringify({
    v: 1, board: { v: 2, activeSheetId: sheet.id, sheets: secondTab ? [sheet, { ...sheet, id: 'other' }] : [sheet] }, closed: [],
  }));
  window.history.replaceState({
    apIdx: 0,
    apTab: { v: 1, owner: JSON.stringify([origin, shell.session.user.id]), tab: sheet.id, side: panes.slice(1).map(pane => ({ id: pane.id, ...pane.screen })) },
  }, '', '/mars/a?v=1');
  return commits ? render(<Profiler id="shell" onRender={recordDrawing}>{shell.app()}</Profiler>) : shell.mount();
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
  return async (href?: string) => {
    const view = testSavedView({ id: 'v1', kind: 'menu-view', menuId: 'a', page: [], chartOptions: {}, layout: null, panels: [], context: {} } as never) as never;
    act(() => {
      open!({
        proposal: href ? { view, href } : { view, reason: '검토' }, requester: 'u9', origin: { visit: shell.host.visit, entry: shell.host.appliedUrl },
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

const MAIN_CARD_ID = 'platform-main';
const FIRST_TAB_ID = 'p0';
const SIDE_CARD_ID = 'platform-side-s1';
const ADDED_TAB_ID = 's3';

function recordDrawing() {
  const root = dock();
  const groups = [...root?.querySelectorAll<HTMLElement>('[data-dock-group]') ?? []];
  const cards = [...document.querySelectorAll<HTMLElement>('#platform-main, [data-side-screen]')].map(card => ({
    id: card.id,
    hidden: Boolean(card.hidden) || !!card.querySelector(':scope > *[hidden]:not([data-side-scroll])') && card.id === MAIN_CARD_ID,
    place: card.className,
    inert: card.inert || card.hasAttribute('inert'),
    working: card.getAttribute('data-working'),
    label: card.getAttribute('aria-label'),
    corner: !!card.querySelector('[data-pane-maximize]'),
    oneLine: card.querySelector('[data-test-one-line]')?.getAttribute('data-test-one-line'),
    box: ['left', 'top', 'width', 'height'].map(edge => card.style.getPropertyValue(`--pane-${edge}`)),
    mounted: !!card.querySelector('input'),
  }));
  const area = document.querySelector<HTMLElement>('[data-board-window-area]');
  commits?.push({
    floor: !!area?.classList.contains('bg-surface-pane-floor'),
    stack: !!area?.classList.contains('flex-col'),
    basis: area?.style.getPropertyValue('--split-basis'),
    splitter: !!area?.querySelector('[role="separator"][aria-controls="platform-main"]'),
    notice: !!document.querySelector('[data-shell-boundary]'),
    loading: !!area?.querySelector('[data-pane-loading]'),
    strip: probe.strip,
    focus: document.activeElement?.closest('#platform-main, [data-side-screen]')?.id,
    dockHidden: root ? Boolean(root.hidden) : undefined,
    groups: groups.map(element => ({
      element,
      hidden: Boolean(element.hidden),
      tabs: [...element.querySelectorAll<HTMLElement>('[role="tab"]')].map(tab => ({
        id: tab.getAttribute('aria-controls') ?? undefined, pane: tab.dataset.tabPanelId, active: tab.getAttribute('aria-selected') === 'true',
      })),
    })),
    handles: [...root?.querySelectorAll<HTMLElement>('[data-dock-separator]') ?? []].map(handle => handle.getAttribute('aria-controls')),
    cards,
  });
}
type Commit = {
  floor: boolean;
  stack: boolean;
  basis: string | undefined;
  splitter: boolean;
  notice: boolean;
  loading: boolean;
  strip: typeof probe.strip;
  focus: string | undefined;
  dockHidden: boolean | undefined;
  groups: { element: HTMLElement; hidden: boolean; tabs: { id?: string; pane?: string; active: boolean }[] }[];
  handles: (string | null)[];
  cards: { id: string; hidden: boolean; place: string; box: string[]; mounted: boolean; inert: boolean; working: string | null; label: string | null; corner: boolean; oneLine: string | null | undefined }[];
};
let commits: Commit[] | undefined;
afterEach(() => { commits = undefined; });

function countDrawingChanges(log: Commit[]) {
  let previous = '';
  return log.filter(({ dockHidden, groups, handles, cards }) => {
    const picture = JSON.stringify([dockHidden, groups.map(({ hidden, tabs }) => [hidden, tabs.map(({ id, active }) => [id, active])]), handles,
      cards.map(({ id, hidden, place }) => [id, hidden, place])]);
    const changed = picture !== previous;
    previous = picture;
    return changed;
  }).length;
}

function expectMatchingDrawing(log: Commit[], keep: string[] = []) {
  expect(log.length).toBeGreaterThan(0);
  for (const { dockHidden, groups, cards } of log) {
    if (dockHidden === undefined) continue;
    const visible = cards.filter(card => !card.hidden);
    const active = groups.filter(group => !group.hidden).flatMap(group => group.tabs
      .filter(tab => tab.active && cards.some(card => card.id === tab.id)).map(tab => ({ id: tab.id, lone: group.tabs.length === 1 })));
    expect(visible.map(card => card.id).sort()).toEqual(dockHidden ? [] : active.map(tab => tab.id).sort());
    for (const card of visible) {
      expect(card.place.includes('rounded-t-none')).toBe(!active.find(tab => tab.id === card.id)?.lone);
      expect(card.box.every(Boolean)).toBe(true);
    }
    if (!dockHidden) for (const id of keep) expect(visible.some(card => card.id === id)).toBe(true);
  }
}

function expectConcealed(commit: Commit) {
  expect(commit.floor).toBe(false);
  expect(commit.stack).toBe(false);
  expect(commit.basis).toBe('');
  expect(commit.splitter).toBe(false);
  expect(commit.dockHidden).not.toBe(false);
  for (const card of commit.cards) {
    if (card.id !== MAIN_CARD_ID) {
      expect(card.hidden).toBe(true);
      expect(card.inert).toBe(true);
    } else if (!commit.loading) expect(card.hidden).toBe(true);
    expect(card.place).not.toContain('border-border-pane');
    expect(card.box.every(value => !value)).toBe(true);
    expect(card.working).toBeNull();
    expect(card.corner).toBe(false);
  }
  expect(commit.cards.find(card => card.id === MAIN_CARD_ID)?.label).toBeNull();
  if (commit.strip) expect(commit.strip).toEqual({ stacked: false, inFront: [] });
}

it.each([12, 13, 15, 19, 21, 24, 29, 42])('row %i draws dock chrome and cards together in each Shell commit', async row => {
  commits = [];
  const three = split(group(['p0', 's1']), group(['s2']));
  const four = split(group(['p0', 's1']), group(['s2', 's3'], 's3'));
  const pair = group(['p0', 's1']);
  if (row === 21) {
    seed({ type: 'branch', dir: 'column', sizes: [50, 50], children: [group(['p0']), group(['s1'])] }, ['s1']);
    await screen.findByRole('textbox', { name: 'a note' });
    await act(async () => { addThird(); });
    fireEvent.click(first().querySelector('[data-pane-maximize]')!);
  } else if (row === 42) {
    seed(pair, ['s1']);
    await screen.findByRole('textbox', { name: 'a note' });
    await act(async () => { pushSides([{ id: 's2', screen: address('c') }, { id: 's3', screen: address('b-detail') }]); });
    await act(async () => { pushSides([...shell.main.sides, { id: 's4', screen: address('b') }]); });
  } else {
    seed(row === 13 ? four : three, row === 13 ? ['s1', 's2', 's3'] : ['s1', 's2'], [pair],
      row === 13 ? 's3' : FIRST_TAB_ID);
    await screen.findByRole('textbox', { name: 'a note' });
  }
  await shell.settle();
  commits.length = 0;
  probe.shellCommits = 0;
  if (row === 29) await userEvent.click(dockTab('s1'));
  else if (row === 13) await act(async () => { shell.main.closeSide('s3'); });
  else if (row === 19) await act(async () => { pushSides([shell.main.sides[0], { id: 's3', screen: address('b-detail') }]); });
  else if (row === 15) await act(async () => { pushSides(shell.main.sides.slice(0, 1)); });
  else if (row === 21) await shell.go(() => history.back());
  else if (row === 42) await shell.go(() => history.go(-2));
  else if (row === 24) {
    await act(async () => { pushSides([...shell.main.sides, { id: 's3', screen: address('b-detail') }]); });
    await shell.go(() => history.back());
    commits.length = 0;
    await shell.go(() => history.forward());
  } else await act(async () => { pushSides([...shell.main.sides, { id: 's3', screen: address('b-detail') }]); });
  if (row === 12) console.info(`dock-to-dock Shell commits: ${probe.shellCommits}. Drawing changes: ${countDrawingChanges(commits)}`);
  expectMatchingDrawing(commits, row === 29 ? ['platform-side-s2'] : [MAIN_CARD_ID]);
});

it.each([[500, 500, false], [500, 1208, false], [1208, 500, false], [1208, 1208, true]] as const)(
  'review keeps one drawing from %i to %i (maximized %s)', async (before, after, maximize) => {
    commits = [];
    const review = reviewer();
    width = before;
    seed(split(group(['p0']), group(['s1']), group(['s2'])), ['s1', 's2']);
    await screen.findByRole('textbox', { name: 'a note' });
    if (maximize) fireEvent.click(first().querySelector('[data-pane-maximize]')!);
    const original = [...dock()!.querySelectorAll('[data-dock-group]')];
    const expectOriginalGroups = ({ groups }: Commit) => {
      expect(groups).toHaveLength(original.length);
      for (const [index, group] of groups.entries()) expect(group.element).toBe(original[index]);
    };
    commits.length = 0;
    const close = await review();
    for (const commit of commits) {
      expectOriginalGroups(commit);
      expectConcealed(commit);
    }
    deferObserver = true;
    resize(0);
    width = after;
    fireEvent.click(close);
    await shell.settle();
    expectMatchingDrawing(commits);
    const exposed = commits.filter(commit => commit.dockHidden === false);
    expect(exposed.length).toBeGreaterThan(0);
    for (const commit of commits) {
      if (commit.dockHidden) expectConcealed(commit);
      else {
        expect(commit.groups).toHaveLength(after === 500 ? 1 : 3);
        expect(commit.floor).toBe(true);
        expect(commit.splitter).toBe(false);
        expect(commit.handles).toHaveLength(after === 500 || maximize ? 0 : 2);
        expect(commit.strip?.inFront).toEqual(commit.cards.filter(card => !card.hidden).map(card => card.id === MAIN_CARD_ID ? '' : card.id.slice('platform-side-'.length)));
      }
    }
    if (before === after) {
      for (const commit of commits) expectOriginalGroups(commit);
    }
    expect(side('s1').hidden).toBe(after === 500 || maximize);
  },
);

it.each([true, false])('first narrow drawing uses the measured side (dock %s)', async isDock => {
  commits = [];
  width = 500;
  const ids = isDock ? ['s1', 's2'] : ['s1'];
  seed(isDock ? split(group(['p0']), group(['s1']), group(['s2'])) : split(group(['p0']), group(['s1'])), ids);
  await screen.findByRole('textbox', { name: 'a note' });
  expectMatchingDrawing(commits);
  for (const commit of commits) {
    if (isDock) expect(commit.cards.filter(card => card.id !== MAIN_CARD_ID && card.mounted)).toEqual([]);
    else for (const card of commit.cards.filter(card => card.id === SIDE_CARD_ID && !card.hidden)) expect(card.place).toContain('--stacked-min-height');
  }
});

it('reads the width of the pair after the sidebar folds', async () => {
  commits = [];
  width = 600;
  seed(group(['p0']), []);
  await screen.findByRole('textbox', { name: 'a note' });
  const expanded = !!document.getElementById('platform-nav');
  expect(expanded).toBe(true);
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 0, document.getElementById('platform-nav') ? 600 : 840, 700));
  deferObserver = true;
  commits.length = 0;
  await act(async () => { pushSides([{ id: 's1', screen: address('b') }]); });
  expect(document.getElementById('platform-nav')).toBeNull();
  const visibleSides = commits.flatMap(commit => commit.cards.filter(card => card.id === SIDE_CARD_ID && !card.hidden));
  expect(visibleSides.length).toBeGreaterThan(0);
  for (const card of visibleSides) expect(card.place).not.toContain('--stacked-min-height');
});

it('records Shell commits on a warm switch between dock tabs', async () => {
  commits = [];
  seed(split(group(['p0']), group(['s1']), group(['s2'])), ['s1', 's2'], undefined, FIRST_TAB_ID, true);
  await screen.findByRole('textbox', { name: 'a note' });
  await shell.settle();
  const before = commits.at(-1);
  commits.length = 0;
  probe.shellCommits = 0;
  await act(async () => { shell.main.open('other', '/mars/a?v=1', { side: shell.main.sides }); });
  await shell.settle();
  expect(shell.main.tab).toBe('other');
  expect(dock()).not.toBeNull();
  console.info(`tab switch Shell commits: ${probe.shellCommits}. Drawing changes: ${countDrawingChanges(before ? [before, ...commits] : commits) - (before ? 1 : 0)}`);
  expectMatchingDrawing(commits);
});

it('uses the new frame box before exposing a new dock set', async () => {
  commits = [];
  seed(split(group(['p0']), group(['s1']), group(['s2'])), ['s1', 's2']);
  await screen.findByRole('textbox', { name: 'a note' });
  await shell.settle();
  width = 500;
  deferObserver = true;
  commits.length = 0;
  await act(async () => { pushSides([...shell.main.sides, { id: 's3', screen: address('b-detail') }]); });
  const withNewTab = commits.filter(commit => commit.groups.some(group => group.tabs.some(tab => tab.pane === ADDED_TAB_ID)));
  expect(withNewTab.length).toBeGreaterThan(0);
  for (const { groups } of withNewTab) expect(groups).toHaveLength(1);
  expectMatchingDrawing(commits, [MAIN_CARD_ID]);
});

it('provides the first card boxes before the dock can measure them', async () => {
  commits = [];
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    return this.closest('[data-pane-dock]') ? new DOMRect(0, 0, 0, 0) : new DOMRect(0, 0, width, 700);
  });
  seed(split(group(['p0', 's1']), group(['s2'])), ['s1', 's2']);
  await screen.findByRole('textbox', { name: 'a note' });
  expectMatchingDrawing(commits);
});

it('restores the previous drawing when only the incoming dock throws', async () => {
  seed(split(group(['p0']), group(['s1']), group(['s2'])), ['s1', 's2']);
  await waitFor(() => { expect(side('s2').querySelector('[data-pane-maximize]')).toBeTruthy(); });
  fireEvent.click(side('s2').querySelector('[data-pane-maximize]')!);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  probe.breakForPane = 'new';
  await act(async () => { pushSides([shell.main.sides[0], { id: 'new', screen: address('b-detail') }]); });
  const retry = await screen.findByRole('button', { name: '다시 시도' });
  expect([first().hidden, side('s1').hidden, side('new').hidden]).toEqual([true, true, true]);
  expect(side('s2')).toBeNull();
  probe.breakForPane = null;
  await userEvent.click(retry);
  await waitFor(() => { expect(side('new')).toBeVisible(); });
});

it.each([[1208, 1208], [1208, 500], [500, 1208]])(
  'keeps pair chrome with its cards through review from %i to %i', async (before, after) => {
    commits = [];
    const review = reviewer();
    const drawReview = shell.inPage.draw;
    function HeadProbe() {
      return <span data-test-one-line={useContext(PlatformPageOneLineHead)} />;
    }
    shell.inPage.draw = name => <>{drawReview?.(name)}<HeadProbe /></>;
    width = before;
    seed(split(group(['p0']), group(['s1'])), ['s1']);
    await waitFor(() => { expect(side('s1')).toBeVisible(); });
    commits.length = 0;
    await waitFor(() => { expect(probe.strip?.inFront).toEqual(['', 's1']); });
    if (before === 1208) await screen.findByRole('separator', { name: '두 화면 너비 조절' });
    const mainNote = screen.getByRole<HTMLInputElement>('textbox', { name: 'a note' });
    const sideNote = await screen.findByRole<HTMLInputElement>('textbox', { name: 'b note' });
    fireEvent.change(mainNote, { target: { value: 'first draft' } });
    fireEvent.change(sideNote, { target: { value: 'side draft' } });
    const ports = [first(), side('s1').querySelector<HTMLElement>('[data-side-scroll]')!];
    const offsets = [90, 65];
    ports.forEach((port, index) => { port.scrollTop = offsets[index]; fireEvent.scroll(port); });
    commits.length = 0;
    const close = await review();
    // Simulate the browser clamping the scrollports when their contents are hidden.
    ports.forEach(port => { port.scrollTop = 0; fireEvent.scroll(port); });
    resize(after);
    fireEvent.click(close);
    await shell.settle();
    expect(commits.some(commit => commit.floor)).toBe(true);
    expect(commits.some(commit => !commit.floor)).toBe(true);
    for (const commit of commits) {
      const visible = commit.cards.every(card => !card.hidden);
      if (!visible) expectConcealed(commit);
      expect(commit.floor).toBe(visible);
      expect(Boolean(commit.basis)).toBe(visible);
      expect(commit.stack).toBe(visible && after === 500);
      expect(commit.splitter).toBe(visible && after === 1208);
      expect(commit.loading).toBe(false);
      if (visible) expect(commit.strip).toEqual({ stacked: after === 500, inFront: ['', 's1'] });
      for (const card of commit.cards) {
        expect(card.place.includes('border-border-pane')).toBe(visible);
        expect(card.oneLine).toBe(String(visible));
      }
    }
    expect(ports.map(port => port.scrollTop)).toEqual(offsets);
    expect(mainNote).toHaveValue('first draft');
    expect(sideNote).toHaveValue('side draft');
    await act(async () => { addThird(); });
    await waitFor(() => { expect(dock()).toBeTruthy(); });
    expect(ports.map(port => port.scrollTop)).toEqual(offsets);
  },
);

it.each([false, true])('leaves a cold dock failure behind on Back, then opens a dock (%s)', async nextDock => {
  commits = [];
  vi.spyOn(console, 'error').mockImplementation(() => {});
  probe.breakDock = true;
  // The ordering of these entries is what a reload of a dock opened from one screen sees.
  const replace = history.replaceState.bind(history);
  const replaceState = vi.spyOn(history, 'replaceState').mockImplementationOnce((state, unused, url) => {
    replace({ ...state, apTab: { ...state.apTab, side: [] } }, unused, url);
    history.pushState({ ...state, apIdx: 1 }, unused, url);
  });
  seed(split(group(['p0', 's1']), group(['s2'])), ['s1', 's2']);
  replaceState.mockRestore();
  await screen.findByRole('button', { name: '다시 시도' });
  commits.length = 0;
  await shell.go(() => history.back());
  expect(first()).toBeVisible();
  expect(side('s1')).toBeNull();
  probe.breakDock = false;
  await act(async () => {
    pushSides([{ id: 'new', screen: address('b') }, ...(nextDock ? [{ id: 's2', screen: address('c') }] : [])]);
    shell.main.sideFocus.ask('new');
  });
  expect(commits.every(commit => !commit.notice)).toBe(true);
  for (const commit of commits) {
    if (commit.focus === 'platform-side-new') expect(commit.cards.find(card => card.id === commit.focus)?.hidden).toBe(false);
  }
  expectMatchingDrawing(commits);
  expect(side('new')).toBeVisible();
  expect(document.activeElement).toBe(side('new'));
  expect(shell.main.focusRequest).toBeNull();
});

it('shows a loading cover until a cold dock download fails, then shows its retry beside one screen', async () => {
  commits = [];
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const status = vi.spyOn(tabDockModule, 'status').mockReturnValue({ status: 'loading' });
  const view = seed(split(group(['p0']), group(['s1']), group(['s2'])), ['s1', 's2']);
  await waitFor(() => { expect(first().querySelector('[inert] input')).toBeTruthy(); });
  expect(commits.some(commit => commit.cards.find(card => card.id === MAIN_CARD_ID)?.mounted)).toBe(true);
  expect(commits.length).toBeGreaterThan(0);
  for (const commit of commits) {
    expectConcealed(commit);
    expect(commit.loading).toBe(true);
    expect(commit.notice).toBe(false);
  }
  commits.length = 0;
  status.mockReturnValue({ status: 'failed', error: new Error('fixture dock download failed') });
  view.rerender(<Profiler id="shell" onRender={recordDrawing}>{shell.app()}</Profiler>);
  await screen.findByRole('button', { name: '다시 시도' });
  for (const commit of commits) {
    expect(commit.loading).toBe(false);
    expect(commit.dockHidden).toBeUndefined();
    expect(commit.floor).toBe(false);
    expect(commit.cards.filter(card => !card.hidden).map(card => card.id)).toEqual([MAIN_CARD_ID]);
    if (commit.strip) expect(commit.strip.inFront).toEqual(['']);
  }
});

it('retires a failed dock on Back under review and draws it again on Forward', async () => {
  commits = [];
  const review = reviewer();
  seed(group(['p0']), []);
  await screen.findByRole('textbox', { name: 'a note' });
  await act(async () => { pushSides([{ id: 's1', screen: address('b') }, { id: 's2', screen: address('c') }]); });
  await waitFor(() => { expect(dock()).toBeVisible(); });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  probe.breakDock = true;
  resize(1100);
  await screen.findByRole('button', { name: '다시 시도' });
  const close = await review();
  await shell.go(() => history.back());
  expect(shell.main.sides).toHaveLength(0);
  const afterBack = commits.length;
  probe.breakDock = false;
  await shell.go(() => history.forward());
  expect(shell.main.sides).toHaveLength(2);
  expect(close).toBeVisible();
  fireEvent.click(close);
  await shell.settle();
  const returned = commits.slice(afterBack);
  expect(returned.every(commit => !commit.notice)).toBe(true);
  const exposed = returned.filter(commit => commit.floor);
  expect(exposed.length).toBeGreaterThan(0);
  for (const commit of exposed) {
    expect(commit.dockHidden).toBe(false);
    expect(commit.groups.flatMap(group => group.tabs.map(tab => tab.pane))).toEqual(['p0', 's1', 's2']);
    expect(commit.handles).toHaveLength(2);
  }
  fireEvent.click(first().querySelector('[data-pane-maximize]')!);
  expect(side('s1')).not.toBeVisible();
});

it('reserves a real page head corner only for a side close or dock maximize', async () => {
  const review = reviewer();
  seed(group(['p0']), []);
  await screen.findByRole('textbox', { name: 'a note' });
  expect.soft(first().querySelector('[data-page-head-corner]')).toBeNull();

  await act(async () => { pushSides([{ id: 's1', screen: address('b') }]); });
  await screen.findByRole('textbox', { name: 'b note' });
  expect.soft(first().querySelector('[data-page-head-corner]')).toBeNull();
  expect.soft(side('s1').querySelector('[data-page-head-corner]')).toHaveClass('w-9');

  const close = await review('/mars/a?v=1');
  const copy = within(first()).getByRole('region', { name: /검토/ });
  await within(copy).findByRole('textbox');
  expect.soft(copy.querySelector('[data-page-head-corner]')).toBeNull();
  expect.soft(side('s1').querySelector('[data-page-head-corner]')).toHaveClass('w-9');
  fireEvent.click(close);
  await act(async () => { addThird(); });
  await waitFor(() => {
    for (const card of [first(), side('s1')]) {
      expect(card.querySelector('[data-page-head-corner] [data-pane-maximize]')).toBeTruthy();
    }
  });
  resize(500);
  expect.soft(first().querySelector('[data-page-head-corner]')).toBeNull();
  expect.soft(side('s1').querySelector('[data-page-head-corner]')).toHaveClass('w-9');
});

it('keeps the pair, its draft, focus and pending request after a failed dock and a failed Retry', async () => {
  commits = [];
  seed({ ...split(group(['p0']), group(['s1'])), sizes: [30, 70] } as LayoutNode, ['s1']);
  const note = await screen.findByRole('textbox', { name: 'b note' });
  fireEvent.change(note, { target: { value: 'draft' } });
  act(() => { note.focus(); });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  probe.breakForPane = 's2';
  await act(async () => {
    addThird();
    shell.main.sideFocus.ask('s2');
  });
  const expectRollback = () => {
    expect(first()).toBeVisible();
    expect(side('s1')).toBeVisible();
    expect(side('s2')).not.toBeVisible();
    expect(dock()).toBeNull();
    expect(screen.getByRole('separator', { name: '두 화면 너비 조절' })).toHaveAttribute('aria-valuenow', '30');
    expect(note).toHaveValue('draft');
    expect(note).toHaveFocus();
    expect(shell.main.focusRequest?.pane).toBe('s2');
    expect(commits!.every(commit => commit.focus !== 'platform-side-s2')).toBe(true);
  };
  const retry = await screen.findByRole('button', { name: '다시 시도' });
  expectRollback();
  fireEvent.click(retry);
  expect(await screen.findByRole('button', { name: '다시 시도' })).not.toBe(retry);
  expectRollback();
  probe.breakForPane = null;
  fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
  await waitFor(() => { expect(side('s2')).toHaveFocus(); });
  expect(side('s2')).toBeVisible();
  expect(shell.main.focusRequest).toBeNull();
  expect(note).toHaveValue('draft');
});

it.each(['revision', 'tab'] as const)('starts a fresh attempt after a failed dock on %s change', async change => {
  commits = [];
  seed(split(group(['p0']), group(['s1']), group(['s2'])), ['s1', 's2'], undefined, 'p0', true);
  await waitFor(() => { expect(dock()).toBeVisible(); });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  probe.breakDock = true;
  resize(1100);
  await screen.findByRole('button', { name: '다시 시도' });
  probe.breakDock = false;
  commits.length = 0;
  if (change === 'revision') shell.publish();
  else {
    const from = history.state;
    const to = { ...from, apIdx: from.apIdx + 1, apTab: { ...from.apTab, tab: 'other' } };
    await act(async () => {
      history.pushState(to, '');
      window.dispatchEvent(new PopStateEvent('popstate', { state: to }));
    });
    expect(shell.main.tab).toBe('other');
    await waitFor(() => { expect(dock()).toBeVisible(); });
    await shell.go(() => history.back());
    expect(shell.main.tab).toBe('tab');
  }
  await waitFor(() => { expect(dock()).toBeVisible(); });
  expect(commits.every(commit => !commit.notice)).toBe(true);
  expectMatchingDrawing(commits);
});

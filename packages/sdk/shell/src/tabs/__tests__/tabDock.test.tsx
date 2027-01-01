import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Activity, useContext, useLayoutEffect, useState, type ContextType, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useUnsavedGuard } from '@ap/kernel';
import { useHostPlatform, useMainTab, type PaneScreen } from '@ap/kernel/host';
import { testSavedView } from '@ap/kernel/testing';
import type { LayoutNode, Sheet, TabLayoutDoc } from '../layout/model';
import { OpenApprovalReview } from '../../saved-view/approvalReview';
import { REVIEW_PARTS } from '../../saved-view/reviewParts';
import { app, beside, besideTwice, cards, click, eachTabsApp, go, host, inPage, main, mount, search, session, settle, start, title } from './test-support';

/** A tab of three screens and more on the assembled shell (#4523): each screen stays the element it is while the dock moves its place. */
eachTabsApp();

const dock = vi.hoisted(() => ({ props: undefined as undefined | import('@ap/components/dock').DockLayoutProps }));
vi.mock('@ap/components/dock', async importActual => {
  const actual = await importActual<typeof import('@ap/components/dock')>();
  return { ...actual, DockLayout: (props: import('@ap/components/dock').DockLayoutProps) => { dock.props = props; return <actual.DockLayout {...props} />; } };
});

const KEY = `platform:board:v2:${session.user.id}`;
const at = (menuId: string): PaneScreen => ({ menuId, params: {}, query: '?v=1&from=2026-09-25T00%3A00%3A00&to=2026-09-26T00%3A00%3A00' });
const group = (...panes: string[]): LayoutNode => ({ type: 'group', panes, active: panes[0] });
const row = (sizes: number[], ...children: LayoutNode[]): LayoutNode => ({ type: 'branch', dir: 'row', sizes, children });
const column = (sizes: number[], ...children: LayoutNode[]): LayoutNode => ({ type: 'branch', dir: 'column', sizes, children });
const layout = (menus: string[], tree: LayoutNode): Sheet => ({ id: 's1', name: '배치', panes: menus.map((id, i) => ({ id: `p${i}`, screen: at(id), previous: null })), selectedPaneId: 'p0', tree });
const LAYOUT_NAME = /^탭 배치 저장 및 열기/;

/** jsdom has no layout: everything that is watched is this wide. */
let width = 1200;
const observers = new Set<{ target: Element; tell: ResizeObserverCallback; observer: ResizeObserver }>();
beforeEach(() => {
  width = 1200;
  observers.clear();
  vi.stubGlobal('ResizeObserver', class {
    constructor(private readonly tell: ResizeObserverCallback) {}
    observe(target: Element) {
      const entry = { target, tell: this.tell, observer: this as unknown as ResizeObserver };
      observers.add(entry);
      this.tell([{ target, contentRect: { width, height: 700, top: 0, left: 0, right: width, bottom: 700, x: 0, y: 0 } } as ResizeObserverEntry], this as unknown as ResizeObserver);
    }
    unobserve(target: Element) { for (const one of observers) if (one.target === target && one.tell === this.tell) observers.delete(one); }
    disconnect() { for (const one of observers) if (one.tell === this.tell) observers.delete(one); }
  });
});
const notifyResize = (target: Element, w: number, h: number) => {
  for (const one of observers) if (one.target === target) one.tell([{ target, contentRect: { width: w, height: h, top: 0, left: 0, right: w, bottom: h, x: 0, y: 0 } } as ResizeObserverEntry], one.observer);
};

const pane = (id: string) => document.getElementById(id === '' ? 'platform-main' : `platform-side-${id}`)!;
const tabOf = (id: string) => document.querySelector<HTMLElement>(`[data-pane-dock] [data-tab-panel-id="${id}"]`)!;
const ready = (count: number) => waitFor(() => { expect(document.querySelectorAll('[data-pane-dock] [data-tab-panel-id]')).toHaveLength(count); });
/** Opens the stored layout from «탭 배치», beside the tab of `a`. */
async function openLayout(saved: Sheet) {
  localStorage.setItem(KEY, JSON.stringify({ v: saved.panes.length > 4 ? 3 : 2, activeSheetId: saved.id, sheets: [saved] } satisfies TabLayoutDoc));
  await start('/mars/a?v=1');
  await click(screen.getByRole('button', { name: LAYOUT_NAME }));
  await waitFor(() => { expect(document.querySelector('[data-layout="s1"]')).toBeTruthy(); });
  await click(document.querySelector<HTMLElement>('[data-layout="s1"]')!);
  await ready(saved.panes.length);
  await waitFor(() => { for (const { id } of main.sides) if (!pane(id).hidden) expect([pane(id).textContent === '', pane(id).querySelector('[aria-busy="true"]')]).toEqual([false, null]); });
  await settle();
}
const note = (id: string) => within(pane(id)).getByRole<HTMLInputElement>('textbox', { hidden: true });
const type = (id: string, text: string) => { fireEvent.change(note(id), { target: { value: text } }); };
const mark = () => cards().at(-1)!.querySelector('[data-tab-layout]')?.getAttribute('data-tab-layout');
const seen = () => ['', ...main.sides.map(({ id }) => id)].filter(id => !pane(id).hidden);
const closeOf = (id: string) => within(pane(id)).getByRole('button', { name: '옆 화면 닫기' });
const THREE = layout(['a', 'b', 'c'], row([40, 60], group('p0'), column([50, 50], group('p1'), group('p2'))));

/** Gives the dock's answer to a drop, as `DockLayout` does. */
const arrange = async (tree: LayoutNode) => {
  const node = (one: LayoutNode): import('@ap/components/dock').DockNode => (one.type === 'group' ? { type: 'group', panels: one.panes, active: one.active } : { ...one, children: one.children.map(node) });
  await act(async () => { dock.props!.onLayoutChange(node(tree)); });
  await settle();
};
const groupsNow = () => [...document.querySelectorAll('[data-pane-dock] [role="tablist"]')].map(list => [...list.querySelectorAll<HTMLElement>('[data-tab-panel-id]')].map(tab => tab.dataset.tabPanelId));
const select = async (id: string) => { await userEvent.click(tabOf(id)); await settle(); };
/** Shows the menu of `p1` in another opening, one step further; `back` returns to the first one. */
const again = async () => {
  const entry = window.history.state;
  const side = entry.apTab.side.map((one: { id: string }) => ({ ...one, id: one.id.replace('p1', 'p1~again') }));
  await act(async () => {
    window.history.pushState({ ...entry, apIdx: entry.apIdx + 1, apTab: { ...entry.apTab, side } }, '');
    window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }));
  });
  await settle();
};
const back = async () => {
  await go(() => { window.history.back(); });
  await settle();
  expect(main.sides.map(({ id }) => id)).toEqual(['p1', 'p2']);
};
const isOff = (id: string) => [pane(id).hidden, pane(id).hasAttribute('inert')];

describe('opening', () => {
  it('draws every screen of a layout of three in its place, writes nothing and is not changed', async () => {
    await openLayout(THREE);
    expect([title(), seen(), mark()]).toEqual(['메뉴 a', ['', 'p1', 'p2'], 'saved']);
    expect(['p1', 'p2'].map(id => pane(id).querySelector('[data-platform-page-title]')?.textContent)).toEqual(['메뉴 b', '메뉴 c']);
    expect((JSON.parse(localStorage.getItem(KEY)!) as TabLayoutDoc).sheets).toEqual([THREE]);
  });

  it.each<[string, Sheet, string[][]]>([
    ['two over each other', layout(['a', 'b'], column([30, 70], group('p0'), group('p1'))), [['p0'], ['p1']]],
    ['two with the first screen on the right', layout(['a', 'b'], row([30, 70], group('p1'), group('p0'))), [['p1'], ['p0']]],
    ['eight in four groups', layout(['a', 'b', 'c', 'a', 'b', 'c', 'a', 'b'], row([50, 50], column([50, 50], group('p0', 'p4'), group('p2', 'p6')), column([50, 50], group('p1', 'p5'), group('p3', 'p7')))), [['p0', 'p4'], ['p2', 'p6'], ['p1', 'p5'], ['p3', 'p7']]],
  ])('draws %s as it is saved, and is not changed', async (_name, saved, groups) => {
    await openLayout(saved);
    expect([groupsNow(), mark()]).toEqual([groups, 'saved']);
    expect(seen().sort()).toEqual(groups.map(([first]) => (first === 'p0' ? '' : first)).sort());
  });

  it('tells the panes of one menu apart as tabs are: by place, then period, then a number, with the full name for a tooltip and a reader', async () => {
    const of = (part: string, to = '2026-09-26') => ({ menuId: 'c', params: {}, query: `?v=1&from=2026-09-25T00%3A00%3A00&to=${to}T00%3A00%3A00${part && `&part=${part}`}` });
    const saved = layout(['c', 'c', 'c', 'c', 'a'], row([50, 50], group('p0', 'p1', 'p2', 'p3'), group('p4')));
    const screens = [of('x'), of(''), of('x', '2026-09-28'), of('x'), at('a')];
    await openLayout({ ...saved, panes: saved.panes.map((one, i) => ({ ...one, screen: screens[i] })) });
    const textOf = (id: string) => [...tabOf(id).querySelectorAll('[data-pane-tab] > *')].map(part => part.textContent);
    expect(['p0', 'p1', 'p2', 'p3', 'p4'].map(textOf)).toEqual([['메뉴 c', 'x', '09-25 → 09-25'], ['메뉴 c', '전체'], ['메뉴 c', 'x', '09-25 → 09-27'], ['메뉴 c', 'x', '09-25 → 09-25', '(2)'], ['메뉴 a']]);
    expect([tabOf('p2').getAttribute('aria-label'), tabOf('p2').querySelector('[data-pane-tab]')?.getAttribute('title')]).toEqual(Array(2).fill(expect.stringMatching(/^메뉴 c · x · 2026-09-25 → 2026-09-27/)));
    // Only the name of the menu is cut.
    expect([...tabOf('p2').querySelectorAll('[data-pane-tab] > *')].map(part => part.classList.contains('truncate'))).toEqual([true, false, false]);
    // The card of the tab above says the first one and how many more there are.
    expect(cards().at(-1)!.textContent).toMatch(/^메뉴 cx외 4개/);
  });

  it('says of a removed menu in its place that it cannot be opened', async () => {
    await openLayout(layout(['a', 'lost', 'c'], THREE.tree));
    expect([seen(), pane('p1').textContent, mark()]).toEqual([['', 'p1', 'p2'], expect.stringContaining('열 수 없는 화면'), 'saved']);
  });

  it('leaves two side by side to the plain split', async () => {
    localStorage.setItem(KEY, JSON.stringify({ v: 2, activeSheetId: 's1', sheets: [layout(['a', 'b'], row([30, 70], group('p0'), group('p1')))] } satisfies TabLayoutDoc));
    await start('/mars/a?v=1');
    await click(screen.getByRole('button', { name: LAYOUT_NAME }));
    await waitFor(() => { expect(document.querySelector('[data-layout="s1"]')).toBeTruthy(); });
    await click(document.querySelector<HTMLElement>('[data-layout="s1"]')!);
    await waitFor(() => { expect(document.querySelector('[data-side-screen]')).toBeTruthy(); });
    expect([document.querySelector('[data-pane-dock]'), document.querySelector<HTMLElement>('[data-board-window-area]')!.style.getPropertyValue('--split-basis')]).toEqual([null, 'calc((100% - 8px) * 0.3)']);
  });

  it('is changed by a resize, and not any more once it is saved', async () => {
    await openLayout(THREE);
    const handle = within(document.querySelector<HTMLElement>('[data-pane-dock]')!).getAllByRole('separator')[0];
    act(() => { handle.focus(); });
    await act(async () => { fireEvent.keyDown(handle, { key: 'ArrowRight' }); });
    await settle();
    expect(mark()).toBe('changed');
    await click(screen.getByRole('button', { name: LAYOUT_NAME }));
    await click(await screen.findByRole('button', { name: '배치 저장' }));
    const [stored] = (JSON.parse(localStorage.getItem(KEY)!) as TabLayoutDoc).sheets;
    expect([mark(), stored.panes.length, stored.tree.type === 'branch' && stored.tree.sizes[0] > 40]).toEqual(['saved', 3, true]);
  });
});

describe('the screens of a tab', () => {
  /** Element, text and scroll of the first screen and of `id`. */
  const mind = (...ids: string[]) => {
    const held = ids.map((id, i) => {
      type(id, `text ${id}`);
      const scroller = pane(id).querySelector<HTMLElement>('[data-side-scroll]') ?? pane(id);
      scroller.scrollTop = 40 + i;
      return { id, card: pane(id), field: note(id), scroller };
    });
    return () => { held.forEach(({ id, card, field, scroller }, i) => { expect([pane(id) === card, note(id) === field, field.value, scroller.scrollTop, field.isConnected]).toEqual([true, true, `text ${id}`, 40 + i, true]); }); };
  };

  it('stay the elements they are, with their text and scroll, as one goes to a plain pair and comes back', async () => {
    await openLayout(THREE);
    const same = mind('', 'p2');
    await click(closeOf('p1'));
    await waitFor(() => { expect(document.querySelector('[data-pane-dock]')).toBeNull(); });
    same();
    await go(() => { window.history.back(); });
    await ready(3);
    same();
    expect([seen(), groupsNow()]).toEqual([['', 'p1', 'p2'], [['p0'], ['p1'], ['p2']]]);
  });

  it('stay them as well when one moves into the group of another', async () => {
    await openLayout(THREE);
    const same = mind('', 'p1', 'p2');
    await arrange(row([40, 60], group('p0', 'p1'), group('p2')));
    expect([groupsNow(), seen(), isOff('p1'), mark()]).toEqual([[['p0', 'p1'], ['p2']], ['', 'p2'], [true, true], 'changed']);
    same();
    await arrange(row([40, 60], group('p1', 'p0'), group('p2')));
    expect([seen(), isOff('')]).toEqual([['p1', 'p2'], [true, true]]);
    same();
  });

  it('behind another one in a group are not drawn until they come to the front, and stay from then on', async () => {
    await openLayout(layout(['a', 'b', 'c'], row([50, 50], group('p0'), group('p1', 'p2'))));
    expect([isOff('p2'), pane('p2').querySelector('input')]).toEqual([[true, true], null]);
    await select('p2');
    await waitFor(() => { expect(pane('p2').querySelector('input')).toBeTruthy(); });
    expect([isOff('p2'), isOff('p1')]).toEqual([[false, false], [true, true]]);
    type('p2', 'kept');
    await select('p1');
    expect([isOff('p2'), note('p2').value]).toEqual([[true, true], 'kept']);
  });
});

describe('closing a side screen', () => {
  it('asks about the input of that one only, and Back brings it to its place', async () => {
    await openLayout(THREE);
    type('', 'first');
    type('p1', 'second');
    await click(closeOf('p2'));
    expect([screen.queryByRole('alertdialog'), main.sides.map(({ id }) => id)]).toEqual([null, ['p1']]);
    await go(() => { window.history.back(); });
    await ready(3);
    expect(groupsNow()).toEqual([['p0'], ['p1'], ['p2']]);
    await click(closeOf('p1'));
    const question = await screen.findByRole('alertdialog');
    expect(main.sides.map(({ id }) => id)).toEqual(['p1', 'p2']);
    await click(within(question).getByRole('button', { name: '변경 버리고 이동' }));
    expect([main.sides.map(({ id }) => id), note('').value]).toEqual([['p2'], 'first']);
  });

  it('gives focus back to a screen that stays', async () => {
    await openLayout(THREE);
    act(() => { closeOf('p1').focus(); });
    await click(closeOf('p1'));
    await waitFor(() => { expect(document.activeElement).toBe(pane('')); });
  });

  it('Delete on a dock tab closes that screen, including the first screen', async () => {
    await openLayout(THREE);
    act(() => { tabOf('p0').focus(); });
    await act(async () => { fireEvent.keyDown(tabOf('p0'), { key: 'Delete' }); });
    await settle();
    expect([main.first, main.sides.length]).toEqual(['p1', 1]);
    await go(() => { history.back(); });
    act(() => { tabOf('p2').focus(); });
    await act(async () => { fireEvent.keyDown(tabOf('p2'), { key: 'Delete' }); });
    await settle();
    expect(main.sides.map(({ id }) => id)).toEqual(['p1']);
    // F6: when Delete leaves a plain pair and unmounts the dock, focus lands on the surviving neighbour pane, never on body.
    expect(document.activeElement).toBe(pane('p1'));
  });

  it.each([
    ['the tab left in its group', row([30, 30, 40], group('p0'), group('p2', 'p1'), group('p3')), 'p1'],
    ['the nearest group after its own is gone', row([30, 30, 40], group('p0'), group('p1'), column([50, 50], group('p2'), group('p3'))), 'p3'],
  ])('Delete on a tab of a dock that stays gives focus to %s', async (_, tree, next) => {
    await openLayout(layout(['a', 'b', 'c', 'a'], tree));
    act(() => { tabOf('p2').focus(); });
    await act(async () => { fireEvent.keyDown(tabOf('p2'), { key: 'Delete' }); });
    await settle();
    expect(main.sides.map(({ id }) => id)).toEqual(['p1', 'p3']);
    expect(document.activeElement).toBe(tabOf(next));
    expect(pane(next)).toHaveAttribute('data-working', 'true');
  });

  it('Delete gives focus to the nearest tab as well once the question about the input is confirmed', async () => {
    await openLayout(layout(['a', 'b', 'c', 'a'], row([30, 30, 40], group('p0'), group('p1'), column([50, 50], group('p2'), group('p3')))));
    type('p2', 'dropped');
    act(() => { tabOf('p2').focus(); });
    await act(async () => { fireEvent.keyDown(tabOf('p2'), { key: 'Delete' }); });
    await click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '변경 버리고 이동' }));
    await settle();
    expect(main.sides.map(({ id }) => id)).toEqual(['p1', 'p3']);
    expect(document.activeElement).toBe(tabOf('p3'));
  });

  it('confirmed as well when a plain pair is left', async () => {
    await openLayout(THREE);
    type('p2', 'dropped');
    act(() => { tabOf('p2').focus(); });
    await act(async () => { fireEvent.keyDown(tabOf('p2'), { key: 'Delete' }); });
    await click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '변경 버리고 이동' }));
    await settle();
    expect(main.sides.map(({ id }) => id)).toEqual(['p1']);
    expect(document.activeElement).toBe(pane('p1'));
  });

  it('a refused Delete leaves nothing behind: the close button of the card still goes to the first screen', async () => {
    await openLayout(layout(['a', 'b', 'c', 'a'], row([30, 30, 40], group('p0'), group('p1'), column([50, 50], group('p2'), group('p3')))));
    type('p2', 'kept');
    act(() => { tabOf('p2').focus(); });
    await act(async () => { fireEvent.keyDown(tabOf('p2'), { key: 'Delete' }); });
    await click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: /계속|머무|취소/ }));
    await settle();
    type('p2', '');
    act(() => { closeOf('p2').focus(); });
    await click(closeOf('p2'));
    const again = screen.queryByRole('alertdialog');
    if (again) await click(within(again).getByRole('button', { name: '변경 버리고 이동' }));
    await settle();
    expect(main.sides.map(({ id }) => id)).toEqual(['p1', 'p3']);
    expect(document.activeElement).toBe(pane(''));
  });

  it.each<[string, () => void]>([
    ['on another tab', () => { tabOf('p0').focus(); }],
    ['on nothing', () => { (document.activeElement as HTMLElement).blur(); }],
  ])('a refused Delete does not move the focus %s when another way takes the pane later', async (_, place) => {
    await openLayout(layout(['a', 'b', 'c', 'a'], row([30, 30, 40], group('p0'), group('p1'), column([50, 50], group('p2'), group('p3')))));
    await click(closeOf('p2'));
    await go(() => { window.history.back(); });
    await ready(4);
    type('p2', 'kept');
    act(() => { tabOf('p2').focus(); });
    await act(async () => { fireEvent.keyDown(tabOf('p2'), { key: 'Delete' }); });
    await click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: /계속|머무|취소/ }));
    type('p2', '');
    act(() => { place(); });
    const at = document.activeElement;
    await go(() => { window.history.forward(); });
    expect(main.sides.map(({ id }) => id)).toEqual(['p1', 'p3']);
    expect(document.activeElement).toBe(at);
  });

  it('Delete on a dock tab in the first screen group that leaves a plain pair focuses the first screen', async () => {
    await openLayout(layout(['a', 'b', 'c'], row([50, 50], group('p0', 'p2'), group('p1'))));
    act(() => { tabOf('p2').focus(); });
    await act(async () => { fireEvent.keyDown(tabOf('p2'), { key: 'Delete' }); });
    await settle();
    expect([main.sides.map(({ id }) => id), document.activeElement]).toEqual([['p1'], pane('')]);
  });

  it('picking a menu already on a later or hidden side pane focuses that exact pane and brings it to the front', async () => {
    await openLayout(THREE);
    await search('c');
    await waitFor(() => { expect(document.activeElement).toBe(pane('p2')); });
    await arrange(row([50, 50], group('p0'), group('p1', 'p2')));
    expect(isOff('p2')).toEqual([true, true]);
    await search('c');
    await waitFor(() => { expect([isOff('p2'), document.activeElement]).toEqual([[false, false], pane('p2')]); });
    // Also from another tab in the strip: puts p2 behind p1, switches to tab 0, then picks c.
    await select('p1');
    expect(isOff('p2')).toEqual([true, true]);
    await click(cards()[0]);
    await waitFor(() => { expect(document.querySelector('[data-pane-dock]')).toBeNull(); });
    await search('c');
    await ready(3);
    await waitFor(() => { expect([isOff('p2'), document.activeElement]).toEqual([[false, false], pane('p2')]); });
  });
});

it.each<[string, Sheet, string, () => HTMLElement, string?]>([
  ['its own tab goes to the screen that takes its place', THREE, 'p1~again', () => pane('p1')],
  ['the tab of another screen stays', THREE, 'p2', () => tabOf('p2')],
  ['its own tab in a group with another goes to the screen that takes its place', layout(['a', 'b', 'c'], row([50, 50], group('p0', 'p1'), group('p2'))), 'p1~again', () => pane('p1')],
  ['its own tab, reached with the keyboard from another screen, goes to the screen that takes its place', THREE, 'p1~again', () => pane('p1'), ''],
  ['the tab of another screen, reached with the keyboard from it, stays', THREE, 'p2', () => tabOf('p2'), 'p1~again'],
])('Back to an earlier opening of the same menu: focus on %s', async (_, saved, from, to, workedIn) => {
  await openLayout(saved);
  await again();
  if (workedIn === undefined) await select(from);
  else act(() => { note(workedIn).focus(); });
  act(() => { tabOf(from).focus(); });
  await back();
  expect(document.activeElement).toBe(to());
});

it.each<[string, string, () => HTMLElement, string]>([
  ['the dock tab of the screen that goes away', 'p1~again', () => tabOf('p1~again'), 'p1'],
  ['the screen that goes away', 'p1~again', () => note('p1~again'), 'p1'],
  ['the tab of another screen', 'p2', () => tabOf('p2'), 'p2'],
])('Back to an earlier opening of the same menu in a narrow window, with the focus on %s, shows the screen that has it', async (_, picked, from, front) => {
  width = 500;
  await openLayout(THREE);
  await again();
  await select(picked);
  act(() => { from().focus(); });
  await back();
  expect(seen()).toEqual([front]);
  expect(document.activeElement).toBe(front === 'p1' ? pane('p1') : tabOf(front));
  // It has arrived: a tab picked later keeps the focus also when the window gets wide and every screen is shown.
  if (front === 'p2') return;
  await select('p2');
  act(() => { tabOf('p2').focus(); });
  width = 1200;
  act(() => { for (const { target } of [...observers]) notifyResize(target, width, 700); });
  await settle();
  expect([seen(), document.activeElement]).toEqual([['', 'p1', 'p2'], tabOf('p2')]);
});

describe('the keyboard', () => {
  const where = () => { const now = document.activeElement as HTMLElement; return now.dataset.tabPanelId ? `tab ${now.dataset.tabPanelId}` : now.getAttribute('aria-label') ?? now.tagName; };
  const tabKey = (shiftKey = false) => { const left = fireEvent.keyDown(document.activeElement!, { key: 'Tab', shiftKey }); return left ? 'browser' : where(); };
  /** The last stop of a pane. */
  const last = (id: string) => { act(() => { [...pane(id).querySelectorAll<HTMLElement>('button, input, a[href]')].filter(one => !one.closest('[hidden]')).at(-1)!.focus(); }); };

  it('goes from the tab of a pane into its screen and on to the next pane, over a group of two', async () => {
    await openLayout(layout(['a', 'b', 'c', 'a'], row([30, 30, 40], group('p0'), group('p1', 'p3'), group('p2'))));
    act(() => { tabOf('p0').focus(); });
    const walk: string[] = [];
    tabKey();
    walk.push(pane('').contains(document.activeElement) ? 'in a' : where());
    last('');
    walk.push(tabKey());
    tabKey();
    walk.push(pane('p1').contains(document.activeElement) ? 'in b' : where());
    last('p1');
    walk.push(tabKey());
    tabKey();
    walk.push(pane('p2').contains(document.activeElement) ? 'in c' : where());
    last('p2');
    // Nothing follows the area in this page, so the step out is the browser's.
    walk.push(tabKey());
    expect(walk).toEqual(['in a', 'tab p1', 'in b', 'tab p2', 'in c', 'browser']);
  });

  it('comes back the same way', async () => {
    await openLayout(layout(['a', 'b', 'c'], row([30, 30, 40], group('p0'), group('p1'), group('p2'))));
    const walk: string[] = [];
    act(() => { tabOf('p2').focus(); });
    tabKey(true);
    walk.push(pane('p1').contains(document.activeElement) ? 'in b' : where());
    act(() => { tabOf('p1').focus(); });
    tabKey(true);
    walk.push(pane('').contains(document.activeElement) ? 'in a' : where());
    act(() => { tabOf('p0').focus(); });
    tabKey(true);
    walk.push(document.querySelector('[data-board-window-area]')!.contains(document.activeElement) && document.activeElement !== tabOf('p0') ? where() : 'out');
    expect(walk).toEqual(['in b', 'in a', 'out']);
  });
});

describe('maximize', () => {
  const button = (id: string) => pane(id).querySelector<HTMLElement>('[data-pane-maximize]')!;
  it('a pressed notice gives the focus to the pane that fills the area, not to the hidden first screen (#4523)', async () => {
    await openLayout(THREE);
    await click(button('p1'));
    expect(isOff('')).toEqual([true, true]);
    await act(async () => { host.toast('적용했습니다', { action: { label: '실행 취소', onAction: () => {} } }); });
    const undo = screen.getByRole('button', { name: '실행 취소' });
    act(() => { undo.focus(); });
    await userEvent.keyboard('{Enter}');
    await settle();
    expect([undo.isConnected, document.activeElement]).toEqual([false, pane('p1')]);
  });

  it('fills the area with one pane, and Escape gives the focus back to its button', async () => {
    await openLayout(THREE);
    expect(button('p1').getAttribute('aria-label')).toBe('최대화');
    act(() => { button('p1').focus(); });
    await click(button('p1'));
    expect([seen(), isOff(''), button('p1').getAttribute('aria-label'), mark()]).toEqual([['p1'], [true, true], '원래 크기로', 'saved']);
    act(() => { note('p1').focus(); });
    await act(async () => { fireEvent.keyDown(note('p1'), { key: 'Escape' }); });
    await settle();
    expect([seen(), document.activeElement]).toEqual([['', 'p1', 'p2'], button('p1')]);
  });

  it('ends with its button, and with the pane', async () => {
    await openLayout(THREE);
    act(() => { button('').focus(); });
    await click(button(''));
    expect(seen()).toEqual(['']);
    await click(button(''));
    expect([seen(), document.activeElement]).toEqual([['', 'p1', 'p2'], button('')]);
    await click(button('p2'));
    await click(closeOf('p2'));
    expect(seen()).toEqual(['', 'p1']);
  });

  const GROUPED = layout(['a', 'b', 'c'], row([50, 50], group('p0', 'p1'), group('p2')));
  it('stays when Back brings a screen into the enlarged group', async () => {
    await openLayout(GROUPED);
    await again();
    await click(button(''));
    await select('p1~again');
    act(() => { note('p1~again').focus(); });
    expect(seen()).toEqual(['p1~again']);
    await back();
    expect([seen(), document.activeElement]).toEqual([['p1'], pane('p1')]);
  });

  it.each([['b', ['p1'], 'of the enlarged group: stays'], ['c', ['', 'p2'], 'under the enlarged group: ends']])('for a screen picked from the menu, %s → %j, %s', async (menu, front) => {
    await openLayout(GROUPED);
    await click(button(''));
    expect(seen()).toEqual(['']);
    await search(menu);
    const [picked] = front.slice(-1);
    await waitFor(() => { expect([seen(), document.activeElement]).toEqual([front, pane(picked)]); });
  });

  it('is not offered in a narrow window, where the panes are one group', async () => {
    width = 500;
    await openLayout(THREE);
    expect([groupsNow(), seen(), button('')]).toEqual([[['p0', 'p1', 'p2']], [''], null]);
  });

  it.each<[number, number, boolean]>([
    [691, 1, false],
    [692, 3, true],
  ])('matches the dock fold boundary at %d px of dock content (groups=%d, maximize=%s)', async (px, groups, offered) => {
    width = px + 16; // The frame box includes two 8px insets around the dock.
    await openLayout(THREE);
    expect([groupsNow().length, button('') !== null]).toEqual([groups, offered]);
  });

  it('keeps a near-bottom scroll offset across maximize and restore, unless the person scrolls while maximized', async () => {
    await openLayout(THREE);
    const scroller = pane('p1').querySelector<HTMLElement>('[data-side-scroll]')!;
    let clientHeight = 400;
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, get: () => clientHeight });
    Object.defineProperty(scroller, 'clientWidth', { configurable: true, get: () => 500 });
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, get: () => 1000 });
    // Sync initial height and scroll near the bottom.
    act(() => { notifyResize(scroller, 500, 400); });
    scroller.scrollTop = 600;
    fireEvent.scroll(scroller);

    // Maximize grows the viewport to 800px; the browser clamps scrollTop to 200 and fires scroll + ResizeObserver.
    await click(button('p1'));
    act(() => {
      clientHeight = 800;
      scroller.scrollTop = 200;
      fireEvent.scroll(scroller);
      notifyResize(scroller, 1000, 800);
    });
    // Restore shrinks back to 400px: the pre-maximize offset (600) is restored.
    await click(button('p1'));
    act(() => {
      clientHeight = 400;
      notifyResize(scroller, 500, 400);
    });
    expect(scroller.scrollTop).toBe(600);

    // Maximize again, then the user scrolls while maximized to 50: restore keeps 50.
    await click(button('p1'));
    act(() => {
      clientHeight = 800;
      scroller.scrollTop = 200;
      notifyResize(scroller, 1000, 800);
      fireEvent.scroll(scroller);
    });
    fireEvent.wheel(scroller);
    scroller.scrollTop = 50;
    fireEvent.scroll(scroller);
    await click(button('p1'));
    act(() => {
      clientHeight = 400;
      notifyResize(scroller, 500, 400);
    });
    expect(scroller.scrollTop).toBe(50);
  });
});

it('is in its own arrangement again after another tab was shown', async () => {
  await openLayout(THREE);
  await click(cards()[0]);
  await waitFor(() => { expect(document.querySelector('[data-pane-dock]')).toBeNull(); });
  expect(main.sides).toEqual([]);
  await click(cards()[1]);
  await ready(3);
  expect([groupsNow(), mark(), host.route?.menu.id]).toEqual([[['p0'], ['p1'], ['p2']], 'saved', 'a']);
});

it('has each screen where it was left as the tab is shown again, one behind another as it comes to the front', async () => {
  await openLayout(layout(['a', 'b', 'c'], row([50, 50], group('p0'), group('p1', 'p2'))));
  const scroller = (id: string) => pane(id).querySelector<HTMLElement>('[data-side-scroll]')!;
  const scroll = (id: string, top: number) => { scroller(id).scrollTop = top; fireEvent.scroll(scroller(id)); };
  scroll('p1', 70);
  await select('p2');
  scroll('p2', 90);
  await select('p1');
  await click(cards()[0]);
  await waitFor(() => { expect(document.querySelector('[data-side-screen]')).toBeNull(); });
  await click(cards()[1]);
  await ready(3);
  await waitFor(() => { expect(scroller('p1').scrollTop).toBe(70); });
  expect(scroller('p2').scrollTop).toBe(0);
  await select('p2');
  await waitFor(() => { expect(scroller('p2').scrollTop).toBe(90); });
});

/** Each request for the focus in each state a pane can be in, and what a maximize does with it (the table of #4523). */
describe('a request for the focus', () => {
  const button = (id: string) => pane(id).querySelector<HTMLElement>('[data-pane-maximize]')!;
  /** Names, as a failed comparison of the elements prints the whole page. */
  const focused = () => { const at = document.activeElement as HTMLElement | null; return ['', ...main.sides.map(({ id }) => id)].find(id => pane(id).contains(at)) ?? at?.dataset.tabPanelId ?? at?.textContent?.slice(0, 20); };
  const maximized = () => seen().map(id => button(id)?.getAttribute('aria-label') === '원래 크기로');
  const skip = () => screen.getByRole('link', { name: '본문으로 건너뛰기' });
  const newest = () => main.sides.at(-1)!.id;
  const narrow = async (px: number) => { width = px; act(() => { for (const { target } of [...observers]) notifyResize(target, width, 700); }); await settle(); };
  /** Four groups, that of the first screen the largest: a fifth screen joins it behind the first one. */
  const FOUR = layout(['a', 'b', 'b', 'b'], row([70, 30], group('p0'), column([33, 33, 34], group('p1'), group('p2'), group('p3'))));
  const APART = layout(['a', 'b', 'b'], row([40, 60], group('p0'), column([50, 50], group('p1'), group('p2'))));
  const PAIRED = layout(['a', 'b', 'c'], row([50, 50], group('p0', 'p1'), group('p2')));

  it('A2: an opening gets a group of its own and the focus', async () => {
    await openLayout(APART);
    await beside('c');
    expect([seen(), focused()]).toEqual([['', 'p1', 'p2', newest()], newest()]);
  });

  it('A3: an opening that joins a group behind another screen comes to its front, with the focus', async () => {
    await openLayout(FOUR);
    await beside('c');
    expect(groupsNow()[0]).toEqual(['p0', newest()]);
    expect([seen(), focused()]).toEqual([['p1', 'p2', 'p3', newest()], newest()]);
  });

  it('A4: an opening in another group ends the maximize', async () => {
    await openLayout(APART);
    await click(button(''));
    expect(seen()).toEqual(['']);
    await beside('c');
    expect([seen(), focused()]).toEqual([['', 'p1', 'p2', newest()], newest()]);
  });

  it('A5: an opening in the enlarged group keeps the maximize', async () => {
    await openLayout(FOUR);
    await click(button(''));
    await beside('c');
    expect([seen(), focused(), maximized()]).toEqual([[newest()], newest(), [true]]);
  });

  it('A6: an opening in a narrow window is the one shown', async () => {
    width = 500;
    await openLayout(APART);
    await beside('c');
    expect([seen(), focused()]).toEqual([[newest()], newest()]);
  });

  it.each<[string, number, Sheet, string, string | null, string[]]>([
    ['shown', 1200, layout(['a', 'c', 'b'], APART.tree), 'c', null, ['', 'p2']],
    ['behind in its group', 1200, layout(['a', 'c', 'b'], row([50, 50], group('p0', 'p1'), group('p2'))), 'c', null, ['p2']],
    ['behind in the enlarged group', 1200, layout(['a', 'c', 'b'], row([50, 50], group('p0', 'p1'), group('p2'))), 'c', '', []],
    ['under the enlarged group', 1200, layout(['a', 'c', 'b'], row([50, 50], group('p0'), group('p2', 'p1'))), 'c', '', ['']],
    ['behind in a narrow window', 500, layout(['a', 'c', 'b'], row([50, 50], group('p0'), group('p1', 'p2'))), 'c', null, []],
  ])('A9: the same menu opened again, with its screen %s, is shown and has the focus', async (_, px, saved, menu, enlarge, others) => {
    width = px;
    await openLayout(saved);
    if (enlarge !== null) await click(button(enlarge));
    act(() => { note('').focus(); });
    // Another range of the same menu, in the card it has.
    await beside(menu, { from: '2026-09-25T06:00:00', to: '2026-09-25T12:00:00' });
    expect([seen().sort(), focused()]).toEqual([[...others, 'p1'].sort(), 'p1']);
  });

  it('A10: a menu picked in a narrow window is the one shown', async () => {
    width = 500;
    await openLayout(THREE);
    await search('c');
    await waitFor(() => { expect([seen(), focused()]).toEqual([['p2'], 'p2']); });
  });

  it.each<[string, Sheet, string[]]>([
    ['A16: with another screen in its group', PAIRED, ['', 'p1']],
    ['A17: alone in its group', layout(['a', 'b', 'c'], row([30, 30, 40], group('p0'), group('p1'), group('p2'))), ['p1']],
  ])('%s, the maximized screen gives its place to the earlier opening on Back, and the maximize stays', async (_, saved) => {
    await openLayout(saved);
    await again();
    if (saved === PAIRED) await select('p1~again');
    await click(button('p1~again'));
    act(() => { note('p1~again').focus(); });
    expect(seen()).toEqual(['p1~again']);
    await back();
    expect([seen(), focused(), maximized()]).toEqual([['p1'], 'p1', [true]]);
  });

  it('A18: Back with the focus on a link of the shell leaves the focus and the maximize', async () => {
    await openLayout(PAIRED);
    await again();
    await click(button('p2'));
    act(() => { skip().focus(); });
    await back();
    expect([seen(), focused()]).toEqual([['p2'], '본문으로 건너뛰기']);
  });

  it('N1: a closed screen that Back brings takes neither the focus nor the maximize', async () => {
    await openLayout(FOUR);
    await act(async () => { main.closeSide('p3'); });
    await settle();
    await click(button(''));
    act(() => { skip().focus(); });
    await go(() => { window.history.back(); });
    await settle();
    expect([main.sides.length, seen(), focused(), maximized()]).toEqual([3, [''], '본문으로 건너뛰기', [true]]);
  });

  const BEHIND = layout(['a', 'b', 'a', 'c'], row([50, 50], group('p0'), group('p1', 'p2', 'p3')));
  const FIRST_BEHIND = layout(['a', 'b', 'c'], row([50, 50], group('p1', 'p0'), group('p2')));
  /** Closes `p1`, which stands in front in the saved arrangement, puts `at` in front and the focus on what `find` gives, and goes Back. */
  let atEnd: unknown[] = [];
  beforeEach(() => { atEnd = []; });
  const backToFront = async (saved: Sheet, at: string, find: () => HTMLElement | null, step = () => go(() => { window.history.back(); }), checkContinuity = false) => {
    await openLayout(saved);
    await click(closeOf('p1'));
    if (at !== '') await select(at);
    const target = find();
    act(() => { if (target) target.focus(); else (document.activeElement as HTMLElement).blur(); });
    const id = at === 'p0' ? '' : at;
    // What the page shows at the very moment a request ends.
    const stop = main.sideFocus.subscribe(() => { if (main.sideFocus.get() === null) atEnd.push([...isOff(id), tabOf(id || 'p0').getAttribute('aria-selected')]); });
    const changed: MutationRecord[] = [];
    const observer = new MutationObserver(records => { changed.push(...records); });
    if (checkContinuity) for (const shown of seen()) observer.observe(pane(shown), { attributes: true, attributeFilter: ['hidden', 'inert'] });
    await step();
    await settle();
    stop();
    await waitFor(() => { expect(main.sides.some(({ id }) => id === 'p1')).toBe(true); });
    changed.push(...observer.takeRecords());
    observer.disconnect();
    if (checkContinuity) expect(changed.map(record => record.attributeName)).toEqual([]);
    return target ?? document.body;
  };
  it.each<[string, Sheet, string]>([['a side screen', BEHIND, 'p3'], ['the first screen', FIRST_BEHIND, '']])('L29: Back to an arrangement that has another tab in front keeps %s with the focus in sight', async (_, saved, at) => {
    const target = await backToFront(saved, at, () => note(at), undefined, true);
    expect([isOff(at), document.activeElement === target, isOff('p1'), main.focusRequest]).toEqual([[false, false], true, [true, true], null]);
    expect(atEnd).toEqual([[false, false, 'true']]);
  });

  it('L34: Back, Forward and Back before anything is drawn end the request only with that screen in front', async () => {
    let before: unknown;
    const target = await backToFront(BEHIND, 'p3', () => note('p3'), async () => {
      const now = window.history.state;
      await go(() => { window.history.back(); });
      before = window.history.state;
      await go(() => { window.history.forward(); });
      await settle();
      act(() => { note('p3').focus(); });
      atEnd = [];
      act(() => {
        for (const state of [before, now, before]) {
          window.history.replaceState(state, '');
          window.dispatchEvent(new PopStateEvent('popstate', { state }));
        }
      });
    });
    expect([isOff('p3'), document.activeElement === target, main.focusRequest]).toEqual([[false, false], true, null]);
    expect(atEnd.filter(one => JSON.stringify(one) !== JSON.stringify([false, false, 'true']))).toEqual([]);
    expect(atEnd).not.toEqual([]);
  });

  it.each(['its close button', 'Forward'])('L30: the screen with the focus goes by %s, and the remembered front tab is shown', async way => {
    await openLayout(layout(['a', 'b', 'c', 'a'], row([30, 30, 40], group('p1', 'p0'), group('p2'), group('p3'))));
    await click(closeOf('p3'));
    await go(() => { window.history.back(); });
    await settle();
    await select('p0');
    act(() => { note('p3').focus(); });
    expect(seen()).toEqual(['', 'p2', 'p3']);
    if (way === 'Forward') await go(() => { window.history.forward(); });
    else await click(closeOf('p3'));
    await settle();
    await waitFor(() => { expect(seen()).toEqual(['p1', 'p2']); });
    expect([main.focusRequest, focused()]).toEqual([null, 'p1']);
  });

  it.each(['its close button', 'Forward'])('L42: the screen with the focus goes by %s, and the one in front of the first screen has it, not one of another group that comes before it', async way => {
    await openLayout(layout(['a', 'b', 'c', 'a'], row([30, 30, 40], group('p2', 'p0'), group('p1'), group('p3'))));
    await click(closeOf('p3'));
    await go(() => { window.history.back(); });
    await settle();
    await select('p0');
    act(() => { closeOf('p3').focus(); });
    if (way === 'Forward') await go(() => { window.history.forward(); });
    else await click(closeOf('p3'));
    await settle();
    await waitFor(() => { expect(seen()).toEqual(['p1', 'p2']); });
    expect(focused()).toBe('p2');
  });

  const ONE_GROUP = layout(['a', 'b'], group('p1', 'p0'));
  it('L41: Back to a pair in one group, with the other in front, ends the request only with the first screen in front', async () => {
    await openLayout(ONE_GROUP);
    await click(closeOf('p1'));
    act(() => { note('').focus(); });
    const ends: unknown[] = [];
    const stop = main.sideFocus.subscribe(() => { if (main.sideFocus.get() === null) ends.push([isOff(''), document.querySelector('[data-pane-dock]') !== null && tabOf('p0').getAttribute('aria-selected')]); });
    await go(() => { window.history.back(); });
    await ready(2);
    await settle();
    stop();
    expect([ends, isOff(''), isOff('p1'), document.activeElement === note('')]).toEqual([[[[false, false], 'true']], [false, false], [true, true], true]);
  });

  it('L31: where Back splits the maximized group, the maximize stays with the screen that has the focus', async () => {
    await openLayout(layout(['a', 'b', 'c', 'b'], row([50, 50], group('p0', 'p1'), group('p3', 'p2'))));
    await click(closeOf('p3'));
    await arrange(row([50, 50], group('p1'), group('p2', 'p0')));
    await click(button('p2'));
    act(() => { note('p2').focus(); });
    expect(seen()).toEqual(['p2']);
    await go(() => { window.history.back(); });
    await settle();
    await waitFor(() => { expect(main.sides).toHaveLength(3); });
    expect([seen(), document.activeElement === note('p2'), maximized()]).toEqual([['p2'], true, [true]]);
  });

  it.each<[string, Sheet, string, () => HTMLElement]>([
    ['a side screen', BEHIND, 'p3', () => tabOf('p3')],
    ['the first screen', layout(['a', 'b', 'c', 'a'], row([50, 50], group('p1', 'p0', 'p3'), group('p2'))), 'p0', () => tabOf('p0')],
  ])('L32: with the focus on the dock tab of %s, Back shows that screen and leaves the focus on the tab', async (_, saved, at, find) => {
    await backToFront(saved, at, find);
    // The dock can have drawn the tab anew.
    expect([isOff(at === 'p0' ? '' : at), document.activeElement === tabOf(at), isOff('p1')]).toEqual([[false, false], true, [true, true]]);
    expect(atEnd).toEqual([[false, false, 'true']]);
  });

  it.each<[string, () => HTMLElement | null]>([['a link of the shell', () => skip()], ['nothing', () => null]])('L33: with the focus on %s, Back shows the remembered front tab and moves no focus', async (_, find) => {
    const target = await backToFront(BEHIND, 'p3', find);
    expect([isOff('p1'), isOff('p3'), document.activeElement === target]).toEqual([[false, false], [true, true], true]);
  });

  it('N3: a link in a side screen to another menu keeps the focus in that card, and the maximize', async () => {
    const Link = () => { const { navigate } = useHostPlatform(); return <button type="button" onClick={() => { navigate('/mars/c?v=1'); }}>go to c</button>; };
    inPage.draw = name => name === 'b' && <Link />;
    await openLayout(APART);
    await click(button('p1'));
    const link = within(pane('p1')).getByRole('button', { name: 'go to c' });
    act(() => { link.focus(); });
    await click(link);
    await waitFor(() => { expect(pane('p1').querySelector('[data-platform-page-title]')?.textContent).toBe('메뉴 c'); });
    expect([seen(), focused(), maximized()]).toEqual([['p1'], 'p1', [true]]);
  });

  it.each<[string, number, Sheet, string | null, string]>([
    ['behind in its group', 1200, PAIRED, null, 'p1'],
    ['under the enlarged group', 1200, PAIRED, 'p2', 'p2'],
    ['behind in the enlarged group', 1200, PAIRED, 'p1', 'p1'],
    ['behind in a narrow window', 500, THREE, null, 'p1'],
  ])('N4: the menu of the first screen, %s, brings that screen', async (_, px, saved, enlarge, on) => {
    width = px;
    await openLayout(saved);
    await select(on);
    if (enlarge !== null) await click(button(enlarge));
    expect(isOff('')).toEqual([true, true]);
    await search('a');
    await waitFor(() => { expect([isOff(''), focused()]).toEqual([[false, false], '']); });
    if (enlarge === 'p1') expect(maximized()).toEqual([true]);
  });

  it('N4: also from another tab, where it stood behind', async () => {
    await openLayout(layout(['c', 'b', 'a'], PAIRED.tree));
    await select('p1');
    await click(cards()[0]);
    await waitFor(() => { expect(document.querySelector('[data-pane-dock]')).toBeNull(); });
    await search('c');
    await ready(3);
    await waitFor(() => { expect([title(), isOff(''), focused()]).toEqual(['메뉴 c', [false, false], '']); });
  });

  it('N4: also where that menu has moved on from its start, with unsaved input that stays', async () => {
    await openLayout(PAIRED);
    type('', 'draft');
    // The start of the menu is another address than the one shown.
    await act(async () => { host.setPage({ part: 'x' }); });
    await settle();
    await select('p1');
    expect(isOff('')).toEqual([true, true]);
    await search('a');
    await waitFor(() => { expect([isOff(''), focused(), note('').value]).toEqual([[false, false], '', 'draft']); });
  });

  /** Two copies of a menu, `p1` and `p2`, beside another; the first one is closed and the menu is opened again in the place of the second, `times` over. Its last id. */
  const COPIES: Sheet = { ...layout(['a', 'item', 'item', 'c'], row([40, 60], group('p0'), column([33, 33, 34], group('p1'), group('p2'), group('p3')))) };
  COPIES.panes = COPIES.panes.map((one, index) => (one.screen && (index === 1 || index === 2) ? { ...one, screen: { ...one.screen, params: { itemId: one.id } } } : one));
  const over = async (itemId: string) => { await act(async () => { main.setSide({ ...at('item'), params: { itemId } }); }); await settle(); return main.sides[0].id; };
  const replaceSecond = async (times: number) => {
    await openLayout(COPIES);
    await act(async () => { main.closeSide('p1'); });
    await settle();
    let last = '';
    for (let i = 0; i < times; i += 1) last = await over(`new${i}`);
    expect(last).not.toBe('p2');
    act(() => { note(last).focus(); });
    return last;
  };
  const jump = async (steps: number) => { await go(() => { window.history.go(steps); }); await settle(); };
  const reload = async (panes: number) => { cleanup(); mount(); await ready(panes); await settle(); };

  it.each([1, 2])('L1, L3: a jump back over %d openings in the place of the second copy of a menu gives the focus to that copy', async times => {
    await replaceSecond(times);
    await jump(-1 - times);
    expect([main.sides.map(({ id }) => id), focused()]).toEqual([['p1', 'p2', 'p3'], 'p2']);
  });

  it.each([1, 2])('L9: a jump back over %d openings in the place of the second copy brings it back to its own group, and the maximize stays on that', async times => {
    const last = await replaceSecond(times);
    await click(button(last));
    act(() => { note(last).focus(); });
    await jump(-1 - times);
    expect([seen(), maximized(), focused()]).toEqual([['p2'], [true], 'p2']);
    await click(button('p2'));
    expect(groupsNow()).toEqual([['p0'], ['p1'], ['p2'], ['p3']]);
  });

  it('L2: a jump forward gives the focus of a copy to the opening in its place only', async () => {
    const last = await replaceSecond(1);
    await jump(-2);
    await jump(2);
    expect(focused()).toBe(last);
    await jump(-2);
    act(() => { note('p1').focus(); });
    await jump(2);
    expect([main.sides[0].id, focused() === last]).toEqual([last, false]);
  });

  it('L4: after a reload a jump back to two copies gives the focus to the one in the place that had it, and forward again', async () => {
    const last = await replaceSecond(1);
    await reload(3);
    act(() => { note(last).focus(); });
    await jump(-2);
    expect([main.sides.map(({ id }) => id), focused()]).toEqual([['p1', 'p2', 'p3'], 'p2']);
    await jump(2);
    expect(focused()).toBe(last);
  });

  it.each(['p3', ''])('L11: a jump back over a replacement leaves the focus in the screen that has it (%j), also when a control that takes no focus was pressed in the replaced one', async stays => {
    const last = await replaceSecond(1);
    act(() => { note(stays).focus(); });
    fireEvent.pointerDown(note(last));
    await jump(-1);
    expect([main.sides.map(({ id }) => id), focused()]).toEqual([['p2', 'p3'], stays]);
  });

  // As a screen reader or a script of a menu moves it: no press, no key, after the address is taken and before its screens are drawn.
  it.each<[string, () => HTMLElement]>([
    ['a link of the shell', () => screen.getByRole('link', { name: '본문으로 건너뛰기' })], ['an input of the first screen', () => note('')],
    ['the first screen itself', () => pane('')], ['an input of another side screen', () => note('p3')], ['the dock tab of a screen that stays', () => tabOf('p3')],
  ])('L12: a focus that moves to %s before the screens are drawn stays there', async (_name, to) => {
    const last = await replaceSecond(1);
    act(() => { note(last).focus(); });
    window.addEventListener('popstate', () => { to().focus(); }, { once: true });
    await jump(-1);
    expect([main.sides.map(({ id }) => id), document.activeElement === to()]).toEqual([['p2', 'p3'], true]);
  });

  it('L13: Back and Forward before the page is drawn leave the focus in the screen of the last address', async () => {
    const last = await replaceSecond(3);
    const popped = () => new Promise(resolve => { window.addEventListener('popstate', resolve, { once: true }); });
    act(() => { note(last).focus(); });
    await act(async () => {
      for (const steps of [-3, 1]) { const arrived = popped(); window.history.go(steps); await arrived; }
    });
    await settle();
    const [{ id }] = main.sides;
    expect([['p2', last].includes(id), focused()]).toEqual([false, id]);
  });

  it('L14: an opening in a tab that is left in the same event takes no focus in the shown one, whose screen has the same id', async () => {
    await openLayout(COPIES);
    const { tab: shown, sides } = main, { url } = host;
    await act(async () => { main.activate('other', '/mars/a?v=1', sides); });
    await settle();
    const openThere = main.setSide;
    await act(async () => { main.activate(shown!, url, sides); });
    await settle();
    act(() => { note('').focus(); });
    let opened = false;
    await act(async () => {
      main.activate('other', '/mars/a?v=1', sides);
      opened = openThere({ ...sides[0].screen, query: '?v=1&tag=x' });
      main.activate(shown!, url, sides);
    });
    await settle();
    expect([opened, main.tab, focused()]).toEqual([true, shown, '']);
  });

  it('L15: a shell that is hidden and shown again asks for no focus that it has given already', async () => {
    window.history.replaceState(null, '', '/mars/a?v=1');
    const shell = (mode: 'visible' | 'hidden') => <><button type="button">바깥</button><Activity mode={mode}>{app()}</Activity></>;
    const view = render(shell('visible'));
    await screen.findAllByRole('heading', { level: 1 });
    await beside('b');
    expect(focused()).toBe(newest());
    const outside = screen.getByRole('button', { name: '바깥' });
    act(() => { outside.focus(); });
    view.rerender(shell('hidden'));
    await settle();
    view.rerender(shell('visible'));
    await settle();
    expect(document.activeElement).toBe(outside);
  });

  it('L17: an opening made as another one is accepted is the one that has the focus', async () => {
    await start('/mars/a?v=1');
    await act(async () => { main.setSide(at('b'), { onWritten: () => { main.setSide(at('c')); } }); });
    await settle();
    expect([main.sides.map(({ screen: { menuId } }) => menuId), focused()]).toEqual([['c'], newest()]);
  });

  /** The shell with a button of the host outside of it, and a part of the host drawn before it. */
  const hosted = (mode: 'visible' | 'hidden', before?: ReactNode) => <><button type="button">바깥</button><Activity mode={mode}>{app(session, { before })}</Activity></>;
  it('L19: a shell that is hidden as it opens a screen does not take the focus when it is shown again', async () => {
    window.history.replaceState(null, '', '/mars/a?v=1');
    const view = render(hosted('visible'));
    await screen.findAllByRole('heading', { level: 1 });
    const outside = screen.getByRole('button', { name: '바깥' });
    await act(async () => { main.setSide(at('b'), { onWritten: () => { view.rerender(hosted('hidden')); outside.focus(); } }); });
    await settle();
    view.rerender(hosted('visible'));
    await settle();
    expect([main.sides.length, document.activeElement === outside]).toEqual([1, true]);
  });

  it('L22: a shell that has come back gives the focus to what is opened then', async () => {
    window.history.replaceState(null, '', '/mars/a?v=1');
    const view = render(hosted('visible'));
    await screen.findAllByRole('heading', { level: 1 });
    for (const mode of ['hidden', 'visible'] as const) { view.rerender(hosted(mode)); await settle(); }
    act(() => { screen.getByRole('button', { name: '바깥' }).focus(); });
    await beside('b');
    expect([main.sides.length, focused()]).toEqual([1, newest()]);
  });

  it('L20: a screen that a part of the host opens in its first layout effect has the focus', async () => {
    window.history.replaceState(null, '', '/mars/a?v=1');
    let opened = false;
    function Opener() {
      const { setSide } = useMainTab();
      useLayoutEffect(() => { if (!opened) opened = setSide(at('b')); }, [setSide]);
      return null;
    }
    render(app(session, { before: <Opener /> }));
    await screen.findAllByRole('heading', { level: 1 });
    await settle();
    expect([opened, focused()]).toEqual([true, newest()]);
  });

  it.each([false, true])('L10: a closed screen that a jump back brings leaves the focus of the one opened later in a cell of its own (after a reload: %s)', async after => {
    await openLayout({ ...COPIES, panes: [COPIES.panes[0], { ...COPIES.panes[0], id: 'p1', screen: at('b') }, { ...COPIES.panes[3], id: 'p2' }, COPIES.panes[3]] });
    await act(async () => { main.closeSide('p1'); });
    await settle();
    await beside('b');
    const last = newest();
    expect(main.sides).toHaveLength(3);
    if (after) await reload(4);
    act(() => { note(last).focus(); });
    await jump(-2);
    expect([main.sides.map(({ id }) => id), focused() === 'p1']).toEqual([['p1', 'p2', 'p3'], false]);
  });

  it('L5: after a reload Back to the only copy gives it the focus', async () => {
    await openLayout({ ...COPIES, panes: [COPIES.panes[0], COPIES.panes[1], { ...COPIES.panes[3], id: 'p2' }], tree: THREE.tree });
    const last = await over('new');
    await reload(3);
    act(() => { note(last).focus(); });
    await jump(-1);
    expect([main.sides.map(({ id }) => id), focused()]).toEqual([['p1', 'p2'], 'p1']);
  });

  it('L7: after a reload and one more opening in its place, a jump back over both to the only copy gives it the focus', async () => {
    await openLayout({ ...COPIES, panes: [COPIES.panes[0], COPIES.panes[1], { ...COPIES.panes[3], id: 'p2' }], tree: THREE.tree });
    await over('new');
    await reload(3);
    const last = await over('newer');
    act(() => { note(last).focus(); });
    await jump(-2);
    expect([main.sides.map(({ id }) => id), focused()]).toEqual([['p1', 'p2'], 'p1']);
  });

  it('L6: of two openings in one event the last one has the focus', async () => {
    await openLayout(APART);
    await besideTwice('c', 'news');
    expect([main.sides.map(({ screen }) => screen.menuId), focused()]).toEqual([['b', 'b', 'c', 'news'], newest()]);
  });

  it('N4a: the first screen stays behind when the browser drops the write of its pick', async () => {
    await openLayout(PAIRED);
    await act(async () => { host.setPage({ part: 'x' }); });
    await settle();
    await select('p1');
    vi.spyOn(window.history, 'pushState').mockImplementationOnce(() => {});
    await search('a');
    await settle();
    expect(isOff('')).toEqual([true, true]);
  });

  it.each<[string, boolean]>([['머무르기', false], ['변경 버리고 이동', true]])('N4b: the first screen stays behind while a question holds its pick, and «%s» decides', async (answer, comes) => {
    const Draft = () => { const [on, setOn] = useState(false); useUnsavedGuard(on, { leaves: 'address', onDiscard: () => { setOn(false); } }); return <button type="button" onClick={() => { setOn(true); }}>draft</button>; };
    inPage.draw = name => name === 'a' && <Draft />;
    await openLayout(PAIRED);
    // The way back is no part of the place, so the menu's start is the place that is shown, at another address.
    await act(async () => { host.setPage({ returnTo: '/mars/b' }); });
    await settle();
    await click(within(pane('')).getByRole('button', { name: 'draft' }));
    await select('p1');
    expect(isOff('')).toEqual([true, true]);
    await search('a');
    const question = await screen.findByRole('alertdialog');
    expect(isOff('')).toEqual([true, true]);
    await click(within(question).getByRole('button', { name: answer }));
    await settle();
    expect(isOff('')).toEqual([!comes, !comes]);
    if (comes) expect(focused()).toBe('');
  });

  it('B18: a reload gives no focus and no maximize', async () => {
    await openLayout(APART);
    cleanup();
    mount();
    await ready(3);
    await settle();
    expect([seen(), document.activeElement === document.body]).toEqual([['', 'p1', 'p2'], true]);
  });

  it('X1: Escape in the screen in front ends the maximize also when another one of its group was maximized', async () => {
    await openLayout(PAIRED);
    await click(button(''));
    await select('p1');
    expect([seen(), maximized()]).toEqual([['p1'], [true]]);
    act(() => { note('p1').focus(); });
    await act(async () => { fireEvent.keyDown(note('p1'), { key: 'Escape' }); });
    await settle();
    expect([seen(), document.activeElement === button('p1')]).toEqual([['p1', 'p2'], true]);
  });

  it('X3: the maximize stays on the group when one of its screens closes, the maximized one too', async () => {
    await openLayout(layout(['a', 'b', 'c', 'c'], row([50, 50], group('p0', 'p1'), column([50, 50], group('p2'), group('p3')))));
    await select('p1');
    await click(button('p1'));
    act(() => { closeOf('p1').focus(); });
    await click(closeOf('p1'));
    await waitFor(() => { expect([seen(), maximized(), focused()]).toEqual([[''], [true], '']); });
  });

  it('a divider that keeps the focus while the panes are arranged anew leaves it to the pane that is beside it then', async () => {
    await openLayout(layout(['a', 'b', 'c'], row([34, 33, 33], group('p0'), group('p1'), group('p2'))));
    const divider = [...document.querySelectorAll<HTMLElement>('[data-pane-dock] [data-dock-separator]')].at(-1)!;
    act(() => { divider.focus(); });
    await arrange(row([34, 33, 33], group('p2'), group('p0'), group('p1')));
    expect([document.activeElement === divider, divider.getAttribute('aria-controls')]).toEqual([true, 'platform-main platform-side-p1']);
    await act(async () => { main.closeSide('p2'); });
    await settle();
    await waitFor(() => { expect(focused()).toBe(''); });
  });

  it('X4: the maximize ends as one group is left, and the focus stays where it is', async () => {
    await openLayout(APART);
    await click(button(''));
    act(() => { note('').focus(); });
    await arrange(row([50, 50], group('p0', 'p1'), group('p2')));
    await act(async () => { main.closeSide('p2'); });
    await settle();
    expect([groupsNow().length, document.activeElement === note('')]).toEqual([1, true]);
  });

  it('X5: another tab of the enlarged group keeps the maximize', async () => {
    await openLayout(PAIRED);
    await click(button(''));
    await select('p1');
    await select('p0');
    expect([seen(), maximized()]).toEqual([[''], [true]]);
  });

  it('N2: Back to another menu in the cell that has the focus gives it to that screen, and the maximize stays', async () => {
    await openLayout(layout(['a', 'b'], column([50, 50], group('p0'), group('p1'))));
    await beside('c');
    const opened = newest();
    await click(button(opened));
    act(() => { note(opened).focus(); });
    await go(() => { window.history.back(); });
    await settle();
    expect([seen(), focused(), maximized()]).toEqual([['p1'], 'p1', [true]]);
  });

  it('N2: with the focus on a link of the shell it only keeps the maximize', async () => {
    await openLayout(layout(['a', 'b'], column([50, 50], group('p0'), group('p1'))));
    await beside('c');
    const opened = newest();
    expect(main.sides).toHaveLength(1);
    await click(button(opened));
    act(() => { skip().focus(); });
    await go(() => { window.history.back(); });
    await settle();
    expect([seen(), focused(), maximized()]).toEqual([['p1'], '본문으로 건너뛰기', [true]]);
  });

  it('B19: a screen opened in the place of one with unsaved input has the focus once the question is answered', async () => {
    await openLayout(layout(['a', 'b'], column([50, 50], group('p0'), group('p1'))));
    type('p1', 'draft');
    act(() => { note('').focus(); });
    await beside('c');
    expect(main.sides.map(({ id }) => id)).toEqual(['p1']);
    await click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '변경 버리고 이동' }));
    await waitFor(() => { expect([seen(), focused()]).toEqual([['', newest()], newest()]); });
    expect(newest()).not.toBe('p1');
  });

  it('X6: a narrow window ends the maximize, and the focus stays where it is', async () => {
    await openLayout(THREE);
    await click(button('p1'));
    act(() => { note('p1').focus(); });
    await narrow(500);
    expect([seen(), document.activeElement === note('p1')]).toEqual([['p1'], true]);
    await narrow(1200);
    expect([seen(), document.activeElement === note('p1')]).toEqual([['', 'p1', 'p2'], true]);
  });

  it('a focus that nobody has as the maximize ends by itself goes to the tab of the screen that was maximized', async () => {
    await openLayout(THREE);
    await click(button('p1'));
    act(() => { (document.activeElement as HTMLElement).blur(); });
    await narrow(500);
    expect(document.activeElement).toBe(tabOf('p1'));
  });

  it('a focus on the tab of a screen goes to its card as the dock gives way to a plain pair', async () => {
    await openLayout(THREE);
    act(() => { tabOf('p2').focus(); });
    await act(async () => { main.closeSide('p1'); });
    await settle();
    expect([document.querySelector('[data-pane-dock]'), document.activeElement]).toEqual([null, pane('p2')]);
  });

  describe('and an approval review over the screens', () => {
    let openReview: ContextType<typeof OpenApprovalReview>;
    const Reviewer = () => { openReview = useContext(OpenApprovalReview); return null; };
    const review = async (saved: Sheet, before: () => Promise<void> = async () => {}) => {
      inPage.draw = name => name === 'a' && <Reviewer />;
      await openLayout(saved);
      await before();
      const view = testSavedView({ id: 'v1', kind: 'menu-view', menuId: 'a', page: [], chartOptions: {}, layout: null, panels: [], context: {} } as never) as never;
      act(() => {
        openReview!({
          proposal: { view, reason: '열 수 없는 뷰' }, requester: 'u9', origin: { visit: host.visit, entry: host.appliedUrl },
          parts: REVIEW_PARTS, frame: { scope: 'MEM', canDecide: true, canApprove: true, canWithdraw: false, onAction: async () => ({ ok: true as const, value: null }) },
        });
      });
      act(() => { closeButton().focus(); });
    };
    const closeButton = () => within(screen.getByRole('region', { name: '승인 검토' })).getByRole('button', { name: /닫기/ });
    const framed = async () => { await act(async () => { await new Promise(done => { requestAnimationFrame(() => { setTimeout(done, 0); }); }); }); await settle(); };
    /** A click without a press, as when the review closes by itself. */
    const closes = async (meanwhile: () => void = () => {}) => {
      fireEvent.click(closeButton());
      meanwhile();
      await framed();
    };

    it.each<[string, number]>([['wide', 1200], ['narrow', 500]])('A10, B6: a menu picked under it has the focus once it closes (%s)', async (_, px) => {
      width = px;
      await review(APART);
      await search('b');
      await closes();
      expect([isOff('p1'), focused()]).toEqual([[false, false], 'p1']);
    });

    it('B7: without a request the first screen has it', async () => {
      await review(APART);
      await closes();
      expect(focused()).toBe('');
    });

    it('B8: a focus that the person moved meanwhile stays', async () => {
      await review(APART);
      await closes(() => { act(() => { skip().focus(); }); });
      expect(focused()).toBe('본문으로 건너뛰기');
    });

    it.each<[string, number, Sheet, () => Promise<void>, string]>([
      ['narrow', 500, APART, async () => {}, ''],
      ['narrow, with a side screen in front', 500, APART, async () => { await select('p2'); }, 'p2'],
      ['in the enlarged group', 1200, PAIRED, async () => { await select('p1'); await click(button('p1')); }, 'p1'],
    ])('B9: a press on its button after a pick ends the request, and the focus is in the screen that is shown (%s)', async (_, px, saved, before, front) => {
      width = px;
      await review(saved, before);
      await search('b');
      await userEvent.click(closeButton());
      await framed();
      expect([seen(), focused()]).toEqual([[front], front]);
    });
  });
});

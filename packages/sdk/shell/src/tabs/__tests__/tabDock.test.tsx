import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PaneScreen } from '@ap/kernel/host';
import type { Board, LayoutNode, Sheet } from '../../board/boardModel';
import { cards, click, eachTabsApp, go, host, main, search, session, settle, start, title } from './test-support';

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
  localStorage.setItem(KEY, JSON.stringify({ v: saved.panes.length > 4 ? 3 : 2, activeSheetId: saved.id, sheets: [saved] } satisfies Board));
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
  const side = entry.apTab.side.map((one: { id: string }) => ({ ...one, id: one.id.replace('p1', 'again') }));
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
    expect((JSON.parse(localStorage.getItem(KEY)!) as Board).sheets).toEqual([THREE]);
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
    localStorage.setItem(KEY, JSON.stringify({ v: 2, activeSheetId: 's1', sheets: [layout(['a', 'b'], row([30, 70], group('p0'), group('p1')))] } satisfies Board));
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
    const [stored] = (JSON.parse(localStorage.getItem(KEY)!) as Board).sheets;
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
    expect(document.activeElement).toBe(pane(''));
  });

  it('Delete on its tab closes it, and the first screen has no such key', async () => {
    await openLayout(THREE);
    act(() => { tabOf('p0').focus(); });
    await act(async () => { fireEvent.keyDown(tabOf('p0'), { key: 'Delete' }); });
    await settle();
    expect(main.sides).toHaveLength(2);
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
  ['its own tab goes to the screen that takes its place', THREE, 'again', () => pane('p1')],
  ['the tab of another screen stays', THREE, 'p2', () => tabOf('p2')],
  ['its own tab in a group with another goes to the screen that takes its place', layout(['a', 'b', 'c'], row([50, 50], group('p0', 'p1'), group('p2'))), 'again', () => pane('p1')],
  ['its own tab, reached with the keyboard from another screen, goes to the screen that takes its place', THREE, 'again', () => pane('p1'), ''],
  ['the tab of another screen, reached with the keyboard from it, stays', THREE, 'p2', () => tabOf('p2'), 'again'],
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
  ['the dock tab of the screen that goes away', 'again', () => tabOf('again'), 'p1'],
  ['the screen that goes away', 'again', () => note('again'), 'p1'],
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
    await select('again');
    act(() => { note('again').focus(); });
    expect(seen()).toEqual(['again']);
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
    width = px;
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

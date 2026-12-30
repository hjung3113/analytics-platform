import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { DockLayout } from '../DockLayout';
import { preloadDockEngine } from '../engineChunk';
import type { DockPlace } from '../dockTypes';
import type { DockNode } from '../schema';
import { column, group, installResizeObserver, mountDock, row } from './harness';

let sizes: ReturnType<typeof installResizeObserver>;
let places: readonly DockPlace[] = [];
const outside = { elementId: (id: string) => `card-${id}`, onPlaces: (next: readonly DockPlace[]) => { places = next; } };
/** The content of each panel, in an order that is not the one of the layout. */
function drawCards(ids: string[], inner: (id: string) => string = id => `<button>${id}1</button><button>${id}2</button>`) {
  const host = document.createElement('div');
  host.id = 'cards';
  host.innerHTML = `${ids.map(id => `<section id="card-${id}" tabindex="-1">${inner(id)}</section>`).join('')}<button>after</button>`;
  document.body.append(host);
}
const before = () => { const button = document.createElement('button'); button.textContent = 'before'; document.body.prepend(button); };
const hide = (...ids: string[]) => { for (const id of ids) document.getElementById(`card-${id}`)!.hidden = true; };
const mount = async (layout: DockNode, options: { ids?: string[]; maximized?: string; minimum?: { width: number; height: number } } = {}) => {
  const dock = mountDock({ layout, ids: options.ids, maximized: options.maximized, props: { outside, minPanelSize: options.minimum } });
  await screen.findAllByRole('tab');
  // The content stands after the layout in the page.
  document.body.append(document.getElementById('cards')!);
  return dock.controls;
};
const tab = (id: string) => document.querySelector<HTMLElement>(`[data-tab-panel-id="${id}"]`)!;
const at = () => { const now = document.activeElement as HTMLElement; return now.dataset.tabPanelId ? `tab ${now.dataset.tabPanelId}` : now.id || now.textContent; };
/** Where Tab goes from here; the browser's own step inside a card is «browser». */
const step = (shiftKey = false) => {
  const left = fireEvent.keyDown(document.activeElement!, { key: 'Tab', shiftKey });
  return left ? 'browser' : at();
};
const from = (text: string) => { act(() => { [...document.querySelectorAll('button')].find(one => one.textContent === text)!.focus(); }); };

beforeEach(() => { sizes = installResizeObserver(); places = []; });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); sizes.restore(); document.body.replaceChildren(); vi.useRealTimers(); });

it('draws empty places, names the element of each panel and says which places are in front', async () => {
  drawCards(['c', 'a', 'b']);
  const dock = await mount(row([50, 50], group(['a']), group(['b', 'c'])));
  expect(document.querySelectorAll('[data-dock-panel], [data-testid^="content-"]')).toHaveLength(0);
  expect(tab('a').getAttribute('aria-controls')).toBe('card-a');
  const seen = () => places.map(({ panelId, visible, lone }) => [panelId, visible, lone]);
  expect(seen()).toEqual([['a', true, true], ['b', true, false], ['c', false, false]]);
  fireEvent.keyDown(tab('b'), { key: 'ArrowRight' });
  expect(seen()).toEqual([['a', true, true], ['b', false, false], ['c', true, false]]);
  dock.setMaximized('a');
  expect(seen()).toEqual([['a', true, true], ['b', false, false], ['c', false, false]]);
});

it('says the places in the commit that first draws the layout, once the engine is there', async () => {
  await preloadDockEngine();
  // A browser reports a size only after the commit.
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  drawCards(['a', 'b']);
  mountDock({ layout: row([50, 50], group(['a']), group(['b'])), ids: ['a', 'b'], props: { outside } });
  expect(places.map(({ panelId, visible }) => [panelId, visible])).toEqual([['a', true], ['b', true]]);
});

it('keeps a row too narrow for its panels in place, for a card would not follow its scroll', async () => {
  drawCards(['a', 'b']);
  await mount(row([50, 50], group(['a']), group(['b'])), { ids: ['a', 'b'], minimum: { width: 220, height: 150 } });
  sizes.resize(306, 400);
  expect(document.querySelectorAll('[data-dock-split]')).toHaveLength(1);
  expect(document.querySelectorAll('[data-dock-scrolls]')).toHaveLength(0);
});

it('names the elements of the panels on both sides of a handle', async () => {
  drawCards(['a', 'b']);
  await mount(row([50, 50], group(['a']), group(['b'])), { ids: ['a', 'b'] });
  expect((await screen.findByRole('separator')).getAttribute('aria-controls')).toBe('card-a card-b');
});

it('leaves the page after the last one where nothing follows, past the content that stands later in the page', async () => {
  drawCards(['b', 'a']);
  await mount(row([50, 50], group(['a']), group(['b'])), { ids: ['a', 'b'] });
  document.querySelector('#cards > button')!.remove();
  document.getElementById('cards')!.append(document.getElementById('card-a')!);
  from('b2');
  const off = () => ['card-a', 'card-b'].map(id => document.getElementById(id)!.hasAttribute('inert'));
  expect([step(), off()]).toEqual(['browser', [true, false]]);
  await act(async () => { await new Promise(resolve => { setTimeout(resolve, 0); }); });
  expect(off()).toEqual([false, false]);
});

it('walks forward from a tab through its card to the next tab, and out after the last one', async () => {
  drawCards(['c', 'a', 'b', 'd']);
  hide('d');
  await mount(row([50, 50], group(['a']), column([50, 50], group(['b', 'd']), group(['c']))), { ids: ['a', 'b', 'c', 'd'] });
  act(() => { tab('a').focus(); });
  const walk: (string | null)[] = [];
  for (const id of ['a', 'b', 'c']) { walk.push(step(), step()); from(`${id}2`); walk.push(step()); }
  expect(walk).toEqual(['a1', 'browser', 'tab b', 'b1', 'browser', 'tab c', 'c1', 'browser', 'after']);
});

it('walks back through the cards to their tabs, and out before the first one', async () => {
  before();
  drawCards(['c', 'a', 'b', 'd']);
  hide('d');
  await mount(row([50, 50], group(['a']), column([50, 50], group(['b', 'd']), group(['c']))), { ids: ['a', 'b', 'c', 'd'] });
  from('c2');
  const walk: (string | null)[] = [];
  for (const id of ['c', 'b', 'a']) { walk.push(step(true)); from(`${id}1`); walk.push(step(true), step(true)); }
  expect(walk).toEqual(['browser', 'tab c', 'b2', 'browser', 'tab b', 'a2', 'browser', 'tab a', 'before']);
});

it('stops at a card that has nothing to stop at', async () => {
  drawCards(['a', 'b'], id => (id === 'a' ? 'nothing here' : '<button>b1</button>'));
  await mount(row([50, 50], group(['a']), group(['b'])), { ids: ['a', 'b'] });
  act(() => { tab('a').focus(); });
  expect([step(), step(), step(true), step(true)]).toEqual(['card-a', 'tab b', 'card-a', 'tab a']);
});

it('leaves a key that something in the card took, and one in what the card opened elsewhere', async () => {
  drawCards(['a', 'b']);
  await mount(row([50, 50], group(['a']), group(['b'])), { ids: ['a', 'b'] });
  const last = [...document.querySelectorAll('button')].find(one => one.textContent === 'a2')!;
  last.addEventListener('keydown', event => { event.preventDefault(); });
  from('a2');
  fireEvent.keyDown(last, { key: 'Tab' });
  expect(at()).toBe('a2');
});

function Nested() {
  return <DockLayout label="inner" separatorLabel={() => 'size'} panels={['x', 'y'].map(id => ({ id, title: id, render: () => <button type="button">{`in ${id}`}</button> }))}
    layout={row([50, 50], group(['x']), group(['y']))} onLayoutChange={() => {}} />;
}

it('takes the step out of a dock inside a card to the next tab', async () => {
  before();
  drawCards(['b', 'a'], id => (id === 'a' ? '<div id="nested"></div>' : '<button>b1</button>'));
  render(<I18nProvider><Nested /></I18nProvider>, { container: document.getElementById('nested')! });
  await mount(row([50, 50], group(['a']), group(['b'])), { ids: ['a', 'b'] });
  await screen.findByText('in y');
  from('in y');
  expect(step()).toBe('tab b');
  act(() => { tab('x').focus(); });
  expect(step(true)).toBe('tab a');
});

it('ends the maximize by Escape from inside a card', async () => {
  drawCards(['a', 'b']);
  const dock = await mount(row([50, 50], group(['a']), group(['b'])), { ids: ['a', 'b'], maximized: 'a' });
  from('a1');
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  expect([dock.current().maximized, at()]).toEqual([null, 'a1']);
});

it('says that a tab is dragged from the moment after the browser took it until it is let go', async () => {
  drawCards(['a', 'b']);
  await mount(row([50, 50], group(['a']), group(['b'])), { ids: ['a', 'b'] });
  const root = document.querySelector('[data-dock-layout]')!;
  vi.useFakeTimers();
  fireEvent.dragStart(tab('a'), { dataTransfer: { setData: () => {}, effectAllowed: '' } });
  // A page that changes under the pointer while the drag starts ends it at once.
  expect(root.hasAttribute('data-dock-dragging')).toBe(false);
  act(() => { vi.runAllTimers(); });
  expect(root.hasAttribute('data-dock-dragging')).toBe(true);
  fireEvent.dragEnd(tab('a'));
  expect(root.hasAttribute('data-dock-dragging')).toBe(false);
});

it.each([
  { narrow: true, visible: ['b'] },
  { narrow: false, visible: ['a', 'b'] },
])('reports places for narrow=$narrow before observer delivery', async ({ narrow, visible }) => {
  await preloadDockEngine();
  sizes.restore();
  sizes = installResizeObserver({ deferred: true });
  const reports: string[][] = [];
  mountDock({
    layout: row([50, 50], group(['a']), group(['b'])),
    ids: ['a', 'b'],
    props: { narrow, currentPanelId: 'b', outside: { ...outside, onPlaces: next => { reports.push(next.filter(place => place.visible).map(place => place.panelId)); } } },
  });
  expect(reports[0]).toEqual(visible);
  sizes.resize(0, 500);
  expect(reports.at(-1)).toEqual(visible);
});

it.each([
  { name: 'Tab from a tab into its card', from: () => tab('b'), key: { key: 'Tab' }, to: 'b1' },
  { name: 'Tab from a card to the next tab', from: 'a2', key: { key: 'Tab' }, to: 'tab b' },
  { name: 'Shift+Tab from a card to its tab', from: 'b1', key: { key: 'Tab', shiftKey: true }, to: 'tab b' },
  { name: 'an arrow to the next tab of a group', from: () => tab('b'), key: { key: 'ArrowRight' }, to: 'tab c' },
])('shows what $name reaches in a wide area, and moves it sideways only', async ({ from: start, key, to }) => {
  drawCards(['a', 'b', 'c']);
  await mount(row([50, 50], group(['a']), group(['b', 'c'])));
  const area = document.createElement('div');
  area.dataset.dockRevealX = '';
  document.body.append(area);
  area.append(document.querySelector('[data-dock-layout]')!.parentElement!, document.getElementById('cards')!);
  Object.defineProperties(area, { clientWidth: { value: 400 }, scrollWidth: { value: 800 } });
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    return this === area ? new DOMRect(0, 0, 400, 300) : new DOMRect(380 - area.scrollLeft, -500, 60, 20);
  });
  act(() => { (typeof start === 'function' ? start() : [...document.querySelectorAll('button')].find(one => one.textContent === start)!).focus({ preventScroll: true }); });
  expect(area.scrollLeft).toBe(0);
  fireEvent.keyDown(document.activeElement!, key);
  expect(at()).toBe(to);
  expect(area.scrollLeft).toBe(40);
  expect(area.scrollTop).toBe(0);
});

it.each([
  { name: 'Tab to the next group', from: () => from('in x'), shiftKey: false, to: 'tab y', line: 0, moved: 380 },
  { name: 'Shift+Tab to the group before', from: () => { act(() => { tab('y').focus(); }); }, shiftKey: true, to: 'in x', line: 380, moved: 0 },
])('moves the line of a dock inside a card before the area around it: $name', async ({ from: start, shiftKey, to, line: at0, moved }) => {
  drawCards(['a', 'b'], id => (id === 'a' ? '<div id="nested"></div>' : '<button>b1</button>'));
  render(<I18nProvider><Nested /></I18nProvider>, { container: document.getElementById('nested')! });
  await mount(row([50, 50], group(['a']), group(['b'])), { ids: ['a', 'b'] });
  await screen.findByText('in y');
  const area = document.createElement('div');
  area.dataset.dockRevealX = '';
  document.body.append(area);
  area.append(document.querySelector('[data-dock-layout]:not(#nested *)')!.parentElement!, document.getElementById('cards')!);
  const line = document.querySelector<HTMLElement>('#nested [data-dock-split]')!;
  line.dataset.dockScrolls = '';
  line.style.overflowX = 'auto';
  Object.defineProperties(area, { clientWidth: { value: 600 }, scrollWidth: { value: 1200 } });
  Object.defineProperties(line, { clientWidth: { value: 300 }, scrollWidth: { value: 680 } });
  // The line stands at 100 to 400 px in the area. Its groups are 280 px wide, 400 px apart.
  const groups = [tab('x'), tab('y')].map(one => one.closest('[data-dock-group]')!);
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this === area) return new DOMRect(0, 0, 600, 300);
    if (this === line) return new DOMRect(100 - area.scrollLeft, 0, 300, 300);
    const second = groups[1]!.contains(this) || this.textContent === 'in y';
    return new DOMRect(100 + (second ? 400 : 0) - line.scrollLeft - area.scrollLeft, 0, 280, 300);
  });
  start();
  line.scrollLeft = at0;
  area.scrollLeft = 50;
  const pressed = document.activeElement!;
  fireEvent.keyDown(pressed, { key: 'Tab', shiftKey });
  expect(at()).toBe(to);
  fireEvent.keyUp(document.activeElement!, { key: 'Tab', shiftKey });
  expect([line.scrollLeft, area.scrollLeft]).toEqual([moved, 50]);
});

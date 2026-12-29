import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Activity } from 'react';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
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

it('takes the step out of a dock inside a card to the next tab', async () => {
  function Nested() {
    return <DockLayout label="inner" separatorLabel={() => 'size'} panels={['x', 'y'].map(id => ({ id, title: id, render: () => <button type="button">{`in ${id}`}</button> }))}
      layout={row([50, 50], group(['x']), group(['y']))} onLayoutChange={() => {}} />;
  }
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
  { name: 'narrow first report precedes a deferred observer', width: 350, visible: ['b'] },
  { name: 'zero after a wide measurement keeps the wide arrangement', width: 900, visible: ['a', 'b'] },
  { name: 'an unavailable first width still reports a wide arrangement', width: 0, visible: ['a', 'b'] },
])('$name', async ({ width, visible }) => {
  await preloadDockEngine();
  sizes.restore();
  sizes = installResizeObserver({ deferred: true });
  const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, width, 500));
  onTestFinished(() => { rect.mockRestore(); });
  const reports: string[][] = [];
  mountDock({
    layout: row([50, 50], group(['a']), group(['b'])),
    ids: ['a', 'b'],
    props: { stackBelow: 700, currentPanelId: 'b', outside: { ...outside, onPlaces: next => { reports.push(next.filter(place => place.visible).map(place => place.panelId)); } } },
  });
  expect(reports[0]).toEqual(visible);
  sizes.resize(0, 500);
  expect(reports.at(-1)).toEqual(visible);
});

it('remeasures a revealed dock before reporting any changed places', async () => {
  await preloadDockEngine();
  sizes.restore();
  sizes = installResizeObserver({ deferred: true });
  let width = 900;
  const box = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 0, width, 500));
  onTestFinished(() => { box.mockRestore(); });
  const reports: string[][] = [];
  const layout = row([50, 50], group(['a']), group(['b']));
  const report = { ...outside, onPlaces: (next: readonly DockPlace[]) => { reports.push(next.filter(place => place.visible).map(place => place.panelId)); } };
  const draw = (mode: 'visible' | 'hidden') => <I18nProvider><Activity mode={mode}><DockLayout label="dock" layout={layout}
    panels={[{ id: 'a', title: 'a', render: () => null }, { id: 'b', title: 'b', render: () => null }]}
    onLayoutChange={() => {}} separatorLabel={() => 'size'} stackBelow={700} currentPanelId="b" outside={report} /></Activity></I18nProvider>;
  const view = render(draw('visible'));
  expect(reports[0]).toEqual(['a', 'b']);
  view.rerender(draw('hidden'));
  reports.length = 0;
  width = 350;
  view.rerender(draw('visible'));
  expect(reports[0]).toEqual(['b']);
});

import { act, createEvent, fireEvent, screen, waitFor } from '@testing-library/react';
import { Activity } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { app, card, cards, click, eachTabsApp, go, host, main, open, otherPerson, row, search, settle, start, title } from './test-support';

/** Where each live tab comes back (#4523). The frames of a restore run only when a test asks for them; everything else keeps real time. */
const AREA = '[data-board-window-area]';
const MAIN = '#platform-main';
const SIDE = '[data-side-scroll]';
const port = (selector: string) => document.querySelector<HTMLElement>(selector)!;
const top = (selector = MAIN) => port(selector).scrollTop;
/** The person scrolls: jsdom fires no event for a written offset. */
const scroll = (to: number, selector = MAIN) => {
  fireEvent.wheel(port(selector));
  port(selector).scrollTop = to;
  fireEvent.scroll(port(selector));
};
/** The page or the browser moves a scrollport, without the person. */
const drift = (to: number, selector = MAIN) => { port(selector).scrollTop = to; fireEvent.scroll(port(selector)); };
const frames = (count = 3) => { for (let at = 0; at < count; at += 1) vi.advanceTimersByTime(17); };
const navigate = (address: string) => act(async () => { host.navigate(address); });
const beside = (menuId: string) => act(async () => { main.setSide({ menuId, params: {}, query: '?v=1' }); });
const back = () => go(() => { window.history.back(); });

/** Kernel brings a page the person comes to to its top by `scrollTo`, which jsdom does not have and the shared set-up only stubs. */
const scrollsForReal = () => { Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value(this: HTMLElement, to: ScrollToOptions) { if (to.top !== undefined) this.scrollTop = to.top; } }); };

const WIDE = 1200;
const NARROW = 600;
let areaWidth: number;
let reports: Set<() => void>;
/** Also while one screen is shown, when nothing measures the area. */
const resize = (width: number) => act(async () => { areaWidth = width; for (const report of reports) report(); });

/** A scrollport with only `room` to scroll, whose content is on its way until `arrive`. */
function loading(room: number, selector = MAIN) {
  const element = port(selector);
  let left = room;
  let at = Math.min(element.scrollTop, room);
  Object.defineProperty(element, 'scrollTop', { configurable: true, get: () => at, set: (to: number) => { at = Math.max(0, Math.min(to, left)); } });
  const busy = document.createElement('div');
  busy.setAttribute('aria-busy', 'true');
  element.append(busy);
  return { grow: (to: number) => { left = to; }, arrive: () => { busy.remove(); } };
}

eachTabsApp();
beforeEach(() => {
  scrollsForReal();
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
  areaWidth = WIDE;
  reports = new Set();
  vi.stubGlobal('ResizeObserver', class {
    private report: (() => void) | undefined;
    constructor(private callback: ResizeObserverCallback) {}
    observe(target: Element) {
      if (!target.matches(AREA)) return;
      this.report = () => { this.callback([{ target, contentRect: { width: areaWidth } } as ResizeObserverEntry], this as unknown as ResizeObserver); };
      reports.add(this.report);
    }
    unobserve() {}
    disconnect() { if (this.report) reports.delete(this.report); }
  });
  const measure = HTMLElement.prototype.getBoundingClientRect;
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return this.matches(AREA) ? { ...measure.call(this), width: areaWidth } : measure.call(this);
  });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

/** Tab a at 100 and tab b, the shown one, at 300. */
const twoTabs = async () => {
  await start('/mars/a?v=1');
  await open('b');
  scroll(300);
  await click(card('메뉴 a'));
  expect(top()).toBe(0);
  scroll(100);
  await click(card('메뉴 b'));
  frames();
};
const closer = (name: string) => card(name).parentElement!.querySelector<HTMLElement>('[data-tab-close]')!;

describe('another tab (#4523)', () => {
  it.each<[string, () => Promise<unknown>, string, number]>([
    ['its card', () => click(card('메뉴 a')), '메뉴 a', 100],
    ['its menu', () => click(row('a')), '메뉴 a', 100],
    ['Back', back, '메뉴 a', 100],
    ['Forward', async () => { await back(); frames(); await go(() => { window.history.forward(); }); }, '메뉴 b', 300],
    ['closing the shown one', () => click(closer('메뉴 b')), '메뉴 a', 100],
    ['the undo of a close', async () => { await click(closer('메뉴 b')); frames(); await click([...document.querySelectorAll<HTMLElement>('[data-toast-item] button')].find(one => one.textContent === '실행 취소')!); }, '메뉴 b', 300],
  ])('comes back where it was left, by %s', async (_way, move, name, offset) => {
    await twoTabs();
    expect(top()).toBe(300);
    await move();
    expect([title(), top()]).toEqual([name, offset]);
  });

  it.each<[string, () => Promise<unknown>, number]>([
    ['its card', () => click(card('메뉴 b')), 300],
    ['a jump back in the history', () => go(() => { window.history.go(-2); }), 0],
  ])('comes from a route without a menu by %s, as the shown one does', async (_way, move, offset) => {
    await twoTabs();
    await click(card('메뉴 a'));
    await navigate('/nowhere');
    await move();
    expect([title(), top()]).toEqual(['메뉴 b', offset]);
  });

  it('starts at its top when it was never shown, and is not held there', async () => {
    await twoTabs();
    await open('c');
    expect(top()).toBe(0);
    // A page that goes to its target by itself.
    drift(80);
    frames();
    expect(top()).toBe(80);
  });

  it('comes back also where the page was scrolled before the code of the list came', async () => {
    vi.resetModules();
    const fresh = await import('./test-support');
    const tidy = fresh.setUpTabsApp();
    scrollsForReal();
    try {
      await fresh.start('/mars/a?v=1');
      port(MAIN).scrollTop = 120;
      await fresh.click(fresh.row('b'));
      await waitFor(() => { expect(fresh.title()).toBe('메뉴 b'); });
      expect(top()).toBe(0);
      await fresh.click(fresh.card('메뉴 a'));
      expect(top()).toBe(120);
    } finally { tidy(); }
  });
});

describe('the same tab', () => {
  it('stands where it was under the settings window, and keeps that place for later (#4648)', async () => {
    await twoTabs();
    await act(async () => { host.setSettingsOpen(true); });
    expect([host.settingsOpen, cards().length, top()]).toEqual([true, 2, 300]);
    await go(() => { host.setSettingsOpen(false); });
    expect([host.settingsOpen, cards().length, top()]).toEqual([false, 2, 300]);
    await click(card('메뉴 a'));
    frames();
    await click(card('메뉴 b'));
    expect([title(), top()]).toEqual(['메뉴 b', 300]);
  });

  it.each<[string, () => Promise<unknown>, number]>([
    ['its card', () => click(card('메뉴 b')), 300],
    ['its menu', () => search('b'), 300],
    ['Back', back, 0],
    ['a link', () => navigate('/mars/b?v=1'), 0],
  ])('comes back from a route without a menu by %s', async (_way, move, offset) => {
    await twoTabs();
    await navigate('/nowhere');
    drift(20);
    await move();
    expect([title(), top()]).toEqual(['메뉴 b', offset]);
    // The place it has now is the one it is left at.
    frames();
    await click(card('메뉴 a'));
    await click(card('메뉴 b'));
    expect(top()).toBe(offset);
  });

  it('is left alone by a move inside it, whose place counts for the new conditions', async () => {
    await twoTabs();
    await navigate('/mars/b?v=1&part=x');
    drift(333);
    await back();
    frames();
    expect(top()).toBe(333);
    await go(() => { window.history.forward(); });
    drift(40);
    await click(card('메뉴 a'));
    await click(card('메뉴 b'));
    expect(top()).toBe(40);
  });
});

describe('a place belongs to the whole conditions of the screens', () => {
  const places: [string, () => Promise<unknown>, string][] = [
    ['another query', () => navigate('/mars/b?v=1&part=x'), MAIN],
    ['another menu', () => navigate('/mars/c?v=1'), MAIN],
    ['another side screen', async () => { await beside('c'); scroll(40, SIDE); await beside('a'); }, SIDE],
  ];
  it.each(places)('%s has its own', async (_what, move, selector) => {
    await start('/mars/a?v=1');
    await open('b');
    if (selector === MAIN) scroll(40);
    await move();
    scroll(333, selector);
    await click(cards()[0]);
    await go(() => { window.history.go(-2); });
    expect(top(selector)).toBe(40);
  });

  it.each(places)('two quick Backs over %s leave the older entry alone', async (_what, move, selector) => {
    await start('/mars/a?v=1');
    await open('b');
    await move();
    scroll(333, selector);
    await click(cards()[0]);
    await back();
    expect(top(selector)).toBe(333);
    await back();
    port(selector).scrollTop = 40;
    frames();
    expect(top(selector)).toBe(40);
  });

  const PERIOD = 'from=2026-09-25T09:00:00&to=2026-09-26T09:00:00';
  const conditions: [string, string, string, number][] = [
    ['not to how the address writes them', `v=1&${PERIOD}&part=x`, `part=x&v=1&${PERIOD.replaceAll(':', '%3A')}`, 300],
    ['not to the order of a Context set', `v=1&${PERIOD}&lineNames=L1&lineNames=L2`, `v=1&${PERIOD}&lineNames=L2&lineNames=L1`, 300],
    ['also to the order of a page key’s values', `v=1&${PERIOD}&tag=x&tag=y`, `v=1&${PERIOD}&tag=y&tag=x`, 0],
    ['also to values Kernel cannot read', 'v=1&from=x&part=x', 'v=1&from=y&part=x', 0],
  ];
  it.each([
    ...conditions.map(([what, left, asked, offset]) => [what, 'first', left, asked, left, offset] as const),
    ...conditions.map(([what, left, asked, offset]) => [what, 'side', left, left, asked, offset] as const),
  ])('and %s, on the %s screen', async (_what, _which, left, first, side, offset) => {
    await start('/mars/a?v=1');
    await open('b');
    const { tab } = main;
    await navigate(`/mars/b?${left}`);
    await act(async () => { main.setSide({ menuId: 'c', params: {}, query: `?${left}` }); });
    const { id, screen: sideScreen } = main.sides[0]!;
    scroll(200, SIDE);
    scroll(300);
    await click(cards()[0]);
    await act(async () => { main.activate(tab, `/mars/b?${first}`, [{ id, screen: { ...sideScreen, query: `?${side}` } }]); });
    expect([top(), top(SIDE)]).toEqual([offset, offset && 200]);
  });
});

describe('while its content loads', () => {
  const returning = async (room: number) => {
    await twoTabs();
    await click(card('메뉴 a'));
    const content = loading(room);
    await click(card('메뉴 b'));
    return content;
  };

  it('waits for the content, and then stands where it was left', async () => {
    const content = await returning(50);
    frames(200);
    expect(top()).toBe(50);
    content.grow(900);
    content.arrive();
    frames();
    expect(top()).toBe(300);
  });

  it('writes down nothing the page does meanwhile', async () => {
    const content = await returning(900);
    drift(345);
    await click(card('메뉴 a'));
    await click(card('메뉴 b'));
    expect(top()).toBe(300);
    content.arrive();
  });

  it.each<[string, (to: number) => void, number]>([
    ['keeps the place through what the page does', drift, 300],
    ['gives it up for the person’s own', scroll, 20],
  ])('that turns out too short, %s', async (_what, move, offset) => {
    const content = await returning(50);
    content.arrive();
    frames(80);
    move(20);
    await click(card('메뉴 a'));
    content.grow(900);
    await click(card('메뉴 b'));
    frames();
    expect(top()).toBe(offset);
  });

  /** A press at `x` from inside the left border of a scrollport whose content is 385 wide, with a scrollbar `rail` wide and a border of 1 around. */
  const press = (x: number, { target = port(MAIN), button = 0, rail = 15 }: { target?: Element; button?: number; rail?: number } = {}) => {
    const box = { clientWidth: 385, clientHeight: 500, clientLeft: 1, clientTop: 1, offsetWidth: 385 + rail + 2, offsetHeight: 502 };
    for (const [side, length] of Object.entries(box)) Object.defineProperty(port(MAIN), side, { configurable: true, value: length });
    const down = createEvent.pointerDown(target);
    Object.defineProperties(down, { button: { value: button }, offsetX: { value: x }, offsetY: { value: 10 } });
    fireEvent(target, down);
  };
  const key = (name: string, target: Element = port(MAIN)) => { fireEvent.keyDown(target, { key: name }); };
  const release = () => { fireEvent.pointerUp(port(MAIN)); };
  const inputs: [string, () => void, number][] = [
    ['a press on its content', () => { press(390, { target: document.querySelector('h1')! }); }, 300],
    ['a press on the bare scrollport', () => { press(100); }, 300],
    ['a press on the bare scrollport, released', () => { press(100); release(); }, 300],
    ['a press on the scrollbar with another button', () => { press(390, { button: 2 }); }, 300],
    ['a press on its border', () => { press(400); }, 300],
    ['a press on its border where the scrollbar takes no room', () => { press(385, { rail: 0 }); }, 300],
    ['a key that scrolls nothing', () => { key('a'); }, 300],
    ['a scroll key inside a field', () => { key('ArrowDown', screen.getByLabelText('b note')); }, 300],
    ['a scroll key inside text that can be edited', () => {
      const text = document.querySelector('h1')!;
      Object.defineProperty(text, 'isContentEditable', { value: true });
      key('ArrowDown', text);
    }, 300],
    ['a wheel', () => { fireEvent.wheel(port(MAIN)); }, 20],
    ['a scroll key', () => { key('PageUp'); }, 20],
    ['a finger', () => { fireEvent.touchStart(port(MAIN)); fireEvent.touchMove(port(MAIN)); }, 20],
    ['a finger that was down before', () => { fireEvent.touchMove(port(MAIN)); }, 20],
    ['a press on the scrollbar', () => { press(390); }, 20],
    ['a drag of the scrollbar held for long', () => { press(390); frames(60); }, 20],
    ['a press on the scrollbar, released', () => { press(390); release(); }, 20],
  ];
  it.each([
    ...inputs.map(([what, input, offset]) => ['that turned out too short', what, input, offset] as const),
    ...inputs.map(([what, input, offset]) => ['still on its way', what, input, offset] as const),
  ])('%s, keeps its place until a scroll gesture: %s', async (when, _what, input, offset) => {
    const content = await returning(50);
    if (when === 'that turned out too short') { content.arrive(); frames(80); }
    input();
    drift(20);
    frames();
    expect(top()).toBe(20);
    content.arrive();
    await click(card('메뉴 a'));
    content.grow(900);
    await click(card('메뉴 b'));
    frames();
    expect(top()).toBe(offset);
  });
  it.each(['that turned out too short', 'still on its way'])('%s, stands where a wheel at its end left it', async when => {
    const content = await returning(50);
    if (when === 'that turned out too short') { content.arrive(); frames(80); }
    fireEvent.wheel(port(MAIN));
    content.arrive();
    await click(card('메뉴 a'));
    content.grow(900);
    await click(card('메뉴 b'));
    frames();
    expect(top()).toBe(50);
  });

  it.each<[string, (content: ReturnType<typeof loading>) => void]>([
    ['its content came', content => { content.arrive(); frames(); }],
    ['the person pressed something there', () => { press(100, { target: document.querySelector('h1')! }); }],
  ])('writes down what the page does again once it stands there and %s', async (_what, settled) => {
    const content = await returning(900);
    settled(content);
    drift(345);
    content.arrive();
    await click(card('메뉴 a'));
    await click(card('메뉴 b'));
    frames();
    expect(top()).toBe(345);
  });

  it('goes on to its place when the shell is hidden and shown on the way', async () => {
    const { rerender } = await start('/mars/a?v=1');
    const shell = (mode: 'visible' | 'hidden') => <Activity mode={mode}>{app()}</Activity>;
    rerender(shell('visible'));
    await settle();
    await open('b');
    scroll(300);
    await click(card('메뉴 a'));
    const content = loading(50);
    await click(card('메뉴 b'));
    rerender(shell('hidden'));
    await settle();
    rerender(shell('visible'));
    await settle();
    content.grow(900);
    content.arrive();
    frames();
    expect(top()).toBe(300);
  });

  it('lets go for the person', async () => {
    const content = await returning(900);
    scroll(10);
    frames();
    expect(top()).toBe(10);
    content.arrive();
  });

  it('lets go when the list goes to another person', async () => {
    const { rerender } = await start('/mars/a?v=1');
    await open('b');
    scroll(300);
    await click(card('메뉴 a'));
    loading(900);
    await click(card('메뉴 b'));
    rerender(app(otherPerson));
    await settle();
    port(MAIN).scrollTop = 15;
    frames();
    expect(top()).toBe(15);
  });
});

describe('two screens over each other', () => {
  /** Tab a with a side screen, the shown one, and tab b. */
  const pair = async (width: number) => {
    areaWidth = width;
    await start('/mars/a?v=1');
    await open('b');
    await click(card('메뉴 a'));
    await beside('c');
    frames();
  };
  const stacked = () => port(AREA).classList.contains('overflow-y-auto');
  const leave = () => click(cards()[1]);
  const comeBack = () => click(cards()[0]);

  it('come back with all three places', async () => {
    await pair(NARROW);
    expect(stacked()).toBe(true);
    scroll(250, AREA);
    scroll(70);
    scroll(30, SIDE);
    await leave();
    await comeBack();
    frames();
    expect([top(AREA), top(), top(SIDE)]).toEqual([250, 70, 30]);
  });

  it('keep the outer place while they stand side by side, and take it again', async () => {
    await pair(NARROW);
    scroll(250, AREA);
    await resize(WIDE);
    expect(stacked()).toBe(false);
    // The area does not scroll now, so what happens to its offset says nothing.
    drift(0, AREA);
    scroll(70);
    await leave();
    await resize(NARROW);
    await comeBack();
    frames();
    expect([stacked(), top(AREA), top()]).toEqual([true, 250, 70]);
  });

  it('take the outer place when the window narrows under them', async () => {
    await pair(NARROW);
    scroll(250, AREA);
    await resize(WIDE);
    drift(0, AREA);
    await resize(NARROW);
    frames();
    expect(top(AREA)).toBe(250);
  });

  it('are not scrolled together while they stand side by side', async () => {
    await pair(NARROW);
    scroll(250, AREA);
    await leave();
    await resize(WIDE);
    port(AREA).scrollTop = 5;
    await comeBack();
    // One commit is drawn with the width of before.
    expect(stacked()).toBe(false);
    port(AREA).scrollTop = 5;
    frames();
    expect(top(AREA)).toBe(5);
    await leave();
    port(AREA).scrollTop = 5;
    await comeBack();
    expect(top(AREA)).toBe(5);
  });

  it('go on to their own places when the layout changes on the way', async () => {
    await pair(WIDE);
    scroll(70);
    await leave();
    const content = loading(10);
    await comeBack();
    expect(top()).toBe(10);
    await resize(NARROW);
    content.grow(900);
    content.arrive();
    frames();
    expect([stacked(), top()]).toEqual([true, 70]);
  });

  it('start at the top of both after a route without a menu by Back, also once the window is narrow', async () => {
    await pair(NARROW);
    scroll(250, AREA);
    await resize(WIDE);
    await navigate('/nowhere');
    await back();
    expect(stacked()).toBe(false);
    port(AREA).scrollTop = 250;
    await resize(NARROW);
    frames();
    expect([stacked(), top(AREA)]).toEqual([true, 0]);
  });
});

import type { ReactNode } from 'react';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

/** What a pick does while the code of the tab list is still on its way (#4523). Each test loads the shell anew, because loaded code stays. */
let arrive: () => Promise<void>;
let shell: typeof import('./test-support');
let tidy: () => void;
beforeEach(async () => {
  vi.resetModules();
  let release = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  vi.doMock('../WindowTabs', async () => { await held; return vi.importActual('../WindowTabs'); });
  shell = await import('./test-support');
  tidy = shell.setUpTabsApp();
  arrive = async () => {
    await act(async () => { release(); await vi.importActual('../WindowTabs'); });
    await shell.settle();
  };
});
afterEach(() => { tidy(); vi.doUnmock('../WindowTabs'); });
/** Wide enough for two screens side by side. */
function wide() {
  vi.stubGlobal('ResizeObserver', class {
    constructor(private readonly callback: ResizeObserverCallback) {}
    observe(target: Element) { this.callback([{ target, contentRect: { width: 1200, height: 800 } } as ResizeObserverEntry], this as unknown as ResizeObserver); }
    unobserve() {}
    disconnect() {}
  });
}

it('drops a pick of the person before when another one is there by the time the code comes', async () => {
  const { rerender } = await shell.start('/mars/a?v=1');
  await shell.click(shell.row('b'));
  expect(shell.title()).toBe('메뉴 a');
  rerender(shell.app(shell.otherPerson));
  await shell.settle();
  await arrive();
  expect([shell.title(), shell.strip(), window.location.pathname]).toEqual(['메뉴 a', null, '/mars/a']);
  await shell.open('c');
  expect(shell.names()).toEqual(['메뉴 a', '*메뉴 c']);
});

const PRESSED: [string, () => HTMLElement][] = [
  ['a menu pick', () => shell.row('b')],
  ['«탭 배치»', () => screen.getAllByRole('button', { name: /^탭 배치 저장 및 열기/, hidden: true })[0]],
];
it.each(PRESSED)('drops %s that waited when the person changed, also once the same person is back', async (_, pressed) => {
  const { rerender } = await shell.start('/mars/a?v=1');
  await shell.click(pressed());
  for (const person of [shell.otherPerson, shell.session]) {
    rerender(shell.app(person));
    await shell.settle();
  }
  await arrive();
  expect([shell.title(), shell.strip(), window.location.pathname, screen.queryByRole('dialog')]).toEqual(['메뉴 a', null, '/mars/a', null]);
});

it.each(PRESSED)('drops %s that waited when the person changed and came back while the host had the shell hidden', async (_, pressed) => {
  const { rerender } = await shell.start('/mars/a?v=1');
  await shell.click(pressed());
  for (const [person, mode] of [[shell.session, 'hidden'], [shell.otherPerson, 'hidden'], [shell.session, 'hidden'], [shell.session, 'visible']] as const) {
    rerender(shell.app(person, { mode }));
    await shell.settle();
  }
  await arrive();
  expect([shell.title(), shell.strip(), window.location.pathname, screen.queryByRole('dialog')]).toEqual(['메뉴 a', null, '/mars/a', null]);
});

/** The host hides the shell of one person and shows it again. */
const hideAndShow = async (rerender: (app: ReactNode) => void) => {
  for (const mode of ['hidden', 'visible'] as const) {
    rerender(shell.app(shell.session, { mode }));
    await shell.settle();
  }
};
it('keeps a menu pick that waits while the host hides the shell and shows it again', async () => {
  const { rerender } = await shell.start('/mars/a?v=1');
  await shell.click(shell.row('b'));
  await hideAndShow(rerender);
  await arrive();
  await waitFor(() => { expect(shell.names()).toEqual(['메뉴 a', '*메뉴 b']); });
  expect(screen.queryByRole('dialog')).toBeNull();
});
it('keeps «탭 배치» that waits while the host hides the shell and shows it again', async () => {
  const { rerender } = await shell.start('/mars/a?v=1');
  await shell.click(screen.getAllByRole('button', { name: /^탭 배치 저장 및 열기/, hidden: true })[0]);
  await hideAndShow(rerender);
  await arrive();
  expect(await screen.findByRole('textbox', { name: '배치 이름' })).toBeTruthy();
  expect(shell.names().length).toBeLessThan(2);
});
it('keeps the only tab’s screen as a tab when the host hid the shell on the board and showed it again', async () => {
  const { rerender } = await shell.start('/mars/a?v=1&part=x');
  await act(async () => { shell.host.navigate('/board'); });
  await shell.search('c');
  await hideAndShow(rerender);
  await arrive();
  await waitFor(() => { expect(shell.names()).toEqual(['메뉴 a', '*메뉴 c']); });
});

it('does not close a menu search opened after the one the pick was made in', async () => {
  await shell.start('/mars/a?v=1');
  await shell.search('b');
  await act(async () => { shell.host.setPaletteOpen(false); });
  await act(async () => { shell.host.setPaletteOpen(true); });
  await arrive();
  await waitFor(() => { expect(shell.names()).toEqual(['메뉴 a', '*메뉴 b']); });
  expect(screen.getByRole('option', { name: /메뉴 c/ })).toBeTruthy();
});

it('keeps the only tab’s screen as a tab when the person went to the board before there was a list', async () => {
  await shell.start('/mars/a?v=1&part=x');
  await act(async () => { shell.host.navigate('/board'); });
  await shell.search('c');
  await arrive();
  await waitFor(() => { expect(shell.names()).toEqual(['메뉴 a', '*메뉴 c']); });
  await shell.click(shell.card('메뉴 a'));
  expect([shell.title(), shell.host.pageParam('part')]).toEqual(['메뉴 a', 'x']);
});

it('«탭 배치» pressed before its code is there opens once that has come, with focus in it, and back on the one button after', async () => {
  await shell.start('/mars/a?v=1');
  const buttons = () => screen.getAllByRole('button', { name: /^탭 배치 저장 및 열기/, hidden: true });
  act(() => { buttons()[0].focus(); });
  await shell.click(buttons()[0]);
  expect(screen.queryByRole('dialog')).toBeNull();
  await arrive();
  const field = await screen.findByRole('textbox', { name: '배치 이름' });
  await waitFor(() => { expect(document.activeElement).toBe(field); });
  await act(async () => { fireEvent.keyDown(field, { key: 'Escape' }); });
  await shell.settle();
  expect([screen.queryByRole('dialog'), buttons().length, document.activeElement === buttons()[0]]).toEqual([null, 1, true]);
});

it('keeps the focus on «탭 배치» when its code comes while a person is on it', async () => {
  wide();
  await shell.start('/mars/a?v=1');
  const button = () => screen.getByRole('button', { name: /^탭 배치 저장 및 열기/ });
  const early = button();
  act(() => { early.focus(); });
  await act(async () => { shell.main.setSide({ menuId: 'c', params: {}, query: '?v=1' }); });
  // The screen beside asks for that code, and takes the focus as it opens.
  act(() => { early.focus(); });
  await arrive();
  expect([early.isConnected, document.activeElement === button()]).toEqual([false, true]);
});

it('offers no splitter until the list can keep a width, so a new side starts at the last ratio whenever the list came', async () => {
  wide();
  const { unmount } = await shell.start('/mars/a?v=1');
  const splitter = () => screen.queryByRole('separator', { name: '두 화면 너비 조절' });
  await act(async () => { shell.main.setSide({ menuId: 'b', params: {}, query: '?v=1' }); });
  expect([shell.main.sides.length, splitter()]).toEqual([1, null]);
  await arrive();
  for (let i = 0; i < 3; i += 1) fireEvent.keyDown(splitter()!, { key: 'ArrowRight' });
  await shell.settle();
  await act(async () => { shell.main.closeSide(shell.main.sides[0].id); });
  await act(async () => { shell.main.setSide({ menuId: 'c', params: {}, query: '?v=1' }); });
  await shell.settle();
  expect(splitter()!.getAttribute('aria-valuenow')).toBe('65');
  // A host that takes the whole platform away in the middle of a drag.
  const handle = splitter()!;
  handle.setPointerCapture = () => {}; handle.hasPointerCapture = () => false;
  for (const [name, clientX] of [['pointerdown', 700], ['pointermove', 640]] as const) {
    const event = new MouseEvent(name, { bubbles: true, buttons: 1, clientX });
    Object.defineProperty(event, 'pointerId', { value: 7 });
    fireEvent(handle, event);
  }
  expect(() => { unmount(); }).not.toThrow();
});

it('draws «탭 배치» the same before and after its code comes, with a ring for the keyboard', async () => {
  await shell.start('/mars/a?v=1');
  const button = () => screen.getByRole('button', { name: /^탭 배치 저장 및 열기/ });
  const early = button();
  const look = early.className;
  await shell.click(early);
  await arrive();
  await act(async () => { fireEvent.keyDown(await screen.findByRole('textbox', { name: '배치 이름' }), { key: 'Escape' }); });
  await shell.settle();
  expect([early.isConnected, look]).toEqual([false, button().className]);
  expect(look).toContain('focus-visible:ring-focus-ring');
});

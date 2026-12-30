import { StrictMode, type ComponentProps } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { programmaticFocus } from '@ap/components';
import { IconButton, useFocusHome } from '@ap/ui';
import type { useMainTab } from '@ap/kernel/host';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useSideFocus } from '../useSideFocus';

type MainTab = ReturnType<typeof useMainTab>;
type Reader = Parameters<MainTab['sideFocus']['attach']>[0];
const FOLLOWS = { tab: 't', place: 'side:x~1', follows: true, focus: 'give' as const }, OPENED = { ...FOLLOWS, follows: false };
let request: typeof FOLLOWS | null;
const readers = new Set<Reader>();
const end = vi.fn(), onPersonActs = vi.fn();
const sideFocus = { get: () => request, end, attach: (reader: Reader) => { readers.add(reader); return () => { readers.delete(reader); }; } };
function Host({ drawn = 't', drawnRequest = null }: { drawn?: string | null; drawnRequest?: typeof request }) {
  useSideFocus({ mainTab: { sideFocus, focusRequest: drawnRequest, sides: [{ id: 'x~2' }] } as unknown as MainTab, drawn, working: 'side:x~2', onPersonActs });
  return null;
}
const mount = (props: ComponentProps<typeof Host> = {}) => render(<Host {...props} />, { wrapper: StrictMode });
const read = (tab = 't', orWorking = true) => [...readers].map(reader => reader.focusedPane(tab, orWorking));
const at = (selector: string) => document.querySelector<HTMLElement>(selector)!;

let page: HTMLElement;
beforeEach(() => {
  end.mockClear();
  request = null;
  page = document.createElement('div');
  page.innerHTML = '<a href="#here">link</a><main id="platform-main" tabindex="-1"><input></main><section data-side-screen="x~2" tabindex="-1"><input></section><section data-side-screen="y"><input></section>';
  document.body.append(page);
});
afterEach(() => { cleanup(); page.remove(); });

it('is the one reader of the page in StrictMode, and none once the shell is gone', () => {
  const { unmount } = mount();
  expect(readers.size).toBe(1);
  unmount();
  expect(readers.size).toBe(0);
  act(() => { document.dispatchEvent(new Event('pointerdown')); });
  expect(end).not.toHaveBeenCalled();
});

it.each<[string, string | null, string | null]>([
  ['a side screen', '[data-side-screen="y"] input', 'y'], ['the first screen', '#platform-main input', ''], ['a link of the shell', 'a', null], ['nothing: the last worked pane', null, 'x~2'],
])('tells the pane that has the focus: %s', (_name, focused, pane) => {
  mount();
  if (focused !== null) at(focused).focus();
  expect(read()).toEqual([pane]);
  // Asked for the real focus only, nothing focused is no pane.
  expect(read('t', false)).toEqual([focused === null ? null : pane]);
});

it.each([['side', 'y'], ['the first screen, which the tab list calls by an id of its own', '']])('tells the pane whose dock tab has the focus: %s', (_name, pane) => {
  mount();
  const card = pane === '' ? null : Object.assign(document.querySelector<HTMLElement>('[data-side-screen="y"]')!, { id: 'platform-side-y' });
  const dock = document.createElement('div');
  dock.innerHTML = `<div data-pane-dock><div data-tab-panel-id="${card ? 'y' : 'p0'}" tabindex="0"></div></div>`;
  page.append(dock);
  at('[data-tab-panel-id]').focus();
  expect(read()).toEqual([pane]);
});

it.each(['other', null])('tells no pane for a tab whose screens are not on the page (%s)', drawn => {
  mount({ drawn });
  at('[data-side-screen="y"] input').focus();
  expect(read()).toEqual([null]);
});

it.each<[string, typeof request, typeof request, boolean, boolean]>([
  ['one that follows, before its screens are drawn', FOLLOWS, null, false, true], ['the same once drawn', FOLLOWS, FOLLOWS, false, false],
  ['an opening', OPENED, null, false, false], ['one that follows, by a move of the dock itself', FOLLOWS, null, true, false],
])('a focus move ends %s only where it is the person’s', (_name, asked, drawnRequest, marked, ends) => {
  mount({ drawnRequest });
  request = asked;
  const move = () => { at('a').focus(); };
  if (marked) programmaticFocus(move); else move();
  expect(end.mock.calls).toEqual(ends ? [[asked]] : []);
});

it('tells that the person acts, by a press, a key or a move of the focus, not by a held key or a modifier', () => {
  mount();
  onPersonActs.mockClear();
  const told = (act: () => void) => { act(); const count = onPersonActs.mock.calls.length; onPersonActs.mockClear(); return count; };
  expect([
    told(() => { fireEvent.pointerDown(document.body); }), told(() => { fireEvent.keyDown(document.body, { key: 'Tab' }); }), told(() => { at('a').focus(); }),
    told(() => { fireEvent.keyDown(document.body, { key: 'Enter', repeat: true }); }), told(() => { fireEvent.keyDown(document.body, { key: 'Shift' }); }),
  ]).toEqual([1, 1, 1, 0, 0]);
});

it('does not end a following request, nor tell that the person acts, when a focus home holds lost focus', async () => {
  function Area({ shown }: { shown: boolean }) {
    return <div {...useFocusHome<HTMLDivElement>()} data-testid="area">{shown && <button type="button">inside</button>}</div>;
  }
  mount();
  const area = render(<Area shown />);
  screen.getByRole('button', { name: 'inside' }).focus();
  request = FOLLOWS;
  onPersonActs.mockClear();
  area.rerender(<Area shown={false} />);
  await act(async () => { for (let turn = 0; turn < 5; turn += 1) await new Promise(resolve => { setTimeout(resolve); }); });
  expect(document.activeElement === screen.getByTestId('area')).toBe(true);
  expect(end).not.toHaveBeenCalled();
  expect(onPersonActs).not.toHaveBeenCalled();
});

it('ends a pending request on the first Escape with a focused name tag', () => {
  mount();
  render(<IconButton label="Zoom"><svg aria-hidden /></IconButton>);
  const button = screen.getByRole('button', { name: 'Zoom' });
  fireEvent.keyDown(document.body, { key: 'Tab' });
  act(() => button.focus());
  expect(screen.getByRole('tooltip', { hidden: true })).toHaveTextContent('Zoom');
  request = OPENED;
  end.mockClear();
  onPersonActs.mockClear();

  try {
    fireEvent.keyDown(button, { key: 'Escape' });
    expect(screen.queryByRole('tooltip', { hidden: true })).not.toBeInTheDocument();
    expect(end).toHaveBeenCalledOnce();
    expect(onPersonActs).toHaveBeenCalledOnce();
  } finally {
    fireEvent.keyUp(button, { key: 'Escape' });
  }
});

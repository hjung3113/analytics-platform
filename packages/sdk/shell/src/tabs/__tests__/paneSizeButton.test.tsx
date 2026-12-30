import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { paneElementId } from '../../frame/sideSplit';
import { PaneSizeButton } from '../../frame/TabDock';

/** A page draws the button in its title row and in the row of its conditions (`PlatformPage`), each time as another element: `rows` says in which there is one. */
const page = (...rows: string[]) => <I18nProvider><div id={paneElementId('p1')} data-side-screen="p1">
  {rows.map(row => <div key={row}><PaneSizeButton place="side:p1" on={false} onMaximized={vi.fn()} /></div>)}
</div><input aria-label="note" /></I18nProvider>;
const draw = async (one: () => void) => { await act(async () => { one(); await Promise.resolve(); }); };
afterEach(cleanup);

it.each([
  ['as the title row goes', [['conditions']]],
  ['before the title row goes', [['title', 'conditions'], ['conditions']]],
])('keeps the focus on the button of a pane whose other row comes %s', async (_name, steps) => {
  const { rerender } = render(page('title'));
  const before = screen.getByRole('button');
  act(() => { before.focus(); });
  for (const rows of steps) await draw(() => { rerender(page(...rows)); });
  expect([screen.getByRole('button') === before, document.activeElement === screen.getByRole('button')]).toEqual([false, true]);
});

it('takes no focus that was elsewhere, and none for a button that comes later', async () => {
  const { rerender } = render(page('title'));
  await draw(() => { rerender(page('conditions')); });
  expect(document.activeElement).toBe(document.body);
  act(() => { screen.getByRole('textbox').focus(); });
  await draw(() => { rerender(page('title')); });
  expect(document.activeElement).toBe(screen.getByRole('textbox'));
  act(() => { screen.getByRole('button').focus(); });
  await draw(() => { rerender(page()); });
  await draw(() => { rerender(page('title')); });
  expect(document.activeElement).toBe(document.body);
});

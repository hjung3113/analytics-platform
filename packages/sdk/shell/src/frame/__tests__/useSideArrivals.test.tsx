import { StrictMode } from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useSideArrivals } from '../useSideArrivals';

type Subscribe = NonNullable<Parameters<typeof useSideArrivals>[0]['subscribeSides']>;
type Told = Parameters<Parameters<Subscribe>[0]>[0];
const listeners = new Set<(told: Told) => void>();
const subscribeSides: Subscribe = listener => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const tell = (told: Partial<Told>) => { act(() => { for (const listener of listeners) listener({ tab: 't', opened: null, replaced: [], ...told }); }); return request.mock.calls.splice(0); };
const request = vi.fn();
function Host({ drawn = 't', working = 'x~2' }: { drawn?: string | null; working?: string }) {
  useSideArrivals({ subscribeSides, drawn, working, request });
  return null;
}
const at = (selector: string) => document.querySelector<HTMLElement>(selector)!;

let page: HTMLElement;
beforeEach(() => {
  request.mockClear();
  page = document.createElement('div');
  page.innerHTML = '<a href="#here">link</a><main id="platform-main" tabindex="-1"><input></main><section data-side-screen="x~2" tabindex="-1"><input></section><section data-side-screen="y"><input></section>';
  document.body.append(page);
});
afterEach(() => { cleanup(); page.remove(); });

it('hears each accepted address once in StrictMode, and nothing after the shell is gone', () => {
  const { unmount } = render(<Host />, { wrapper: StrictMode });
  expect(tell({ opened: 'z' })).toEqual([['t', 'z', true]]);
  unmount();
  expect([listeners.size, tell({ opened: 'z' })]).toEqual([0, []]);
});

it.each<[string, string | null, string | null]>([
  ['the cell that has the focus', '[data-side-screen="x~2"] input', 'x~1'], ['nothing, with the last worked cell', null, 'x~1'],
  ['another side screen', '[data-side-screen="y"] input', null], ['the first screen', '#platform-main input', null], ['a link of the shell', 'a', null],
])('asks for the screen that comes to a cell only where that had the focus: %s', (_name, focused, asked) => {
  render(<Host />);
  if (focused !== null) at(focused).focus();
  expect(tell({ replaced: ['x~1'] })).toEqual([['t', asked, false]]);
});

it.each(['other', null])('reads no focus in the cells of a tab that is not on the page (%s)', drawn => {
  render(<Host drawn={drawn} />);
  at('[data-side-screen="x~2"] input').focus();
  expect(tell({ replaced: ['x~1'] })).toEqual([['t', null, false]]);
});

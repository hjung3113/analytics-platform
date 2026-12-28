import { StrictMode } from 'react';
import { render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useSideArrivals } from '../useSideArrivals';

type Sides = Parameters<typeof useSideArrivals>[0]['sides'];
const side = (id: string, menuId = 'b') => ({ id, screen: { menuId, params: {}, query: '' } });
const LATER: Sides = [side('x~2'), side('y')], EARLIER: Sides = [side('x~1'), side('y')];
const focusPane = vi.fn();
/** What happens after the hook has read the page and before its effect, where React may render again or wait. */
let between: () => void = () => {};
function Host({ sides, opened = null }: { sides: Sides; opened?: { id: string } | null }) {
  useSideArrivals({ sides, opened, tab: 't', drawn: 't', working: 'x~2', focusPane });
  between();
  return null;
}
const at = (selector: string) => document.querySelector<HTMLElement>(selector)!;
/** As the card of a screen that goes does: the first screen has its focus for now. */
const remove = () => { const had = at('[data-side-screen="x~2"]').contains(document.activeElement); at('[data-side-screen="x~2"]').remove(); if (had) at('#platform-main').focus(); };

let page: HTMLElement;
beforeEach(() => {
  focusPane.mockClear();
  between = () => {};
  page = document.createElement('div');
  page.innerHTML = '<a href="#here">link</a><main id="platform-main" tabindex="-1"><input></main><section data-side-screen="x~2" tabindex="-1"><input></section><section data-side-screen="y"><input></section>';
  document.body.append(page);
});
afterEach(() => { page.remove(); });

it.each([false, true])('gives the focus of a cell to the screen that comes to it, once (StrictMode: %s)', strict => {
  const wrapper = strict ? StrictMode : undefined;
  at('[data-side-screen="x~2"] input').focus();
  const { rerender } = render(<Host sides={LATER} />, { wrapper });
  between = () => { if (at('[data-side-screen="x~2"]')) remove(); };
  rerender(<Host sides={EARLIER} />);
  rerender(<Host sides={EARLIER} />);
  expect(focusPane.mock.calls).toEqual([['x~1']]);
});

it.each<[string, string, boolean]>([
  ['a link of the shell', 'a', false], ['a link of the shell, and its screen has gone', 'a', true],
  ['an input of the first screen, and its screen has gone', '#platform-main input', true], ['another side screen', '[data-side-screen="y"] input', true],
])('leaves the focus where the person has moved it before the screens are drawn: %s', (_name, to, gone) => {
  at('[data-side-screen="x~2"] input').focus();
  const { rerender } = render(<Host sides={LATER} />);
  between = () => { at(to).focus(); if (gone) at('[data-side-screen="x~2"]')?.remove(); };
  rerender(<Host sides={EARLIER} />);
  expect([focusPane.mock.calls, document.activeElement === at(to)]).toEqual([[], true]);
});

it('gives an opened screen the focus from any place', () => {
  at('a').focus();
  const { rerender } = render(<Host sides={EARLIER} />);
  rerender(<Host sides={[...EARLIER, side('z')]} opened={{ id: 'z' }} />);
  expect(focusPane.mock.calls).toEqual([['z']]);
});

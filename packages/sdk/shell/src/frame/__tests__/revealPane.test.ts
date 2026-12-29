import { expect, it, vi } from 'vitest';
import { revealPane } from '../TabDock';

it.each([
  { left: -0.25, offset: 100 },
  { left: -1, offset: 99 },
  { left: 1, offset: 101 },
])('settles horizontal focus scrolling from $left at $offset', ({ left, offset }) => {
  const area = document.createElement('div');
  const pane = document.createElement('main');
  Object.defineProperties(area, { clientWidth: { value: 800 }, scrollWidth: { value: 1200 } });
  area.scrollLeft = 100;
  vi.spyOn(area, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 800, 700));
  vi.spyOn(pane, 'getBoundingClientRect').mockImplementation(() => new DOMRect(left + 100 - area.scrollLeft, 0, 800, 700));
  const offsets = Array.from({ length: 4 }, () => {
    revealPane(area, pane);
    return area.scrollLeft;
  });
  expect(offsets).toEqual(Array(4).fill(offset));
});

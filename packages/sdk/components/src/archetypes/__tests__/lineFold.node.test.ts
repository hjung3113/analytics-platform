import { expect, it } from 'vitest';
import { lineFoldOrder, nextLineFold } from '../lineFold';

/** Width the line needs with everything on it, and what each part takes, in folding order. */
const FULL = 500;
const PARTS = [58, 0, 98, 160];
const settle = (width: number, from: ReturnType<typeof nextLineFold> = [], parts = PARTS, full = FULL, metric?: string) => {
  let folded = from;
  for (let step = 0; step < 20; step++) {
    const needed = full - parts.slice(0, folded.length).reduce((sum, part) => sum + part, 0);
    const next = nextLineFold(folded, parts.length, needed, width, metric);
    if (next === folded) return folded;
    folded = next;
  }
  throw new Error(`no fixed point at ${width}`);
};

it.each([[500, 0], [499, 1], [442, 1], [441, 3], [344, 3], [343, 4], [184, 4], [100, 4]])('a %i px line folds %i parts, coming from either side', (width, count) => {
  expect(settle(width)).toHaveLength(count);
  expect(settle(width, settle(100))).toHaveLength(count);
  expect(settle(width, settle(600))).toHaveLength(count);
});

it('returns a part when something else on the line got shorter at the same width', () => {
  const folded = settle(441);
  const shorter = FULL - 58 - 98 - 200;
  expect(nextLineFold(folded, PARTS.length, shorter, 441)).toHaveLength(folded.length - 1);
});

it('forgets saved widths when the font metric changes', () => {
  const largeParts = PARTS.map(part => Math.round(part * 1.25));
  const largeFull = Math.round(FULL * 1.25);
  const width = FULL + 5;
  expect(settle(width, [], PARTS, FULL, '16px')).toHaveLength(0);
  const atLarge = settle(width, [], largeParts, largeFull, '20px');
  expect(atLarge.length).toBeGreaterThan(0);
  expect(nextLineFold(atLarge, PARTS.length, FULL - 58 - 98, width, '16px')).toEqual([]);
  expect(settle(width, atLarge, PARTS, FULL, '16px')).toHaveLength(0);
});

it('keeps the existing folding order and only squeezes the remaining lead after every part is folded', () => {
  expect(lineFoldOrder).toEqual(['notes', 'status', 'page', 'conditions', 'clear', 'title', 'selection', 'actions', 'lead']);
});

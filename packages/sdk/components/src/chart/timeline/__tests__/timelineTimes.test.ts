import { expect, it } from 'vitest';
import { placeNames, type Cover } from '../timelineTimes';

const name = (text: string, left: number, right: number): Cover => ({ text, left, right }), row = (left: number, right: number): Cover => ({ left, right });

it.each<[string, Cover[], ReturnType<typeof placeNames>]>([
  ['alone', [name('a', 0, 400)], [{ text: 'a', left: 0, right: 400 }]],
  ['the wider side of a cover', [name('a', 0, 400), row(100, 150)], [{ text: 'a', left: 150, right: 400 }]],
  ['the widest part between several covers in any order', [name('a', 0, 400), row(300, 320), row(0, 50), row(90, 110), row(100, 130)], [{ text: 'a', left: 130, right: 300 }]],
  ['nowhere under a whole cover', [name('a', 100, 200), row(50, 300)], []],
  ['over an earlier one, which gives way', [name('a', 0, 400), name('b', 200, 400)], [{ text: 'b', left: 200, right: 400 }, { text: 'a', left: 0, right: 200 }]],
  ['not covered by what is drawn before it', [row(0, 400), name('a', 0, 400)], [{ text: 'a', left: 0, right: 400 }]],
  ['nowhere when the parts left are too narrow', [name('a', 0, 40), row(15, 25)], []],
  ['only the part inside the plot', [name('a', -500, 300)], [{ text: 'a', left: 0, right: 300 }]],
])('places a name: %s', (_, covers, places) => { expect(placeNames(covers, 0, 400, 16)).toEqual(places); });

it.each([['apart and too narrow for a name', 0.5, 0.25], ['side by side', 0.5, 0.5], ['far over each other', 0.1, 300]])('looks at each of many times a few times only: %s', (_, step, width) => {
  const COUNT = 2000; let reads = 0;
  const covers = Array.from({ length: COUNT }, (_each, at): Cover => ({ text: 'a', get left() { reads++; return at * step; }, get right() { reads++; return at * step + width; } }));
  placeNames(covers, 0, 1000, 16);
  expect(reads).toBeLessThanOrEqual(COUNT * 10);
});

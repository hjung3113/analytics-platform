import { expect, it } from 'vitest';
import type { LayoutNode, Sheet } from '../../tabs/layout/types';
import { MAIN_PANE } from '../sideSplit';
import { draw } from '../tabDrawing';

const group = (active: string, ...panes: string[]): Extract<LayoutNode, { type: 'group' }> => ({ type: 'group', active, panes: [active, ...panes] });
const split = (...children: LayoutNode[]): LayoutNode => ({ type: 'branch', dir: 'row', sizes: children.map(() => 100 / children.length), children });
const main = group('first');
const a = group('a');
const b = group('b');
const c = group('c');
const ab = group('a', 'b');
const target = (tree: LayoutNode, sides: string[], selectedPaneId = 'first') => ({
  paneIds: [MAIN_PANE, ...sides],
  sheet: { tree, id: 'tab', name: '', selectedPaneId, panes: ['first', ...sides].map(id => ({ id, screen: null, previous: null })) } satisfies Sheet,
});
const wide = { width: 916, height: 616 };
const narrow = { ...wide, width: 707 };
const drawn = (tree: LayoutNode, enlarged: string[] | null) => ({ tree, narrow: false, enlarged });
const visible = (drawing: ReturnType<typeof draw>) => Object.entries(drawing.places).filter(([, place]) => place.visible).map(([pane]) => pane);

it.each([
  { row: 12, before: drawn(split(main, ab), ['a', 'b']), next: target(split(main, ab, c), ['a', 'b', 'c']), enlarged: ['a', 'b'], front: ['a'] },
  { row: 13, before: drawn(split(main, ab, c), ['a', 'b']), next: target(split(main, ab), ['a', 'b']), enlarged: ['a', 'b'], front: ['a'] },
  { row: 14, before: drawn(split(main, ab, c), ['c']), next: target(split(main, ab), ['a', 'b']), enlarged: null, front: [MAIN_PANE, 'a'] },
  { row: 15, before: drawn(split(main, a, b), ['a']), next: target(group('first', 'a'), ['a']), enlarged: null, front: [MAIN_PANE] },
  { row: 19, before: drawn(split(main, ab), ['a', 'b']), next: target(split(main, group('a~2', 'b')), ['a~2', 'b']), enlarged: ['a', 'b'], front: ['a~2'] },
  { row: 21, before: drawn(split(main, a, b), ['a']), next: target(split(main, a), ['a']), enlarged: ['a'], front: ['a'] },
  { row: 23, before: null, next: target(split(main, a), ['a']), enlarged: null, front: [MAIN_PANE, 'a'] },
  { row: 24, before: drawn(split(main, a), ['a']), next: target(split(main, a, b), ['a', 'b']), enlarged: ['a'], front: ['a'] },
  { row: 29, before: drawn(split(main, ab, c), ['a', 'b']), next: target(split(main, c, ab), ['a', 'b', 'c'], 'b'), enlarged: ['a', 'b'], front: ['b'] },
  { row: 32, before: { ...drawn(split(main, ab), null), narrow: true }, next: target(split(main, ab), ['a', 'b']), working: 'b', enlarged: null, front: [MAIN_PANE, 'a'] },
  { row: 39, before: drawn(split(main, ab), ['first']), next: target(split(main, ab), ['a', 'b']), enlarged: ['first'], front: [MAIN_PANE] },
  { row: 40, before: drawn(split(main, ab), ['first']), next: target(split(main, ab), ['a', 'b']), requested: 'b', enlarged: null, front: [MAIN_PANE, 'b'] },
  { row: 42, before: drawn(split(main, a, b, c), ['c']), next: target(group('first', 'a'), ['a']), enlarged: null, front: [MAIN_PANE] },
])('draws transition $row at both widths', ({ before, next, enlarged, front, working = MAIN_PANE, requested = null }) => {
  const expanded = draw(next, wide, before, requested, working);
  expect(expanded.narrow).toBe(false);
  expect(expanded.enlarged).toEqual(enlarged);
  expect(visible(expanded)).toEqual(front);
  expect(Object.keys(expanded.cardBoxes)).toEqual(front);
  const stacked = draw(next, narrow, before, requested, working);
  expect(stacked.narrow).toBe(true);
  expect(stacked.enlarged).toBeNull();
  expect(visible(stacked)).toEqual([requested ?? working]);
  expect(stacked.places[requested ?? working]).toEqual({ visible: true, lone: false, group: 0 });
  expect(stacked.cardBoxes[requested ?? working]).toEqual({ left: 9, top: 49, width: 689, height: 558 });
});

it('maximizes the requested tab in its enlarged group and restores the wide places', () => {
  const next = target(split(main, ab), ['a', 'b']);
  const maximized = draw(next, wide, drawn(next.sheet.tree, ['a', 'b']), 'b', MAIN_PANE);
  expect(maximized.enlarged).toEqual(['a', 'b']);
  expect(visible(maximized)).toEqual(['b']);
  expect(maximized.cardBoxes.b).toEqual({ left: 9, top: 49, width: 898, height: 558 });
  const restored = draw(next, wide, { ...maximized, enlarged: null }, 'b', MAIN_PANE);
  expect(visible(restored)).toEqual([MAIN_PANE, 'b']);
  expect(restored.cardBoxes).toEqual({
    [MAIN_PANE]: { left: 8, top: 8, width: 446, height: 600 },
    b: { left: 463, top: 49, width: 444, height: 558 },
  });
});

it('keeps the requested tab in a tree without a list and starts fresh for a different pane set', () => {
  const withoutList = { sheet: null, paneIds: [MAIN_PANE, 'a', 'b'] };
  const before = draw(target(split(main, ab), ['a', 'b']), wide, null, null, MAIN_PANE);
  const own = draw(withoutList, wide, { ...before, tree: split(group('main'), ab) }, 'b', MAIN_PANE);
  expect(own.tree).toEqual(split(group('main'), { ...ab, active: 'b' }));
  expect(draw(withoutList, wide, own, null, MAIN_PANE).tree).toBe(own.tree);
  const changed = draw({ sheet: null, paneIds: [MAIN_PANE, 'a', 'c'] }, wide, own, null, MAIN_PANE);
  expect(visible(changed)).toEqual([MAIN_PANE, 'a', 'c']);
});

it('uses the previous side at zero width and defaults to wide before the first drawing', () => {
  const next = target(split(main, a), ['a']);
  const zero = { width: 0, height: 0 };
  const before = draw(next, narrow, null, null, 'a');
  expect(draw(next, zero, before, null, 'a').narrow).toBe(true);
  expect(draw(next, zero, null, null, 'a').narrow).toBe(false);
});

it.each([[707, true], [708, false], [709, false]])('draws a %i px frame with narrow=%s', (width, expected) => {
  expect(draw(target(split(main, a), ['a']), { ...wide, width }, null, null, MAIN_PANE).narrow).toBe(expected);
});

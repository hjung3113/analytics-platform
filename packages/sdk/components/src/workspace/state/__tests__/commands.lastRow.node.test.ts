// `moveBelow` makes the panel the last row, also when the row it leaves becomes several (#4700). The menu item and the bottom band both run it.
import { describe, expect, it } from 'vitest';
import type { FreeNode, Layout } from '../../../dock/engine/tree';
import { applyCommand } from '../commands';
import type { Command, Ctx, WorkspaceState } from '../types';
import { column, draw, group, panelsOf, reload, row, stage, visit, wholeOf } from './steps.inputs';

type Rows = [px: number, node: FreeNode][];
const stack = (rows: Rows): Layout => ({ mode: 'stack', rows: rows.map(([px, node]) => ({ node: node as never, px })) });
const context = (ids: string[], away?: string[]): Ctx => ({
  viewport: { visible: 900, fitBaseline: 900, oneRow: 900 },
  spec: { panelIds: ids.filter(id => !away?.includes(id)), ...(away ? { awayIds: new Set(away) } : {}), primaryId: 'b',
    initialPreset: 'base', presets: [{ id: 'base', layout: group('b') }] },
});
const state = (rows: Rows): WorkspaceState => ({ version: 2, preset: 'base', layout: stack(rows) });
const order = (layout: Layout) => draw(layout, { sizes: false });

const moveBelow: Command = { type: 'moveBelow', panelId: 'x' };

const two = row([50, 50], group('x'), column([70, 30], group('b'), group('c')));
const three = row([50, 50], group('x'), column([50, 25, 25], group('b'), group('c'), group('d')));

describe('a panel moved to a new last row', () => {
  // The split-off rows share the height of the row they were, as in `edit.contract.node.test.ts`.
  it.each<[string, Rows, string]>([
    ['its row becomes two rows', [[300, group('a')], [800, two]], '300 (a) // 560 (b) // 240 (c) // 360 (x)'],
    ['its row becomes three rows', [[300, group('a')], [900, three]], '300 (a) // 450 (b) // 225 (c) // 225 (d) // 360 (x)'],
    ['a row that is not the last becomes two rows', [[800, two], [410, group('d')]], '560 (b) // 240 (c) // 410 (d) // 360 (x)'],
    ['control: its row keeps one group', [[300, group('a')], [500, row([50, 50], group('x'), group('b'))]], '300 (a) // 500 (b) // 360 (x)'],
    ['control: it leaves a tab group', [[500, group('x', 'b')], [410, group('c')]], '500 (b) // 410 (c) // 360 (x)'],
  ])('%s', (_, rows, expected) => {
    const start = state(rows);
    expect(draw(applyCommand(start, moveBelow, context(panelsOf(start.layout))).layout)).toBe(expected);
  });

  it('control: it was alone in a row that is not the last', () => {
    const start = state([[300, group('a')], [450, group('x')], [410, group('b')]]);
    expect(order(applyCommand(start, moveBelow, context(['a', 'b', 'x'])).layout)).toBe('(a) // (b) // (x)');
  });

  describe('in a workspace with steps', () => {
    // While a panel is absent the screen is read from the whole layout, which already counts the last row right.
    it.each<[string, string[], Rows, string, string]>([
      ['no panel is absent', [], [[300, group('a')], [800, two]], '(a) // (b) // (c) // (x)', '(a) // (b) // (c) // (x)'],
      ['no panel is absent and the row is not the last', [], [[800, two], [410, group('d')]], '(b) // (c) // (d) // (x)', '(b) // (c) // (d) // (x)'],
      ['control: the last row is absent', ['z'], [[300, group('a')], [800, two], [410, group('z')]], '(a) // (b) // (c) // (x)', '(a) // (b) // (c) // (z) // (x)'],
      ['control: a part of the split is absent', ['z'], [[300, group('a')], [900, row([50, 50], group('x'), column([50, 25, 25], group('b'), group('z'), group('c')))]],
        '(a) // (b) // (c) // (x)', '(a) // (b) // (z) // (c) // (x)'],
      ['control: the row becomes several only with the absent panel', ['z'], [[300, group('a')], [800, row([50, 50], group('x'), column([70, 30], group('b'), group('z')))]],
        '(a) // (b) // (x)', '(a) // (b) // (z) // (x)'],
    ])('%s', (_, away, rows, screen, whole) => {
      const ids = panelsOf(stack(rows));
      const [full, step] = [context(ids, []), context(ids, away)];
      const start = visit(stage(state(rows), full), step);
      const moved = applyCommand(start, moveBelow, step);
      expect([order(moved.layout), order(wholeOf(moved))]).toEqual([screen, whole]);
      expect(draw(moved.layout)).toMatch(/ 360 \(x\)$/u);
      // The same screen after a reload, and after a visit to the step that shows all panels.
      expect(draw(reload(moved, step).layout)).toBe(draw(moved.layout));
      const opened = visit(moved, full);
      expect(order(opened.layout)).toBe(whole);
      expect(draw(visit(opened, step).layout)).toBe(draw(moved.layout));
    });
  });
});

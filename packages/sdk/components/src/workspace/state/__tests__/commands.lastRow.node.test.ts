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

  // Every place `x` can have on screen and in the whole layout, where `z` is absent on this step. Only a row of its own keeps its height on the way down.
  describe.each<[string, Rows, { float?: boolean; screen: string; whole: string }]>([
    ['its own row', [[300, group('a')], [520, group('x')], [410, group('b')], [333, group('z')]],
      { screen: '300 (a) // 410 (b) // 520 (x)', whole: '300 (a) // 410 (b) // 333 (z) // 520 (x)' }],
    ['a tab group with the absent panel', [[300, group('a')], [520, group('x', 'z')], [410, group('b')]],
      { screen: '300 (a) // 410 (b) // 360 (x)', whole: '300 (a) // 520 (z) // 410 (b) // 360 (x)' }],
    ['a row beside the absent panel', [[300, group('a')], [520, row([50, 50], group('x'), group('z'))], [410, group('b')]],
      { screen: '300 (a) // 410 (b) // 360 (x)', whole: '300 (a) // 520 (z) // 410 (b) // 360 (x)' }],
    ['a row shared on screen', [[300, group('a')], [520, group('x', 'b')], [333, group('z')]],
      { screen: '300 (a) // 520 (b) // 360 (x)', whole: '300 (a) // 520 (b) // 333 (z) // 360 (x)' }],
    // Nothing moves on screen, so nothing moves in the whole: the menu has no item here.
    ['its own row, the last on screen', [[300, group('a')], [410, group('b')], [520, group('x')], [333, group('z')]],
      { screen: '300 (a) // 410 (b) // 520 (x)', whole: '300 (a) // 410 (b) // 520 (x) // 333 (z)' }],
    ['the last row on screen, in a tab group with the absent panel', [[300, group('a')], [410, group('b')], [520, group('x', 'z')]],
      { screen: '300 (a) // 410 (b) // 520 (x)', whole: '300 (a) // 410 (b) // 520 (x z)' }],
    ['the last row on screen, beside the absent panel', [[300, group('a')], [410, group('b')], [520, row([50, 50], group('x'), group('z'))]],
      { screen: '300 (a) // 410 (b) // 520 (x)', whole: '300 (a) // 410 (b) // 520 row[50.0 (x) | 50.0 (z)]' }],
    // A floating panel stands in no row, whatever place the whole keeps for its return.
    ['a float from its own row', [[300, group('a')], [520, group('x')], [410, group('b')], [333, group('z')]],
      { float: true, screen: '300 (a) // 410 (b) // 360 (x)', whole: '300 (a) // 410 (b) // 333 (z) // 360 (x)' }],
    ['a float from its own last row', [[300, group('a')], [333, group('z')], [410, group('b')], [520, group('x')]],
      { float: true, screen: '300 (a) // 410 (b) // 360 (x)', whole: '300 (a) // 333 (z) // 410 (b) // 360 (x)' }],
    ['a float from a tab group with the absent panel', [[300, group('a')], [520, group('x', 'z')], [410, group('b')]],
      { float: true, screen: '300 (a) // 410 (b) // 360 (x)', whole: '300 (a) // 520 (z) // 410 (b) // 360 (x)' }],
    ['a float from a row shared on screen', [[300, group('a')], [520, row([50, 50], group('x'), group('b'))], [333, group('z')]],
      { float: true, screen: '300 (a) // 520 (b) // 360 (x)', whole: '300 (a) // 520 (b) // 333 (z) // 360 (x)' }],
  ])('from %s', (_, rows, { float, screen, whole }) => {
    const ids = panelsOf(stack(rows));
    // A menu may name the row of `x`, whose height the workspace then remembers apart from the layout.
    describe.each([['', undefined], [', with the height of its row remembered', { pair: { height: 520 } }]] as const)('screen and whole%s', (_name, sharedRows) => {
      const shared = (ctx: Ctx): Ctx => sharedRows ? { ...ctx, spec: { ...ctx.spec, sharedRows: [{ id: 'pair', panels: ['x'] }] } } : ctx;
      const [full, step] = [shared(context(ids, [])), shared(context(ids, ['z']))];
      const seen = () => {
        const start = visit(stage({ ...state(rows), ...(sharedRows ? { sharedRows } : {}) }, full), step);
        return float ? applyCommand(start, { type: 'float', panelId: 'x', box: { x: 40, y: 40, width: 420, height: 300 } }, step) : start;
      };
      const expectResult = (moved: WorkspaceState) => {
        expect([draw(moved.layout), draw(wholeOf(moved))]).toEqual([screen, whole]);
        expect(moved.panels?.x?.place.at ?? 'free').toBe('free');
        expect(draw(reload(moved, step).layout)).toBe(screen);
        expect(draw(visit(moved, full).layout)).toBe(whole);
        expect(draw(visit(reload(moved, step), full).layout)).toBe(whole);
      };
      it('at once', () => { expectResult(applyCommand(seen(), moveBelow, step)); });
      it('after a reload', () => { expectResult(applyCommand(reload(seen(), step), moveBelow, step)); });
      it('after a visit to the step that shows all', () => { expectResult(applyCommand(visit(visit(seen(), full), step), moveBelow, step)); });
    });
  });

  it.each<[string, Rows, string]>([
    ['its own row', [[300, group('a')], [520, group('x')], [410, group('b')]], '300 (a) // 410 (b) // 360 (x)'],
    ['a shared row', [[300, group('a')], [520, row([50, 50], group('x'), group('b'))]], '300 (a) // 520 (b) // 360 (x)'],
  ])('in a workspace without steps, from a float that left %s', (_, rows, expected) => {
    const ctx = context(panelsOf(stack(rows)));
    const floated = applyCommand(state(rows), { type: 'float', panelId: 'x', box: { x: 40, y: 40, width: 420, height: 300 } }, ctx);
    const moved = applyCommand(floated, moveBelow, ctx);
    expect([draw(moved.layout), moved.panels?.x?.place.at ?? 'free']).toEqual([expected, 'free']);
    expect(draw(reload(moved, ctx).layout)).toBe(expected);
  });

  it('leaves a hidden panel hidden', () => {
    const start = state([[300, group('a')], [500, row([50, 50], group('x'), group('b'))]]);
    const ctx = context(['a', 'b', 'x']);
    const hidden = applyCommand(start, { type: 'hide', panelId: 'x' }, ctx);
    expect(applyCommand(hidden, moveBelow, ctx)).toBe(hidden);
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

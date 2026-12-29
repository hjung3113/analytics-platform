// #4493: `wholeLayout` holds the places of the panels that are not on screen. When it is trusted, what an older version may have done to the
// record meanwhile, and what is left when nothing fits.
import { describe, expect, it } from 'vitest';
import { panelOrder, type FreeNode, type Layout } from '../../../dock/engine/tree';
import { applyCommand } from '../commands';
import { readWorkspace } from '../read';
import type { Command, Ctx, WorkspaceState } from '../types';
import { carryRaised, carryView, withPlacesOf } from '../wholeLayout';
import { box, column, draw, frontOf, group, layoutOf, panelsOf, reload, row, stage, visit } from './steps.inputs';

const ids = ['p', 'a', 'b', 'c'];
const context = (away: readonly string[] = []): Ctx => ({ viewport: null, spec: {
  panelIds: ids.filter(id => !away.includes(id)), awayIds: new Set(away), primaryId: 'p', initialPreset: 'base', presets: [{ id: 'base', layout: group('p') }],
} });
const [full, fewer] = [context(), context(['b', 'c'])];
const unstepped: Ctx = { viewport: null, spec: { ...full.spec, awayIds: undefined } };
const resize = (delta: number): Command => ({ type: 'engineEdit', edit: { kind: 'resizeBoundary', path: { row: 0, path: [] }, index: 0, delta, minimums: [1, 1] } });
const start = (mode: Layout['mode']) => stage({ version: 2, preset: 'base',
  layout: layoutOf(mode, mode === 'fit' ? row([20, 30, 50], group('p'), group('a'), column([40, 60], group('b'), group('c')))
    : column([1, 1, 1], group('p'), row([30, 70], group('a'), group('b')), group('c'))) }, full);
/** The record as the step without `b` and `c` stores it. */
const stored = (mode: Layout['mode'] = 'fit'): WorkspaceState => JSON.parse(JSON.stringify(visit(start(mode), fewer)));
const withoutField = ({ wholeLayout: _whole, ...rest }: WorkspaceState): WorkspaceState => rest;

it('is stored only while the screen holds other panels', () => {
  expect(start('fit')).not.toHaveProperty('wholeLayout');
  expect(draw(stored().wholeLayout!)).toBe(draw(start('fit').layout));
  expect(visit(stored(), full)).not.toHaveProperty('wholeLayout');
});

it('a tab pick does not keep the height that only a higher minimum gives a row, also while no panel is absent', () => {
  const higher: Ctx = { ...full, spec: { ...full.spec, rowMinimum: () => 500 } };
  const height = ({ layout }: WorkspaceState) => layout.mode === 'stack' && layout.rows[0]!.px;
  const tabs = applyCommand(start('stack'), { type: 'move', panelId: 'a', target: { panelId: 'p', position: 'center' } }, full);
  const chosen = applyCommand(tabs, { type: 'resizeRow', index: 0, px: 350 }, full);
  const raised = visit(chosen, higher);
  const picked = applyCommand(raised, { type: 'activate', panelId: frontOf(raised.layout, 'p') === 'p' ? 'a' : 'p' }, higher);
  expect(picked).not.toBe(raised);
  expect([chosen, raised, picked, visit(picked, fewer)].map(height)).toEqual([350, 500, 500, 350]);
});

describe('an older version read and wrote the record meanwhile', () => {
  const edits: [string, Layout['mode'], Command][] = [
    ['moved a panel', 'fit', { type: 'move', panelId: 'a', target: { panelId: 'p', position: 'bottom' } }],
    ['changed a width a little', 'fit', resize(5_000)],
    ['hid a panel', 'fit', { type: 'hide', panelId: 'a' }],
    ['made a row lower', 'stack', { type: 'resizeRow', index: 0, px: 240 }],
  ];
  describe.each([['dropped the field', false], ['kept the field as it was', true]])('and %s', (_, kept) => {
    it.each(edits)('after it %s, the edit stays and no panel is lost', (__, mode, command) => {
      const record = stored(mode);
      const edited = applyCommand(withoutField(record), command, fewer);
      expect(draw(edited.layout)).not.toBe(draw(record.layout));
      // The older version knows no whole layout, so its record has none of its own.
      const written = { ...withoutField(edited), ...(kept ? { wholeLayout: record.wholeLayout! } : {}) };
      const opened = reload(written, fewer);
      expect(draw(opened.layout)).toBe(draw(edited.layout));
      const back = visit(opened, full);
      expect(panelsOf(back.layout).sort()).toEqual(command.type === 'hide' ? ['b', 'c', 'p'] : ['a', 'b', 'c', 'p']);
      expect(draw(visit(back, fewer).layout)).toBe(draw(edited.layout));
    });

    it('without an edit, the panels return to their places while the field is there', () => {
      const record = stored();
      const back = visit(kept ? record : withoutField(record), full);
      expect(draw(back.layout) === draw(start('fit').layout)).toBe(kept);
      expect(panelsOf(back.layout).sort()).toEqual([...ids].sort());
    });
  });

  it('opens what a step stored before the field existed, and starts one at the next step', () => {
    const old = applyCommand(withoutField(stored()), { type: 'hide', panelId: 'a' }, fewer);
    expect(draw(visit(visit(withoutField(old), full), fewer).layout)).toBe(draw(old.layout));
  });
});

describe('a value that cannot be read', () => {
  const kept = { panels: { a: { place: { at: 'float' as const, box } } }, sharedRows: { answers: { height: 300 } }, preferredSeen: { p: 420 } };
  const record = JSON.parse(JSON.stringify({ ...visit(applyCommand(start('fit'), { type: 'float', panelId: 'a', box }, full), fewer), ...kept })) as WorkspaceState;
  it.each<[string, unknown]>([
    ['a string', 'row'], ['a number', 3], ['null', null], ['a list', []], ['an empty object', {}], ['no root', { mode: 'fit' }], ['an unknown mode', { mode: 'grid', root: group('p') }],
    ['the other mode', { mode: 'stack', rows: [{ node: group('p', 'b', 'c') }] }], ['a panel twice', { mode: 'fit', root: row([1, 1], group('p', 'b'), group('b')) }],
    ['an empty group', { mode: 'fit', root: row([1, 1], group('p'), { type: 'group', panels: [], active: '' }) }], ['a negative size', { mode: 'fit', root: row([-1, 2], group('p'), group('b')) }],
  ])('%s is dropped alone', (_, wholeLayout) => {
    const opened = reload({ ...record, wholeLayout: wholeLayout as Layout }, fewer);
    expect(opened).toEqual(reload(withoutField(record), fewer));
    expect(opened).toMatchObject({ layout: record.layout, ...kept });
    expect(panelsOf(visit(opened, full).layout).sort()).toEqual(['b', 'c', 'p']);
  });

  it('a panel the menu no longer knows leaves the others where they were', () => {
    const whole = { mode: 'fit' as const, root: row([20, 20, 10, 50], group('p'), group('a'), group('gone'), column([40, 60], group('b'), group('c'))) };
    const opened = reload({ ...withoutField(stored()), layout: { mode: 'fit', root: row([50, 50], group('p'), group('a')) }, wholeLayout: whole }, fewer);
    expect(JSON.stringify(opened)).not.toContain('gone');
    expect(draw(visit(opened, full).layout)).toMatch(/^row\[\S+ \(p\) \| \S+ \(a\) \| \S+ column\[40\.0 \(b\) \| 60\.0 \(c\)\]\]$/u);
  });
});

describe('an edit that leaves nothing of the arrangement', () => {
  const state = start('fit');
  const whole: Layout = { mode: 'fit', root: row([20, 20, 30, 30], group('p'), group('a'), group('b'), group('c')) };

  it('opens an absent panel beside its old neighbour in the new one', () => {
    // No panel is named as moved, so neither the old splits nor moving some panels gives the screen.
    const view: Layout = { mode: 'fit', root: column([50, 50], group('a'), row([50, 50], group('b'), group('p'))) };
    expect(draw(carryView(whole, view, state, full.spec))).toBe('column[50.0 (a) | 50.0 row[33.3 (b) | 33.3 (c) | 33.3 (p)]]');
  });

  it('shows the screen alone when the absent panels fit nowhere, and they open at their declared place', () => {
    // A row in a row is no normal form, so what is left after taking out an absent panel never equals it.
    const view: Layout = { mode: 'fit', root: row([50, 50], group('b'), row([50, 50], group('p'), group('a'))) };
    expect(carryView(whole, view, state, full.spec)).toBe(view);
    expect(panelsOf(stage({ ...state, layout: view }, full).layout).sort()).toEqual([...ids].sort());
  });

  it('puts two arrangements without a common panel below each other', () => {
    const absent: Layout = { mode: 'fit', root: row([30, 70], group('b'), group('c')) };
    const view: Layout = { mode: 'fit', root: group('p', 'a') };
    expect(draw(carryView(absent, view, state, fewer.spec))).toBe('column[50.0 row[30.0 (b) | 70.0 (c)] | 50.0 (p a)]');
  });
});

const [p, x, y, z] = ['p', 'a', 'b', 'c'].map(id => group(id)) as [FreeNode, FreeNode, FreeNode, FreeNode];
const other = group('d');
it.each<[string, Layout['mode'], FreeNode, FreeNode, string]>([
  ['beside its neighbour and what was put below that', 'fit', row([40, 60], p, column([50, 50], x, z)), row([40, 30, 30], p, x, y), 'row[40.0 (p) | 30.0 column[50.0 (a) | 50.0 (c)] | 30.0 (b)]'],
  ['beside its neighbour alone, where the column shows another panel too', 'fit', column([20, 30, 50], x, z, other), column([50, 50], row([50, 50], x, y), other),
    'column[20.0 row[50.0 (a) | 50.0 (b)] | 30.0 (c) | 50.0 (d)]'],
  ['beside a split that is itself inside a split', 'fit', column([20, 20, 30, 30], p, x, z, other), column([20, 50, 30], p, row([30, 70], y, column([40, 60], x, z)), other),
    'column[20.0 (p) | 50.0 row[30.0 (b) | 70.0 column[40.0 (a) | 60.0 (c)]] | 30.0 (d)]'],
  ['below everything its neighbour stands for', 'fit', row([40, 60], p, column([40, 60], x, z)), row([40, 60], p, column([50, 50], x, y)), 'row[40.0 (p) | 60.0 column[20.0 (a) | 30.0 (c) | 50.0 (b)]]'],
  ['the whole width, where nothing else is shown', 'fit', column([40, 60], x, z), row([70, 30], x, y), 'row[70.0 column[40.0 (a) | 60.0 (c)] | 30.0 (b)]'],
  ['the whole row of its neighbour, and never past it', 'stack', column([1, 1], row([50, 50], column([50, 50], x, z), p), other), column([1, 1], row([50, 50], x, y), other),
    '300 row[25.0 column[50.0 (a) | 50.0 (c)] | 25.0 (p) | 50.0 (b)] // 350 (d)'],
  ['below its neighbour alone in a row that shows another panel too', 'stack', row([50, 50], x, other), row([50, 50], column([40, 60], x, y), other), '400 row[50.0 column[40.0 (a) | 60.0 (b)] | 50.0 (d)]'],
  ['below the last row of a neighbour that stands in several', 'stack', column([1, 1], x, y), column([1, 1], row([50, 50], x, y), z), '300 (a) // 350 (b) // auto (c)'],
  ['below all of its neighbour, where another panel stands between', 'fit', row([40, 60], column([50, 50], x, other), y), column([40, 30, 30], row([50, 50], x, y), z, other),
    'column[57.1 row[40.0 column[50.0 (a) | 50.0 (d)] | 60.0 (b)] | 42.9 (c)]'],
  ['beside all of its neighbour in a column, where another panel stands between', 'fit', column([30, 70], p, row([40, 60], column([50, 50], x, other), y)), column([30, 40, 30], p, row([80, 20], column([50, 50], x, y), z), other),
    'column[30.0 (p) | 70.0 row[32.0 column[50.0 (a) | 50.0 (d)] | 48.0 (b) | 20.0 (c)]]'],
  ['below some tracks of a row, where another panel stands between', 'fit', row([40, 40, 20], column([50, 50], x, other), y, p), row([60, 20, 20], column([60, 40], row([50, 50], x, y), z), other, p),
    'row[80.0 column[60.0 row[50.0 column[50.0 (a) | 50.0 (d)] | 50.0 (b)] | 40.0 (c)] | 20.0 (p)]'],
  ['beside the last row of a neighbour that was a column', 'stack', column([1, 1], x, y), row([50, 50], column([50, 50], x, y), z), '300 (a) // 350 row[50.0 (b) | 50.0 (c)]'],
  ['beside the first row of a neighbour that was a column, where it stood before that', 'stack', column([1, 1], y, z), row([50, 50], x, column([50, 50], y, z)), '300 row[50.0 (a) | 50.0 (b)] // 350 (c)'],
  ['below a whole row, where another panel stands between its first and last track', 'fit', row([40, 30, 30], x, other, y), column([40, 30, 30], row([50, 50], x, y), z, other),
    'column[57.1 row[40.0 (a) | 30.0 (d) | 30.0 (b)] | 42.9 (c)]'],
  ['right of a whole row, where another panel stands between its first and last track', 'fit', row([40, 30, 30], x, other, y), column([70, 30], row([80, 20], column([50, 50], x, y), z), other),
    'row[32.0 (a) | 24.0 (d) | 24.0 (b) | 20.0 (c)]'],
  ['below a row inside a column, where another panel stands between its first and last track', 'fit', column([30, 70], p, row([40, 30, 30], x, other, y)), column([30, 40, 10, 20], p, row([50, 50], x, y), z, other),
    'column[30.0 (p) | 56.0 row[40.0 (a) | 30.0 (d) | 30.0 (b)] | 14.0 (c)]'],
  ['right of a row inside a column, where another panel stands between its first and last track', 'fit', column([30, 70], p, row([40, 30, 30], x, other, y)), column([30, 40, 30], p, row([80, 20], column([50, 50], x, y), z), other),
    'column[30.0 (p) | 70.0 row[32.0 (a) | 24.0 (d) | 24.0 (b) | 20.0 (c)]]'],
  ['below a row of a Stack, where another panel stands between its first and last track', 'stack', column([1, 1], row([40, 30, 30], x, other, y), p), column([1, 1, 1, 1], row([50, 50], x, y), z, other, p),
    '300 row[40.0 (a) | 30.0 (d) | 30.0 (b)] // auto (c) // 350 (p)'],
  ['right of a column in a row of a Stack, where another panel stands between its first and last track', 'stack', row([50, 50], p, column([40, 30, 30], x, other, y)),
    column([1, 1], row([50, 40, 10], p, column([50, 50], x, y), z), other), '400 row[50.0 (p) | 40.0 column[40.0 (a) | 30.0 (d) | 30.0 (b)] | 10.0 (c)]'],
  ['a row right below its neighbour, before a row that is absent', 'stack', column([1, 1, 1], x, z, other), column([1, 1, 1], x, y, other), '300 (a) // auto (b) // 350 (c) // 400 (d)'],
  ['a row of its own, counted on screen', 'stack', column([1, 1, 1], p, x, z), column([1, 1, 1], x, y, z), '300 (p) // 350 (a) // auto (b) // 400 (c)'],
  ['a row of its own between two rows of one column', 'stack', row([50, 50], p, column([50, 50], x, z)), column([1, 1, 1], x, y, z), '400 row[50.0 (p) | 50.0 column[23.1 (a) | 26.9 (b) | 50.0 (c)]]'],
  ['a track with its share', 'fit', x, row([25, 75], x, y), 'row[25.0 (a) | 75.0 (b)]'],
  ['a row between others, with its share of the one above', 'fit', column([4000, 6000], x, z), column([20, 30, 50], x, y, z), 'column[16.0 (a) | 24.0 (b) | 60.0 (c)]'],
  ['an outer column beside a split', 'fit', column([40, 60], x, z), row([30, 70], y, column([40, 60], x, z)), 'row[30.0 (b) | 70.0 column[40.0 (a) | 60.0 (c)]]'],
  ['a column before the panels inside it', 'fit', p, row([20, 80], p, column([30, 70], x, row([50, 50], y, z))), 'row[20.0 (p) | 80.0 column[30.0 (a) | 70.0 row[50.0 (b) | 50.0 (c)]]]'],
])('gives a panel the place it has in the other arrangement: %s', (_, mode, into, from, expected) => {
  expect(draw(withPlacesOf(layoutOf(mode, into), layoutOf(mode, from)))).toBe(expected);
});

it.each([[1, 1, 1], [30, 30, 40], [400, 300, 300]])('carries a small resize at stored weights %i, %i, %i', (...sizes) => {
  const there = context(['b', 'c']);
  const gone = visit(stage({ version: 2, preset: 'base', layout: layoutOf('fit', row(sizes, group('p'), group('a'), group('b', 'c'))) }, full), there);
  const edited = applyCommand(gone, resize(5_000), there);
  expect(draw(visit(visit(edited, full), there).layout, { digits: 3 })).toBe(draw(edited.layout, { digits: 3 }));
});

it('keeps the tab in front when a step is applied again beside a panel nobody placed', () => {
  // `b` is new here: it opens at its declared place at every stage. The main result had come to the front of its group by itself.
  const ctx: Ctx = { viewport: null, spec: { ...context(['c']).spec, presets: [{ id: 'base', layout: row([50, 50], group('p', 'a'), group('b')) }] } };
  const first = stage({ version: 2, preset: 'base', layout: { mode: 'fit', root: group('a', 'c') } }, ctx);
  const active = ({ layout }: WorkspaceState) => layout.mode === 'fit' && layout.root.type === 'branch' ? layout.root.children.map(node => node.type === 'group' && node.active) : [];
  expect(active(first)).toContain('p');
  expect(stage(first, ctx)).toBe(first);
});

it('takes a panel in where «show» opened it', () => {
  const ctx = context(['c']);
  const hidden = applyCommand(stage({ version: 2, preset: 'base', layout: { mode: 'fit', root: group('p', 'a') } }, ctx), { type: 'hide', panelId: 'b' }, ctx);
  const shown = applyCommand(hidden, { type: 'show', panelId: 'b' }, ctx);
  expect(panelsOf(shown.wholeLayout ?? shown.layout)).toContain('b');
});

describe('the first command takes in a panel nobody placed', () => {
  /** `b` is declared right of `p`. A person put `c` below `p`, and this step lacks it. */
  const ctx: Ctx = { viewport: null, spec: { ...context(['c']).spec, panelIds: ['p', 'a', 'b'], presets: [{ id: 'base', layout: row([50, 50], group('p'), group('b')) }] } };
  it.each<[string, Layout, string]>([
    ['in Fit beside the split of its neighbour', { mode: 'fit', root: row([50, 50], group('a'), column([50, 50], group('p'), group('c'))) }, 'row[(a) | column[(p) | (c)] | (b)]'],
    ['in Stack beside that split, in the same row', { mode: 'stack', rows: [{ node: row([50, 50], column([50, 50], group('p'), group('c')), group('a')) as never }] }, 'row[column[(p) | (c)] | (b) | (a)]'],
    ['in Stack in the row of its neighbour, and not beside the row below', { mode: 'stack', rows: ['p', 'c', 'a'].map(id => ({ node: group(id) })) }, 'row[(p) | (b)] // (c) // (a)'],
  ])('%s', (_, layout, expected) => {
    const visited = stage({ version: 2, preset: 'base', layout }, ctx);
    expect(panelsOf(visited.wholeLayout!)).not.toContain('b');
    const edited = applyCommand(visited, { type: 'resizeEdge', edge: 'left', px: 123 }, ctx);
    expect(draw(edited.layout)).toBe(draw(visited.layout));
    expect(draw(edited.wholeLayout!, { sizes: false })).toBe(expected);
  });
});

describe('a height mode the user returns to takes in the panels that came since', () => {
  const mode = (to: Layout['mode']): Command => ({ type: 'mode', mode: to });

  it('beside the last row of a column of the other mode, and leaves that mode as it was', () => {
    const at = (away: string[], layout: FreeNode): Ctx => ({ ...full, spec: { ...context(away).spec, presets: [{ id: 'base', layout }] } });
    const before = at(['b', 'c'], row([40, 60], group('a'), group('p')));
    // `b` comes in front of `p` as a tab, and `c` beside both.
    const after = at([], row([30, 40, 30], group('a'), group('b', 'p'), group('c')));
    const run = (state: WorkspaceState, ctx: Ctx, ...commands: Command[]) => commands.reduce((current, command) => applyCommand(current, command, ctx), state);
    const own = run(stage({ version: 2, preset: 'base', layout: { mode: 'fit', root: row([40, 60], group('a'), group('p')) } }, before), before,
      mode('stack'), { type: 'moveBelow', panelId: 'p' }, mode('fit'));
    const fit = run(visit(own, after), after, { type: 'move', panelId: 'p', target: { panelId: 'b', position: 'bottom' } });
    expect(draw(fit.layout, { sizes: false })).toBe('column[(a) | row[column[(b) | (p)] | (c)]]');
    const stack = run(fit, after, mode('stack'));
    expect(draw(stack.layout, { sizes: false })).toBe('(a) // (b) // row[(p) | (c)]');
    expect(draw(reload(stack, after).layout)).toBe(draw(stack.layout));
    expect(draw(run(stack, after, mode('fit')).layout)).toBe(draw(fit.layout));
  });

  it('beside the smallest part that holds its neighbour, where another panel stands between', () => {
    const root = (...nodes: FreeNode[]): Layout => layoutOf('stack', column(nodes.map(() => 1), ...nodes));
    const kept: Layout = { mode: 'fit', root: row([40, 60], group('a'), column([50, 50], group('b'), group('c'))) };
    const beside = row([50, 50], group('a'), group('b'));
    // `p` came between the two rows after the user left Fit.
    const state = stage({ version: 2, preset: 'base', layout: root(beside, group('p'), group('c')), otherMode: { preset: 'base', layout: kept, entered: root(beside, group('c')) } }, full);
    expect(draw(applyCommand(state, mode('fit'), full).layout, { sizes: false })).toBe('column[row[(a) | column[(b) | (c)]] | (p)]');
  });
});

describe('the other records of a workspace with steps', () => {
  it('has no undo record of a hide: the whole layout reopens the panel where it was', () => {
    const hidden = applyCommand(start('fit'), { type: 'hide', panelId: 'a' }, full);
    expect(hidden).not.toHaveProperty('hiddenLayout');
    expect(hidden.panels?.a).toEqual({ place: { at: 'hidden' } });
    const moved = applyCommand(reload(hidden, full), { type: 'move', panelId: 'c', target: { panelId: 'p', position: 'top' } }, full);
    expect(draw(applyCommand(moved, { type: 'show', panelId: 'a' }, full).layout)).toBe('row[20.0 column[50.0 (c) | 50.0 (p)] | 30.0 (a) | 50.0 (b)]');
  });

  it('reads the undo record of an older hide as its whole layout, once', () => {
    const old = applyCommand(withoutField(start('fit')), { type: 'hide', panelId: 'a' }, unstepped);
    expect(old.hiddenLayout).toBeDefined();
    const opened = reload(old, full);
    expect(opened).not.toHaveProperty('hiddenLayout');
    expect(draw(applyCommand(opened, { type: 'show', panelId: 'a' }, full).layout)).toBe(draw(start('fit').layout));
  });

  it.each([['fit', 'stack'], ['stack', 'fit']] as const)('keeps the absent places in both height modes, from %s', (mode, other) => {
    const record = stored(mode);
    const switched = applyCommand(record, { type: 'mode', mode: other }, fewer);
    expect(panelsOf(visit(switched, full).layout).sort()).toEqual([...ids].sort());
    const back = applyCommand(reload(switched, fewer), { type: 'mode', mode }, fewer);
    expect(draw(visit(back, full).layout)).toBe(draw(start(mode).layout));
    // From the full step too, where the other mode was only ever used without them.
    expect(draw(applyCommand(visit(switched, full), { type: 'mode', mode }, full).layout)).toBe(draw(start(mode).layout));
  });

  it('forgets a deleted panel in the whole layout and in both modes', () => {
    const switched = applyCommand(stored(), { type: 'mode', mode: 'stack' }, fewer);
    expect(JSON.stringify(switched.otherMode)).toContain('"c"');
    const deleted = applyCommand(switched, { type: 'delete', panelId: 'c' }, fewer);
    expect(JSON.stringify(deleted)).not.toContain('"c"');
    expect(panelsOf(deleted.wholeLayout!)).toEqual(expect.arrayContaining(['p', 'a', 'b']));
  });

  it.each<[string, Command]>([['a preset', { type: 'preset', id: 'base' }], ['«기본 배치»', { type: 'reset' }]])('%s drops the places of the absent panels', (_, command) => {
    const chosen = applyCommand(stored(), command, fewer);
    expect(panelsOf(chosen.wholeLayout ?? chosen.layout).sort()).toEqual(['a', 'p']);
  });

  it('a declaration without steps takes the panels back and drops the field', () => {
    const opened = reload(stored(), unstepped);
    expect(opened).not.toHaveProperty('wholeLayout');
    expect(draw(opened.layout)).toBe(draw(start('fit').layout));
  });
});

describe('a row that a preferred height raised', () => {
  const heights: Record<string, number> = { b: 430, e: 600, f: 700 };
  /** The step with `shown`, which lacks `away`. A row asks for the highest preference of its panels. */
  const at = (shown: readonly string[], { away = [], spec = {}, visible = 900, asks = heights }: { away?: string[]; spec?: Partial<Ctx['spec']>; visible?: number; asks?: Record<string, number> } = {}): Ctx => ({
    viewport: { visible, fitBaseline: visible, oneRow: visible },
    spec: {
      ...full.spec, panelIds: [...shown], awayIds: new Set(away), initialMode: 'stack',
      preferredHeights: new Map(Object.entries(asks).filter(([id]) => shown.includes(id))),
      rowPreferred: node => Math.max(...panelOrder(node).map(id => asks[id] ?? 0)) || undefined,
      ...spec,
    },
  });
  const rows = (...all: [FreeNode, number][]): WorkspaceState => ({ version: 2, preset: 'base', layout: { mode: 'stack', rows: all.map(([node, px]) => ({ node, px })) as never } });
  const height = (layout: Layout, id: string) => layout.mode === 'stack' ? layout.rows.find(({ node }) => panelOrder(node).includes(id))?.px : undefined;
  /** `layout` with the row of `id` as high as `px`: the only thing a raise changes. */
  const except = (layout: Layout, id: string, px: number) => layout.mode === 'stack'
    ? { ...layout, rows: layout.rows.map(each => panelOrder(each.node).includes(id) ? { ...each, px } : each) } : layout;
  /** `b` opens as a tab of `a`, where the preset has it. */
  const tabs = { presets: [{ id: 'base', layout: column([1, 1], group('p'), group('a', 'b')) }] };

  describe('by a tab that nobody placed', () => {
    const [first, last] = [at(['p', 'a', 'c'], { away: ['d'], spec: tabs }), at(['p', 'd', 'a', 'c', 'b'], { spec: tabs })];
    const earlier = at(['p', 'a', 'c', 'b'], { away: ['d'], spec: tabs });
    const begin = () => stage(applyCommand(rows([row([1, 1], group('p'), group('d')), 400], [group('a'), 300], [group('c'), 300]), { type: 'resizeRow', index: 1, px: 238 }, at(['p', 'd', 'a', 'c'])), first);

    it('has that height at every step, and after a save', () => {
      const raised = stage(begin(), last);
      expect(draw(raised.layout, { sizes: false })).toContain('(a b)');
      const back = stage(raised, earlier);
      expect([raised, back, stage(back, last), visit(reload(raised, last), earlier), visit(visit(raised, earlier), last)].map(({ layout }) => height(layout, 'a'))).toEqual([430, 430, 430, 430, 430]);
    });

    it('changes only that height of the whole, which does not take the tab in', () => {
      const before = begin();
      const raised = stage(before, earlier);
      expect(height(raised.layout, 'b')).toBe(430);
      expect(raised.wholeLayout).toEqual(except(before.wholeLayout!, 'a', 430));
      expect(raised.memory).toEqual(before.memory);
    });

    it('keeps the height the user gives it afterwards, and rises again only for a higher preference', () => {
      const raised = stage(begin(), last);
      const lowered = applyCommand(raised, { type: 'resizeRow', index: 1, px: 260 }, last);
      const visited = visit(visit(lowered, earlier), last);
      expect([lowered, visited].map(({ layout }) => height(layout, 'a'))).toEqual([260, 260]);
      const asks = { ...heights, b: 520 };
      const again = stage(visited, at(last.spec.panelIds, { spec: tabs, asks }));
      expect(height(stage(again, at(earlier.spec.panelIds, { away: ['d'], spec: tabs, asks })).layout, 'a')).toBe(520);
    });

    it('has that height at every step when the first measurement raised it', () => {
      const opened = readWorkspace(JSON.parse(JSON.stringify(begin())), earlier.spec, { ...earlier, viewport: null });
      expect(height(opened.layout, 'a')).toBe(238);
      const measured = applyCommand(opened, { type: 'restoreRows' }, earlier);
      expect([measured, stage(measured, last)].map(({ layout }) => height(layout, 'a'))).toEqual([430, 430]);
    });

    it.each<[string, Command, string]>([
      ['hide', { type: 'hide', panelId: 'a' }, 'b'], ['show', { type: 'show', panelId: 'c' }, 'b'], ['move', { type: 'moveBelow', panelId: 'c' }, 'b'],
    ])('has that height at every step when a %s before the first measurement raised it', (kind, command, id) => {
      const asks = {};
      const here = at(['p', 'a', 'c', 'b'], { away: ['d'], spec: tabs, asks });
      const start = stage(rows([row([1, 1], group('p'), group('d')), 400], [group('c'), 300], [group('a', 'b'), 238]), here);
      const opened = kind === 'show' ? applyCommand(start, { type: 'hide', panelId: 'c' }, here) : start;
      const edited = applyCommand(opened, command, earlier);
      expect([edited, stage(edited, last)].map(({ layout }) => height(layout, id))).toEqual([430, 430]);
    });

    it('has that height when the user returns to this height mode', () => {
      const fit = applyCommand(begin(), { type: 'mode', mode: 'fit' }, first);
      const stack = applyCommand(stage(fit, last), { type: 'mode', mode: 'stack' }, last);
      expect([stack, stage(stack, earlier)].map(({ layout }) => height(layout, 'a'))).toEqual([430, 430]);
    });
  });

  describe('by a member of a shared row', () => {
    const shared = { sharedRows: [{ id: 'answers', panels: ['a', 'b', 'e', 'f'] }] };
    const step = (...shown: string[]) => at(shown, { spec: shared, visible: 600 });
    const start: WorkspaceState = { ...rows([group('p'), 400], [group('a'), 300]), sharedRows: { answers: { height: 300 } } };
    const both = ({ layout, sharedRows }: WorkspaceState, id: string) => [height(layout, id), sharedRows?.answers?.height];

    it.each<[string, Ctx[], string, number]>([
      ['an unrelated panel arrives', [step('p', 'a', 'b', 'c')], 'a', 430],
      ['a third member arrives', [step('p', 'a', 'b', 'e'), step('p', 'a', 'b', 'e', 'c')], 'a', 600],
      ['the member leaves', [step('p', 'a')], 'a', 430],
      ['the other member leaves', [step('p', 'b')], 'b', 430],
    ])('stays as high as its remembered height when %s', (_, steps, id, px) => {
      const raised = stage(start, step('p', 'a', 'b'));
      expect(both(raised, 'a')).toEqual([430, 430]);
      expect(both(steps.reduce(stage, raised), id)).toEqual([px, px]);
    });

    it('stays as high as its remembered height when a member is hidden and shown', () => {
      const here = step('p', 'a', 'b');
      const hidden = applyCommand(stage(start, here), { type: 'hide', panelId: 'a' }, here);
      const shown = applyCommand(hidden, { type: 'show', panelId: 'a' }, here);
      expect([both(hidden, 'b'), both(stage(hidden, step('p', 'a', 'b', 'c')), 'b'), both(shown, 'a')]).toEqual([[430, 430], [430, 430], [430, 430]]);
    });
  });

  it('leaves out a height that only a minimum gave, also beside a raised row', () => {
    const start = stage(rows([group('p'), 250], [group('a'), 238], [group('c'), 260]), at(['p', 'a', 'c']));
    const higher = at(['p', 'a', 'c', 'b'], { spec: { ...tabs, rowMinimum: () => 350 } });
    const raised = stage(start, higher);
    expect(['p', 'a', 'c'].map(id => height(raised.layout, id))).toEqual([350, 430, 350]);
    expect(raised.wholeLayout).toEqual(except(start.layout, 'a', 430));
  });

  it('changes nothing in the whole for a raised row of panels nobody placed', () => {
    const below = { below: ['b'] };
    const start = stage(rows([group('p'), 250], [group('a'), 238]), at(['p', 'a']));
    const opened = stage(start, at(['p', 'a', 'b'], { spec: below, asks: {} }));
    const raised = stage(opened, at(['p', 'a', 'b'], { spec: below }));
    expect([opened, raised].map(({ layout }) => height(layout, 'b'))).toEqual([360, 430]);
    expect(raised.wholeLayout).toEqual(start.layout);
  });

  it('never lowers a row of the whole', () => {
    const [low, high, whole] = [238, 430, 500].map(px => rows([group('p'), 250], [group('a', 'b'), px]));
    // The raise is answered, and the whole is taller already.
    const state = { ...high!, wholeLayout: whole!.layout, preferredSeen: { b: 430 } };
    expect(carryRaised(low!, state, at(['p', 'a', 'b']))).toBe(state);
  });

  it('carries two raised rows, each to the row that holds its panels', () => {
    const asks = { a: 500, c: 620 };
    const start = stage(rows([group('d'), 210], [group('p'), 220], [row([1, 3], group('a', 'e'), group('b')), 238], [group('c'), 240]), at(['d', 'p', 'a', 'e', 'b', 'c'], { asks: {} }));
    const raised = stage(start, at(['p', 'a', 'c'], { away: ['d', 'e', 'b'], asks }));
    expect(raised.wholeLayout).toEqual(except(except(start.layout, 'a', 500), 'c', 620));
  });

  it('keeps the raised row and its neighbour when they are one row beside an absent panel', () => {
    const beside = row([1, 1], group('a'), column([1, 1], group('b'), group('c')));
    const [every, some] = [at(['p', 'a', 'b', 'c'], { asks: {} }), at(['p', 'b', 'c'], { away: ['a'] })];
    const start = stage(rows([group('p'), 300], [beside, 600]), every);
    const raised = stage(start, some);
    const returned = stage(raised, at(['p', 'a', 'b', 'c']));
    const seen = [raised, stage(returned, some)];
    expect(seen.map(({ layout }) => ['p', 'b', 'c'].map(id => height(layout, id)))).toEqual([[300, 430, 300], [300, 430, 300]]);
    expect(draw(raised.wholeLayout!, { sizes: false })).toBe(draw(start.layout, { sizes: false }));
    // The absent panel comes back to its own row, which is as high as after the same resize by hand.
    const quiet = at(['p', 'b', 'c'], { away: ['a'], asks: {} });
    const dragged = applyCommand(stage(start, quiet), { type: 'resizeRow', index: 1, px: 430 }, quiet);
    expect(raised.wholeLayout).toEqual(dragged.wholeLayout);
    expect(height(returned.layout, 'a')).toBe(730);
  });
});

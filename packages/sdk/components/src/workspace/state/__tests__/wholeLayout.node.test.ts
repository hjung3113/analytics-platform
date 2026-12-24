// #4493: `wholeLayout` holds the places of the panels that are not on screen. When it is trusted, what an older version may have done to the
// record meanwhile, and what is left when nothing fits.
import { describe, expect, it } from 'vitest';
import type { Layout } from '../../../dock/engine/tree';
import { applyCommand } from '../commands';
import type { Command, Ctx, WorkspaceState } from '../types';
import { carryView } from '../wholeLayout';
import { box, column, draw, group, layoutOf, panelsOf, reload, row, stage, visit } from './steps.inputs';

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
    expect(draw(carryView(whole, view, [], state, full.spec))).toBe('column[50.0 (a) | 50.0 row[33.3 (b) | 33.3 (c) | 33.3 (p)]]');
  });

  it('shows the screen alone when the absent panels fit nowhere, and they open at their declared place', () => {
    // A row in a row is no normal form, so what is left after taking out an absent panel never equals it.
    const view: Layout = { mode: 'fit', root: row([50, 50], group('b'), row([50, 50], group('p'), group('a'))) };
    expect(carryView(whole, view, [], state, full.spec)).toBe(view);
    expect(panelsOf(stage({ ...state, layout: view }, full).layout).sort()).toEqual([...ids].sort());
  });

  it('puts two arrangements without a common panel below each other', () => {
    const absent: Layout = { mode: 'fit', root: row([30, 70], group('b'), group('c')) };
    const view: Layout = { mode: 'fit', root: group('p', 'a') };
    expect(draw(carryView(absent, view, [], state, fewer.spec))).toBe('column[50.0 row[30.0 (b) | 70.0 (c)] | 50.0 (p a)]');
  });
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

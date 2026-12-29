// #4493: a panel the current step does not have (`awayIds`) keeps its place, size and hidden or floated state until the step has it again.
import { describe, expect, it } from 'vitest';
import type { FreeNode, Layout } from '../../../dock/engine/tree';
import { applyCommand } from '../commands';
import type { Command, Ctx, WorkspaceState } from '../types';
import { replays } from './placementReplay.inputs';
import { box, branch, draw, group, layoutOf, panelsOf, reload, stage } from './steps.inputs';

const state = (layout: Layout, marked?: string[]): WorkspaceState => ({ version: 2, preset: 'base', layout, ...(marked?.length ? { memory: { marked } } : {}) });
const everyPanel = ['p', 'a', 'b', 'c', 'd'];
function context(away: readonly string[] = [], primaryId = 'p', ids = everyPanel): Ctx {
  return { viewport: null, spec: { panelIds: ids.filter(id => !away.includes(id)), awayIds: new Set(away), primaryId, initialPreset: 'base', presets: [{ id: 'base', layout: group(primaryId) }] } };
}
const shown = ({ layout }: WorkspaceState) => panelsOf(layout).sort();

describe.each(['fit', 'stack'] as const)('%s', mode => {
  it.each([
    ['two panels of one group', branch('row', [20, 30, 50], group('p', 'c'), group('a', 'b'), group('d')), ['a', 'b']],
    ['two neighbours of one split', branch('row', [20, 25, 23, 32], group('p'), group('c', 'd'), group('a'), group('b')), ['a', 'b']],
    ['a tab and two neighbours', branch('row', [20, 25, 23, 32], group('p'), group('d', 'a'), group('b'), group('c')), ['a', 'b', 'c']],
    ['a row and two of another', branch('column', [60, 40], branch('row', [40, 35, 25], group('p', 'd'), group('a'), group('b')), group('c')), ['a', 'b', 'c']],
    ['a nested split', branch('row', [50, 50], group('p', 'd'), branch('column', [30, 50, 20], group('a'), group('b'), group('c'))), ['a', 'b', 'c']],
  ])('%s leave together and return as they were', (_, root, away) => {
    const start = state(layoutOf(mode, root));
    const gone = stage(start, context(away));
    expect(shown(gone)).toEqual(everyPanel.filter(id => !away.includes(id)).sort());
    expect(stage(gone, context()).layout).toEqual(start.layout);
    expect(reload(reload(gone, context(away)), context()).layout).toEqual(start.layout);
  });

  it('returns two of three while the third stays away, then the third', () => {
    const start = state(layoutOf(mode, branch('row', [20, 25, 23, 32], group('p', 'd'), group('a'), group('b'), group('c'))));
    const gone = stage(start, context(['a', 'b', 'c']));
    const two = stage(gone, context(['b']));
    expect(shown(two)).toEqual(['a', 'c', 'd', 'p']);
    expect(stage(two, context()).layout).toEqual(start.layout);
  });

  it('keeps one of them hidden, and «show» opens it after the others are back', () => {
    const start = state(layoutOf(mode, branch('row', [20, 25, 23, 32], group('p', 'd'), group('a'), group('b'), group('c'))));
    const hidden = applyCommand(start, { type: 'hide', panelId: 'b' }, context());
    const back = stage(reload(stage(hidden, context(['a', 'b', 'c'])), context(['a', 'b', 'c'])), context());
    expect(back.layout).toEqual(hidden.layout);
    expect(back.panels).toEqual(hidden.panels);
    expect(shown(applyCommand(back, { type: 'show', panelId: 'b' }, context()))).toEqual([...everyPanel].sort());
  });
});

it('keeps the sizes between panels that were away when a size is changed meanwhile', () => {
  const start = state(layoutOf('fit', branch('row', [200_000, 250_000, 230_000, 320_000], group('p'), group('d'), group('a'), group('b'))));
  const ctx = context(['a', 'b', 'c']);
  const resized = applyCommand(stage(start, ctx), { type: 'engineEdit', edit: { kind: 'resizeBoundary', path: { row: 0, path: [] }, index: 0, delta: 50_000, minimums: [1, 1] } }, ctx);
  const { layout } = stage(resized, context(['c']));
  const sizes = layout.mode === 'fit' && layout.root.type === 'branch' ? layout.root.sizes : [];
  expect(sizes[1]! / sizes[2]!).toBeCloseTo(250 / 230, 4);
  expect(sizes[2]! / sizes[3]!).toBeCloseTo(230 / 320, 4);
});

it.each<[string, Command]>([
  ['hidden', { type: 'hide', panelId: 'a' }],
  ['floated', { type: 'float', panelId: 'a', box }],
])('shows a %s panel while it is the main result, and returns it to that state', (_, command) => {
  const start = applyCommand(state(layoutOf('fit', branch('row', [50, 30, 20], group('p'), group('a'), group('b', 'c', 'd')))), command, context());
  const asMain = reload(stage(start, context([], 'a')), context([], 'a'));
  expect(shown(asMain)).toEqual([...everyPanel].sort());
  const back = reload(asMain, context());
  expect(back.panels?.a).toEqual(start.panels?.a);
  expect(back.layout).toEqual(start.layout);
});

it('forgets a panel that was deleted while the others were away', () => {
  const start = state(layoutOf('fit', branch('row', [20, 40, 40], group('p', 'c', 'd'), group('a'), group('b'))));
  const deleted = applyCommand(stage(start, context(['a', 'b'])), { type: 'delete', panelId: 'a' }, context(['a', 'b']));
  expect(JSON.stringify(deleted)).not.toContain('"a"');
  expect(shown(stage(deleted, context(['a'])))).toEqual(['b', 'c', 'd', 'p']);
});

it('returns every panel once the user changed the structure they left', () => {
  const start = state(layoutOf('fit', branch('row', [20, 40, 40], group('p', 'c'), group('d', 'a'), group('b'))));
  const ctx = context(['a', 'b']);
  const moved = applyCommand(stage(start, ctx), { type: 'move', panelId: 'd', target: { panelId: 'p', position: 'center' } }, ctx);
  // `d` left the group it shared with `a`, which stays where it was.
  expect(draw(stage(moved, context()).layout)).toBe('row[20.0 (p c d) | 40.0 (a) | 40.0 (b)]');
});

it('opens a record written before panels left one at a time where it always did', () => {
  // The stored state of a real sequence: `p5` left alone, with the one record per branch of that time.
  const { input } = replays.find(({ seed }) => seed === 254)!;
  const ids = ['trend', 'p1', 'p2', 'p4', 'p5', 'flt1'];
  const opened = reload(reload(input, context(['p5'], 'trend', ids)), context([], 'trend', ids));
  expect(opened.layout).toEqual({ mode: 'fit', root: branch('column', [500_000, 500_000],
    branch('row', [2_000_000, 500_000, 500_000], group('trend', 'p1'), branch('column', [500_000, 250_000], group('p5'), group('p4')), group('p2')), group('flt1')) });
});

const putAway = { hidden: (panelId: string): Command => ({ type: 'hide', panelId }), floated: (panelId: string): Command => ({ type: 'float', panelId, box }) };

describe.each(['hidden', 'floated'] as const)('a main result %s in the other step', how => {
  const steps = (preset: FreeNode) => {
    const there = context(['a', 'b'], 'c');
    return { here: context(), there: { ...there, spec: { ...there.spec, presets: [{ id: 'base', layout: preset }] } } };
  };
  const visit = (start: WorkspaceState, { here, there }: ReturnType<typeof steps>) => {
    const live = stage(start, there);
    const gone = reload(live, there);
    expect(gone.layout).toEqual(live.layout);
    const back = reload(gone, here);
    expect(back.layout).toEqual(start.layout);
    expect(back.panels).toEqual(start.panels);
    expect(back.memory?.marked).toEqual(start.memory?.marked);
    return gone.layout.mode === 'fit' ? gone.layout.root : gone.layout.rows;
  };
  const arranged = state(layoutOf('fit', branch('row', [200_000, 250_000, 230_000, 320_000], group('p', 'd'), group('a', 'c'), group('b'), group('x'))));

  it.each<[string, FreeNode]>([
    ['before them', branch('row', [75, 25], group('c'), group('p', 'd'))],
    ['below them', branch('column', [40, 60], branch('row', [1, 1], group('p'), group('d')), group('c'))],
    ['in their group', group('p', 'c', 'd')],
  ])('opens where the person left it and not %s, where the preset of this step has it', (_, preset) => {
    const start = applyCommand(arranged, putAway[how]('c'), context());
    expect(visit(start, steps(preset))).toMatchObject({ dir: 'row', children: [group('p', 'd'), group('c')], sizes: [200_000, 250_000] });
  });

  it.each([
    ['another row', { sharedRows: [{ id: 'tables', panels: ['d'] }] }],
    ['the bottom row', { below: ['d'] }],
  ])('does not follow a panel of its preset group that declares %s', (_, declared) => {
    const { here, there } = steps(branch('row', [25, 75], group('p'), group('c', 'd')));
    const start = applyCommand(state(layoutOf('fit', branch('column', [60, 40], branch('row', [40, 60], group('p'), group('a', 'c', 'b')), group('d')))), putAway[how]('c'), here);
    const gone = visit(start, { here, there: { ...there, spec: { ...there.spec, ...declared } } });
    expect(gone).toMatchObject({ dir: 'column', children: [{ dir: 'row', children: [group('p'), group('c')] }, group('d')] });
  });

  it('opens where the user had placed it, not where the preset has it', () => {
    const { here, there } = steps(branch('row', [25, 75], group('p', 'd'), group('c')));
    const placed = applyCommand(arranged, { type: 'move', panelId: 'c', target: { panelId: 'p', position: 'bottom' } }, here);
    const gone = visit(applyCommand(placed, putAway[how]('c'), here), { here, there });
    expect(gone).toMatchObject({ dir: 'column', children: [group('p', 'd'), group('c')] });
  });

  it('opens beside the same panels once its old neighbour joined another group', () => {
    const { here, there } = steps(branch('row', [25, 75], group('p', 'd'), group('c')));
    let start = applyCommand(arranged, { type: 'move', panelId: 'c', target: { panelId: 'b', position: 'bottom' } }, here);
    start = applyCommand(start, putAway[how]('c'), here);
    start = applyCommand(start, { type: 'move', panelId: 'b', target: { panelId: 'a', position: 'center' } }, here);
    expect(visit(start, { here, there })).toMatchObject({ dir: 'row', children: [group('p', 'd'), group('c')] });
  });
});

it.each(['hidden', 'floated'] as const)('returns the panels that were away around one the user has %s meanwhile', how => {
  const start = state(layoutOf('fit', branch('column', [60, 40], branch('row', [15, 35, 20, 30], group('p', 'c'), group('d'), group('a'), group('b')), group('x'))));
  const ids = [...everyPanel, 'x'];
  const [here, there] = [context([], 'p', ids), context(['a', 'b', 'x'], 'p', ids)];
  const gone = applyCommand(reload(stage(start, there), there), putAway[how]('c'), there);
  // By way of a third step too: the records are trimmed there.
  for (const [way, from] of [['directly', gone], ['by a third step', reload(stage(gone, context(['a', 'b', 'x', 'd'], 'p', ids)), there)]] as const) {
    expect(draw(reload(from, here).layout), way).toBe('column[60.0 row[15.0 (p) | 35.0 (d) | 20.0 (a) | 30.0 (b)] | 40.0 (x)]');
  }
});

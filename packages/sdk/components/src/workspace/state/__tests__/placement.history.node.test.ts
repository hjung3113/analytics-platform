import { expect, it } from 'vitest';
import { CAP, FULL } from '../../../dock/engine/shares';
import { locatePanel, panelOrder, type FreeNode, type Layout } from '../../../dock/engine/tree';
import { applyCommand } from '../commands';
import { readWorkspace } from '../read';
import type { Ctx, WorkspaceSpec, WorkspaceState, DepartureRecord } from '../types';
import { type Slot, insert, removePanels } from '../../../dock/engine/edit';
import { drawnRows, resolveRowLimits } from '../rows';
import { comparePlacementTargets, placementTarget } from '../placement';

// Placement witnesses across explicit edits
{
const group = (...panels: string[]) => ({ type: 'group' as const, panels, active: panels[0]! });
const branch = <Direction extends 'row' | 'column'>(dir: Direction, sizes: number[], ...children: FreeNode[]) =>
  ({ type: 'branch' as const, dir, sizes, children });
const fit = (root: FreeNode): Layout => ({ mode: 'fit', root });
const viewport = { visible: 1200, fitBaseline: 1200, oneRow: 1200 };
const context = (panelIds: string[], changes?: Partial<WorkspaceSpec>, measured = false): Ctx => ({
  viewport: measured ? viewport : null,
  spec: { panelIds, primaryId: 'p', initialPreset: 'base', presets: [{ id: 'base', layout: group('p') }], ...changes },
});
const state = (layout: Layout, marked?: string[]): WorkspaceState => ({
  version: 2, preset: 'base', layout, ...(marked ? { memory: { marked } } : {}),
});
const stage = (previous: WorkspaceState, ids: string[]) => applyCommand(previous, { type: 'stage' }, context(ids));
const records = ({ memory }: WorkspaceState) => memory?.departures?.map(({ panelId }) => panelId) ?? [];
const tabs = (workspace: WorkspaceState, id: string) => locatePanel(workspace.layout, id)?.group.panels;
const sizes = ({ layout }: WorkspaceState) =>
  layout.mode === 'fit' && layout.root.type === 'branch' ? layout.root.sizes : undefined;
const heights = ({ layout }: WorkspaceState) => layout.mode === 'stack' ? layout.rows.map(({ px }) => px) : undefined;

it('O-revert ends the historical slot before a move is undone', () => {
  const away = stage(state(fit(branch('row', [20, 30, 50], group('p'), group('a'), group('b'))), ['a']), ['p', 'b']);
  expect(records(away)).toEqual(['a']);
  const ctx = context(['p', 'b']);
  const moved = applyCommand(away, { type: 'move', panelId: 'b', target: { panelId: 'p', position: 'bottom' } }, ctx);
  expect(records(moved)).toEqual([]);
  const undone = applyCommand(moved, { type: 'move', panelId: 'b', target: { panelId: 'p', position: 'right' } }, ctx);
  expect(tabs(stage(undone, ['p', 'a', 'b']), 'a')).toEqual(['p', 'a']);
});

it('O-revert ends a slot when the witness is reoriented with the same panels', () => {
  const away = stage(state(fit(branch('row', [20, 30, 50], group('p'), group('a'), group('b'))), ['a']), ['p', 'b']);
  expect(records(away)).toEqual(['a']);
  const turned = applyCommand(away, { type: 'move', panelId: 'b', target: { panelId: 'p', position: 'bottom' } }, context(['p', 'b']));
  expect(tabs(stage(turned, ['p', 'a', 'b']), 'a')).toEqual(['p', 'a']);
});

it.each(['fit', 'stack'] as const)('O-revert follows main after a tab reorder while a panel is away in %s', mode => {
  const home = branch('row', [50, 50], group('p'), group('b', 'a', 'c'));
  const layout: Layout = mode === 'fit' ? fit(home) : { mode, rows: [{ node: home, px: 400 }] };
  const away = stage(state(layout, ['b']), ['p', 'a', 'c']);
  expect(records(away)).toEqual(['b']);
  const reordered = applyCommand(away, { type: 'engineEdit', edit: {
    kind: 'structure', root: branch('row', [50, 50], group('p'), group('c', 'a')),
  } }, context(['p', 'a', 'c']));
  expect(tabs(reordered, 'a')).toEqual(['c', 'a']);
  expect(tabs(stage(reordered, ['p', 'a', 'b', 'c']), 'b')).toEqual(['p', 'b']);
});

it('pin-open follows main by appending to the visible preset tab peer', () => {
  const home = branch('row', [50, 50], group('p'), group('b', 'a', 'c'));
  const ctx = context(['p', 'a', 'b', 'c'], { presets: [{ id: 'base', layout: home }] });
  const closed = applyCommand(state(fit(home)), { type: 'collapse', panelId: 'b', edge: 'left' }, ctx);
  const opened = applyCommand(closed, { type: 'pinOpen', panelId: 'b' }, ctx);
  expect(tabs(opened, 'b')).toEqual(['a', 'c', 'b']);
});

it('O-witness records the outside panel and drops the record when the first witness leaves', () => {
  const home = branch('column', [60, 40], branch('row', [1, 1, 1], group('b'), group('a'), group('c')), group('p'));
  const away = stage(state(fit(home), ['a']), ['p', 'b', 'c']);
  expect(away.memory?.departures).toMatchObject([{ panelId: 'a', outside: ['p'] }]);
  const witnessAway = stage(away, ['p', 'c']);
  expect(records(witnessAway)).toEqual([]);
  expect(tabs(stage(witnessAway, ['p', 'c', 'a']), 'a')).toEqual(['p', 'a']);
});

it.each(['fit', 'stack'] as const)('O-mixed credits the last marked member of a departing %s tab group', mode => {
  const home = branch('row', [20, 30, 50], group('p'), group('a', 'x'), group('b'));
  const layout: Layout = mode === 'fit' ? fit(home) : { mode, rows: [{ node: home, px: 400 }] };
  const away = stage(state(layout, ['a']), ['p', 'b']);
  const root = away.layout.mode === 'fit' ? away.layout.root : away.layout.rows[0]?.node;
  expect(root?.type === 'branch' && root.sizes).toEqual([20, 80]);
  expect(records(away)).toEqual(['a']);
});

it('O-stack keeps column credit out of a nested stack-row departure', () => {
  const start = state({ mode: 'stack', rows: [{ node: branch('row', [50, 50], group('p'),
    branch('column', [20, 30, 50], group('b'), group('a'), group('c'))) }] }, ['a']);
  const away = stage(start, ['p', 'b', 'c']);
  expect(locatePanel(away.layout, 'c')?.path).toEqual([1, 1]);
  if (away.layout.mode !== 'stack') throw new Error('Expected stack rows');
  expect(away.layout.rows[0]?.node).toEqual(branch('row', [50, 50], group('p'),
    branch('column', [20, 50], group('b'), group('c'))));
});

it('O-stack places a shared arrival after its declared predecessor and before ordinary rows', () => {
  const ctx = context(['p', 'b', 'x', 'a'], {
    sharedRows: [{ id: 'first', panels: ['b'] }, { id: 'second', panels: ['a'] }],
  });
  const start = state({ mode: 'stack', rows: ['p', 'b', 'x'].map(id => ({ node: group(id) })) });
  const result = applyCommand(start, { type: 'stage' }, ctx);
  if (result.layout.mode !== 'stack') throw new Error('Expected stack rows');
  expect(result.layout.rows.map(({ node }) => panelOrder(node))).toEqual([['p'], ['b'], ['a'], ['x']]);
});

it('allocates explicit stack heights when the companion has no singleton members', () => {
  const start = state({ mode: 'stack', rows: [{ node: group('p') }, { node: group('a', 'b') }] });
  const ctx = context(['p', 'a', 'b'], { sharedRows: [{ id: 'second', panels: ['a', 'b'] }] }, true);
  expect(heights(applyCommand(start, { type: 'measure' }, ctx))).toEqual([360, 360]);
});

it('keeps a tab-group row separate from declared singleton shared dimensions', () => {
  const start = state({ mode: 'stack', rows: [
    { node: group('p'), px: 300 },
    { node: branch('row', [1, 1], group('a', 'b'), group('c')), px: 400 },
  ] });
  const ctx = context(['p', 'a', 'b', 'c'], { sharedRows: [{ id: 'second', panels: ['a', 'b', 'c'] }] }, true);
  expect(applyCommand(start, { type: 'resizeRow', index: 1, px: 500 }, ctx).sharedRows).toBeUndefined();
});

it('ignores a split declaration above the valid integer share range', () => {
  const ctx = context(['p', 'a'], { panelSplits: { a: { before: 'p', share: FULL + 1 } } });
  expect(tabs(applyCommand(state(fit(group('p'))), { type: 'stage' }, ctx), 'a')).toEqual(['p', 'a']);
});

it('keeps fit column shares when entering a measured stack', () => {
  const start = state(fit(branch('column', [1, 3], group('p'), group('a'))));
  const ctx = context(['p', 'a'], undefined, true);
  expect(heights(applyCommand(start, { type: 'mode', mode: 'stack' }, ctx))).toEqual([300, 900]);
});

it('keeps maximization when the primary rejects a hide command', () => {
  const ctx = context(['p']);
  const maximized = applyCommand(state(fit(group('p'))), { type: 'maximize', panelId: 'p' }, ctx);
  expect(applyCommand(maximized, { type: 'hide', panelId: 'p' }, ctx)).toBe(maximized);
});

it('drops a null float box without losing the stored panel arrangement', () => {
  const ctx = context(['p', 'a']);
  const start = state(fit(branch('row', [1, 3], group('a'), group('p'))));
  const hostile = { ...start, panels: { a: { place: { at: 'float', box: null } } } };
  expect(readWorkspace(hostile, ctx.spec, ctx)).toEqual(start);
});

it('marks a measured row preference seen once and retains a later user resize', () => {
  const ctx = context(['p', 'a'], { preferredHeights: new Map([['a', 700]]), rowPreferred: value =>
    panelOrder(value).includes('a') ? 700 : undefined }, true);
  const start = state({ mode: 'stack', rows: [{ node: group('p'), px: 360 }, { node: group('a'), px: 400 }] });
  const measured = applyCommand(start, { type: 'measure' }, ctx);
  expect(heights(measured)).toEqual([360, 700]);
  const resized = applyCommand(measured, { type: 'resizeRow', index: 1, px: 500 }, ctx);
  expect(heights(applyCommand(resized, { type: 'measure' }, ctx))).toEqual([360, 500]);
});

it('answers a preference before the viewport is measured, and draws it no higher than the first one', () => {
  const ctx = context(['p'], { preferredHeights: new Map([['p', 700]]), rowPreferred: () => 700 });
  const start = state({ mode: 'stack', rows: [{ node: group('p') }] });
  const answered = applyCommand(start, { type: 'measure' }, ctx);
  expect(answered.preferredSeen).toEqual({ p: 700 });
  expect(heights(answered)).toEqual([700]);
  const measured = resolveRowLimits(answered, { ...viewport, visible: 500 });
  expect(heights(measured)).toEqual([700]);
  expect(measured.layout.mode === 'stack' && drawnRows(measured.layout.rows, ctx.spec, 1200).map(({ px }) => px)).toEqual([500]);
});

it('restores a single stored return without replacing its skewed weights', () => {
  const remaining = branch('row', [1, 1], group('p'), group('b'));
  const collapsed = branch('row', [1, CAP - 1], group('a'), group('p'));
  const start: WorkspaceState = {
    ...state(fit(remaining), ['a']),
    memory: { marked: ['a'], departures: [{ panelId: 'a', slot: {
      panels: ['a'], path: [], index: 0, remaining, collapsed, branch: collapsed, share: { w: 2, of: CAP },
    } }] },
  };
  const restored = stage(start, ['p', 'a', 'b']);
  if (restored.layout.mode !== 'fit' || restored.layout.root.type !== 'branch') throw new Error('Expected a fit split');
  expect(panelOrder(restored.layout.root)).toEqual(['a', 'p', 'b']);
  expect(restored.layout.root.sizes).toEqual([1, 500000, 499999]);
});

it('preserves visible preset weights when a hidden panel has a declared split receiver', () => {
  const visible = branch('row', [200_000, 300_000, 400_000], group('p'), group('b'), group('c'));
  const preset = branch('row', [20, 30, 40, 10], group('p'), group('b'), group('c'), group('a'));
  const ctx = context(['p', 'a', 'b', 'c'], {
    presets: [{ id: 'base', layout: preset }], panelSplits: { a: { before: 'b', share: 100_000 } },
  });
  const start: WorkspaceState = { ...state(fit(visible)), panels: { a: { place: { at: 'hidden' } } } };
  expect(applyCommand(start, { type: 'preset', id: 'base' }, ctx).layout).toEqual(fit(visible));
});

it('keeps half the column for a single shared fit arrival with no saved share', () => {
  const start = state(fit(branch('column', [20, 80], group('p'), group('x'))));
  const ctx = context(['p', 'x', 'a'], { sharedRows: [{ id: 'shared', panels: ['a'] }] });
  expect(sizes(applyCommand(start, { type: 'stage' }, ctx))).toEqual([20, 80, 100]);
});

it('prevents a new shared row from borrowing a surviving exact row’s height', () => {
  const ctx = context(['p', 'b', 'c'], { sharedRows: [{ id: 'shared', panels: ['b', 'c'] }] });
  const start = state({ mode: 'stack', rows: [{ node: group('p'), px: 300 }, { node: group('b'), px: 840 }] }, ['b']);
  const result = applyCommand(start, { type: 'stage' }, ctx);
  expect(heights(result)).toEqual([300, 840, 360]);
});


it('falls back to a tab for a persisted unmatched record without a separate mark', () => {
  const start: WorkspaceState = {
    ...state(fit(group('p'))),
    memory: { departures: [{ panelId: 'a', slot: {
      panels: ['a'], path: [], index: 0, remaining: group('b'), tab: { group: ['a', 'b'], at: 0 },
    } }] },
  };
  const result = applyCommand(start, { type: 'stage' }, context(['p', 'a'], { below: ['a'] }));
  expect(tabs(result, 'a')).toEqual(['p', 'a']);
});

it.each(['fit', 'stack'] as const)('I4 restores multiple rows and nested slots in one %s transition', mode => {
  const top = branch('row', [20, 30, 50], group('p'), group('a'), group('b'));
  const lower = branch('row', [55, 45], branch('column', [20, 30, 50], group('d'), group('e'), group('f')), group('g'));
  const layout: Layout = mode === 'fit' ? fit(branch('column', [25, 35, 40], top, group('c'), lower))
    : { mode, rows: [{ node: top, px: 300 }, { node: group('c'), px: 375 }, { node: lower, px: 450 }] };
  const start = state(layout, ['a', 'c', 'f']);
  const present = ['p', 'b', 'd', 'e', 'g'];
  const away = stage(start, present);
  expect(records(away)).toEqual(['a', 'c', 'f']);
  const back = stage(away, [...present, 'f', 'a', 'c']);
  expect(records(back)).toEqual([]);
  expect(back.layout).toEqual(start.layout);
});


it('O-stack drops the witness when the first remaining panel leaves a nested slot', () => {
  const home = branch('row', [60, 40],
    branch('column', [1, 1, 1], group('b'), group('a'), group('c')), group('x'));
  const start = state({ mode: 'stack', rows: [{ node: group('p'), px: 300 }, { node: home, px: 450 }] }, ['a']);
  const away = stage(start, ['p', 'b', 'c', 'x']);
  expect(away.memory?.departures).toMatchObject([{ panelId: 'a', outside: ['p', 'x'] }]);
  const witnessAway = stage(away, ['p', 'c', 'x']);
  expect(records(witnessAway)).toEqual([]);
  expect(tabs(stage(witnessAway, ['p', 'a', 'c', 'x']), 'a')).toEqual(['p', 'a']);
});

it('O-stack ends the slot on an edit and keeps it ended after the inverse', () => {
  const home = branch('row', [20, 30, 50], group('p'), group('a'), group('b'));
  const start = state({ mode: 'stack', rows: [{ node: home, px: 450 }] }, ['a']);
  const away = stage(start, ['p', 'b']);
  expect(records(away)).toEqual(['a']);
  const ctx = context(['p', 'b']);
  const moved = applyCommand(away, { type: 'move', panelId: 'b', target: { rowAt: 1 } }, ctx);
  expect(records(moved)).toEqual([]);
  const undone = applyCommand(moved, { type: 'move', panelId: 'b', target: { panelId: 'p', position: 'right' } }, ctx);
  expect(tabs(stage(undone, ['p', 'a', 'b']), 'a')).toEqual(['p', 'a']);
});
}


// Fallback and exact restored shares
{
const group = (id: string) => ({ type: 'group' as const, panels: [id], active: id });
const branch = <Direction extends 'row' | 'column'>(dir: Direction, sizes: number[], ...children: FreeNode[]) =>
  ({ type: 'branch' as const, dir, sizes, children });

function context(...panelIds: string[]): Ctx {
  return { spec: {
    panelIds, primaryId: 'p', initialPreset: 'base',
    presets: [], features: { returnTo: 'slot' },
  }, viewport: null };
}

function stage(state: WorkspaceState, ...ids: string[]) {
  return applyCommand(state, { type: 'stage' }, context(...ids));
}

it('restores several separated stack rows and a nested tab from one departure', () => {
  const top = { ...group('p'), panels: ['p', 'x'] };
  const left = branch('row', [30, 70], top, group('a'));
  const home: WorkspaceState = {
    version: 2, preset: 'base', memory: { marked: ['b', 'x', 'd'] },
    layout: { mode: 'stack', rows: [
      { node: left, px: 403 },
      { node: group('b'), px: 401 },
      { node: group('c'), px: 405 },
      { node: group('d'), px: 407 },
      { node: group('e'), px: 409 },
    ] },
  };
  const away = stage(home, 'p', 'a', 'c', 'e');
  expect(away.memory?.departures?.map(record => record.panelId)).toEqual(['x', 'd']);
  expect(stage(away, 'p', 'a', 'c', 'e', 'd', 'x', 'b').layout).toEqual({
    mode: 'stack', rows: [
      { node: { ...left, children: [{ ...top, panels: ['p', 'x', 'b'] }, group('a')] }, px: 403 },
      { node: group('c'), px: 405 },
      { node: group('d'), px: 407 },
      { node: group('e'), px: 409 },
    ],
  });
});

it('keeps a departure when an unrelated outside panel is permanently deleted', () => {
  const survivor = branch('row', [20, 30, 50], group('p'), group('a'), group('b'));
  const home: WorkspaceState = {
    version: 2, preset: 'base', layout: { mode: 'fit', root: branch('column', [55, 45], survivor, group('c')) },
    memory: { marked: ['a'] },
  };
  const away = stage(home, 'p', 'b', 'c');
  const record = away.memory?.departures?.[0];
  expect(record?.outside).toEqual(['c']);

  const deleted = applyCommand(away, { type: 'delete', panelId: 'c' }, context('p', 'b'));
  expect(deleted.memory?.departures).toEqual([{ ...record, outside: [] }]);
  expect(stage(deleted, 'p', 'a', 'b').layout).toEqual({ mode: 'fit', root: survivor });
});

it('orders root and nested placement targets from rightmost descendants toward ancestors', () => {
  const slot: Slot = { panels: ['a'], path: [], index: 0, share: {} };
  const top = { slot, row: 0, path: [0], index: 0 };
  const topDescendant = { ...top, path: [0, 1] };
  const right = { ...top, path: [1, 0] };
  const next = { ...top, row: 1, path: [] };
  const earlyRow = { slot, below: 1 };
  const lateRow = { slot, below: 3 };

  expect([earlyRow, top, right, next, lateRow, topDescendant].sort(comparePlacementTargets))
    .toEqual([next, right, topDescendant, top, lateRow, earlyRow]);
  expect(comparePlacementTargets(top, top)).toBe(0);
  expect(comparePlacementTargets({ ...top, path: [0, 0] }, topDescendant)).toBeGreaterThan(0);
  expect(comparePlacementTargets(topDescendant, { ...top, path: [0, 0] })).toBeLessThan(0);
});

it('matches a root departure only to the whole root, while a tab slot follows its group into a split', () => {
  const old = group('p');
  const root: Layout = { mode: 'fit', root: branch('row', [20, 80], old, group('b')) };
  const record: DepartureRecord = { panelId: 'a', slot: {
    panels: ['a'], path: [], index: 1, remaining: old,
    branch: branch('row', [30, 70], old, group('a')), share: { w: 7, of: 10 },
  } };
  expect(placementTarget(root, record)).toBeUndefined();
  expect(placementTarget({ mode: 'fit', root: old }, record))
    .toMatchObject({ path: [], row: 0, index: 1 });

  const tab: DepartureRecord = { panelId: 'a', slot: {
    panels: ['a'], path: [], index: 2, remaining: old, tab: { group: ['b', 'a', 'p'], at: 1 },
  } };
  expect(placementTarget(root, tab)).toMatchObject({ path: [0], row: 0, index: 0 });
});

it('uses fallback after a new tab changes the pending return witness', () => {
  const home: WorkspaceState = {
    version: 2, preset: 'base',
    layout: { mode: 'fit', root: branch('row', [20, 30, 50], group('p'), group('a'), group('b')) },
    memory: { marked: ['a'] },
  };
  const away = stage(home, 'p', 'b');
  const arrival = stage(away, 'p', 'b', 'n');
  expect(arrival.layout).toMatchObject({
    mode: 'fit', root: { children: [{ panels: ['p', 'n'] }, group('b')] },
  });
  // Joining the primary changes the witness, so the former return falls back.
  expect(arrival.memory?.departures).toBeUndefined();
  expect(stage(arrival, 'p', 'b', 'n', 'a').layout).toMatchObject({
    mode: 'fit', root: { children: [{ panels: ['p', 'n', 'a'] }, group('b')] },
  });
});

it('falls back when a persisted return has a missing credited recipient', () => {
  const live = branch('row', [60, 40], group('p'), group('b'));
  const stored: WorkspaceState = {
    version: 2, preset: 'base', layout: { mode: 'fit', root: live },
    memory: {
      marked: ['a'],
      departures: [{
        panelId: 'a',
        slot: {
          panels: ['a'], path: [], index: 1, remaining: live,
          branch: branch('row', [50, 10, 40], group('p'), group('a'), group('b')),
          share: { w: 1, of: 10 }, recipient: 'removed',
        },
      }],
    },
  };
  expect(stage(stored, 'p', 'a', 'b').layout).toMatchObject({
    mode: 'fit', root: { sizes: [60, 40], children: [{ panels: ['p', 'a'] }, group('b')] },
  });
});

it('chooses the nearest living sibling when marked neighbours depart together', () => {
  const home: WorkspaceState = {
    version: 2, preset: 'base',
    layout: { mode: 'fit', root: branch('row', [10, 20, 30, 40], group('p'), group('a'), group('b'), group('c')) },
    memory: { marked: ['a', 'b'] },
  };
  const away = stage(home, 'p', 'c');

  expect(away.layout).toStrictEqual({ mode: 'fit', root: branch('row', [30, 70], group('p'), group('c')) });
  expect(away.memory?.departures).toMatchObject([{ panelId: 'b', slot: { recipient: 'c' } }]);
});

it('round-trips a flattened departure and restores its original nested shares', () => {
  const home: WorkspaceState = {
    version: 2, preset: 'base',
    layout: { mode: 'fit', root: branch('column', [730, 270],
      branch('row', [600, 400], group('p'),
        branch('column', [300, 700], group('d'), branch('row', [250, 750], group('a'), group('b')))),
      group('c')),
    },
    memory: { marked: ['d'] },
  };
  const away = stage(home, 'p', 'a', 'b', 'c');
  expect(away.memory?.departures?.[0]?.slot).toMatchObject({
    panels: ['d'], flattenAt: 1,
    collapsed: { dir: 'column' },
    flatten: { before: [600, 400, 300, 700] },
  });

  const reloaded = JSON.parse(JSON.stringify(away)) as WorkspaceState;
  expect(stage(reloaded, 'p', 'a', 'b', 'c', 'd').layout).toStrictEqual(home.layout);
});
}


// Persistent placement under topology changes
{
const group = (active: string, ...peers: string[]) => ({ type: 'group' as const, panels: [active, ...peers], active });
const branch = <Dir extends 'row' | 'column'>(dir: Dir, sizes: number[], ...children: FreeNode[]) =>
  ({ type: 'branch' as const, dir, sizes, children });
const p = group('p');
const a = group('a');
const b = group('b');
const c = group('c');
const d = group('d');

function stage(state: WorkspaceState, panelIds: string[]) {
  const ctx: Ctx = { spec: {
    panelIds, primaryId: 'p', initialPreset: 'base', presets: [], features: { returnTo: 'slot' },
  }, viewport: null };
  return applyCommand(state, { type: 'stage' }, ctx);
}

it('restores a marked arrival to its credited track after an independent sash edit', () => {
  const home: WorkspaceState = {
    version: 2, preset: 'base', memory: { marked: ['a'], receivers: { a: ['b'] } },
    layout: { mode: 'fit', root: branch('row', [20, 30, 50], p, a, b) },
  };

  const away = stage(home, ['p', 'b']);
  expect(away.layout).toEqual({ mode: 'fit', root: branch('row', [20, 80], p, b) });
  expect(away.memory?.departures?.[0]?.slot).toMatchObject({ recipient: 'b', share: { w: 30, of: 100 } });

  const resized: WorkspaceState = { ...away, layout: { mode: 'fit', root: branch('row', [37, 63], p, b) } };
  const back = stage(resized, ['p', 'a', 'b']);
  expect(back.layout).toEqual({ mode: 'fit', root: branch('row', [37, 30, 33], p, a, b) });
  expect(back.memory?.departures).toBeUndefined();
});

it('uses the last marked departing tab when a mixed group is removed together', () => {
  const mixed = group('a', 'b', 'c');
  const home: WorkspaceState = {
    version: 2, preset: 'base',
    layout: { mode: 'fit', root: branch('row', [20, 30, 50], p, mixed, d) },
    memory: { marked: ['b'], receivers: { b: ['p'], c: ['d'] } },
  };
  const away = stage(home, ['p', 'd']);
  expect(away.layout).toEqual({ mode: 'fit', root: branch('row', [50, 50], p, d) });
  expect(away.memory?.departures).toMatchObject([{ panelId: 'b', slot: { panels: ['a', 'b', 'c'], recipient: 'p' } }]);
});

it('preserves a saved tab position when another panel creates a new enclosing split', () => {
  const slot: Slot = {
    panels: ['a'], path: [], index: 1, remaining: group('p', 'b'),
    tab: { group: ['p', 'a', 'b'], at: 1 },
  };
  const record: DepartureRecord = { panelId: 'a', slot };
  const input: WorkspaceState = {
    version: 2, preset: 'base', memory: { marked: ['a'], departures: [record] },
    layout: { mode: 'fit', root: branch('row', [25, 75], c, group('p', 'b')) },
  };
  expect(stage(input, ['p', 'a', 'b', 'c']).layout).toEqual({
    mode: 'fit', root: branch('row', [25, 75], c, group('p', 'a', 'b')),
  });
});

it('rejects return snapshots without a valid row share or current branch', () => {
  const fit: Layout = { mode: 'fit', root: p };
  const stack: Layout = { mode: 'stack', rows: [{ node: p }] };
  const fractional: Slot = { panels: ['a'], path: [], index: 0, branch: branch('row', [3, 7], a, p), share: { w: 3, of: 10 } };
  const tab: Slot = { panels: ['a'], path: [], index: 0, tab: { group: ['a', 'p'], at: 0 } };
  const simpleRow: Slot = { panels: ['a'], path: [], index: 0, share: { px: 420 } };
  expect(insert(fit, a, { slot: simpleRow, below: 0 }, { ofTarget: 0 }).layout).toBe(fit);
  expect(insert(stack, a, { slot: tab, below: 0 }, { ofTarget: 0 }).layout).toBe(stack);
  expect(insert(stack, a, { slot: fractional, below: 0 }, { ofTarget: 0 }).layout).toBe(stack);
  expect(insert(fit, a, { slot: fractional, path: [], row: 0, index: 0 }, { ofTarget: 0 }).layout).toBe(fit);
  expect(insert(stack, a, { slot: simpleRow, below: 0 }, { ofTarget: 0 }).layout)
    .toEqual({ mode: 'stack', rows: [{ node: a, px: 420 }, { node: p }] });
});

it('reopens a flattened departure with original or independently edited track weights', () => {
  const nested = branch('row', [1, 3], b, c);
  const collapsed = branch('column', [3, 7], a, nested);
  const root = branch('row', [8, 12, 10], p, collapsed, d);
  const flat = branch('row', [8, 3, 9, 10], p, b, c, d);
  const original: Layout = { mode: 'fit', root };
  const removal = removePanels(original, new Set(['a']));
  const slot = removal.slots[0]!;
  const restore = (live: FreeNode, saved = slot) =>
    insert({ mode: 'fit', root: live }, a, { slot: saved, row: 0, path: [], index: 1 }, { ofTarget: 0 }).layout;

  expect(removal.layout).toEqual({ mode: 'fit', root: flat });
  expect(restore(flat)).toEqual(original);

  const edited = { ...flat, sizes: [8, 4, 8, 10] };
  expect(restore(edited)).toEqual({ mode: 'fit', root: branch('row', [8, 12, 10], p,
    branch('column', [5, 12], a, branch('row', [4, 8], b, c)), d) });

  const wrongSpan = { ...slot, after: [8, 3, 9] };
  expect(restore(edited, wrongSpan)).toEqual({ mode: 'fit', root: edited });
});

it('preserves a saved branch return when subsequent moves stay outside its witness', () => {
  const left = branch('row', [17, 31, 52], p, a, b);
  const home: WorkspaceState = {
    version: 2, preset: 'base', memory: { marked: ['a'] },
    layout: { mode: 'fit', root: branch('column', [60, 40], left, group('c', 'd')) },
  };
  const away = stage(home, ['p', 'b', 'c', 'd']);
  const ctx: Ctx = { spec: { panelIds: ['p', 'b', 'c', 'd'], primaryId: 'p', initialPreset: 'base', presets: [] }, viewport: null };
  const moved = applyCommand(away, { type: 'split', panelId: 'd', target: { panelId: 'c', position: 'right' } }, ctx);
  expect(moved.memory?.departures).toBe(away.memory?.departures);
  expect(stage(moved, ['p', 'a', 'b', 'c', 'd']).layout).toMatchObject({
    mode: 'fit', root: { children: [left, { children: [c, d] }] },
  });
});

it('reopens a collapsed slot even when optional flatten metadata is incomplete', () => {
  const original = branch('column', [19, 31], a, p);
  const removal = removePanels({ mode: 'fit', root: original }, new Set(['a']));
  const [slot] = removal.slots;
  if (!slot || !('branch' in slot) || !removal.layout) throw new Error('Expected a collapsed branch slot');
  const flatten = { before: [19, 31], k: 1 };
  const snapshotParts = [
    { flattenAt: 0 },
    { after: [31], flattenAt: 0 },
    { flatten, flattenAt: 0 },
    { flatten, after: [31] },
    { flatten, after: [31], flattenAt: 0 },
  ];
  for (const partial of snapshotParts) {
    const result = insert(removal.layout, a, { slot: { ...slot, ...partial }, row: 0, path: [], index: 0 }, { ofTarget: 0 });
    expect(result.layout).toEqual({ mode: 'fit', root: original });
  }
});

it('keeps the collapsed branch geometry when its surviving child uses the other axis', () => {
  const sibling = branch('row', [25, 75], p, b);
  const root = branch('column', [35, 65], a, sibling);
  const live = branch('row', [30, 70], p, b);
  const layout: Layout = { mode: 'fit', root: live };
  const [slot] = removePanels({ mode: 'fit', root }, new Set(['a'])).slots;
  expect(insert(layout, a, { slot: slot!, row: 0, path: [], index: 0 }, { ofTarget: 0 }).layout).toEqual({
    mode: 'fit', root: { ...root, children: [a, live] },
  });
});

it('retains the saved active tab when ordinary arrivals join the primary group', () => {
  const root = { ...group('p', 'b'), active: 'b' };
  const input: WorkspaceState = { version: 2, preset: 'base', layout: { mode: 'fit', root } };
  expect(stage(input, ['p', 'b', 'a']).layout).toEqual({
    mode: 'fit', root: { ...root, panels: ['p', 'b', 'a'] },
  });
});

it('prunes only fallback receiver entries while keeping the remaining historical witness', () => {
  const away: WorkspaceState = {
    version: 2, preset: 'base', layout: { mode: 'fit', root: p },
    memory: { marked: ['a', 'b'], receivers: { a: ['p'], b: ['p'] } },
  };
  const next = stage(away, ['p', 'a']);
  expect(next.layout).toEqual({ mode: 'fit', root: group('p', 'a') });
  expect(next.memory).toEqual({ marked: ['b'], receivers: { b: ['p'] } });
});

it('preserves declared split endpoints as ordinary arrivals and admits an interior share', () => {
  const input: WorkspaceState = { version: 2, preset: 'base', layout: { mode: 'fit', root: p } };
  const ctx: Ctx = { viewport: null, spec: {
    primaryId: 'p', panelIds: ['p', 'a', 'b', 'c'], initialPreset: 'base', presets: [],
    panelSplits: { a: { before: 'p', share: 0 }, b: { before: 'p', share: 1_000_000 }, c: { before: 'p', share: 250_000 } },
  } };
  expect(applyCommand(input, { type: 'stage' }, ctx).layout).toEqual({
    mode: 'fit', root: branch('row', [250_000, 750_000], c, group('p', 'a', 'b')),
  });
});

it('returns a historical tab beside its saved peer while leaving the outside group untouched', () => {
  const slot: Slot = {
    panels: ['a'], path: [0], index: 1, remaining: group('p', 'b'),
    tab: { group: ['p', 'a', 'b'], at: 1 },
  };
  const input: WorkspaceState = {
    version: 2, preset: 'base', layout: { mode: 'fit', root: branch('row', [45, 55], group('p', 'b'), c) },
    memory: { marked: ['a'], departures: [{ panelId: 'a', slot, outside: ['c'] }] },
  };
  expect(stage(input, ['p', 'b', 'c', 'a']).layout).toEqual({
    mode: 'fit', root: branch('row', [45, 55], group('p', 'a', 'b'), c),
  });
});

it('keeps the newest recoverable return records within the history limit', () => {
  const oldTabs = Array.from({ length: 18 }, (_, index): DepartureRecord => {
    const panelId = `away-${index}`;
    return { panelId, slot: { panels: [panelId], path: [], index: 1, remaining: p, tab: { group: ['p', panelId], at: 1 } } };
  });
  const input: WorkspaceState = {
    version: 2, preset: 'base', layout: { mode: 'stack', rows: [{ node: p }, { node: c }] },
    memory: { marked: oldTabs.map(({ panelId }) => panelId), departures: oldTabs },
  };
  const ctx: Ctx = { viewport: null, spec: {
    primaryId: 'p', panelIds: ['p', 'b', 'c'], initialPreset: 'base', presets: [], below: ['b'],
  } };
  const next = applyCommand(input, { type: 'stage' }, ctx);
  expect(JSON.parse(JSON.stringify(next.layout))).toEqual({ mode: 'stack', rows: [{ node: p, px: 360 }, { node: c, px: 360 }, { node: b, px: 360 }] });
  expect(next.memory?.departures).toEqual(oldTabs.slice(-16));
});
}

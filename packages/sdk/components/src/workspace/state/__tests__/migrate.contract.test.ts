import { expect, it } from 'vitest';
import { migrate } from '../migrate';
import { readWorkspace } from '../read';
import type { WorkspaceSpec, Ctx, WorkspaceState } from '../types';
import type { FreeNode, Layout } from '../../../dock/engine/tree';
import { applyCommand } from '../commands';

// Optional state repair
{
const group = (id: string) => ({ type: 'group' as const, panels: [id], active: id });
const [a, b, c] = [group('a'), group('b'), group('c')];
const column = { type: 'branch' as const, dir: 'column' as const, sizes: [20, 30, 50], children: [a, b, c] };
const fit = { version: 2, preset: 'one', layout: { mode: 'fit', root: a } };

it('retains center alignment and top edge dimensions while migrating a workspace', () => {
  const shell = { edges: { top: { px: 311 } }, align: { top: 'center', bottom: 'left' } };
  expect(migrate({ ...fit, shell })?.shell).toEqual(shell);
});

it('repairs an extra departure field when its neighbor is already canonical', () => {
  const valid = { panelId: 'b', slot: { panels: ['b'], index: 0, path: [], share: {} } };
  const toRepair = { panelId: 'c', slot: { panels: ['c'], index: 1, path: [], share: {}, stale: true } };
  const result = migrate({ ...fit, memory: { departures: [valid, toRepair] } });
  expect(result?.memory?.departures).toEqual([valid, {
    panelId: 'c', slot: { panels: ['c'], index: 1, path: [], share: {} },
  }]);
});

it('initializes stack layout with the stack-specific preset when no preference is stored', () => {
  const spec: WorkspaceSpec = {
    initialPreset: 'fit', stackPreset: 'stack', initialMode: 'stack', primaryId: 'a', panelIds: ['a', 'b'],
    presets: [{ id: 'fit', layout: a }, { id: 'stack', layout: { ...column, children: [a, b], sizes: [1, 1] } }],
  };
  expect(readWorkspace(null, spec, { spec, viewport: null })).toEqual({
    version: 2, preset: 'stack', arranged: false, layout: { mode: 'stack', rows: [{ node: a }, { node: b }] },
  });
});

it('ignores an invalid free intent while retaining an exact fit layout', () => {
  const spec: WorkspaceSpec = {
    initialPreset: 'one', primaryId: 'a', panelIds: ['a', 'b'], presets: [{ id: 'one', layout: { ...a, panels: ['a', 'b'] } }],
  };
  const root = { ...a, panels: ['a', 'b'] };
  const stored = { ...fit, layout: { mode: 'fit', root }, panels: { b: { place: { at: 'free' } } } };
  expect(readWorkspace(stored, spec, { spec, viewport: null })).toEqual({ ...fit, arranged: false, layout: { mode: 'fit', root } });
});
}


// Malformed departure history
{
const group = (id: string) => ({ type: 'group' as const, panels: [id], active: id });
const branch = <Direction extends 'row' | 'column'>(dir: Direction, sizes: number[], ...children: FreeNode[]) =>
  ({ type: 'branch' as const, dir, sizes, children });
const box = { x: 8, y: 10, width: 240, height: 180 };

function checkpoint(mode: Layout['mode'], weight: number, height: number) {
  const row = branch('row', [60, 40], group('p'),
    branch('column', [30, 70], group('d'), branch('row', [weight, 100], group('a'), group('b'))));
  const ctx: Ctx = {
    spec: {
      panelIds: ['p', 'a', 'b', 'c', 'edge', 'float'], primaryId: 'p', initialPreset: 'base', initialMode: mode,
      presets: [{ id: 'base', layout: group('p') }],
      sharedRows: [{ id: 'bottom', panels: ['c'] }],
    },
    viewport: null,
  };
  const start: WorkspaceState = {
    version: 2, preset: 'base',
    layout: mode === 'fit' ? { mode, root: branch('column', [73, 27], row, group('c')) }
      : { mode, rows: [{ node: row, px: height }, { node: group('c'), px: 360 }] },
    memory: { marked: ['d'] },
    panels: {
      edge: { place: { at: 'edge', edge: 'left', order: 0, open: 'closed' }, edge: 'left', home: 'edge' },
      float: { place: { at: 'float', box }, home: 'free' },
    },
    sharedRows: { bottom: { share: { w: 1, of: 3 }, height: 360, widths: { c: 10 } } },
    shell: { edges: { left: { px: 300 } }, align: { top: 'right' } },
    preferredSeen: { p: height },
  };
  const away = applyCommand(start, { type: 'stage' }, ctx);
  expect(away.memory?.departures?.[0]?.slot).toHaveProperty('flatten');
  expect(away.memory?.departures?.[0]?.slot).toHaveProperty('collapsed');
  return { ctx, stored: { ...away, maximized: { panelId: 'p', restore: { openEdges: [] } } } };
}

type ObjectPath = readonly (string | number)[];

function edit(stored: WorkspaceState, path: ObjectPath, change: (parent: Record<string | number, unknown>, field: string | number) => void) {
  const copy = structuredClone(stored);
  const parent = path.slice(0, -1).reduce<unknown>((node, key) => (node as Record<string | number, unknown>)[key], copy);
  change(parent as Record<string | number, unknown>, path.at(-1)!);
  return copy;
}

it('omits a departure history containing only malformed entries', () => {
  const { ctx, stored } = checkpoint('fit', 1, 360);
  const path = ['memory', 'departures'];
  const invalid = edit(stored, path, (parent, field) => { parent[field] = [false]; });
  const absent = edit(stored, path, (parent, field) => { delete parent[field]; });

  expect(readWorkspace(invalid, ctx.spec, ctx)).toEqual(readWorkspace(absent, ctx.spec, ctx));
});
}


// Validated reader identity
{
const p = { type: 'group', panels: ['p'], active: 'p' };
const a = { type: 'group', panels: ['a'], active: 'a' };
const root = { type: 'branch', dir: 'row', sizes: [20, 80], children: [p, a] };
const saved = { version: 2, preset: 'base', layout: { mode: 'fit', root } };
const slot = { panels: ['a'], path: [], index: 1, remaining: p, branch: root, share: { w: 1, of: 2 } };
const record = { panelId: 'a', slot };
const dirty = { ...record, ignored: true };

it('retains empty and valid departure arrays by reference', () => {
  for (const departures of [[], [record]]) {
    const input = { ...saved, memory: { departures } };
    expect(migrate(input)).toBe(input);
  }
});

it('keeps clean departure records while replacing malformed or repaired records', () => {
  const input = { ...saved, memory: { departures: [record, false, dirty] } };
  const departures = migrate(input)?.memory?.departures;
  expect(departures).toEqual([record, record]);
  expect(departures?.[0]).toBe(record);
  expect(departures?.[1]).not.toBe(dirty);
});

it.each([
  { slot: { ...slot, path: '0' }, label: 'wrong path type' },
  { slot: { ...slot, index: 2 }, label: 'index after the branch' },
  { slot: { ...slot, branch: a }, label: 'group in place of a branch' },
  { slot: { ...slot, share: { w: 1, of: 1 } }, label: 'invalid fraction' },
  { slot: { ...slot, panels: ['b'] }, label: 'panel absent from the slot' },
])('rejects a departure with $label', malformed => {
  expect(migrate({ ...saved, memory: { marked: ['a'], departures: [{ ...record, slot: malformed.slot }] } }))
    .toEqual({ ...saved, memory: { marked: ['a'] } });
});

it('copies a required group field that would disappear during serialization', () => {
  const group = Object.defineProperty({ panels: ['p'], active: 'p', ignored: true }, 'type', { value: 'group' });
  const result = migrate({ ...saved, layout: { mode: 'fit', root: group } });

  expect(result?.layout).toEqual({ mode: 'fit', root: p });
  expect(JSON.parse(JSON.stringify(result?.layout))).toEqual({ mode: 'fit', root: p });
});

it.each([
  { node: { ...p, panels: [] }, repaired: [] },
  { node: { ...p, active: true }, repaired: [{ node: p }] },
  { node: { ...root, dir: 'column' }, repaired: [] },
  { node: { ...root, children: [] }, repaired: [] },
  { node: { ...root, sizes: [0, 10] }, repaired: [{ node: { ...root, sizes: [10_000, 10_000] } }] },
])('repairs a stack containing an invalid row node %#', ({ node, repaired }) => {
  expect(migrate({ ...saved, layout: { mode: 'stack', rows: [{ node: p }, { node }] } }))
    .toEqual({ ...saved, layout: { mode: 'stack', rows: [{ node: p }, ...repaired] } });
});

it.each([
  { malformed: { node: p, px: -1 }, layout: { mode: 'bad', rows: [{ node: p }] } },
  { malformed: { node: a }, layout: { mode: 'fit', root: null } },
])('rejects a layout with inconsistent mode and fields %#', ({ malformed, layout }) => {
  expect(migrate({ ...saved, layout })).toBeNull();
  expect(migrate({ ...saved, layout: { mode: 'stack', rows: [malformed] } })?.layout)
    .toEqual({ mode: 'stack', rows: [{ node: malformed.node }] });
});

it('rejects a bad popout box while preserving a valid null box beside it', () => {
  const panels = {
    a: { place: { at: 'popout', box: null, edgeOrder: 0 }, home: 'edge' },
    b: { place: { at: 'popout', box: {} } },
  };

  expect(migrate({ ...saved, panels })?.panels).toEqual({ a: panels.a });
});

it.each([
  ['missing', {}],
  ['malformed', { preset: 3 }],
])('repairs a %s preset ID while preserving the stored split and hidden panel', (_kind, presetField) => {
  const spec: WorkspaceSpec = {
    primaryId: 'p', panelIds: ['p', 'a', 'hidden'], initialPreset: 'declared',
    presets: [{ id: 'declared', layout: { type: 'group', panels: ['p', 'a', 'hidden'], active: 'p' } }],
  };
  const panels = { hidden: { place: { at: 'hidden' } } };
  const { version, layout } = saved;
  const result = readWorkspace({ version, layout, panels, ...presetField }, spec, { spec, viewport: null });
  expect(result.preset).toBe('declared');
  expect(result.layout).toEqual(layout);
  expect(result.panels).toEqual(panels);
});
}


// Reader shape and metadata
{
const p = { type: 'group' as const, panels: ['p'], active: 'p' };
const a = { type: 'group' as const, panels: ['a'], active: 'a' };
const root = { type: 'branch' as const, dir: 'row' as const, sizes: [25, 75], children: [p, a] };
const saved = { version: 2, preset: 'base', layout: { mode: 'fit', root } };
const parked = { at: 'hidden' };
const fraction = { w: 1, of: 4 };
const slot = { panels: ['a'], path: [], index: 1, remaining: p, branch: root, share: fraction };
it('materializes inherited row fields before serialization', () => {
  const row = Object.assign(Object.create({ node: p }), { px: 410 });
  const input = { ...saved, layout: { mode: 'stack', rows: [row] } };
  const result = migrate(input);
  expect(result?.layout).toEqual({ mode: 'stack', rows: [{ node: p, px: 410 }] });
  expect(JSON.parse(JSON.stringify(result?.layout))).toEqual({ mode: 'stack', rows: [{ node: p, px: 410 }] });
});

it('strips layout metadata and retains the canonical root and unaffected children', () => {
  const dirty = { ...root, children: [p, { ...a, extra: true }] };
  const result = migrate({ ...saved, layout: { mode: 'fit', root: dirty, extra: true } });
  expect(result).toStrictEqual(saved);
  expect(result?.layout).not.toBe(saved.layout);
  if (result?.layout.mode === 'fit' && result.layout.root.type === 'branch') {
    expect(result.layout.root.children[0]).toBe(p);
    expect(result.layout.root.children[1]).not.toBe(dirty.children[1]);
  }
  expect(migrate({ ...saved, layout: { ...saved.layout, extra: true } })?.layout).toStrictEqual(saved.layout);
  expect(migrate({ ...saved, layout: { mode: 'fit', root: { ...root, extra: true } } })).toStrictEqual(saved);
});

it.each([
  [{ ...root, sizes: [1] }, { ...root, sizes: [10_000, 10_000] }],
  [{ ...root, children: [{ type: 'row', panels: ['p'], active: 'p' }, a] }, a],
  [{ ...root, children: [{ ...p, panels: [false] }, a] }, a],
  [{ ...root, children: [{ ...p, active: false }, a] }, root],
])('repairs a malformed Fit tree %#', (input, expected) => {
  expect(migrate({ ...saved, layout: { mode: 'fit', root: input } }))
    .toEqual({ ...saved, layout: { mode: 'fit', root: expected } });
});

it('rejects layouts with no readable node or mode', () => {
  const malformed = [
    { mode: 'fit', root: { ...root, children: [], sizes: [] } },
    { mode: 'stack', rows: [null] },
    { mode: 'stack', rows: [Object.assign([], { node: p, px: 410 })] },
    Object.assign([], { mode: 'fit', root: p }),
    { mode: 'stack', rows: [{ node: { ...root, dir: 'column' } }] },
    { mode: 'other', rows: [{ node: p }] },
  ];
  for (const layout of malformed) expect(migrate({ ...saved, layout })).toBeNull();
});

it('keeps the underlying layout when optional intent, slot and maximize values are malformed', () => {
  const invalidIntent = Object.assign([], { place: parked });
  const invalidPlace = Object.assign([], { at: 'hidden' });
  expect(migrate({ ...saved,
    panels: {
      a: invalidIntent,
      b: { place: invalidPlace },
      c: { place: parked, slot: { ...slot, branch: p } },
      d: { place: parked, slot: { ...slot, branch: undefined } },
    },
    maximized: { panelId: 23, restore: { openEdges: ['top'] } },
    memory: { legacyRows: [{ panels: ['p'], share: true }] },
    sharedRows: { invalid: Object.assign([], { share: fraction, height: 410 }) },
  })).toStrictEqual({ ...saved, panels: { c: { place: parked }, d: { place: parked } }, memory: {} });
});

it('copies only validated collapse and flatten tuples beside an intact slot', () => {
  const flatten = { before: [25, 75, 25, 75], k: 1 };
  const tuple = { flatten, after: [25, 25, 50], flattenAt: 1 };
  const input = {
    good: { place: parked, slot: { ...slot, collapsed: root, survivorWeight: 3, ...tuple } },
    invalidCollapse: { place: parked, slot: { ...slot, collapsed: p, survivorWeight: 3 } },
    invalidWeight: { place: parked, slot: { ...slot, collapsed: root, survivorWeight: -3 } },
    missingFlatten: { place: parked, slot: { ...slot, after: tuple.after, flattenAt: 1 } },
    missingAfter: { place: parked, slot: { ...slot, flatten, flattenAt: 1 } },
    missingIndex: { place: parked, slot: { ...slot, flatten, after: tuple.after } },
  };
  expect(migrate({ ...saved, panels: input })?.panels).toEqual({
    good: input.good, invalidCollapse: { place: parked, slot },
    invalidWeight: { place: parked, slot: { ...slot, collapsed: root } },
    missingFlatten: { place: parked, slot }, missingAfter: { place: parked, slot }, missingIndex: { place: parked, slot },
  });
});
}

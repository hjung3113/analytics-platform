import fc from 'fast-check';
import { expect, it } from 'vitest';
import type { FreeNode, StackRow } from '../../../dock/engine/tree';
import { applyCommand } from '../commands';
import { automaticRows, drawnRows, rowMemberIds, layoutWithRowPx } from '../rows';
import type { Ctx, WorkspaceSpec, WorkspaceState } from '../types';
import { readWorkspace } from '../read';

/** As stored: a new row has its height at once, and its limit waits for the first measurement. */
const wire = (layout: WorkspaceState['layout']): unknown => JSON.parse(JSON.stringify(layout));

// Height projection and lineage
{
const group = (id: string) => ({ type: 'group' as const, panels: [id], active: id });
const tabs = (...panels: string[]) => ({ ...group(panels[0]!), panels });
const branch = <Direction extends 'row' | 'column'>(dir: Direction, children: FreeNode[], sizes = children.map(() => 1)) =>
  ({ type: 'branch' as const, dir, children, sizes });
const row = (...ids: string[]) => branch('row', ids.map(group));
const context = (panelIds: string[], spec: Partial<WorkspaceSpec> = {}): Ctx => ({
  spec: { panelIds, primaryId: 'p', presets: [], initialPreset: 'base', ...spec },
  viewport: { visible: 620, fitBaseline: 900, oneRow: 581 },
});
const stack = (nodes: StackRow['node'][], heights: (number | undefined)[] = []): WorkspaceState => ({
  version: 2, preset: 'base', layout: { mode: 'stack', rows: nodes.map((node, at) => ({ node, px: heights[at] })) },
});
const shared = { id: 's', panels: ['a', 'b'] };
const shapeCtx = context(['p', 'a', 'b'], { below: ['a'], sharedRows: [shared], panelSplits: { x: { before: 'a', share: 300_000 } } });

const autoCases: [string, WorkspaceState, Ctx, boolean][] = [
  ['fit', { ...stack([]), layout: { mode: 'fit', root: group('p') } }, shapeCtx, false],
  ['no first row', stack([]), shapeCtx, false],
  ['one fill row', stack([group('p')]), shapeCtx, true],
  ['three rows', stack([group('p'), group('a'), group('b')]), shapeCtx, false],
  ['stored first height', stack([group('p')], [500]), shapeCtx, false],
  ['valid preferred first height', stack([group('p')]), context(['p'], { rowPreferred: () => 190 }), false],
  ['invalid preferred first height', stack([group('p')]), context(['p'], { rowPreferred: () => Infinity }), true],
  ['stored companion height', stack([group('p'), group('a')], [undefined, 201]), shapeCtx, false],
  ['unmeasured shared companion', stack([group('p'), row('a', 'b')]), shapeCtx, true],
  ['shared companion with declared leading split', stack([group('p'), row('x', 'b')]), shapeCtx, true],
  ['shared companion with unrelated member', stack([group('p'), row('b', 'z')]), shapeCtx, false],
  ['shared companion with remembered height', { ...stack([group('p'), group('b')]), sharedRows: { s: { height: 202 } } }, shapeCtx, false],
  ['single declared below companion', stack([group('p'), group('a')]), context(['p', 'a'], { below: ['a'] }), true],
  ['multiple below companions in one row', stack([group('p'), row('a', 'b')]), context(['p', 'a', 'b'], { below: ['a', 'b'] }), false],
  ['ordinary companion', stack([group('p'), group('b')]), context(['p', 'b']), false],
];
it.each(autoCases)('T-auto: %s', (_label, state, ctx, expected) => {
  expect(automaticRows(state, ctx.spec)).toBe(expected);
});

const shapeCases: [string, FreeNode, string[]][] = [
  ['singleton', group('a'), ['a']],
  ['horizontal singleton groups', row('b', 'a'), ['b', 'a']],
  ['tab group', tabs('a', 'b'), []],
  ['horizontal group with tabs', branch('row', [group('a'), tabs('b', 'c')]), []],
  ['column', branch('column', [group('a'), group('b')]), []],
  ['nested vertical split', branch('row', [group('a'), branch('column', [group('b'), group('c')])]), []],
];
it.each(shapeCases)('T-rowshape: %s', (_label, node, expected) => {
  expect(rowMemberIds(node)).toEqual(expected);
});

function snapshot(state: WorkspaceState) {
  if (state.layout.mode !== 'stack') throw new Error('Expected stack layout');
  return state.layout.rows.map(({ node, px }) => ({ node, px }));
}

it('T-rows: answers a new declaration once, also before measuring', () => {
  const home = stack([group('p'), group('a')], [261, 263]);
  const ctx = context(['p', 'a'], {
    rowPreferred: (node) => node.type === 'group' && node.active === 'a' ? 485 : undefined,
    preferredHeights: new Map([['a', 485], ['p', -10]]),
  });
  const unmeasured = applyCommand(home, { type: 'measure' }, { ...ctx, viewport: null });
  expect(unmeasured.preferredSeen).toEqual({ a: 485 });
  expect(snapshot(unmeasured).map(({ px }) => px)).toEqual([261, 485]);
  const measured = applyCommand(unmeasured, { type: 'measure' }, ctx);
  expect(measured).toBe(unmeasured);
  const lowered = applyCommand(measured, { type: 'resizeRow', index: 1, px: 291 }, ctx);
  expect(snapshot(applyCommand(lowered, { type: 'constraints' }, ctx)).map(({ px }) => px)).toEqual([261, 291]);
  const forgotten = applyCommand(lowered, { type: 'measure' }, { ...ctx, spec: { ...ctx.spec, preferredHeights: new Map() } });
  expect(forgotten.preferredSeen).toBeUndefined();
});

it('T-rows: keeps restored heights and uses a tall row as the resize ceiling', () => {
  const state = stack([group('p'), group('a')], [720, 400]);
  const ctx = context(['p', 'a']);
  expect(snapshot(applyCommand(state, { type: 'resizeRow', index: 0, px: 695 }, ctx)).map(({ px }) => px)).toEqual([695, 400]);
  expect(snapshot(applyCommand(state, { type: 'restoreRows' }, ctx)).map(({ px }) => px)).toEqual([720, 400]);
});

it('T-rows: keeps base track proportions when saved shared shares consume the whole fit root', () => {
  const state: WorkspaceState = {
    version: 2, preset: 'base', layout: { mode: 'fit', root: branch('column', [group('p'), group('u')], [3, 2]) },
    sharedRows: { s: { share: { w: 1, of: 3 } }, t: { share: { w: 2, of: 3 } } },
  };
  const after = applyCommand(state, { type: 'stage' }, context(['p', 'u', 'a', 'b'], { sharedRows: [
    { id: 's', panels: ['a'] }, { id: 't', panels: ['b'] },
  ] }));
  expect(after.layout).toMatchObject({
    mode: 'fit', root: { children: [group('p'), group('u'), group('a'), group('b')] },
  });
  if (after.layout.mode !== 'fit' || after.layout.root.type !== 'branch') throw new Error('Expected a fit branch');
  const [p, u] = after.layout.root.sizes;
  expect(p! * 2).toBe(u! * 3);
});

const memoryKinds = ['structure', 'resizeBoundary', 'resize'] as const;
it.each(memoryKinds)('T-sharedmem: %s saves changed proportions and preserves the other dimension', (kind) => {
  const node = row('a', 'b');
  const root = branch('column', [group('p'), node], [600_000, 400_000]);
  const state: WorkspaceState = {
    version: 2, preset: 'base', layout: { mode: 'fit', root },
    sharedRows: { s: { height: 313, share: { w: 2, of: 5 }, widths: { a: 48, b: 32 } } },
  };
  const ctx = { ...shapeCtx, viewport: null };
  const edit = kind === 'structure'
    ? { kind, root: branch('column', [group('p'), branch('row', node.children, [3, 1])], [7, 3]) } as const
    : kind === 'resizeBoundary'
      ? { kind, path: { row: 0, path: [] }, index: 0, delta: 100000, minimums: [0, 0] as [number, number] }
      : { kind, path: { row: 0, path: [1] }, px: [75, 25], index: 0, limits: [{ minimum: 1, maximum: 100 }, { minimum: 1, maximum: 100 }] };
  const next = applyCommand(state, { type: 'engineEdit', edit }, ctx);
  const remembered = next.sharedRows?.s;
  expect(remembered?.height).toBe(313);
  expect(remembered?.widths).toEqual(kind === 'resizeBoundary' ? { a: 48, b: 32 } : { a: 60, b: 20 });
  expect(remembered!.share!.w / remembered!.share!.of).toBeCloseTo(kind === 'resize' ? 0.4 : 0.3, 8);
});

/** `limit` is what the row is drawn at most when nobody dragged its height. */
type ModelRow = { members: Set<string>; px: number; limit?: number };
const modelRow = (members: string[], px: number): ModelRow => ({ members: new Set(members), px, limit: px > 620 ? 620 : undefined });
const drawn = ({ px, limit = px }: ModelRow) => Math.min(px, limit);
const overlap = (first: Set<string>, second: Set<string>) => [...first].filter(id => second.has(id)).length;

function lineage(before: ModelRow[], membership: string[][], preference: number): ModelRow[] {
  const next = membership.map(ids => modelRow(ids, 0));
  const donors = new Set(before);
  for (const row of next) {
    const match = [...donors].find(old => old.members.size === row.members.size && overlap(row.members, old.members) === old.members.size);
    if (match) {
      row.px = match.px;
      row.limit = match.limit;
      donors.delete(match);
    }
  }
  while (donors.size) {
    let best = 0;
    let pair: [ModelRow, ModelRow] | undefined;
    for (const recipient of next.filter(row => !row.px)) {
      for (const donor of donors) {
        const common = overlap(recipient.members, donor.members);
        if (common > best) {
          best = common;
          pair = [recipient, donor];
        }
      }
    }
    if (!pair) break;
    pair[0].px = pair[1].px;
    pair[0].limit = pair[1].limit;
    donors.delete(pair[1]);
  }
  return next.map(row => row.px ? row : modelRow([...row.members], row.members.has('p') && preference ? preference : 360));
}

it('M-rows: replays stack lineage, created rows, viewport resizes and one-time preferences', () => {
  const names = ['p', 'a', 'b', 'c', 'd'];
  const steps = fc.array(fc.record({
    kind: fc.constantFrom('structure', 'below', 'resize', 'measure'),
    target: fc.nat({ max: 99 }), value: fc.integer({ min: 230, max: 780 }),
    membership: fc.array(fc.integer({ min: 0, max: 3 }), { minLength: names.length, maxLength: names.length }),
  }), { minLength: 8, maxLength: 32 });
  fc.assert(fc.property(steps, sequence => {
    let state = stack([row('p', 'a'), row('b', 'c'), group('d')], [421, 492, 547]);
    let model = [modelRow(['p', 'a'], 421), modelRow(['b', 'c'], 492), modelRow(['d'], 547)];
    const baseline = context(names);
    let seen = 0;
    let ctx = baseline;
    for (const step of sequence) {
      const index = step.target % model.length;
      if (step.kind === 'resize') {
        state = applyCommand(state, { type: 'resizeRow', index, px: step.value }, ctx);
        const row = model[index]!;
        const height = Math.min(step.value, Math.max(620, drawn(row)));
        if (height !== drawn(row)) Object.assign(row, { px: height, limit: undefined });
      } else if (step.kind === 'measure') {
        ctx = { ...baseline, spec: {
          ...baseline.spec, preferredHeights: new Map([['p', step.value]]),
          rowPreferred: node => panels(node).includes('p') ? step.value : undefined,
        } };
        state = applyCommand(state, { type: 'measure' }, ctx);
        const row = model.find(row => row.members.has('p'))!;
        if (step.value > seen && step.value > row.px) Object.assign(row, { px: step.value, limit: step.value > 620 ? Math.max(620, drawn(row)) : undefined });
        seen = step.value;
      } else if (step.kind === 'structure') {
        const membership = [0, 1, 2, 3].map(rank => names.filter((_, at) => step.membership[at] === rank)).filter(ids => ids.length);
        const nodes = membership.map(ids => ids.length === 1 ? group(ids[0]!) : row(...ids));
        const root = nodes.length === 1 ? nodes[0]! : branch('column', nodes);
        state = applyCommand(state, { type: 'engineEdit', edit: { kind: 'structure', root } }, ctx);
        model = lineage(model, membership, seen);
      } else {
        const id = names[step.target % names.length]!;
        const source = model.find(row => row.members.has(id))!;
        if (model.length === 1 && source.members.size === 1) continue;
        state = applyCommand(state, { type: 'moveBelow', panelId: id }, ctx);
        if (source.members.size === 1) model = [...model.filter(row => row !== source), source];
        else {
          source.members.delete(id);
          model.push(modelRow([id], id === 'p' && seen ? seen : 360));
        }
      }
      expect(snapshot(state).map(({ node, px }) => ({ members: new Set(panels(node)), px }))).toEqual(model.map(({ members, px }) => ({ members, px })));
      if (state.layout.mode === 'stack') expect(drawnRows(state.layout.rows, ctx.spec, 620).map(({ px }) => px)).toEqual(model.map(drawn));
    }
  }), { seed: 3548, numRuns: process.env.WORKSPACE_PLACEMENT_SWEEP === '2' ? 500 : 35 });
});

function panels(node: FreeNode): string[] {
  return node.type === 'group' ? node.panels : node.children.flatMap(panels);
}

it('M-rows: fills bottom, shared and split arrivals in I12 order and uses stored height before preferences', () => {
  fc.assert(fc.property(
    fc.integer({ min: 230, max: 610 }),
    fc.integer({ min: 230, max: 610 }),
    fc.integer({ min: 230, max: 610 }),
    fc.integer({ min: 230, max: 610 }),
    (resized, oldShared, savedShared, preference) => {
      const initial = { ...stack([group('p'), group('a')], [480, oldShared]), sharedRows: { s: { height: savedShared } } };
      const baseCtx = context(['p', 'a'], { sharedRows: [shared] });
      const adjusted = applyCommand(initial, { type: 'resizeRow', index: 0, px: resized }, baseCtx);
      const ctx = context(['p', 'a', 'b', 'x', 'bottom', 'ordinary', 'unanchored'], {
        below: ['bottom'], sharedRows: [shared],
        panelSplits: { x: { before: 'b', share: 300_000 }, unanchored: { before: 'ordinary', share: 300_000 } },
        rowPreferred: () => preference,
      });
      const next = applyCommand(adjusted, { type: 'stage' }, ctx);
      expect(snapshot(next).map(({ node, px }) => [panels(node), px])).toEqual([
        [['p', 'ordinary', 'unanchored'], resized], [['bottom'], preference], [['a', 'x', 'b'], savedShared],
      ]);
    },
  ), { seed: 3548, numRuns: process.env.WORKSPACE_PLACEMENT_SWEEP === '2' ? 500 : 35 });
});

it('T-rows: projects an odd automatic extent across two fitting rows', () => {
  const state = stack([group('p'), group('a')]);
  const ctx = context(['p', 'a'], { below: ['a'] });
  const projected = layoutWithRowPx(state, ctx);
  expect(projected.mode === 'stack' && projected.rows.map(({ px }) => px)).toEqual([287, 286]);
  expect(layoutWithRowPx(state, { ...ctx, viewport: null })).toBe(state.layout);
});

it('T-rows: keeps the projected companion when a preference ends automatic sizing during a departure', () => {
  const state = stack([tabs('p', 'd'), group('a')]);
  const ctx = context(['p', 'a', 'd'], {
    below: ['a'], rowPreferred: node => panels(node).includes('p') ? 457 : undefined,
    preferredHeights: new Map([['p', 457]]),
  });
  const next = applyCommand(state, { type: 'hide', panelId: 'd' }, ctx);
  expect(snapshot(next).map(({ px }) => px)).toEqual([457, 286]);
});

it('T-sharedmem: a fit edit that changes only absolute weights reuses the saved record', () => {
  const node = branch('row', [group('a'), group('b')], [2, 3]);
  const root = branch('column', [group('p'), node], [2, 3]);
  const sharedRows = { s: { share: { w: 3, of: 5 }, widths: { a: 40, b: 60 } } };
  const state: WorkspaceState = { version: 2, preset: 'base', layout: { mode: 'fit', root }, sharedRows };
  const edit = branch('column', [group('p'), branch('row', node.children, [20, 30])], [20, 30]);
  const next = applyCommand(state, { type: 'engineEdit', edit: { kind: 'structure', root: edit } }, shapeCtx);
  expect(next.sharedRows).toBe(sharedRows);
});

it('T-sharedmem: stack structure saves widths without a fit share when one member had no saved width', () => {
  const node = branch('row', [group('a'), group('b')], [2, 3]);
  const state = { ...stack([group('p'), node], [406, 328]), sharedRows: { s: { height: 328, widths: { a: 100 } } } };
  const root = branch('column', [group('p'), branch('row', node.children, [1, 1])]);
  const next = applyCommand(state, { type: 'engineEdit', edit: { kind: 'structure', root } }, shapeCtx);
  expect(next.sharedRows).toEqual({ s: { height: 328, widths: { a: 250_050, b: 250_050 } } });
  expect(snapshot(next).map(row => row.px)).toEqual([406, 328]);
});
}


// Declared shared rows and track weights
{
const group = (...panels: string[]) => ({ type: 'group' as const, panels, active: panels[0]! });
const branch = <Dir extends 'row' | 'column'>(dir: Dir, sizes: number[], ...children: FreeNode[]) =>
  ({ type: 'branch' as const, dir, sizes, children });
const p = group('p');
const a = group('a');
const b = group('b');
const c = group('c');
const stack = (...rows: StackRow[]): WorkspaceState => ({ version: 2, preset: 'base', layout: { mode: 'stack', rows } });
const viewport = { visible: 750, oneRow: 501, fitBaseline: 900 };
const spec = {
  primaryId: 'p', initialPreset: 'base', presets: [],
  panelIds: ['p', 'a', 'b', 'c'],
  sharedRows: [{ id: 'one', panels: ['a', 'b'] }, { id: 'two', panels: ['c'] }],
};

it('keeps the first automatic row full-height when only the companion misses its minimum', () => {
  const input = stack({ node: p }, { node: a });
  const sizing = { ...spec, panelIds: ['p', 'a'], rowMinimum: (node: FreeNode) => node === a ? 300 : 200 };
  const projected = layoutWithRowPx(input, { spec: sizing, viewport });
  expect(projected).toEqual({ mode: 'stack', rows: [{ node: p, px: 501 }, { node: a, px: 360 }] });
});

it('updates width memory when a third track retains its ratio during a two-track resize', () => {
  const node = branch('row', [30, 20, 50], a, b, c);
  const input = stack({ node: p, px: 471 }, { node, px: 411 });
  const ctx: Ctx = { spec: { ...spec, sharedRows: [{ id: 'one', panels: ['a', 'b', 'c'] }] }, viewport };
  const edit = { kind: 'structure' as const, root: branch('column', [471, 411], p, { ...node, sizes: [20, 30, 50] }) };

  const output = applyCommand(input, { type: 'engineEdit', edit }, ctx);
  expect(output.layout).toEqual({ mode: 'stack', rows: [
    { node: p, px: 471 }, { node: { ...node, sizes: [20, 30, 50] }, px: 411 },
  ] });
  expect(output.sharedRows).toEqual({ one: { widths: { a: 200_000, b: 300_000, c: 499_999 } } });
});

it('preserves height lineage when a different row shares the declared membership', () => {
  const input = stack({ node: p, px: 440 }, { node: a, px: 535 }, { node: c, px: 420 });
  const ctx: Ctx = { spec: { ...spec, panelIds: ['p', 'b', 'c'] }, viewport: null };
  const command = { type: 'engineEdit' as const, edit: { kind: 'structure' as const, root: branch('column', [1, 1, 1], p, b, c) } };
  const next = applyCommand(input, command, ctx);
  expect(next.layout).toEqual({ mode: 'stack', rows: [{ node: p, px: 440 }, { node: b, px: 535 }, { node: c, px: 420 }] });
  expect(next.sharedRows).toBeUndefined();
});

it('places a shared row after the first qualifying below row even when later ordinary rows exist', () => {
  const ctx: Ctx = { spec: { ...spec, panelIds: ['p', 'a', 'b'], below: ['p'] }, viewport: null };
  const input = stack({ node: p, px: 430 }, { node: b, px: 480 });
  const output = applyCommand(input, { type: 'stage' }, { ...ctx, spec: {
    ...ctx.spec, sharedRows: [{ id: 'one', panels: ['a'] }],
  } });
  expect(wire(output.layout)).toEqual({ mode: 'stack', rows: [
    { node: p, px: 430 }, { node: a, px: 360 }, { node: b, px: 480 },
  ] });
});

it('does not replace marked shared rows when another member arrives', () => {
  const input = { ...stack({ node: p, px: 402 }, { node: a, px: 471 }, { node: c, px: 410 }), memory: { marked: ['a'] } };
  const ctx: Ctx = { spec, viewport: null };
  expect(wire(applyCommand(input, { type: 'stage' }, ctx).layout)).toEqual({
    mode: 'stack', rows: [{ node: p, px: 402 }, { node: a, px: 471 }, { node: c, px: 410 }, { node: b, px: 360 }],
  });
});

it('places multiple fit arrivals precisely among existing rows using saved, coprime fractions', () => {
  const input: WorkspaceState = {
    version: 2, preset: 'base', layout: { mode: 'fit', root: branch('column', [3, 7], p, c) },
    sharedRows: { one: { share: { w: 1, of: 5 } }, two: { share: { w: 1, of: 7 } } },
  };
  const ctx: Ctx = { spec, viewport: null };
  const next = applyCommand(input, { type: 'stage' }, ctx);
  expect(next.layout).toEqual({
    mode: 'fit', root: branch('column', [23, 7, 5], p, branch('row', [500_000, 500_000], a, b), c),
  });
});

it('keeps the selected row at its existing index when a second member joins the first shared declaration', () => {
  const input = stack({ node: a, px: 420 }, { node: p, px: 440 }, { node: c, px: 470 });
  const output = applyCommand(input, { type: 'stage' }, { viewport: null, spec });
  expect(output.layout).toEqual({ mode: 'stack', rows: [
    { node: branch('row', [500_000, 500_000], a, b), px: 420 },
    { node: p, px: 440 }, { node: c, px: 470 },
  ] });
});

it('bounds oversized remembered member weights without changing their equal ratio', () => {
  const cap = 2 ** 26;
  const input = {
    ...stack({ node: p, px: 440 }),
    sharedRows: { one: { widths: { a: cap, b: cap } } },
  };
  const output = applyCommand(input, { type: 'stage' }, { viewport: null, spec: { ...spec, panelIds: ['p', 'a', 'b'] } });
  expect(wire(output.layout)).toEqual({ mode: 'stack', rows: [
    { node: p, px: 440 }, { node: branch('row', [500_000, 500_000], a, b), px: 360 },
  ] });
});

it('keeps an exact fit fraction at the integer capacity boundary', () => {
  const cap = 2 ** 26;
  const input: WorkspaceState = {
    version: 2, preset: 'base', layout: { mode: 'fit', root: p },
    sharedRows: { one: { share: { w: 1, of: cap } } },
  };
  const output = applyCommand(input, { type: 'stage' }, { viewport: null, spec: { ...spec, panelIds: ['p', 'a'] } });
  expect(output.layout).toEqual({ mode: 'fit', root: branch('column', [cap - 1, 1], p, a) });
});

it('keeps exact-capacity member widths in a restored shared row', () => {
  const weight = 2 ** 25;
  const input = {
    ...stack({ node: p, px: 440 }),
    sharedRows: { one: { widths: { a: weight, b: weight } } },
  };
  const output = applyCommand(input, { type: 'stage' }, { viewport: null, spec: { ...spec, panelIds: ['p', 'a', 'b'] } });
  expect(wire(output.layout)).toEqual({ mode: 'stack', rows: [
    { node: p, px: 440 }, { node: branch('row', [weight, weight], a, b), px: 360 },
  ] });
});
}

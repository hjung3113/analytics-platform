import { describe, expect, it } from 'vitest';
import type { FreeNode, StackRow } from '../../../dock/engine/tree';
import { applyCommand } from '../commands';
import { readWorkspace } from '../read';
import { standaloneWorkspaceKeys } from '../storage';
import { readRawRecord, writeRawBaseRecord } from './seedStorage';
import type { Command, Ctx, WorkspaceSpec, WorkspaceState } from '../types';

const primary = 'trend';
const cap = 16;
const leaf = (...panels: string[]) => ({ type: 'group' as const, panels, active: panels[0]! });
const row = (sizes: number[], ...children: FreeNode[]) => ({ type: 'branch' as const, dir: 'row' as const, sizes, children });
const column = (sizes: number[], ...children: FreeNode[]) => ({ type: 'branch' as const, dir: 'column' as const, sizes, children });

function initial(root: FreeNode, receivers: Record<string, string>): WorkspaceState {
  return {
    version: 2, preset: 'base', layout: { mode: 'fit', root },
    memory: {
      marked: Object.keys(receivers),
      receivers: Object.fromEntries(Object.entries(receivers).map(([id, receiver]) => [id, [receiver]])),
    },
  };
}

const context = (panelIds: string[], declarations: Partial<WorkspaceSpec> = {}): Ctx => ({
  viewport: null,
  spec: { panelIds, primaryId: primary, presets: [{ id: 'base', layout: leaf(primary) }], initialPreset: 'base', ...declarations },
});

function stage(state: WorkspaceState, ids: string[], declarations?: Partial<WorkspaceSpec>, options?: { resumedDefault?: true }) {
  const ctx = context(ids, declarations);
  const keys = standaloneWorkspaceKeys('placement-property');
  const wire = new Map<string, string>();
  const storage = { getItem: (key: string) => wire.get(key) ?? null, setItem: (key: string, value: string) => { wire.set(key, value); } };
  writeRawBaseRecord(storage, keys, state);
  const live = applyCommand(state, { type: 'stage' }, ctx);
  const stored = readWorkspace(readRawRecord(storage, keys), ctx.spec, ctx);
  expect(stored).toEqual(options?.resumedDefault ? { ...live, arranged: false } : live);
  expect(applyCommand(live, { type: 'stage' }, ctx)).toEqual(live);
  return live;
}

const root = (state: WorkspaceState) => {
  if (state.layout.mode !== 'fit') throw new Error('Expected fitted workspace');
  return state.layout.root;
};

function groups(node: FreeNode): string[][] {
  return node.type === 'group' ? [node.panels] : node.children.flatMap(groups);
}

const records = (state: WorkspaceState) => state.memory?.departures?.map(({ panelId }) => panelId) ?? [];

function capPrefix(main: FreeNode, mainReceivers: Record<string, string>, count: number, known: string[]) {
  const anchors = Array.from({ length: count }, (_, index) => `u${index}`);
  const items = anchors.map((_, index) => `item-${index}`);
  const receivers = {
    ...mainReceivers,
    ...Object.fromEntries(items.map((item, index) => [item, anchors[index]!])),
  };
  const branches = anchors.map((anchor, index) => row([1, 1], leaf(anchor), leaf(items[index]!)));
  const state = stage(initial(column(Array.from({ length: count + 1 }, () => 1), main, ...branches), receivers), [...known, ...anchors]);
  expect(records(state)).toEqual(items);
  return { state, anchors, items };
}

describe('placement record capacity', () => {
  it.each([1, 2])('F5-4/F7-3 consumes a return before charging %i new departure(s) to capacity', count => {
    const arrivals = Array.from({ length: count }, (_, index) => `additional-${index}`);
    const peers = arrivals.map((_, index) => `peer-${index}`);
    const main = row(Array.from({ length: count + 1 }, () => 1), leaf(primary), ...peers.map((peer, index) =>
      column([1, 1], leaf(peer), leaf(arrivals[index]!))));
    const start = capPrefix(main, Object.fromEntries(arrivals.map((id, index) => [id, peers[index]!])),
      cap, [primary, ...peers, ...arrivals]);
    const known = [primary, ...peers, ...start.anchors];
    const [oldest, second] = start.items as [string, string, ...string[]];
    const swap = stage(start.state, [...known, oldest]);
    expect(records(swap)).toEqual([...start.items.slice(count), ...arrivals]);
    expect(groups(root(swap))).toContainEqual([oldest]);
    const returned = stage(swap, [...known, oldest, second]);
    expect(groups(root(returned))).toContainEqual(count === 1 ? [second] : [primary, second]);
  });

  it.each([false, true])('F3-3/F4-2 preserves the oldest record after replacing a branch at cap, intervening tab=%s', intervening => {
    const main = row([20, 10, 15, 25, 30], leaf(primary), leaf('b'), leaf('c'), leaf('x'), leaf('y'));
    const start = capPrefix(main, { b: primary, c: primary, x: 'y' }, cap - 1, [primary, 'b', 'c', 'x', 'y']);
    const away = stage(start.state, [primary, 'c', 'x', 'y', ...start.anchors]);
    expect(records(away)).toEqual([...start.items, 'b']);
    const ordinary = intervening ? ['added'] : [];
    const edited = intervening ? stage(away, [primary, ...ordinary, 'c', 'x', 'y', ...start.anchors]) : away;
    const further = stage(edited, [primary, ...ordinary, 'y', ...start.anchors]);
    expect(records(further)).toEqual([...start.items, 'x']);
    const oldest = start.items[0]!;
    const restored = stage(further, [primary, ...ordinary, 'b', 'c', 'x', 'y', ...start.anchors, oldest]);
    expect(groups(root(restored))).toContainEqual([oldest]);
    const layout = root(restored);
    if (layout.type !== 'branch') throw new Error('Expected kept branches');
    expect(layout.children[0]).toEqual(row([45, 25, 30], leaf(primary, ...ordinary, 'b', 'c'), leaf('x'), leaf('y')));
  });
});

describe('nested placement lineage', () => {
  it.each([false, true])('F8-3 selects the last departure across nested splits, outer last=%s', outerLast => {
    const inner = column([50, 50], leaf('x'), leaf('z'));
    const children = outerLast ? [inner, leaf('b')] : [leaf('b'), inner];
    const start = initial(column([50, 50], leaf(primary), row([50, 50], ...children)), { b: 'x', z: 'x' });
    const away = stage(start, [primary, 'x']);
    expect(records(away)).toEqual([outerLast ? 'b' : 'z']);
    expect(groups(root(stage(away, [primary, 'b', 'x', 'z'])))).toEqual(
      outerLast ? [[primary, 'z'], ['x'], ['b']] : [[primary, 'b'], ['x'], ['z']],
    );
  });

  it('F5-6 preserves an untouched descendant slot across orthogonal ancestor collapse', () => {
    const start = initial(row([20, 30, 50], leaf(primary), leaf('other'),
      column([50, 50], leaf('top'), row([50, 50], leaf('x'), leaf('y')))),
    { y: 'x', other: primary });
    const first = stage(start, [primary, 'other', 'top', 'x']);
    const collapsed = stage(first, [primary, 'other', 'x']);
    const away = stage(collapsed, [primary, 'x']);
    const back = stage(away, [primary, 'other', 'x', 'y']);
    const result = root(back);
    if (result.type !== 'branch') throw new Error('Expected a split');
    expect(result.children).toEqual([leaf(primary), leaf('other'), leaf('x'), leaf('y')]);
    const total = result.sizes.reduce((sum, weight) => sum + weight, 0);
    expect(result.sizes.map(weight => weight * 100)).toEqual([20, 30, 25, 25].map(weight => weight * total));
  });

  it('F6-3 the later outer slot supersedes the descendant at the same collapsed node', () => {
    const start = initial(row([50, 50], leaf('other'), column([50, 50], leaf('top'), row([50, 50], leaf(primary), leaf('y')))),
      { y: primary, other: primary });
    const first = stage(start, [primary, 'other', 'top']);
    const collapsed = stage(first, [primary, 'other']);
    const away = stage(collapsed, [primary]);
    const back = stage(away, [primary, 'other', 'y']);
    expect(groups(root(back))).toEqual([['other'], [primary, 'y']]);
  });

  it('F5-3 a new outer slot does not absorb earlier descendant departures', () => {
    const start = initial(row([50, 50], column([40, 30, 30], leaf(primary), leaf('a'), leaf('b')), leaf('c')),
      { a: primary, b: primary, c: primary });
    const first = stage(start, [primary, 'b', 'c']);
    const away = stage(first, [primary]);
    expect(root(stage(away, [primary, 'a', 'b', 'c']))).toEqual(row([50, 50], leaf(primary, 'a', 'b'), leaf('c')));
  });
});

const stackIds = [primary, 'a', 'b'];
const stackViewport = { visible: 800, fitBaseline: 700, oneRow: 700 };
const heights = ({ layout }: WorkspaceState) => {
  if (layout.mode !== 'stack') throw new Error('Expected stack workspace');
  return layout.rows.map(({ px }) => px);
};

function stackFixture(px: number[], nodes: StackRow['node'][] = stackIds.map(id => leaf(id))): WorkspaceState {
  const base = initial(leaf(primary), { a: primary, b: 'a' });
  return { ...base, layout: { mode: 'stack', rows: nodes.map((node, index) => ({ node, px: px[index]! })) } };
}

describe('stack row geometry survives placement edits', () => {
  it('only the latest departed stack row is restored at its recorded height', () => {
    const first = stage(stackFixture([400, 300, 300]), [primary, 'a']);
    expect(heights(first)).toEqual([400, 300]);
    const away = stage(first, [primary]);
    expect(heights(away)).toEqual([400]);
    const intermediate = stage(away, [primary, 'a']);
    const both = stage(away, stackIds);
    expect(heights(intermediate)).toEqual([400, 300]);
    expect(heights(both)).toEqual([400, 300]);
    expect(both.layout.mode === 'stack' && both.layout.rows.flatMap(({ node }) => groups(node))).toEqual([[primary, 'b'], ['a']]);
    expect(both).toEqual(stage(intermediate, stackIds));
  });

  it.each([
    { gesture: 'sash resize', height: 450, survivor: 350, edit: { type: 'resizeRow', index: 0, px: 450 } satisfies Command },
    { gesture: 'first measurement', height: 400, survivor: 300, edit: { type: 'restoreRows' } satisfies Command },
    { gesture: 'pointer commit', height: 456, survivor: 300, edit: { type: 'engineEdit', edit: { kind: 'resizeRow', index: 0, heights: [456, 300] } } satisfies Command },
    { gesture: 'keyboard commit', height: 424, survivor: 300, edit: { type: 'engineEdit', edit: { kind: 'resizeRow', index: 0, heights: [424, 300] } } satisfies Command },
  ])('F6-1 keeps $gesture px while restoring the away row', ({ gesture, height, survivor, edit }) => {
    const ids = [primary, 'b'];
    const away = stage(stackFixture([400, 300, 300]), ids);
    expect(heights(away)).toEqual([400, 300]);
    const viewport = gesture === 'first measurement' ? { ...stackViewport, visible: 350 } : stackViewport;
    const ctx = { ...context(ids), viewport };
    let resized = applyCommand(away, edit, ctx);
    if (gesture === 'sash resize') resized = applyCommand(resized, { type: 'resizeRow', index: 1, px: survivor }, ctx);
    expect(records(resized)).toEqual(records(away));
    const back = stage(resized, stackIds);
    expect(heights(back)).toEqual([height, 300, survivor]);
  });

  it('restores one panel from a departed split stack row at its recorded height', () => {
    const start = stackFixture([400, 350, 250], [leaf(primary), row([65, 35], leaf('a'), leaf('b')), leaf('c')]);
    const away = stage(start, [primary, 'c']);
    const resized = applyCommand(away, { type: 'resizeRow', index: 0, px: 460 }, context([primary, 'c']));
    const back = stage(resized, [primary, 'a', 'b', 'c']);
    expect(heights(back)).toEqual([460, 350, 250]);
    expect(back.layout.mode === 'stack' && back.layout.rows.map(({ node }) => node)).toEqual([leaf(primary, 'a'), leaf('b'), leaf('c')]);
  });

  it('uses the recorded stack row height over a separate shared row preference', () => {
    const sharedRows = [{ id: 'shared', panels: ['a'] }];
    const start = { ...stackFixture([400, 350, 250]), sharedRows: { shared: { height: 520 } } };
    const away = stage(start, [primary, 'b'], { sharedRows });
    expect(heights(stage(away, stackIds, { sharedRows }))).toEqual([400, 350, 250]);
  });
});

/** Mulberry32, kept seed-local so a failing sequence can be replayed by itself. */
function randomFrom(seed: number) {
  let state = seed >>> 0;
  return (limit: number) => {
    state = (state + 0x6d2b79f5) >>> 0;
    let bits = Math.imul(state ^ state >>> 15, 1 | state);
    bits ^= bits + Math.imul(bits ^ bits >>> 7, 61 | bits);
    return Math.floor(((bits ^ bits >>> 14) >>> 0) * limit / 4294967296);
  };
}

function verifyTree(node: FreeNode, direction?: 'row' | 'column'): string[] {
  if (node.type === 'group') {
    expect(node.panels).toContain(node.active);
    return node.panels;
  }
  expect(node.dir).not.toBe(direction);
  expect(node.children.length).toBeGreaterThanOrEqual(2);
  expect(node.sizes).toHaveLength(node.children.length);
  expect(node.sizes.every(weight => Number.isInteger(weight) && weight > 0)).toBe(true);
  expect(node.sizes.reduce((total, weight) => total + weight, 0)).toBeLessThanOrEqual(67_108_864);
  return node.children.flatMap(child => verifyTree(child, node.dir));
}

function verifyStage(state: WorkspaceState, ids: string[]) {
  const { layout } = state;
  const seen = layout.mode === 'fit' ? verifyTree(layout.root) : layout.rows.flatMap(({ node }) => verifyTree(node, 'column'));
  expect([...seen].sort()).toEqual([...ids].sort());
  const away = records(state);
  expect(away.length).toBeLessThanOrEqual(cap);
  expect(new Set(away).size).toBe(away.length);
  expect(away.every(id => !ids.includes(id))).toBe(true);
}

/** The oracle tracks weights directly in a 2,000-unit branch for a 1,000 px sash.
 * Two units per px represent every reported boundary without a refinement.
 */
function mixedSequence(seed: number) {
  const random = randomFrom(seed);
  const returning = 100 + random(180);
  const peer = 250 + random(200);
  const home = 1000 - returning - peer;
  const top = (entries: number[], tabs = [primary], returningPanel = false) =>
    row(entries.map(weight => weight * 2), leaf(...tabs), ...(returningPanel ? [leaf('a')] : []), leaf('b'));
  const base = top([home, returning, peer], [primary], true);
  let lower: FreeNode = row([31, 69], leaf('q'), leaf('z'));
  const wrap = (upper: FreeNode) => column([61, 39], upper, lower);
  let awayIds = [primary, 'b', 'q', 'z'];
  let current = initial(wrap(base), { a: primary });
  for (let turn = 0; turn < 4; turn++) {
    let away = stage(current, awayIds);
    verifyStage(away, awayIds);
    expect(records(away)).toEqual(['a']);
    if (turn === 1) {
      if (random(3) === 0) {
        away = applyCommand(away, { type: 'delete', panelId: 'z' }, context(awayIds));
        awayIds = [primary, 'b', 'q'];
        lower = leaf('q');
      } else {
        away = applyCommand(away, { type: 'move', panelId: 'z', target: { panelId: 'q', position: 'center' } }, context(awayIds));
        lower = { ...leaf('q', 'z'), active: 'z' };
      }
    }
    if (turn === 2 && awayIds.includes('z')) {
      away = applyCommand(away, { type: 'activate', panelId: 'q' }, context(awayIds));
      lower = leaf('q', 'z');
    }
    expect(records(away)).toEqual(['a']);
    const all = [...awayIds, 'a'];
    const resizeHome = returning + 100 + random(450);
    const resizePeer = 1000 - resizeHome;
    const edit: Command = {
      type: 'engineEdit',
      edit: { kind: 'resize', path: { row: 0, path: [0] }, px: [resizeHome, resizePeer], index: 0,
        limits: [{ minimum: 1, maximum: 1000 }, { minimum: 1, maximum: 1000 }] },
    };
    const resized = applyCommand(away, edit, context(awayIds));
    const actual = root(resized);
    if (actual.type !== 'branch' || actual.children[0]?.type !== 'branch') throw new Error('Missing resized branch');
    expect(actual.children[1]).toEqual(lower);
    expect(actual.sizes).toEqual([61, 39]);
    expect(actual.children[0].sizes).toEqual([2 * resizeHome, 2 * resizePeer]);
    const restored = stage(resized, all);
    verifyStage(restored, all);
    expect(root(restored)).toEqual(wrap(top([resizeHome - returning, returning, resizePeer], [primary], true)));
    current = restored;
    if (turn < 3) continue;
    const absent = stage(current, awayIds);
    const edited = stage(absent, [...awayIds, 'ordinary']);
    expect(records(edited)).toEqual([]);
    const fallback = stage(edited, [...all, 'ordinary']);
    expect(root(fallback)).toEqual(wrap(top([resizeHome, resizePeer], [primary, 'ordinary', 'a'])));
    verifyStage(fallback, [...all, 'ordinary']);
  }
}

/**
 * Vary the initial geometry and the action order independently of the production traversal.
 * A reserved two-child column keeps the random starting tree off the edited path. All moves
 * inside the edited region have a one-step oracle for order, credit, or survivor geometry.
 */
function branchingSequence(seed: number) {
  const random = randomFrom(seed);
  const panels = Array.from({ length: 1 + random(4) }, (_, at) => `peer-${at}`);
  function scaffold(ids: string[], direction: 'row' | 'column'): FreeNode {
    if (ids.length === 1 || (ids.length <= 3 && random(3) === 0)) {
      return { ...leaf(...ids), active: ids[random(ids.length)]! };
    }
    const split = 1 + random(ids.length - 1);
    const cross = direction === 'row' ? 'column' : 'row';
    return { type: 'branch', dir: direction, sizes: [1 + random(31), 1 + random(31)],
      children: [scaffold(ids.slice(0, split), cross), scaffold(ids.slice(split), cross)] };
  }
  const neighbour = scaffold(panels, 'row');
  const heights = [30 + random(50), 20 + random(50)];
  let weights = [600, 400, 1000];
  let tabs = [primary];
  let active = primary;
  const fixedTabs = ['fixed'];
  let fixedActive = 'fixed';
  let bottom: string | undefined;
  let outer: 'left' | 'right' | undefined;
  let present = true;
  const fixed = () => {
    const group = { ...leaf(...fixedTabs), active: fixedActive };
    return bottom ? column([500000, 500000], group, leaf(bottom)) : group;
  };
  const branch = () => row(present ? weights : [weights[0]! + weights[1]!, weights[2]!],
    { ...leaf(...tabs), active }, ...(present ? [leaf('returning')] : []), fixed());
  const ids = () => [...tabs, ...fixedTabs, ...(bottom ? [bottom] : []), ...panels, ...(present ? ['returning'] : [])];
  const initialIds = ids();
  const nearCap = random(4) === 0;
  const geometry = () => column(heights, branch(), neighbour);
  const started = nearCap
    ? capPrefix(row([10, 10], geometry(), leaf('divider')), { returning: primary }, cap - 1, [...initialIds, 'divider'])
    : undefined;
  let state = started?.state ?? initial(geometry(), { returning: primary });
  const returned = new Set<string>();
  const declared = () => [
    ...ids(), ...(started ? ['divider', ...started.anchors, ...returned] : []), ...(outer ? ['outer'] : []),
  ];
  const main = () => started ? column(Array.from({ length: cap }, () => 1),
    row([10, 10], geometry(), leaf('divider')), ...started.anchors.map((id, index) => {
      const item = started.items[index]!;
      return returned.has(item) ? row([1, 1], leaf(id), leaf(item)) : leaf(id);
    })) : geometry();
  const expectedRoot = () => outer
    ? row([1, 1], ...(outer === 'left' ? [leaf('outer'), main()] : [main(), leaf('outer')]))
    : main();
  const path = started ? [0, 0, 0] : [0];
  for (let step = 0, count = 8 + random(7); step < count; step++) {
    const action = random(11);
    const priorRecords = state.memory?.departures ?? [];
    if (action === 0 && present) {
      present = false;
      state = stage(state, declared());
    } else if (action === 1 && !present) {
      present = true;
      state = stage(state, declared());
    } else if (action === 2) {
      const before = state;
      state = applyCommand(state, { type: 'constraints' }, { ...context(declared()),
        viewport: { visible: 600 + random(500), fitBaseline: 600, oneRow: 600 } });
      expect(state).toBe(before);
    } else if (action === 3 && !present) {
      const moved = 300 + random(450);
      const sizes = [2 * moved, 2000 - 2 * moved];
      weights = [sizes[0]! - weights[1]!, weights[1]!, sizes[1]!];
      const branchPath = outer ? [outer === 'left' ? 1 : 0, ...path] : path;
      state = applyCommand(state, { type: 'engineEdit', edit: { kind: 'resize', path: { row: 0, path: branchPath }, px: [moved, 1000 - moved], index: 0,
        limits: [{ minimum: 1, maximum: 1000 }, { minimum: 1, maximum: 1000 }] } }, context(declared()));
    } else if (action === 4 && present) {
      tabs = [...tabs, `new-${step}`];
      state = stage(state, declared());
    } else if (action === 5 && tabs.length > 1) {
      active = tabs[random(tabs.length)]!;
      state = applyCommand(state, { type: 'activate', panelId: active }, context(declared()));
    } else if (action === 6 && tabs.length > 1 && present) {
      const id = tabs[1 + random(tabs.length - 1)]!;
      const at = tabs.indexOf(id);
      tabs = tabs.filter(tab => tab !== id);
      if (active === id) active = tabs[at] ?? tabs.at(-1)!;
      state = applyCommand(state, { type: 'delete', panelId: id }, context(declared()));
    } else if ((action === 7 || action === 8) && tabs.length > 1 && present) {
      const split = action === 8 && !bottom;
      const id = tabs[1 + random(tabs.length - 1)]!;
      const at = tabs.indexOf(id);
      tabs = tabs.filter(tab => tab !== id);
      if (active === id) active = tabs[at] ?? tabs.at(-1)!;
      if (split) bottom = id;
      else { fixedTabs.push(id); fixedActive = id; }
      state = applyCommand(state, { type: 'move', panelId: id, target: { panelId: 'fixed', position: split ? 'bottom' : 'center' } }, context(declared()));
    } else if (action === 9 && present && started) {
      const capItem = started.items.find(id => !returned.has(id));
      if (!capItem) throw new Error('Expected an unused reserved record');
      returned.add(capItem);
      present = false;
      state = stage(state, declared());
    } else if (action === 10 && !outer) {
      outer = random(2) ? 'left' : 'right';
      state = applyCommand(state, { type: 'move', panelId: 'outer', target: { root: outer } }, context(declared()));
    }
    const recordsAfter = state.memory?.departures ?? [];
    for (const prior of priorRecords) {
      if (prior.panelId !== 'returning' && !returned.has(prior.panelId)) {
        expect(recordsAfter.find(({ panelId }) => panelId === prior.panelId)).toBe(prior);
      }
    }
    expectProportion(root(state), expectedRoot());
    verifyStage(state, declared());
    expect(records(state)).toEqual([...(started?.items.filter(id => !returned.has(id)) ?? []), ...(!present ? ['returning'] : [])]);
  }
}

/** Model edits between arbitrary groups in an alternating tree without using engine traversal. */
function arbitraryGroupSequence(seed: number) {
  const random = randomFrom(seed);
  const base = [primary, ...Array.from({ length: 3 + random(4) }, (_, at) => `any-${at}`)];
  const order = [...base];
  for (let at = order.length - 1; at > 0; at--) {
    const other = random(at + 1);
    [order[at], order[other]] = [order[other]!, order[at]!];
  }
  type Direction = 'row' | 'column';
  const cross = (direction: Direction): Direction => direction === 'row' ? 'column' : 'row';
  function topology(ids: string[], direction: Direction, depth: number): FreeNode {
    if (ids.length <= 2 || depth === 3 || (ids.length === 3 && random(2) === 0)) {
      return { ...leaf(...ids), active: ids[random(ids.length)]! };
    }
    const parts = Math.min(ids.length - 1, 2 + random(3));
    const buckets = Array.from({ length: parts }, (_, index) => [ids[index]!]);
    for (const id of ids.slice(parts)) buckets[random(parts)]!.push(id);
    return {
      type: 'branch', dir: direction, sizes: buckets.map(() => 10 + random(40)),
      children: buckets.map(bucket => topology(bucket, cross(direction), depth + 1)),
    };
  }
  function leaves(node: FreeNode, parent?: Direction): { group: ReturnType<typeof leaf>; parent?: Direction }[] {
    return node.type === 'group' ? [{ group: node, parent }] : node.children.flatMap(child => leaves(child, node.dir));
  }
  function replace(node: FreeNode, changes: ReadonlyMap<string, FreeNode>): FreeNode {
    if (node.type === 'group') return changes.get(node.panels[0]!) ?? node;
    const children = node.children.map(child => replace(child, changes));
    return children.every((child, index) => child === node.children[index]) ? node : { ...node, children };
  }
  let expected = topology(order, random(2) ? 'row' : 'column', 0);
  let current = initial(expected, {});
  const known = [...base];
  for (let step = 0, count = 8 + random(7); step < count; step++) {
    const positions = leaves(expected);
    const home = positions.find(({ group }) => group.panels.includes(primary))!.group;
    const action = random(5);
    const changes = new Map<string, FreeNode>();
    let command: Command;
    if (action === 0) {
      const fresh = `catalog-${step}`;
      known.push(fresh);
      changes.set(home.panels[0]!, { ...home, panels: [...home.panels, fresh] });
      command = { type: 'stage' };
    } else if (action === 1) {
      const { group } = positions[random(positions.length)]!;
      const next = group.panels[random(group.panels.length)]!;
      changes.set(group.panels[0]!, { ...group, active: next });
      command = { type: 'activate', panelId: next };
    } else {
      const candidates = positions.filter(({ group }) => group.panels.length > 1);
      if (!candidates.length) continue;
      const { group } = candidates[random(candidates.length)]!;
      const moving = group.panels.filter(id => id !== primary);
      const id = moving[random(moving.length)]!;
      const index = group.panels.indexOf(id);
      const survivors = group.panels.filter(panel => panel !== id);
      changes.set(group.panels[0]!, { ...group, panels: survivors,
        active: group.active === id ? survivors[index] ?? survivors.at(-1)! : group.active });
      if (action === 2) {
        known.splice(known.indexOf(id), 1);
        command = { type: 'delete', panelId: id };
      } else {
        const targets = positions.filter(target => target.group !== group);
        if (!targets.length) continue;
        const target = targets[random(targets.length)]!;
        const anchor = target.group.panels[0]!;
        const direction = target.parent ? cross(target.parent) : 'row';
        const front = random(2) === 0;
        const position = action === 3 ? 'center' : direction === 'row' ? front ? 'left' : 'right' : front ? 'top' : 'bottom';
        changes.set(anchor, action === 3 ? { ...target.group, panels: [...target.group.panels, id], active: id }
          : { type: 'branch', dir: direction, sizes: [1, 1], children: front ? [leaf(id), target.group] : [target.group, leaf(id)] });
        command = { type: 'move', panelId: id, target: { panelId: anchor, position } };
      }
    }
    expected = replace(expected, changes);
    current = command.type === 'stage' ? stage(current, known) : applyCommand(current, command, context(known));
    expectProportion(root(current), expected);
    verifyStage(current, known);
    expect(records(current)).toEqual([]);
  }
}

function stackSequence(seed: number) {
  const random = randomFrom(seed);
  const ids = [primary, 'a', 'b', 'c'].slice(0, 3 + random(2));
  const rows = ids.map(id => ({ id, px: 250 + random(250) }));
  const tabs = [primary];
  let state = stackFixture(rows.map(({ px }) => px), ids.map(id => leaf(id)));
  state = { ...state, memory: { marked: ids.slice(1) } };
  let away: { id: string; px: number; at: number } | undefined;
  const take = (values: string[], count: number) => {
    const remaining = [...values];
    return Array.from({ length: count }, () => remaining.splice(random(remaining.length), 1)[0]!);
  };
  for (let step = 0; step < 8; step++) {
    const movable = rows.slice(1).map(({ id }) => id);
    const absent = ids.filter(id => !tabs.includes(id) && !movable.includes(id));
    const roll = random(8);
    if (roll >= 6 || (!movable.length && !absent.length)) {
      rows[0]!.px += 24 + seed % 80;
      const known = [...tabs, ...movable];
      const viewport = roll === 7 ? { ...stackViewport, visible: 2048 } : null;
      state = applyCommand(state, { type: 'resizeRow', index: 0, px: rows[0]!.px }, { ...context(known), viewport });
      expect(records(state)).toEqual(away ? [away.id] : []);
    } else {
      const leaving = movable.length && (!absent.length || roll < 4)
        ? take(movable, absent.length && roll >= 2 ? 1 : 1 + random(movable.length)) : [];
      const arriving = absent.length && (!leaving.length || roll >= 2)
        ? take(absent, leaving.length || roll < 5 ? 1 : 1 + random(absent.length)) : [];
      let latest: typeof away;
      for (let index = rows.length - 1; index > 0; index--) {
        const candidate = rows[index]!;
        if (!leaving.includes(candidate.id)) continue;
        latest ??= { ...candidate, at: index - rows.slice(0, index).filter(({ id }) => leaving.includes(id)).length };
        rows.splice(index, 1);
      }
      away = latest ?? away;
      const returning = away && arriving.includes(away.id) ? away : undefined;
      if (returning) rows.splice(returning.at, 0, { id: returning.id, px: returning.px });
      const fallback = arriving.filter(id => id !== returning?.id);
      tabs.push(...fallback);
      if (returning || fallback.length) away = undefined;
      state = stage(state, [...tabs, ...rows.slice(1).map(({ id }) => id)]);
    }
    verifyStage(state, [...tabs, ...rows.slice(1).map(({ id }) => id)]);
    expect(records(state)).toEqual(away ? [away.id] : []);
    expect(state.layout).toEqual({ mode: 'stack', rows: rows.map(({ id, px }) => ({ node: id === primary ? leaf(...tabs) : leaf(id), px })) });
  }
}

function nestedSequence(seed: number) {
  const random = randomFrom(seed);
  const tabs = random(2) === 0;
  const inner = tabs ? leaf(primary, 'a', 'b') : column([40 + random(20), 30 + random(20), 25], leaf(primary), leaf('a'), leaf('b'));
  const weight = 20 + random(60);
  const start = initial(row([weight, 100 - weight], inner, leaf('c')), { a: primary, b: primary, c: primary });
  const first = stage(start, [primary, 'b', 'c']);
  const away = stage(first, [primary]);
  verifyStage(away, [primary]);
  expect(records(away)).toEqual(['c']);
  const fallbackIds = random(2) === 0 ? ['a', 'b'] : ['b', 'a'];
  const all = [primary, ...fallbackIds, 'c'];
  const [firstArrival, secondArrival] = fallbackIds as [string, string];
  const together = stage(away, all);
  expect(root(together)).toEqual(row([weight, 100 - weight], leaf(primary, ...fallbackIds), leaf('c')));
  const partial = stage(away, [primary, 'c', firstArrival]);
  const staged = stage(partial, [primary, 'c', firstArrival, secondArrival]);
  expect(staged).toEqual(together);
  verifyStage(staged, all);
}

function replay(start: number, count: number, run: (seed: number) => void) {
  const runs = process.env.FC_NUM_RUNS ? Math.min(count, Number(process.env.FC_NUM_RUNS)) : count;
  for (let seed = start; seed < start + runs; seed++) {
    try {
      run(seed);
    } catch (cause) {
      throw new Error(`Placement seed ${seed}`, { cause });
    }
  }
}

describe('integer placement oracle', () => {
  it.each([1, 1001, 2001, 3001])('replays 400 mixed edit sequences starting at seed %i', start => replay(start, 400, mixedSequence), 30_000);
  it.each([4001, 5001])('replays 400 variable-tree sequences starting at seed %i', start => replay(start, 400, branchingSequence), 30_000);
  it('replays 400 arbitrary-tree group edits starting at seed 6001', () => replay(6001, 400, arbitraryGroupSequence), 30_000);
  it('replays 200 stack sequences from seed 11001', () => replay(11001, 200, stackSequence));
  it('replays 120 nested departure sequences from seed 12001', () => replay(12001, 120, nestedSequence));
  it('exercises seed 25599 in the integer mixed sequence', () => mixedSequence(25599));

  it('replays the nine transitions selected by historical seed 25599', () => {
    const base = [primary, 'p1', 'p2', 'p3'];
    const withFloat = [...base, 'flt0'];
    const a = leaf('p1');
    const b = leaf('p2');
    const c = leaf('p3');
    const trend = leaf(primary);
    const floated = leaf('flt0');
    const original = column([35, 25, 11], row([40, 22], a, trend), b, c);
    let state = initial(original, {});
    const check = (ids: string[], expected: FreeNode, pending: string[] = [], options?: { resumedDefault?: true }) => {
      expect(root(state)).toEqual(expected);
      expect(records(state)).toEqual(pending);
      expect(stage(state, ids, undefined, options)).toBe(state);
      verifyStage(state, ids);
    };

    state = applyCommand(state, { type: 'move', panelId: 'flt0', target: { root: 'left' } }, context(withFloat));
    check(withFloat, row([500000, 500000], floated, original));
    state = applyCommand(state, { type: 'move', panelId: 'p3', target: { panelId: primary, position: 'left' } }, context(withFloat));
    const split = row([500000, 500000], floated, column([35, 25], row([40, 11, 11], a, c, trend), b));
    check(withFloat, split);
    // The activation draw picks from multi-tab groups. There are no eligible groups on this step.
    expect(groups(root(state)).every(panels => panels.length === 1)).toBe(true);
    check(withFloat, split);

    state = stage(state, [primary, 'p1', 'flt0']);
    // The p3 credit goes back to trend. Its row then flattens into 500,000 units
    // in the outer row. The cumulative boundary at 40/62 rounds to 322,581.
    check([primary, 'p1', 'flt0'], row([500000, 322581, 177419], floated, a, trend));
    state = stage(state, [primary, 'p1', 'p3', 'p2']);
    check([primary, 'p1', 'p3', 'p2'], row([822581, 177419], a, leaf(primary, 'p3', 'p2')));
    expect(state.memory?.marked).toEqual(['flt0']);
    state = stage(state, [primary, 'p1', 'p2', 'flt0']);
    check([primary, 'p1', 'p2', 'flt0'], row([822581, 177419], a, leaf(primary, 'p2', 'flt0')));
    expect(state.memory?.marked).toBeUndefined();
    state = stage(state, [primary], undefined, { resumedDefault: true });
    check([primary], trend, [], { resumedDefault: true });
    state = stage(state, [primary, 'p2', 'p3', 'flt0'], undefined, { resumedDefault: true });
    check([primary, 'p2', 'p3', 'flt0'], leaf(primary, 'p2', 'p3', 'flt0'), [], { resumedDefault: true });
    state = stage(state, [primary, 'p2', 'p3', 'flt0', 'p1'], undefined, { resumedDefault: true });
    check([primary, 'p2', 'p3', 'flt0', 'p1'], leaf(primary, 'p2', 'p3', 'flt0', 'p1'), [], { resumedDefault: true });
  });

  if (process.env.WORKSPACE_PLACEMENT_SWEEP === '1') {
    it('replays mixed edits for seeds 20001–28000', () => replay(20001, 8000, mixedSequence), 120_000);
    it('replays variable trees and arbitrary group edits for seeds 20001–28000', () => {
      replay(20001, 8000, seed => seed % 2 ? branchingSequence(seed) : arbitraryGroupSequence(seed));
    }, 120_000);
  }
  if (process.env.WORKSPACE_PLACEMENT_SWEEP === '2') {
    it('replays seeds 31001–36500 across mixed, stack, nested and fixed-order transitions', () => {
      replay(31001, 4000, mixedSequence);
      replay(35001, 500, stackSequence);
      replay(35501, 500, nestedSequence);
      const scenarios = ['ordinary', 'unrelated split', 'delete peer'] as const;
      replay(36001, 500, seed => fixedOrderSequence(seed, scenarios[seed % scenarios.length]!));
    }, 120_000);
    it('replays variable trees and arbitrary group edits for seeds 31001–36500', () => {
      replay(31001, 5500, seed => seed % 2 ? branchingSequence(seed) : arbitraryGroupSequence(seed));
    }, 120_000);
  }
});

function expectProportion(node: FreeNode, expected: FreeNode) {
  if (node.type === 'group' || expected.type === 'group') {
    expect(node).toEqual(expected);
    return;
  }
  expect(node.dir).toBe(expected.dir);
  expect(node.children).toHaveLength(expected.children.length);
  const sum = (weights: number[]) => weights.reduce((total, weight) => total + BigInt(weight), 0n);
  const actualTotal = sum(node.sizes);
  const expectedTotal = sum(expected.sizes);
  expect(node.sizes.map(weight => BigInt(weight) * expectedTotal)).toEqual(expected.sizes.map(weight => BigInt(weight) * actualTotal));
  node.children.forEach((child, index) => expectProportion(child, expected.children[index]!));
}

describe('placement after intervening edits', () => {
  it('F3-4 keeps the added catalog tab and falls back to the primary group', () => {
    const full = [primary, 'd', 'other', 'third'];
    const ctx = context(full);
    const start = initial(row([80, 20], leaf(primary, 'd', 'other'), leaf('third')), {});
    const split = applyCommand(start, { type: 'move', panelId: 'd', target: { panelId: primary, position: 'right' } }, ctx);
    const moved = applyCommand(split, { type: 'move', panelId: 'other', target: { panelId: 'd', position: 'left' } }, ctx);
    expectProportion(root(moved), row([40, 20, 20, 20], leaf(primary), leaf('other'), leaf('d'), leaf('third')));
    const reduced = [primary, 'other', 'third'];
    const away = stage(moved, reduced);
    expectProportion(root(away), row([60, 20, 20], leaf(primary), leaf('other'), leaf('third')));
    const edited = stage(away, [...reduced, 'added']);
    expectProportion(root(edited), row([60, 20, 20], leaf(primary, 'added'), leaf('other'), leaf('third')));
    const returned = stage(edited, [...reduced, 'added', 'd']);
    expectProportion(root(returned), row([60, 20, 20], leaf(primary, 'added', 'd'), leaf('other'), leaf('third')));
  });

  it('F4-3 preserves the newly split positions and rejects the stale record', () => {
    const start = initial(row([20, 20, 30, 30], leaf('p'), leaf(primary), leaf('q'), leaf('y')), { q: 'y' });
    const reduced = ['p', primary, 'y'];
    const away = stage(start, reduced);
    expectProportion(root(away), row([20, 20, 60], leaf('p'), leaf(primary), leaf('y')));
    const moved = applyCommand(away, { type: 'move', panelId: 'p', target: { panelId: 'y', position: 'left' } }, context(reduced));
    expectProportion(root(moved), row([2, 3, 3], leaf(primary), leaf('p'), leaf('y')));
    const withoutP = stage(moved, [primary, 'y']);
    expectProportion(root(withoutP), row([25, 75], leaf(primary), leaf('y')));
    const returned = stage(withoutP, [primary, 'p', 'y']);
    expectProportion(root(returned), row([2, 3, 3], leaf(primary), leaf('p'), leaf('y')));
    expectProportion(root(stage(returned, [primary, 'p', 'y', 'q'])), row([2, 3, 3], leaf(primary, 'q'), leaf('p'), leaf('y')));
  });

  it('a split on the affected branch invalidates the old slot', () => {
    const start = initial(row([20, 30, 50], leaf(primary), leaf('a'), leaf('b')), { a: primary });
    const away = stage(start, [primary, 'b']);
    const edited = applyCommand(away, { type: 'move', panelId: 'b', target: { panelId: primary, position: 'top' } }, context([primary, 'b']));
    const back = stage(edited, [primary, 'a', 'b']);
    expect(groups(root(back))).toEqual([['b'], [primary, 'a']]);
  });

  it.each(['declared split', 'declared bottom row'] as const)('F8-1 rejects a slot after a %s is added', source => {
    if (source === 'declared split') {
      const start = initial(row([50, 25, 25], leaf(primary), leaf('a'), leaf('b')), { a: primary });
      const declarations = { panelSplits: { x: { before: primary, share: 250_000 } } };
      const away = stage(start, [primary, 'b']);
      const edited = stage(away, [primary, 'b', 'x'], declarations);
      expect(groups(root(stage(edited, [primary, 'a', 'b', 'x'], declarations)))).toEqual([['x'], [primary, 'a'], ['b']]);
    } else {
      const declarations = { below: ['x'] };
      const away = stage(stackFixture([400, 350, 250]), [primary, 'b']);
      const edited = stage(away, [primary, 'b', 'x'], declarations);
      const back = stage(edited, [primary, 'a', 'b', 'x'], declarations);
      expect(back.layout.mode === 'stack' && back.layout.rows.flatMap(({ node }) => groups(node))).toEqual([[primary, 'a'], ['b'], ['x']]);
    }
  });

  it.each([
    { declaration: 'fit split-before', spec: { panelSplits: { a: { before: primary, share: 250_000 } } }, fit: true },
    { declaration: 'stack split-before', spec: { panelSplits: { a: { before: primary, share: 250_000 } } }, fit: false },
    { declaration: 'stack below', spec: { below: ['a'] }, fit: false },
    { declaration: 'stack shared row', spec: { sharedRows: [{ id: 'a-row', panels: ['a'] }] }, fit: false },
  ])('F9-3 Delete preserves the tab fallback through $declaration', ({ spec, fit }) => {
    const start = fit ? initial(row([40, 30, 30], ...stackIds.map(id => leaf(id))), { a: primary, b: primary })
      : stackFixture([400, 300, 300]);
    const away = stage(start, [primary, 'b']);
    expect(records(away)).toEqual(['a']);
    const deleted = applyCommand(away, { type: 'delete', panelId: 'b' }, context([primary, 'b']));
    expect(records(deleted)).toEqual([]);
    expect(deleted.memory?.marked).toEqual(['a']);
    const back = stage(deleted, [primary, 'a'], spec);
    const nodes = back.layout.mode === 'fit' ? [back.layout.root] : back.layout.rows.map(({ node }) => node);
    expect(nodes.flatMap(groups)).toEqual([[primary, 'a']]);
  });

  it('F7-1 records the resized placement as the latest departure', () => {
    const start = initial(row([20, 20, 20, 40], leaf(primary), leaf('b'), leaf('c'), leaf('d')), { b: primary, c: 'd' });
    const reduced = [primary, 'b', 'd'];
    const first = stage(start, reduced);
    const resized = applyCommand(first, { type: 'engineEdit', edit: { kind: 'resize', path: { row: 0, path: [] }, index: 0,
      px: [10, 30, 60], limits: Array.from({ length: 3 }, () => ({ minimum: 10, maximum: 100 })) } }, context(reduced));
    const away = stage(resized, [primary, 'd']);
    const last = stage(away, reduced);
    expectProportion(root(last), row([10, 30, 60], leaf(primary), leaf('b'), leaf('d')));
    expectProportion(root(stage(last, [...reduced, 'c'])), row([10, 30, 60], leaf(primary, 'c'), leaf('b'), leaf('d')));
  });

  it('F7-2 another discarded tab cannot reopen the old split', () => {
    const start = initial(row([30, 40, 30], leaf('a', 'b'), leaf(primary), leaf('r')), { a: 'r', b: 'r', r: primary });
    const away = stage(start, [primary]);
    const beforeSwap = stage(away, [primary, 'a', 'r']);
    expectProportion(root(beforeSwap), row([70, 30], leaf(primary, 'a'), leaf('r')));
    const expected = row([70, 30], leaf(primary, 'b'), leaf('r'));
    expectProportion(root(stage(beforeSwap, [primary, 'b', 'r'])), expected);
    const withoutA = stage(beforeSwap, [primary, 'r']);
    expectProportion(root(stage(withoutA, [primary, 'b', 'r'])), expected);
  });

  it('F8-5 returns the tiny share exactly', () => {
    const original = row([50, 600_000, 399_950], leaf('a'), leaf(primary), leaf('b'));
    const away = stage(initial(original, { a: primary }), [primary, 'b']);
    expect(root(stage(away, [primary, 'a', 'b']))).toEqual(original);
  });
});

type FixedOrder = 'ordinary' | 'unrelated split' | 'delete peer';

function fixedOrderSequence(seed: number, scenario: FixedOrder) {
  const random = randomFrom(seed);
  const sizes = [10 + random(50), 10 + random(50), 10 + random(50)];
  const upper = row(sizes, leaf(primary), leaf('a'), leaf('b'));
  const start = initial(column([70, 30], upper, leaf('q')), { a: random(2) === 0 ? primary : 'b' });
  const awayIds = [primary, 'b', 'q'];
  const away = stage(start, awayIds);
  const share = 10 + random(80);
  if (scenario === 'delete peer') {
    const deleted = applyCommand(away, { type: 'delete', panelId: 'b' }, context(awayIds));
    const paired = stage(deleted, [primary, 'q', 'a'], { panelSplits: { a: { before: primary, share: share * 10_000 } } });
    expect(groups(root(paired))).toEqual([[primary, 'a'], ['q']]);
    expect(records(paired)).toEqual([]);
    return;
  }
  const separate = scenario === 'unrelated split';
  const ids = [...awayIds, 'a', 'x', ...(separate ? ['y'] : [])];
  const spec = separate ? { panelSplits: { y: { before: 'q', share: share * 10_000 } } } : undefined;
  const current = stage(away, ids, spec);
  const fitted = root(current);
  if (fitted.type !== 'branch') throw new Error('Expected fitted rows');
  expect(fitted.children[0]).toEqual(row(sizes, leaf(primary, 'x'), leaf('a'), leaf('b')));
  expect(groups(fitted)).toEqual([[primary, 'x'], ['a'], ['b'], ...(separate ? [['y']] : []), ['q']]);
  verifyStage(current, ids);
}

function declarationSequence(seed: number) {
  const random = randomFrom(seed);
  const nested = random(2) === 0;
  const addsSibling = random(2) === 0;
  const simultaneous = random(2) === 0;
  const home = 100 + random(180);
  const returning = 100 + random(180);
  const peer = 1000 - home - returning;
  const share = 15 + random(40);
  const outside = nested ? ['outside'] : [];
  const wrap = (node: FreeNode) => nested ? column([70, 30], node, leaf('outside')) : node;
  const start = initial(wrap(row([home, returning, peer], leaf(primary), leaf('a'), leaf('b'))), { a: primary });
  const away = stage(start, [primary, 'b', ...outside]);
  const editedIds = [primary, ...(addsSibling ? ['b', 'extra'] : []), ...outside];
  const declarations = { panelSplits: { [addsSibling ? 'extra' : 'b']: { before: primary, share: share * 10_000 } } };
  const edited = simultaneous ? away : stage(away, editedIds, declarations);
  const current = stage(edited, [...editedIds, 'a'], declarations);
  const aRestores = simultaneous && addsSibling;
  const receiver = aRestores ? home : home + returning;
  const taken = Number((BigInt(receiver) * BigInt(share) + 50n) / 100n);
  const expected = addsSibling
    ? aRestores ? row([taken, receiver - taken, returning, peer], leaf('extra'), leaf(primary), leaf('a'), leaf('b'))
      : row([taken, receiver - taken, peer], leaf('extra'), leaf(primary, 'a'), leaf('b'))
    : leaf(primary, 'a');
  expectProportion(root(current), wrap(expected));
  verifyStage(current, [...editedIds, 'a']);
}

describe('generated placement transitions with catalog declarations', () => {
  it('checks additions and removals over 80 declaration sequences', () => replay(13001, 80, declarationSequence));
  it.each(['ordinary', 'unrelated split', 'delete peer'] as const)('checks %s fixed order over 80 seeds',
    scenario => replay(14001, 80, seed => fixedOrderSequence(seed, scenario)));
});

describe('F5-2 row projections preserve placement', () => {
  it('preserves an away stack slot when measuring the surviving rows', () => {
    const away = stage(stackFixture([400, 300, 300]), [primary, 'b']);
    if (away.layout.mode !== 'stack') throw new Error('Expected stack workspace');
    const rowless = { ...away, layout: { ...away.layout, rows: away.layout.rows.map(({ node }) => ({ node })) } };
    const measured = applyCommand(rowless, { type: 'measure' }, { ...context([primary, 'b']), viewport: stackViewport });
    const back = stage(measured, stackIds);
    expect(back.layout.mode === 'stack' && back.layout.rows.flatMap(({ node }) => groups(node))).toEqual([[primary], ['a'], ['b']]);
  });

  it('preserves an away top-level column slot through a switch to stack', () => {
    const start = initial(column([40, 30, 30], leaf(primary), leaf('a'), leaf('b')), { a: primary });
    const away = stage(start, [primary, 'b']);
    const stacked = applyCommand(away, { type: 'mode', mode: 'stack' }, { ...context([primary, 'b']), viewport: stackViewport });
    const back = stage(stacked, stackIds);
    expect(back.layout.mode === 'stack' && back.layout.rows.flatMap(({ node }) => groups(node))).toEqual([[primary], ['a'], ['b']]);
  });
});

it('F5-7 a root-edge drop invalidates the old root slot', () => {
  const start = initial(row([25, 25, 50], leaf(primary), leaf('a'), leaf('b')), { a: primary });
  const away = stage(start, [primary, 'b']);
  const withTab = stage(away, [primary, 'b', 'f']);
  const rendererRoot = row([333_300, 333_300, 333_400], leaf(primary), leaf('b'), leaf('f'));
  const dropped = applyCommand(withTab, { type: 'engineEdit', edit: {
    kind: 'structure', root: rendererRoot,
  } }, context([primary, 'b', 'f']));
  expect(root(dropped)).toEqual(rendererRoot);
  expect(groups(root(stage(dropped, [primary, 'b', 'f', 'a'])))).toEqual([[primary, 'a'], ['b'], ['f']]);
});

describe('historical integer read and restore witnesses', () => {
  const modes = ['fit', 'stack'] as const;
  function singleRow(mode: (typeof modes)[number], sizes: number[], ...panels: string[]): WorkspaceState['layout'] {
    const node = { ...row(sizes, ...panels.map(panel => leaf(panel))), dir: 'row' as const };
    return mode === 'fit' ? { mode, root: node } : { mode, rows: [{ node, px: 480 }] };
  }

  it.each(modes)('C2 preserves an unrelated single-unit share in %s', mode => {
    const ids = [primary, 'b', 'u'];
    const ctx = context(ids);
    const root = row([1_000_000, 1], leaf(primary, 'b'), leaf('u'));
    const stored = { version: 2, preset: 'base', layout: mode === 'fit' ? { mode, root } : { mode, rows: [{ node: root, px: 480 }] } };
    const original = readWorkspace(stored, ctx.spec, ctx);
    const moved = applyCommand(original, { type: 'move', panelId: 'b', target: { panelId: primary, position: 'right' } }, ctx);
    expect(moved.layout).toEqual(singleRow(mode, [500_000, 500_000, 1], primary, 'b', 'u'));
    const away = stage(moved, [primary, 'u']);
    expect(away.layout).toEqual(singleRow(mode, [1_000_000, 1], primary, 'u'));
    expect(stage(away, ids).layout).toEqual(moved.layout);
  });

  it.each(modes)('R3-1 returns the single-unit share after a recipient resize in %s', mode => {
    const ids = [primary, 'd', 'z'];
    const ctx = context(ids);
    const stored = { version: 2, preset: 'base', layout: singleRow(mode, [400_000, 1, 600_000], primary, 'd', 'z') };
    const original = { ...readWorkspace(stored, ctx.spec, ctx), memory: { marked: ['d'], receivers: { d: [primary] } } };
    const layout = (sizes: number[], ...panels: string[]) => singleRow(mode, sizes, ...panels);
    expect(original.layout).toEqual(layout([400_000, 1, 600_000], primary, 'd', 'z'));
    const away = stage(original, [primary, 'z']);
    expect(away.layout).toEqual(layout([400_001, 600_000], primary, 'z'));
    const resized = { ...away, layout: layout([50, 999_950], primary, 'z') };
    expect(stage(resized, ids).layout).toEqual(layout([49, 1, 999_950], primary, 'd', 'z'));
  });

  it('F5-1/F6-2 preserves a sibling resize and repays the original exact third', () => {
    const start = initial(row([50, 50], column([1, 1, 1], leaf(primary), leaf('a'), leaf('b')),
      column([50, 50], leaf('c'), leaf('d'))), { a: primary });
    const visible = [primary, 'b', 'c', 'd'];
    const away = stage(start, visible);
    const reported = row([50, 50], column([66_750, 33_250], leaf(primary), leaf('b')),
      column([65, 35], leaf('c'), leaf('d')));
    const resized = applyCommand(away, { type: 'engineEdit', edit: { kind: 'structure', root: reported } }, context(visible));
    const back = stage(resized, [primary, 'a', 'b', 'c', 'd']);
    expectProportion(root(back), row([50, 50], column([100_251, 99_999, 99_750], leaf(primary), leaf('a'), leaf('b')),
      column([65, 35], leaf('c'), leaf('d'))));
  });

  it('preserves the ancestor sash report and the unchecked viewport-only read', () => {
    const start = initial(column([50, 50], row([30, 30, 40], leaf(primary), leaf('a'), leaf('b')), leaf('c')), { a: primary });
    const visible = [primary, 'b', 'c'];
    const away = stage(start, visible);
    expect(root(stage(away, [primary, 'a', 'b', 'c']))).toEqual(root(start));
    const reported = column([403, 217], row([445, 296], leaf(primary), leaf('b')), leaf('c'));
    const resized = applyCommand(away, { type: 'engineEdit', edit: { kind: 'structure', root: reported } }, context(visible));
    expectProportion(root(stage(resized, [primary, 'a', 'b', 'c'])),
      column([403, 217], row([223, 222, 296], leaf(primary), leaf('a'), leaf('b')), leaf('c')));
  });

  it.each([
    { sizes: [0.005, 0.005, 99.99], exact: [50, 50, 999_900] },
    { sizes: [0.00390625, 0.0078125, 99.98828125], exact: [39, 78, 999_883] },
  ])('F9-4 returns exact stored sub-percent shares from $sizes', ({ exact }) => {
    const ids = [primary, 'a', 'b'];
    const ctx = context(ids);
    const stored = { version: 2, preset: 'base', layout: { mode: 'fit', root: row(exact, leaf(primary), leaf('a'), leaf('b')) } };
    const original = { ...readWorkspace(stored, ctx.spec, ctx), memory: { marked: ['a'], receivers: { a: [primary] } } };
    expect(root(original)).toEqual(row(exact, leaf(primary), leaf('a'), leaf('b')));
    const away = stage(original, [primary, 'b']);
    expect(root(stage(away, ids))).toEqual(root(original));
  });

  it('F9-2 reads a v2 tree with no placement memory', () => {
    const ctx = context([primary, 'b']);
    const original = readWorkspace({ version: 2, preset: 'base', layout: { mode: 'fit', root: row([600_000, 400_000], leaf(primary), leaf('b')) } }, ctx.spec, ctx);
    expect(root(original)).toEqual(row([600_000, 400_000], leaf(primary), leaf('b')));
    expect(original.memory).toBeUndefined();
  });

  it.each(['split-before', 'below', 'shared row'] as const)('F8-2 superseded %s is restored as a tab', declaration => {
    const marks = { a: primary, b: primary };
    const base = declaration === 'split-before' ? initial(row([30, 30, 40], leaf(primary), leaf('a'), leaf('b')), marks)
      : { ...stackFixture([300, 300, 400]), memory: initial(leaf(primary), marks).memory };
    const away = stage(stage(base, [primary, 'b']), [primary]);
    const declarations = declaration === 'below' ? { below: ['a'] }
      : declaration === 'shared row' ? { sharedRows: [{ id: 'a-row', panels: ['a'] }] }
      : { panelSplits: { a: { before: primary, share: 250_000 } } };
    const returned = stage(away, stackIds, declarations);
    const returnedGroups = returned.layout.mode === 'fit' ? groups(returned.layout.root)
      : returned.layout.rows.flatMap(({ node }) => groups(node));
    expect(returnedGroups).toEqual([[primary, 'a'], ['b']]);
  });
});

it('replaces one cap entry and admits a new branch record over seeds 9001–9080', () => {
  replay(9001, 80, seed => {
    const a = [20 + seed % 30, 15 + seed % 25, 15 + (seed >> 3) % 25];
    const b = [30 + seed % 30, 20 + (seed >> 4) % 30];
    const anchors = Array.from({ length: cap - 1 }, (_, index) => `u${index}`);
    const items = anchors.map((_, index) => `item-${index}`);
    const strip = row(anchors.map(() => 1), ...anchors.map((id, index) => column([1, 1], leaf(id), leaf(items[index]!))));
    const original = initial(column([40, 40, 20], row(a, leaf(primary), leaf('a1'), leaf('a2')),
      row(b, leaf('b0'), leaf('b1')), strip), {
      a1: primary, a2: primary, b1: 'b0', ...Object.fromEntries(items.map((id, index) => [id, anchors[index]!])),
    });
    const capPrefix = stage(original, [primary, 'a1', 'a2', 'b0', 'b1', ...anchors]);
    const full = stage(capPrefix, [primary, 'a2', 'b0', 'b1', ...anchors]);
    expect(records(full)).toEqual([...items, 'a1']);
    const next = stage(full, [primary, 'b0', ...anchors]);
    expect(records(next)).toEqual([...items.slice(1), 'a2', 'b1']);
    expect(next.memory?.departures?.slice(0, cap - 2)).toEqual(full.memory?.departures?.slice(1, cap - 1));
    const returned = stage(next, [primary, 'a1', 'a2', 'b0', 'b1', ...anchors, items[0]!]);
    expectProportion(root(returned), column([40, 40, 20], row([a[0]! + a[1]!, a[2]!], leaf(primary, 'a1', items[0]!), leaf('a2')),
      row(b, leaf('b0'), leaf('b1')), row(anchors.map(() => 1), ...anchors.map(id => leaf(id)))));
  });
});

it.each(['missing', 'explicit'] as const)('F9-2 uses the whole live root, position=%s', position => {
  const available = [primary, 'x'];
  const initialState = initial(row([60, 40], leaf(primary), leaf('a')), { a: primary });
  const away = stage(initialState, [primary]);
  const record = away.memory?.departures?.[0];
  expect(record?.slot.path).toEqual([]);
  const declarations = { panelSplits: { x: { before: primary, share: 250_000 } } };
  const known = [...available, 'a'];
  if (position === 'missing') {
    const { path: _path, ...slot } = record!.slot;
    const ctx = context(known, declarations);
    const invalid = { ...away, memory: { ...away.memory, departures: [{ panelId: 'a', slot }] } };
    expect(groups(root(readWorkspace(invalid, ctx.spec, ctx)))).toEqual([['x'], [primary, 'a']]);
    return;
  }
  const edited = stage(away, available, declarations);
  const stale = { ...edited, memory: { ...edited.memory, departures: [record!] } };
  expect(groups(root(stage(stale, known, declarations)))).toEqual([['x'], [primary, 'a']]);
});

it('F5-2 measuring and activating cannot recover a branch flattened into its ancestor', () => {
  const ids = ['top', 'wrap', primary, 'a', 'b'];
  const split = row([50, 50], leaf('wrap'), column([75, 10, 15], leaf(primary), leaf('a'), leaf('b')));
  const start = { ...stackFixture([400, 400], [leaf('top'), split]), memory: { marked: ['a'], receivers: { a: [primary] } } };
  const first = stage(start, ids.filter(id => id !== 'a'));
  const reduced = ['top', primary, 'b'];
  const away = stage(first, reduced);
  const ctx = { ...context(reduced), viewport: stackViewport };
  const measured = applyCommand(away, { type: 'measure' }, ctx);
  const settled = applyCommand(measured, { type: 'activate', panelId: 'top' }, ctx);
  const back = stage(settled, ['top', primary, 'a', 'b']);
  expect(back.layout.mode === 'stack' && back.layout.rows.flatMap(({ node }) => groups(node))).toEqual([['top'], [primary, 'a'], ['b']]);
});

it.each(['return', 'delete', 'preset', 'reset'] as const)('consumes a superseded fallback on %s', action => {
  const start = initial(column([30, 30, 40], leaf(primary), leaf('a'), leaf('b')), { a: primary, b: primary });
  const away = stage(stage(start, [primary, 'b']), [primary]);
  expect(records(away)).toEqual(['b']);
  const declarations = { below: ['a'] };
  if (action === 'return') {
    const returned = stage(away, [primary, 'a'], declarations);
    expect(groups(root(returned))).toEqual([[primary, 'a']]);
    expect(returned.memory?.receivers?.a).toBeUndefined();
    expect(records(returned)).toEqual([]);
    return;
  }
  const command: Command = action === 'delete' ? { type: action, panelId: 'a' }
    : action === 'preset' ? { type: action, id: 'base' } : { type: action };
  const cleared = applyCommand(away, command, context([primary]));
  expect(cleared.memory?.marked ?? []).not.toContain('a');
  expect(groups(root(stage(cleared, [primary, 'a'], declarations, action === 'preset' ? { resumedDefault: true } : undefined)))).toEqual([[primary], ['a']]);
});

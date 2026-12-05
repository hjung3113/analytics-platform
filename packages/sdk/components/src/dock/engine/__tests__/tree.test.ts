import fc from 'fast-check';
import { expect, it } from 'vitest';
import { insert, removePanels, activate, resizeLayout } from '../edit';
import { normalizeTree } from '../normalize';
import { groups, isValidTree, locate, nodeAt, panelOrder, type FreeBranch, type FreeNode, type Layout } from '../tree';

const group = (id: string) => ({ type: 'group' as const, panels: [id], active: id });
const row = (sizes: number[], ...children: FreeNode[]) => ({ type: 'branch' as const, dir: 'row' as const, sizes, children });
const fit = (root: FreeNode): Layout => ({ mode: 'fit', root });
const a = group('a');
const b = group('b');
const c = group('c');
const allowed = new Set(['a', 'b', 'c', 'd']);
const cap = 2 ** 26;
const propertyTimeoutMs = 30_000;
const settings = {
  seed: Number(process.env.FC_SEED ?? 3548),
  numRuns: Number(process.env.FC_NUM_RUNS ?? 1000),
};

const rawGroup = fc.record({
  type: fc.constant('group'),
  panels: fc.array(fc.oneof(fc.integer(), fc.constantFrom('a', 'b', 'c', 'd', 'other')), { maxLength: 8 }),
  active: fc.constantFrom('a', 'b', 'c', 'd', 'other'),
});
const rawTree = (depth: number): fc.Arbitrary<unknown> => {
  if (depth === 0) return rawGroup;
  return fc.oneof(
    rawGroup,
    fc.record({
      type: fc.constant('branch'),
      dir: fc.constantFrom('row', 'column', 'invalid'),
      sizes: fc.array(fc.integer({ min: -1, max: cap }), { maxLength: 8 }),
      children: fc.array(rawTree(depth - 1), { maxLength: 8 }),
    }),
  );
};

function checkTree(node: FreeNode, seen = new Set<string>()) {
  if (node.type === 'group') {
    expect(node.panels).toContain(node.active);
    for (const id of node.panels) {
      expect(allowed.has(id)).toBe(true);
      expect(seen.has(id)).toBe(false);
      seen.add(id);
    }
    return;
  }
  expect(node.children.length).toBeGreaterThanOrEqual(2);
  expect(node.sizes).toHaveLength(node.children.length);
  expect(node.sizes.reduce((total, size) => total + BigInt(size), 0n)).toBeLessThanOrEqual(BigInt(cap));
  for (const size of node.sizes) expect(size).toBeGreaterThanOrEqual(1);
  for (const child of node.children) {
    if (child.type === 'branch') expect(child.dir).not.toBe(node.dir);
    checkTree(child, seen);
  }
}

it('repairs arbitrary input to a valid, byte-stable tree', () => {
  fc.assert(fc.property(rawTree(5), (input) => {
    const result = normalizeTree(input, allowed);
    if (result) checkTree(result);
    expect(JSON.stringify(normalizeTree(result, allowed))).toBe(JSON.stringify(result));
  }), settings);
}, propertyTimeoutMs);

it('preserves valid branch identity and integer weights', () => {
  fc.assert(fc.property(fc.integer({ min: 1, max: cap - 1 }), (size) => {
    const root = row([size, cap - size], a, b);
    expect(isValidTree(root, allowed)).toBe(true);
    expect(normalizeTree(root, allowed)).toBe(root);
  }), settings);
});

it('finds panel paths and visits groups in tree order', () => {
  const column = { ...row([1, 2], b, c), dir: 'column' as const };
  const root = row([3, 4], a, column);
  expect(locate(root, 'c')).toEqual({ group: c, path: [1, 1] });
  expect(locate(root, 'missing')).toBeUndefined();
  expect(groups(root)).toEqual([a, b, c]);
  expect(panelOrder(root)).toEqual(['a', 'b', 'c']);
});

it('keeps the other shares and captures the departing share by exact fraction', () => {
  fc.assert(fc.property(fc.tuple(...Array.from({ length: 3 }, () => fc.integer({ min: 1, max: 1000 }))), (sizes) => {
    const branch = row(sizes, a, b, c);
    const result = removePanels(fit(branch), new Set(['b']));
    const [left, middle, right] = sizes;
    expect(result.layout).toEqual(fit(row([left!, right!], a, c)));
    expect(result.slots[0]).toMatchObject({
      index: 1,
      share: { w: middle, of: left! + middle! + right! },
    });
    expect(result.rebased).toBe(false);
  }), settings);
});

it('credits only the designated survivor', () => {
  const result = removePanels(fit(row([5, 3, 7], a, b, c)), new Set(['b']), () => 2);
  expect(result.layout).toEqual(fit(row([5, 10], a, c)));
  expect(result.slots[0]).toMatchObject({ recipient: 'c' });
});

it('flattens in place after a collapse and records the resulting weights', () => {
  const column = { ...row([500_000, 500_000], b, row([500_000, 500_000], c, group('d'))), dir: 'column' as const };
  const result = removePanels(fit(row([500_000, 500_000], a, column)), new Set(['b']));
  expect(result.layout).toEqual(fit(row([1_000_000, 500_000, 500_000], a, c, group('d'))));
  expect(result.slots[0]).toMatchObject({
    flatten: { k: 2, before: [500_000, 500_000, 500_000, 500_000] },
    after: [1_000_000, 500_000, 500_000],
  });
});

it('keeps a surviving stack row by reference when removing or inserting elsewhere', () => {
  const fixed = { node: a, px: 350 };
  const layout: Layout = { mode: 'stack', rows: [fixed, { node: b, px: 700 }] };
  const removed = removePanels(layout, new Set(['b']));
  expect(removed.slots[0]?.share).toEqual({ px: 700 });
  expect(removed.layout).toEqual({ mode: 'stack', rows: [fixed] });
  const result = insert(removed.layout!, b, { below: 1, px: 700 }, { ofBranch: 500_000 });
  expect(result.layout).toEqual(layout);
  expect(result.layout.mode === 'stack' && result.layout.rows[0]).toBe(fixed);
});

it('splits a target without touching another sibling and refines a one-unit target', () => {
  const result = insert(fit(row([1, 4], a, b)), c, { panelId: 'a', position: 'right' }, { ofTarget: 500_000 });
  expect(result.layout).toEqual(fit(row([1, 1, 8], a, c, b)));
  expect(result.rebased).toBe(false);
});

it('keeps the rounded whole-branch share and surviving weights', () => {
  const result = insert(fit(row([2, 7], a, b)), c, { root: 'right' }, { ofBranch: 400_000 });
  expect(result.layout).toEqual(fit(row([2, 7, 6], a, b, c)));
});

const variedWeights = fc.array(fc.integer({ min: 2, max: 100_000 }), { minLength: 3, maxLength: 8 });

it('K3 keeps the weights of untouched branches across removal, insertion, move and resize', () => {
  fc.assert(fc.property(variedWeights, fc.array(variedWeights, { maxLength: 4 }), fc.nat(),
    (sizes, frames, choice) => {
      const index = choice % sizes.length;
      const id = `panel-${index}`;
      const edited: FreeBranch = row(sizes, ...sizes.map((_, at) => group(`panel-${at}`)));
      const offPath: FreeBranch[] = [];
      const path: number[] = [];
      let root: FreeBranch = edited;
      for (const [depth, weights] of frames.entries()) {
        const position = (choice + depth) % weights.length;
        const nodes = weights.map((_, at) => {
          if (at === position) return root;
          const sibling = { ...row([depth + 1, at + 1], group(`a-${depth}-${at}`), group(`b-${depth}-${at}`)), dir: root.dir };
          offPath.push(sibling);
          return sibling;
        });
        root = { type: 'branch', dir: root.dir === 'row' ? 'column' : 'row', sizes: weights, children: nodes };
        path.unshift(position);
      }
      const before = fit(root);
      const removed = removePanels(before, new Set([id]));
      const target = `panel-${(index + 1) % sizes.length}`;
      const targetPosition = { panelId: target, position: 'center' as const };
      const inserted = insert(before, group('new'), targetPosition, { ofTarget: 500_000 });
      const moved = insert(removed.layout!, group(id), targetPosition, { ofTarget: 500_000 });
      const resized = resizeLayout(before, path, sizes.map((_, at) => 10 + ((at + choice) % 101)));
      for (const result of [removed, inserted, moved, resized]) {
        if (result.layout?.mode !== 'fit') throw new Error('Expected the fitted branch to survive');
        const next = result.layout.root;
        for (let depth = 0; depth < path.length; depth++) {
          const ancestor = nodeAt(next, path.slice(0, depth)) as FreeBranch;
          expect(ancestor.sizes).toBe((nodeAt(root, path.slice(0, depth)) as FreeBranch).sizes);
        }
        for (const sibling of offPath) {
          const located = locate(next, (sibling.children[0] as typeof a).active);
          expect(nodeAt(next, located!.path.slice(0, -1))).toBe(sibling);
        }
      }
      const weightsAfterRemoval = sizes.filter((_, at) => at !== index);
      const editedWeights = (result: Layout) => (nodeAt(result.mode === 'fit' ? result.root : root, path) as FreeBranch).sizes;
      expect(editedWeights(removed.layout!)).toEqual(weightsAfterRemoval);
      expect(editedWeights(moved.layout)).toEqual(weightsAfterRemoval);
      expect(editedWeights(inserted.layout)).toBe(sizes);

      const appended = insert(fit(edited), group('new'), { root: 'right' }, { ofBranch: 250_000 });
      expect(appended.layout.mode === 'fit' && (appended.layout.root as FreeBranch).sizes.slice(0, sizes.length)).toEqual(sizes);
    }), settings);
}, propertyTimeoutMs);

it('changes active in only the selected group and chooses the next tab on departure', () => {
  const tabs = { type: 'group' as const, panels: ['a', 'c', 'd'], active: 'a' };
  const active = activate(fit(row([2, 6], tabs, b)), 'c');
  expect(active).toEqual(fit(row([2, 6], { ...tabs, active: 'c' }, b)));
  expect(removePanels(active, new Set(['c'])).layout).toEqual(fit(row([2, 6], { ...tabs, panels: ['a', 'd'], active: 'd' }, b)));
});

it('keeps branch totals under CAP through 200 edits', () => {
  fc.assert(fc.property(fc.array(fc.integer({ min: 100_000, max: 900_000 }), { minLength: 200, maxLength: 200 }), (shares) => {
    let layout = fit(row([1, 1], a, b));
    let rebases = 0;
    for (const share of shares) {
      const added = insert(layout, c, { root: 'right' }, { ofBranch: share });
      if (added.rebased) rebases += 1;
      expect(added.layout.mode === 'fit' && isValidTree(added.layout.root, allowed)).toBe(true);
      layout = removePanels(added.layout, new Set(['b']), () => 2).layout!;
      const next = insert(layout, b, { panelId: 'c', position: 'right' }, { ofTarget: share });
      layout = removePanels(next.layout, new Set(['c']), () => 2).layout!;
    }
    expect(rebases).toBeGreaterThan(0);
  }), { ...settings, numRuns: 20 });
});

it('keeps a vertical split of an inner stack group inside its own row', () => {
  const layout: Layout = { mode: 'stack', rows: [{ node: row([2, 3], a, b), px: 480 }] };
  const result = insert(layout, c, { panelId: 'b', position: 'bottom' }, { ofTarget: 400_000 });
  const inner: FreeNode = { type: 'branch', dir: 'column', sizes: [600_000, 400_000], children: [b, c] };
  expect(result.layout).toEqual({ mode: 'stack', rows: [{ node: row([2, 3], a, inner), px: 480 }] });
});

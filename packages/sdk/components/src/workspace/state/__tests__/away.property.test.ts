import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { panelOrder, type FreeBranch, type FreeGroup, type FreeNode, type Layout } from '../../../dock/engine/tree';
import { sameGeometry } from '../placement';
import { openWorkspace, readWorkspace } from '../read';
import { reconcileStage } from '../stage';
import type { Ctx, PlacementMemory, WorkspaceSpec, WorkspaceState } from '../types';

function sameLayoutGeometry(left: Layout, right: Layout): boolean {
  if (left.mode !== right.mode) return false;
  if (left.mode === 'fit' && right.mode === 'fit') return sameGeometry(left.root, right.root);
  if (left.mode !== 'stack' || right.mode !== 'stack') return false;
  return left.rows.length === right.rows.length
    && left.rows.every((row, index) => {
      const peer = right.rows[index];
      return peer !== undefined && row.px === peer.px && sameGeometry(row.node, peer.node);
    });
}

const group = (...panels: string[]): FreeGroup => ({ type: 'group', panels, active: panels[0]! });
const branch = (dir: FreeBranch['dir'], sizes: number[], ...children: FreeNode[]): FreeBranch =>
  ({ type: 'branch', dir, sizes, children });
const row = (sizes: number[], ...children: FreeNode[]) => branch('row', sizes, ...children);
const fit = (root: FreeNode): Layout => ({ mode: 'fit', root });

function makeCtx(panelIds: string[], awayIds?: string[]): Ctx {
  const spec: WorkspaceSpec = {
    panelIds,
    awayIds: awayIds ? new Set(awayIds) : undefined,
    primaryId: 'a',
    initialPreset: 'step',
    presets: [{ id: 'step', layout: group('a') }],
  };
  return { spec, viewport: null };
}

function layoutIds(layout: Layout): string[] {
  return layout.mode === 'fit' ? panelOrder(layout.root) : layout.rows.flatMap(r => panelOrder(r.node));
}

function roundTrip(state: WorkspaceState): WorkspaceState {
  return JSON.parse(JSON.stringify(state)) as WorkspaceState;
}

describe('away panels: exact replay in any return order (#4443 C5, C6)', () => {
  it.each([
    ['uncredited first (c then b)', ['c', 'b'] as const],
    ['credited first (b then c)', ['b', 'c'] as const],
  ])('T10 (C5): credited + uncredited columns restore exact widths across reload (%s)', (_label, order) => {
    const [first, second] = order;
    const original = fit(row([150_000, 250_000, 300_000, 300_000], group('a'), group('b'), group('c'), group('d')));
    const memory: PlacementMemory = { marked: ['b'], receivers: { b: ['a'] } };
    const saved: WorkspaceState = { version: 2, preset: 'step', layout: original, memory };

    const awayCtx = makeCtx(['a', 'd'], ['b', 'c']);
    const afterLeave = roundTrip(readWorkspace(saved, awayCtx.spec, awayCtx));
    expect(afterLeave.layout).toEqual(fit(row([400_000, 300_000], group('a'), group('d'))));

    const afterFirst = roundTrip(openWorkspace(afterLeave, makeCtx(['a', 'd', first], [second])).state);
    const afterBoth = openWorkspace(afterFirst, makeCtx(['a', 'b', 'c', 'd'])).state;
    expect(afterBoth.layout).toEqual(original);
  });

  it.each([
    ['b then c', ['b', 'c'] as const],
    ['c then b', ['c', 'b'] as const],
  ])('T11a (C6): whole departing split [a | b,c | d] restores both tabs in that split (%s)', (_label, order) => {
    const [first, second] = order;
    const original = fit(row([250_000, 500_000, 250_000], group('a'), group('b', 'c'), group('d')));
    const saved: WorkspaceState = { version: 2, preset: 'step', layout: original };

    const awayCtx = makeCtx(['a', 'd'], ['b', 'c']);
    const afterLeave = roundTrip(readWorkspace(saved, awayCtx.spec, awayCtx));
    expect(afterLeave.layout).toEqual(fit(row([250_000, 250_000], group('a'), group('d'))));

    const afterFirst = roundTrip(openWorkspace(afterLeave, makeCtx(['a', 'd', first], [second])).state);
    const afterBoth = openWorkspace(afterFirst, makeCtx(['a', 'b', 'c', 'd'])).state;
    expect(sameLayoutGeometry(afterBoth.layout, original)).toBe(true);
    // When `b` returns first it becomes the active tab of the restored split; when `c` returns first `insertAtSlot` preserves `c` as active (Slot v2 stores no prior active tab).
    expect(afterBoth.layout).toEqual(fit(row(
      [250_000, 500_000, 250_000],
      group('a'),
      { type: 'group', panels: ['b', 'c'], active: first },
      group('d'),
    )));
  });

  it('T11a (C6): whole departing split [a | b,c | d] returning together restores [a | b,c | d]', () => {
    const original = fit(row([250_000, 500_000, 250_000], group('a'), group('b', 'c'), group('d')));
    const saved: WorkspaceState = { version: 2, preset: 'step', layout: original };
    const awayCtx = makeCtx(['a', 'd'], ['b', 'c']);
    const afterLeave = roundTrip(readWorkspace(saved, awayCtx.spec, awayCtx));
    const afterBoth = reconcileStage(afterLeave, makeCtx(['a', 'b', 'c', 'd']));
    expect(sameLayoutGeometry(afterBoth.layout, original)).toBe(true);
    expect(afterBoth.layout).toEqual(fit(row(
      [250_000, 500_000, 250_000],
      group('a'),
      { type: 'group', panels: ['b', 'c'], active: 'c' },
      group('d'),
    )));
  });

  it.each([
    ['c then b', ['c', 'b'] as const],
    ['b then c', ['b', 'c'] as const],
  ])('T11b (C6): adjacent away Stack rows [a, b, c, d] restore in exact original order (%s)', (_label, order) => {
    const [first, second] = order;
    const original: Layout = {
      mode: 'stack',
      rows: [
        { node: group('a'), px: 300 },
        { node: group('b'), px: 420 },
        { node: group('c'), px: 510 },
        { node: group('d'), px: 280 },
      ],
    };
    const saved: WorkspaceState = { version: 2, preset: 'step', layout: original };

    const awayCtx = makeCtx(['a', 'd'], ['b', 'c']);
    const afterLeave = roundTrip(readWorkspace(saved, awayCtx.spec, awayCtx));
    expect(afterLeave.layout).toEqual({
      mode: 'stack',
      rows: [{ node: group('a'), px: 300 }, { node: group('d'), px: 280 }],
    });

    const afterFirst = roundTrip(reconcileStage(afterLeave, makeCtx(['a', 'd', first], [second])));
    const afterBoth = reconcileStage(afterFirst, makeCtx(['a', 'b', 'c', 'd']));
    expect(afterBoth.layout).toEqual(original);
  });

  it('property: returning 2+ away panels in any order with JSON round trips restores exact Fit or Stack layout', () => {
    const fitCase = fc.record({
      mode: fc.constant('fit' as const),
      // Build 3-5 columns with positive weights summing <= 1_000_000; optionally pair tabs in a column.
      weights: fc.array(fc.integer({ min: 50_000, max: 200_000 }), { minLength: 3, maxLength: 5 }),
      pairedCol: fc.integer({ min: 1, max: 4 }),
      creditPick: fc.boolean(),
      awaySeed: fc.integer({ min: 1, max: 1000 }),
      returnSeed: fc.integer({ min: 1, max: 1000 }),
    });
    const stackCase = fc.record({
      mode: fc.constant('stack' as const),
      heights: fc.array(fc.integer({ min: 250, max: 600 }), { minLength: 3, maxLength: 5 }),
      awaySeed: fc.integer({ min: 1, max: 1000 }),
      returnSeed: fc.integer({ min: 1, max: 1000 }),
    });

    const pickSubset = (items: string[], seed: number, min: number, max: number): string[] => {
      const copy = [...items];
      let s = seed;
      const picked: string[] = [];
      const count = Math.min(max, Math.max(min, (s % (max - min + 1)) + min));
      while (picked.length < count && copy.length > 0) {
        s = (s * 1103515245 + 12345) & 0x7fffffff;
        const idx = s % copy.length;
        picked.push(copy.splice(idx, 1)[0]!);
      }
      return picked;
    };

    fc.assert(
      fc.property(fc.oneof(fitCase, stackCase), (specCase) => {
        let original: Layout;
        let memory: PlacementMemory | undefined;
        const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
        if (specCase.mode === 'fit') {
          let cursor = 0;
          const cols: FreeNode[] = [];
          const pairIndex = specCase.pairedCol % specCase.weights.length;
          for (let i = 0; i < specCase.weights.length; i++) {
            const first = ids[cursor++]!;
            if (i === pairIndex && i !== 0 && cursor < ids.length) {
              cols.push(group(first, ids[cursor++]!));
            } else {
              cols.push(group(first));
            }
          }
          original = fit(row(specCase.weights, ...cols));
          const allIds = layoutIds(original);
          const removable = allIds.filter(id => id !== 'a');
          if (removable.length < 2) return;
          const away = pickSubset(removable, specCase.awaySeed, 2, Math.min(3, removable.length));
          const survivors = allIds.filter(id => !away.includes(id));
          if (specCase.creditPick) {
            memory = { marked: [away[0]!], receivers: { [away[0]!]: [survivors[0]!] } };
          }
          const saved: WorkspaceState = { version: 2, preset: 'step', layout: original, ...(memory ? { memory } : {}) };
          const awayCtx = makeCtx(survivors, away);
          let cur = roundTrip(readWorkspace(saved, awayCtx.spec, awayCtx));
          const order = pickSubset(away, specCase.returnSeed, away.length, away.length);
          const present = new Set(survivors);
          for (const id of order) {
            present.add(id);
            const stillAway = away.filter(x => !present.has(x));
            cur = roundTrip(reconcileStage(cur, makeCtx([...present], stillAway.length ? stillAway : undefined)));
          }
          expect(sameLayoutGeometry(cur.layout, original)).toBe(true);
        } else {
          const rows = specCase.heights.map((px, i) => ({ node: group(ids[i]!), px }));
          original = { mode: 'stack', rows };
          const allIds = layoutIds(original);
          const removable = allIds.filter(id => id !== 'a');
          const away = pickSubset(removable, specCase.awaySeed, 2, Math.min(3, removable.length));
          const survivors = allIds.filter(id => !away.includes(id));
          const saved: WorkspaceState = { version: 2, preset: 'step', layout: original };
          const awayCtx = makeCtx(survivors, away);
          let cur = roundTrip(readWorkspace(saved, awayCtx.spec, awayCtx));
          const order = pickSubset(away, specCase.returnSeed, away.length, away.length);
          const present = new Set(survivors);
          for (const id of order) {
            present.add(id);
            const stillAway = away.filter(x => !present.has(x));
            cur = roundTrip(reconcileStage(cur, makeCtx([...present], stillAway.length ? stillAway : undefined)));
          }
          expect(cur.layout).toEqual(original);
        }
      }),
      { numRuns: 100 },
    );
  });
});

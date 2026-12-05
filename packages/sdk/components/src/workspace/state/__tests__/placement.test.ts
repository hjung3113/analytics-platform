import fc from 'fast-check';
import { expect, it } from 'vitest';
import { removePanels } from '../../../dock/engine/edit';
import type { FreeBranch, FreeGroup, FreeNode, Layout } from '../../../dock/engine/tree';
import { captureDepartures, restorePlacement } from '../placement';

const group = (id: string): FreeGroup => ({ type: 'group', panels: [id], active: id });
const branch = (dir: FreeBranch['dir'], sizes: number[], ...children: FreeNode[]): FreeBranch =>
  ({ type: 'branch', dir, sizes, children });
const row = (sizes: number[], ...children: FreeNode[]) => branch('row', sizes, ...children);
const fit = (root: FreeNode): Layout => ({ mode: 'fit', root });
const settings = {
  seed: Number(process.env.FC_SEED ?? 3548),
  numRuns: Number(process.env.FC_NUM_RUNS ?? 1000),
};

it('restores the exact pre-flatten branch on six round trips (B2)', () => {
  const unit = 500_000;
  const before = fit(row([unit, unit], group('a'),
    branch('column', [unit, unit], group('b'), row([unit, unit], group('c'), group('d')))));
  let layout = before;
  for (let i = 0; i < 6; i++) {
    const away = removePanels(layout, new Set(['b']));
    const records = captureDepartures(away, [], ['b']);
    layout = restorePlacement(away.layout!, records[0]!)!.layout;
    expect(layout).toEqual(before);
  }
});

it('preserves edits to the flattened recipient and refuses a structural change', () => {
  const before = fit(row([10, 20], group('a'), branch('column', [1, 3], group('b'), row([3, 5], group('c'), group('d')))));
  const away = removePanels(before, new Set(['b']), () => 1);
  const records = captureDepartures(away, [], ['b']);
  const resized = fit(row([10, 9, 15], group('a'), group('c'), group('d')));
  const restored = restorePlacement(resized, records[0]!)!;
  expect(restored.layout).toEqual(fit(row([10, 24], group('a'), branch('column', [6, 18], group('b'), row([9, 15], group('c'), group('d'))))));
  expect(restorePlacement(fit(row([10, 9, 15], group('a'), group('d'), group('c'))), records[0]!)).toBeUndefined();
});

it('chooses the last departure when tabs leave the branch together and keeps the live active tab', () => {
  const before = fit({ type: 'group', panels: ['a', 'b', 'c', 'd'], active: 'c' });
  const away = removePanels(before, new Set(['b', 'c']));
  const records = captureDepartures(away, [], ['b', 'c']);
  expect(records.map(({ panelId }) => panelId)).toEqual(['c']);
  expect(restorePlacement(away.layout!, records[0]!)!.layout).toEqual(fit({ type: 'group', panels: ['a', 'c', 'd'], active: 'd' }));
});

it('replaces an older departure from the same branch even when it no longer matches', () => {
  const before = fit(row([5, 10, 15, 20], group('a'), group('b'), group('c'), group('d')));
  const first = removePanels(before, new Set(['b']));
  const saved = captureDepartures(first, [], ['b', 'c']);
  const second = removePanels(first.layout!, new Set(['c']));
  const records = captureDepartures(second, saved, ['b', 'c']);
  expect(records.map(({ panelId }) => panelId)).toEqual(['c']);
  expect(restorePlacement(second.layout!, records[0]!)!.layout).toEqual(first.layout);
});

it('keeps exact integer rows and writes back a returned row at its original index', () => {
  const a = { node: group('a'), px: 350 };
  const b = { node: group('b'), px: 700 };
  const before: Layout = { mode: 'stack', rows: [a, b] };
  const away = removePanels(before, new Set(['b']));
  const records = captureDepartures(away, [], ['b']);
  const resized: Layout = { mode: 'stack', rows: [{ ...a, px: 500 }] };
  const restored = restorePlacement(resized, records[0]!)!.layout;
  expect(restored).toEqual({ mode: 'stack', rows: [{ ...a, px: 500 }, b] });
  expect(restored.mode === 'stack' && restored.rows[0]).toBe(resized.mode === 'stack' && resized.rows[0]);
});

it('finds the smallest refinance factor for a credited shortfall (M1)', () => {
  const weight = fc.integer({ min: 2, max: 100 });
  const ratio = fc.integer({ min: 1, max: 100 });
  fc.assert(fc.property(weight, ratio, ratio, (departed, receiver, other) => {
    const total = BigInt(receiver + other);
    const original = BigInt(departed + 2);
    const expected = (k: bigint) => {
      const numerator = 2n * BigInt(departed) * k * total + original;
      const repay = numerator / (2n * original);
      return repay < 1n ? 1n : repay;
    };
    let factor = 1n;
    while (factor * total - expected(factor) < 2n) factor++;
    const restoredWeight = expected(factor);
    const fromReceiver = restoredWeight < factor * BigInt(receiver) ? restoredWeight : factor * BigInt(receiver) - 1n;
    const keptReceiver = factor * BigInt(receiver) - fromReceiver;
    const keptOther = factor * BigInt(other) - (restoredWeight - fromReceiver);
    const before = fit(row([1, departed, 1], group('a'), group('b'), group('c')));
    const away = removePanels(before, new Set(['b']), () => 0);
    const records = captureDepartures(away, [], ['b']);
    const resized = fit(row([receiver, other], group('a'), group('c')));
    const restored = restorePlacement(resized, records[0]!)!;
    expect(restored.rebased).toBe(false);
    expect(restored.layout).toEqual(fit(row([Number(keptReceiver), Number(restoredWeight), Number(keptOther)], group('a'), group('b'), group('c'))));
  }), settings);
}, 30_000);

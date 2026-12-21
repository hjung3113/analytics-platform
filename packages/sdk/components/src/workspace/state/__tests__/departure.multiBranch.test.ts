import { describe, expect, it } from 'vitest';
import type { FreeBranch, FreeGroup, FreeNode, Layout } from '../../../dock/engine/tree';
import { captureAway } from '../placement';
import { openWorkspace, readWorkspace } from '../read';
import { reconcileStage } from '../stage';
import type { Ctx, WorkspaceSpec, WorkspaceState } from '../types';

const group = (...panels: string[]): FreeGroup => ({ type: 'group', panels, active: panels[0]! });
const branch = (dir: FreeBranch['dir'], sizes: number[], ...children: FreeNode[]): FreeBranch =>
  ({ type: 'branch', dir, sizes, children });
const row = (sizes: number[], ...children: FreeNode[]) => branch('row', sizes, ...children);
const fit = (root: FreeNode): Layout => ({ mode: 'fit', root });

function makeCtx(panelIds: string[], awayIds?: string[]): Ctx {
  const spec: WorkspaceSpec = {
    panelIds,
    awayIds: awayIds ? new Set(awayIds) : undefined,
    primaryId: 'source',
    initialPreset: 'step',
    presets: [{ id: 'step', layout: row([25, 75], group('tree'), group('source')) }],
    below: ['distribution', 'equipment'],
  };
  return { spec, viewport: null };
}

describe('multiple departures on one branch (C2 part A, #4443)', () => {
  it('captures both away departures on the same surviving branch', () => {
    const before = fit(row([150_000, 350_000, 250_000, 250_000], group('tree'), group('source'), group('distribution'), group('equipment')));
    const awaySet = new Set(['distribution', 'equipment']);
    const result = captureAway(before, [], awaySet, awaySet);
    expect(result.away.map(record => record.panelId)).toEqual(['distribution', 'equipment']);
  });

  it.each([
    ['distribution first', ['distribution', 'equipment'] as const],
    ['equipment first', ['equipment', 'distribution'] as const],
  ])('restores both columns with exact order and split widths across reload (%s)', (_label, order) => {
    const [first, second] = order;
    const original = fit(row([150_000, 350_000, 250_000, 250_000], group('tree'), group('source'), group('distribution'), group('equipment')));
    const saved: WorkspaceState = { version: 2, preset: 'step', layout: original };

    // Upgrade without pins: both leave into awayIds.
    const upgraded = readWorkspace(saved, makeCtx(['tree', 'source'], ['distribution', 'equipment']).spec, makeCtx(['tree', 'source'], ['distribution', 'equipment']));
    expect(upgraded.layout).toEqual(fit(row([150_000, 350_000], group('tree'), group('source'))));
    expect(upgraded.memory?.away?.map(record => record.panelId)).toEqual(['distribution', 'equipment']);

    // Persist and reload before returning the first panel (through decoder and openWorkspace).
    const afterReload1 = JSON.parse(JSON.stringify(upgraded)) as WorkspaceState;
    const withFirst = openWorkspace(afterReload1, makeCtx(['tree', 'source', first], [second])).state;
    expect(withFirst.layout).toEqual(fit(row([150_000, 350_000, 250_000], group('tree'), group('source'), group(first))));
    expect(withFirst.memory?.away?.map(record => record.panelId)).toEqual([second]);

    // Persist and reload again before returning the second panel (through decoder and openWorkspace).
    const afterReload2 = JSON.parse(JSON.stringify(withFirst)) as WorkspaceState;
    const withBoth = openWorkspace(afterReload2, makeCtx(['tree', 'source', 'distribution', 'equipment'])).state;
    expect(withBoth.layout).toEqual(original);
    expect(withBoth.memory?.away).toBeUndefined();
  });

  it('restores both columns simultaneously with exact order and split widths', () => {
    const original = fit(row([150_000, 350_000, 200_000, 300_000], group('tree'), group('distribution'), group('source'), group('equipment')));
    const awayCtx = makeCtx(['tree', 'source'], ['distribution', 'equipment']);
    const upgraded = readWorkspace({ version: 2, preset: 'step', layout: original }, awayCtx.spec, awayCtx);
    const returned = reconcileStage(upgraded, makeCtx(['tree', 'source', 'distribution', 'equipment']));
    expect(returned.layout).toEqual(original);
  });

  it('preserves user resize between survivors while restoring both away columns with their original widths', () => {
    const original = fit(row([100_000, 300_000, 200_000, 400_000], group('tree'), group('distribution'), group('equipment'), group('source')));
    const awayCtx = makeCtx(['tree', 'source'], ['distribution', 'equipment']);
    const upgraded = readWorkspace({ version: 2, preset: 'step', layout: original }, awayCtx.spec, awayCtx);
    const resized: WorkspaceState = {
      ...upgraded,
      layout: fit(row([250_000, 250_000], group('tree'), group('source'))),
    };
    const withDist = reconcileStage(resized, makeCtx(['tree', 'source', 'distribution'], ['equipment']));
    const withBoth = reconcileStage(withDist, makeCtx(['tree', 'source', 'distribution', 'equipment']));
    expect(withBoth.layout).toEqual(fit(row([250_000, 300_000, 200_000, 250_000], group('tree'), group('distribution'), group('equipment'), group('source'))));
  });

  it('restores two away tabs departing from the same surviving group in their original order', () => {
    const original = fit(row([250_000, 750_000], group('tree'), group('source', 'distribution', 'equipment')));
    const awayCtx = makeCtx(['tree', 'source'], ['distribution', 'equipment']);
    const upgraded = readWorkspace({ version: 2, preset: 'step', layout: original }, awayCtx.spec, awayCtx);
    const withEquip = reconcileStage(upgraded, makeCtx(['tree', 'source', 'equipment'], ['distribution']));
    expect(withEquip.layout).toEqual(fit(row([250_000, 750_000], group('tree'), group('source', 'equipment'))));
    const withBoth = reconcileStage(withEquip, makeCtx(['tree', 'source', 'distribution', 'equipment']));
    expect(withBoth.layout).toEqual(original);
  });

  it('restores two away siblings when a 3-column branch collapsed to one survivor', () => {
    const original = fit(row([100_000, 300_000, 600_000], group('source'), group('distribution'), group('equipment')));
    const awayCtx = makeCtx(['source'], ['distribution', 'equipment']);
    const upgraded = readWorkspace({ version: 2, preset: 'step', layout: original }, awayCtx.spec, awayCtx);
    expect(upgraded.layout).toEqual(fit(group('source')));
    const withDist = reconcileStage(upgraded, makeCtx(['source', 'distribution'], ['equipment']));
    expect(withDist.layout).toEqual(fit(row([100_000, 300_000], group('source'), group('distribution'))));
    const withBoth = reconcileStage(withDist, makeCtx(['source', 'distribution', 'equipment']));
    expect(withBoth.layout).toEqual(original);
  });
});

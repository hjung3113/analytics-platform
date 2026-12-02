import { describe, expect, it } from 'vitest';
import { panelOrder } from '../../dock/commands';
import type { DockNode } from '../../dock/schema';
import { topLevelRows } from '../workspaceRows';
import { measureWorkspaceRows, normalizeWorkspaceState, showPanel, updateWorkspacePanels, type WorkspaceSpec, type WorkspaceState } from '../workspaceState';
import { readWorkspaceState, sameWorkspaceState, writeWorkspaceState } from '../workspaceStorage';

const primary = 'trend';
const group = (id: string): DockNode => ({ type: 'group', panels: [id], active: id });
const split = (dir: 'row' | 'column', sizes: number[], ...children: DockNode[]): DockNode => ({ type: 'branch', dir, sizes, children });
function shares(weights: number[]) {
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  return weights.map(weight => weight / total * 100);
}
const spec = (panelIds: string[], declarations?: Partial<WorkspaceSpec>): WorkspaceSpec => ({
  panelIds, primaryId: primary, initialPreset: 'base', presets: [{ id: 'base', layout: group(primary) }], ...declarations,
});
const state = (layout: DockNode, rows?: number[]): WorkspaceState => ({
  v: 1, preset: 'base', hidden: [], layout, ...(rows && { mode: 'stack', rows }),
});
const viewport = { minimum: () => 200, maximum: 800, baseline: 800, oneRow: 800 };

const readers = [
  { name: 'live', read: (input: WorkspaceState, next: WorkspaceSpec, previous = next) =>
    updateWorkspacePanels(input, next, previous.below ?? [], undefined, previous.sharedRows) },
  { name: 'stored', read: (input: WorkspaceState, next: WorkspaceSpec, previous = next) => {
    let wire = '';
    const storage = { getItem: () => wire, setItem: (_key: string, value: string) => { wire = value; } };
    writeWorkspaceState('workspace', input, storage, { sharedRows: Boolean(previous.sharedRows?.length) });
    return readWorkspaceState('workspace', next, storage)!;
  } },
  { name: 'compact', read: (input: WorkspaceState, next: WorkspaceSpec) => normalizeWorkspaceState(input, next) },
];

function expectSamePreference(before: WorkspaceState, after: WorkspaceState, context?: string) {
  expect.soft(JSON.stringify(after), context).toBe(JSON.stringify(before));
  expect.soft(sameWorkspaceState(before, after), context).toBe(true);
}

describe.each(readers)('$name repair', ({ read }) => {
  it.each(['fit', 'stack'] as const)('F11-1 keeps the exact ordinary %s split vector on repeated reads', mode => {
    const sizes = shares([1, 1, 100]);
    const layout = split('row', sizes, group(primary), group('p'), group('q'));
    const policy = spec([primary, 'p', 'q']);
    const first = read(state(layout, mode === 'stack' ? [460] : undefined), policy);
    expect.soft(first.layout).toEqual(layout);
    expectSamePreference(first, read(first, policy));
  });

  it('F11-1 keeps an intact local split when its parent is recomputed', () => {
    const local = split('row', shares([1, 1, 100]), group(primary), group('p'), group('q'));
    const input = state(split('column', [50, 30, 20], local, group('r'), group('s')));
    const first = read(input, spec([primary, 'p', 'q', 'r']));
    expect(first.layout).toEqual(split('column', [62.5, 37.5], local, group('r')));
  });

  it('F11-1 commits a fractional preferred height as whole px on the first read', () => {
    const policy = spec([primary], { preferredHeights: new Map([[primary, 349.5]]), rowPreferred: () => 349.5 });
    const first = read(state(group(primary), [250]), policy);
    expect.soft(first.rows).toEqual([350]);
    expectSamePreference(first, read(first, policy));
  });

  it.each(['fit', 'stack'] as const)('F11-1 repeats ordinary generated %s layouts byte for byte', mode => {
    const ids = [primary, 'p', 'q', 'r', 's'];
    const policy = spec(ids);
    for (let seed = 0; seed < 128; seed++) {
      const weights = [seed % 11 + 1, seed % 17 + 1, 100 - seed % 101];
      const inner = split('row', shares(weights), group(primary), group('p'), group('q'));
      const layout = split('column', shares([seed + 1, 128 - seed, 23]), inner, group('r'), group('s'));
      const input = state(layout, mode === 'stack' ? [460, 310, 240] : undefined);
      const first = read(input, policy);
      const repeat = read(first, policy);
      expect(JSON.stringify(repeat), `seed ${seed}`).toBe(JSON.stringify(first));
      expect(sameWorkspaceState(first, repeat), `seed ${seed}`).toBe(true);
    }
  });

  it.each(['fit', 'stack'] as const)('F11-3 stages a shared row after its declared predecessor in %s', mode => {
    const { input, next } = sharedArrival(mode);
    expect(topLevelRows(read(input, next).layout).map(panelOrder)).toEqual([[primary], ['bottom'], ['a'], ['b']]);
  });
});

describe('F11-2 obsolete shared declarations', () => {
  it('keeps the same fit shares through live, stored and compact repair', () => {
    const sharedRows = [{ id: 'a-row', panels: ['a'] }, { id: 'b-row', panels: ['b'] }];
    const input = { ...state(split('column', [50, 30, 20], group(primary), group('a'), group('b'))),
      sharedRowSizes: [{ id: 'a-row', share: 30 }, { id: 'b-row', share: 20 }] };
    const previous = spec([primary, 'a', 'b'], { sharedRows });
    const next = spec([primary, 'a'], { sharedRows: sharedRows.slice(0, 1) });
    const expected = split('column', [62.5, 37.5], group(primary), group('a'));
    for (const { name, read } of readers) expect.soft(read(input, next, previous).layout, name).toEqual(expected);
  });

  it('defers stack measurement through live, stored and compact repair', () => {
    const input = state(split('column', [62.5, 37.5], group(primary), group('b')), [500, 300]);
    const previous = spec([primary, 'b'], { sharedRows: [{ id: 'b-row', panels: ['b'] }] });
    const next = spec([primary], { sharedRows: [] });
    for (const { name, read } of readers) {
      const repaired = read(input, next, previous);
      expect.soft(repaired.rows, name).toBeUndefined();
      expect.soft(measureWorkspaceRows(repaired, viewport).rows, name).toEqual([800]);
    }
  });
});

function sharedArrival(mode: 'fit' | 'stack') {
  const input = { ...state(split('column', [50, 30, 20], group(primary), group('bottom'), group('a')),
    mode === 'stack' ? [460, 310, 240] : undefined), movedPanels: { bottom: true as const } };
  const next = spec([primary, 'bottom', 'a', 'b'], {
    below: ['bottom'], sharedRows: [{ id: 'a-row', panels: ['a'] }, { id: 'b-row', panels: ['b'] }],
  });
  return { input, next };
}

it.each(['fit', 'stack'] as const)('F11-3 explicitly shows a shared row after its declared predecessor in %s', mode => {
  const { input, next } = sharedArrival(mode);
  const shown = showPanel({ ...input, hidden: ['b'] }, 'b', primary, next.presets[0]!, next.below, next.sharedRows);
  expect(topLevelRows(shown.layout).map(panelOrder)).toEqual([[primary], ['bottom'], ['a'], ['b']]);
});

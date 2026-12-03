import { describe, expect, it } from 'vitest';
import { movePanel } from '../../dock/commands';
import type { DockNode } from '../../dock/schema';
import { isValidDockTree } from '../../dock/schema';
import { normalizeWorkspaceState, rememberPlacement, updateWorkspacePanels, type WorkspaceSpec, type WorkspaceState } from '../workspaceState';
import { hasAutomaticRows, measureWorkspaceRows } from '../workspaceState';
import { readWorkspaceState, writeWorkspaceState } from '../workspaceStorage';

type Branch = Extract<DockNode, { type: 'branch' }>;

const PRIMARY = 'trend';
const SHARE_TOLERANCE = 1e-9;
const modes = ['fit', 'stack'] as const;
const group = (...panels: string[]): DockNode => ({ type: 'group', panels, active: panels[0]! });
const split = (dir: Branch['dir'], sizes: number[], ...children: DockNode[]): Branch => ({ type: 'branch', dir, sizes, children });
const stage = (panelIds: string[], declarations?: Pick<WorkspaceSpec, 'sharedRows' | 'panelSplits'>): WorkspaceSpec => ({
  panelIds, primaryId: PRIMARY, initialPreset: 'base', presets: [{ id: 'base', layout: group(PRIMARY) }], ...declarations,
});
const saved = (layout: DockNode, mode: typeof modes[number], rows: number[]): WorkspaceState => ({
  v: 1, preset: 'base', hidden: [], layout, ...(mode === 'stack' && { mode, rows }),
});

const readers = [
  { reader: 'live', read: (state: WorkspaceState, spec: WorkspaceSpec) => updateWorkspacePanels(state, spec, []) },
  { reader: 'stored', read: (state: WorkspaceState, spec: WorkspaceSpec) => {
    let wire = '';
    const storage = { getItem: () => wire, setItem: (_key: string, value: string) => { wire = value; } };
    writeWorkspaceState('workspace', state, storage, { sharedRows: Boolean(spec.sharedRows?.length) });
    return readWorkspaceState('workspace', spec, storage)!;
  } },
  { reader: 'compact', read: (state: WorkspaceState, spec: WorkspaceSpec) => normalizeWorkspaceState(state, spec) },
];

function expectTree(actual: DockNode, expected: DockNode) {
  if (actual.type === 'group' || expected.type === 'group') {
    expect(actual).toEqual(expected);
    return;
  }
  expect(actual.dir).toBe(expected.dir);
  expect(actual.sizes).toHaveLength(expected.sizes.length);
  actual.sizes.forEach((share, index) => expect(Math.abs(share - expected.sizes[index]!)).toBeLessThan(SHARE_TOLERANCE));
  expect(actual.children).toHaveLength(expected.children.length);
  actual.children.forEach((child, index) => expectTree(child, expected.children[index]!));
}

describe.each(readers)('$reader stage placement', ({ read }) => {
  describe.each(modes)('%s', mode => {
    it.each([
      { order: 'the shared member first', arrivals: ['b', 'x'] },
      { order: 'the split first', arrivals: ['x', 'b'] },
    ])('C1 splits before a member of a shared row that changes in the same transition, $order', ({ arrivals }) => {
      const initial = saved(split('column', [60, 40], group(PRIMARY), group('a')), mode, [480, 320]);
      const sharedRows = [{ id: 's', panels: ['a', 'b'] }];
      const control = read(initial, stage([PRIMARY, 'a', 'b'], { sharedRows }));
      const result = read(initial, stage([PRIMARY, 'a', ...arrivals], { sharedRows, panelSplits: { x: { before: 'a', share: 30 } } }));
      // The shared row keeps the place, height and member widths it gets without the split; `x` takes 30% of `a` inside it.
      const column = control.layout as Branch;
      expectTree(column, split('column', mode === 'fit' ? [50, 50] : [60, 40], group(PRIMARY), split('row', [50, 50], group('a'), group('b'))));
      expectTree(result.layout, split('column', column.sizes, group(PRIMARY), split('row', [15, 35, 50], group('x'), group('a'), group('b'))));
      expect(result.rows).toEqual(mode === 'stack' ? [480, 320] : undefined);
      expect(result.rows).toEqual(control.rows);
    });

    it('C2 restores a moved panel whose untouched branch holds an unrelated 0.00005% share', () => {
      const start = saved(split('row', [99.99995, 0.00005], group(PRIMARY, 'b'), group('u')), mode, [480]);
      const moved = rememberPlacement({ ...start, layout: movePanel(start.layout, 'b', { panelId: PRIMARY, position: 'right' }) }, 'b', PRIMARY);
      expectTree(moved.layout, split('row', [49.999975, 49.999975, 0.00005], group(PRIMARY), group('b'), group('u')));
      const away = read(moved, stage([PRIMARY, 'u']));
      expectTree(away.layout, split('row', [99.99995, 0.00005], group(PRIMARY), group('u')));
      const back = read(away, stage([PRIMARY, 'b', 'u']));
      expectTree(back.layout, moved.layout);
      expect(back.rows).toEqual(mode === 'stack' ? [480] : undefined);
    });

    it('R3-1 restores a moved panel at its tiny share after a resize left its recipient under the minimum share', () => {
      const ids = [PRIMARY, 'd', 'z'];
      const tiny = 1e-20;
      const start: WorkspaceState = {
        ...saved(split('row', [40, tiny, 60], group(PRIMARY), group('d'), group('z')), mode, [480]), movedPanels: { d: PRIMARY },
      };
      expect(isValidDockTree(start.layout, ids)).toBe(true);
      const away = read(start, stage([PRIMARY, 'z']));
      expectTree(away.layout, split('row', [40, 60], group(PRIMARY), group('z')));
      // The recipient `trend` now holds less than the 0.01-point minimum, so the whole debit falls to `z`.
      const resized = { ...away, layout: split('row', [0.005, 99.995], group(PRIMARY), group('z')) };
      const back = read(resized, stage(ids));
      expect(isValidDockTree(back.layout, ids)).toBe(true);
      expectTree(back.layout, split('row', [0.005, tiny, 99.995], group(PRIMARY), group('d'), group('z')));
      expect((back.layout as Branch).sizes[1]).toBe(tiny);
      expect(back.rows).toEqual(mode === 'stack' ? [480] : undefined);
    });
  });

  it('R3-2 a shared row that a same-transition split extends keeps its remembered stack height', () => {
    const sharedRows = [{ id: 's', panels: ['a', 'b'] }];
    const remembered = 555;
    // `b` alone held shared row `s` at 555 px; the next stage declares `a` below instead, where it opens at 360 px.
    const alone: WorkspaceState = {
      ...saved(split('column', [46.3768, 53.6232], group(PRIMARY), group('b')), 'stack', [480, remembered]),
      sharedRowSizes: [{ id: 's', height: remembered }],
    };
    const below = read(alone, { ...stage([PRIMARY, 'a']), below: ['a'] });
    expect(below.rows).toEqual([480, 360]);
    expect(below.sharedRowSizes).toEqual([{ id: 's', height: remembered }]);
    const control = read(below, stage([PRIMARY, 'a', 'b'], { sharedRows }));
    const result = read(below, stage([PRIMARY, 'a', 'b', 'x'], { sharedRows, panelSplits: { x: { before: 'a', share: 30 } } }));
    const column = control.layout as Branch;
    expectTree(column, split('column', column.sizes, group(PRIMARY), split('row', [50, 50], group('a'), group('b'))));
    expect(control.rows).toEqual([480, remembered]);
    expectTree(result.layout, split('column', column.sizes, group(PRIMARY), split('row', [15, 35, 50], group('x'), group('a'), group('b'))));
    expect(result.rows).toEqual([480, remembered]);
  });

  it.each([
    { change: 'R4-1 a tab that replaces a tab keeps the resized height', tabs: ['y'], rows: [480, 360] },
    { change: '#3546 a tab that only leaves restores the remembered height', tabs: [], rows: [480, 555] },
  ])('$change of a shared row, with or without a same-transition split', ({ tabs, rows }) => {
    const sharedRows = [{ id: 's', panels: ['a', 'b'] }];
    // Shared row `s` is remembered at 555 px, but its row was resized to 360 px while a split panel shared it; tab `z` took that panel's place.
    const start: WorkspaceState = {
      ...saved(split('column', [57.1429, 42.8571], group(PRIMARY, 'z'), split('row', [50, 50], group('a'), group('b'))), 'stack', [480, 360]),
      sharedRowSizes: [{ id: 's', height: 555 }],
    };
    const control = read(start, stage([PRIMARY, 'a', 'b', ...tabs], { sharedRows }));
    const result = read(start, stage([PRIMARY, 'a', 'b', ...tabs, 'x'], { sharedRows, panelSplits: { x: { before: 'a', share: 30 } } }));
    const column = control.layout as Branch;
    expectTree(column, split('column', column.sizes, group(PRIMARY, ...tabs), split('row', [50, 50], group('a'), group('b'))));
    expect(control.rows).toEqual(rows);
    expect(result.rows).toEqual(rows);
    expectTree(result.layout, split('column', column.sizes, group(PRIMARY, ...tabs), split('row', [15, 35, 50], group('x'), group('a'), group('b'))));
  });
});

it('R3-2 an automatic pair stays automatic when a same-transition split extends its shared row', () => {
  const sharedRows = [{ id: 's', panels: ['a', 'b'] }];
  const env = { minimum: () => 200, maximum: 2000, baseline: 700, oneRow: 700 };
  const unmeasured: WorkspaceState = { v: 1, preset: 'base', hidden: [], layout: split('column', [50, 50], group(PRIMARY), group('a')), mode: 'stack' };
  // Automatic heights are local to the mount, so only the live reader carries them.
  const pair = measureWorkspaceRows(unmeasured, env, [], sharedRows);
  expect(hasAutomaticRows(pair)).toBe(true);
  const control = updateWorkspacePanels(pair, stage([PRIMARY, 'a', 'b'], { sharedRows }), []);
  const result = updateWorkspacePanels(pair, stage([PRIMARY, 'a', 'b', 'x'], { sharedRows, panelSplits: { x: { before: 'a', share: 30 } } }), []);
  expect(hasAutomaticRows(control)).toBe(true);
  expect(hasAutomaticRows(result)).toBe(true);
  expect(result.rows).toEqual(pair.rows);
  expect(result.rows).toEqual(control.rows);
  expectTree(result.layout, split('column', (control.layout as Branch).sizes, group(PRIMARY), split('row', [15, 35, 50], group('x'), group('a'), group('b'))));
});

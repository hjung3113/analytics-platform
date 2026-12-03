import { describe, expect, it } from 'vitest';
import { movePanel } from '../../dock/commands';
import type { DockNode } from '../../dock/schema';
import { normalizeWorkspaceState, rememberPlacement, updateWorkspacePanels, type WorkspaceSpec, type WorkspaceState } from '../workspaceState';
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
  });
});

import { describe, expect, it } from 'vitest';
import type { DockNode } from '../../dock/schema';
import { settleRows, showPanel, updateWorkspacePanels, type WorkspaceSpec, type WorkspaceState } from '../workspaceState';
import { readWorkspaceState, sameWorkspaceState, writeWorkspaceState } from '../workspaceStorage';

const primary = 'trend';
const group = (...panels: string[]): DockNode => ({ type: 'group', panels, active: panels[0]! });
const split = (dir: 'row' | 'column', sizes: number[], ...children: DockNode[]): DockNode => ({ type: 'branch', dir, sizes, children });
const rowsOf = (tree: DockNode) => tree.type === 'branch' && tree.dir === 'column' ? tree.children : [tree];
const preset = { id: 'base', layout: group(primary) };
const modes = ['fit', 'stack'] as const;
const paths = ['stage', 'show'] as const;
const sizing = { baseline: 850, minimum: () => 200, maximum: 2000, oneRow: 850 };

const readers = [
  { reader: 'live', read: (state: WorkspaceState, spec: WorkspaceSpec) => updateWorkspacePanels(state, spec, []) },
  { reader: 'serialized', read: (state: WorkspaceState, spec: WorkspaceSpec) => {
    let wire = '';
    const storage = { getItem: () => wire, setItem: (_key: string, value: string) => { wire = value; } };
    writeWorkspaceState('workspace', state, storage, { sharedRows: true });
    return readWorkspaceState('workspace', spec, storage)!;
  } },
];

function state(layout: DockNode, mode: typeof modes[number], extra: Partial<WorkspaceState> = {}): WorkspaceState {
  return { v: 1, preset: preset.id, hidden: [], layout,
    ...(mode === 'stack' ? { mode, rows: rowsOf(layout).map((_, index) => 460 - index * 150) } : {}), ...extra };
}

const spec = (panelIds: string[], sharedRows: WorkspaceSpec['sharedRows']): WorkspaceSpec => ({
  panelIds, sharedRows, primaryId: primary, initialPreset: preset.id, presets: [preset],
});

describe.each(readers)('$reader shared-row changes', ({ read }) => {
  describe.each(modes)('%s', mode => {
    describe.each(paths)('%s', path => {
      function arrive(before: WorkspaceState, existing: string[], sharedRows: WorkspaceSpec['sharedRows']) {
        const nextSpec = spec([...existing, 'new'], sharedRows);
        if (path === 'stage') return read(before, nextSpec);
        const hidden = read({ ...before, hidden: ['new'] }, nextSpec);
        return settleRows(hidden, showPanel(hidden, 'new', primary, preset, [], sharedRows), 'keep', sizing, undefined, [], sharedRows);
      }

      it.each(['affected', 'unrelated'] as const)('keeps a dragged survivor outside its %s shared row', scope => {
        const shared = scope === 'affected'
          ? [{ id: 'signals', panels: ['dragged', 'peer', 'new'] }]
          : [{ id: 'detached', panels: ['dragged'] }, { id: 'signals', panels: ['peer', 'new'] }];
        const top = group(primary, 'dragged');
        const before = state(split('column', [60, 40], top, group('peer')), mode, { movedPanels: { dragged: true } });
        const after = arrive(before, [primary, 'dragged', 'peer'], shared);
        expect(rowsOf(after.layout)).toEqual([top, split('row', [50, 50], group('peer'), group('new'))]);
        if (mode === 'stack') expect(after.rows).toEqual([460, 310]);
      });

      it('keeps unrelated mixed-row order and local widths', () => {
        const shared = [{ id: 'mixed', panels: ['peer'] }, { id: 'arrival', panels: ['new'] }];
        const mixed = split('row', [37, 63], group('ordinary'), group('peer'));
        const before = state(split('column', [60, 40], group(primary), mixed), mode);
        const after = arrive(before, [primary, 'ordinary', 'peer'], shared);
        expect(rowsOf(after.layout)).toEqual([group(primary), mixed, group('new')]);
        if (mode === 'stack') expect(after.rows).toEqual([460, 310, 360]);
      });
    });

    it('keeps a same-row peer in the slot reserved by a successful return', () => {
      const shared = [{ id: 'signals', panels: ['peer', 'new'] }];
      const restored = split('row', [60, 40], group('peer'), group('returning'));
      const initial = state(split('column', [60, 40], group(primary), restored), mode, { movedPanels: { returning: 'peer' } });
      const away = read(initial, spec([primary, 'peer'], shared));
      const after = read(away, spec([primary, 'peer', 'returning', 'new'], shared));
      expect(rowsOf(after.layout)).toEqual([group(primary), restored, group('new')]);
      if (mode === 'stack') expect(after.rows).toEqual([460, 310, 360]);
    });
  });
});

describe.each(readers)('$reader shared-row repeat reads', ({ read }) => {
  const sharedRows = [{ id: 'one', panels: ['q'] }, { id: 'two', panels: ['x', 'y'] }];

  describe.each([
    { seed: 47296, width: 54, mode: 'fit' },
    { seed: 47297, width: 55, mode: 'stack' },
  ] as const)('seed $seed ($mode)', ({ width, mode }) => {
    const policy = {
      below: ['z', 'b'],
      panelSplits: { z: { below: width }, b: { below: 28 }, n: { before: 'z', share: 28 }, o: { before: 'n', share: 40 } },
    };
    const mixed = { ...spec([primary, 'x', 'u', 'q', 'y', 'z', 'tab', 'b', 'n', 'o'], sharedRows), ...policy };
    const bulk = { ...spec([primary, 'b', 'q'], sharedRows), ...policy };
    const before = () => ({
      ...state(split('column', [50, 32, 18], group(primary), split('row', [width, 100 - width], group('u'), group('q')), group('b')), mode, {
        sharedRowSizes: [{ id: 'one', share: 19, height: 430 }, { id: 'two', widths: { y: 63, x: 20 } }],
      }),
      rows: undefined,
    });

    it.each(['mixed-row transition', 'bulk departure'] as const)('keeps the first read JSON-exact after %s', transition => {
      const withMixedRow = read(before(), mixed);
      const currentSpec = transition === 'bulk departure' ? bulk : mixed;
      const first = transition === 'bulk departure' ? read(read(withMixedRow, mixed), bulk) : withMixedRow;
      const repeat = read(first, currentSpec);

      expect.soft(JSON.stringify(repeat)).toBe(JSON.stringify(first));
      expect(sameWorkspaceState(first, repeat)).toBe(true);
    });
  });
});

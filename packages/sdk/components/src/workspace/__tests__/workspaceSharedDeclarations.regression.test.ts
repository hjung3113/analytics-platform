import { describe, expect, it } from 'vitest';
import { panelOrder } from '../../dock/commands';
import type { DockNode } from '../../dock/schema';
import { topLevelRows } from '../workspaceRows';
import { measureWorkspaceRows, normalizeWorkspaceState, showPanel, updateWorkspacePanels, type WorkspaceSpec, type WorkspaceState } from '../workspaceState';
import { readWorkspaceState, writeWorkspaceState } from '../workspaceStorage';

const primary = 'trend';
const group = (id: string): DockNode => ({ type: 'group', panels: [id], active: id });
const split = (dir: 'row' | 'column', sizes: number[], ...children: DockNode[]): DockNode => ({ type: 'branch', dir, sizes, children });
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

describe.each(readers)('$name repair', ({ read }) => {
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

import { describe, expect, it } from 'vitest';
import { rowMinimumOf } from '../workspaceRows';
import { normalizeWorkspaceState, resizeWorkspaceRows, updateWorkspacePanels, type WorkspaceSpec, type WorkspaceState } from '../workspaceState';
import { readWorkspaceState, writeWorkspaceState } from '../workspaceStorage';

const trend = { type: 'group' as const, panels: ['trend'], active: 'trend' };
const sharedRows = [{ id: 'tall', panels: ['s'] }];
const spec = (tall: string, declarations?: Partial<WorkspaceSpec>): WorkspaceSpec => ({
  panelIds: ['trend', 's'], primaryId: 'trend', initialPreset: 'base', presets: [{ id: 'base', layout: trend }],
  rowMinimum: rowMinimumOf(new Map([[tall, { minHeight: 19960.25 }]])), ...declarations,
});
const state = (rows: number[]): WorkspaceState => ({
  v: 1, preset: 'base', hidden: [], mode: 'stack', rows,
  layout: { type: 'branch', dir: 'column', sizes: [50, 50], children: [trend, { type: 'group', panels: ['s'], active: 's' }] },
});

describe.each([
  { name: 'live', read: (input: WorkspaceState, next: WorkspaceSpec) => updateWorkspacePanels(input, next, []) },
  { name: 'stored', read: (input: WorkspaceState, next: WorkspaceSpec) => {
    let wire = '';
    const storage = { getItem: () => wire, setItem: (_key: string, value: string) => { wire = value; } };
    writeWorkspaceState('workspace', input, storage, { sharedRows: Boolean(next.sharedRows?.length) });
    return readWorkspaceState('workspace', next, storage)!;
  } },
  { name: 'compact', read: (input: WorkspaceState, next: WorkspaceSpec) => normalizeWorkspaceState(input, next) },
])('$name storage bound', ({ read }) => {
  it('commits the tall current row at the storage limit and preserves its neighbour', () => {
    const next = spec('trend');
    const first = read(state([20000, 530]), next);
    expect.soft(first.rows).toEqual([20000, 530]);
    expect(JSON.stringify(read(first, next))).toBe(JSON.stringify(first));
  });

  it('commits the tall shared height at the storage limit on first clamp', () => {
    const next = spec('s', { sharedRows });
    const input = { ...state([530, 19999]), sharedRowSizes: [{ id: 'tall', height: 19999 }] };
    const clamped = resizeWorkspaceRows(input, 'clamp', [530, 800], next.rowMinimum!, 800, sharedRows);
    expect.soft(clamped.rows).toEqual([530, 20000]);
    expect.soft(clamped.sharedRowSizes).toEqual([{ id: 'tall', height: 20000 }]);
    const first = read(clamped, next);
    expect.soft(first).toEqual(clamped);
    expect(JSON.stringify(read(first, next))).toBe(JSON.stringify(first));
  });

  it('keeps the tall departing row at the storage limit and preserves its neighbour', () => {
    const input = { ...state([530, 20000]), movedPanels: { s: 'trend' } };
    const measured = read(input, spec('s'));
    const next = spec('s', { panelIds: ['trend'] });
    const first = read(measured, next);
    expect.soft(first.keptPlacements?.map(({ height }) => height)).toEqual([20000]);
    expect.soft(first.rows).toEqual([530]);
    expect(JSON.stringify(read(first, next))).toBe(JSON.stringify(first));
  });
});

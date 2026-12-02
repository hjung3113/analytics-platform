import { describe, expect, it } from 'vitest';
import type { DockNode } from '../../dock/schema';
import {
  hasAutomaticRows, hidePanel, initialWorkspaceState, measureWorkspaceRows, normalizeWorkspaceState, settleRows, updateWorkspacePanels,
  workspacePreference, type WorkspaceSpec,
} from '../workspaceState';

const env = { minimum: () => 200, maximum: 800, baseline: 700, oneRow: 700 };
const leaf = (id: string): DockNode => ({ type: 'group', panels: [id], active: id });
const spec = (panels: string[], declarations: Partial<WorkspaceSpec> = {}): WorkspaceSpec => ({
  panelIds: ['trend', ...panels], primaryId: 'trend', initialPreset: 'base',
  presets: [{ id: 'base', layout: leaf('trend') }], ...declarations,
});

describe('row sizing across stage repairs', () => {
  it.each([
    { kind: 'declared below panel', prior: { below: ['a'] }, next: { below: ['b'] } },
    { kind: 'shared row ID', prior: { sharedRows: [{ id: 'one', panels: ['a'] }] }, next: { sharedRows: [{ id: 'two', panels: ['b'] }] } },
  ])('Q9 clears the automatic height when replacing a $kind in one transition', ({ prior, next }) => {
    const before = measureWorkspaceRows(initialWorkspaceState(spec(['a'], prior)), env, prior.below, prior.sharedRows);
    expect(hasAutomaticRows(before)).toBe(true);
    const after = updateWorkspacePanels(before, spec(['b'], next), prior.below ?? []);
    expect(hasAutomaticRows(after)).toBe(false);
    expect(workspacePreference(after).rows).toEqual([347, 360]);
  });

  it('keeps automatic height when a shared row loses a member from the catalog', () => {
    const beforeRows = [{ id: 'one', panels: ['a', 'b'] }];
    const afterRows = [{ id: 'one', panels: ['a'] }];
    const before = measureWorkspaceRows(initialWorkspaceState(spec(['a', 'b'], { sharedRows: beforeRows })), env, [], beforeRows);
    const after = updateWorkspacePanels(before, spec(['a'], { sharedRows: afterRows }), []);
    expect(hasAutomaticRows(after)).toBe(true);
    expect(measureWorkspaceRows(after, { ...env, oneRow: 800 }, [], afterRows).rows).toEqual([397, 397]);
  });

  it('keeps automatic height when all members of the same shared row are replaced', () => {
    const prior = [{ id: 'one', panels: ['a'] }];
    const current = [{ id: 'one', panels: ['b'] }];
    const before = measureWorkspaceRows(initialWorkspaceState(spec(['a'], { sharedRows: prior })), env, [], prior);
    const after = updateWorkspacePanels(before, spec(['b'], { sharedRows: current }), [], env.maximum, prior);
    expect(hasAutomaticRows(after)).toBe(true);
    expect(workspacePreference(after).rows).toBeUndefined();
  });

  it('keeps both measured heights when an automatic shared-row edit encounters a first-row preference', () => {
    const sharedRows = [{ id: 'one', panels: ['a', 'b'] }];
    const before = measureWorkspaceRows(initialWorkspaceState(spec(['a', 'b'], { sharedRows })), env, [], sharedRows);
    const preferred = (row: DockNode) => row.type === 'group' && row.active === 'trend' ? 590 : undefined;
    const after = settleRows(before, hidePanel(before, 'b', 'trend'), 'keep', { ...env, preferred }, undefined, [], sharedRows);
    expect(workspacePreference(after).rows).toEqual([347, 347]);
  });

  it('keeps v1 positional px on same-count ordinary replacement without prior declarations', () => {
    const previous = {
      v: 1, preset: 'base', hidden: [], mode: 'stack', rows: [432, 286],
      layout: { type: 'branch', dir: 'column', sizes: [60, 40], children: [leaf('trend'), { type: 'group', panels: ['q', 'old'], active: 'q' }] },
    };
    expect(normalizeWorkspaceState(previous, spec(['q', 'new'])).rows).toEqual([432, 286]);
  });
});

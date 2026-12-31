import { describe, expect, it } from 'vitest';
import { applyCommand } from '../commands';
import { readWorkspace } from '../read';
import { automaticRows, layoutForDisplay } from '../rows';
import type { Ctx, WorkspaceSpec, WorkspaceState } from '../types';

const group = (panels: string[], active = panels[0]!) => ({ type: 'group' as const, panels, active });
const VIEWPORT = { visible: 1200, fitBaseline: 900, oneRow: 1140 };

function makeCtx(open: readonly string[], mode: 'fit' | 'stack'): Ctx {
  const spec: WorkspaceSpec = {
    panelIds: ['timeline', ...open],
    primaryId: 'timeline',
    initialPreset: 'default',
    initialMode: mode,
    presets: [{ id: 'default', layout: group(['timeline']) }],
    sharedRows: [{ id: 'range', panels: ['bars', 'scatter'], as: 'tabs' }],
    panelSplits: {
      bars: { below: 450_000 },
      scatter: { below: 450_000 },
    },
  };
  return { spec, viewport: VIEWPORT };
}

function stageOpen(state: WorkspaceState, open: readonly string[], mode: 'fit' | 'stack'): WorkspaceState {
  return applyCommand(state, { type: 'stage' }, makeCtx(open, mode));
}

function drawnHeights(state: WorkspaceState, open: readonly string[], mode: 'fit' | 'stack') {
  const display = layoutForDisplay(state, makeCtx(open, mode), VIEWPORT.visible);
  return display.mode === 'stack' ? display.rows.map(r => r.px) : [];
}

describe.each([
  ['bars then scatter', ['bars', 'scatter'] as const],
  ['scatter then bars', ['scatter', 'bars'] as const],
])('shared tab row (%s)', (_label, [first, second]) => {
  it('Stack automatic heights: stays automatic across second tab arrival, close, reopen and reset', () => {
    let state = readWorkspace(null, makeCtx([], 'stack').spec, makeCtx([], 'stack'));
    expect(automaticRows(state, makeCtx([], 'stack').spec)).toBe(true);
    expect(drawnHeights(state, [], 'stack')).toEqual([1140]);

    // Open first tab -> automatic half-height split (1140 - 8 gap = 1132 -> 566/566).
    state = stageOpen(state, [first], 'stack');
    expect(automaticRows(state, makeCtx([first], 'stack').spec)).toBe(true);
    expect(drawnHeights(state, [first], 'stack')).toEqual([566, 566]);

    // Open second tab -> joins same group, stays automatic (566/566, NOT fixed 360/360).
    state = stageOpen(state, [first, second], 'stack');
    expect(automaticRows(state, makeCtx([first, second], 'stack').spec)).toBe(true);
    expect(drawnHeights(state, [first, second], 'stack')).toEqual([566, 566]);
    expect(state.layout.mode).toBe('stack');
    if (state.layout.mode === 'stack') {
      expect(state.layout.rows[1]?.node).toEqual(group([first, second], second));
    }

    // Close first tab -> remaining tab stays automatic.
    state = stageOpen(state, [second], 'stack');
    expect(automaticRows(state, makeCtx([second], 'stack').spec)).toBe(true);
    expect(drawnHeights(state, [second], 'stack')).toEqual([566, 566]);

    // Close both -> primary fills full viewport again (1140, NOT fixed 360).
    state = stageOpen(state, [], 'stack');
    expect(automaticRows(state, makeCtx([], 'stack').spec)).toBe(true);
    expect(drawnHeights(state, [], 'stack')).toEqual([1140]);

    // Reopen both -> still automatic.
    state = stageOpen(state, [first], 'stack');
    state = stageOpen(state, [first, second], 'stack');
    expect(automaticRows(state, makeCtx([first, second], 'stack').spec)).toBe(true);
    expect(drawnHeights(state, [first, second], 'stack')).toEqual([566, 566]);

    // Reset with both open -> stays automatic.
    state = applyCommand(state, { type: 'reset' }, makeCtx([first, second], 'stack'));
    expect(automaticRows(state, makeCtx([first, second], 'stack').spec)).toBe(true);
    expect(drawnHeights(state, [first, second], 'stack')).toEqual([566, 566]);
  });

  it('Stack dragged height: preserves dragged 465px across second arrival, close/reopen, and clears on reset', () => {
    let state = readWorkspace(null, makeCtx([], 'stack').spec, makeCtx([], 'stack'));
    state = stageOpen(state, [first], 'stack');

    // Drag companion row to 465px.
    state = applyCommand(state, { type: 'resizeRow', index: 1, px: 465 }, makeCtx([first], 'stack'));
    expect(automaticRows(state, makeCtx([first], 'stack').spec)).toBe(false);
    expect(state.sharedRows?.range?.height).toBe(465);
    expect(drawnHeights(state, [first], 'stack')[1]).toBe(465);

    // Second tab arrives -> preserves 465px.
    state = stageOpen(state, [first, second], 'stack');
    expect(drawnHeights(state, [first, second], 'stack')[1]).toBe(465);

    // Close both, reopen both together -> restores remembered 465px.
    state = stageOpen(state, [], 'stack');
    state = stageOpen(state, [first, second], 'stack');
    expect(drawnHeights(state, [first, second], 'stack')[1]).toBe(465);

    // Reset -> returns to automatic 566/566.
    state = applyCommand(state, { type: 'reset' }, makeCtx([first, second], 'stack'));
    expect(automaticRows(state, makeCtx([first, second], 'stack').spec)).toBe(true);
    expect(drawnHeights(state, [first, second], 'stack')).toEqual([566, 566]);
  });

  it('Fit mode: joins both tabs in one row at 55/45 across arrival, close, reopen and reset', () => {
    let state = readWorkspace(null, makeCtx([], 'fit').spec, makeCtx([], 'fit'));
    state = stageOpen(state, [first], 'fit');
    state = stageOpen(state, [first, second], 'fit');
    expect(state.layout).toEqual({
      mode: 'fit',
      root: {
        type: 'branch',
        dir: 'column',
        sizes: [550_000, 450_000],
        children: [group(['timeline']), group([first, second], second)],
      },
    });

    // Close and reopen preserves 55/45.
    state = stageOpen(state, [], 'fit');
    state = stageOpen(state, [first], 'fit');
    state = stageOpen(state, [first, second], 'fit');
    expect(state.layout.mode).toBe('fit');
    if (state.layout.mode === 'fit' && state.layout.root.type === 'branch') {
      expect(state.layout.root.sizes).toEqual([550_000, 450_000]);
      expect(state.layout.root.children[1]).toEqual(group([first, second], second));
    }

    // Reset preserves 55/45 with both tabs in one group.
    state = applyCommand(state, { type: 'reset' }, makeCtx([first, second], 'fit'));
    expect(state.layout.mode).toBe('fit');
    if (state.layout.mode === 'fit' && state.layout.root.type === 'branch') {
      expect(state.layout.root.sizes).toEqual([550_000, 450_000]);
      expect(state.layout.root.children[1]).toEqual(group(['bars', 'scatter'], 'bars'));
    }
  });
});

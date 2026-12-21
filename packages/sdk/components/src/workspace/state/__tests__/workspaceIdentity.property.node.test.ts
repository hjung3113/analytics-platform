import { isDeepStrictEqual } from 'node:util';
import fc from 'fast-check';
import { expect, it } from 'vitest';
import { applyCommand } from '../commands';
import { layoutWithRowPx } from '../rows';
import { migrate } from '../migrate';
import { readWorkspace } from '../read';
import type { Command, Ctx, Layout, WorkspaceSpec, WorkspaceState } from '../types';

const group = (id: string) => ({ type: 'group' as const, panels: [id], active: id });
const box = { x: 8, y: 9, width: 240, height: 180 };

it('P-noop preserves the state and unchanged stack row references', () => {
  fc.assert(fc.property(fc.record({
    weight: fc.integer({ min: 1, max: 100 }),
    height: fc.integer({ min: 360, max: 500 }),
    panels: fc.boolean(),
    shell: fc.boolean(),
    maximized: fc.boolean(),
    marked: fc.boolean(),
    receivers: fc.boolean(),
    departures: fc.boolean(),
    sharedRows: fc.boolean(),
    preferredSeen: fc.boolean(),
    rowHeight: fc.boolean(),
    target: fc.constantFrom('p', 'a', 'parked', 'missing'),
  }), sample => {
    const root = {
      type: 'branch' as const, dir: 'column' as const,
      children: [group('p'), group('a')], sizes: [sample.weight, 100],
    };
    const share = { w: 1, of: 2 };
    const spec: WorkspaceSpec = {
      panelIds: sample.panels ? ['p', 'a', 'parked'] : ['p', 'a'],
      primaryId: 'p', initialPreset: 'base', presets: [{ id: 'base', layout: root }],
      sharedRows: [{ id: 'a', panels: ['a'] }],
      features: { edges: ['left'], returnTo: 'slot', panels: { parked: { autoHide: true, popout: true } } },
    };
    const panelId = sample.target;
    const target = { panelId: 'p', position: 'center' } as const;
    for (const mode of ['fit', 'stack'] as const) {
      const layout: Layout = mode === 'fit' ? { mode, root } : {
        mode, rows: root.children.map(node => ({ node, ...(sample.rowHeight ? { px: sample.height } : {}) })),
      };
      const commands = {
        maximize: { type: 'maximize', panelId: 'p' },
        stage: { type: 'stage' },
        measure: { type: 'measure' },
        constraints: { type: 'constraints' },
        restore: { type: 'restore' },
        reset: { type: 'reset' },
        restoreRows: { type: 'restoreRows' },
        show: { type: 'show', panelId },
        pinOpen: { type: 'pinOpen', panelId },
        hide: { type: 'hide', panelId },
        delete: { type: 'delete', panelId },
        activate: { type: 'activate', panelId },
        moveBelow: { type: 'moveBelow', panelId },
        dock: { type: 'dock', panelId },
        peek: { type: 'peek', panelId },
        dismiss: { type: 'dismiss', panelId },
        popout: { type: 'popout', panelId },
        popin: { type: 'popin', panelId },
        dockEdge: { type: 'dockEdge', panelId },
        collapse: { type: 'collapse', panelId, edge: 'left' },
        float: { type: 'float', panelId, box },
        moveFloat: { type: 'moveFloat', panelId, box },
        move: { type: 'move', panelId, target },
        split: { type: 'split', panelId, target },
        engineEdit: { type: 'engineEdit', edit: { kind: 'activate', panelId } },
        resizeRow: { type: 'resizeRow', index: 0, px: sample.height },
        preset: { type: 'preset', id: 'base' },
        mode: { type: 'mode', mode },
        resizeEdge: { type: 'resizeEdge', edge: 'left', px: 300 },
        align: { type: 'align', edge: 'top', value: 'right' },
      } satisfies Record<Command['type'], Command>;
      const raw: WorkspaceState = {
        version: 2, preset: 'base', layout,
        ...(sample.panels ? { panels: { parked: { place: { at: 'hidden' } } } } : {}),
        ...(sample.shell ? { shell: { edges: { left: { px: 300 } }, align: { top: 'right' } } } : {}),
        ...(sample.maximized ? { maximized: { panelId: 'p', restore: { openEdges: [] } } } : {}),
        ...(sample.marked || sample.receivers || sample.departures ? { memory: {
          ...(sample.marked ? { marked: ['a'] } : {}),
          ...(sample.receivers ? { receivers: { a: ['p'] } } : {}),
          ...(sample.departures ? { departures: [{
            panelId: 'parked', slot: { panels: ['parked'], path: [], index: 1, remaining: group('p'),
              tab: { group: ['p', 'parked'], at: 1 } },
          }] } : {}),
        } } : {}),
        ...(sample.sharedRows ? { sharedRows: { a: { share, height: sample.height, widths: { a: 100 } } } } : {}),
        ...(sample.preferredSeen ? { preferredSeen: { p: sample.height } } : {}),
      };
      for (const viewport of [null, { visible: 1000, fitBaseline: 950, oneRow: 950 }]) {
        const ctx: Ctx = { spec, viewport };
        const state = readWorkspace(raw, spec, ctx);
        expect(migrate(state), 'migrate canonical state').toBe(state);
        expect(readWorkspace(state, spec, ctx), 'read canonical state').toBe(state);
        const projected = layoutWithRowPx(state, ctx);
        const results = Object.values(commands).map(command => [command.type, applyCommand(state, command, ctx)] as const);
        for (const [operation, result] of [
          ...results, ['rowProjection', projected === state.layout ? state : { ...state, layout: projected }] as const,
        ]) {
          // Main rebuilds rows for preset/reset and clones the tree for move-to-new-row,
          // including a panel already alone in the last row.
          const rebuildsRows = operation === 'preset' || operation === 'reset' || operation === 'moveBelow';
          // The legacy collapse/float functions write an entry before stage filters unknown IDs.
          const legacyUnknownIntent = !spec.panelIds.includes(panelId) && (operation === 'collapse' || operation === 'float');
          if (!rebuildsRows && !legacyUnknownIntent && isDeepStrictEqual(result, state)) {
            expect(result, `${mode} ${operation} no-op`).toBe(state);
          }
          if (!rebuildsRows && result.layout.mode === 'stack' && state.layout.mode === 'stack') {
            for (const row of result.layout.rows) {
              const unchanged = state.layout.rows.find(old => isDeepStrictEqual(old, row));
              if (unchanged) expect(row, `stack ${operation} unchanged row`).toBe(unchanged);
            }
          }
        }
      }
    }
  }), { seed: 3548, numRuns: 100 });
});

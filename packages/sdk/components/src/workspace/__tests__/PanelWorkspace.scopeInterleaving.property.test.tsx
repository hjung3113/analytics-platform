import { fireEvent, screen } from '@testing-library/react';
import fc from 'fast-check';
import { expect, it, vi } from 'vitest';
import { dockGroups } from '../../dock/schema';
import { locate, panelOrder } from '../../dock/engine/tree';
import { dockRoot } from '../../dock/workspaceGeometry';
import { applyCommand } from '../state/commands';
import { itemAt } from '../../itemAt';
import { readWorkspace } from '../state/read';
import type { Command, Ctx, WorkspaceState } from '../state/types';
import { drawGroups, drawIds, first, fit, indexKey, mountScopes, pagehide, placeAdded, presets, readScope, tab, type Frame } from './test-support';

vi.mock(import('../PanelAddDrag'), async importOriginal => {
  const original = await importOriginal();
  return { ...original, usePanelAddDrag: vi.fn(original.usePanelAddDrag) };
});

const batch = fc.record({
  scope: fc.option(fc.constantFrom('A', 'B', 'C'), { nil: undefined }),
  showB: fc.boolean(),
  reveal: fc.boolean(),
  add: fc.boolean(),
  edit: fc.boolean(),
  maximize: fc.boolean(),
  flush: fc.constantFrom('none', 'tick', 'pagehide'),
});
const context = (ids: string[]): Ctx => ({
  spec: { panelIds: ids, primaryId: 'a', initialMode: 'fit', initialPreset: 'base', presets },
  viewport: null,
});

it.each([false, true])('keeps scope batches atomic (StrictMode=%s)', async (strict) => {
  const hidden = fit(['a', 'b'], 'b');
  await fc.assert(fc.asyncProperty(fc.array(batch, { minLength: 1, maxLength: 8 }), async batches => {
    const entries: [string, WorkspaceState][] = [['A', hidden], ['B', fit()], ['C', fit()]];
    const workspace = await mountScopes(strict, entries);
    let index = entries.map(([scope, state]) => [scope, JSON.stringify(state)] as const);
    const expectedWrites: [string, string][] = [];
    const record = (scope: string) => {
      const bytes = index.find(([id]) => id === scope)?.[1];
      return bytes === undefined ? null : JSON.parse(bytes) as WorkspaceState;
    };
    const read = (scope: string, ids: string[]) => {
      const ctx = context(ids);
      return readWorkspace(record(scope), ctx.spec, ctx);
    };
    let frame = first;
    let state = read(frame.scope, frame.ids);
    let edited = false;
    let outstanding = false;
    let seq = 0;
    let maximized = false;
    const command = (edit: Command, ctx: Ctx) => {
      const next = applyCommand(state, edit, ctx);
      if (next !== state) {
        edited = true;
        outstanding = true;
      }
      state = next;
    };
    const flush = () => {
      if (!outstanding) return;
      outstanding = false;
      const bytes = JSON.stringify(state);
      if (index.find(([id]) => id === frame.scope)?.[1] === bytes) return;
      index = [[frame.scope, bytes] as const, ...index.filter(([id]) => id !== frame.scope)].slice(0, 8);
      expectedWrites.push([indexKey, JSON.stringify(index)]);
    };
    try {
      for (const next of batches) {
        const previousRoot = JSON.stringify(dockRoot(state.layout));
        const scope = next.scope ?? frame.scope;
        const switching = scope !== frame.scope;
        const add = switching && next.add && !frame.ids.includes('c') && !maximized;
        const ids = ['a', ...(next.showB ? ['b'] : []), ...(add ? ['c'] : [])];
        const reveal = next.reveal && ids.includes('b');
        const departed = frame.scope;
        const edit = next.edit && !maximized;
        const preset = state.preset === 'edited' ? 'base' : 'edited';
        const ctx = context(ids);
        const revealRequest = reveal ? { panelId: 'b', seq: ++seq } : frame.revealRequest;

        // Events in this batch run before the rerender commits, so they flush the previously committed edit.
        if (next.flush !== 'none') flush();
        if (edit) command({ type: 'preset', id: preset }, context(frame.ids));
        if (switching) {
          flush();
          state = read(scope, ids);
          edited = false;
          maximized = false;
        } else if (ids.join() !== frame.ids.join()) {
          const reconciled = readWorkspace(state, ctx.spec, ctx);
          outstanding ||= edited && JSON.stringify(reconciled) !== JSON.stringify(state);
          state = reconciled;
        }
        const incomingLayout = dockRoot(state.layout);
        const incoming = panelOrder(incomingLayout);
        const targetGroup = reveal ? locate(incomingLayout, 'b')?.group : undefined;
        const revealB = targetGroup && (!maximized || !frame.ids.includes('b'));
        if (revealB && !targetGroup?.panels.includes('a')) maximized = false;
        if (add && incoming.includes('a')) {
          command({ type: 'activate', panelId: 'c' }, ctx);
          command({ type: 'move', panelId: 'c', target: { panelId: 'a', position: 'bottom' }, added: true }, ctx);
        }
        if (revealB) command({ type: 'activate', panelId: 'b' }, ctx);

        frame = { scope, ids, revealRequest };
        workspace.draws.mockClear();
        workspace.update(frame, () => {
          if (next.flush === 'tick') vi.advanceTimersByTime(400);
          if (next.flush === 'pagehide') pagehide();
          if (edit) fireEvent.click(screen.getByRole('radio', { name: preset === 'base' ? 'Base' : 'Edited' }));
          if (add) placeAdded();
        });
        const drawPanels = workspace.draws.mock.calls.map(([data]) => drawIds(data));
        for (const panels of drawPanels) expect(panels.every(id => incoming.includes(id))).toBe(true);
        if (switching && !reveal && !add && !edit) {
          const changedLayout = previousRoot !== JSON.stringify(dockRoot(state.layout));
          expect(drawPanels).toEqual(changedLayout ? [incoming.slice().sort()] : []);
          if (changedLayout) {
            const [data] = itemAt(workspace.draws.mock.calls, 0);
            expect(drawGroups(data.grid.root)).toEqual(dockGroups(dockRoot(state.layout)).map(group => group.panels));
          }
        }
        if (revealB) expect(tab('b')).toHaveAttribute('aria-selected', 'true');
        if (add) {
          expect(screen.getAllByRole('tab', { name: 'c' })).toHaveLength(1);
          expect(tab('c').closest('.dv-groupview')).not.toBe(tab('a').closest('.dv-groupview'));
        }

        const departingEntry = switching ? record(departed) : null;
        if (revealB || add) {
          pagehide();
          flush();
        }
        if (switching) expect(readScope(departed)).toEqual(departingEntry);
        expect(localStorage.getItem(indexKey)).toBe(JSON.stringify(index));
        expect(workspace.writes()).toEqual(expectedWrites);

        if (next.maximize && !maximized && screen.queryByRole('button', { name: 'a 최대화' })) {
          fireEvent.click(screen.getByRole('button', { name: 'a 최대화' }));
          maximized = true;
        }
      }
      pagehide();
      flush();
      expect(workspace.writes()).toEqual(expectedWrites);
    } finally {
      workspace.dispose();
    }
  }), {
    seed: 3548,
    endOnFailure: true,
    numRuns: Number(process.env.FC_SCOPE_NUM_RUNS ?? 30),
    examples: [
      [[{ scope: 'B', showB: true, reveal: true, add: true, edit: true, maximize: false, flush: 'pagehide' }]],
      [[{ scope: 'B', showB: true, reveal: false, add: false, edit: false, maximize: true, flush: 'none' },
        { scope: 'C', showB: true, reveal: true, add: false, edit: false, maximize: false, flush: 'pagehide' }]],
      [[{ scope: 'B', showB: true, reveal: false, add: false, edit: false, maximize: false, flush: 'none' },
        { scope: 'C', showB: false, reveal: false, add: false, edit: false, maximize: false, flush: 'none' }]],
    ],
  });
}, 60_000);

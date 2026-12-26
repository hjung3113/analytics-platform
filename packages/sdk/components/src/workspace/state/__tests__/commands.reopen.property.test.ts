import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { activate } from '../../../dock/engine/edit';
import { readingOrder, type FreeBranch, type FreeGroup, type Layout } from '../../../dock/engine/tree';
import { applyCommand } from '../commands';
import { readWorkspace } from '../read';
import { layoutForDisplay } from '../rows';
import { applyWorkspaceCommands } from '../scope';
import { standaloneWorkspaceKeys } from '../storage';
import { readRawRecord, writeRawBaseRecord } from './seedStorage';
import type { Command, Ctx, WorkspaceState } from '../types';

const group = (...panels: string[]): FreeGroup => ({ type: 'group', panels, active: panels[0]! });
const branch = <D extends FreeBranch['dir']>(dir: D, weights: number[], ...children: FreeBranch['children']): FreeBranch & { dir: D } =>
  ({ type: 'branch', dir, sizes: weights, children });
const viewport = { visible: 900, fitBaseline: 850, oneRow: 500 };
const hide = (panelId: string): Command => ({ type: 'hide', panelId });
const show = (panelId: string): Command => ({ type: 'show', panelId });

function permutations(ids: readonly string[]): string[][] {
  if (!ids.length) return [[]];
  return ids.flatMap(id => permutations(ids.filter(other => other !== id)).map(tail => [id, ...tail]));
}

function shuffleKeys(value: unknown, salt: number): unknown {
  if (Array.isArray(value)) return value.map((item, index) => shuffleKeys(item, salt + index));
  if (value === null || typeof value !== 'object') return value;
  const entries = Object.entries(value);
  if (salt % 2) entries.reverse();
  const at = salt % Math.max(1, entries.length);
  return Object.fromEntries([...entries.slice(at), ...entries.slice(0, at)].map(([key, item], index) =>
    [key, shuffleKeys(item, salt + index + 1)]));
}

function reload(state: WorkspaceState, ctx: Ctx, salt: number): WorkspaceState {
  const values = new Map<string, string>();
  const store = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, JSON.stringify(shuffleKeys(JSON.parse(value), salt))); },
  };
  const keys = standaloneWorkspaceKeys('reopen-property');
  writeRawBaseRecord(store, keys, state);
  return readWorkspace(readRawRecord(store, keys), ctx.spec, ctx);
}

/** Without the limits: they say what a row was drawn at when it got its height, and a reload gives them anew. */
const asStored = (layout: Layout): unknown => JSON.parse(JSON.stringify(layout));

/** The rows on a screen lower than the one of the commands. */
const drawn = (state: WorkspaceState, ctx: Ctx): Layout => layoutForDisplay(state, ctx, 300);

function withoutReopen(state: WorkspaceState): WorkspaceState {
  const { hiddenLayout: _record, ...rest } = state;
  return rest;
}

type Fixture = { shares: [number, number]; heights: [number, number]; ids: string[]; salt: number; left: boolean };
const fixture: fc.Arbitrary<Fixture> = fc.record({
  shares: fc.tuple(fc.integer({ min: 1, max: 99 }), fc.integer({ min: 1, max: 99 })),
  heights: fc.tuple(fc.integer({ min: 480, max: 880 }), fc.integer({ min: 220, max: 440 })),
  ids: fc.shuffledSubarray(['a', 'b', 'c', 'd', 'e'], { minLength: 1, maxLength: 4 }),
  salt: fc.nat({ max: 1000 }),
  left: fc.boolean(),
});

function selectedTabs(layout: Layout): string[] {
  const groups = layout.mode === 'fit' ? readingOrder(layout.root)
    : layout.rows.flatMap(({ node }) => readingOrder(node));
  return groups.map(({ active }) => active);
}

describe.each([
  ['fit', null], ['fit', viewport], ['stack', null], ['stack', viewport],
] as const)('hide replay in %s with viewport %j', (mode, measured) => {
  function setup({ shares: [width, height], heights, left }: Fixture) {
    const vertical = branch('column', [height, 100 - height], group('primary', 'a'), group('b', 'c'));
    const sides = left ? [group('d'), vertical] : [vertical, group('d')];
    const top = branch('row', [width, 100 - width], ...sides);
    const root = branch('column', [63, 37], top, group('e', 'f'));
    const layout: Layout = mode === 'fit' ? { mode, root } : { mode, rows: [{ node: top }, { node: group('e', 'f') }] };
    const ctx: Ctx = { viewport: measured, spec: {
      panelIds: ['primary', 'a', 'b', 'c', 'd', 'e', 'f'], primaryId: 'primary', initialPreset: 'base',
      presets: [{ id: 'base', layout: root }],
    } };
    const initial = readWorkspace({ version: 2, preset: 'base', layout }, ctx.spec, ctx);
    const start = mode === 'fit' ? initial : heights.reduce((state, px, index) =>
      applyCommand(state, { type: 'resizeRow', index, px }, ctx), initial);
    const run = (state: WorkspaceState, ...commands: Command[]) =>
      commands.reduce((current, command) => applyCommand(current, command, ctx), state);
    return { ctx, start, run };
  }

  it('equals hiding only the remaining IDs after every reopen, live and after shuffled JSON round trips (a)', () => {
    fc.assert(fc.property(fixture, input => {
      const { ctx, start, run } = setup(input);
      const afterHides = input.ids.reduce((state, id, index) =>
        reload(run(state, hide(id)), ctx, input.salt + index), start);
      const hidden = run(afterHides, { type: 'activate', panelId: 'f' });
      const hiddenLive = run(start, ...input.ids.map(hide), { type: 'activate', panelId: 'f' });
      for (const order of permutations(input.ids)) {
        let state = hidden;
        let live = hiddenLive;
        let remaining = input.ids;
        for (const [index, id] of order.entries()) {
          remaining = remaining.filter(other => other !== id);
          const expected = run(start, ...remaining.map(hide));
          // Keep the selected tabs already visible and then select the reopened tab.
          const layout = activate(selectedTabs(state.layout).reduce(activate, expected.layout), id);
          const shown = run(state, show(id));
          expect(asStored(shown.layout)).toEqual(asStored(layout));
          // Without a reload in between, the limits are the same too. After one, the rows are drawn as after a reload of the expected layout.
          live = run(live, show(id));
          expect(live.layout).toEqual(activate(selectedTabs(live.layout).reduce(activate, expected.layout), id));
          expect(drawn(live, ctx)).toEqual(drawn({ ...expected, layout }, ctx));
          for (const stillHidden of remaining) expect(shown.panels?.[stillHidden]).toEqual(hidden.panels?.[stillHidden]);
          state = reload(shown, ctx, input.salt + index);
          expect(asStored(state.layout)).toEqual(asStored(layout));
          expect(drawn(state, ctx)).toEqual(drawn(reload({ ...expected, layout }, ctx, input.salt), ctx));
          expect(state.hiddenLayout?.hidden).toEqual(remaining.length ? remaining : undefined);
        }
      }
    }), { seed: 4192, numRuns: 24 });
  });

  it('returns the same state as main after edits, including batched move-away and move-back (b)', () => {
    fc.assert(fc.property(fixture, input => {
      const { ctx, start, run } = setup(input);
      const first = input.ids[0]!;
      const hidden = reload(run(start, hide(first)), ctx, input.salt);
      const editGroups: Command[][] = [
        [{ type: 'preset', id: 'base' }],
        [{ type: 'reset' }],
        [{ type: 'mode', mode: mode === 'fit' ? 'stack' : 'fit' }],
        [{ type: 'collapse', panelId: 'f', edge: 'left' }],
        [{ type: 'float', panelId: 'f', box: { x: 40, y: 40, width: 360, height: 260 } }],
        [{ type: 'delete', panelId: 'f' }],
        [{ type: 'delete', panelId: first }],
        [{ type: 'resizeEdge', edge: 'left', px: 120 }, { type: 'resizeEdge', edge: 'left', px: 120 }],
        [
          { type: 'move', panelId: 'f', target: { panelId: 'primary', position: 'center' } },
          { type: 'move', panelId: 'f', target: { panelId: 'e', position: 'center' } },
        ],
      ];
      if (mode === 'stack') {
        const px = input.heights[0] - 50;
        editGroups.push([{ type: 'resizeRow', index: 0, px }]);
        editGroups.push([{ type: 'engineEdit', edit: { kind: 'resizeRow', index: 0, heights: [px] } }]);
        const height = hidden.layout.mode === 'stack' ? hidden.layout.rows[0]!.px! : px;
        editGroups.push([{ type: 'engineEdit', edit: { kind: 'resizeRow', index: 0, heights: [height] } }]);
      }
      const address = { row: 0, path: [] };
      const node = hidden.layout.mode === 'fit' ? hidden.layout.root : hidden.layout.rows[0]?.node;
      if (node?.type === 'branch') {
        const px = node.sizes.map((_, index) => index === 0 ? 320 : 180);
        const limits = px.map(() => ({ minimum: 1, maximum: Infinity }));
        editGroups.push([{ type: 'engineEdit', edit: { kind: 'resize', path: address, px, index: 0, limits } }]);
      }
      editGroups.push([{ type: 'engineEdit', edit: { kind: 'resizeBoundary', path: address, index: 0, delta: 0, minimums: [1, 1] } }]);
      for (const commands of editGroups) {
        const edited = applyWorkspaceCommands(hidden, commands, ctx);
        const current = reload(edited, ctx, input.salt);
        expect(run(current, show(first))).toEqual(run(withoutReopen(current), show(first)));
        expect(edited).toEqual(withoutReopen(edited));
        if (commands[0]?.type === 'resizeRow') {
          const { layout } = run(current, show(first));
          expect(layout.mode === 'stack' && layout.rows[0]?.px).toBe(commands[0].px);
        }
      }
    }), { seed: 4193, numRuns: 20 });
  });
});

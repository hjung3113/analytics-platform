import { describe, expect, it } from 'vitest';
import type { Slot } from '../../../dock/engine/edit';
import type { FreeBranch, FreeGroup, FreeNode, Layout } from '../../../dock/engine/tree';
import { applyCommand } from '../commands';
import { readWorkspace } from '../read';
import { layoutRows } from '../rows';
import type { Command, Ctx, PanelIntent, WorkspaceSpec, WorkspaceState } from '../types';

// «다시 보기» returns a hidden panel to the place it was hidden from; a place that is gone falls to the default rule (#4192).
const group = (...panels: string[]): FreeGroup => ({ type: 'group', panels, active: panels[0]! });
const split = <D extends FreeBranch['dir']>(dir: D, sizes: number[], ...children: FreeNode[]): FreeBranch & { dir: D } =>
  ({ type: 'branch', dir, sizes, children });
const panelIds = ['trend', 'dist', 'slow', 'raw'];
const preset = split('row', [400_000, 300_000, 300_000], group('trend'), group('dist', 'slow'), group('raw'));
const preferences = (state: WorkspaceState) => JSON.parse(JSON.stringify(state)) as unknown;

function permute<T>(items: readonly T[]): T[][] {
  if (items.length <= 1) return [[...items]];
  return items.flatMap((item, index) =>
    permute([...items.slice(0, index), ...items.slice(index + 1)]).map(rest => [item, ...rest]));
}

function reorderPanelKeys(state: WorkspaceState, order: readonly string[]): WorkspaceState {
  const existing = state.panels ?? {};
  const reordered: Record<string, PanelIntent> = {};
  for (const key of order) {
    if (existing[key]) reordered[key] = existing[key]!;
  }
  for (const [key, value] of Object.entries(existing)) {
    if (!Object.hasOwn(reordered, key)) reordered[key] = value;
  }
  return { ...state, panels: reordered };
}

describe.each(['fit', 'stack'] as const)('%s', mode => {
  const context = (overrides: Partial<WorkspaceSpec> = {}): Ctx => ({
    spec: { panelIds, primaryId: 'trend', initialPreset: 'base', presets: [{ id: 'base', layout: preset }], ...overrides },
    viewport: { visible: 1000, fitBaseline: 900, oneRow: 500 },
  });
  const initial = (): WorkspaceState => ({
    version: 2, preset: 'base',
    layout: mode === 'fit' ? { mode, root: preset } : { mode, rows: [{ node: preset }] },
  });
  const run = (ctx: Ctx, ...commands: Command[]) => commands.reduce((state, command) => applyCommand(state, command, ctx), initial());
  // Row by row, the tabs of each group in order: row and group identity without sizes.
  const places = (layout: Layout) => {
    const groups = (node: FreeNode): string[][] => node.type === 'group' ? [node.panels] : node.children.flatMap(groups);
    return layoutRows(layout).map(({ node }) => groups(node));
  };
  const toTrendTabs: Command = { type: 'move', panelId: 'slow', target: { panelId: 'trend', position: 'center' } };
  const hide: Command = { type: 'hide', panelId: 'slow' };
  const show: Command = { type: 'show', panelId: 'slow' };

  it('returns a moved panel without a row declaration to the group it was hidden from', () => {
    const ctx = context();
    const moved = run(ctx, toTrendTabs);
    const back = run(ctx, toTrendTabs, hide, show);
    expect(places(back.layout)).toEqual(places(moved.layout));
    expect(back.panels?.slow).toBeUndefined();
  });

  it('returns a moved below panel to the group it was hidden from', () => {
    const ctx = context({ below: ['slow'] });
    const moved = run(ctx, toTrendTabs);
    expect(places(run(ctx, toTrendTabs, hide, show).layout)).toEqual(places(moved.layout));
  });

  it('returns a panel to the row of its own it was hidden from', () => {
    const ctx = context();
    const lower: Command = { type: 'moveBelow', panelId: 'slow' };
    const moved = run(ctx, lower);
    expect(places(run(ctx, lower, hide, show).layout)).toEqual(places(moved.layout));
  });

  it('returns an inactive hidden tab to its original group and tab position', () => {
    const ctx = context();
    // In preset, dist is active and slow is inactive in [dist, slow]; after moving to trend, reactivate trend so slow is inactive before hide.
    const moved = run(ctx, toTrendTabs, { type: 'activate', panelId: 'trend' });
    const back = [hide, show].reduce((state, command) => applyCommand(state, command, ctx), moved);
    expect(places(back.layout)).toEqual(places(moved.layout));
    expect(back.panels?.slow).toBeUndefined();
  });

  it('uses the default rule once the group it was hidden from is gone', () => {
    const ctx = context();
    const toRaw: Command = { type: 'move', panelId: 'slow', target: { panelId: 'raw', position: 'center' } };
    // Deleting raw clears its slot, so the group [raw, slow] is gone and slow falls back to the default rule.
    const afterDelete = run(ctx, toRaw, hide, { type: 'delete', panelId: 'raw' }, show);
    expect(places(afterDelete.layout).flat()).toEqual([['trend'], ['dist', 'slow']]);
    expect(afterDelete.panels?.slow).toBeUndefined();

    // Rearranging the surviving layout after hiding the whole group also invalidates the saved place.
    const afterRearrange = run(
      ctx,
      toRaw,
      hide,
      { type: 'hide', panelId: 'raw' },
      { type: 'move', panelId: 'dist', target: { panelId: 'trend', position: 'center' } },
      show,
    );
    expect(places(afterRearrange.layout).flat()).toEqual([['trend', 'dist', 'slow']]);
    expect(afterRearrange.panels?.slow).toBeUndefined();
  });
});

describe.each(['fit', 'stack'] as const)('order-independent hidden reopen (%s)', mode => {
  const makeLayout = (root: FreeNode, rowPx = 460): Layout => {
    if (mode === 'fit') return { mode: 'fit', root };
    if (root.type === 'branch' && root.dir === 'column') {
      return {
        mode: 'stack',
        rows: root.children.map((child, index) => ({
          node: child as Extract<Layout, { mode: 'stack' }>['rows'][number]['node'],
          px: 420 - index * 60,
        })),
      };
    }
    return { mode: 'stack', rows: [{ node: root as Extract<Layout, { mode: 'stack' }>['rows'][number]['node'], px: rowPx }] };
  };
  const setup = (ids: readonly string[], root: FreeNode, overrides: Partial<WorkspaceSpec> = {}) => {
    const spec: WorkspaceSpec = {
      panelIds: ids,
      primaryId: 'trend',
      initialPreset: 'base',
      initialMode: mode,
      presets: [{ id: 'base', layout: root }],
      ...overrides,
    };
    const ctx: Ctx = { spec, viewport: { visible: 1000, fitBaseline: 900, oneRow: 500 } };
    const start = readWorkspace({ version: 2, preset: 'base', layout: makeLayout(root) }, spec, ctx);
    const runFrom = (state: WorkspaceState, ...commands: Command[]) =>
      commands.reduce((current, command) => applyCommand(current, command, ctx), state);
    return { spec, ctx, start, runFrom };
  };
  const places = (layout: Layout) => {
    const groups = (node: FreeNode): string[][] => node.type === 'group' ? [node.panels] : node.children.flatMap(groups);
    return layoutRows(layout).map(({ node }) => groups(node));
  };
  // Exact structure, tab order, branch sizes and stack row px (ignoring which tab is active after `show` without `activate`).
  const geometryOf = (layout: Layout): unknown => {
    const stripActive = (node: FreeNode): unknown => node.type === 'group'
      ? { type: 'group', panels: node.panels }
      : { type: 'branch', dir: node.dir, sizes: node.sizes, children: node.children.map(stripActive) };
    return layout.mode === 'fit'
      ? { mode: 'fit', root: stripActive(layout.root) }
      : { mode: 'stack', rows: layout.rows.map(row => ({ node: stripActive(row.node), ...(row.px === undefined ? {} : { px: row.px }) })) };
  };

  it('three tabs in one group: hide two, reopen in hide order and reverse', () => {
    const root = split('row', [500_000, 500_000], group('trend'), group('a', 'b', 'c'));
    const { start, runFrom } = setup(['trend', 'a', 'b', 'c'], root);
    const hidden = runFrom(start, { type: 'hide', panelId: 'a' }, { type: 'hide', panelId: 'b' });

    const hideOrder = runFrom(hidden, { type: 'show', panelId: 'a' }, { type: 'show', panelId: 'b' });
    const reverseOrder = runFrom(hidden, { type: 'show', panelId: 'b' }, { type: 'show', panelId: 'a' });
    expect(geometryOf(hideOrder.layout)).toEqual(geometryOf(start.layout));
    expect(geometryOf(reverseOrder.layout)).toEqual(geometryOf(start.layout));
  });

  it('two hidden from a left-right split: reopen in both orders', () => {
    const root = split('row', [400_000, 350_000, 250_000], group('trend'), group('a'), group('b'));
    const { start, runFrom } = setup(['trend', 'a', 'b'], root);
    const hidden = runFrom(start, { type: 'hide', panelId: 'a' }, { type: 'hide', panelId: 'b' });

    expect(runFrom(hidden, { type: 'show', panelId: 'a' }, { type: 'show', panelId: 'b' }).layout).toEqual(start.layout);
    expect(runFrom(hidden, { type: 'show', panelId: 'b' }, { type: 'show', panelId: 'a' }).layout).toEqual(start.layout);
  });

  it('two hidden from a top-bottom split: reopen in both orders', () => {
    const root = split('column', [450_000, 300_000, 250_000], group('trend'), group('a'), group('b'));
    const { start, runFrom } = setup(['trend', 'a', 'b'], root);
    const hidden = runFrom(start, { type: 'hide', panelId: 'a' }, { type: 'hide', panelId: 'b' });

    expect(runFrom(hidden, { type: 'show', panelId: 'a' }, { type: 'show', panelId: 'b' }).layout).toEqual(start.layout);
    expect(runFrom(hidden, { type: 'show', panelId: 'b' }, { type: 'show', panelId: 'a' }).layout).toEqual(start.layout);
  });

  it('row([trend] column(row([b] [c,a]) [d])): hide b then d, reopen both ways (path ordering)', () => {
    const root = split(
      'row',
      [500_000, 500_000],
      group('trend'),
      split('column', [600_000, 400_000], split('row', [400_000, 600_000], group('b'), group('c', 'a')), group('d')),
    );
    const { start, runFrom } = setup(['trend', 'a', 'b', 'c', 'd'], root);
    const hidden = runFrom(start, { type: 'hide', panelId: 'b' }, { type: 'hide', panelId: 'd' });

    expect(runFrom(hidden, { type: 'show', panelId: 'b' }, { type: 'show', panelId: 'd' }).layout).toEqual(start.layout);
    expect(runFrom(hidden, { type: 'show', panelId: 'd' }, { type: 'show', panelId: 'b' }).layout).toEqual(start.layout);
  });

  it('three hidden: every permutation of state.panels key order yields identical layouts and sizes', () => {
    const root = split('row', [400_000, 350_000, 250_000], group('trend'), group('a', 'b'), group('c'));
    const { start, runFrom } = setup(['trend', 'a', 'b', 'c'], root);
    const hidden = runFrom(
      start,
      { type: 'hide', panelId: 'a' },
      { type: 'hide', panelId: 'b' },
      { type: 'hide', panelId: 'c' },
    );

    const results = permute(['a', 'b', 'c']).map(order => {
      const permuted = reorderPanelKeys(hidden, order);
      const step1 = runFrom(permuted, { type: 'show', panelId: 'a' });
      const step2 = runFrom(step1, { type: 'show', panelId: 'b' });
      const step3 = runFrom(step2, { type: 'show', panelId: 'c' });
      return { step1: step1.layout, step2: step2.layout, step3: step3.layout };
    });

    for (const result of results) {
      expect(result.step1).toEqual(results[0]!.step1);
      expect(result.step2).toEqual(results[0]!.step2);
      expect(result.step3).toEqual(start.layout);
    }
  });

  it('keeps edge records unchanged and handles a panel with an edge record hidden later than another', () => {
    const root = split('row', [400_000, 350_000, 250_000], group('trend'), group('a'), group('b'));
    const { start, runFrom } = setup(['trend', 'a', 'b'], root, { features: { edges: ['left'] } });

    // (a) b collapsed to an edge after a is hidden: b's edge record stays untouched when a reopens.
    const aHiddenBEdge = runFrom(start, { type: 'hide', panelId: 'a' }, { type: 'collapse', panelId: 'b', edge: 'left' });
    const afterShowA = runFrom(aHiddenBEdge, { type: 'show', panelId: 'a' });
    expect(afterShowA.panels?.b).toEqual(aHiddenBEdge.panels?.b);

    // (b) b collapsed to an edge before a is hidden: a returns to its exact place, b's edge record stays untouched.
    const bEdgeAHidden = runFrom(start, { type: 'collapse', panelId: 'b', edge: 'left' }, { type: 'hide', panelId: 'a' });
    const afterShowAOnly = runFrom(bEdgeAHidden, { type: 'show', panelId: 'a' });
    expect(afterShowAOnly.panels?.b).toEqual(bEdgeAHidden.panels?.b);
    expect(places(afterShowAOnly.layout)).toEqual([[['trend'], ['a']]]);

    // (c) b collapsed to an edge then hidden after a is hidden: both are hidden, reopening a then b restores exact layout and sizes.
    const bEdgeThenHidden = runFrom(aHiddenBEdge, { type: 'hide', panelId: 'b' });
    expect(bEdgeThenHidden.panels?.b?.place).toEqual({ at: 'hidden' });
    const restoredBoth = runFrom(bEdgeThenHidden, { type: 'show', panelId: 'a' }, { type: 'show', panelId: 'b' });
    expect(restoredBoth.layout).toEqual(start.layout);
  });

  it('uses an undeclared hidden panel record to restore the target with sizes while keeping non-targets hidden', () => {
    const root = split('row', [400_000, 350_000, 250_000], group('trend'), group('a'), group('b'));
    const { ctx, start, runFrom } = setup(['trend', 'a', 'b'], root);
    const hidden = runFrom(start, { type: 'hide', panelId: 'a' }, { type: 'hide', panelId: 'b' });

    // b is no longer declared (kept as awayIds): show a still uses b's hidden slot virtually, keeps b hidden, and restores exact sizes.
    const awayCtx: Ctx = { ...ctx, spec: { ...ctx.spec, panelIds: ['trend', 'a'], awayIds: new Set(['b']) } };
    const shownA = applyCommand(hidden, { type: 'show', panelId: 'a' }, awayCtx);
    expect(places(shownA.layout)).toEqual([[['trend'], ['a']]]);
    const expectedSizes = [400_000, 350_000];
    const actualSizes = shownA.layout.mode === 'fit'
      ? (shownA.layout.root as FreeBranch).sizes
      : (shownA.layout.rows[0]!.node as FreeBranch).sizes;
    expect(actualSizes).toEqual(expectedSizes);
    expect(shownA.panels?.b?.place).toEqual({ at: 'hidden' });
    expect(shownA.panels?.a).toBeUndefined();

    // Even when b is not in awayIds either, show a restores exact place and sizes without surfacing b.
    const droppedCtx: Ctx = { ...ctx, spec: { ...ctx.spec, panelIds: ['trend', 'a'] } };
    const shownADropped = applyCommand(hidden, { type: 'show', panelId: 'a' }, droppedCtx);
    expect(places(shownADropped.layout)).toEqual([[['trend'], ['a']]]);
    const droppedSizes = shownADropped.layout.mode === 'fit'
      ? (shownADropped.layout.root as FreeBranch).sizes
      : (shownADropped.layout.rows[0]!.node as FreeBranch).sizes;
    expect(droppedSizes).toEqual(expectedSizes);
    expect(shownADropped.panels).toBeUndefined();
  });

  it('still restores other hidden panels with sizes when another hidden panel has an unreadable slot', () => {
    const root = split('row', [400_000, 300_000, 200_000, 100_000], group('trend'), group('a'), group('b'), group('c'));
    const { spec, ctx, start, runFrom } = setup(['trend', 'a', 'b', 'c'], root);
    const hidden = runFrom(
      start,
      { type: 'hide', panelId: 'c' },
      { type: 'hide', panelId: 'a' },
      { type: 'hide', panelId: 'b' },
    );
    const withoutC = runFrom(start, { type: 'hide', panelId: 'c' });

    // (a) Corrupted slot stripped through readWorkspace: a and b still restore in any order with exact sizes, c stays hidden.
    const corruptedJson = preferences(hidden) as Record<string, unknown>;
    (corruptedJson.panels as Record<string, Record<string, unknown>>).c!.slot = { broken: true };
    const reloaded = readWorkspace(corruptedJson, spec, ctx);
    expect(reloaded.panels?.c?.slot).toBeUndefined();
    const backFromReload = runFrom(reloaded, { type: 'show', panelId: 'a' }, { type: 'show', panelId: 'b' });
    expect(backFromReload.layout).toEqual(withoutC.layout);
    expect(backFromReload.panels?.c?.place).toEqual({ at: 'hidden' });

    // (b) In-memory malformed slot object on c: show a still restores a and keeps b and c hidden with exact sizes.
    const malformedInMemory: WorkspaceState = {
      ...hidden,
      panels: {
        ...hidden.panels,
        c: { place: { at: 'hidden' }, slot: { broken: true } as unknown as Slot },
      },
    };
    const shownA = runFrom(malformedInMemory, { type: 'show', panelId: 'a' });
    expect(places(shownA.layout)).toEqual([[['trend'], ['a']]]);
    expect(shownA.panels?.b?.place).toEqual({ at: 'hidden' });
    expect(shownA.panels?.c?.place).toEqual({ at: 'hidden' });
    const shownAB = runFrom(shownA, { type: 'show', panelId: 'b' });
    expect(shownAB.layout).toEqual(withoutC.layout);
  });

  it('follows a neighbour that moved while the tab was hidden', () => {
    const root = split('row', [400_000, 300_000, 300_000], group('trend'), group('a', 'b'), group('c'));
    const { start, runFrom } = setup(['trend', 'a', 'b', 'c'], root);
    const moved = runFrom(
      start,
      { type: 'hide', panelId: 'b' },
      { type: 'move', panelId: 'a', target: { panelId: 'c', position: 'center' } },
      { type: 'show', panelId: 'b' },
    );
    expect(places(moved.layout)).toEqual([[['trend'], ['c', 'b', 'a']]]);
  });

  it('rejoins its tab group at the expected index when another panel was added to the group while hidden', () => {
    const root = split('row', [400_000, 300_000, 300_000], group('trend'), group('a', 'b', 'c'), group('d'));
    const { start, runFrom } = setup(['trend', 'a', 'b', 'c', 'd'], root);
    const back = runFrom(
      start,
      { type: 'hide', panelId: 'b' },
      { type: 'move', panelId: 'd', target: { panelId: 'a', position: 'center' } },
      { type: 'show', panelId: 'b' },
    );
    expect(places(back.layout)).toEqual([[['trend'], ['a', 'b', 'c', 'd']]]);
  });

  it('restores a fully hidden tab group to its original place and sizes in any reopen order', () => {
    const root = split('row', [400_000, 350_000, 250_000], group('trend'), group('a', 'b'), group('c'));
    const { start, runFrom } = setup(['trend', 'a', 'b', 'c'], root);
    const hidden = runFrom(start, { type: 'hide', panelId: 'a' }, { type: 'hide', panelId: 'b' });
    expect(places(hidden.layout)).toEqual([[['trend'], ['c']]]);

    // Reopen a first (hide order): the whole hidden group returns to the middle split with original sizes.
    const firstA = runFrom(hidden, { type: 'show', panelId: 'a' });
    expect(places(firstA.layout)).toEqual([[['trend'], ['a'], ['c']]]);
    const sizesA = firstA.layout.mode === 'fit'
      ? (firstA.layout.root as FreeBranch).sizes
      : (firstA.layout.rows[0]!.node as FreeBranch).sizes;
    expect(sizesA).toEqual([400_000, 350_000, 250_000]);
    expect(runFrom(firstA, { type: 'show', panelId: 'b' }).layout).toEqual(start.layout);

    // Reopen b first (reverse order): same structure and sizes.
    const firstB = runFrom(hidden, { type: 'show', panelId: 'b' });
    expect(places(firstB.layout)).toEqual([[['trend'], ['b'], ['c']]]);
    expect(geometryOf(runFrom(firstB, { type: 'show', panelId: 'a' }).layout)).toEqual(geometryOf(start.layout));
  });

  it('reopens in any order with exact sizes after a stored preference round trip (readWorkspace)', () => {
    const root = split('row', [400_000, 350_000, 250_000], group('trend'), group('a', 'b'), group('c'));
    const { spec, ctx, start, runFrom } = setup(['trend', 'a', 'b', 'c'], root);
    const hidden = runFrom(start, { type: 'hide', panelId: 'a' }, { type: 'hide', panelId: 'b' });
    // Reverse panel keys before JSON round-trip to simulate jsonb key reordering.
    const reloaded = readWorkspace(preferences(reorderPanelKeys(hidden, ['b', 'a'])), spec, ctx);
    const back = runFrom(reloaded, { type: 'show', panelId: 'a' }, { type: 'show', panelId: 'b' });
    expect(geometryOf(back.layout)).toEqual(geometryOf(start.layout));
  });

  it('leaves departures and stage restoration results unchanged', () => {
    const root = split('row', [400_000, 350_000, 250_000], group('trend'), group('a', 'b'), group('c'));
    const { spec, ctx, start, runFrom } = setup(['trend', 'a', 'b', 'c'], root);
    const marked: WorkspaceState = { ...start, memory: { marked: ['a', 'b'] } };

    // Sequential departures across two stage changes: departing b drops a's stale tab departure and keeps only b.
    const withoutA = applyCommand(marked, { type: 'stage' }, { ...ctx, spec: { ...spec, panelIds: ['trend', 'b', 'c'] } });
    expect(withoutA.memory?.departures?.map(record => record.panelId)).toEqual(['a']);
    const withoutAB = applyCommand(withoutA, { type: 'stage' }, { ...ctx, spec: { ...spec, panelIds: ['trend', 'c'] } });
    expect(withoutAB.memory?.departures?.map(record => record.panelId)).toEqual(['b']);

    // Returning only 'a' via stage departures does NOT run hidden-slot search: 'a' falls back to the primary group.
    const onlyA = applyCommand(withoutAB, { type: 'stage' }, { ...ctx, spec: { ...spec, panelIds: ['trend', 'a', 'c'] } });
    expect(places(onlyA.layout)).toEqual([[['trend', 'a'], ['c']]]);

    // Modifying the surviving tab group [b] -> [b, c] invalidates a's departure (findMatchingNode stays strict, unlike hidden tab fallback).
    const mutated = applyCommand(withoutA, { type: 'move', panelId: 'c', target: { panelId: 'b', position: 'center' } }, { ...ctx, spec: { ...spec, panelIds: ['trend', 'b', 'c'] } });
    expect(mutated.memory?.departures ?? []).toEqual([]);
    const backAfterMutate = runFrom(mutated, { type: 'stage' });
    expect(places(backAfterMutate.layout)).toEqual([[['trend', 'a'], ['b', 'c']]]);

    // Unchanged surviving layout still restores exact original geometry through departures.
    const backUnchanged = runFrom(withoutA, { type: 'stage' });
    expect(geometryOf(backUnchanged.layout)).toEqual(geometryOf(start.layout));
  });
});


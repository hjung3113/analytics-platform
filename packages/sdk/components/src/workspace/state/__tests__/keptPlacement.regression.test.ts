import { describe, expect, it } from 'vitest';
import { sumWeights } from '../../../dock/engine/shares';
import { groups, type FreeBranch, type FreeGroup, type FreeNode, type Layout } from '../../../dock/engine/tree';
import { applyCommand } from '../commands';
import { readWorkspace } from '../read';
import { layoutForDisplay, layoutRows } from '../rows';
import { openScope } from '../scope';
import { standaloneWorkspaceKeys } from '../storage';
import { readRawRecord, writeRawBaseRecord } from './seedStorage';
import type { Ctx, WorkspaceSpec, WorkspaceState } from '../types';

const group = (...panels: string[]): FreeGroup => ({ type: 'group', panels, active: panels[0]! });
const branch = (dir: 'row' | 'column', sizes: number[], ...children: FreeNode[]): FreeNode =>
  ({ type: 'branch', dir, sizes, children });
const ids = (layout: Layout) => (layout.mode === 'fit' ? groups(layout.root) : layout.rows.flatMap(({ node }) => groups(node)))
  .map(({ panels }) => panels);
const stage = (panelIds: string[], declarations: Partial<WorkspaceSpec> = {}): Ctx => ({
  spec: {
    panelIds, primaryId: 'trend', initialPreset: 'base', initialMode: 'fit', presets: [{ id: 'base', layout: group('trend') }],
    ...declarations,
  },
  viewport: null,
});
const fit = (root: FreeNode, memory?: WorkspaceState['memory']): WorkspaceState =>
  ({ version: 2, preset: 'base', layout: { mode: 'fit', root }, ...(memory ? { memory } : {}) });

/** Compare exact proportions without constraining the branch's unit scale. */
function proportions(node: FreeNode, expected: FreeNode): void {
  if (node.type !== 'branch' || expected.type !== 'branch') {
    expect(node).toEqual(expected);
    return;
  }
  expect(node.dir).toBe(expected.dir);
  expect(node.sizes).toHaveLength(expected.sizes.length);
  const actualTotal = BigInt(sumWeights(node.sizes));
  const expectedTotal = BigInt(sumWeights(expected.sizes));
  expect(node.sizes.map((size) => BigInt(size) * expectedTotal))
    .toEqual(expected.sizes.map((size) => BigInt(size) * actualTotal));
  expect(node.children).toHaveLength(expected.children.length);
  node.children.forEach((child, index) => proportions(child, expected.children[index]!));
}

const root = (state: WorkspaceState): FreeNode => {
  if (state.layout.mode !== 'fit') throw new Error('Expected a fitted layout');
  return state.layout.root;
};

function stored(state: WorkspaceState, ctx: Ctx): WorkspaceState {
  const keys = standaloneWorkspaceKeys('3548-placement');
  const wire = new Map<string, string>();
  const storage = { getItem: (key: string) => wire.get(key) ?? null, setItem: (key: string, value: string) => { wire.set(key, value); } };
  writeRawBaseRecord(storage, keys, state);
  return openScope(ctx, readRawRecord(storage, keys)).state;
}
/** What a state stores: a reopening gives the limits anew. */
const asStored = (state: WorkspaceState): unknown => JSON.parse(JSON.stringify(state));

describe.each([
  { path: 'live', read: (state: WorkspaceState, ctx: Ctx) => applyCommand(state, { type: 'stage' }, ctx) },
  { path: 'stored', read: stored },
])('#3542 retained placement, $path reader', ({ read }) => {
  it('F3-1 restores only the last marked panel from a departed subtree', () => {
    const original = fit(branch('row', [40, 40, 20],
      group('trend'), branch('column', [50, 50], group('b'), branch('row', [50, 50], group('c'), group('d'))), group('other')),
    { marked: ['b', 'c', 'd'], receivers: { b: ['trend'], c: ['b'], d: ['trend'] } });
    const away = read(original, stage(['trend', 'other']));
    proportions(root(away), branch('row', [80, 20], group('trend'), group('other')));
    const back = read(away, stage(['trend', 'b', 'c', 'd', 'other']));
    proportions(root(back), branch('row', [40, 40, 20], group('trend', 'b', 'c'), group('d'), group('other')));
  });

  it('F4-1 simultaneous tab departures keep the last tab in tree order', () => {
    const original = fit(branch('row', [50, 50], group('trend'), group('a', 'b', 'other')),
      { marked: ['a', 'b'], receivers: { a: ['other'], b: ['other'] } });
    const away = read(original, stage(['trend', 'other']));
    const back = read(away, stage(['trend', 'other', 'b', 'a']));
    proportions(root(back), branch('row', [50, 50], group('trend', 'a'),
      { type: 'group', panels: ['b', 'other'], active: 'other' }));
  });

  it('keeps only the last placement across staggered departures', () => {
    const original = fit(branch('row', [25, 20, 15, 25, 15], ...['trend', 'b', 'd', 'e', 'f'].map((id) => group(id))),
      { marked: ['b', 'd'], receivers: { b: ['trend'], d: ['e'] } });
    const first = read(original, stage(['trend', 'd', 'e', 'f']));
    const away = read(first, stage(['trend', 'e', 'f']));
    proportions(root(away), branch('row', [45, 40, 15], group('trend'), group('e'), group('f')));
    const last = read(away, stage(['trend', 'd', 'e', 'f']));
    proportions(root(last), branch('row', [45, 15, 25, 15], group('trend'), group('d'), group('e'), group('f')));
    const context = stage(['trend', 'b', 'd', 'e', 'f']);
    const both = read(away, context);
    proportions(root(both), branch('row', [45, 15, 25, 15], group('trend', 'b'), group('d'), group('e'), group('f')));
    expect(both).toEqual(read(last, context));
  });

  it('keeps the resized recipient’s siblings unchanged when charging the recorded share', () => {
    const original = fit(branch('row', [40, 30, 30], group('trend'), group('d'), group('e')),
      { marked: ['d'], receivers: { d: ['e'] } });
    const away = read(original, stage(['trend', 'e']));
    proportions(root(away), branch('row', [40, 60], group('trend'), group('e')));
    const resized = { ...away, layout: fit(branch('row', [50, 50], group('trend'), group('e'))).layout };
    const back = read(resized, stage(['trend', 'd', 'e']));
    proportions(root(back), branch('row', [50, 30, 20], group('trend'), group('d'), group('e')));
  });

  it('F10-2 preserves each share across successive normalizations', () => {
    const original = branch('row', [50, 964_100, 35_850], group('trend'), group('a'), group('b'));
    const initial = fit(original, { marked: ['a'], receivers: { a: ['trend'] } });
    const away = read(initial, stage(['trend', 'b']));
    expect(root(away)).toEqual(branch('row', [964_150, 35_850], group('trend'), group('b')));
    expect(root(read(away, stage(['trend', 'a', 'b'])))).toEqual(original);
  });

  it('takes back a flattened recipient’s share across its live children', () => {
    const original = fit(branch('row', [30, 40, 30], group('d'),
      branch('column', [50, 50], group('gone'), branch('row', [60, 40], group('x'), group('y'))), group('trend')),
    { marked: ['d'], receivers: { d: ['x'] } });
    const away = read(original, stage(['x', 'y', 'trend']));
    proportions(root(away), branch('row', [42, 28, 30], group('x'), group('y'), group('trend')));
    const resized = { ...away, layout: fit(branch('row', [350, 140, 210], group('x'), group('y'), group('trend'))).layout };
    // Historical [30, 200 / 7, 80 / 7, 30] percent, at a scale where all weights are integral.
    const back = read(resized, stage(['x', 'y', 'trend', 'd']));
    proportions(root(back), branch('row', [210, 200, 80, 210], group('d'), group('x'), group('y'), group('trend')));
  });

  it('keeps tab fallback after an intervening catalog edit even if the old shape reappears', () => {
    const original = fit(branch('row', [40, 30, 30], group('trend'), group('d'), group('e')),
      { marked: ['d'], receivers: { d: ['e'] } });
    const away = read(original, stage(['trend', 'e']));
    const edited = read(away, stage(['trend', 'e', 'catalog']));
    const reverted = read(edited, stage(['trend', 'e']));
    expect(reverted.layout).toEqual(away.layout);
    proportions(root(read(reverted, stage(['trend', 'd', 'e']))), branch('row', [40, 60], group('trend', 'd'), group('e')));
  });

  it('restores the exact same grid through six split round trips', () => {
    const cases: [FreeNode, WorkspaceState['memory'], string[]][] = [
      [branch('row', [40, 30, 30], group('trend'), group('d'), group('e')), { marked: ['d'], receivers: { d: ['e'] } }, ['trend', 'e']],
      [branch('column', [40, 30, 30], group('trend'), group('d'), branch('row', [25, 75], group('e'), group('f'))), { marked: ['d'] }, ['trend', 'e', 'f']],
      [branch('row', [50, 50], group('trend'), branch('column', [40, 30, 30], group('e'), group('d'), group('f'))),
        { marked: ['d'], receivers: { d: ['f'] } }, ['trend', 'e', 'f']],
    ];
    for (const [original, memory, visible] of cases) {
      let state = fit(original, memory);
      for (let trip = 0; trip < 6; trip++) {
        state = read(read(state, stage(visible)), stage([...visible, 'd']));
        expect(root(state)).toEqual(original);
      }
    }
  });

  it.each([
    { order: 'shared member first', arrivals: ['b', 'x'] },
    { order: 'split first', arrivals: ['x', 'b'] },
  ])('C1 splits before a member of a shared row that changes in the same transition, $order', ({ arrivals }) => {
    const sharedRows = [{ id: 's', panels: ['a', 'b'] }];
    const initial = fit(branch('column', [60, 40], group('trend'), group('a')));
    const control = read(initial, stage(['trend', 'a', 'b'], { sharedRows }));
    const result = read(initial, stage(['trend', 'a', ...arrivals], { sharedRows, panelSplits: { x: { before: 'a', share: 300_000 } } }));
    proportions(root(control), branch('column', [50, 50], group('trend'), branch('row', [50, 50], group('a'), group('b'))));
    proportions(root(result), branch('column', [50, 50], group('trend'), branch('row', [15, 35, 50], group('x'), group('a'), group('b'))));
  });

  it.each([
    { order: 'shared member first', arrivals: ['b', 'x'] },
    { order: 'split first', arrivals: ['x', 'b'] },
  ])('C1 preserves the stack control rows with $order (I12)', ({ arrivals }) => {
    const initial: WorkspaceState = { version: 2, preset: 'base', layout: { mode: 'stack', rows: [
      { node: group('trend'), px: 480 }, { node: group('a'), px: 320 },
    ] } };
    const sharedRows = [{ id: 's', panels: ['a', 'b'] }];
    const control = read(initial, stage(['trend', 'a', 'b'], { sharedRows }));
    const result = read(initial, stage(['trend', 'a', ...arrivals], {
      sharedRows, panelSplits: { x: { before: 'a', share: 300_000 } },
    }));
    expect(layoutRows(result.layout).map(row => row.px)).toEqual([480, 320]);
    expect(layoutRows(result.layout).map(row => row.px)).toEqual(layoutRows(control.layout).map(row => row.px));
    proportions(layoutRows(control.layout)[1]!.node, branch('row', [50, 50], group('a'), group('b')));
    proportions(layoutRows(result.layout)[1]!.node, branch('row', [15, 35, 50], group('x'), group('a'), group('b')));
  });

  it('F9-1 restores the anchor of an incoming declaration', () => {
    const original = fit(branch('row', [60, 40], group('trend'), group('a')),
      { marked: ['a'], receivers: { a: ['trend'] } });
    const away = read(original, stage(['trend']));
    const back = read(away, stage(['trend', 'a', 'x'], { panelSplits: { x: { before: 'a', share: 250_000 } } }));
    expect(ids(back.layout)).toEqual([['trend'], ['x'], ['a']]);
  });

  it.each([
    { name: 'stack split-before', mode: 'stack', declarations: { panelSplits: { a: { before: 'trend', share: 250_000 } } } },
    { name: 'stack below', mode: 'stack', declarations: { below: ['a'] } },
    { name: 'stack shared row', mode: 'stack', declarations: { sharedRows: [{ id: 'a-row', panels: ['a'] }] } },
    { name: 'fit split-before', mode: 'fit', declarations: { panelSplits: { a: { before: 'trend', share: 250_000 } } } },
  ] as const)('F9-3 Delete keeps the tab fallback through $name', ({ mode, declarations }) => {
    const idsBefore = ['trend', 'a', 'b'];
    const memory = { marked: ['a', 'b'], receivers: { a: ['trend'], b: ['trend'] } };
    const original: WorkspaceState = mode === 'fit'
      ? fit(branch('row', [40, 30, 30], ...idsBefore.map((id) => group(id))), memory)
      : { version: 2, preset: 'base', layout: { mode: 'stack', rows: idsBefore.map((id, index) => ({
        node: { type: 'group', panels: [id], active: id }, px: index === 0 ? 400 : 300,
      })) }, memory };
    const reduced = stage(['trend', 'b'], { initialMode: mode });
    const away = read(original, reduced);
    expect(away.memory?.departures?.map(({ panelId }) => panelId)).toEqual(['a']);
    const deleted = applyCommand(away, { type: 'delete', panelId: 'b' }, reduced);
    const back = read(deleted, stage(['trend', 'a'], { ...declarations, initialMode: mode }));
    expect(ids(back.layout)).toEqual([['trend', 'a']]);
    expect(deleted.memory?.marked).toEqual(['a']);
    expect(deleted.memory?.departures ?? []).toEqual([]);
  });

  it('selects the first remaining tab when the active panel leaves the stage', () => {
    const original = fit({ type: 'group', panels: ['trend', 'a', 'b'], active: 'a' });
    expect(root(read(original, stage(['trend', 'b'])))).toEqual(group('trend', 'b'));
  });

  it('F9-6 restores tab order while keeping the live active tab', () => {
    const context = stage(['trend', 'a', 'b', 'c']);
    const original = fit(branch('row', [70, 30], group('trend'), group('a', 'b', 'c')),
      { marked: ['b'] });
    const reduced = stage(['trend', 'a', 'c']);
    const away = read(original, reduced);
    const active = applyCommand(away, { type: 'activate', panelId: 'c' }, reduced);
    const back = read(active, context);
    proportions(root(back), branch('row', [70, 30], group('trend'),
      { type: 'group', panels: ['a', 'b', 'c'], active: 'c' }));
  });

  it('F8-1 joins as a tab after an unmarked sibling leaves', () => {
    const original = fit(branch('row', [40, 30, 20, 10], group('trend'), group('a'), group('b'), group('c')),
      { marked: ['a'], receivers: { a: ['trend'] } });
    const away = read(original, stage(['trend', 'b', 'c']));
    const edited = read(away, stage(['trend', 'c']));
    const back = read(edited, stage(['trend', 'a', 'c']));
    expect(ids(back.layout)).toEqual([['trend', 'a'], ['c']]);
  });
});

describe('#3479 declared bottom-row pin commands', () => {
  const top = branch('row', [40, 60], group('selector'), group('trend'));

  it.each([
    { title: 'returns to the preset 60/40 bottom row', panels: ['trend', 'selector', 'detail'], sizes: [60, 40], declared: ['detail'] },
    { title: 'preserves the preset order and shares (R4-1)', panels: ['trend', 'selector', 'detail', 'kpi'], sizes: [50, 35, 15], declared: ['detail', 'kpi'] },
    { title: 'preserves the preset shares after hiding a row outside the preset (R4-2)', panels: ['trend', 'selector', 'detail', 'kpi'], sizes: [60, 40], declared: ['detail'] },
  ])('$title', ({ panels, sizes, declared }) => {
    const expected = branch('column', sizes, top, ...declared.map((id) => group(id)));
    const ctx = stage(panels, { below: panels.slice(2), presets: [{ id: 'base', layout: expected }] });
    let state = readWorkspace(undefined, ctx.spec, ctx);
    if (panels.includes('kpi') && !declared.includes('kpi')) {
      state = applyCommand(state, { type: 'hide', panelId: 'kpi' }, ctx);
    }
    state = applyCommand(state, { type: 'collapse', panelId: 'detail', edge: 'left' }, ctx);
    state = applyCommand(state, { type: 'peek', panelId: 'detail' }, ctx);
    state = applyCommand(state, { type: 'pinOpen', panelId: 'detail' }, ctx);
    proportions(root(state), expected);
  });
});

describe.each(['fit', 'stack'] as const)('K4 declared placements in %s', (mode) => {
  it.each(['split-before', 'below', 'shared'] as const)('keeps the %s declaration exact across six live and stored round trips', (placement) => {
    const declared: Partial<WorkspaceSpec> = { initialMode: mode };
    if (placement === 'split-before') declared.panelSplits = { detail: { before: 'a', share: 500_000 } };
    else if (placement === 'below') {
      declared.below = ['a', 'detail'];
      declared.panelSplits = { detail: { below: 300_000 } };
    } else {
      declared.sharedRows = [{ id: 'detail-row', panels: ['a', 'detail'] }];
    }
    const context = stage(['trend', 'a', 'detail'], declared);
    const reduced = stage(['trend', 'a'], declared);
    const first = branch('row', [40, 60], group('trend'), group('a'));
    const initial = fit(first);
    const away = applyCommand(initial, { type: 'mode', mode }, reduced);
    const original = applyCommand(away, { type: 'stage' }, context);
    expect(ids(original.layout)).toEqual(placement === 'split-before' ? [['trend'], ['detail'], ['a']] : [['trend'], ['a'], ['detail']]);
    let state = original;
    for (let trip = 0; trip < 6; trip++) {
      const left = applyCommand(state, { type: 'stage' }, reduced);
      expect(stored(state, reduced)).toEqual(left);
      const next = applyCommand(left, { type: 'stage' }, context);
      expect(stored(left, context)).toEqual(next);
      expect(next).toEqual(original);
      state = next;
    }
  });
});

describe.each(['fit', 'stack'] as const)('K4 marked layouts in %s', mode => {
  it.each([
    { kind: 'split' },
    { kind: 'tab' },
    { kind: 'flatten', features: { returnTo: 'slot' } },
  ] as const)('retains exact $kind geometry over six live and stored trips', test => {
    const { kind } = test;
    const features = 'features' in test ? test.features : undefined;
    const moving = 'd';
    const ctx = stage(['trend', 'a', 'b', 'c', moving], { initialMode: mode, features });
    ctx.viewport = { visible: 1000, fitBaseline: 900, oneRow: 500 };
    const reduced = stage(ctx.spec.panelIds.filter(id => id !== moving), { initialMode: mode, features });
    reduced.viewport = ctx.viewport;
    const tab = { type: 'group' as const, panels: ['a', moving, 'b'], active: 'b' };
    const row = kind === 'tab' ? branch('row', [71, 29], group('trend'), tab)
      : kind === 'flatten' ? branch('row', [60, 40], group('trend'),
        branch('column', [30, 70], group(moving), branch('row', [65, 35], group('a'), group('b'))))
        : branch('row', [40, 30, 30], group('trend'), group(moving), group('a', 'b'));
    const start: WorkspaceState = {
      version: 2, preset: 'base',
      layout: mode === 'fit' ? { mode, root: branch('column', [73, 27], row, group('c')) }
        : { mode, rows: [{ node: row as Extract<Layout, { mode: 'stack' }>['rows'][number]['node'], px: 538 }, { node: group('c'), px: 289 }] },
      memory: { marked: [moving], receivers: { [moving]: ['a'] } },
    };
    let state = readWorkspace(start, ctx.spec, ctx);
    const expected = state.layout;
    for (let trip = 1; trip <= 6; trip++) {
      const away = applyCommand(state, { type: 'stage' }, reduced);
      expect(stored(state, reduced), `trip ${trip} departure`).toEqual(away);
      state = applyCommand(away, { type: 'stage' }, ctx);
      expect(stored(away, ctx), `trip ${trip} arrival`).toEqual(state);
      expect(state.layout, `trip ${trip} layout`).toEqual(expected);
    }
  });

  it('returns a flattened slot as a tab (lead ruling: O-8, B2 slot unused until returnTo:\'slot\')', () => {
    const context = stage(['trend', 'a', 'b', 'c', 'd'], { initialMode: mode });
    const reduced = stage(['trend', 'a', 'b', 'c'], { initialMode: mode });
    context.viewport = reduced.viewport = { visible: 1000, fitBaseline: 900, oneRow: 500 };
    const row = branch('row', [60, 40], group('trend'),
      branch('column', [30, 70], group('d'), branch('row', [65, 35], group('a'), group('b'))));
    const original: WorkspaceState = {
      version: 2, preset: 'base',
      layout: mode === 'fit' ? { mode, root: branch('column', [73, 27], row, group('c')) }
        : { mode, rows: [{ node: row as Extract<Layout, { mode: 'stack' }>['rows'][number]['node'], px: 538 },
          { node: group('c'), px: 289 }] },
      memory: { marked: ['d'] },
    };
    const away = applyCommand(original, { type: 'stage' }, reduced);
    expect(away.memory?.departures?.[0]?.slot).toHaveProperty('flatten');
    expect(stored(original, reduced)).toEqual(away);
    const back = applyCommand(away, { type: 'stage' }, context);
    expect(stored(away, context)).toEqual(back);
    expect(ids(back.layout)).toEqual([['trend', 'd'], ['a'], ['b'], ['c']]);
    const survivor = back.layout.mode === 'stack' ? back.layout.rows[0]?.node : (back.layout.root as FreeBranch).children[0];
    expect(survivor).toMatchObject({ type: 'branch', dir: 'row', sizes: [180, 78, 42] });
    expect(back.memory?.departures ?? []).toEqual([]);
  });
});

const sweeps = {
  1: [20_001, 28_000],
  2: [31_001, 36_500],
} as const;
const sweep = process.env.WORKSPACE_PLACEMENT_SWEEP;
if (sweep === '1' || sweep === '2') {
  it(`checks exact credited split and stack lineage over sweep ${sweep}`, () => {
    const [first, last] = sweeps[sweep];
    for (let seed = first; seed <= last; seed++) {
      const mode = seed % 2 ? 'fit' : 'stack';
      const weight = (factor: number) => (seed * factor) % 503 + 1;
      const original = [weight(13), weight(29), weight(41)];
      const awayWeights = [original[0]!, original[1]! + original[2]!];
      const context = stage(['trend', 'a', 'b', 'aux'], { initialMode: mode });
      const reduced = stage(['trend', 'b', 'aux'], { initialMode: mode });
      const wrap = (node: FreeNode): Layout => {
        if (mode === 'fit') return { mode, root: branch('column', [14, 11], node, group('aux')) };
        if (node.type !== 'branch' || node.dir !== 'row') throw new Error('Expected split row');
        return { mode, rows: [{ node: { ...node, dir: 'row' }, px: 300 + weight(11) }, { node: group('aux'), px: 300 + weight(17) }] };
      };
      const start: WorkspaceState = {
        version: 2, preset: 'base',
        layout: wrap(branch('row', original, group('trend'), group('a'), group('b'))),
        memory: { marked: ['a'], receivers: { a: ['b'] } },
      };
      const away = applyCommand(start, { type: 'stage' }, reduced);
      const restored = applyCommand(away, { type: 'stage' }, context);
      if (JSON.stringify(away.layout) !== JSON.stringify(wrap(branch('row', awayWeights, group('trend'), group('b'))))) {
        throw new Error(`Seed ${seed} credited the wrong sibling or changed the row lineage`);
      }
      if (JSON.stringify(restored.layout) !== JSON.stringify(start.layout)
        || JSON.stringify(stored(start, reduced)) !== JSON.stringify(away)
        || JSON.stringify(stored(away, context)) !== JSON.stringify(restored)) {
        throw new Error(`Seed ${seed} differed on exact arrival or storage replay`);
      }
    }
  }, 60_000);
}

describe.each(['fit', 'stack'] as const)('F11-3 shared row order in %s', mode => {
  const declarations: Partial<WorkspaceSpec> = {
    initialMode: mode,
    below: ['bottom'],
    sharedRows: [{ id: 'a-row', panels: ['a'] }, { id: 'b-row', panels: ['b'] }],
  };
  const ids = ['trend', 'bottom', 'a', 'b'];
  const expected = [['trend'], ['bottom'], ['a'], ['b']];
  const before = stage(ids.slice(0, 3), declarations);
  const next = stage(ids, declarations);
  const start: WorkspaceState = {
    version: 2, preset: 'base',
    layout: mode === 'fit' ? { mode, root: branch('column', [50, 30, 20], ...ids.slice(0, 3).map(id => group(id))) }
      : { mode, rows: ids.slice(0, 3).map((id, index) => ({ node: group(id), px: [460, 310, 240][index] })) },
    memory: { marked: ['bottom'] },
  };

  it('keeps the existing predecessor on a stage arrival', () => {
    const live = applyCommand(start, { type: 'stage' }, next);
    expect(layoutGroups(live.layout)).toEqual(expected);
    expect(asStored(stored(start, next))).toEqual(asStored(live));
  });

  it('keeps the existing predecessor when showing the hidden row from the workspace', () => {
    const hidden = readWorkspace({ ...start, panels: { b: { place: { at: 'hidden' } } } }, next.spec, next);
    expect(layoutGroups(applyCommand(hidden, { type: 'show', panelId: 'b' }, next).layout)).toEqual(expected);
    expect(layoutGroups(readWorkspace(start, before.spec, before).layout)).toEqual(expected.slice(0, 3));
  });
});

function layoutGroups(layout: Layout) {
  return (layout.mode === 'fit' ? groups(layout.root) : layout.rows.flatMap(({ node }) => groups(node))).map(group => group.panels);
}

it('F11-2 keeps exact remaining fit shares after a declaration disappears', () => {
  const start = fit(branch('column', [50, 30, 20], group('trend'), group('a'), group('b')));
  start.sharedRows = { 'a-row': { share: { w: 30, of: 100 } }, 'b-row': { share: { w: 20, of: 100 } } };
  const next = stage(['trend', 'a'], { sharedRows: [{ id: 'a-row', panels: ['a'] }] });
  const live = applyCommand(start, { type: 'stage' }, next);
  proportions(root(live), branch('column', [625, 375], group('trend'), group('a')));
  expect(asStored(stored(start, next))).toEqual(asStored(live));
});

it('F11-2 retains the surviving fixed stack height when a declared row disappears (D3)', () => {
  const start: WorkspaceState = { version: 2, preset: 'base', layout: { mode: 'stack', rows: [
    { node: group('trend'), px: 500 }, { node: group('b'), px: 300 },
  ] } };
  const next = stage(['trend']);
  const live = applyCommand(start, { type: 'stage' }, next);
  expect(live.layout).toEqual({ mode: 'stack', rows: [{ node: group('trend'), px: 500 }] });
  expect(asStored(stored(start, next))).toEqual(asStored(live));
});

describe.each(['fit', 'stack'] as const)('shared-row preservation in %s', mode => {
  function layout(nodes: FreeNode[]): WorkspaceState {
    if (mode === 'fit') return fit(branch('column', [60, 40], ...nodes));
    return { version: 2, preset: 'base', layout: { mode, rows: nodes.map((node, index) => {
      if (node.type === 'branch' && node.dir !== 'row') throw new Error('Expected stack row');
      return { node: node.type === 'group' ? node : { ...node, dir: 'row' }, px: 460 - index * 150 };
    }) } };
  }

  function verify(result: WorkspaceState, expected: FreeNode[], heights: number[]) {
    const rows = layoutRows(result.layout);
    expect(rows).toHaveLength(expected.length);
    rows.forEach((row, index) => proportions(row.node, expected[index]!));
    if (mode === 'stack') expect(rows.map(row => row.px)).toEqual(heights);
  }

  describe.each([
    { path: 'live', read: (state: WorkspaceState, ctx: Ctx) => applyCommand(state, { type: 'stage' }, ctx) },
    { path: 'stored', read: stored },
  ])('$path', ({ read }) => {
    describe.each(['stage', 'show'] as const)('%s', path => {
      function arrive(before: WorkspaceState, existing: string[], sharedRows: WorkspaceSpec['sharedRows']) {
        const ctx = stage([...existing, 'new'], { sharedRows });
        ctx.viewport = { visible: 2000, fitBaseline: 850, oneRow: 850 };
        if (path === 'stage') return read(before, ctx);
        const hidden = read({ ...before, panels: { new: { place: { at: 'hidden' } } } }, ctx);
        return applyCommand(hidden, { type: 'show', panelId: 'new' }, ctx);
      }

      it.each(['affected', 'unrelated'] as const)('keeps a dragged survivor outside its %s shared row', scope => {
        const shared = scope === 'affected'
          ? [{ id: 'signals', panels: ['dragged', 'peer', 'new'] }]
          : [{ id: 'detached', panels: ['dragged'] }, { id: 'signals', panels: ['peer', 'new'] }];
        const top = group('trend', 'dragged');
        const before = { ...layout([top, group('peer')]), memory: { marked: ['dragged'] } };
        const after = arrive(before, ['trend', 'dragged', 'peer'], shared);
        verify(after, [top, branch('row', [50, 50], group('peer'), group('new'))], [460, 310]);
      });

      it('keeps unrelated mixed-row order and local widths', () => {
        const shared = [{ id: 'mixed', panels: ['peer'] }, { id: 'arrival', panels: ['new'] }];
        const mixed = branch('row', [37, 63], group('ordinary'), group('peer'));
        const before = layout([group('trend'), mixed]);
        verify(arrive(before, ['trend', 'ordinary', 'peer'], shared), [group('trend'), mixed, group('new')], [460, 310, 360]);
      });
    });

    it('keeps a same-row peer in the slot reserved by a successful return', () => {
      const sharedRows = [{ id: 'signals', panels: ['peer', 'new'] }];
      const restored = branch('row', [60, 40], group('peer'), group('returning'));
      const before = { ...layout([group('trend'), restored]), memory: { marked: ['returning'], receivers: { returning: ['peer'] } } };
      const away = read(before, stage(['trend', 'peer'], { sharedRows }));
      const ctx = stage(['trend', 'peer', 'returning', 'new'], { sharedRows });
      ctx.viewport = { visible: 2000, fitBaseline: 850, oneRow: 850 };
      verify(read(away, ctx), [group('trend'), restored, group('new')], [460, 310, 360]);
    });
  });
});

describe.each([
  { path: 'live', read: (state: WorkspaceState, ctx: Ctx) => applyCommand(state, { type: 'stage' }, ctx), seen: (state: WorkspaceState): unknown => state },
  { path: 'stored', read: stored, seen: asStored },
])('$path repeat reads of shared rows', ({ read, seen }) => {
  it.each([
    { seed: 47296, width: 54, mode: 'fit' },
    { seed: 47297, width: 55, mode: 'stack' },
  ] as const)('keeps the first read JSON-exact for seed $seed', ({ width, mode }) => {
    const declarations: Partial<WorkspaceSpec> = {
      below: ['z', 'b'], sharedRows: [{ id: 'one', panels: ['q'] }, { id: 'two', panels: ['x', 'y'] }],
      panelSplits: { z: { below: width * 10_000 }, b: { below: 280_000 },
        n: { before: 'z', share: 280_000 }, o: { before: 'n', share: 400_000 } },
    };
    const mixed = stage(['trend', 'x', 'u', 'q', 'y', 'z', 'tab', 'b', 'n', 'o'], declarations);
    const bulk = stage(['trend', 'b', 'q'], declarations);
    const nodes = [group('trend'), { type: 'branch' as const, dir: 'row' as const, sizes: [width, 100 - width], children: [group('u'), group('q')] }, group('b')];
    const initial: WorkspaceState = {
      version: 2, preset: 'base',
      layout: mode === 'fit' ? { mode, root: branch('column', [50, 32, 18], ...nodes) } : { mode, rows: nodes.map(node => ({ node })) },
      sharedRows: { one: { share: { w: 19, of: 100 }, height: 430 }, two: { widths: { y: 63, x: 20 } } },
    };
    const withMixedRow = read(initial, mixed);
    const departed = read(read(withMixedRow, mixed), bulk);
    for (const [first, context] of [[withMixedRow, mixed], [departed, bulk]] as const) {
      const repeat = read(first, context);
      expect.soft(JSON.stringify(repeat)).toBe(JSON.stringify(first));
      expect(seen(repeat)).toEqual(seen(first));
      expect(layoutForDisplay(repeat, context, 250)).toEqual(layoutForDisplay(first, context, 250));
    }
  });
});

describe.each([
  { path: 'live', read: (state: WorkspaceState, ctx: Ctx) => applyCommand(state, { type: 'stage' }, ctx) },
  { path: 'stored', read: stored },
])('$path stage reconciliation', ({ read }) => {
  it('uses the shared row when one arrival also declares a split-before slot', () => {
    const ctx = stage(['trend', 'y'], {
      sharedRows: [{ id: 'shared', panels: ['y'] }], panelSplits: { y: { before: 'trend', share: 300_000 } },
    });
    proportions(root(read(fit(group('trend')), ctx)), branch('column', [50, 50], group('trend'), group('y')));
  });

  it('renormalizes remembered widths when only two of three shared members are visible', () => {
    const initial = fit(branch('column', [65, 35], group('trend'), group('q')));
    initial.sharedRows = { one: { widths: { q: 18, x: 40, y: 42 } } };
    const ctx = stage(['trend', 'q', 'y'], { sharedRows: [{ id: 'one', panels: ['q', 'x', 'y'] }] });
    proportions(layoutRows(read(initial, ctx).layout)[1]!.node, branch('row', [30, 70], group('q'), group('y')));
  });

  it.each(['ordinary arrival', 'failed tracked return'] as const)('keeps a dependent split in tabs when its anchor is an %s', source => {
    const current = fit(group('trend'), source === 'failed tracked return' ? { marked: ['a'] } : undefined);
    const ctx = stage(['trend', 'a', 'x'], { panelSplits: { x: { before: 'a', share: 300_000 } } });
    const result = read(current, ctx);
    expect(root(result)).toEqual(group('trend', 'a', 'x'));
    expect(result.memory?.departures).toBeUndefined();
  });

  it.each([true, false])('F9-1 restores before an ordinary arrival with unrelated declaration=%s', declared => {
    const initial = fit(branch('column', [70, 30], branch('row', [50, 30, 20], group('trend'), group('a'), group('b')), group('q')),
      { marked: ['a'], receivers: { a: ['trend'] } });
    const away = read(initial, stage(['trend', 'b', 'q']));
    const back = read(away, declared
      ? stage(['trend', 'a', 'b', 'q', 'x', 'y'], { panelSplits: { y: { before: 'q', share: 250_000 } } })
      : stage(['trend', 'a', 'b', 'q', 'x']));
    const layout = root(back);
    if (layout.type !== 'branch') throw new Error('Expected column rows');
    proportions(layout.children[0]!, branch('row', [50, 30, 20], group('trend', 'x'), group('a'), group('b')));
    expect(ids(back.layout)).toEqual([['trend', 'x'], ['a'], ['b'], ...(declared ? [['y']] : []), ['q']]);
  });

  it.each(['fit', 'stack'] as const)('F10-1 preserves the restored row during a shared arrival in %s', mode => {
    const sharedRows = [{ id: 'one', panels: ['q'] }, { id: 'two', panels: ['y'] }];
    const split = { type: 'branch' as const, dir: 'row' as const, sizes: [60, 40], children: [group('q'), group('a')] };
    const start: WorkspaceState = {
      version: 2, preset: 'base',
      layout: mode === 'fit' ? { mode, root: branch('column', [60, 40], group('trend'), split) }
        : { mode, rows: [{ node: group('trend'), px: 460 }, { node: split, px: 310 }] },
      memory: { marked: ['a'], receivers: { a: ['q'] } },
    };
    const away = read(start, stage(['trend', 'q'], { sharedRows }));
    const returned = read(away, stage(['trend', 'q', 'a'], { sharedRows }));
    proportions(layoutRows(returned.layout)[1]!.node, split);
    for (const ordinary of [[], ['x']]) {
      const ctx = stage(['trend', ...ordinary, 'q', 'a', 'y'], { sharedRows });
      ctx.viewport = { visible: 2000, fitBaseline: 850, oneRow: 850 };
      const result = read(away, ctx);
      const rows = layoutRows(result.layout);
      expect(rows).toHaveLength(3);
      expect(rows[0]!.node).toEqual(group('trend', ...ordinary));
      proportions(rows[1]!.node, layoutRows(returned.layout)[1]!.node);
      expect(rows[2]!.node).toEqual(group('y'));
      if (mode === 'stack') expect(rows.map(row => row.px)).toEqual([460, 310, 360]);
    }
  });
});

const PRIMARY = 'trend';
const modes = ['fit', 'stack'] as const;
const row = (sizes: number[], ...children: FreeNode[]) => ({
  type: 'branch' as const, dir: 'row' as const, sizes, children,
});
const column = (sizes: number[], ...children: FreeNode[]) => branch('column', sizes, ...children);
const nodes = (state: WorkspaceState) => layoutRows(state.layout).map(({ node }) => node);
const sharedRows = [{ id: 'one', panels: ['q'] }, { id: 'two', panels: ['y'] }];
const reconcileReaders = [
  { reader: 'live', read: (state: WorkspaceState, ctx: Ctx) => applyCommand(state, { type: 'stage' }, ctx) },
  { reader: 'serialized', read: stored },
];

function reconcileFixture(root: FreeNode, receivers: Record<string, string>, mode: Layout['mode'], heights?: number[]): WorkspaceState {
  const layout = { mode: 'fit', root } as const;
  const memory = { marked: Object.keys(receivers), receivers: Object.fromEntries(
    Object.entries(receivers).map(([panelId, recipient]) => [panelId, [recipient]]),
  ) };
  if (mode === 'fit') return { ...fit(root), memory };
  return {
    version: 2, preset: 'base', memory,
    layout: { mode, rows: layoutRows(layout).map((row, index) => heights ? { ...row, px: heights[index]! } : row) },
  };
}

describe.each(reconcileReaders)('$reader repayment uses exact stored shares', ({ read }) => {
  it('restores the same slot at the integer cutoff witness', () => {
    const original = row([50, 240_000, 759_950], group(PRIMARY), group('a'), group('b'));
    const ctx = stage([PRIMARY, 'b']);
    const away = read(reconcileFixture(original, { a: PRIMARY }, 'fit'), ctx);
    const resized = readWorkspace({
      version: 2, preset: 'base', layout: { mode: 'fit', root: row([240_050, 759_950], group(PRIMARY), group('b')) },
    }, ctx.spec, ctx);
    expect(root(resized)).toEqual(row([240_050, 759_950], group(PRIMARY), group('b')));
    expect(root(read({ ...away, layout: resized.layout }, stage([PRIMARY, 'a', 'b'])))).toEqual(original);
  });

  it('floors the recipient at one unit and debits both other siblings in proportion', () => {
    const original = row([50, 240_000, 400_000, 359_950], group(PRIMARY), group('a'), group('b'), group('c'));
    const away = read(reconcileFixture(original, { a: PRIMARY }, 'fit'), stage([PRIMARY, 'b', 'c']));
    const resized = fit(row([239_550, 400_500, 359_950], group(PRIMARY), group('b'), group('c')));
    // 451 units remain unpaid after the recipient leaves one. The first donor pays 238 by cumulative nearest-integer division.
    const back = read({ ...away, layout: resized.layout }, stage([PRIMARY, 'a', 'b', 'c']));
    expect(root(back)).toEqual(row([1, 240_000, 400_262, 359_737], ...original.children));
  });
});

it('explicit show consumes a fallback and keeps the panel in the primary group', () => {
  const ctx = stage([PRIMARY, 'a', 'q'], {
    presets: [{ id: 'base', layout: row([70, 30], group(PRIMARY), group('q', 'a')) }],
  });
  const hidden: WorkspaceState = {
    ...fit(row([70, 30], group(PRIMARY), group('q')), { marked: ['a'], receivers: { a: ['q'] } }),
    panels: { a: { place: { at: 'hidden' } } },
  };
  const shown = applyCommand(hidden, { type: 'show', panelId: 'a' }, ctx);
  expect(root(shown)).toEqual(row([70, 30], group(PRIMARY, 'a'), group('q')));
  expect(shown.memory?.receivers?.a).toBeUndefined();
  expect(shown.panels).toBeUndefined();
});

/** Seed-local randomness keeps each generator case independently replayable. */
function randomFrom(seed: number) {
  let state = seed;
  return (limit: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return (state >>> 8) % limit;
  };
}

const seeds = Array.from({ length: 40 }, (_, index) => 15001 + index);

describe.each(reconcileReaders)('$reader generated stage invariants', ({ read }) => {
  it.each(modes)('repeat-read stability in %s preserves restored positions and consumes fallback once', mode => {
    for (const seed of seeds) {
      const random = randomFrom(seed);
      const width = 20 + random(60);
      const rows = seed % 2 === 0 ? [420 + random(100), 250 + random(100)] : undefined;
      const split = row([width, 100 - width], group('q'), group('a'));
      const original = reconcileFixture(column([60, 40], group(PRIMARY), split), { a: 'q' }, mode, rows);
      const away = read(original, stage([PRIMARY, 'q'], { sharedRows }));
      const spec = stage([PRIMARY, 'fallback', 'q', 'a', 'y', 'x', 'chain', 'below'], {
        sharedRows,
        panelSplits: { fallback: { before: PRIMARY, share: 250_000 }, x: { before: 'a', share: 200_000 }, chain: { before: 'x', share: 300_000 } },
        below: ['below'],
      });
      const once = read({ ...away, memory: { ...away.memory, marked: [...away.memory?.marked ?? [], 'fallback'],
        receivers: { ...away.memory?.receivers, fallback: [PRIMARY] } } }, spec);
      const twice = read(once, spec);
      try {
        expect(nodes(once)[0]).toEqual(group(PRIMARY, 'fallback'));
        expect(once.memory?.receivers?.fallback).toBeUndefined();
        expect(once.memory?.departures?.find(record => record.panelId === 'fallback')).toBeUndefined();
        expect(twice).toEqual(once);
        expect(JSON.stringify(twice)).toBe(JSON.stringify(once));
      } catch (cause) {
        throw new Error(`Repeat-read stability failed at seed ${seed}`, { cause });
      }
    }
  });

  it.each(modes)('unrelated-arrival invariance in %s preserves existing branches beside a new shared row', mode => {
    for (const seed of seeds) {
      const random = randomFrom(seed);
      const width = 15 + random(70);
      const rows = seed % 2 === 0 ? [420 + random(100), 250 + random(100)] : undefined;
      const original = reconcileFixture(column([60, 40], group(PRIMARY), row([width, 100 - width], group('q'), group('a'))), { a: 'q' }, mode, rows);
      const declarations = { sharedRows, below: ['below'], panelSplits: { below: { below: (15 + random(25)) * 10_000 } } };
      const away = read(original, stage([PRIMARY, 'q'], declarations));
      const common = [PRIMARY, 'x', 'q', 'a', 'below'];
      const alone = read(away, stage(common, declarations));
      const arrived = read(away, stage([...common.slice(0, 2), 'y', ...common.slice(2)], declarations));
      try {
        const positions = nodes(arrived).filter(node => JSON.stringify(node) !== JSON.stringify(group('y')));
        const control = nodes(alone);
        expect(positions).toHaveLength(control.length);
        positions.forEach((node, index) => proportions(node, control[index]!));
      } catch (cause) {
        throw new Error(`Unrelated shared arrival changed a branch at seed ${seed}`, { cause });
      }
    }
  });

  it.each(modes)('F9-1 unrelated-arrival invariance in %s prevents an early ordinary tab join', mode => {
    for (const seed of seeds) {
      const random = randomFrom(seed);
      const width = 20 + random(60);
      const rows = seed % 2 === 0 ? [410 + random(100), 280 + random(100)] : undefined;
      const trio = row([width, width, 200 - 2 * width], group(PRIMARY), group('a'), group('b'));
      const original = reconcileFixture(column([70, 30], trio, group('q')), { a: PRIMARY }, mode, rows);
      const away = read(original, stage([PRIMARY, 'b', 'q']));
      const arrivals = [PRIMARY, 'x', 'b', 'q', 'a'];
      const alone = read(away, stage(arrivals));
      const separate = read(away, stage([...arrivals, 'y'], { panelSplits: { y: { before: 'q', share: (15 + random(50)) * 10_000 } } }));
      try {
        const expected = { ...trio, children: [group(PRIMARY, 'x'), group('a'), group('b')] };
        proportions(nodes(alone)[0]!, expected);
        proportions(nodes(separate)[0]!, expected);
      } catch (cause) {
        throw new Error(`Unrelated split arrival changed ordinary-tab handling at seed ${seed}`, { cause });
      }
    }
  });
});

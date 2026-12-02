import { describe, expect, it } from 'vitest';
import type { DockNode } from '../../dock/schema';
import { showPanel, updateWorkspacePanels, type WorkspaceSpec, type WorkspaceState } from '../workspaceState';
import { readWorkspaceState, writeWorkspaceState } from '../workspaceStorage';

type Branch = Extract<DockNode, { type: 'branch' }>;
type Mode = 'fit' | 'stack';

const PRIMARY = 'trend';
const ROUNDING_TOLERANCE = 1e-8;
const REPAYMENT_TOLERANCE = 1e-11;
const NEW_ROW_PX = 360;
const modes = ['fit', 'stack'] as const;
const group = (...panels: string[]): DockNode => ({ type: 'group', panels, active: panels[0]! });
const branch = (dir: Branch['dir'], sizes: number[], ...children: DockNode[]): Branch => ({ type: 'branch', dir, sizes, children });
const row = (sizes: number[], ...children: DockNode[]) => branch('row', sizes, ...children);
const column = (sizes: number[], ...children: DockNode[]) => branch('column', sizes, ...children);

function stage(panelIds: readonly string[], declarations: Pick<WorkspaceSpec, 'sharedRows' | 'panelSplits' | 'below'> = {}): WorkspaceSpec {
  return { panelIds, primaryId: PRIMARY, initialPreset: 'base', presets: [{ id: 'base', layout: group(PRIMARY) }], ...declarations };
}

function saved(layout: DockNode, movedPanels?: WorkspaceState['movedPanels'], mode: Mode = 'fit', rows?: number[]): WorkspaceState {
  return { v: 1, preset: 'base', hidden: [], layout, movedPanels, ...(mode === 'stack' ? { mode, rows } : {}) };
}

function stored(state: WorkspaceState, spec: WorkspaceSpec) {
  let wire = '';
  const storage = {
    getItem: () => wire,
    setItem: (_key: string, value: string) => { wire = value; },
  };
  writeWorkspaceState('workspace', state, storage, { sharedRows: Boolean(spec.sharedRows?.length) });
  return { wire, read: () => readWorkspaceState('workspace', spec, storage)! };
}

const readers = [
  { reader: 'live', read: (state: WorkspaceState, spec: WorkspaceSpec) => updateWorkspacePanels(state, spec, []) },
  { reader: 'serialized', read: (state: WorkspaceState, spec: WorkspaceSpec) => stored(state, spec).read() },
];

function expectShares(actual: readonly number[], expected: readonly number[], tolerance = ROUNDING_TOLERANCE) {
  expect(actual).toHaveLength(expected.length);
  actual.forEach((share, index) => expect(Math.abs(share - expected[index]!)).toBeLessThan(tolerance));
}

function expectTree(actual: DockNode, expected: DockNode) {
  if (actual.type === 'group' || expected.type === 'group') {
    expect(actual).toEqual(expected);
    return;
  }
  expect(actual.dir).toBe(expected.dir);
  expectShares(actual.sizes, expected.sizes);
  actual.children.forEach((child, index) => expectTree(child, expected.children[index]!));
}

/** Quantities are projected by the test from panel membership, independent of placement and row-sizing helpers. */
function topRows(node: DockNode): DockNode[] {
  return node.type === 'branch' && node.dir === 'column' ? node.children : [node];
}

function panelIds(node: DockNode): string[] {
  return node.type === 'group' ? node.panels : node.children.flatMap(panelIds);
}

function withoutRows(node: DockNode, excluded: readonly string[]): DockNode[] {
  return topRows(node).filter(child => !panelIds(child).every(id => excluded.includes(id)));
}

const sharedRows = [{ id: 'one', panels: ['q'] }, { id: 'two', panels: ['y'] }];

describe.each(readers)('$reader stage reconciliation', ({ read }) => {
  describe.each(modes)('%s', mode => {
    it.each(['shared-only', 'shared and ordinary'] as const)('F10-1 keeps a restored split with a %s arrival', arrivals => {
      const split = row([60, 40], group('q'), group('a'));
      const initial = saved(column([60, 40], group(PRIMARY), split), { a: 'q' }, mode, [460, 310]);
      const away = read(initial, stage([PRIMARY, 'q'], { sharedRows }));
      const returned = read(away, stage([PRIMARY, 'q', 'a'], { sharedRows }));
      const ordinary = arrivals === 'shared and ordinary' ? ['x'] : [];
      const withArrival = read(away, stage([PRIMARY, ...ordinary, 'q', 'a', 'y'], { sharedRows }));
      const rows = topRows(withArrival.layout);
      expect(rows).toHaveLength(3);
      expect(rows[0]).toEqual(group(PRIMARY, ...ordinary));
      expectTree(topRows(returned.layout)[1]!, split);
      expectTree(rows[1]!, topRows(returned.layout)[1]!);
      expect(rows[2]).toEqual(group('y'));
      expect(withArrival.rows).toEqual(mode === 'stack' ? [460, 310, NEW_ROW_PX] : undefined);
    });
  });

  it('uses the shared row when one arrival also declares a split-before slot', () => {
    const spec = stage([PRIMARY, 'y'], {
      sharedRows: [{ id: 'shared', panels: ['y'] }],
      panelSplits: { y: { before: PRIMARY, share: 30 } },
    });
    const result = read(saved(group(PRIMARY)), spec);
    expectTree(result.layout, column([50, 50], group(PRIMARY), group('y')));
  });

  it('renormalizes remembered widths when only two of three shared members are visible', () => {
    const input = saved(column([65, 35], group(PRIMARY), group('q')));
    const current = { ...input, sharedRowSizes: [{ id: 'one', widths: { q: 18, x: 40, y: 42 } }] };
    const spec = stage([PRIMARY, 'q', 'y'], { sharedRows: [{ id: 'one', panels: ['q', 'x', 'y'] }] });
    expectTree(topRows(read(current, spec).layout)[1]!, row([30, 70], group('q'), group('y')));
  });

  it.each(['ordinary arrival', 'failed tracked return'] as const)('keeps a dependent split in tabs when its anchor is an %s', source => {
    const current = { ...saved(group(PRIMARY)), ...(source === 'failed tracked return' && { tabOnReturn: ['a'] }) };
    const spec = stage([PRIMARY, 'a', 'x'], { panelSplits: { x: { before: 'a', share: 30 } } });
    const result = read(current, spec);
    expectTree(result.layout, group(PRIMARY, 'a', 'x'));
    expect(result.tabOnReturn).toBeUndefined();
  });

  it('F10-2 preserves every untouched share across successive normalizations', () => {
    const original = row([0.005, 96.41, 3.585], group(PRIMARY), group('a'), group('b'));
    const away = read(saved(original, { a: PRIMARY }), stage([PRIMARY, 'b']));
    const back = read(away, stage([PRIMARY, 'a', 'b']));
    expectTree(back.layout, original);
    expectShares((back.layout as Branch).sizes, original.sizes, REPAYMENT_TOLERANCE);
  });

  it.each([
    { name: 'normalization noise', deficit: 5e-10, recipient: 0.005, donor: 75.995 },
    { name: 'a real shortfall', deficit: 2e-9, recipient: 0.01, donor: 75.99 },
  ])('F10-2 distinguishes $name at the repayment cutoff', ({ deficit, recipient, donor }) => {
    const original = row([0.005, 24, 75.995], group(PRIMARY), group('a'), group('b'));
    const away = read(saved(original, { a: PRIMARY }), stage([PRIMARY, 'b']));
    const layout = row([24.005 - deficit, 75.995 + deficit], group(PRIMARY), group('b'));
    const back = read({ ...away, layout }, stage([PRIMARY, 'a', 'b']));
    expectTree(back.layout, row([recipient, 24, donor], ...original.children));
    expect(Math.abs((back.layout as Branch).sizes[0]! - recipient)).toBeLessThan(REPAYMENT_TOLERANCE);
  });

  it('F10-2 floors the resized recipient and debits both donors in proportion', () => {
    const original = row([0.005, 24, 40, 35.995], group(PRIMARY), group('a'), group('b'), group('c'));
    const away = read(saved(original, { a: PRIMARY }), stage([PRIMARY, 'b', 'c']));
    const donors = [40.05, 35.995];
    const layout = row([23.955, ...donors], group(PRIMARY), group('b'), group('c'));
    const back = read({ ...away, layout }, stage([PRIMARY, 'a', 'b', 'c']));
    const factor = 75.99 / 76.045;
    expectTree(back.layout, row([0.01, 24, ...donors.map(weight => weight * factor)], ...original.children));
  });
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

describe.each(readers)('$reader generated stage invariants', ({ read }) => {
  it.each(modes)('repeat-read stability in %s preserves restored positions and consumes fallback once', mode => {
    for (const seed of seeds) {
      const random = randomFrom(seed);
      const width = 20 + random(60);
      const rows = seed % 2 === 0 ? [420 + random(100), 250 + random(100)] : undefined;
      const split = row([width, 100 - width], group('q'), group('a'));
      const original = saved(column([60, 40], group(PRIMARY), split), { a: 'q' }, mode, rows);
      const away = read(original, stage([PRIMARY, 'q'], { sharedRows }));
      const spec = stage([PRIMARY, 'fallback', 'q', 'a', 'y', 'x', 'chain', 'below'], {
        sharedRows,
        panelSplits: { fallback: { before: PRIMARY, share: 25 }, x: { before: 'a', share: 20 }, chain: { before: 'x', share: 30 } },
        below: ['below'],
      });
      const once = read({ ...away, tabOnReturn: ['fallback'] }, spec);
      const twice = read(once, spec);
      try {
        expect(topRows(once.layout)[0]).toEqual(group(PRIMARY, 'fallback'));
        expect(once.tabOnReturn).toBeUndefined();
        expectTree(twice.layout, once.layout);
        expect(twice.rows).toEqual(once.rows);
        const memory = (state: WorkspaceState) => {
          const { layout: _layout, ...rest } = JSON.parse(stored(state, spec).wire) as WorkspaceState;
          return rest;
        };
        expect(memory(twice)).toEqual(memory(once));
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
      const original = saved(column([60, 40], group(PRIMARY), row([width, 100 - width], group('q'), group('a'))), { a: 'q' }, mode, rows);
      const declarations = { sharedRows, below: ['below'], panelSplits: { below: { below: 15 + random(25) } } };
      const away = read(original, stage([PRIMARY, 'q'], declarations));
      const common = [PRIMARY, 'x', 'q', 'a', 'below'];
      const alone = read(away, stage(common, declarations));
      const arrived = read(away, stage([...common.slice(0, 2), 'y', ...common.slice(2)], declarations));
      try {
        const positions = withoutRows(arrived.layout, ['y']);
        const control = topRows(alone.layout);
        expect(positions).toHaveLength(control.length);
        positions.forEach((node, index) => expectTree(node, control[index]!));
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
      const trio = row([width / 2, width / 2, 100 - width], group(PRIMARY), group('a'), group('b'));
      const original = saved(column([70, 30], trio, group('q')), { a: PRIMARY }, mode, rows);
      const away = read(original, stage([PRIMARY, 'b', 'q']));
      const arrivals = [PRIMARY, 'x', 'b', 'q', 'a'];
      const alone = read(away, stage(arrivals));
      const separate = read(away, stage([...arrivals, 'y'], { panelSplits: { y: { before: 'q', share: 15 + random(50) } } }));
      try {
        const expected = { ...trio, children: [group(PRIMARY, 'x'), group('a'), group('b')] };
        expectTree(topRows(alone.layout)[0]!, expected);
        expectTree(topRows(separate.layout)[0]!, expected);
      } catch (cause) {
        throw new Error(`Unrelated split arrival changed ordinary-tab handling at seed ${seed}`, { cause });
      }
    }
  });
});

it('explicit show consumes a fallback and keeps the panel in the primary group', () => {
  const current = {
    ...saved(row([70, 30], group(PRIMARY), group('q'))),
    hidden: ['a'],
    tabOnReturn: ['a'],
  };
  const preset = { id: 'base', layout: row([70, 30], group(PRIMARY), group('q', 'a')) };
  const shown = showPanel(current, 'a', PRIMARY, preset);
  expectTree(shown.layout, row([70, 30], group(PRIMARY, 'a'), group('q')));
  expect(shown.tabOnReturn).toBeUndefined();
  expect(shown.hidden).toEqual([]);
});

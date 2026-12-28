import { describe, expect, it } from 'vitest';
import { column, group, row } from '../../dock/__tests__/harness';
import type { DockNode } from '../../dock/schema';
import { decodeV1Tree, encodeV1Tree } from '../../dock/percent';
import { topLevelRows } from '../../dock/displayModel';
import { panelOrder, type Layout } from '../../dock/engine/tree';
import { canMoveBelow as canMoveRightBelow, dockRoot, rowMinimumOf as minimumOf, rowPreferredOf as preferredOf, NEW_ROW_HEIGHT, ROW_MIN_HEIGHT } from '../../dock/workspaceGeometry';
import { applyCommand } from '../state/commands';
import { allocateStackRows, carryRows, clampRow as clampStackRow, drawnRows, fitRows, layoutWithRowPx } from '../state/rows';
import type { Command, Ctx, WorkspaceState } from '../state/types';

const root = (tree: DockNode) => decodeV1Tree(tree)!;
const ctx = (tree: DockNode, maximum: number, baseline = 900, oneRow = baseline, minimum = () => ROW_MIN_HEIGHT, preferred?: ReturnType<typeof preferredOf>): Ctx => ({
  spec: { panelIds: panelOrder(root(tree)), primaryId: panelOrder(root(tree))[0]!, presets: [], initialPreset: 'main', rowMinimum: minimum, rowPreferred: preferred },
  viewport: { visible: maximum, fitBaseline: baseline, oneRow },
});
const stack = (layout: Layout): WorkspaceState => ({ version: 2, preset: 'main', layout });
const rowsWithPx = (tree: DockNode, heights: number[] = []): Extract<Layout, { mode: 'stack' }> => ({
  mode: 'stack', rows: fitRows(root(tree)).map((row, index) => heights[index] === undefined ? row : { ...row, px: heights[index] }),
});
const px = (layout: Layout) => layout.mode === 'stack' ? layout.rows.map(row => row.px) : [];
/** The stored heights and, where the visible area limits one, the drawn ones. */
const drawnAndStored = (layout: Layout, { spec, viewport }: Ctx) => {
  const drawn = layout.mode === 'stack' ? drawnRows(layout.rows, spec, viewport!.visible).map(row => row.px) : [];
  return drawn.every((height, index) => height === px(layout)[index]) ? drawn : { stored: px(layout), drawn };
};
const rowMinimumOf = (panels: Parameters<typeof minimumOf>[0]) => (tree: DockNode) => minimumOf(panels)(root(tree));
const rowPreferredOf = (declared: Parameters<typeof preferredOf>[0], panels: Parameters<typeof preferredOf>[1], gap: number) => {
  const preferred = preferredOf(declared, panels, gap);
  return (node: DockNode) => preferred(root(node));
};
const clampRow = (height: number, low: number, high: number) => clampStackRow(height, root(group(['a'])), ctx(group(['a']), high, 900, 900, () => low));
const canMoveBelow = (tree: DockNode, panel: string) => canMoveRightBelow(root(tree), panel);

function enterRows(tree: DockNode, baseline: number, minimum: () => number, maximum: number, env?: { oneRow: number; preferred: ReturnType<typeof rowPreferredOf> }) {
  const state = stack(rowsWithPx(tree));
  const node = root(tree);
  const entering = node.type === 'branch' && node.dir === 'column' ? node.sizes : [1];
  const context = ctx(tree, maximum, baseline, env?.oneRow ?? Math.max(baseline, NEW_ROW_HEIGHT), minimum, env?.preferred);
  return drawnAndStored(layoutWithRowPx(allocateStackRows(state, context, { entering }), context), context);
}

function reconcileRows(from: DockNode, heights: number[], to: DockNode, minimum: () => number, maximum: number, created?: string, preferred?: ReturnType<typeof rowPreferredOf>) {
  const layout = carryRows(rowsWithPx(from, heights), rowsWithPx(to), ctx(to, maximum, 900, 900, minimum, preferred).spec, created);
  const context = ctx(to, maximum, 900, 900, minimum, preferred);
  return drawnAndStored(allocateStackRows(stack(layout), context).layout, context);
}

const editedRoot = (tree: DockNode, command: Command): DockNode => encodeV1Tree(dockRoot(applyCommand(stack(rowsWithPx(tree)), command, { ...ctx(tree, 900), viewport: null }).layout));
const movePanel = (tree: DockNode, panelId: string, target: { panelId: string; position: 'top' | 'bottom' | 'center' }) =>
  editedRoot(tree, { type: 'move', panelId, target });
const moveToNewRow = (tree: DockNode, panelId: string) => editedRoot(tree, { type: 'moveBelow', panelId });

const min200 = () => ROW_MIN_HEIGHT;
const ids = (tree: DockNode): string[] => (tree.type === 'group' ? tree.panels : tree.children.flatMap(ids));
const rowsOf = (tree: DockNode) => topLevelRows(tree).map(ids);

describe('topLevelRows', () => {
  it.each<[string, DockNode, string[][]]>([
    ['a root column is its children', column([50, 50], group(['a']), group(['b'])), [['a'], ['b']]],
    ['a root row is one row', row([50, 50], group(['a']), group(['b'])), [['a', 'b']]],
    ['a root group is one row', group(['a', 'b']), [['a', 'b']]],
  ])('%s', (_name, tree, expected) => { expect(rowsOf(tree)).toEqual(expected); });
});

describe('rowMinimumOf', () => {
  const minimums = new Map([['tall', { minHeight: 300 }], ['short', { minHeight: 100 }]]);
  it.each<[string, DockNode, number]>([
    ['a group floors at 200 (160 default + the 40px strip)', group(['plain']), 200],
    ['the tallest tab of a group plus one strip', group(['plain', 'tall']), 340],
    ['a small panel never goes under 200', group(['short']), 200],
    ['side by side takes the tallest part', row([50, 50], group(['plain']), group(['tall'])), 340],
    ['nested vertical splits add up with a strip each', column([50, 50], group(['tall']), group(['short'])), 340 + 140],
  ])('%s', (_name, tree, expected) => { expect(rowMinimumOf(minimums)(tree)).toBe(expected); });
});

describe('clampRow', () => {
  it.each([[500, 200, 700, 500], [100, 200, 700, 200], [900, 200, 700, 700], [900, 800, 700, 800]])('%i within [%i, %i] is %i (a minimum above the maximum wins)', (px, low, high, expected) => {
    expect(clampRow(px, low, high)).toBe(expected);
  });
});

describe('enterRows (fit -> stack)', () => {
  it.each<[string, DockNode, number, number, number[] | { stored: number[]; drawn: number[] }]>([
    ['row share x the fit height', column([40, 60], group(['a']), group(['b'])), 1000, 2000, [400, 600]],
    ['a short fit height is raised to rows x 360 first', column([50, 50], group(['a']), group(['b'])), 500, 2000, [360, 360]],
    ['a non-column root is one row of the fit height', row([50, 50], group(['a']), group(['b'])), 800, 2000, [800]],
    ['a root group is one row, at least 360', group(['a']), 100, 2000, [360]],
    ['a row is never drawn above the visible area', column([80, 20], group(['a']), group(['b'])), 2000, 700, { stored: [1600, 400], drawn: [700, 400] }],
    ['a row never goes under its minimum', column([5, 95], group(['a']), group(['b'])), 1000, 2000, [200, 950]],
  ])('%s', (_name, tree, baseline, maximum, expected) => { expect(enterRows(tree, baseline, min200, maximum)).toEqual(expected); });
});

describe('reconcileRows', () => {
  const two = column([50, 50], group(['a']), group(['b']));
  it.each<[string, DockNode, DockNode, number[], number[]]>([
    ['an activation or resize inside the rows changes nothing', two, column([30, 70], group(['a']), group(['b'])), [300, 500], [300, 500]],
    ['a new row below gets 360 and the others keep their px', two, column([40, 30, 30], group(['a']), group(['b']), group(['c'])), [300, 500], [300, 500, NEW_ROW_HEIGHT]],
    ['a row that loses its last panel is dropped and the others keep their px', column([34, 33, 33], group(['a']), group(['b']), group(['c'])), column([50, 50], group(['a']), group(['c'])), [300, 500, 420], [300, 420]],
    ['a row that keeps one of its panels keeps its px', column([50, 50], group(['a', 'x']), group(['b'])), column([50, 50], group(['a']), group(['b'])), [300, 500], [300, 500]],
    ['two rows merged into one keep the larger overlap first', two, group(['a', 'b']), [300, 500], [300]],
    ['a kept row is raised to its minimum, never lowered', column([50, 50], group(['a']), group(['b'])), column([50, 50], group(['a']), group(['b'])), [120, 500], [200, 500]],
  ])('%s', (_name, from, to, rows, expected) => { expect(reconcileRows(from, rows, to, min200, 700)).toEqual(expected); });

  describe('by provenance', () => {
    const three = column([30, 40, 30], group(['a']), group(['b', 'c', 'd']), group(['e']));

    it('a panel dropped above the first row is a new row; the row it left keeps its px and no survivor loses any', () => {
      const next = movePanel(three, 'b', { panelId: 'a', position: 'top' });
      expect(rowsOf(next)).toEqual([['b'], ['a'], ['c', 'd'], ['e']]);
      expect(reconcileRows(three, [300, 600, 400], next, min200, 800)).toEqual([NEW_ROW_HEIGHT, 300, 600, 400]);
    });

    it('a panel moved below from a row of its own: the new last row replaces the old one (net = new less removed)', () => {
      const stack = column([30, 40, 30], group(['a']), group(['b']), group(['c']));
      const next = moveToNewRow(stack, 'b');
      expect(rowsOf(next)).toEqual([['a'], ['c'], ['b']]);
      expect(reconcileRows(stack, [300, 500, 400], next, min200, 800, 'b')).toEqual([300, 400, NEW_ROW_HEIGHT]);
    });

    it('without the hint a row that keeps its panels keeps its px wherever it went', () => {
      const stack = column([30, 40, 30], group(['a']), group(['b']), group(['c']));
      expect(reconcileRows(stack, [300, 500, 400], moveToNewRow(stack, 'b'), min200, 800)).toEqual([300, 400, 500]);
    });

    it('a panel taken out of a shared row into a row of its own leaves the row it left at its px', () => {
      const stack = column([30, 70], group(['a']), group(['b', 'c']));
      const next = moveToNewRow(stack, 'c');
      expect(rowsOf(next)).toEqual([['a'], ['b'], ['c']]);
      expect(reconcileRows(stack, [300, 500], next, min200, 800, 'c')).toEqual([300, 500, NEW_ROW_HEIGHT]);
    });

    it('an engine drag of a tab out of a shared row to the top: the new first row is 360 and the row it left keeps its px', () => {
      const stack = column([40, 60], group(['a']), group(['b', 'c']));
      const next = movePanel(stack, 'b', { panelId: 'a', position: 'top' });
      expect(rowsOf(next)).toEqual([['b'], ['a'], ['c']]);
      expect(reconcileRows(stack, [300, 500], next, min200, 800, 'b')).toEqual([NEW_ROW_HEIGHT, 300, 500]);
    });

    it('an engine drag of a row of its own to the top: it counts as a new row (360) and the others keep their px', () => {
      const stack = column([30, 40, 30], group(['a']), group(['b']), group(['c']));
      const next = movePanel(stack, 'c', { panelId: 'a', position: 'top' });
      expect(rowsOf(next)).toEqual([['c'], ['a'], ['b']]);
      expect(reconcileRows(stack, [300, 500, 400], next, min200, 800, 'c')).toEqual([NEW_ROW_HEIGHT, 300, 500]);
    });

    it('a drag into the tabs of an existing row creates no row: the emptied source row goes, the others keep their px', () => {
      const stack = column([30, 40, 30], group(['a']), group(['b']), group(['c']));
      const next = movePanel(stack, 'b', { panelId: 'a', position: 'center' });
      expect(rowsOf(next)).toEqual([['a', 'b'], ['c']]);
      expect(reconcileRows(stack, [300, 500, 400], next, min200, 800, 'b')).toEqual([300, 400]);
    });

    it('a split above or below a panel in the same row keeps nested shares and the other rows untouched', () => {
      const nested = column([30, 70], group(['a']), row([40, 60], group(['b']), group(['c'])));
      const next = movePanel(nested, 'c', { panelId: 'a', position: 'bottom' });
      expect(reconcileRows(nested, [300, 500], next, min200, 800, 'c')).toEqual([300, NEW_ROW_HEIGHT, 500]);
    });
  });

  it('a new row follows its bounds', () => {
    expect(reconcileRows(two, [300, 500], column([40, 30, 30], group(['a']), group(['b']), group(['c'])), () => 500, 700)).toEqual([500, 500, 500]);
    expect(reconcileRows(two, [300, 500], column([40, 30, 30], group(['a']), group(['b']), group(['c'])), min200, 300)).toEqual({ stored: [300, 500, 360], drawn: [300, 500, 300] });
  });
});

describe('moveToNewRow and canMoveBelow', () => {
  it.each<[string, DockNode, string, string[][]]>([
    ['a panel of a row group becomes the new last row', column([50, 50], group(['a', 'x']), group(['b'])), 'x', [['a'], ['b'], ['x']]],
    ['a panel of a split row leaves it', column([50, 50], row([50, 50], group(['a']), group(['x'])), group(['b'])), 'x', [['a'], ['b'], ['x']]],
    ['the only panel of a middle row moves to the end and its row closes', column([34, 33, 33], group(['a']), group(['x']), group(['c'])), 'x', [['a'], ['c'], ['x']]],
    ['a panel of a non-column root makes the root a column of two rows', row([50, 50], group(['a']), group(['x'])), 'x', [['a'], ['x']]],
  ])('%s', (_name, tree, panel, expected) => {
    expect(canMoveBelow(tree, panel)).toBe(true);
    expect(rowsOf(moveToNewRow(tree, panel))).toEqual(expected);
  });
  it.each<[string, DockNode, string]>([
    ['a panel alone in the last row', column([50, 50], group(['a']), group(['x'])), 'x'],
    ['the only panel of a single-group layout', group(['x']), 'x'],
    ['a panel that is not in the layout', column([50, 50], group(['a']), group(['b'])), 'nope'],
  ])('%s is already below: nothing moves', (_name, tree, panel) => { expect(canMoveBelow(tree, panel)).toBe(false); });
  it('does not mutate its input', () => {
    const tree = column([50, 50], group(['a', 'x']), group(['b']));
    const before = JSON.stringify(tree);
    moveToNewRow(tree, 'x');
    expect(JSON.stringify(tree)).toBe(before);
  });
});

describe('preferred row height and one-row start (ADR-0130)', () => {
  const declared = new Map([['chart', 400], ['kpi', 300], ['table', 420]]);
  const mins = new Map<string, { minHeight?: number }>();
  const preferred = rowPreferredOf(declared, mins, 6);

  it.each<[string, DockNode, number | undefined]>([
    ['a group: its tallest declared body plus the strip', group(['chart', 'kpi']), 440],
    ['a side-by-side row takes its tallest child', row([50, 50], group(['kpi']), group(['chart'])), 440],
    ['a column branch adds its children and the engine gaps', column([50, 50], group(['kpi']), group(['table'])), 340 + 460 + 6],
    ['an undeclared part contributes its own minimum (160 + strip)', column([50, 50], group(['kpi']), group(['plain'])), 340 + 200 + 6],
    ['a row where nothing is declared has none', group(['plain']), undefined],
  ])('%s', (_name, tree, expected) => { expect(preferred(tree)).toBe(expected); });

  it('a declared body below the panel minimum never goes under the minimum', () => {
    expect(rowPreferredOf(new Map([['chart', 100]]), new Map([['chart', { minHeight: 300 }]]), 6)(group(['chart']))).toBe(340);
  });

  it('enterRows: a declared row takes its preferred height within bounds, the others the share formula', () => {
    const tree = column([50, 50], group(['chart']), group(['plain']));
    expect(enterRows(tree, 1000, min200, 900, { oneRow: 500, preferred })).toEqual([440, 500]);
    expect(enterRows(tree, 1000, min200, 300, { oneRow: 500, preferred })).toEqual({ stored: [440, 500], drawn: [300, 300] });
  });

  it('enterRows: exactly one row with nothing declared is oneRow, bypassing the 360 floor, within bounds', () => {
    expect(enterRows(group(['plain']), 900, min200, 900, { oneRow: 250, preferred })).toEqual([250]);
    expect(enterRows(group(['plain']), 900, min200, 900, { oneRow: 120, preferred })).toEqual([200]);
    expect(enterRows(group(['plain']), 900, min200, 400, { oneRow: 650, preferred })).toEqual([400]);
    expect(enterRows(group(['plain']), 900, min200, 900)).toEqual([900]);
  });

  it('enterRows: one declared row is its preferred height, not oneRow', () => {
    expect(enterRows(group(['chart']), 900, min200, 900, { oneRow: 250, preferred })).toEqual([440]);
  });

  it('enterRows: several undeclared rows keep the 360 floor', () => {
    expect(enterRows(column([50, 50], group(['plain']), group(['plain2'])), 500, min200, 900, { oneRow: 250, preferred })).toEqual([360, 360]);
  });

  it('reconcileRows: a new row uses its preferred height when declared, else 360', () => {
    const stack = column([50, 50], group(['plain']), group(['plain2']));
    const next = column([34, 33, 33], group(['plain']), group(['plain2']), group(['chart']));
    expect(reconcileRows(stack, [300, 400], next, min200, 900, undefined, preferred)).toEqual([300, 400, 440]);
    expect(reconcileRows(stack, [300, 400], next, min200, 900)).toEqual([300, 400, NEW_ROW_HEIGHT]);
    expect(reconcileRows(stack, [300, 400], next, min200, 420, undefined, preferred)).toEqual({ stored: [300, 400, 440], drawn: [300, 400, 420] });
  });
});

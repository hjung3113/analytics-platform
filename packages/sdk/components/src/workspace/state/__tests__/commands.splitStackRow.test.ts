import { describe, expect, it } from 'vitest';
import { isStackRowNode, panelOrder, type FreeBranch, type FreeGroup, type FreeNode, type Layout, type StackRow } from '../../../dock/engine/tree';
import { applyCommand } from '../commands';
import { readWorkspace } from '../read';
import type { Command, Ctx, SharedRow, WorkspacePreset, WorkspaceSpec, WorkspaceState } from '../types';
import splitCases from './splitStackRow.cases.json';

type SplitCase = {
  screen: string;
  primaryId: string;
  hide: string;
  rows: string[];
  below?: string[];
  sharedRows?: SharedRow[];
};

const group = (...panels: string[]): FreeGroup => ({ type: 'group', panels, active: panels[0]! });
const split = <D extends FreeBranch['dir']>(dir: D, sizes: number[], ...children: FreeNode[]): FreeBranch & { dir: D } =>
  ({ type: 'branch', dir, sizes, children });

function parseNode(text: string): FreeNode {
  let cursor = 0;
  const skipSpaces = () => { while (text[cursor] === ' ') cursor++; };
  const read = (): FreeNode => {
    skipSpaces();
    if (text[cursor] === '[') {
      const end = text.indexOf(']', cursor);
      if (end < 0) throw new Error(`Unterminated group in "${text}"`);
      const panels = text.slice(cursor + 1, end).split(',');
      cursor = end + 1;
      return group(...panels);
    }
    const dir: FreeBranch['dir'] = text.startsWith('row(', cursor) ? 'row' : 'column';
    const prefix = `${dir}(`;
    if (!text.startsWith(prefix, cursor)) throw new Error(`Unexpected token at ${cursor} in "${text}"`);
    cursor += prefix.length;
    const children: FreeNode[] = [];
    while (text[cursor] !== '|' && cursor < text.length) {
      children.push(read());
      skipSpaces();
    }
    if (text[cursor] !== '|') throw new Error(`Missing sizes separator at ${cursor} in "${text}"`);
    cursor++;
    const end = text.indexOf(')', cursor);
    if (end < 0) throw new Error(`Unterminated branch in "${text}"`);
    const sizes = text.slice(cursor, end).split(',').map(Number);
    cursor = end + 1;
    return { type: 'branch', dir, sizes, children };
  };
  const node = read();
  if (cursor !== text.length) throw new Error(`Trailing characters at ${cursor} in "${text}"`);
  return node;
}

const serializeNode = (node: FreeNode): string =>
  node.type === 'group' ? `[${node.panels}]` : `${node.dir}(${node.children.map(serializeNode).join(' ')}|${node.sizes})`;

const rowsOf = (layout: Layout): string[] =>
  layout.mode === 'fit' ? [serializeNode(layout.root)] : layout.rows.map(({ node }) => serializeNode(node));

function assertValidStackRows(layout: Layout): asserts layout is Extract<Layout, { mode: 'stack' }> {
  expect(layout.mode).toBe('stack');
  if (layout.mode !== 'stack') return;
  for (const row of layout.rows) expect(isStackRowNode(row.node)).toBe(true);
}

function geometryOf(layout: Layout): unknown {
  const stripActive = (node: FreeNode): unknown => node.type === 'group'
    ? { type: 'group', panels: node.panels }
    : { type: 'branch', dir: node.dir, sizes: node.sizes, children: node.children.map(stripActive) };
  return layout.mode === 'fit'
    ? { mode: 'fit', root: stripActive(layout.root) }
    : { mode: 'stack', rows: layout.rows.map(row => ({ node: stripActive(row.node), ...(row.px === undefined ? {} : { px: row.px }) })) };
}

function permute<T>(items: readonly T[]): T[][] {
  if (items.length <= 1) return [[...items]];
  return items.flatMap((item, index) =>
    permute([...items.slice(0, index), ...items.slice(index + 1)]).map(rest => [item, ...rest]));
}

function stackContext(
  panelIds: readonly string[],
  primaryId: string,
  presetLayout: FreeNode,
  { viewport = null, ...overrides }: Partial<WorkspaceSpec> & { viewport?: Ctx['viewport'] } = {},
): Ctx {
  return {
    spec: {
      panelIds,
      primaryId,
      initialPreset: 'base',
      initialMode: 'stack',
      presets: [{ id: 'base', layout: presetLayout }],
      ...overrides,
    },
    viewport,
  };
}

function runAll(start: WorkspaceState, ctx: Ctx, ...commands: Command[]): WorkspaceState {
  return commands.reduce((state, command) => applyCommand(state, command, ctx), start);
}

describe('split stack row reopen (#4192)', () => {
  it('reopens RCC smallest case row(column([tree] [steps]) [matrix]) after hiding matrix', () => {
    const startRow: StackRow['node'] = split(
      'row',
      [623_200, 1_016_800],
      split('column', [500_000, 500_000], group('tree'), group('steps')),
      group('matrix'),
    );
    const ctx = stackContext(['steps', 'matrix', 'tree'], 'steps', startRow);
    const start: WorkspaceState = { version: 2, preset: 'base', layout: { mode: 'stack', rows: [{ node: startRow }] } };

    const hidden = applyCommand(start, { type: 'hide', panelId: 'matrix' }, ctx);
    assertValidStackRows(hidden.layout);
    expect(rowsOf(hidden.layout)).toEqual(['[tree]', '[steps]']);

    const reopened = applyCommand(hidden, { type: 'show', panelId: 'matrix' }, ctx);
    assertValidStackRows(reopened.layout);
    expect(reopened.layout).toEqual(start.layout);
    expect(reopened.panels).toBeUndefined();
  });

  const indexedCases = (splitCases as SplitCase[]).map((entry, index) => [index + 1, entry.screen, entry.hide, entry] as const);
  it.each(indexedCases)('reopens hide1 case #%i (%s, hide %s) to exact rows and sizes', (_index, _screen, _hide, entry) => {
    const rows: StackRow[] = entry.rows.map(raw => {
      const node = parseNode(raw);
      if (!isStackRowNode(node)) throw new Error(`Expected stack row node, got "${raw}"`);
      return { node };
    });
    expect(rows.map(({ node }) => serializeNode(node))).toEqual(entry.rows);
    const panelIds = rows.flatMap(({ node }) => panelOrder(node));
    const presetLayout: FreeNode = rows.length === 1
      ? rows[0]!.node
      : { type: 'branch', dir: 'column', sizes: rows.map(() => 500_000), children: rows.map(({ node }) => node) };
    const ctx = stackContext(panelIds, entry.primaryId, presetLayout, {
      below: entry.below ?? [],
      sharedRows: entry.sharedRows ?? [],
    });
    const start: WorkspaceState = { version: 2, preset: 'base', layout: { mode: 'stack', rows } };

    const hidden = applyCommand(start, { type: 'hide', panelId: entry.hide }, ctx);
    assertValidStackRows(hidden.layout);

    const reopened = applyCommand(hidden, { type: 'show', panelId: entry.hide }, ctx);
    assertValidStackRows(reopened.layout);
    expect(rowsOf(reopened.layout)).toEqual(entry.rows);
    expect(reopened.layout).toEqual(start.layout);
  });

  describe('row heights', () => {
    const viewport = { visible: 1000, fitBaseline: 900, oneRow: 500 };

    it('returns the exact pre-hide height and column proportions when split row heights are untouched', () => {
      const rowNode = split(
        'row',
        [623_200, 1_016_800],
        split('column', [333_333, 666_667], group('tree'), group('steps')),
        group('matrix'),
      );
      const ctx = stackContext(['steps', 'matrix', 'tree'], 'steps', rowNode, { viewport });
      const start: WorkspaceState = {
        version: 2,
        preset: 'base',
        layout: { mode: 'stack', rows: [{ node: rowNode, px: 600 }] },
      };

      const hidden = applyCommand(start, { type: 'hide', panelId: 'matrix' }, ctx);
      assertValidStackRows(hidden.layout);
      expect(hidden.layout.rows.map(row => row.px)).toEqual([200, 400]);

      const reopened = applyCommand(hidden, { type: 'show', panelId: 'matrix' }, ctx);
      assertValidStackRows(reopened.layout);
      expect(reopened.layout).toEqual(start.layout);
    });

    it('keeps a changed split-row height and updates column proportions to match current row heights', () => {
      const rowNode = split(
        'row',
        [500_000, 500_000],
        split('column', [400_000, 600_000], group('tree'), group('steps')),
        group('matrix'),
      );
      const ctx = stackContext(['steps', 'matrix', 'tree'], 'steps', rowNode, { viewport });
      const start: WorkspaceState = {
        version: 2,
        preset: 'base',
        layout: { mode: 'stack', rows: [{ node: rowNode, px: 500 }] },
      };

      const hidden = applyCommand(start, { type: 'hide', panelId: 'matrix' }, ctx);
      assertValidStackRows(hidden.layout);
      expect(hidden.layout.rows.map(row => row.px)).toEqual([200, 300]);

      const resized = applyCommand(hidden, { type: 'resizeRow', index: 0, px: 350 }, ctx);
      assertValidStackRows(resized.layout);
      expect(resized.layout.rows.map(row => row.px)).toEqual([350, 300]);

      const reopened = applyCommand(resized, { type: 'show', panelId: 'matrix' }, ctx);
      assertValidStackRows(reopened.layout);
      expect(reopened.layout.rows).toHaveLength(1);
      expect(reopened.layout.rows[0]!.px).toBe(650);
      expect(reopened.layout.rows[0]!.node).toEqual(split(
        'row',
        [500_000, 500_000],
        split('column', [350, 300], group('tree'), group('steps')),
        group('matrix'),
      ));
    });

    it('preserves raised minimum heights and proportions after a split row is clamped to its minimum', () => {
      const rowNode = split(
        'row',
        [500_000, 500_000],
        split('column', [300_000, 700_000], group('tree'), group('steps')),
        group('matrix'),
      );
      const ctx = stackContext(['steps', 'matrix', 'tree'], 'steps', rowNode, { viewport });
      const start: WorkspaceState = {
        version: 2,
        preset: 'base',
        layout: { mode: 'stack', rows: [{ node: rowNode, px: 460 }] },
      };

      // allot(460, [300_000, 700_000]) = [138, 322]; minimum height raises row 0 to 200.
      const hidden = applyCommand(start, { type: 'hide', panelId: 'matrix' }, ctx);
      assertValidStackRows(hidden.layout);
      expect(hidden.layout.rows.map(row => row.px)).toEqual([200, 322]);

      const reopened = applyCommand(hidden, { type: 'show', panelId: 'matrix' }, ctx);
      assertValidStackRows(reopened.layout);
      expect(reopened.layout.rows).toHaveLength(1);
      expect(reopened.layout.rows[0]!.px).toBe(522);
      expect(reopened.layout.rows[0]!.node).toEqual(split(
        'row',
        [500_000, 500_000],
        split('column', [200, 322], group('tree'), group('steps')),
        group('matrix'),
      ));
    });

    it('keeps no px and saved column proportions when only some split rows carry a height', () => {
      const rowNode = split(
        'row',
        [500_000, 500_000],
        split('column', [400_000, 600_000], group('tree'), group('steps')),
        group('matrix'),
      );
      const ctx = stackContext(['steps', 'matrix', 'tree'], 'steps', rowNode);
      const start: WorkspaceState = {
        version: 2,
        preset: 'base',
        layout: { mode: 'stack', rows: [{ node: rowNode }] },
      };
      const hidden = applyCommand(start, { type: 'hide', panelId: 'matrix' }, ctx);
      assertValidStackRows(hidden.layout);
      const partialHeight: WorkspaceState = {
        ...hidden,
        layout: {
          mode: 'stack',
          rows: [{ ...hidden.layout.rows[0]!, px: 300 }, hidden.layout.rows[1]!],
        },
      };

      const reopened = applyCommand(partialHeight, { type: 'show', panelId: 'matrix' }, ctx);
      assertValidStackRows(reopened.layout);
      expect(reopened.layout.rows[0]!.px).toBeUndefined();
      expect(reopened.layout).toEqual(start.layout);
    });
  });

  describe('must not regroup after user edits or mode switch (default rule applies)', () => {
    const rowNode = split(
      'row',
      [500_000, 500_000],
      split('column', [500_000, 500_000], group('tree'), group('steps')),
      group('matrix'),
    );
    const presetTwoRows = split('column', [600_000, 400_000], rowNode, group('extra'));
    const fourPanelCtx = () => stackContext(['steps', 'matrix', 'tree', 'extra'], 'steps', presetTwoRows);
    const fourPanelStart = (): WorkspaceState => ({
      version: 2,
      preset: 'base',
      layout: { mode: 'stack', rows: [{ node: rowNode }, { node: group('extra') }] },
    });

    it('does not regroup when another panel is inserted between the split rows', () => {
      const ctx = fourPanelCtx();
      const hidden = applyCommand(fourPanelStart(), { type: 'hide', panelId: 'matrix' }, ctx);
      const inserted = applyCommand(hidden, { type: 'move', panelId: 'extra', target: { rowAt: 1 } }, ctx);
      expect(rowsOf(inserted.layout)).toEqual(['[tree]', '[extra]', '[steps]']);

      const reopened = applyCommand(inserted, { type: 'show', panelId: 'matrix' }, ctx);
      assertValidStackRows(reopened.layout);
      // Default rule: no preset sibling, so matrix joins the first non-primary group in reading order ([tree]).
      expect(rowsOf(reopened.layout)).toEqual(['[tree,matrix]', '[extra]', '[steps]']);
    });

    it('does not regroup when the split rows are swapped', () => {
      const ctx = fourPanelCtx();
      const hidden = applyCommand(fourPanelStart(), { type: 'hide', panelId: 'matrix' }, ctx);
      const swapped = applyCommand(hidden, { type: 'move', panelId: 'steps', target: { rowAt: 0 } }, ctx);
      expect(rowsOf(swapped.layout)).toEqual(['[steps]', '[tree]', '[extra]']);

      const reopened = applyCommand(swapped, { type: 'show', panelId: 'matrix' }, ctx);
      assertValidStackRows(reopened.layout);
      expect(rowsOf(reopened.layout)).toEqual(['[steps]', '[tree,matrix]', '[extra]']);
    });

    it('does not regroup when one split row panel is moved elsewhere', () => {
      const ctx = fourPanelCtx();
      const hidden = applyCommand(fourPanelStart(), { type: 'hide', panelId: 'matrix' }, ctx);
      const moved = applyCommand(hidden, { type: 'move', panelId: 'tree', target: { panelId: 'extra', position: 'left' } }, ctx);
      expect(rowsOf(moved.layout)).toEqual(['[steps]', 'row([tree] [extra]|500000,500000)']);

      const reopened = applyCommand(moved, { type: 'show', panelId: 'matrix' }, ctx);
      assertValidStackRows(reopened.layout);
      expect(rowsOf(reopened.layout)).toEqual(['[steps]', 'row([tree,matrix] [extra]|500000,500000)']);
    });

    it('does not regroup when a tab is added to one of the split rows', () => {
      const ctx = fourPanelCtx();
      const hidden = applyCommand(fourPanelStart(), { type: 'hide', panelId: 'matrix' }, ctx);
      const addedTab = applyCommand(hidden, { type: 'move', panelId: 'extra', target: { panelId: 'tree', position: 'center' } }, ctx);
      expect(rowsOf(addedTab.layout)).toEqual(['[tree,extra]', '[steps]']);

      const reopened = applyCommand(addedTab, { type: 'show', panelId: 'matrix' }, ctx);
      assertValidStackRows(reopened.layout);
      expect(rowsOf(reopened.layout)).toEqual(['[tree,extra,matrix]', '[steps]']);
    });

    it('does not regroup when hidden in fit mode and switched to stack before reopening', () => {
      const ctx = stackContext(['steps', 'matrix', 'tree'], 'steps', rowNode, { initialMode: 'fit' });
      const fitStart: WorkspaceState = { version: 2, preset: 'base', layout: { mode: 'fit', root: rowNode } };

      const hiddenInFit = applyCommand(fitStart, { type: 'hide', panelId: 'matrix' }, ctx);
      expect(hiddenInFit.panels?.matrix?.slot?.row).toBeUndefined();

      const switchedToStack = applyCommand(hiddenInFit, { type: 'mode', mode: 'stack' }, ctx);
      assertValidStackRows(switchedToStack.layout);
      expect(rowsOf(switchedToStack.layout)).toEqual(['[tree]', '[steps]']);

      const reopened = applyCommand(switchedToStack, { type: 'show', panelId: 'matrix' }, ctx);
      assertValidStackRows(reopened.layout);
      expect(rowsOf(reopened.layout)).toEqual(['[tree,matrix]', '[steps]']);
    });

    it('Cycle Time column preset: selecting a preset after a hide ends regrouping and keeps preset row composition and heights (C3)', () => {
      const preferred: Record<string, number> = { summary: 360, trend: 420, distribution: 440, slow: 420 };
      const tabStrip = 40;
      const rowPreferred = (node: FreeNode): number | undefined => {
        if (node.type === 'group') {
          const declared = node.panels.map(id => preferred[id]).filter((px): px is number => px !== undefined);
          return declared.length ? Math.max(...declared) + tabStrip : undefined;
        }
        const children = node.children.map(child => rowPreferred(child)).filter((px): px is number => px !== undefined);
        if (!children.length) return undefined;
        return node.dir === 'row' ? Math.max(...children) : children.reduce((sum, px) => sum + px, 0);
      };
      const presets: WorkspacePreset[] = [
        {
          id: 'balanced',
          layout: split(
            'row',
            [68, 32],
            group('trend'),
            split('column', [38, 62], group('summary'), group('distribution', 'slow')),
          ),
        },
        {
          id: 'column',
          layout: split(
            'column',
            [34, 33, 33],
            group('trend'),
            split('row', [40, 60], group('summary'), group('distribution')),
            group('slow'),
          ),
        },
      ];
      const ctx: Ctx = {
        spec: {
          panelIds: ['summary', 'trend', 'distribution', 'slow'],
          primaryId: 'trend',
          initialPreset: 'balanced',
          initialMode: 'stack',
          stackPreset: 'column',
          presets,
          preferredHeights: new Map(Object.entries(preferred)),
          rowPreferred,
        },
        viewport: { visible: 1000, fitBaseline: 900, oneRow: 500 },
      };
      const splitStart = split(
        'row',
        [500_000, 500_000],
        split('column', [500_000, 500_000], group('trend'), group('distribution')),
        group('summary'),
      );
      const start: WorkspaceState = {
        version: 2,
        preset: 'balanced',
        layout: { mode: 'stack', rows: [{ node: splitStart, px: 600 }, { node: group('slow'), px: 460 }] },
      };

      // Hide Summary (splits Trend / Distribution), move Slow into Distribution, select column preset, then reopen Summary.
      const hidden = applyCommand(start, { type: 'hide', panelId: 'summary' }, ctx);
      const movedSlow = applyCommand(hidden, { type: 'move', panelId: 'slow', target: { panelId: 'distribution', position: 'center' } }, ctx);
      const afterPreset = applyCommand(movedSlow, { type: 'preset', id: 'column' }, ctx);
      assertValidStackRows(afterPreset.layout);
      expect(rowsOf(afterPreset.layout)).toEqual(['[trend]', '[distribution]', '[slow]']);
      expect(afterPreset.layout.rows.map(row => row.px)).toEqual([460, 480, 460]);

      const reopened = applyCommand(afterPreset, { type: 'show', panelId: 'summary' }, ctx);
      assertValidStackRows(reopened.layout);
      // Must NOT merge Trend and Distribution into a single row; Summary joins Distribution as a tab and all three rows keep their heights.
      expect(rowsOf(reopened.layout)).toEqual(['[trend]', '[distribution,summary]', '[slow]']);
      expect(reopened.layout.rows.map(row => row.px)).toEqual([460, 480, 460]);

      // Reloading after the preset also keeps regrouping ended.
      const reloadedAfterPreset = readWorkspace(JSON.parse(JSON.stringify(afterPreset)) as unknown, ctx.spec, ctx);
      const reopenedAfterReload = applyCommand(reloadedAfterPreset, { type: 'show', panelId: 'summary' }, ctx);
      assertValidStackRows(reopenedAfterReload.layout);
      expect(rowsOf(reopenedAfterReload.layout)).toEqual(['[trend]', '[distribution,summary]', '[slow]']);
      expect(reopenedAfterReload.layout.rows.map(row => row.px)).toEqual([460, 480, 460]);
    });

    it('mode-triggered preset replacement ends split-row regrouping while untouched reload still regroups and ordinary slot replay stays intact (C3)', () => {
      const presets: WorkspacePreset[] = [
        {
          id: 'balanced',
          layout: split(
            'row',
            [68, 32],
            group('trend'),
            split('column', [38, 62], group('summary'), group('distribution', 'slow')),
          ),
        },
        {
          id: 'column',
          layout: split(
            'column',
            [34, 33, 33],
            group('trend'),
            split('row', [40, 60], group('summary'), group('distribution')),
            group('slow'),
          ),
        },
      ];
      const ctx: Ctx = {
        spec: {
          panelIds: ['summary', 'trend', 'distribution', 'slow'],
          primaryId: 'trend',
          initialPreset: 'balanced',
          initialMode: 'stack',
          stackPreset: 'column',
          presets,
        },
        viewport: { visible: 1000, fitBaseline: 900, oneRow: 500 },
      };
      const splitStart = split(
        'row',
        [500_000, 500_000],
        split('column', [400_000, 600_000], group('trend'), group('distribution')),
        group('summary'),
      );
      const start: WorkspaceState = {
        version: 2,
        preset: 'balanced',
        layout: { mode: 'stack', rows: [{ node: splitStart, px: 500 }, { node: group('slow'), px: 420 }] },
      };

      const hidden = applyCommand(start, { type: 'hide', panelId: 'summary' }, ctx);
      assertValidStackRows(hidden.layout);
      expect(rowsOf(hidden.layout)).toEqual(['[trend]', '[distribution]', '[slow]']);

      // Reloading an untouched hidden split through readWorkspace still regroups to exact layout and heights.
      const reloaded = readWorkspace(JSON.parse(JSON.stringify(hidden)) as unknown, ctx.spec, ctx);
      const reopenedUntouched = applyCommand(reloaded, { type: 'show', panelId: 'summary' }, ctx);
      assertValidStackRows(reopenedUntouched.layout);
      expect(reopenedUntouched.layout).toEqual(start.layout);

      // Switching stack -> fit triggers arrangePreset(balanced) because [trend]/[distribution]/[slow] matches column preset for shown panels;
      // switching fit -> stack triggers arrangePreset(column). Reopening summary must NOT regroup those fresh preset rows.
      const toFit = applyCommand(hidden, { type: 'mode', mode: 'fit' }, ctx);
      expect(toFit.preset).toBe('balanced');
      const backToStack = applyCommand(toFit, { type: 'mode', mode: 'stack' }, ctx);
      assertValidStackRows(backToStack.layout);
      expect(rowsOf(backToStack.layout)).toEqual(['[trend]', '[distribution]', '[slow]']);
      const reopenedAfterModePreset = applyCommand(backToStack, { type: 'show', panelId: 'summary' }, ctx);
      assertValidStackRows(reopenedAfterModePreset.layout);
      expect(rowsOf(reopenedAfterModePreset.layout)).toEqual(['[trend]', '[distribution,summary]', '[slow]']);

      // Ordinary (non-split) hidden slot replay still works across preset selection as on main.
      const ordinaryStart: WorkspaceState = {
        version: 2,
        preset: 'balanced',
        layout: {
          mode: 'stack',
          rows: [
            { node: group('trend'), px: 460 },
            { node: group('distribution', 'slow'), px: 480 },
            { node: group('summary'), px: 400 },
          ],
        },
      };
      const hiddenSlow = applyCommand(ordinaryStart, { type: 'hide', panelId: 'slow' }, ctx);
      const afterBalanced = applyCommand(hiddenSlow, { type: 'preset', id: 'balanced' }, ctx);
      const reopenedSlow = applyCommand(afterBalanced, { type: 'show', panelId: 'slow' }, ctx);
      assertValidStackRows(reopenedSlow.layout);
      expect(rowsOf(reopenedSlow.layout)).toEqual([
        'row([trend] column([summary] [distribution,slow]|380000,620000)|680000,320000)',
      ]);
    });
  });

  describe('multiple hidden panels when the split happens during re-hide', () => {
    const viewport = { visible: 1000, fitBaseline: 900, oneRow: 500 };

    it('two hidden: hides tree then matrix (no split), reopens tree (re-hide splits row), then reopens matrix', () => {
      const rowNode = split(
        'row',
        [360_000, 640_000],
        split('column', [400_000, 600_000], group('tree'), group('steps')),
        group('matrix'),
      );
      const ctx = stackContext(['steps', 'matrix', 'tree'], 'steps', rowNode, { viewport });
      const start: WorkspaceState = {
        version: 2,
        preset: 'base',
        layout: { mode: 'stack', rows: [{ node: rowNode, px: 500 }] },
      };

      const hidden = runAll(start, ctx, { type: 'hide', panelId: 'tree' }, { type: 'hide', panelId: 'matrix' });
      assertValidStackRows(hidden.layout);
      expect(rowsOf(hidden.layout)).toEqual(['[steps]']);

      // Reopening tree first rebuilds the full row virtually and re-hides matrix, splitting the row into [tree] / [steps].
      const afterTree = applyCommand(hidden, { type: 'show', panelId: 'tree' }, ctx);
      assertValidStackRows(afterTree.layout);
      expect(rowsOf(afterTree.layout)).toEqual(['[tree]', '[steps]']);
      expect(afterTree.layout.rows.map(row => row.px)).toEqual([200, 300]);

      const afterBoth = applyCommand(afterTree, { type: 'show', panelId: 'matrix' }, ctx);
      assertValidStackRows(afterBoth.layout);
      expect(afterBoth.layout).toEqual(start.layout);

      // Reverse order (matrix first, then tree) also returns the exact layout.
      const reverseBoth = runAll(hidden, ctx, { type: 'show', panelId: 'matrix' }, { type: 'show', panelId: 'tree' });
      assertValidStackRows(reverseBoth.layout);
      expect(reverseBoth.layout).toEqual(start.layout);
    });

    it('three hidden: every reopen permutation restores exact layout and sizes even when re-hide splits the row', () => {
      const rowNode = split(
        'row',
        [360_000, 640_000],
        split('column', [400_000, 600_000], group('tree'), group('steps')),
        group('matrix', 'detail'),
      );
      const ctx = stackContext(['steps', 'matrix', 'detail', 'tree'], 'steps', rowNode, { viewport });
      const start: WorkspaceState = {
        version: 2,
        preset: 'base',
        layout: { mode: 'stack', rows: [{ node: rowNode, px: 500 }] },
      };

      const hidden = runAll(
        start,
        ctx,
        { type: 'hide', panelId: 'tree' },
        { type: 'hide', panelId: 'detail' },
        { type: 'hide', panelId: 'matrix' },
      );
      assertValidStackRows(hidden.layout);
      expect(rowsOf(hidden.layout)).toEqual(['[steps]']);

      for (const order of permute(['tree', 'detail', 'matrix'])) {
        let current = hidden;
        for (const panelId of order) {
          current = applyCommand(current, { type: 'show', panelId }, ctx);
          assertValidStackRows(current.layout);
        }
        expect(geometryOf(current.layout)).toEqual(geometryOf(start.layout));
      }
    });
  });
});

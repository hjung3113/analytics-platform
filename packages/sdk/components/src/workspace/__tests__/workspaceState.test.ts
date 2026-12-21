import { describe, expect, it, vi } from 'vitest';
import { memoryStorage } from '@ap/kernel/testing';
import { decodeV1Tree, groupOf, isValidDockTree, normalizeDockTree, panelOrder, readLegacyPercent } from '../../dock/percent';
import { isColumn, isStackRowNode, locate, type FreeNode } from '../../dock/engine/tree';
import { sumWeights } from '../../dock/engine/shares';
import { dockRoot } from '../../dock/workspaceGeometry';
import { topLevelRows } from '../../dock/displayModel';
import { applyCommand } from '../state/commands';
import { migrate } from '../state/migrate';
import { presetRoot, readWorkspace } from '../state/read';
import * as hostile from './hostileWorkspaceInputs';
import { seedWorkspacePreference, workspacePreferenceRecord } from './workspacePreferenceSeed';
import { standaloneWorkspaceKeys, type PanelWorkspaceStorage } from '../state/storage';
import { readRawRecord, writeRawBaseRecord } from '../state/__tests__/seedStorage';
import type { Command, Ctx, PanelWorkspaceLayout, WorkspacePreset, WorkspaceSpec, WorkspaceState } from '../state/types';
import { storedPercent } from '../../../../../../tooling/test-support/storedPercent'; // O-1 owner decision
import { dockGroups, type DockNode } from '../../dock/schema';

type Display = NonNullable<ReturnType<typeof storedPercent>>;
type Fixture = Display & { readonly engine?: WorkspaceState; readonly spec?: WorkspaceSpec };
type Measurement = { minimum: () => number; maximum: number; baseline: number; oneRow: number };
const measurement: Measurement = { minimum: () => 200, maximum: 20_000, baseline: 900, oneRow: 600 };
const context = (spec: WorkspaceSpec, env?: Measurement): Ctx => ({
  spec: { ...spec, rowMinimum: spec.rowMinimum ?? env?.minimum,
    panelSplits: spec.panelSplits && Object.fromEntries(Object.entries(spec.panelSplits).map(([id, split]) => [
      id, 'before' in split ? { ...split, share: readLegacyPercent(split.share)! } : { below: readLegacyPercent(split.below)! },
    ])),
  },
  viewport: env ? { visible: env.maximum, fitBaseline: env.baseline, oneRow: env.oneRow } : null,
});
// Keep the original assertions in the historical observation shape while all edits and reads operate on v2.
function observe(engine: WorkspaceState, spec: WorkspaceSpec, previous?: Fixture): Fixture {
  if (engine === previous?.engine) return previous;
  const value = storedPercent({ getItem: () => JSON.stringify(engine) }, 'workspace')!;
  return Object.defineProperties(value, { engine: { value: engine }, spec: { value: spec } });
}
function readFixture(input: unknown, spec: WorkspaceSpec): Fixture {
  const prior = input as Fixture | undefined;
  const state = prior?.engine ?? input;
  const migrated = prior?.engine ?? migrate(input);
  const validRows = migrated?.layout.mode === 'stack' && migrated.layout.rows.every(row => row.px !== undefined);
  const ctx = context(spec, validRows || state === null && spec.preferredHeights ? measurement : undefined);
  return observe(readWorkspace(state, ctx.spec, ctx), spec);
}
const initialFixture = (spec: WorkspaceSpec) => readFixture(null, spec);
const presetFixture = (layout: PanelWorkspaceLayout, ids: readonly string[], _below?: readonly string[]) => {
  const weights = (node: PanelWorkspaceLayout): unknown => {
    if (node.type === 'group') return node;
    const total = node.sizes.reduce((sum, size) => sum + size, 0);
    return { ...node, sizes: node.sizes.map(size => 100 * size / total), children: node.children.map(weights) };
  };
  return normalizeDockTree(weights(layout), ids);
};
function editFixture(input: Fixture, command: Command, spec = input.spec!, env?: Measurement): Fixture {
  const ctx = context(spec, env);
  const state = input.engine ?? migrate(input)!;
  return observe(applyCommand(state, command, ctx), spec, input);
}
const choosePreset = (state: Fixture, preset: WorkspacePreset, below = state.spec?.below, sharedRows = state.spec?.sharedRows) =>
  editFixture(state, { type: 'preset', id: preset.id }, { ...state.spec!, below, sharedRows });
const resetFixture = (state: Fixture, preset: WorkspacePreset, below = state.spec?.below, sharedRows = state.spec?.sharedRows) => {
  const spec = { ...state.spec!, below, sharedRows };
  const contextSpec = { ...spec, presets: spec.presets ?? [preset], initialPreset: spec.initialPreset ?? preset.id };
  return editFixture({ ...state, engine: { ...(state.engine ?? migrate(state)!), preset: preset.id } }, { type: 'reset' }, contextSpec);
};
const hide = (state: Fixture, panelId: string, primaryId: string) => editFixture(state, { type: 'hide', panelId }, { ...state.spec!, primaryId });
function show(state: Fixture, panelId: string, primaryId: string, preset: WorkspacePreset, below = state.spec?.below, sharedRows = state.spec?.sharedRows) {
  const from = state.spec;
  const declaration = { panelIds: [...panelOrder(state.layout), ...state.hidden], initialPreset: preset.id, presets: [preset], ...from, primaryId, below, sharedRows };
  return editFixture(state, { type: state.collapsed?.[panelId] ? 'pinOpen' : 'show', panelId }, declaration);
}
function stageFixture(state: Fixture, spec: WorkspaceSpec, _previousBelow: readonly string[], visible = measurement.maximum) {
  const ctx = context(spec, { ...measurement, maximum: visible });
  return observe(applyCommand(state.engine ?? migrate(state)!, { type: 'stage' }, ctx), spec);
}
function stackFixture(state: Fixture, mode: 'fit' | 'stack', rows?: number[]) {
  const raw = state.engine!;
  const engine = rows === undefined ? raw : (({ arranged: _arranged, ...rest }) => rest)(raw);
  const root = dockRoot(engine.layout);
  const layout: WorkspaceState['layout'] = mode === 'stack'
    ? { mode, rows: (isColumn(root) ? root.children : [root]).map((node, index) => {
      if (!isStackRowNode(node)) throw new Error('Expected a canonical stack row');
      const px = rows?.[index];
      return px === undefined ? { node } : { node, px };
    }) }
    : { mode, root };
  return observe({ ...engine, layout }, state.spec!);
}
function arrangeMode(state: Fixture, mode: 'fit' | 'stack', spec: WorkspaceSpec, env: Measurement) {
  return editFixture(state, { type: 'mode', mode }, { ...state.spec!, ...spec }, env);
}
function resizeFixture(previous: Fixture, next: Fixture, sharedRows: WorkspaceSpec['sharedRows']) {
  const spec = { ...previous.spec!, sharedRows };
  const current = editFixture(previous, { type: 'engineEdit', edit: { kind: 'structure', root: decodeV1Tree(next.layout)! } }, spec);
  return next.rows?.reduce((state, px, index) => editFixture(state, { type: 'resizeRow', index, px }, spec, measurement), current) ?? current;
}
function fromStorage(key: string, spec: WorkspaceSpec, storage: PanelWorkspaceStorage) {
  return readFixture(readRawRecord(storage, standaloneWorkspaceKeys(key)), spec);
}
function toStorage(key: string, state: Fixture, storage: PanelWorkspaceStorage) {
  writeRawBaseRecord(storage, standaloneWorkspaceKeys(key), state.engine ?? migrate(state)!);
}

const focusAfterHide = (before: Fixture, after: Fixture, id: string, primary: string) => {
  const peer = groupOf(before.layout, id)?.panels.find(panel => panel !== id);
  return (peer && groupOf(after.layout, peer)?.active) || primary;
};
const IDS = ['trend', 'selector', 'detail', 'kpi'];
const group = (panels: string[], active?: string): PanelWorkspaceLayout => ({ type: 'group', panels, active });
const balanced: WorkspacePreset = {
  id: 'balanced',
  layout: { type: 'branch', dir: 'row', sizes: [1, 3, 1], children: [group(['selector']), { type: 'branch', dir: 'column', sizes: [1, 3], children: [group(['kpi']), group(['trend'])] }, group(['detail'])] },
};
const focus: WorkspacePreset = { id: 'focus', layout: { type: 'branch', dir: 'row', sizes: [7, 3], children: [group(['trend']), group(['selector', 'detail', 'kpi'])] } };
const spec: WorkspaceSpec = { panelIds: IDS, primaryId: 'trend', presets: [balanced, focus], initialPreset: 'balanced' };

const groupsOf = (tree: DockNode) => dockGroups(tree).map(g => g.panels);
const initial = initialFixture(spec);

/** The share of the whole area a panel's group takes, from the branch shares. */
function areaOf(tree: FreeNode, panelId: string) {
  const found = locate(tree, panelId);
  let w = 1n;
  let of = 1n;
  let node = tree;
  for (const index of found?.path ?? []) {
    if (node.type !== 'branch') throw new Error('Expected a branch');
    w *= BigInt(node.sizes[index]!);
    of *= BigInt(sumWeights(node.sizes));
    node = node.children[index]!;
  }
  return { w: found ? w : 0n, of };
}

describe('presetTree', () => {
  it('turns ratios into shares and keeps the arrangement', () => {
    const tree = presetFixture(balanced.layout, IDS);
    expect(groupsOf(tree)).toEqual([['selector'], ['kpi'], ['trend'], ['detail']]);
    expect(tree).toMatchObject({ type: 'branch', dir: 'row', sizes: [20, 60, 20] });
    expect(isValidDockTree(tree, IDS)).toBe(true);
  });

  it('drops ids that are not given and adds the ones the preset does not name to its first group', () => {
    expect(groupsOf(presetFixture(balanced.layout, ['trend', 'selector']))).toEqual([['selector'], ['trend']]);
    expect(groupsOf(presetFixture(group(['trend']), ['trend', 'kpi']))).toEqual([['trend', 'kpi']]);
  });
});

describe('initialWorkspaceState', () => {
  it('is the initial preset with nothing hidden', () => {
    expect(initial).toMatchObject({ v: 1, preset: 'balanced', hidden: [] });
    expect(panelOrder(initial.layout).sort()).toEqual([...IDS].sort());
  });
});

describe('initialMode (#690)', () => {
  const stackSpec: WorkspaceSpec = { ...spec, initialMode: 'stack' };
  const saved = (mode: 'fit' | 'stack') => workspacePreferenceRecord(spec, { preset: 'focus', mode });

  it('an untouched workspace starts in stack mode, rows still to be measured; initialMode fit starts fitted, and so does a stored value without mode', () => {
    expect(initialFixture(stackSpec)).toMatchObject({ v: 1, preset: 'balanced', hidden: [], mode: 'stack' });
    expect(initialFixture(stackSpec).rows).toBeUndefined();
    expect(initialFixture({ ...spec, initialMode: 'fit' }).mode).toBeUndefined();
    // ADR-0130: without initialMode the start is stack as well.
    expect(initialFixture(spec)).toMatchObject({ mode: 'stack' });
  });

  it('a saved fit wins over initialMode, and so does a saved stack over initialMode fit', () => {
    expect(readFixture(saved('fit'), stackSpec).mode).toBeUndefined();
    expect(readFixture(saved('fit'), stackSpec).mode).toBeUndefined();
    expect(readFixture(saved('stack'), { ...spec, initialMode: 'fit' }).mode).toBe('stack');
  });

  it('기본 배치 keeps the height mode the user has, and never rewrites it to initialMode', () => {
    const fitNow = readFixture(saved('fit'), stackSpec);
    expect(resetFixture(fitNow, balanced).mode).toBeUndefined();
    const stackNow = readFixture(saved('stack'), stackSpec);
    expect(resetFixture(stackNow, balanced).mode).toBe('stack');
    expect(resetFixture(stackNow, balanced)).toMatchObject({ preset: 'balanced', hidden: [] });
  });
});

describe('normalizeWorkspaceState', () => {
  const good = { v: 1, preset: 'focus', layout: presetFixture(focus.layout, IDS), hidden: [] };
  const withLayout = (layout: unknown) => ({ ...good, layout });
  const savedFit = (layout: PanelWorkspaceLayout, panelIds: readonly string[] = IDS) =>
    workspacePreferenceRecord({ ...spec, panelIds }, { preset: 'focus', mode: 'fit', layout });

  it('keeps a valid state as it is', () => {
    expect(readFixture(workspacePreferenceRecord(spec, { preset: 'focus', mode: 'fit' }), spec)).toEqual(good);
  });

  it('splits only the anchor width when a panel joins and returns the width when it leaves', () => {
    const base: WorkspaceSpec = {
      ...spec, panelIds: ['selector', 'trend'], panelSplits: { detail: { before: 'trend', share: 25 } },
    };
    const saved = savedFit({ type: 'branch', dir: 'row', sizes: [40, 60], children: [group(['selector']), group(['trend'])] }, ['selector', 'trend']);
    const joined = readFixture(saved, { ...base, panelIds: [...base.panelIds, 'detail'] });
    expect(groupsOf(joined.layout)).toEqual([['selector'], ['detail'], ['trend']]);
    expect(joined.layout).toMatchObject({ sizes: [40, 15, 45] });
    expect(readFixture(joined, base).layout).toMatchObject({ sizes: [40, 60] });
  });

  it('assigns the declared fit share to a joining bottom row and preserves the existing widths', () => {
    const saved = savedFit({ type: 'branch', dir: 'row', sizes: [40, 60], children: [group(['selector']), group(['trend'])] }, ['selector', 'trend']);
    const joined = readFixture(saved, {
      ...spec, panelIds: ['selector', 'trend', 'detail'], below: ['detail'], panelSplits: { detail: { below: 40 } },
    });
    expect(topLevelRows(joined.layout).map(groupsOf)).toEqual([[['selector'], ['trend']], [['detail']]]);
    expect(joined.layout).toMatchObject({ sizes: [60, 40], children: [{ sizes: [40, 60] }, {}] });
  });

  it.each([
    [['selector', 'trend', 'detail'], [25, 50, 25]],
    [['detail', 'selector', 'trend'], [25, 25, 50]],
  ] as const)('returns a rearranged split’s width to its anchor in row %j', (ids, sizes) => {
    const reordered = savedFit({ type: 'branch', dir: 'row', sizes: [...sizes], children: ids.map(id => group([id])) }, ids);
    const base: WorkspaceSpec = {
      ...spec, panelIds: ['selector', 'trend'], panelSplits: { detail: { before: 'trend', share: 25 } },
    };
    const live = readFixture(reordered, { ...base, panelIds: [...ids] });
    expect(stageFixture(live, base, []).layout).toMatchObject({ sizes: [25, 75] });
    expect(readFixture(reordered, base).layout).toMatchObject({ sizes: [25, 75] });
  });

  it.each<[string, unknown]>([
    ['undefined', undefined],
    ['null', null],
    ['a string', 'x'],
    ['a number', 7],
    ['an array', []],
    ['a missing version', { ...good, v: undefined }],
    ['a wrong version', { ...good, v: 2 }],
    ['an object without a layout', { v: 1 }],
    ['a layout that is no tree', { ...good, layout: 'nope' }],
    ['a layout naming no known panel', withLayout({ type: 'group', panels: ['zz'], active: 'zz' })],
  ])('repairs %s to a valid state for every panel', (_name, raw) => {
    const state = readFixture(raw, spec);
    expect(state.v).toBe(1);
    expect(isValidDockTree(state.layout, IDS.filter(id => !state.hidden.includes(id)))).toBe(true);
    expect(state.hidden).toEqual([]);
  });

  it('falls back to the initial preset for an unknown one and keeps the layout', () => {
    const state = readFixture(workspacePreferenceRecord({ ...spec, presets: [{ ...focus, id: 'gone' }] }, { preset: 'gone', mode: 'fit', commands: [{ type: 'preset', id: 'gone' }] }), spec);
    expect(state.preset).toBe('balanced');
    expect(groupsOf(state.layout)).toEqual([['trend'], ['selector', 'detail', 'kpi']]);
  });

  it.each<[string, unknown, string[][]]>([
    ['an unknown id', savedFit(group(['trend', 'selector', 'ghost', 'detail', 'kpi'], 'ghost'), [...IDS, 'ghost']), [['trend', 'selector', 'detail', 'kpi']]],
    ['a duplicate id', hostile.duplicatePanel, [['trend', 'kpi'], ['selector', 'detail']]],
    ['an empty group', hostile.emptyGroup, [['trend', 'selector', 'detail', 'kpi']]],
  ])('repairs %s', (_name, raw, expected) => {
    expect(groupsOf(readFixture(raw, spec).layout)).toEqual(expected);
  });

  it.each<[string, unknown]>([
    ['a negative size', hostile.negativeWeight],
    ['a non-finite size', hostile.nonFiniteWeight],
    ['too few sizes', hostile.tooFewWeights],
  ])('replaces %s by equal shares', (_name, raw) => {
    expect(readFixture(raw, spec).layout).toMatchObject({ type: 'branch', sizes: [50, 50] });
  });

  it('adds a panel that is neither in the tree nor hidden to the primary\'s group, behind its active tab', () => {
    const raw = savedFit({ type: 'branch', dir: 'row', sizes: [50, 50], children: [group(['selector']), group(['detail', 'trend'], 'trend')] }, ['selector', 'detail', 'trend']);
    const state = readFixture(raw, spec);
    expect(groupsOf(state.layout)).toEqual([['selector'], ['detail', 'trend', 'kpi']]);
    expect(dockGroups(state.layout)[1]!.active).toBe('trend');
  });

  it('puts the primary back when the stored tree lacks it', () => {
    const raw = withLayout({ type: 'group', panels: ['selector', 'detail'], active: 'selector' });
    expect(panelOrder(readFixture(raw, spec).layout).sort()).toEqual([...IDS].sort());
  });

  it('keeps hidden panels out of the tree, and drops the primary, unknown ids and duplicates from the hidden list', () => {
    const state = readFixture(hostile.invalidHiddenIntents, spec);
    expect(state.hidden).toEqual(['detail']);
    expect(panelOrder(state.layout)).not.toContain('detail');
    expect(panelOrder(state.layout)).toContain('trend');
  });

  it('puts a hidden panel the tree still names out of the tree', () => {
    const state = readFixture(hostile.hiddenPanelInTree, spec);
    expect(state.hidden).toEqual(['kpi']);
    expect(panelOrder(state.layout)).not.toContain('kpi');
  });

  it('does not treat an array as a layout node, even one carrying node fields', () => {
    const state = readFixture(hostile.arrayLayoutNode, spec);
    expect(state.layout).toEqual(presetFixture(focus.layout, IDS));
  });

  it('does not throw on a cyclic value', () => {
    const loop: Record<string, unknown> = { type: 'branch', dir: 'row', sizes: [100], children: [] };
    (loop.children as unknown[]).push(loop);
    expect(() => readFixture({ v: 1, preset: 'focus', layout: loop, hidden: [] }, spec)).not.toThrow();
  });
});

describe('commands', () => {
  it('applyPreset arranges the panels that are shown and leaves hidden ones hidden', () => {
    const hidden = hide(initial, 'detail', 'trend');
    const next = choosePreset(hidden, focus);
    expect(next.preset).toBe('focus');
    expect(next.hidden).toEqual(['detail']);
    expect(groupsOf(next.layout)).toEqual([['trend'], ['selector', 'kpi']]);
  });

  it('resetLayout is the current preset\'s arrangement of every panel and clears hidden', () => {
    const moved = hide(choosePreset(initial, focus), 'kpi', 'trend');
    const reset = resetFixture(moved, focus);
    expect(reset.hidden).toEqual([]);
    expect(reset.preset).toBe('focus');
    expect(reset.layout).toEqual(presetFixture(focus.layout, IDS));
  });

  it.each(['selector', 'detail', 'kpi'])('hide(%s) never makes the primary smaller, in either preset', id => {
    for (const preset of [balanced, focus]) {
      const state = choosePreset(initial, preset);
      const before = areaOf(dockRoot(state.engine!.layout), 'trend');
      const next = hide(state, id, 'trend');
      expect(next.hidden).toEqual([id]);
      expect(panelOrder(next.layout)).not.toContain(id);
      const area = areaOf(dockRoot(next.engine!.layout), 'trend');
      expect(area.w * before.of).toBeGreaterThanOrEqual(before.w * area.of);
      expect(isValidDockTree(next.layout, IDS.filter(other => other !== id))).toBe(true);
    }
  });

  it('hidePanel leaves the primary, a hidden panel and an unknown id alone', () => {
    expect(hide(initial, 'trend', 'trend')).toBe(initial);
    expect(hide(initial, 'ghost', 'trend')).toBe(initial);
    const hidden = hide(initial, 'detail', 'trend');
    expect(hide(hidden, 'detail', 'trend')).toBe(hidden);
  });

  it.each([balanced, focus])('showPanel never covers the primary ($id)', preset => {
    const start = choosePreset(initial, preset);
    for (const id of ['selector', 'detail', 'kpi']) {
      const shown = show(hide(start, id, 'trend'), id, 'trend', preset);
      expect(shown.hidden).toEqual([]);
      expect(isValidDockTree(shown.layout, IDS)).toBe(true);
      expect(groupOf(shown.layout, 'trend')!.active).toBe('trend');
      expect(groupOf(shown.layout, id)!.panels).not.toContain('trend');
    }
    expect(show(initial, 'detail', 'trend', balanced)).toBe(initial);
  });

  it('showPanel puts the panel into the group of a preset sibling that is still shown, as the active tab', () => {
    // Switching from balanced to focus makes detail's saved place unavailable so the default rule places it.
    const hidden = choosePreset(hide(initial, 'detail', 'trend'), focus);
    const shown = show(hidden, 'detail', 'trend', focus);
    expect(groupsOf(shown.layout)).toEqual([['trend'], ['selector', 'kpi', 'detail']]);
    expect(groupOf(shown.layout, 'detail')!.active).toBe('detail');
  });

  it('showPanel without a sibling goes to the first group in reading order that is not the primary\'s', () => {
    // Move kpi before hiding detail and move it back afterward so detail's saved slot no longer matches balanced.
    const groupedKpi = editFixture(initial, { type: 'move', panelId: 'kpi', target: { panelId: 'selector', position: 'center' } });
    const hidden = hide(groupedKpi, 'detail', 'trend');
    const backToBalanced = editFixture(hidden, { type: 'move', panelId: 'kpi', target: { panelId: 'trend', position: 'top' } });
    const shown = show(backToBalanced, 'detail', 'trend', balanced);
    expect(groupsOf(shown.layout)).toEqual([['selector', 'detail'], ['kpi'], ['trend']]);
  });

  it('showPanel returns a collapsed panel beside its preset neighbour, never wrapping unrelated rows (#3450)', () => {
    // Preset: row A; then D left of a B/C stack; then row E. Without D the middle branch flattens, so the live layout has rows A, B, C, E.
    const nested: WorkspacePreset = { id: 'nested', layout: {
      type: 'branch', dir: 'column', sizes: [25, 50, 25], children: [group(['A']), {
        type: 'branch', dir: 'row', sizes: [30, 70], children: [group(['D']), { type: 'branch', dir: 'column', sizes: [50, 50], children: [group(['B']), group(['C'])] }],
      }, group(['E'])],
    } };
    const away = presetFixture(nested.layout, ['A', 'B', 'C', 'E']);
    expect(groupsOf(away)).toEqual([['A'], ['B'], ['C'], ['E']]);
    const nestedSpec: WorkspaceSpec = { panelIds: ['A', 'B', 'C', 'D', 'E'], primaryId: 'A', presets: [nested], initialPreset: nested.id };
    const collapsed = readFixture(workspacePreferenceRecord(nestedSpec, {
      mode: 'fit', commands: [{ type: 'collapse', panelId: 'D', edge: 'left' }],
    }), nestedSpec);
    const shown = show(collapsed, 'D', 'A', nested);
    expect(shown.collapsed).toEqual({ D: 'left' });
    expect(shown.layout).toMatchObject({ type: 'branch', dir: 'column', children: [
      { panels: ['A'] }, { type: 'branch', dir: 'row', children: [{ panels: ['D'] }, { panels: ['B'] }] }, { panels: ['C'] }, { panels: ['E'] },
    ] });
    expect(shown.layout.type === 'branch' && shown.layout.children[1]!.type === 'branch' && shown.layout.children[1]!.sizes).toEqual([30, 70]);
  });

  it('showPanel gives a collapsed panel its preset width back from the whole row, not only from its neighbour (#3450)', () => {
    const row: WorkspacePreset = { id: 'row', layout: { type: 'branch', dir: 'row', sizes: [20, 27, 53], children: [group(['T']), group(['M']), group(['R'])] } };
    const rowSpec: WorkspaceSpec = { panelIds: ['T', 'M', 'R'], primaryId: 'R', presets: [row], initialPreset: row.id };
    const collapsed = readFixture(workspacePreferenceRecord(rowSpec, {
      mode: 'fit', commands: [{ type: 'collapse', panelId: 'T', edge: 'left' }],
    }), rowSpec);
    const shown = show(collapsed, 'T', 'R', row);
    expect(groupsOf(shown.layout)).toEqual([['T'], ['M'], ['R']]);
    const sizes = shown.layout.type === 'branch' ? shown.layout.sizes.map(size => Math.round(size * 100) / 100) : [];
    expect(sizes).toEqual([20, 27, 53]);
  });

  it('showPanel splits to the right of the primary when only its group exists', () => {
    const twoPanels = { ...spec, panelIds: ['trend', 'detail'] };
    const alone = readFixture(workspacePreferenceRecord(twoPanels, {
      mode: 'fit', commands: [{ type: 'hide', panelId: 'detail' }],
    }), twoPanels);
    const shown = show(alone, 'detail', 'trend', balanced);
    expect(groupsOf(shown.layout)).toEqual([['trend'], ['detail']]);
    expect(shown.layout).toMatchObject({ type: 'branch', dir: 'row' });
  });

  it('tabAfterHide names the tab now active in the group the panel left, else the primary', () => {
    const state = choosePreset(initial, focus);
    const afterDetail = hide(state, 'detail', 'trend');
    expect(focusAfterHide(state, afterDetail, 'detail', 'trend')).toBe(groupOf(afterDetail.layout, 'selector')!.active);
    const lone = hide(initial, 'detail', 'trend');
    expect(focusAfterHide(initial, lone, 'detail', 'trend')).toBe('trend');
  });
});

describe('height mode and rows (#686)', () => {
  const columns: PanelWorkspaceLayout = { type: 'branch', dir: 'column', sizes: [1, 1, 1], children: [group(['trend']), group(['selector', 'detail']), group(['kpi'])] };
  const rowSpec: WorkspaceSpec = { ...spec, presets: [{ id: 'column', layout: columns }, balanced, focus], initialPreset: 'column', initialMode: 'fit' };
  const base = initialFixture(rowSpec);
  const stored = (extra: Record<string, unknown>) => ({ v: 1, preset: base.preset, layout: base.layout, hidden: [], ...extra });
  const saveRows = (rows?: number[], spec = rowSpec) => workspacePreferenceRecord(spec, { mode: 'stack', rows });
  const env = { minimum: () => 200, maximum: 700, baseline: 900, oneRow: 600 };

  it('a state written before the mode existed loads as fit, keeping preset, layout and hidden', () => {
    const state = readFixture(stored({}), rowSpec);
    expect(state).toEqual(base);
    expect(state.mode).toBeUndefined();
    expect(state.rows).toBeUndefined();
  });

  it.each<[string, unknown, number[] | undefined, boolean]>([
    ['valid rows are kept', saveRows([300, 420, 380]), [300, 420, 380], true],
    ['rows are rounded', hostile.fractionalRows, [300, 421, 380], true],
    ['a row under its minimum is raised to it', hostile.belowMinimumRow, [200, 420, 380], true],
    ['a non-number row drops the rows', hostile.nonNumberRow, undefined, true],
    ['a zero or negative row drops the rows', hostile.zeroHeightRow, undefined, true],
    ['a NaN or infinite row drops the rows', hostile.nonFiniteRow, undefined, true],
    ['an absurd row drops the rows', hostile.absurdHeightRow, undefined, true],
    ['rows that are not an array drop the rows', hostile.nonArrayRows, undefined, true],
    ['no rows at all is stack still to be measured', saveRows(), undefined, true],
    ['any other mode is fit, and rows are not read', stored({ mode: 'wide', rows: [300, 420, 380] }), undefined, false],
    ['rows without a mode are dropped', stored({ rows: [300, 420, 380] }), undefined, false],
  ])('%s', (_name, raw, rows, isStack) => {
    const state = readFixture(raw, rowSpec);
    expect(state.mode).toBe(isStack ? 'stack' : undefined);
    expect(state.rows).toEqual(rows);
    if (rows) expect(state.layout).toMatchObject({ sizes: [expect.any(Number), expect.any(Number), expect.any(Number)] });
  });

  it('uses the spec\'s row minimum when it has one', () => {
    const state = readFixture(saveRows([250, 420, 380]), { ...rowSpec, rowMinimum: () => 260 });
    expect(state.rows).toEqual([260, 420, 380]);
  });

  describe('a stored row under a newly declared preferred height (#2786)', () => {
    // `kpi` asks for 480 px (its row's preferred height); the other rows declare nothing.
    const heights = new Map([['kpi', 480]]);
    const preferredSpec: WorkspaceSpec = { ...rowSpec, preferredHeights: heights, rowPreferred: row => (panelOrder(row).includes('kpi') ? 480 : undefined) };

    it('is raised once to it, and the state records the declarations it saw', () => {
      const state = readFixture(saveRows([300, 420, 380]), preferredSpec);
      expect(state.rows).toEqual([300, 420, 480]);
      expect(state.preferredSeen).toEqual({ kpi: 480 });
    });

    it('keeps the user\'s smaller height after that, until the menu declares a larger one', () => {
      const shrunk = saveRows([300, 420, 380], preferredSpec);
      expect(readFixture(shrunk, preferredSpec).rows).toEqual([300, 420, 380]);
      const grown: WorkspaceSpec = { ...preferredSpec, preferredHeights: new Map([['kpi', 560]]), rowPreferred: row => (panelOrder(row).includes('kpi') ? 560 : undefined) };
      expect(readFixture(shrunk, grown).rows).toEqual([300, 420, 560]);
    });

    it('leaves a taller row, rows without a declaration and fit mode alone', () => {
      expect(readFixture(saveRows([300, 420, 600]), preferredSpec).rows).toEqual([300, 420, 600]);
      const fit = readFixture(workspacePreferenceRecord(rowSpec, { mode: 'fit' }), preferredSpec);
      expect(fit.mode).toBeUndefined();
      expect(fit.rows).toBeUndefined();
    });

    it('a new workspace starts with the declarations seen, so a later shrink is not undone', () => {
      expect(initialFixture(preferredSpec).preferredSeen).toEqual({ kpi: 480 });
      expect(initialFixture(rowSpec).preferredSeen).toBeUndefined();
    });

    it.each([NaN, Infinity, -1])('raises a valid declaration during re-match and leaves the row with %s alone', invalid => {
      const next = readFixture(saveRows([300, 420, 380]), {
        ...preferredSpec, panelIds: [...IDS, 'extra'], below: ['extra'],
        preferredHeights: new Map([['trend', invalid], ['kpi', 480]]),
        rowPreferred: row => (panelOrder(row).includes('trend') ? invalid : preferredSpec.rowPreferred?.(row)),
      });
      expect(next.rows).toEqual([300, 420, 480, 360]);
      expect(next.preferredSeen).toEqual({ kpi: 480 });
    });
  });

  it('never throws on garbage and gives a usable fit state', () => {
    for (const raw of [null, 1, 'x', [], { v: 1, mode: 'stack', rows: null, layout: 5 }, { v: 2, mode: 'stack', rows: [1] }]) {
      expect(() => readFixture(raw, rowSpec)).not.toThrow();
      expect(isValidDockTree(readFixture(raw, rowSpec).layout, IDS)).toBe(true);
    }
  });

  it('projects the rows onto the top-level shares and serialises mode and rows after the old fields', () => {
    const state = stackFixture(base, 'stack', [300, 300, 600]);
    expect(state.layout).toMatchObject({ sizes: [25, 25, 50] });
    expect(Object.keys(state.engine!)).toEqual(['version', 'preset', 'layout']); // O-1 owner decision
    expect(Object.keys(editFixture(state, { type: 'mode', mode: 'fit' }).engine!)).toEqual(['version', 'preset', 'layout', 'arranged']); // O-1 owner decision + #4443 written arranged marker
  });

  describe('row lineage after commands', () => {
    const stacked = stackFixture(base, 'stack', [300, 500, 400]);
    it('hiding the only panel of a row drops that row and keeps the others\' px', () => {
      const next = editFixture(stacked, { type: 'hide', panelId: 'kpi' }, rowSpec, env);
      expect(next.rows).toEqual([300, 500]);
    });
    it('showing it again adds a 360 row only when it makes a row', () => {
      const hidden = editFixture(stacked, { type: 'hide', panelId: 'kpi' }, rowSpec, env);
      const shown = editFixture(hidden, { type: 'show', panelId: 'kpi' }, rowSpec, env);
      expect(shown.rows!.slice(0, 2)).toEqual([300, 500]);
      expect(shown.rows!.length).toBe(topLevelRowCount(shown));
    });
    it('a preset or 기본 배치 derives the rows again from the shares and the baseline, and repeating it adds no height', () => {
      const fit = { ...env, baseline: 1500 };
      const once = editFixture(stacked, { type: 'reset' }, rowSpec, fit);
      expect(once.rows).toEqual([500, 500, 500]);
      const again = editFixture(once, { type: 'reset' }, rowSpec, fit);
      expect(again.rows).toEqual(once.rows);
    });
    it('rows still to be measured stay so through an edit', () => {
      const pending = stackFixture(base, 'stack');
      const edited = editFixture(pending, { type: 'hide', panelId: 'x' }, rowSpec);
      expect(edited).toMatchObject({ mode: 'stack' });
      expect(edited.rows).toBeUndefined();
    });
  });
});

const topLevelRowCount = (state: { layout: DockNode }) => (state.layout.type === 'branch' && state.layout.dir === 'column' ? state.layout.children.length : 1);

describe('default start and stackPreset (ADR-0130)', () => {
  const column: WorkspacePreset = { id: 'column', layout: { type: 'branch', dir: 'column', sizes: [1, 1, 1], children: [group(['trend']), group(['selector', 'detail']), group(['kpi'])] } };
  const withStack: WorkspaceSpec = { ...spec, presets: [balanced, focus, column], stackPreset: 'column' };
  const env = { minimum: () => 200, maximum: 700, baseline: 900, oneRow: 600 };
  const fit = (state: Fixture) => stackFixture(state, 'fit');

  it('an untouched workspace starts in stack on stackPreset; initialMode fit starts on initialPreset; no stackPreset starts on initialPreset', () => {
    expect(initialFixture(withStack)).toMatchObject({ preset: 'column', mode: 'stack' });
    expect(initialFixture({ ...withStack, initialMode: 'fit' })).toMatchObject({ preset: 'balanced' });
    expect(initialFixture({ ...withStack, initialMode: 'fit' }).mode).toBeUndefined();
    expect(initialFixture(spec)).toMatchObject({ preset: 'balanced', mode: 'stack' });
  });

  it('an unknown stackPreset is ignored (exact lookup, never the first preset)', () => {
    expect(initialFixture({ ...withStack, stackPreset: 'nope' })).toMatchObject({ preset: 'balanced', mode: 'stack' });
    const fitState = fit(initialFixture({ ...withStack, stackPreset: 'nope', initialMode: 'fit' }));
    expect(arrangeMode(fitState, 'stack', { ...withStack, stackPreset: 'nope' }, env).layout).toEqual(fitState.layout);
  });

  it('storage is never rewritten on load: a stored fit, a stored stack and a value without mode keep their layout', () => {
    const stored = workspacePreferenceRecord(withStack, { mode: 'fit' });
    expect(readFixture(stored, withStack)).toMatchObject({ preset: 'balanced' });
    expect(readFixture(stored, withStack).mode).toBeUndefined();
    expect(readFixture(workspacePreferenceRecord(withStack, { mode: 'stack', rows: [300] }), withStack)).toMatchObject({ preset: 'balanced', mode: 'stack' });
    expect(readFixture(null, withStack)).toMatchObject({ preset: 'column', mode: 'stack' });
  });

  it('fit to stack applies stackPreset only while the layout still is the initial preset', () => {
    const untouched = fit(initialFixture({ ...withStack, initialMode: 'fit' }));
    const switched = arrangeMode(untouched, 'stack', withStack, env);
    expect(switched).toMatchObject({ preset: 'column', mode: 'stack' });
    expect(groupsOf(switched.layout)).toEqual([['trend'], ['selector', 'detail'], ['kpi']]);
    const moved = readFixture(workspacePreferenceRecord(withStack, { mode: 'fit', layout: focus.layout }), withStack);
    expect(arrangeMode(moved, 'stack', withStack, env).layout).toEqual(moved.layout);
  });

  it('stack to fit applies the initial preset only while the layout still is the stackPreset arrangement', () => {
    const stacked = readFixture(workspacePreferenceRecord(withStack, { preset: 'column', mode: 'stack' }), withStack);
    expect(arrangeMode(stacked, 'fit', withStack, env)).toMatchObject({ preset: 'balanced' });
    expect(arrangeMode(stacked, 'fit', withStack, env).mode).toBeUndefined();
    const moved = readFixture(workspacePreferenceRecord(withStack, { preset: 'column', mode: 'stack', layout: focus.layout }), withStack);
    const back = arrangeMode(moved, 'fit', withStack, env);
    expect(back.layout).toEqual(moved.layout);
    expect(back.mode).toBeUndefined();
  });

  it('resized splits, reordered tabs, and unmarked old records count as arranged; marked following active tab does not (#4443)', () => {
    const tweaked = readFixture(workspacePreferenceRecord(withStack, {
      mode: 'fit', layout: { ...balanced.layout, sizes: [9, 1, 5] } as PanelWorkspaceLayout,
    }), withStack);
    expect(arrangeMode(tweaked, 'stack', withStack, env).preset).toBe('balanced');
    const spec2 = { ...withStack, presets: [{ id: 'balanced', layout: group(['trend', 'selector', 'detail', 'kpi']) }, column] };
    const reordered = readFixture(workspacePreferenceRecord(spec2, {
      mode: 'fit', layout: group(['kpi', 'detail', 'selector', 'trend'], 'detail'),
    }), spec2);
    expect(arrangeMode(reordered, 'stack', spec2, env).preset).toBe('balanced');
    const unmarkedActiveOnly = readFixture(workspacePreferenceRecord(spec2, {
      mode: 'fit', layout: group(['trend', 'selector', 'detail', 'kpi'], 'detail'),
    }), spec2);
    expect(arrangeMode(unmarkedActiveOnly, 'stack', spec2, env).preset).toBe('balanced');
    const markedBase = readFixture(workspacePreferenceRecord(spec2, { mode: 'fit' }), spec2);
    const markedActiveOnly = editFixture(markedBase, { type: 'activate', panelId: 'detail' }, spec2, env);
    expect(arrangeMode(markedActiveOnly, 'stack', spec2, env).preset).toBe('column');
  });

  it('hidden panels: the layout is compared with the preset arranged over the panels now shown', () => {
    const untouched = fit(initialFixture({ ...withStack, initialMode: 'fit' }));
    const hidden = hide(untouched, 'detail', 'trend');
    const switched = arrangeMode(hidden, 'stack', withStack, env);
    expect(switched.preset).toBe('column');
    expect(panelOrder(switched.layout).sort()).toEqual(['kpi', 'selector', 'trend']);
    expect(switched.hidden).toEqual(['detail']);
  });

  it('without a stackPreset every transition keeps the arrangement', () => {
    const untouched = fit(initialFixture({ ...spec, initialMode: 'fit' }));
    expect(arrangeMode(untouched, 'stack', spec, env).layout).toEqual(untouched.layout);
    expect(arrangeMode(arrangeMode(untouched, 'stack', spec, env), 'fit', spec, env).layout).toEqual(untouched.layout);
  });

  it('기본 배치 keeps the current preset and the mode', () => {
    const stacked = initialFixture(withStack);
    expect(resetFixture(stacked, column)).toMatchObject({ preset: 'column', mode: 'stack' });
  });
});

describe('placement below (#2398)', () => {
  const below: WorkspaceSpec = { ...spec, panelIds: [...IDS, 'extra'], presets: [focus], initialPreset: 'focus', below: ['extra'] };
  const lastRow = (tree: DockNode) => tree.type === 'branch' && tree.dir === 'column' ? tree.children[tree.children.length - 1] : undefined;

  it('a below panel the preset does not name is the last row of a fresh workspace and of a preset switch', () => {
    const fresh = initialFixture({ ...below, initialMode: 'fit' });
    expect(lastRow(fresh.layout)).toMatchObject({ type: 'group', panels: ['extra'] });
    expect(lastRow(choosePreset(fresh, focus, ['extra']).layout)).toMatchObject({ type: 'group', panels: ['extra'] });
    expect(lastRow(resetFixture(fresh, focus, ['extra']).layout)).toMatchObject({ type: 'group', panels: ['extra'] });
  });

  it('a below panel joining a stored layout gets a new last row; stored stack rows keep their px and the new row gets 360', () => {
    const stored = stackFixture(initialFixture({ ...spec, presets: [focus], initialPreset: 'focus', initialMode: 'fit' }), 'stack', [500]);
    const next = readFixture(stored, below);
    expect(lastRow(next.layout)).toMatchObject({ type: 'group', panels: ['extra'] });
    expect(groupOf(next.layout, 'trend')?.active).toBe('trend');
    expect(next.rows).toEqual([500, 360]);
  });

  it('a below panel replacing a gone row: the surviving row keeps its own px (not the gone row\'s) and the new row gets 360', () => {
    const swap: WorkspaceSpec = { ...spec, panelIds: ['trend', 'extra'], presets: [{ id: 'focus', layout: { type: 'group', panels: ['trend'] } }], initialPreset: 'focus', below: ['extra'] };
    const raw = workspacePreferenceRecord({ ...below, panelIds: ['selector', 'trend'], below: [] }, {
      mode: 'stack', rows: [250, 600],
      layout: { type: 'branch', dir: 'column', sizes: [30, 70], children: [group(['selector']), group(['trend'])] },
    });
    const next = readFixture(raw, swap);
    expect(topLevelRows(next.layout).map(panelOrder)).toEqual([['trend'], ['extra']]);
    expect(next.rows).toEqual([600, 360]);
  });

  it('a below panel already placed by the user stays where it is', () => {
    const placed = readFixture(workspacePreferenceRecord(below, {
      mode: 'fit',
      layout: { type: 'branch', dir: 'row', sizes: [50, 50], children: [group(['trend', 'extra'], 'trend'), group(['selector', 'detail', 'kpi'], 'selector')] },
    }), below);
    expect(groupOf(placed.layout, 'extra')?.panels).toEqual(['trend', 'extra']);
  });

  it('uses the prior row height and declarations when a below panel leaves', () => {
    const saved = (rows: number[], preferredHeights?: WorkspaceSpec['preferredHeights']) => {
      const declaration = { ...below, preferredHeights };
      return readFixture(workspacePreferenceRecord(declaration, { mode: 'stack', rows }), declaration);
    };
    const previous = saved([300, 500]);
    const remaining = { ...below, panelIds: IDS, below: [], preferredHeights: new Map([['trend', 480]]), rowPreferred: () => 480 };
    expect(stageFixture(previous, remaining, ['extra'])).toMatchObject({ rows: [480], preferredSeen: { trend: 480 } });
    expect(stageFixture(saved([300, 500], new Map([['trend', 480]])), remaining, ['extra']).rows).toEqual([300]);
    expect(stageFixture(previous, { ...remaining, rowMinimum: () => 650 }, ['extra'], 400).rows).toEqual([650]);
    const taller = saved([720, 500]);
    const grown = { ...remaining, preferredHeights: new Map([['trend', 800]]), rowPreferred: () => 800 };
    expect(stageFixture(taller, grown, ['extra'], 600).rows).toEqual([720]);
  });

  it('a panel without placement still joins the primary group as a tab', () => {
    const next = readFixture(initialFixture({ ...spec, presets: [focus], initialPreset: 'focus' }), { ...below, below: [] });
    expect(groupOf(next.layout, 'extra')?.panels).toContain('trend');
  });
});

describe('shared lower rows (#2490)', () => {
  const base: WorkspaceSpec = {
    panelIds: ['matrix', 'settings', 'runs'],
    primaryId: 'matrix',
    presets: [{ id: 'matrix', layout: group(['matrix']) }],
    initialPreset: 'matrix',
    initialMode: 'fit',
    sharedRows: [{ id: 'trends', panels: ['settings', 'runs'] }],
  };
  const only = (id: string): WorkspaceSpec => ({ ...base, panelIds: ['matrix', id] });
  const saveFitSplit = (storage: PanelWorkspaceStorage) => {
    const settings = only('settings');
    const layout: PanelWorkspaceLayout = {
      type: 'branch', dir: 'column', sizes: [63, 37], children: [group(['matrix']), group(['settings'])],
    };
    seedWorkspacePreference(settings, {
      mode: 'fit',
      commands: [{ type: 'engineEdit', edit: { kind: 'structure', root: presetRoot({ id: 'matrix', layout }, settings.panelIds, settings.primaryId) } }],
    }, { key: 'workspace', storage });
  };

  it('keeps a raised shared row height when a member leaves', () => {
    const size = { id: 'trends', share: 35, height: 300, widths: { settings: 40, runs: 60 } };
    const layout: PanelWorkspaceLayout = {
      type: 'branch', dir: 'column', sizes: [65, 35], children: [group(['matrix']), {
        type: 'branch', dir: 'row', sizes: [40, 60], children: [group(['settings']), group(['runs'])],
      }],
    };
    const raw = workspacePreferenceRecord(base, {
      mode: 'fit', rows: [410, 300], commands: [
        { type: 'engineEdit', edit: { kind: 'structure', root: presetRoot({ id: 'matrix', layout }, base.panelIds, base.primaryId) } },
        { type: 'mode', mode: 'stack' },
      ],
    });
    const preferred = { ...base, preferredHeights: new Map([['settings', 480]]), rowPreferred: (row: DockNode) => (panelOrder(row).includes('settings') ? 480 : undefined) };
    const restored = readFixture(raw, preferred);
    const remaining = { ...preferred, panelIds: ['matrix', 'settings'], sharedRows: [{ id: 'trends', panels: ['settings'] }] };
    expect(restored.rows).toEqual([410, 480]);
    expect(restored.sharedRowSizes).toEqual([{ ...size, height: 480 }]);
    expect(stageFixture(restored, remaining, []).rows).toEqual([410, 480]);
  });

  it('uses the stored fit share when the settings trend first joins the live panel set', () => {
    const storage = memoryStorage();
    const settings = { ...only('settings'), sharedRows: [] };
    const layout: PanelWorkspaceLayout = {
      type: 'branch', dir: 'column', sizes: [63, 37], children: [group(['matrix']), group(['settings'])],
    };
    seedWorkspacePreference(settings, {
      mode: 'fit', commands: [
        { type: 'moveBelow', panelId: 'settings' },
        { type: 'engineEdit', edit: { kind: 'structure', root: presetRoot({ id: 'matrix', layout }, settings.panelIds, settings.primaryId) } },
      ],
    }, { key: 'workspace', storage });
    const setItem = vi.spyOn(storage, 'setItem');
    const loaded = fromStorage('workspace', { ...base, panelIds: ['matrix'], sharedRows: [] }, storage);
    if (loaded === null) throw new Error('Expected the saved preference');
    expect(panelOrder(loaded.layout)).toEqual(['matrix']);
    toStorage('workspace', loaded, storage);
    expect(storedPercent({ getItem: () => setItem.mock.calls[0]![1] }, 'workspace:v2')).toEqual({ // O-1 owner decision
      v: 1, preset: 'matrix', layout: group(['matrix'], 'matrix'), hidden: [],
    });

    const spec = { ...only('settings'), sharedRows: [{ id: 'trends', panels: ['settings'] }] };
    const opened = stageFixture(loaded, spec, []);
    expect(opened.layout).toMatchObject({ dir: 'column', sizes: [63, 37] });
    const hidden = hide(opened, 'settings', spec.primaryId);
    const reopened = show(hidden, 'settings', spec.primaryId, spec.presets[0]!, [], spec.sharedRows);
    expect(reopened.layout).toMatchObject({ dir: 'column', sizes: [63, 37] });
    const resized = resizeFixture(reopened, {
      ...reopened, layout: { type: 'branch', dir: 'column', sizes: [60, 40], children: topLevelRows(reopened.layout) },
    }, spec.sharedRows);
    const absent = stageFixture(resized, { ...spec, panelIds: ['matrix'], sharedRows: [] }, []);
    expect(stageFixture(absent, spec, []).layout).toMatchObject({ dir: 'column', sizes: [60, 40] });
  });

  it('remembers a legacy 63/37 fit split when the settings trend is first hidden and shown', () => {
    const storage = memoryStorage();
    saveFitSplit(storage);
    const loaded = fromStorage('workspace', only('settings'), storage);
    if (loaded === null) throw new Error('Expected the saved preference');
    const hidden = hide(loaded, 'settings', base.primaryId);
    const reopened = show(hidden, 'settings', base.primaryId, base.presets[0]!, [], base.sharedRows);
    expect(reopened.layout).toMatchObject({ dir: 'column', sizes: [63, 37] });
  });

  it('does not remember an automatically redistributed fit split after reloading a current preference', () => {
    const spec = { ...base, sharedRows: [{ id: 'settings-row', panels: ['settings'] }, { id: 'runs-row', panels: ['runs'] }] };
    const initial = initialFixture(spec);
    const hidden = hide(initial, 'runs', base.primaryId);
    let stored: string | null = null;
    const storage = { getItem: () => stored, setItem: (_key: string, value: string) => { stored = value; } };
    toStorage('workspace', hidden, storage); // O-1 owner decision
    const loaded = fromStorage('workspace', spec, storage);
    if (loaded === null) throw new Error('Expected the current preference');
    expect(loaded.sharedRowSizes).toBeUndefined();
    const reopened = show(loaded, 'runs', base.primaryId, base.presets[0]!, [], spec.sharedRows);
    expect(reopened.layout).toEqual(initial.layout);
  });

  it.each([
    ['settings', 'runs'],
    ['runs', 'settings'],
  ])('restores default and manually resized fit shares after hiding %s then %s', (first, second) => {
    const sharedRows = [{ id: 'settings-row', panels: ['settings'] }, { id: 'runs-row', panels: ['runs'] }];
    const separate = { ...base, sharedRows };
    const initial = initialFixture(separate);
    const env = { baseline: 850, minimum: () => 200, maximum: 2000, oneRow: 850 };
    const remove = (state: Fixture, panelId: string) => editFixture(state, { type: 'hide', panelId }, separate, env);
    const open = (state: Fixture, panelId: string) => editFixture(state, { type: 'show', panelId }, separate, env);
    const cycle = (state: Fixture) => open(open(remove(remove(state, first), second), first), second);
    const shares = (state: Fixture) => {
      const root = dockRoot(state.engine!.layout);
      return root.type === 'branch' ? root.sizes : [];
    };
    const expectShares = (state: typeof initial, expected: typeof initial) => {
      expect(shares(state)).toHaveLength(shares(expected).length);
      const actual = shares(state);
      const wanted = shares(expected);
      wanted.forEach((share, index) => expect(BigInt(actual[index]!) * BigInt(sumWeights(wanted))).toBe(BigInt(share) * BigInt(sumWeights(actual))));
    };
    const reopened = cycle(initial);
    expectShares(reopened, initial);
    expect(reopened.sharedRowSizes).toBeUndefined();

    if (initial.layout.type !== 'branch') throw new Error('Expected three fit rows');
    const resized = resizeFixture(initial, { ...initial, layout: { ...initial.layout, sizes: [45, 20, 35] } }, sharedRows);
    expectShares(cycle(resized), resized);
    const oneAbsent = readFixture(resized, { ...separate, panelIds: separate.panelIds.filter(panel => panel !== first) });
    const bothAbsent = readFixture(oneAbsent, { ...separate, panelIds: ['matrix'] });
    const restored = readFixture(bothAbsent, separate);
    expectShares(restored, resized);
  });

  it.each(['settings', 'runs'])('fills the lower row with %s and joins its sibling in declaration order', id => {
    const old = { v: 1, preset: 'matrix', layout: group(['matrix']), hidden: [] };
    const lone = readFixture(old, only(id));
    expect(topLevelRows(lone.layout)).toEqual([
      { type: 'group', panels: ['matrix'], active: 'matrix' },
      { type: 'group', panels: [id], active: id },
    ]);
    expect(readFixture(lone, base).layout).toEqual(initialFixture(base).layout);
  });

  it('keeps the resized height and split through a saved preference with both panels absent, and clears them on reset', () => {
    const initial = initialFixture(base);
    const [matrix, trends] = topLevelRows(initial.layout);
    if (trends?.type !== 'branch') throw new Error('Expected a split row');
    const layout: DockNode = { type: 'branch', dir: 'column', sizes: [63, 37], children: [matrix!, { ...trends, sizes: [28, 72] }] };
    const resized = resizeFixture(initial, { ...initial, layout }, base.sharedRows!);
    const alone = readFixture(resized, { ...base, panelIds: ['matrix'] });
    expect(topLevelRows(alone.layout)).toHaveLength(1);
    const restored = readFixture(JSON.parse(JSON.stringify(alone.engine)), base);
    expect(restored.layout).toEqual(layout);
    const reset = resetFixture(alone, base.presets[0]!, [], base.sharedRows);
    expect(readFixture(reset, base).layout).toEqual(initial.layout);
  });

  it('restores stack height and split after hiding both members and showing them in reverse order', () => {
    const initial = initialFixture({ ...base, initialMode: 'stack' });
    const [matrix, trends] = topLevelRows(initial.layout);
    if (trends?.type !== 'branch') throw new Error('Expected a split row');
    const layout: DockNode = { type: 'branch', dir: 'column', sizes: [50, 50], children: [matrix!, { ...trends, sizes: [28, 72] }] };
    const withSplit = resizeFixture(initial, { ...initial, layout }, base.sharedRows!);
    const measured = stackFixture(withSplit, 'stack', [410, 360]);
    const resized = resizeFixture(measured, stackFixture(withSplit, 'stack', [410, 510]), base.sharedRows!);
    const env = { baseline: 850, minimum: () => 200, maximum: 2000, oneRow: 850 };
    const remove = (state: Fixture, panelId: string) => editFixture(state, { type: 'hide', panelId }, base, env);
    const open = (state: Fixture, panelId: string) => editFixture(state, { type: 'show', panelId }, base, env);
    const lone = remove(resized, 'runs');
    const neither = remove(lone, 'settings');
    expect(topLevelRows(neither.layout)).toHaveLength(1);
    const reversed = open(open(neither, 'runs'), 'settings');
    expect(reversed.rows).toEqual(resized.rows);
    expect(reversed.layout).toEqual(resized.layout);
  });
});

import { describe, expect, it } from 'vitest';
import type { FreeBranch, FreeGroup, FreeNode, Layout } from '../../../dock/engine/tree';
import { applyCommand } from '../commands';
import { readWorkspace } from '../read';
import type { Command, Ctx, WorkspaceSpec, WorkspaceState } from '../types';

const group = (...panels: string[]): FreeGroup => ({ type: 'group', panels, active: panels[0]! });
const split = <D extends FreeBranch['dir']>(dir: D, sizes: number[], ...children: FreeNode[]): FreeBranch & { dir: D } =>
  ({ type: 'branch', dir, sizes, children });
const preferences = (state: WorkspaceState) => JSON.parse(JSON.stringify(state)) as unknown;

describe('hidden reopen after edits (C1, C2, C1-R)', () => {
  const viewport = { visible: 1000, fitBaseline: 900, oneRow: 500 };
  const rowList = (layout: Layout) => layout.mode === 'stack'
    ? layout.rows.map(({ node, px }) => ({ panels: node.type === 'group' ? [node.panels] : node.children.map(child => child.type === 'group' ? child.panels : []), px }))
    : [];

  function configuration() {
    const panelIds = ['matrix', 'hwTrend', 'configTrend', 'comparison'];
    const spec: WorkspaceSpec = {
      panelIds,
      primaryId: 'matrix',
      initialPreset: 'base',
      initialMode: 'stack',
      presets: [{ id: 'base', layout: group('matrix') }],
      sharedRows: [
        { id: 'trend', panels: ['configTrend', 'hwTrend'] },
        { id: 'comparison', panels: ['comparison'] },
      ],
      features: { edges: ['left'] },
    };
    const ctx: Ctx = { spec, viewport };
    const start: WorkspaceState = {
      version: 2,
      preset: 'base',
      layout: {
        mode: 'stack',
        rows: [
          { node: group('matrix'), px: 460 },
          { node: group('hwTrend'), px: 480 },
          { node: group('configTrend'), px: 500 },
          { node: group('comparison'), px: 520 },
        ],
      },
    };
    const run = (state: WorkspaceState, ...commands: Command[]) =>
      commands.reduce((current, command) => applyCommand(current, command, ctx), state);
    return { start, run, ctx, spec };
  }

  it('C1 Configuration restores the original four rows when both hidden panels reopen without edits', () => {
    const { start, run } = configuration();
    const hidden = run(start, { type: 'hide', panelId: 'hwTrend' }, { type: 'hide', panelId: 'configTrend' });
    const reopenedBoth = run(hidden, { type: 'show', panelId: 'hwTrend' }, { type: 'show', panelId: 'configTrend' });
    expect(rowList(reopenedBoth.layout)).toEqual([
      { panels: [['matrix']], px: 460 },
      { panels: [['hwTrend']], px: 480 },
      { panels: [['configTrend']], px: 500 },
      { panels: [['comparison']], px: 520 },
    ]);
  });

  it('C1 Configuration keeps the 500 px slot after collapsing, floating, or deleting the first reopened panel', () => {
    const { start, run, spec, ctx } = configuration();
    const hidden = run(start, { type: 'hide', panelId: 'hwTrend' }, { type: 'hide', panelId: 'configTrend' });
    const reopenedHw = run(hidden, { type: 'show', panelId: 'hwTrend' });
    expect(reopenedHw.panels?.configTrend).toEqual(hidden.panels?.configTrend);

    // Collapse hwTrend to left edge, round-trip preference, then reopen configTrend -> returns between matrix and comparison at 500 px.
    const collapsed = run(reopenedHw, { type: 'collapse', panelId: 'hwTrend', edge: 'left' });
    const reloaded = readWorkspace(preferences(collapsed), spec, ctx);
    const afterCollapse = run(reloaded, { type: 'show', panelId: 'configTrend' });
    expect(rowList(afterCollapse.layout)).toEqual([
      { panels: [['matrix']], px: 460 },
      { panels: [['configTrend']], px: 500 },
      { panels: [['comparison']], px: 520 },
    ]);
    expect(afterCollapse.panels?.hwTrend?.place.at).toBe('edge');
    expect(afterCollapse.panels?.configTrend).toBeUndefined();

    // Float hwTrend, then reopen configTrend -> returns between matrix and comparison at 500 px.
    const floated = run(reopenedHw, { type: 'float', panelId: 'hwTrend', box: { x: 40, y: 40, width: 360, height: 260 } });
    const afterFloat = run(readWorkspace(preferences(floated), spec, ctx), { type: 'show', panelId: 'configTrend' });
    expect(rowList(afterFloat.layout)).toEqual([
      { panels: [['matrix']], px: 460 },
      { panels: [['configTrend']], px: 500 },
      { panels: [['comparison']], px: 520 },
    ]);
    expect(afterFloat.panels?.hwTrend?.place.at).toBe('float');

    // Permanently delete hwTrend, then reopen configTrend -> returns between matrix and comparison at 500 px and hwTrend stays cleared.
    const deleted = run(reopenedHw, { type: 'delete', panelId: 'hwTrend' });
    const afterDelete = run(readWorkspace(preferences(deleted), spec, ctx), { type: 'show', panelId: 'configTrend' });
    expect(rowList(afterDelete.layout)).toEqual([
      { panels: [['matrix']], px: 460 },
      { panels: [['configTrend']], px: 500 },
      { panels: [['comparison']], px: 520 },
    ]);
    expect(afterDelete.panels?.hwTrend).toEqual({ place: { at: 'hidden' } });
  });

  it('C1-R Configuration opens the 360 px default row when a saved witness is collapsed', () => {
    const { start, run, spec, ctx } = configuration();
    const originallyHidden = run(start, { type: 'hide', panelId: 'configTrend' });
    const changed = run(originallyHidden, { type: 'collapse', panelId: 'hwTrend', edge: 'left' });
    const fallback = run(readWorkspace(preferences(changed), spec, ctx), { type: 'show', panelId: 'configTrend' });
    expect(rowList(fallback.layout)).toEqual([
      { panels: [['matrix']], px: 460 },
      { panels: [['comparison']], px: 520 },
      { panels: [['configTrend']], px: 360 },
    ]);
  });

  it('HW Time 17-panel case: main restores the declared table beside its anchor at 415 px (C2)', () => {
    const extraPairs = Array.from({ length: 6 }, (_, index) => [`p${index + 1}`, `h${index + 1}`] as const);
    const panelIds = ['primary', 'table', 'anchor', 'other', 'aux', ...extraPairs.flat()];
    const spec: WorkspaceSpec = {
      panelIds,
      primaryId: 'primary',
      initialPreset: 'base',
      initialMode: 'stack',
      presets: [{ id: 'base', layout: group('primary') }],
      sharedRows: [{ id: 'table-pair', panels: ['table'] }],
      preserveStackRowHeight: new Set(['table']),
    };
    const ctx: Ctx = { spec, viewport };
    const start: WorkspaceState = {
      version: 2,
      preset: 'base',
      layout: {
        mode: 'stack',
        rows: [
          { node: group('primary'), px: 460 },
          { node: split('row', [500_000, 500_000], group('table'), group('anchor')), px: 415 },
          { node: group('other', 'aux'), px: 360 },
          ...extraPairs.map(([keep, hide]) => ({ node: group(keep, hide), px: 360 })),
        ],
      },
    };
    const run = (state: WorkspaceState, ...commands: Command[]) =>
      commands.reduce((current, command) => applyCommand(current, command, ctx), state);

    const beforeReopen = run(
      start,
      { type: 'hide', panelId: 'table' },
      { type: 'moveBelow', panelId: 'primary' },
      { type: 'move', panelId: 'aux', target: { panelId: 'anchor', position: 'center' } },
      { type: 'hide', panelId: 'aux' },
      ...extraPairs.map(([, hide]): Command => ({ type: 'hide', panelId: hide })),
    );

    const reopened = run(beforeReopen, { type: 'show', panelId: 'table' });
    expect(reopened.layout.mode).toBe('stack');
    if (reopened.layout.mode !== 'stack') return;
    expect(reopened.layout.rows[0]).toEqual({
      node: split('row', [500_000, 500_000], group('table'), group('anchor')),
      px: 415,
    });
    expect(reopened.panels?.table).toBeUndefined();
    expect(reopened.panels?.aux?.place.at).toBe('hidden');

    // A second hidden standalone row leaves the declared table on the same main fallback.
    const linkedIds = [...panelIds, 'bridge'];
    const linkedCtx: Ctx = { spec: { ...spec, panelIds: linkedIds }, viewport };
    const linkedStart: WorkspaceState = {
      ...start,
      layout: {
        mode: 'stack',
        rows: [...(start.layout.mode === 'stack' ? start.layout.rows : []), { node: group('bridge'), px: 380 }],
      },
    };
    const runLinked = (state: WorkspaceState, ...commands: Command[]) =>
      commands.reduce((current, command) => applyCommand(current, command, linkedCtx), state);
    const linkedBeforeReopen = runLinked(
      linkedStart,
      { type: 'hide', panelId: 'table' },
      { type: 'moveBelow', panelId: 'primary' },
      { type: 'move', panelId: 'aux', target: { panelId: 'anchor', position: 'center' } },
      { type: 'hide', panelId: 'aux' },
      ...extraPairs.map(([, hide]): Command => ({ type: 'hide', panelId: hide })),
      { type: 'hide', panelId: 'bridge' },
    );
    const linkedReopened = runLinked(linkedBeforeReopen, { type: 'show', panelId: 'table' });
    expect(linkedReopened.layout.mode).toBe('stack');
    if (linkedReopened.layout.mode !== 'stack') return;
    expect(linkedReopened.layout.rows[0]).toEqual({
      node: split('row', [500_000, 500_000], group('table'), group('anchor')),
      px: 415,
    });
  });
});

describe('Cycle Time after editing a hidden split', () => {
  const balanced = split('row', [68, 32], group('trend'),
    split('column', [38, 62], group('summary'), group('distribution', 'slow')));
  const column = split('column', [34, 33, 33], group('trend'),
    split('row', [40, 60], group('summary'), group('distribution')), group('slow'));
  const stackSpec: WorkspaceSpec = {
    panelIds: ['summary', 'trend', 'distribution', 'slow'],
    primaryId: 'trend',
    initialPreset: 'balanced',
    initialMode: 'stack',
    stackPreset: 'column',
    presets: [{ id: 'balanced', layout: balanced }, { id: 'column', layout: column }],
  };
  const viewport = { visible: 1000, fitBaseline: 900, oneRow: 500 };
  const run = (state: WorkspaceState, ctx: Ctx, ...commands: Command[]) =>
    commands.reduce((current, command) => applyCommand(current, command, ctx), state);

  it.each(['default', 'slot'] as const)('C3-R (a): arranged preset pick + move + hide keeps preset and converts geometry on mode switch (%s)', policy => {
    const spec: WorkspaceSpec = policy === 'slot' ? { ...stackSpec, features: { returnTo: 'slot' } } : stackSpec;
    const ctx = { spec, viewport };
    const start = run(readWorkspace(null, spec, ctx), ctx, { type: 'preset', id: 'column' });
    const moved = run(start, ctx, { type: 'move', panelId: 'slow', target: { panelId: 'summary', position: 'bottom' } });
    const hidden = run(moved, ctx, { type: 'hide', panelId: 'distribution' });
    const fit = run(hidden, ctx, { type: 'mode', mode: 'fit' });
    expect(fit.preset).toBe('column');
    expect(fit.arranged).toBe(true);
    expect(fit.panels?.distribution?.slot?.row).toBe(1);
    expect(fit.layout.mode).toBe('fit');

    for (const current of [fit, readWorkspace(preferences(fit), spec, ctx)]) {
      const reopened = run(current, ctx, { type: 'show', panelId: 'distribution' });
      expect(reopened.preset).toBe('column');
      expect(reopened.layout).toEqual({
        mode: 'fit',
        root: split('column', [367, 200, 200], group('trend'),
          { ...group('summary', 'distribution'), active: 'distribution' }, group('slow')),
      });
    }
  });

  it.each(['default', 'slot'] as const)('C3-R (b): following workspace keeps the original fit slot address through a preset-triggering mode switch (%s)', policy => {
    const spec: WorkspaceSpec = policy === 'slot' ? { ...stackSpec, features: { returnTo: 'slot' } } : stackSpec;
    const ctx = { spec, viewport };
    const start = readWorkspace(null, spec, ctx);
    const hidden = run(start, ctx, { type: 'hide', panelId: 'distribution' });
    const fit = run(hidden, ctx, { type: 'mode', mode: 'fit' });
    expect(fit.preset).toBe('balanced');
    expect(fit.arranged).toBe(false);
    expect(fit.panels?.distribution?.slot?.row).toBe(1);

    for (const current of [fit, readWorkspace(preferences(fit), spec, ctx)]) {
      const reopened = run(current, ctx, { type: 'show', panelId: 'distribution' });
      expect(reopened.layout).toEqual({
        mode: 'fit',
        root: policy === 'slot'
          ? split('row', [680_000, 320_000], group('trend'),
            split('column', [380_000, 620_000],
              split('row', [400_000, 600_000], group('summary'), group('distribution')), group('slow')))
          : split('row', [680_000, 320_000], group('trend'),
            split('column', [380_000, 620_000], group('summary'), { ...group('slow', 'distribution'), active: 'distribution' })),
      });
    }
  });

  it('C1-R keeps the two 480 px rows after a surviving tab is collapsed', () => {
    const spec = { ...stackSpec, features: { edges: ['left'] as const } };
    const ctx = { spec, viewport };
    const start = run(readWorkspace(null, spec, ctx), ctx,
      { type: 'preset', id: 'balanced' },
      { type: 'move', panelId: 'summary', target: { panelId: 'trend', position: 'left' } },
      { type: 'move', panelId: 'trend', target: { panelId: 'distribution', position: 'top' } },
      { type: 'resizeRow', index: 0, px: 960 });
    const changed = run(start, ctx, { type: 'hide', panelId: 'summary' }, { type: 'collapse', panelId: 'slow', edge: 'left' });
    for (const current of [changed, readWorkspace(preferences(changed), spec, ctx)]) {
      const reopened = run(current, ctx, { type: 'show', panelId: 'summary' });
      expect(reopened.layout).toEqual({ mode: 'stack', rows: [
        { node: group('trend'), px: 480 },
        { node: { ...group('distribution', 'summary'), active: 'summary' }, px: 480 },
      ] });
      expect(reopened.panels?.slow?.place.at).toBe('edge');
    }
  });
});

describe('saved hide undo', () => {
  const root = split('row', [5, 3, 2], group('primary'), group('a'), group('b'));
  const spec: WorkspaceSpec = {
    panelIds: ['primary', 'a', 'b'], primaryId: 'primary', initialPreset: 'base', presets: [{ id: 'base', layout: root }],
  };
  const ctx = { spec, viewport: null };
  const start: WorkspaceState = { version: 2, preset: 'base', layout: { mode: 'fit', root } };
  const hidden = applyCommand(start, { type: 'hide', panelId: 'a' }, ctx);
  const { hiddenLayout, ...legacy } = hidden;
  const show: Command = { type: 'show', panelId: 'a' };

  it.each([
    ['missing base', { hidden: ['a'] }],
    ['duplicate hidden ID', { base: start.layout, hidden: ['a', 'a'] }],
    ['ID absent from base', { base: start.layout, hidden: ['missing'] }],
    ['listed panel still visible', { base: start.layout, hidden: ['b'] }],
    ['invalid split weights', { base: { mode: 'fit', root: { ...root, sizes: [0, 3, 2] } }, hidden: ['a'] }],
    ['unreadable record', { get hidden() { throw new Error('preference getter'); } }],
  ])('discards an invalid record (%s) and reads the rest of the preference', (_, candidate) => {
    const loaded = readWorkspace({ ...legacy, hiddenLayout: candidate }, spec, ctx);
    expect(loaded).toEqual({ ...legacy, arranged: false });
    expect(applyCommand(loaded, show, ctx)).toEqual({ ...applyCommand(legacy, show, ctx), arranged: false });
  });

  it('checks a structurally stale saved record again when reopening', () => {
    const layout = { mode: 'fit' as const, root: split('row', [6, 4], group('primary'), group('b')) };
    const stored = { ...legacy, layout };
    const loaded = readWorkspace({ ...stored, hiddenLayout }, spec, ctx);
    expect(applyCommand(loaded, show, ctx)).toEqual({ ...applyCommand(stored, show, ctx), arranged: true });
  });

  it('starts a new undo after an edit and preserves the original intent of an older hidden panel', () => {
    const moved = applyCommand(hidden, { type: 'move', panelId: 'b', target: { panelId: 'primary', position: 'center' } }, ctx);
    const hiddenB = applyCommand(moved, { type: 'hide', panelId: 'b' }, ctx);
    expect(hiddenB.hiddenLayout).toEqual({ base: moved.layout, hidden: ['b'] });
    const reopened = applyCommand(hiddenB, { type: 'show', panelId: 'b' }, ctx);
    expect(reopened.layout).toEqual(moved.layout);
    expect(reopened.panels?.a).toEqual(hidden.panels?.a);
  });

  it('drops the record when a listed panel leaves hidden through the edge path', () => {
    const changed = applyCommand(hidden, { type: 'collapse', panelId: 'a', edge: 'left' }, ctx);
    expect(changed.layout).toBe(hidden.layout);
    expect(changed.panels?.a?.place.at).toBe('edge');
    expect(changed.hiddenLayout).toBeUndefined();
  });
});

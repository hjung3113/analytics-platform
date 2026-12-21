import fc from 'fast-check';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyCommand } from '../commands';
import { asArranged, buildDefault, classify, type ArrangementClass } from '../follow';
import { sameProportions } from '../placement';
import { normalizeWorkspace, openWorkspace, readWorkspace } from '../read';
import { openScope, reconcileWorkspaceDeclaration, settleOpeningRows } from '../scope';
import type { DockEdit } from '../../../dock/dockTypes';
import type { Command, Ctx, Viewport, WorkspaceSpec, WorkspaceState } from '../types';
import type { FreeBranch, FreeGroup, FreeNode } from '../../../dock/engine/tree';

const group = (...panels: string[]): FreeGroup => ({ type: 'group', panels, active: panels[0]! });
const branch = (dir: FreeBranch['dir'], sizes: number[], ...children: FreeNode[]): FreeBranch =>
  ({ type: 'branch', dir, sizes, children });
const col = (sizes: number[], ...children: FreeNode[]) => branch('column', sizes, ...children);
const row = (sizes: number[], ...children: FreeNode[]) => branch('row', sizes, ...children);

const WORKSPACE_ROOT = join(__dirname, '..', '..');

function listSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === '__tests__') continue;
    const full = join(dir, name);
    const stat = statSync(full);
    if (stat.isDirectory()) out.push(...listSourceFiles(full));
    else if (/\.(ts|tsx)$/.test(name)) out.push(full);
  }
  return out;
}

describe('default-following owner & legacy classification (#4443)', () => {
  const twoRowSpec = (extra: Partial<WorkspaceSpec> = {}): WorkspaceSpec => ({
    panelIds: ['a', 'b'],
    primaryId: 'a',
    initialPreset: 'fit-p',
    stackPreset: 'stack-p',
    initialMode: 'stack',
    presets: [
      { id: 'fit-p', layout: row([50, 50], group('a'), group('b')) },
      { id: 'stack-p', layout: col([1, 1], group('a'), group('b')) },
    ],
    ...extra,
  });

  const vp = (h: number): Viewport => ({ visible: h, fitBaseline: h, oneRow: h });

  it('T1 (C1): resized Stack rows keep their proportions on Fit switch before and after reload', () => {
    const spec = twoRowSpec();
    const ctx: Ctx = { spec, viewport: vp(720) };

    // Live path: open fresh following Stack, resize row 0 to 440, switch to Fit.
    const opened = openScope(ctx, null);
    const resized = applyCommand(opened.state, { type: 'resizeRow', index: 0, px: 440 }, ctx);
    expect(resized.layout).toEqual({
      mode: 'stack',
      rows: [{ node: group('a'), px: 440 }, { node: group('b'), px: 360 }],
    });
    const toFitLive = applyCommand(resized, { type: 'mode', mode: 'fit' }, ctx);
    expect(toFitLive.layout.mode).toBe('fit');
    expect(toFitLive.arranged).not.toBe(false);
    if (toFitLive.layout.mode === 'fit') {
      expect(toFitLive.layout.root.type).toBe('branch');
      if (toFitLive.layout.root.type === 'branch') {
        expect(toFitLive.layout.root.dir).toBe('column');
        expect(sameProportions(toFitLive.layout.root.sizes, [440, 360])).toBe(true);
      }
    }

    // Reload path: JSON round-trip of resized record, openScope, then switch to Fit.
    const saved = JSON.parse(JSON.stringify(resized)) as WorkspaceState;
    const reopened = openScope(ctx, saved);
    expect(reopened.state.arranged).not.toBe(false);
    const toFitReloaded = applyCommand(reopened.state, { type: 'mode', mode: 'fit' }, ctx);
    expect(toFitReloaded.layout.mode).toBe('fit');
    expect(toFitReloaded.arranged).not.toBe(false);
    if (toFitReloaded.layout.mode === 'fit') {
      expect(toFitReloaded.layout.root.type).toBe('branch');
      if (toFitReloaded.layout.root.type === 'branch') {
        expect(toFitReloaded.layout.root.dir).toBe('column');
        expect(sameProportions(toFitReloaded.layout.root.sizes, [440, 360])).toBe(true);
      }
    }
  });

  it('T5 (C3): unmarked untouched records read as following; viewport-clamped and hand-resized rows read as arranged', () => {
    // 1. Fit default
    const fitSpec = twoRowSpec({ initialMode: 'fit' });
    const fitDefault: WorkspaceState = {
      version: 2,
      preset: 'fit-p',
      layout: { mode: 'fit', root: row([500_000, 500_000], group('a'), group('b')) },
    };
    expect(openScope({ spec: fitSpec, viewport: vp(900) }, fitDefault).state.arranged).toBe(false);

    // 2. Stack automatic rows (no px)
    const autoSpec = twoRowSpec({ below: ['b'] });
    const stackAuto: WorkspaceState = {
      version: 2,
      preset: 'stack-p',
      layout: { mode: 'stack', rows: [{ node: group('a') }, { node: group('b') }] },
    };
    expect(openScope({ spec: autoSpec, viewport: vp(900) }, stackAuto).state.arranged).toBe(false);

    // 3. Stack rows at viewport-free 360 px (non-automatic equal weights)
    const stackSpec = twoRowSpec();
    const stack360: WorkspaceState = {
      version: 2,
      preset: 'stack-p',
      layout: { mode: 'stack', rows: [{ node: group('a'), px: 360 }, { node: group('b'), px: 360 }] },
    };
    expect(openScope({ spec: stackSpec, viewport: vp(900) }, stack360).state.arranged).toBe(false);

    // 4. Stack rows at unclamped preferredHeight (720 px)
    const prefSpec = twoRowSpec({
      preferredHeights: new Map([['a', 720]]),
      rowPreferred: node => node.type === 'group' && node.panels[0] === 'a' ? 720 : undefined,
    });
    const stackUnclamped: WorkspaceState = {
      version: 2,
      preset: 'stack-p',
      layout: { mode: 'stack', rows: [{ node: group('a'), px: 720 }, { node: group('b'), px: 360 }] },
    };
    expect(openScope({ spec: prefSpec, viewport: vp(480) }, stackUnclamped).state.arranged).toBe(false);

    // 5. Stack px 480 for a 720 preference (clamped by short viewport): read as arranged, preserved unchanged
    const stackClamped: WorkspaceState = {
      version: 2,
      preset: 'stack-p',
      layout: { mode: 'stack', rows: [{ node: group('a'), px: 480 }, { node: group('b'), px: 360 }] },
      preferredSeen: { a: 720 },
    };
    const openedClamped = openScope({ spec: prefSpec, viewport: vp(900) }, stackClamped);
    expect(openedClamped.state.arranged).not.toBe(false);
    expect(openedClamped.state.layout).toEqual(stackClamped.layout);

    // 6. Hand-resized [415, 415] px: read as arranged, preserved unchanged
    const stackResized: WorkspaceState = {
      version: 2,
      preset: 'stack-p',
      layout: { mode: 'stack', rows: [{ node: group('a'), px: 415 }, { node: group('b'), px: 415 }] },
    };
    const openedResized = openScope({ spec: stackSpec, viewport: vp(900) }, stackResized);
    expect(openedResized.state.arranged).not.toBe(false);
    expect(openedResized.state.layout).toEqual(stackResized.layout);
  });

  it('T6 (C3): unmarked unscoped Fit default opened under a declaration adding a third group follows the new preset when a revision is declared, and joins in place without one', () => {
    const oldRecord: WorkspaceState = {
      version: 2,
      preset: 'fit-p',
      layout: { mode: 'fit', root: row([300_000, 700_000], group('tree'), group('source')) },
    };
    const incomingSpec: WorkspaceSpec = {
      panelIds: ['tree', 'source', 'trend'],
      primaryId: 'source',
      initialPreset: 'fit-p',
      initialMode: 'fit',
      defaultRevision: 'v1',
      presets: [
        { id: 'fit-p', layout: row([30, 70], group('tree'), col([50, 50], group('source'), group('trend'))) },
      ],
    };
    const opened = openScope({ spec: incomingSpec, viewport: vp(900) }, oldRecord);
    expect(opened.state.arranged).toBe(false);
    expect(opened.state.defaultRevision).toBe('v1');
    expect(opened.state.layout).toEqual({
      mode: 'fit',
      root: row([300_000, 700_000], group('tree'), col([500_000, 500_000], group('source'), group('trend'))),
    });

    // Control without a revision: third group joins by arrival rules and equals the live result.
    const noRevSpec: WorkspaceSpec = {
      panelIds: ['tree', 'source', 'trend'],
      primaryId: 'source',
      initialPreset: 'fit-p',
      initialMode: 'fit',
      presets: incomingSpec.presets,
    };
    const openedNoRev = openScope({ spec: noRevSpec, viewport: vp(900) }, oldRecord);
    expect(openedNoRev.state.arranged).toBe(false);
    expect(openedNoRev.state.defaultRevision).toBeUndefined();
    const liveNoRev = normalizeWorkspace(oldRecord, { spec: noRevSpec, viewport: vp(900) }, 'live');
    expect(openedNoRev.state.layout).toEqual(liveNoRev.layout);
  });

  it('T7 (C4): cold reopen of a following 70:30 Stack preset produces the same row heights as warm open', () => {
    const spec = twoRowSpec({
      initialMode: 'fit',
      presets: [
        { id: 'fit-p', layout: row([50, 50], group('a'), group('b')) },
        { id: 'stack-p', layout: col([70, 30], group('a'), group('b')) },
      ],
    });
    const warmCtx: Ctx = { spec, viewport: vp(900) };
    const startFit = openScope(warmCtx, null);
    const warmStack = applyCommand(startFit.state, { type: 'mode', mode: 'stack' }, warmCtx);
    expect(warmStack.arranged).toBe(false);
    expect(warmStack.layout).toEqual({
      mode: 'stack',
      rows: [{ node: group('a'), px: 630 }, { node: group('b'), px: 270 }],
    });

    const saved = JSON.parse(JSON.stringify(warmStack)) as WorkspaceState;

    // Warm reopen
    const warmReopen = openScope(warmCtx, saved);
    expect(warmReopen.state.layout).toEqual(warmStack.layout);

    // Cold reopen: mount with viewport: null, then settle when 900px arrives
    const coldOpened = openScope({ spec, viewport: null }, saved);
    const settled = settleOpeningRows(coldOpened.state, coldOpened, { spec, viewport: vp(900) });
    expect(settled.state.layout).toEqual(warmStack.layout);
  });

  it('C7 probe: a record carrying both arranged:false and sharedRows height reads as arranged and preserves the remembered height', () => {
    const spec = twoRowSpec({
      sharedRows: [{ id: 'row-b', panels: ['b'] }],
    });
    const saved: WorkspaceState = {
      version: 2,
      preset: 'stack-p',
      arranged: false,
      layout: {
        mode: 'stack',
        rows: [{ node: group('a'), px: 360 }, { node: group('b'), px: 440 }],
      },
      sharedRows: { 'row-b': { height: 440 } },
    };
    const opened = openScope({ spec, viewport: vp(900) }, saved);
    expect(opened.state.arranged).not.toBe(false);
    expect(opened.state.sharedRows?.['row-b']?.height).toBe(440);
  });

  it('T8: builder idempotence at default events, I4 round trip, and I2 strip-commutation', () => {
    const baseSpec = twoRowSpec({
      panelIds: ['a', 'b', 'c'],
      initialMode: 'fit',
      defaultRevision: 'v1',
      features: { edges: ['left'] },
      presets: [
        { id: 'fit-p', layout: row([30, 70], group('a'), row([50, 50], group('b'), group('c'))) },
        { id: 'stack-p', layout: col([60, 40], group('a'), row([50, 50], group('b'), group('c'))) },
      ],
    });
    const revisedSpec: WorkspaceSpec = {
      ...baseSpec,
      panelIds: ['a', 'b', 'c', 'd'],
      defaultRevision: 'v2',
      presets: [
        { id: 'fit-p', layout: row([25, 75], group('a'), col([50, 50], group('b'), row([50, 50], group('c'), group('d')))) },
        { id: 'stack-p', layout: col([50, 50], group('a'), row([33, 33, 34], group('b'), group('c'), group('d'))) },
      ],
    };
    const ctx: Ctx = { spec: baseSpec, viewport: vp(900) };

    // 1. Builder idempotence at default events (open, mode switch, revision, reset).
    const opened = openScope(ctx, null).state;
    expect(opened).toEqual(buildDefault(opened, ctx, 'fit', { fronts: opened.layout }));
    const stacked = applyCommand(opened, { type: 'mode', mode: 'stack' }, ctx);
    expect(stacked).toEqual(buildDefault(stacked, ctx, 'stack', { fronts: stacked.layout }));
    const revised = reconcileWorkspaceDeclaration({ state: stacked, caps: null }, { spec: revisedSpec, viewport: vp(900) }, stacked.layout).state;
    expect(revised).toEqual(buildDefault(revised, { spec: revisedSpec, viewport: vp(900) }, 'stack', { fronts: revised.layout }));
    const reset = applyCommand(revised, { type: 'reset' }, { spec: revisedSpec, viewport: vp(900) });
    expect(reset).toEqual(revised);

    // 2. I4 round trip after hide/show/collapse/float/arrival/departure under the same declaration.
    const box = { x: 10, y: 20, width: 300, height: 200 };
    const afterHide = applyCommand(stacked, { type: 'hide', panelId: 'c' }, ctx);
    const afterCollapse = applyCommand(afterHide, { type: 'collapse', panelId: 'b', edge: 'left' }, ctx);
    const afterDock = applyCommand(afterCollapse, { type: 'dock', panelId: 'b' }, ctx);
    const afterFloat = applyCommand(afterDock, { type: 'float', panelId: 'c', box }, ctx);
    for (const reachable of [opened, stacked, afterHide, afterCollapse, afterDock, afterFloat]) {
      const roundTripped = openWorkspace(JSON.parse(JSON.stringify(reachable)) as unknown, ctx).state;
      expect(roundTripped).toEqual(reachable);
    }

    // 3. I2 strip-commutation over hide, show, float, dock, collapse, declared arrival and departure.
    const i2Commands: Command[] = [
      { type: 'hide', panelId: 'c' },
      { type: 'show', panelId: 'c' },
      { type: 'float', panelId: 'b', box },
      { type: 'dock', panelId: 'b' },
      { type: 'collapse', panelId: 'c', edge: 'left' },
      { type: 'pinOpen', panelId: 'c' },
    ];
    for (const command of i2Commands) {
      const followingResult = applyCommand(stacked, command, ctx);
      const arrangedResult = applyCommand(asArranged(stacked), command, ctx);
      expect(asArranged(followingResult), command.type).toEqual(arrangedResult);
    }
    const arrivingSpec: WorkspaceSpec = { ...baseSpec, panelIds: ['a', 'b', 'c', 'd'] };
    const departingSpec: WorkspaceSpec = { ...baseSpec, panelIds: ['a', 'b'] };
    for (const nextSpec of [arrivingSpec, departingSpec]) {
      const nextCtx: Ctx = { spec: nextSpec, viewport: vp(900) };
      const followingRec = reconcileWorkspaceDeclaration({ state: stacked, caps: null }, nextCtx, stacked.layout).state;
      const arrangedRec = reconcileWorkspaceDeclaration({ state: asArranged(stacked), caps: null }, nextCtx, stacked.layout).state;
      expect(asArranged(followingRec)).toEqual(arrangedRec);
    }
  });

  it('T9: exhaustive command and DockEdit classification table matches D1', () => {
    const state: WorkspaceState = {
      version: 2,
      preset: 'fit-p',
      arranged: false,
      layout: { mode: 'fit', root: row([500_000, 500_000], group('a', 'b'), group('c')) },
    };
    const box = { x: 0, y: 0, width: 320, height: 240 };

    const byType: Record<Exclude<Command['type'], 'engineEdit'>, { command: Command; expected: ArrangementClass }> = {
      resizeRow: { command: { type: 'resizeRow', index: 0, px: 400 }, expected: 'arrange' },
      move: { command: { type: 'move', panelId: 'c', target: { panelId: 'a', position: 'left' } }, expected: 'arrange' },
      split: { command: { type: 'split', panelId: 'c', target: { panelId: 'a', position: 'bottom' } }, expected: 'arrange' },
      moveBelow: { command: { type: 'moveBelow', panelId: 'c' }, expected: 'arrange' },
      preset: { command: { type: 'preset', id: 'fit-p' }, expected: 'arrange' },
      reset: { command: { type: 'reset' }, expected: 'reset' },
      mode: { command: { type: 'mode', mode: 'stack' }, expected: 'mode' },
      hide: { command: { type: 'hide', panelId: 'c' }, expected: 'keep' },
      show: { command: { type: 'show', panelId: 'c' }, expected: 'keep' },
      pinOpen: { command: { type: 'pinOpen', panelId: 'c' }, expected: 'keep' },
      dock: { command: { type: 'dock', panelId: 'c' }, expected: 'keep' },
      dockEdge: { command: { type: 'dockEdge', panelId: 'c' }, expected: 'keep' },
      collapse: { command: { type: 'collapse', panelId: 'c', edge: 'left' }, expected: 'keep' },
      peek: { command: { type: 'peek', panelId: 'c' }, expected: 'keep' },
      dismiss: { command: { type: 'dismiss', panelId: 'c' }, expected: 'keep' },
      float: { command: { type: 'float', panelId: 'c', box }, expected: 'keep' },
      popout: { command: { type: 'popout', panelId: 'c' }, expected: 'keep' },
      popin: { command: { type: 'popin', panelId: 'c' }, expected: 'keep' },
      delete: { command: { type: 'delete', panelId: 'c' }, expected: 'keep' },
      stage: { command: { type: 'stage' }, expected: 'keep' },
      activate: { command: { type: 'activate', panelId: 'b' }, expected: 'keep' },
      moveFloat: { command: { type: 'moveFloat', panelId: 'c', box }, expected: 'keep' },
      maximize: { command: { type: 'maximize', panelId: 'a' }, expected: 'keep' },
      restore: { command: { type: 'restore' }, expected: 'keep' },
      resizeEdge: { command: { type: 'resizeEdge', edge: 'left', px: 240 }, expected: 'keep' },
      align: { command: { type: 'align', edge: 'top', value: 'full' }, expected: 'keep' },
      measure: { command: { type: 'measure' }, expected: 'keep' },
      constraints: { command: { type: 'constraints' }, expected: 'keep' },
      restoreRows: { command: { type: 'restoreRows' }, expected: 'keep' },
    };

    for (const [key, { command, expected }] of Object.entries(byType)) {
      expect(classify(command, state), key).toBe(expected);
    }

    const byEdit: Record<DockEdit['kind'], { edit: DockEdit; expected: ArrangementClass }> = {
      resize: { edit: { kind: 'resize', path: { row: 0, path: [] }, px: [400, 400], index: 0, limits: [{ minimum: 100, maximum: 700 }, { minimum: 100, maximum: 700 }] }, expected: 'arrange' },
      resizeBoundary: { edit: { kind: 'resizeBoundary', path: { row: 0, path: [] }, index: 0, delta: 10, minimums: [100, 100] }, expected: 'arrange' },
      resizeRow: { edit: { kind: 'resizeRow', index: 0, heights: [400] }, expected: 'arrange' },
      structure: { edit: { kind: 'structure', root: row([400_000, 600_000], group('a', 'b'), group('c')) }, expected: 'arrange' },
      drop: { edit: { kind: 'drop', panels: ['c'], whole: false, target: { panelId: 'a', position: 'left' } }, expected: 'arrange' },
      activate: { edit: { kind: 'activate', panelId: 'b' }, expected: 'keep' },
      float: { edit: { kind: 'float', panel: { panelId: 'c', ...box } }, expected: 'keep' },
    };

    for (const [key, { edit, expected }] of Object.entries(byEdit)) {
      expect(classify({ type: 'engineEdit', edit }, state), `engineEdit.${key}`).toBe(expected);
    }

    // Own-group centre drop without tabIndex degenerates to activation -> keep.
    expect(classify({ type: 'move', panelId: 'b', target: { panelId: 'a', position: 'center' } }, state)).toBe('keep');
    expect(classify({ type: 'engineEdit', edit: { kind: 'drop', panels: ['b'], whole: false, target: { panelId: 'a', position: 'center' } } }, state)).toBe('keep');
    // Dropping onto own group WITH explicit tabIndex reorders tabs -> arrange.
    expect(classify({ type: 'engineEdit', edit: { kind: 'drop', panels: ['b'], whole: false, target: { panelId: 'a', position: 'center' }, tabIndex: 0 } }, state)).toBe('arrange');
  });

  it('T12: source-scan guards for arranged/defaultRevision, parseStoredWorkspace, and stored normalizeWorkspace', () => {
    const files = listSourceFiles(WORKSPACE_ROOT);
    const markerOffenders: string[] = [];
    const parseOffenders: string[] = [];
    const storedNormalizeOffenders: string[] = [];
    for (const file of files) {
      const rel = relative(WORKSPACE_ROOT, file).replace(/\\/g, '/');
      const content = readFileSync(file, 'utf8');
      const code = content.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
      if (rel !== 'state/follow.ts' && rel !== 'state/migrate.ts' && rel !== 'state/types.ts') {
        if (/\.arranged\b|\barranged\s*:/.test(code) || /\.defaultRevision\b|\bdefaultRevision\s*:/.test(code)) {
          // PanelWorkspace.tsx passes `defaultRevision: defaultLayoutRevision` into WorkspaceSpec.
          if (!(rel === 'PanelWorkspace.tsx' && !/\.arranged\b|\barranged\s*:/.test(code) && !/\.defaultRevision\b/.test(code))) {
            markerOffenders.push(rel);
          }
        }
      }
      if (/\bparseStoredWorkspace\s*\(/.test(code) && rel !== 'state/read.ts' && rel !== 'state/storage.ts') {
        parseOffenders.push(rel);
      }
      if (/\bnormalizeWorkspace\([^)]*'stored'/.test(code) && rel !== 'state/read.ts') {
        storedNormalizeOffenders.push(rel);
      }
    }
    expect(markerOffenders).toEqual([]);
    expect(parseOffenders).toEqual([]);
    expect(storedNormalizeOffenders).toEqual([]);
    const scopeSource = readFileSync(join(WORKSPACE_ROOT, 'state/scope.ts'), 'utf8');
    expect(scopeSource).not.toMatch(/ScopeOpening\s*=[^;]*arranged/);
    const readSource = readFileSync(join(WORKSPACE_ROOT, 'state/read.ts'), 'utf8');
    expect(readSource).not.toMatch(/\brestoreWorkspace\b/);
    const followSource = readFileSync(join(WORKSPACE_ROOT, 'state/follow.ts'), 'utf8');
    expect(followSource).not.toMatch(/\b(openAs|defaultMoved|settlesAsBuilt|stripArranged|followsDefault)\b/);
  });

  it('T13: following Stack hide -> reload -> show keeps other row heights and returns the panel to its row', () => {
    const spec = twoRowSpec({
      panelIds: ['a', 'b', 'c'],
      presets: [
        { id: 'fit-p', layout: row([50, 50], group('a'), group('b', 'c')) },
        { id: 'stack-p', layout: col([60, 40], group('a'), row([50, 50], group('b'), group('c'))) },
      ],
    });
    const ctx: Ctx = { spec, viewport: vp(1000) };
    const opened = openScope(ctx, null).state;
    expect(opened.arranged).toBe(false);
    expect(opened.layout).toEqual({
      mode: 'stack',
      rows: [
        { node: group('a'), px: 600 },
        { node: row([500_000, 500_000], group('b'), group('c')), px: 400 },
      ],
    });
    const hidden = applyCommand(opened, { type: 'hide', panelId: 'c' }, ctx);
    expect(hidden.arranged).toBe(false);
    expect(hidden.hiddenLayout).toBeDefined();
    const reloaded = openScope(ctx, JSON.parse(JSON.stringify(hidden)) as unknown).state;
    expect(reloaded.arranged).toBe(false);
    expect(reloaded.hiddenLayout).toEqual(hidden.hiddenLayout);
    const shown = applyCommand(reloaded, { type: 'show', panelId: 'c' }, ctx);
    expect(shown.arranged).toBe(false);
    expect(shown.layout).toEqual({
      mode: 'stack',
      rows: [
        { node: group('a'), px: 600 },
        { node: row([500_000, 500_000], group('b'), { ...group('c'), active: 'c' }), px: 400 },
      ],
    });
  });

  it('T14: following pane without a revision receives a late panel, saves, and reloads with the same placement', () => {
    const baseSpec = twoRowSpec({
      panelIds: ['a', 'b'],
      initialMode: 'fit',
      presets: [
        { id: 'fit-p', layout: row([40, 60], group('a'), group('b')) },
        { id: 'stack-p', layout: col([50, 50], group('a'), group('b')) },
      ],
    });
    const withLateSpec: WorkspaceSpec = {
      ...baseSpec,
      panelIds: ['a', 'b', 'c'],
      presets: [
        { id: 'fit-p', layout: row([40, 60], col([50, 50], group('a'), group('c')), group('b')) },
        { id: 'stack-p', layout: col([50, 50], group('a'), group('b')) },
      ],
    };
    const opened = openScope({ spec: baseSpec, viewport: vp(900) }, null).state;
    const arrived = reconcileWorkspaceDeclaration({ state: opened, caps: null }, { spec: withLateSpec, viewport: vp(900) }, opened.layout).state;
    expect(arrived.arranged).toBe(false);
    // Pin the exact live placement ([A, C | B], C tabbed with A) before comparing decoded bytes.
    expect(arrived.layout).toEqual({
      mode: 'fit',
      root: row([400_000, 600_000], { type: 'group', panels: ['a', 'c'], active: 'a' }, group('b')),
    });
    const saved = JSON.parse(JSON.stringify(arrived)) as WorkspaceState;
    const reloaded = openWorkspace(saved, { spec: withLateSpec, viewport: vp(900) }).state;
    expect(reloaded).toEqual(arrived);
  });

  it('T15 (I2 property): strip(apply(s, c)) equals apply(strip(s), c) for random non-mode non-reset command sequences', () => {
    const spec = twoRowSpec({
      panelIds: ['a', 'b', 'c', 'd'],
      defaultRevision: 'v1',
      features: { edges: ['left'] },
      presets: [
        { id: 'fit-p', layout: row([40, 60], group('a'), row([50, 50], group('b'), group('c', 'd'))) },
        { id: 'stack-p', layout: col([50, 50], group('a'), row([50, 50], group('b'), group('c', 'd'))) },
      ],
    });
    const box = { x: 8, y: 8, width: 300, height: 220 };
    const ctx: Ctx = { spec, viewport: vp(900) };
    const panelArb = fc.constantFrom('a', 'b', 'c', 'd');
    const posArb = fc.constantFrom('center' as const, 'left' as const, 'right' as const, 'top' as const, 'bottom' as const);
    const cmdArb: fc.Arbitrary<Command> = fc.oneof(
      panelArb.map((panelId): Command => ({ type: 'activate', panelId })),
      panelArb.map((panelId): Command => ({ type: 'hide', panelId })),
      panelArb.map((panelId): Command => ({ type: 'show', panelId })),
      panelArb.map((panelId): Command => ({ type: 'collapse', panelId, edge: 'left' })),
      panelArb.map((panelId): Command => ({ type: 'pinOpen', panelId })),
      panelArb.map((panelId): Command => ({ type: 'float', panelId, box })),
      panelArb.map((panelId): Command => ({ type: 'dock', panelId })),
      panelArb.map((panelId): Command => ({ type: 'maximize', panelId })),
      fc.constant<Command>({ type: 'restore' }),
      fc.tuple(panelArb, panelArb, posArb).map(([panelId, target, position]): Command => ({ type: 'move', panelId, target: { panelId: target, position } })),
      fc.integer({ min: 0, max: 2 }).map((index): Command => ({ type: 'resizeRow', index, px: 420 })),
      fc.constant<Command>({ type: 'preset', id: 'fit-p' }),
      fc.constant<Command>({ type: 'stage' }),
    );
    fc.assert(fc.property(fc.array(cmdArb, { maxLength: 12 }), (commands) => {
      let following = openScope(ctx, null).state;
      let arranged = asArranged(following);
      for (const command of commands) {
        following = applyCommand(following, command, ctx);
        arranged = applyCommand(arranged, command, ctx);
        expect(asArranged(following)).toEqual(arranged);
      }
    }), { seed: 4443, numRuns: 200 });
  });

  it('T16: following pane with a panel in memory.away reloads as following and takes a subsequent revision change', () => {
    const baseSpec: WorkspaceSpec = {
      panelIds: ['a', 'b', 'c'],
      primaryId: 'a',
      initialPreset: 'base',
      initialMode: 'fit',
      defaultRevision: 'v1',
      presets: [
        { id: 'base', layout: row([30, 70], group('a'), row([50, 50], group('b'), group('c'))) },
      ],
    };
    const awaySpec: WorkspaceSpec = {
      ...baseSpec,
      panelIds: ['a', 'b'],
      awayIds: new Set(['c']),
    };
    const revisedSpec: WorkspaceSpec = {
      ...awaySpec,
      defaultRevision: 'v2',
      presets: [
        { id: 'base', layout: col([40, 60], group('a'), group('b')) },
      ],
    };
    const initial = openScope({ spec: baseSpec, viewport: vp(900) }, null).state;
    const withAway = reconcileWorkspaceDeclaration({ state: initial, caps: null }, { spec: awaySpec, viewport: vp(900) }, initial.layout).state;
    expect(withAway.arranged).toBe(false);
    expect(withAway.memory?.away?.map((r) => r.panelId)).toEqual(['c']);

    const reloaded = openScope({ spec: awaySpec, viewport: vp(900) }, JSON.parse(JSON.stringify(withAway)) as unknown).state;
    expect(reloaded.arranged).toBe(false);
    expect(reloaded.defaultRevision).toBe('v1');
    expect(reloaded.memory?.away?.map((r) => r.panelId)).toEqual(['c']);

    const revised = reconcileWorkspaceDeclaration({ state: reloaded, caps: null }, { spec: revisedSpec, viewport: vp(900) }, reloaded.layout).state;
    expect(revised.arranged).toBe(false);
    expect(revised.defaultRevision).toBe('v2');
    expect(revised.layout).toEqual({ mode: 'fit', root: col([400_000, 600_000], group('a'), group('b')) });
  });

  it('T17: legacy default under a menu with a revision keeps stored heights when panel set matches, and rebuilds when it differs', () => {
    const sameSpec = twoRowSpec({
      defaultRevision: 'v2',
      presets: [
        { id: 'fit-p', layout: row([50, 50], group('a'), group('b')) },
        { id: 'stack-p', layout: col([1, 1], group('a'), group('b')) },
      ],
    });
    const legacySame: WorkspaceState = {
      version: 2,
      preset: 'stack-p',
      layout: { mode: 'stack', rows: [{ node: group('a'), px: 360 }, { node: group('b'), px: 360 }] },
    };
    const openedSame = openScope({ spec: sameSpec, viewport: null }, legacySame).state;
    expect(openedSame.arranged).toBe(false);
    expect(openedSame.defaultRevision).toBe('v2');
    expect(openedSame.layout).toEqual(legacySame.layout);

    const diffSpec = twoRowSpec({
      panelIds: ['a', 'b', 'c'],
      defaultRevision: 'v2',
      presets: [
        { id: 'fit-p', layout: row([50, 50], group('a'), group('b', 'c')) },
        { id: 'stack-p', layout: col([50, 50], group('a'), row([50, 50], group('b'), group('c'))) },
      ],
    });
    const openedDiff = openScope({ spec: diffSpec, viewport: vp(1000) }, legacySame).state;
    expect(openedDiff.arranged).toBe(false);
    expect(openedDiff.defaultRevision).toBe('v2');
    expect(openedDiff.layout).toEqual({
      mode: 'stack',
      rows: [
        { node: group('a'), px: 500 },
        { node: row([500_000, 500_000], group('b'), group('c')), px: 500 },
      ],
    });
  });

  it('T18: live revision change after a late arrival and a hide rebuilds a following pane and keeps an arranged pane', () => {
    const baseSpec = twoRowSpec({
      panelIds: ['a', 'b'],
      initialMode: 'fit',
      defaultRevision: 'v1',
      presets: [
        { id: 'fit-p', layout: row([50, 50], group('a'), group('b')) },
        { id: 'stack-p', layout: col([50, 50], group('a'), group('b')) },
      ],
    });
    const lateSpec: WorkspaceSpec = { ...baseSpec, panelIds: ['a', 'b', 'c'] };
    const revSpec: WorkspaceSpec = {
      ...lateSpec,
      defaultRevision: 'v2',
      presets: [
        { id: 'fit-p', layout: col([40, 60], group('a'), row([50, 50], group('b'), group('c'))) },
        { id: 'stack-p', layout: col([50, 50], group('a'), group('b')) },
      ],
    };

    // Following: late arrival + hide c -> revision v2 rebuilds over free panels [a, b].
    const fol0 = openScope({ spec: baseSpec, viewport: vp(900) }, null).state;
    const folLate = reconcileWorkspaceDeclaration({ state: fol0, caps: null }, { spec: lateSpec, viewport: vp(900) }, fol0.layout).state;
    const folHide = applyCommand(folLate, { type: 'hide', panelId: 'c' }, { spec: lateSpec, viewport: vp(900) });
    expect(folHide.arranged).toBe(false);
    const folRev = reconcileWorkspaceDeclaration({ state: folHide, caps: null }, { spec: revSpec, viewport: vp(900) }, folHide.layout).state;
    expect(folRev.arranged).toBe(false);
    expect(folRev.defaultRevision).toBe('v2');
    expect(folRev.layout).toEqual({ mode: 'fit', root: col([400_000, 600_000], group('a'), group('b')) });

    // Arranged: move + late arrival + hide c -> revision v2 keeps layout.
    const arr0 = applyCommand(fol0, { type: 'move', panelId: 'b', target: { panelId: 'a', position: 'top' } }, { spec: baseSpec, viewport: vp(900) });
    const arrLate = reconcileWorkspaceDeclaration({ state: arr0, caps: null }, { spec: lateSpec, viewport: vp(900) }, arr0.layout).state;
    const arrHide = applyCommand(arrLate, { type: 'hide', panelId: 'c' }, { spec: lateSpec, viewport: vp(900) });
    expect(arrHide.arranged).toBe(true);
    const arrRev = reconcileWorkspaceDeclaration({ state: arrHide, caps: null }, { spec: revSpec, viewport: vp(900) }, arrHide.layout).state;
    expect(arrRev.arranged).toBe(true);
    expect(arrRev.layout).toEqual(arrHide.layout);
  });
});

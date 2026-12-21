import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyCommand } from '../commands';
import { classify, type ArrangementClass } from '../follow';
import { sameProportions } from '../placement';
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

  it('T6 (C3): unmarked unscoped Fit default opened under a declaration adding a third group follows the new preset', () => {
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
      presets: [
        { id: 'fit-p', layout: row([30, 70], group('tree'), col([50, 50], group('source'), group('trend'))) },
      ],
    };
    const opened = openScope({ spec: incomingSpec, viewport: vp(900) }, oldRecord);
    expect(opened.state.arranged).toBe(false);
    expect(opened.state.layout).toEqual({
      mode: 'fit',
      root: row([300_000, 700_000], group('tree'), col([500_000, 500_000], group('source'), group('trend'))),
    });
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

  it('T8: following state stays invariant under fresh open, reset, mode switch, revision, hide, show, and settle', () => {
    const baseSpec = twoRowSpec({
      panelIds: ['a', 'b', 'c'],
      initialMode: 'fit',
      presets: [
        { id: 'fit-p', layout: row([30, 70], group('a'), row([50, 50], group('b'), group('c'))) },
        { id: 'stack-p', layout: col([60, 40], group('a'), row([50, 50], group('b'), group('c'))) },
      ],
    });
    const revisedSpec: WorkspaceSpec = {
      ...baseSpec,
      panelIds: ['a', 'b', 'c', 'd'],
      presets: [
        { id: 'fit-p', layout: row([25, 75], group('a'), col([50, 50], group('b'), row([50, 50], group('c'), group('d')))) },
        { id: 'stack-p', layout: col([50, 50], group('a'), row([33, 33, 34], group('b'), group('c'), group('d'))) },
      ],
    };
    const ctx: Ctx = { spec: baseSpec, viewport: vp(900) };
    const opened = openScope(ctx, null);
    expect(opened.state.arranged).toBe(false);
    const stacked = applyCommand(opened.state, { type: 'mode', mode: 'stack' }, ctx);
    expect(stacked.arranged).toBe(false);
    const hidden = applyCommand(stacked, { type: 'hide', panelId: 'c' }, ctx);
    expect(hidden.arranged).toBe(false);
    const shown = applyCommand(hidden, { type: 'show', panelId: 'c' }, ctx);
    expect(shown.arranged).toBe(false);
    const revised = reconcileWorkspaceDeclaration({ state: shown, caps: null }, { spec: revisedSpec, viewport: vp(900) }, shown.layout);
    expect(revised.state.arranged).toBe(false);
    expect(revised.state.layout.mode).toBe('stack');
    expect(revised.state.layout).toMatchObject({
      mode: 'stack',
      rows: [
        { node: group('a'), px: 450 },
        { node: { type: 'branch', dir: 'row', children: [group('b'), group('c'), group('d')] }, px: 450 },
      ],
    });
    // Reset keeps following
    const reset = applyCommand(revised.state, { type: 'reset' }, { spec: revisedSpec, viewport: vp(900) });
    expect(reset.arranged).toBe(false);
    expect(reset.layout).toEqual(revised.state.layout);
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
      hide: { command: { type: 'hide', panelId: 'c' }, expected: 'membership' },
      show: { command: { type: 'show', panelId: 'c' }, expected: 'membership' },
      pinOpen: { command: { type: 'pinOpen', panelId: 'c' }, expected: 'membership' },
      dock: { command: { type: 'dock', panelId: 'c' }, expected: 'membership' },
      dockEdge: { command: { type: 'dockEdge', panelId: 'c' }, expected: 'membership' },
      collapse: { command: { type: 'collapse', panelId: 'c', edge: 'left' }, expected: 'membership' },
      peek: { command: { type: 'peek', panelId: 'c' }, expected: 'membership' },
      dismiss: { command: { type: 'dismiss', panelId: 'c' }, expected: 'membership' },
      float: { command: { type: 'float', panelId: 'c', box }, expected: 'membership' },
      popout: { command: { type: 'popout', panelId: 'c' }, expected: 'membership' },
      popin: { command: { type: 'popin', panelId: 'c' }, expected: 'membership' },
      delete: { command: { type: 'delete', panelId: 'c' }, expected: 'membership' },
      stage: { command: { type: 'stage' }, expected: 'membership' },
      activate: { command: { type: 'activate', panelId: 'b' }, expected: 'neutral' },
      moveFloat: { command: { type: 'moveFloat', panelId: 'c', box }, expected: 'neutral' },
      maximize: { command: { type: 'maximize', panelId: 'a' }, expected: 'neutral' },
      restore: { command: { type: 'restore' }, expected: 'neutral' },
      resizeEdge: { command: { type: 'resizeEdge', edge: 'left', px: 240 }, expected: 'neutral' },
      align: { command: { type: 'align', edge: 'top', value: 'full' }, expected: 'neutral' },
      measure: { command: { type: 'measure' }, expected: 'neutral' },
      constraints: { command: { type: 'constraints' }, expected: 'neutral' },
      restoreRows: { command: { type: 'restoreRows' }, expected: 'neutral' },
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
      activate: { edit: { kind: 'activate', panelId: 'b' }, expected: 'neutral' },
      float: { edit: { kind: 'float', panel: { panelId: 'c', ...box } }, expected: 'neutral' },
    };

    for (const [key, { edit, expected }] of Object.entries(byEdit)) {
      expect(classify({ type: 'engineEdit', edit }, state), `engineEdit.${key}`).toBe(expected);
    }

    // Own-group centre drop without tabIndex degenerates to activation -> neutral.
    expect(classify({ type: 'move', panelId: 'b', target: { panelId: 'a', position: 'center' } }, state)).toBe('neutral');
    expect(classify({ type: 'engineEdit', edit: { kind: 'drop', panels: ['b'], whole: false, target: { panelId: 'a', position: 'center' } } }, state)).toBe('neutral');
    // Dropping onto own group WITH explicit tabIndex reorders tabs -> arrange.
    expect(classify({ type: 'engineEdit', edit: { kind: 'drop', panels: ['b'], whole: false, target: { panelId: 'a', position: 'center' }, tabIndex: 0 } }, state)).toBe('arrange');
  });

  it('T12: .arranged appears only in follow.ts, migrate.ts, and types.ts; ScopeOpening has no arranged field', () => {
    const files = listSourceFiles(WORKSPACE_ROOT);
    const offenders: string[] = [];
    for (const file of files) {
      const rel = relative(WORKSPACE_ROOT, file).replace(/\\/g, '/');
      if (rel === 'state/follow.ts' || rel === 'state/migrate.ts' || rel === 'state/types.ts') continue;
      const content = readFileSync(file, 'utf8');
      if (/\.arranged\b|\barranged\s*:/.test(content)) {
        offenders.push(rel);
      }
    }
    expect(offenders).toEqual([]);
    const scopeSource = readFileSync(join(WORKSPACE_ROOT, 'state/scope.ts'), 'utf8');
    expect(scopeSource).not.toMatch(/ScopeOpening\s*=[^;]*arranged/);
  });
});

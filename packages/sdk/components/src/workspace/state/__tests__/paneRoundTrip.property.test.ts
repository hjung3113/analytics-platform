import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { FreeBranch, FreeGroup, FreeNode } from '../../../dock/engine/tree';
import { followStatus, hasEvidence } from '../follow';
import { openScopePane, reconcilePane, settlePane } from '../pane';
import { openWorkspace } from '../read';
import { filterScopedPreferredSeen } from '../scope';
import { standaloneWorkspaceKeys, type PanelWorkspaceStorage } from '../storage';
import { holdWorkspace, readWorkspaceRecord, type PaneView } from '../store';
import type { Command, Viewport, WorkspaceSpec, WorkspaceState } from '../types';
import { writeRawBaseRecord } from './seedStorage';

const group = (panels: string[], active = panels[0]!): FreeGroup => ({ type: 'group', panels, active });
const branch = (dir: FreeBranch['dir'], sizes: number[], ...children: FreeNode[]): FreeBranch =>
  ({ type: 'branch', dir, sizes, children });
const col = (sizes: number[], ...children: FreeNode[]) => branch('column', sizes, ...children);
const row = (sizes: number[], ...children: FreeNode[]) => branch('row', sizes, ...children);

const VIEWPORT: Viewport = { visible: 1000, fitBaseline: 1000, oneRow: 1000 };
const FLOAT_BOX = { x: 12, y: 16, width: 280, height: 220 };

type DeclVariant = {
  id: string;
  panelIds: readonly string[];
  initialPreset: string;
  stackPreset?: string;
  defaultRevision?: string;
  presets: WorkspaceSpec['presets'];
};

const DECLS: readonly DeclVariant[] = [
  {
    id: 'd0',
    panelIds: ['a', 'b', 'c'],
    initialPreset: 'h',
    stackPreset: 's',
    defaultRevision: 'v1',
    presets: [
      { id: 'h', layout: row([40, 60], group(['a', 'b'], 'a'), group(['c'])) },
      { id: 'v', layout: col([50, 50], group(['a', 'b'], 'a'), group(['c'])) },
      { id: 's', layout: col([30, 70], group(['a', 'b'], 'a'), group(['c'])) },
    ],
  },
  {
    id: 'd1',
    panelIds: ['a', 'b', 'c'],
    initialPreset: 'h',
    stackPreset: 's',
    defaultRevision: 'v2',
    presets: [
      { id: 'h', layout: col([45, 55], group(['a']), group(['b', 'c'], 'b')) },
      { id: 'v', layout: row([50, 50], group(['a', 'b'], 'a'), group(['c'])) },
      { id: 's', layout: col([60, 40], group(['a', 'b'], 'a'), group(['c'])) },
    ],
  },
  {
    id: 'd2',
    panelIds: ['a', 'b', 'c', 'd'],
    initialPreset: 'next',
    stackPreset: 's',
    defaultRevision: 'v3',
    presets: [
      { id: 'h', layout: row([40, 60], group(['a', 'b'], 'a'), group(['c'])) },
      { id: 'next', layout: row([50, 50], group(['a', 'd'], 'a'), group(['b', 'c'], 'b')) },
      { id: 's', layout: col([50, 50], group(['a', 'd'], 'a'), row([50, 50], group(['b']), group(['c']))) },
    ],
  },
  {
    id: 'd3',
    panelIds: ['a', 'b', 'c'],
    initialPreset: 'h',
    stackPreset: 's',
    defaultRevision: undefined,
    presets: [
      { id: 'h', layout: row([40, 60], group(['a', 'b'], 'a'), group(['c'])) },
      { id: 'v', layout: col([50, 50], group(['a', 'b'], 'a'), group(['c'])) },
      { id: 's', layout: col([30, 70], group(['a', 'b'], 'a'), group(['c'])) },
    ],
  },
];

function specOf(decl: DeclVariant): WorkspaceSpec {
  return {
    panelIds: decl.panelIds,
    primaryId: 'a',
    initialPreset: decl.initialPreset,
    stackPreset: decl.stackPreset,
    defaultRevision: decl.defaultRevision,
    initialMode: 'stack',
    presets: decl.presets,
    features: { edges: ['left'] },
  };
}

function project(state: WorkspaceState, spec: WorkspaceSpec, scope: string | null): WorkspaceState {
  const { maximized, ...rest } = state;
  const base = spec.features?.persistMaximize && maximized ? { ...rest, maximized } : rest;
  return scope === null ? base : filterScopedPreferredSeen(base, spec.panelIds);
}

function createCountingStorage() {
  let writes = 0;
  const data = new Map<string, string>();
  const storage: PanelWorkspaceStorage = {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      writes += 1;
      data.set(key, value);
    },
  };
  return { storage, data, getWrites: () => writes, resetWrites: () => { writes = 0; } };
}

type Step =
  | { kind: 'cmd'; command: Command }
  | { kind: 'decl'; index: number }
  | { kind: 'measure' };

const panelArb = fc.constantFrom('a', 'b', 'c', 'd');
const posArb = fc.constantFrom('center' as const, 'left' as const, 'right' as const, 'top' as const, 'bottom' as const);

const commandArb: fc.Arbitrary<Command> = fc.oneof(
  panelArb.map((panelId): Command => ({ type: 'activate', panelId })),
  panelArb.map((panelId): Command => ({ type: 'hide', panelId })),
  panelArb.map((panelId): Command => ({ type: 'show', panelId })),
  panelArb.map((panelId): Command => ({ type: 'collapse', panelId, edge: 'left' })),
  panelArb.map((panelId): Command => ({ type: 'pinOpen', panelId })),
  panelArb.map((panelId): Command => ({ type: 'float', panelId, box: FLOAT_BOX })),
  panelArb.map((panelId): Command => ({ type: 'dock', panelId })),
  fc.tuple(panelArb, panelArb, posArb).map(([panelId, target, position]): Command => ({
    type: 'move', panelId, target: { panelId: target, position },
  })),
  fc.integer({ min: 0, max: 1 }).map((index): Command => ({ type: 'resizeRow', index, px: 420 })),
  fc.constantFrom('h', 'v', 's').map((id): Command => ({ type: 'preset', id })),
  fc.constant<Command>({ type: 'reset' }),
  fc.constantFrom('fit' as const, 'stack' as const).map((mode): Command => ({ type: 'mode', mode })),
);

const stepArb: fc.Arbitrary<Step> = fc.oneof(
  { weight: 6, arbitrary: commandArb.map((command): Step => ({ kind: 'cmd', command })) },
  { weight: 2, arbitrary: fc.integer({ min: 0, max: DECLS.length - 1 }).map((index): Step => ({ kind: 'decl', index })) },
  { weight: 1, arbitrary: fc.constant<Step>({ kind: 'measure' }) },
);

const startKindArb = fc.constantFrom('empty' as const, 'legacy-fit' as const, 'legacy-stack' as const);

describe('paneRoundTrip property (C11, #4443)', () => {
  it('keeps author, sibling, cold-then-settled reload, and warm reload identical after every write with real handles', () => {
    let runIndex = 0;
    fc.assert(fc.property(
      fc.record({
        start: startKindArb,
        startDecl: fc.integer({ min: 0, max: DECLS.length - 1 }),
        steps: fc.array(stepArb, { minLength: 1, maxLength: 10 }),
      }),
      ({ start, startDecl, steps }) => {
        runIndex += 1;
        const keys = standaloneWorkspaceKeys(`pane-rt-${runIndex}`);
        const disk = createCountingStorage();

        let decl = DECLS[startDecl]!;
        let spec = specOf(decl);
        let authorViewport: Viewport | null = null;
        let siblingViewport: Viewport | null = null;

        if (start === 'legacy-fit') {
          writeRawBaseRecord(disk.storage, keys, {
            version: 2,
            preset: 'h',
            layout: { mode: 'fit', root: row([400_000, 600_000], group(['a', 'b'], 'a'), group(['c'])) },
          });
        } else if (start === 'legacy-stack') {
          writeRawBaseRecord(disk.storage, keys, {
            version: 2,
            preset: 's',
            layout: { mode: 'stack', rows: [{ node: group(['a', 'b'], 'a') }, { node: group(['c']) }] },
          });
        }
        disk.resetWrites();

        const initDecl = { identity: decl.id, ids: spec.panelIds };
        let authorView: PaneView = openScopePane(
          readWorkspaceRecord(keys, disk.storage, null).input,
          { spec, viewport: authorViewport },
          { scope: null, at: 0, declaration: initDecl, removedSeq: null },
        );
        let siblingView: PaneView = openScopePane(
          readWorkspaceRecord(keys, disk.storage, null).input,
          { spec, viewport: siblingViewport },
          { scope: null, at: 0, declaration: initDecl, removedSeq: null },
        );

        const authorHandle = holdWorkspace(keys, disk.storage, (next) => { authorView = next; });
        const siblingHandle = holdWorkspace(keys, disk.storage, (next) => { siblingView = next; });
        try {
          authorHandle.present(authorView, { spec, viewport: authorViewport, keys, writable: true });
          siblingHandle.present(siblingView, { spec, viewport: siblingViewport, keys, writable: true });

          const checkInvariant = (label: string) => {
            expect(authorView.state.arranged === false && hasEvidence(authorView.state), `${label}: author evidence`).toBe(false);
            expect(siblingView.state.arranged === false && hasEvidence(siblingView.state), `${label}: sibling evidence`).toBe(false);

            // Check persisted equality when the opening has written (pending or on disk).
            const record = readWorkspaceRecord(keys, disk.storage, null);
            if (record.input !== null && authorView.edit !== null) {
              const raw = record.input as WorkspaceState;
              expect(typeof raw.arranged, `${label}: written arranged must be boolean`).toBe('boolean');

              // Opening the same bytes twice gives the same state and writes nothing.
              const writesBefore = disk.getWrites();
              const cold1 = openWorkspace(raw, { spec, viewport: null });
              const cold2 = openWorkspace(raw, { spec, viewport: null });
              expect(cold1.state, `${label}: double cold open`).toEqual(cold2.state);
              const coldSettled = cold1.state.layout.mode === 'stack'
                ? settlePane(openScopePane(raw, { spec, viewport: null }, {
                    scope: null, at: 0, declaration: { identity: decl.id, ids: spec.panelIds }, removedSeq: null,
                  }), { spec, viewport: VIEWPORT }).state
                : cold1.state;
              const warm = openWorkspace(raw, { spec, viewport: VIEWPORT }).state;
              expect(disk.getWrites(), `${label}: open wrote to storage`).toBe(writesBefore);

              // Compare author, cold-settled reload, warm reload, and sibling at the same measured viewport.
              if (authorViewport !== null) {
                const authorProj = project(authorView.state, spec, null);
                expect(project(coldSettled, spec, null), `${label}: author vs cold-settled reload`).toEqual(authorProj);
                expect(project(warm, spec, null), `${label}: author vs warm reload`).toEqual(authorProj);
                if (siblingViewport !== null) {
                  expect(project(siblingView.state, spec, null), `${label}: author vs sibling`).toEqual(authorProj);
                }
              } else {
                expect(project(warm, spec, null), `${label}: cold-settled vs warm reload`).toEqual(project(coldSettled, spec, null));
              }

              expect(followStatus(authorView.state, spec), `${label}: followStatus author vs reload`)
                .toBe(followStatus(warm, spec));
            }
          };

          for (const [stepIndex, step] of steps.entries()) {
            const label = `run=${runIndex} step=${stepIndex} (${step.kind})`;
            if (step.kind === 'measure') {
              authorViewport = VIEWPORT;
              siblingViewport = VIEWPORT;
              if (!authorView.opening.viewportSettled && authorView.state.layout.mode === 'stack') {
                authorView = settlePane(authorView, { spec, viewport: authorViewport });
              }
              if (!siblingView.opening.viewportSettled && siblingView.state.layout.mode === 'stack') {
                siblingView = settlePane(siblingView, { spec, viewport: siblingViewport });
              }
              authorHandle.present(authorView, { spec, viewport: authorViewport, keys, writable: true });
              siblingHandle.present(siblingView, { spec, viewport: siblingViewport, keys, writable: true });
            } else if (step.kind === 'decl') {
              const nextDecl = DECLS[step.index]!;
              if (nextDecl.id !== decl.id) {
                decl = nextDecl;
                spec = specOf(decl);
                const declaration = { identity: decl.id, ids: spec.panelIds };
                authorView = reconcilePane(authorView, { spec, viewport: authorViewport }, {
                  declaration,
                  declarationChanged: true,
                  deleteIds: [],
                  removedSeq: null,
                  writable: true,
                  readInput: () => readWorkspaceRecord(keys, disk.storage, null).input,
                }).view;
                siblingView = reconcilePane(siblingView, { spec, viewport: siblingViewport }, {
                  declaration,
                  declarationChanged: true,
                  deleteIds: [],
                  removedSeq: null,
                  writable: true,
                  readInput: () => readWorkspaceRecord(keys, disk.storage, null).input,
                }).view;
                authorHandle.present(authorView, { spec, viewport: authorViewport, keys, writable: true });
                // Match React: after author's present triggers sibling reopen, sibling reconciles against the incoming declaration before presenting.
                const siblingPresent = () => {
                  if (siblingView.declaration.identity !== decl.id) {
                    siblingView = reconcilePane(siblingView, { spec, viewport: siblingViewport }, {
                      declaration,
                      declarationChanged: true,
                      deleteIds: [],
                      removedSeq: null,
                      writable: true,
                      readInput: () => readWorkspaceRecord(keys, disk.storage, null).input,
                    }).view;
                  }
                  siblingHandle.present(siblingView, { spec, viewport: siblingViewport, keys, writable: true });
                };
                siblingPresent();
                if (siblingView.declaration.identity !== decl.id) siblingPresent();
              }
            } else {
              authorHandle.dispatch([step.command], () => authorViewport);
              // Re-present sibling so it observes any live reopen with its current env.
              siblingHandle.present(siblingView, { spec, viewport: siblingViewport, keys, writable: true });
            }
            checkInvariant(label);
          }
        } finally {
          authorHandle.release();
          siblingHandle.release();
        }
      },
    ), { seed: 4443, numRuns: 150 });
  });
});

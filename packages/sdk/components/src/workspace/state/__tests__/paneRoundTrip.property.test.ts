import fc from 'fast-check';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FreeBranch, FreeGroup, FreeNode } from '../../../dock/engine/tree';
import { followStatus, hasEvidence } from '../follow';
import { readBackedRecord } from './backedRecord';
import { openScopePane, reconcilePane, settlePane } from '../pane';
import { openWorkspace } from '../read';
import { filterScopedPreferredSeen } from '../scope';
import { standaloneWorkspaceKeys, type PanelWorkspaceStorage, type WorkspaceKeys } from '../storage';
import { holdWorkspace, readWorkspaceRecord, type PaneView } from '../store';
import type { Command, Viewport, WorkspaceSpec, WorkspaceState } from '../types';
import { writeRawBaseRecord, writeRawScopeIndex } from './seedStorage';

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

function readDiskRecord(keys: WorkspaceKeys, data: Map<string, string>, scope: string | null): unknown {
  if (scope === null) {
    const raw = data.get(keys.current);
    return raw ? JSON.parse(raw) as unknown : null;
  }
  const indexRaw = data.get(`${keys.current}:scopes`);
  if (indexRaw) {
    const entries = JSON.parse(indexRaw) as Array<[string, string]>;
    const found = entries.find(([id]) => id === scope);
    if (found) return JSON.parse(found[1]) as unknown;
  }
  const baseRaw = data.get(keys.current);
  return baseRaw ? JSON.parse(baseRaw) as unknown : null;
}

type Step =
  | { kind: 'cmd'; command: Command }
  | { kind: 'decl'; index: number }
  | { kind: 'measureAuthor' }
  | { kind: 'measureSibling' }
  | { kind: 'flush' };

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
  { weight: 5, arbitrary: commandArb.map((command): Step => ({ kind: 'cmd', command })) },
  { weight: 2, arbitrary: fc.integer({ min: 0, max: DECLS.length - 1 }).map((index): Step => ({ kind: 'decl', index })) },
  { weight: 1, arbitrary: fc.constant<Step>({ kind: 'measureAuthor' }) },
  { weight: 1, arbitrary: fc.constant<Step>({ kind: 'measureSibling' }) },
  { weight: 2, arbitrary: fc.constant<Step>({ kind: 'flush' }) },
);

const startKindArb = fc.constantFrom(
  'empty' as const,
  'legacy-fit' as const,
  'legacy-stack' as const,
  'marked-fit-arranged' as const,
  'marked-fit-following' as const,
  'marked-stack-following' as const,
  'marked-stack-arranged' as const,
);

function seedStart(
  start: fc.Arbitrary<typeof startKindArb extends fc.Arbitrary<infer T> ? T : never> extends fc.Arbitrary<infer U> ? U : never,
  keys: WorkspaceKeys,
  storage: PanelWorkspaceStorage,
  scope: string | null,
  decl: DeclVariant,
) {
  let record: WorkspaceState | null = null;
  if (start === 'legacy-fit') {
    record = {
      version: 2,
      preset: 'h',
      layout: { mode: 'fit', root: row([400_000, 600_000], group(['a', 'b'], 'a'), group(['c'])) },
    };
  } else if (start === 'legacy-stack') {
    record = {
      version: 2,
      preset: 's',
      layout: { mode: 'stack', rows: [{ node: group(['a', 'b'], 'a') }, { node: group(['c']) }] },
    };
  } else if (start === 'marked-fit-arranged') {
    record = {
      version: 2,
      preset: 'h',
      arranged: true,
      layout: { mode: 'fit', root: row([400_000, 600_000], group(['a', 'b'], 'a'), group(['c'])) },
    };
  } else if (start === 'marked-fit-following') {
    record = {
      version: 2,
      preset: decl.initialPreset,
      arranged: false,
      ...(decl.defaultRevision !== undefined ? { defaultRevision: decl.defaultRevision } : {}),
      layout: { mode: 'fit', root: row([400_000, 600_000], group(['a', 'b'], 'a'), group(['c'])) },
    };
  } else if (start === 'marked-stack-following') {
    record = {
      version: 2,
      preset: decl.stackPreset ?? decl.initialPreset,
      arranged: false,
      ...(decl.defaultRevision !== undefined ? { defaultRevision: decl.defaultRevision } : {}),
      layout: { mode: 'stack', rows: [{ node: group(['a', 'b'], 'a') }, { node: group(['c']) }] },
    };
  } else if (start === 'marked-stack-arranged') {
    record = {
      version: 2,
      preset: 's',
      arranged: true,
      layout: { mode: 'stack', rows: [{ node: group(['a', 'b'], 'a'), px: 410 }, { node: group(['c']), px: 390 }] },
    };
  }
  if (!record) return;
  if (scope === null) {
    writeRawBaseRecord(storage, keys, record);
  } else {
    writeRawScopeIndex(storage, keys, [[scope, record]]);
  }
}

describe('paneRoundTrip property (C11, #4443)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('keeps author, sibling, cold/warm reload, and physically flushed bytes identical across independent measurement and timer flushes', () => {
    vi.useFakeTimers();
    let runIndex = 0;
    fc.assert(fc.property(
      fc.record({
        start: startKindArb,
        scope: fc.constantFrom<string | null>(null, 'view-1'),
        startDecl: fc.integer({ min: 0, max: DECLS.length - 1 }),
        steps: fc.array(stepArb, { minLength: 1, maxLength: 14 }),
      }),
      ({ start, scope, startDecl, steps }) => {
        runIndex += 1;
        const keys = standaloneWorkspaceKeys(`pane-rt-${runIndex}`);
        const disk = createCountingStorage();

        let decl = DECLS[startDecl]!;
        let spec = specOf(decl);
        let authorViewport: Viewport | null = null;
        let siblingViewport: Viewport | null = null;
        let acceptedWrites = 0;

        seedStart(start, keys, disk.storage, scope, decl);
        disk.resetWrites();

        const initDecl = { identity: decl.id, ids: spec.panelIds };
        let authorView: PaneView = openScopePane(
          // overlay-read: seed open through the store, before any hold
          readWorkspaceRecord(keys, disk.storage, scope).input,
          { spec, viewport: authorViewport },
          { scope, at: 0, declaration: initDecl, removedSeq: null },
        );
        let siblingView: PaneView = openScopePane(
          // overlay-read: seed open through the store, before any hold
          readWorkspaceRecord(keys, disk.storage, scope).input,
          { spec, viewport: siblingViewport },
          { scope, at: 0, declaration: initDecl, removedSeq: null },
        );
        const authorHandle = holdWorkspace(keys, disk.storage, (next) => { authorView = next; });
        const siblingHandle = holdWorkspace(keys, disk.storage, (next) => { siblingView = next; });
        try {
          authorHandle.present(authorView, { spec, viewport: authorViewport, keys, writable: true });
          siblingHandle.present(siblingView, { spec, viewport: siblingViewport, keys, writable: true });

          const checkInvariant = (label: string, verifyDiskBytes: boolean) => {
            expect(authorView.state.arranged === false && hasEvidence(authorView.state), `${label}: author evidence`).toBe(false);
            expect(siblingView.state.arranged === false && hasEvidence(siblingView.state), `${label}: sibling evidence`).toBe(false);

            // overlay-read: live owed read; the author/sibling projections below compare against the overlay
            const record = readWorkspaceRecord(keys, disk.storage, scope);
            const hasWrite = authorView.edit !== null || acceptedWrites > 0;
            if (record.input !== null && hasWrite) {
              const raw = record.input as WorkspaceState;
              expect(typeof raw.arranged, `${label}: written arranged must be boolean`).toBe('boolean');

              // Verify physically flushed disk bytes right after a timer flush.
              let durableInput: unknown = raw;
              if (verifyDiskBytes) {
                const diskRaw = readDiskRecord(keys, disk.data, scope);
                expect(diskRaw, `${label}: flushed disk bytes exist`).not.toBeNull();
                expect(typeof (diskRaw as WorkspaceState | null)?.arranged, `${label}: flushed disk arranged boolean`).toBe('boolean');
                expect(diskRaw, `${label}: flushed disk matches owed readback`).toEqual(raw);
                // Durable reload: open the backing storage, never the overlay.
                durableInput = readBackedRecord(disk.storage, keys, scope).input;
                expect(durableInput, `${label}: reloaded backing record exists`).not.toBeNull();
              }

              // Opening the same bytes twice gives the same state and writes nothing.
              const writesBefore = disk.getWrites();
              const cold1 = openWorkspace(durableInput, { spec, viewport: null });
              const cold2 = openWorkspace(durableInput, { spec, viewport: null });
              expect(cold1.state, `${label}: double cold open`).toEqual(cold2.state);
              const coldSettled = cold1.state.layout.mode === 'stack'
                ? settlePane(openScopePane(durableInput, { spec, viewport: null }, {
                    scope, at: 0, declaration: { identity: decl.id, ids: spec.panelIds }, removedSeq: null,
                  }), { spec, viewport: VIEWPORT }).state
                : cold1.state;
              const warm = openWorkspace(durableInput, { spec, viewport: VIEWPORT }).state;
              expect(disk.getWrites(), `${label}: open wrote to storage`).toBe(writesBefore);

              // Cold-settled reload and warm reload must always agree.
              expect(project(warm, spec, scope), `${label}: cold-settled vs warm reload`).toEqual(project(coldSettled, spec, scope));

              // Compare author against cold reload while cold, and against settled/warm reload once measured.
              if (authorViewport === null) {
                expect(project(authorView.state, spec, scope), `${label}: cold author vs cold reload`)
                  .toEqual(project(cold1.state, spec, scope));
              } else {
                const authorProj = project(authorView.state, spec, scope);
                expect(project(coldSettled, spec, scope), `${label}: author vs cold-settled reload`).toEqual(authorProj);
                expect(project(warm, spec, scope), `${label}: author vs warm reload`).toEqual(authorProj);
              }

              // Compare sibling against its corresponding reload view regardless of author's measurement state.
              if (siblingViewport === null) {
                expect(project(siblingView.state, spec, scope), `${label}: cold sibling vs cold reload`)
                  .toEqual(project(cold1.state, spec, scope));
              } else {
                expect(project(siblingView.state, spec, scope), `${label}: warm sibling vs warm reload`)
                  .toEqual(project(warm, spec, scope));
              }

              if (authorViewport !== null && siblingViewport !== null) {
                expect(project(siblingView.state, spec, scope), `${label}: author vs sibling`)
                  .toEqual(project(authorView.state, spec, scope));
              }

              expect(followStatus(authorView.state, spec), `${label}: followStatus author vs reload`)
                .toBe(followStatus(warm, spec));
            }
          };

          for (const [stepIndex, step] of steps.entries()) {
            const label = `run=${runIndex} scope=${scope ?? 'base'} start=${start} step=${stepIndex} (${step.kind})`;
            let flushedNow = false;
            const writesBeforeStep = disk.getWrites();

            if (step.kind === 'measureAuthor') {
              authorViewport = VIEWPORT;
              if (!authorView.opening.viewportSettled && authorView.state.layout.mode === 'stack') {
                authorView = settlePane(authorView, { spec, viewport: authorViewport });
              }
              authorHandle.present(authorView, { spec, viewport: authorViewport, keys, writable: true });
            } else if (step.kind === 'measureSibling') {
              siblingViewport = VIEWPORT;
              if (!siblingView.opening.viewportSettled && siblingView.state.layout.mode === 'stack') {
                siblingView = settlePane(siblingView, { spec, viewport: siblingViewport });
              }
              siblingHandle.present(siblingView, { spec, viewport: siblingViewport, keys, writable: true });
            } else if (step.kind === 'flush') {
              // Owed snapshot before the deadline: the store's readback overlays pending bytes over disk.
              // overlay-read: owed snapshot before the deadline: the overlay carries the pending bytes
              const owedBefore = readWorkspaceRecord(keys, disk.storage, scope).input;
              const physicalBefore = readDiskRecord(keys, disk.data, scope);
              vi.advanceTimersByTime(300);
              // Physical boundary: once the timer has fired, disk holds exactly the owed bytes, read before
              // any present or release can flush them. A byte-identical snapshot needs no write.
              const physicalAfter = readDiskRecord(keys, disk.data, scope);
              if (owedBefore !== null && JSON.stringify(owedBefore) !== JSON.stringify(physicalBefore)) {
                expect(physicalAfter, `${label}: disk bytes at the write deadline`).toEqual(owedBefore);
              }
              authorHandle.present(authorView, { spec, viewport: authorViewport, keys, writable: true });
              siblingHandle.present(siblingView, { spec, viewport: siblingViewport, keys, writable: true });
              flushedNow = disk.getWrites() > writesBeforeStep;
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
                  // overlay-read: live `readInput` mirror: the reconcile path reads the overlay
                  readInput: () => readWorkspaceRecord(keys, disk.storage, scope).input,
                }).view;
                siblingView = reconcilePane(siblingView, { spec, viewport: siblingViewport }, {
                  declaration,
                  declarationChanged: true,
                  deleteIds: [],
                  removedSeq: null,
                  writable: true,
                  // overlay-read: live `readInput` mirror: the reconcile path reads the overlay
                  readInput: () => readWorkspaceRecord(keys, disk.storage, scope).input,
                }).view;
                authorHandle.present(authorView, { spec, viewport: authorViewport, keys, writable: true });
                const siblingPresent = () => {
                  if (siblingView.declaration.identity !== decl.id) {
                    siblingView = reconcilePane(siblingView, { spec, viewport: siblingViewport }, {
                      declaration,
                      declarationChanged: true,
                      deleteIds: [],
                      removedSeq: null,
                      writable: true,
                      // overlay-read: live `readInput` mirror: the reconcile path reads the overlay
                      readInput: () => readWorkspaceRecord(keys, disk.storage, scope).input,
                    }).view;
                  }
                  siblingHandle.present(siblingView, { spec, viewport: siblingViewport, keys, writable: true });
                };
                siblingPresent();
                if (siblingView.declaration.identity !== decl.id) siblingPresent();
              }
            } else {
              authorHandle.dispatch([step.command], () => authorViewport);
              siblingHandle.present(siblingView, { spec, viewport: siblingViewport, keys, writable: true });
            }

            if (disk.getWrites() > writesBeforeStep) acceptedWrites += disk.getWrites() - writesBeforeStep;
            checkInvariant(label, flushedNow);
          }
        } finally {
          authorHandle.release();
          siblingHandle.release();
        }
      },
    ), { seed: 4443, numRuns: 200 });
  });
});

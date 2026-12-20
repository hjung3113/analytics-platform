import { createRef, type MutableRefObject } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import fc from 'fast-check';
import { groupId, spaceId } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { testAdapter, testMenu, testSession, testSpace } from '@ap/kernel/testing';
import { House } from 'lucide-react';
import { afterEach, expect, it, vi } from 'vitest';
import { PanelWorkspace } from '../PanelWorkspace';
import { engineChunk } from '../../dock/engineChunk';
import { applyCommand } from '../state/commands';
import { restoreWorkspace } from '../state/read';
import {
  standaloneWorkspaceKeys,
  workspaceStorageKeys,
  type PanelWorkspaceStorage,
  type WorkspaceKeys,
} from '../state/storage';
import { OracleBody, type OracleBodyHandle } from '../state/__tests__/oracle/OracleBody';
import { readWorkspacePreference, scopedWorkspaceStorage } from '../state/__tests__/oracle/storage';
import type { Ctx, WorkspaceSpec, WorkspaceState } from '../state/types';
import { allPanels, presets } from './test-support';
import { sizeScopedPanes } from './scope-concurrent/test-support';

const SCOPES: readonly (string | undefined)[] = [
  undefined, 'A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K',
];
const SPEC: WorkspaceSpec = {
  panelIds: ['a', 'b'],
  primaryId: 'a',
  initialMode: 'fit',
  initialPreset: 'base',
  presets,
};
const CTX: Ctx = { spec: SPEC, viewport: null };
const BASE = restoreWorkspace(null, CTX).state;
const EDITED = applyCommand(BASE, { type: 'preset', id: 'edited' }, CTX);

const registry = createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('overview'), label: { ko: 'Overview', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [testMenu()],
});
const session = testSession(['platform:view']);
const platformAdapter = testAdapter({ session: () => session });

type Disk = {
  map: Map<string, string>;
  attempts: Map<string, number>;
  refuseWrite: boolean;
  refuseRead: boolean;
  storage: PanelWorkspaceStorage;
  freshWrapper: () => PanelWorkspaceStorage;
};

function makeDisk(getDenied?: () => boolean): Disk {
  const disk: Disk = {
    map: new Map(),
    attempts: new Map(),
    refuseWrite: false,
    refuseRead: false,
    storage: {
      getItem: key => {
        if (disk.refuseRead || getDenied?.()) throw new Error('read denied');
        return disk.map.get(key) ?? null;
      },
      setItem: (key, value) => {
        if (getDenied?.()) throw new Error('denied');
        disk.attempts.set(key, (disk.attempts.get(key) ?? 0) + 1);
        if (disk.refuseWrite) throw new Error('quota');
        disk.map.set(key, value);
      },
    },
    freshWrapper: () => ({
      getItem: key => disk.storage.getItem(key),
      setItem: (key, value) => disk.storage.setItem(key, value),
    }),
  };
  return disk;
}

function sortedEntries(map: Map<string, string>): [string, string][] {
  return [...map.entries()].sort(([a], [b]) => a.localeCompare(b));
}

function sortedAttempts(map: Map<string, number>): [string, number][] {
  return [...map.entries()].filter(([, v]) => v > 0).sort(([a], [b]) => a.localeCompare(b));
}

function readDomShown(container: HTMLElement) {
  const groups = [...container.querySelectorAll('[role=tablist]')].map(list => {
    const tabs = [...list.querySelectorAll<HTMLElement>('[data-tab-panel-id]')];
    const panels = tabs.map(t => t.dataset.tabPanelId!);
    const active = tabs.find(t => t.getAttribute('aria-selected') === 'true')?.dataset.tabPanelId;
    return { panels, active };
  });
  const hiddenText = within(container).getByRole('button', { name: /숨긴 패널/ }).textContent ?? '';
  const hiddenCount = Number(hiddenText.match(/\d+/)?.[0] ?? '0');
  const preset = within(container).getByRole('radio', { name: 'Edited' }).getAttribute('aria-checked') === 'true'
    ? 'edited'
    : 'base';
  return { groups, hiddenCount, preset };
}

function expectedDomFromState(state: WorkspaceState) {
  const root = state.layout.mode === 'fit' ? state.layout.root : state.layout.rows[0]!.node;
  const groups = root.type === 'group' ? [{ panels: root.panels, active: root.active }] : [];
  const hiddenCount = Object.values(state.panels ?? {}).filter(p => p.place.at !== 'free').length;
  return { groups, hiddenCount, preset: state.preset };
}

function applyOtherTab(
  map: Map<string, string>,
  keys: WorkspaceKeys,
  variant: 'base' | 'unrelated' | 'shown' | 'nine' | 'duplicate' | 'malformed' | 'removeBase' | 'removeScopes',
  shownScope: string | undefined,
) {
  const idxKey = `${keys.current}:scopes`;
  if (variant === 'base') map.set(keys.current, JSON.stringify(EDITED));
  else if (variant === 'unrelated') map.set(idxKey, JSON.stringify([['Z', JSON.stringify(EDITED)]]));
  else if (variant === 'shown') {
    if (shownScope === undefined) map.set(keys.current, JSON.stringify(EDITED));
    else map.set(idxKey, JSON.stringify([[shownScope, JSON.stringify(EDITED)]]));
  } else if (variant === 'nine') {
    const arr = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I'].map(s => [s, JSON.stringify(s === 'I' ? EDITED : BASE)]);
    map.set(idxKey, JSON.stringify(arr));
  } else if (variant === 'duplicate') {
    map.set(idxKey, JSON.stringify([['A', JSON.stringify(EDITED)], ['A', JSON.stringify(BASE)]]));
  } else if (variant === 'malformed') map.set(idxKey, '{bad');
  else if (variant === 'removeBase') map.delete(keys.current);
  else if (variant === 'removeScopes') map.delete(idxKey);
}

function makeBackingStorage(disk: Disk): Storage {
  return {
    get length() { return disk.map.size; },
    clear() { disk.map.clear(); },
    key(index: number) { return [...disk.map.keys()][index] ?? null; },
    removeItem(key: string) { disk.map.delete(key); },
    getItem: (key: string) => {
      if (disk.refuseRead) throw new Error('read denied');
      return disk.map.get(key) ?? null;
    },
    setItem: (key: string, value: string) => {
      disk.attempts.set(key, (disk.attempts.get(key) ?? 0) + 1);
      if (disk.refuseWrite) throw new Error('quota');
      disk.map.set(key, value);
    },
  };
}

type Step =
  | { kind: 'mount'; body: number; diskIdx: number; scopeIdx: number }
  | { kind: 'unmount'; body: number }
  | { kind: 'edit'; body: number; preset: 'base' | 'edited' }
  | { kind: 'editInverse'; body: number }
  | { kind: 'editAndSwitch'; body: number; preset: 'base' | 'edited'; scopeIdx: number }
  | { kind: 'editAndUnmount'; body: number; preset: 'base' | 'edited' }
  | { kind: 'switch'; body: number; scopeIdx: number }
  | { kind: 'swapAll'; diskIdx: number }
  | { kind: 'swapOne'; body: number; diskIdx: number }
  | { kind: 'swapFresh'; body: number }
  | { kind: 'advance'; ms: 1 | 299 | 300 | 301 }
  | { kind: 'pagehide' }
  | { kind: 'otherTab'; diskIdx: number; variant: 'base' | 'unrelated' | 'shown' | 'nine' | 'duplicate' | 'malformed' | 'removeBase' | 'removeScopes' }
  | { kind: 'refuseWrite'; diskIdx: number; on: boolean }
  | { kind: 'refuseRead'; diskIdx: number; on: boolean }
  | { kind: 'denyAccessor'; on: boolean };

const stepArb: fc.Arbitrary<Step> = fc.oneof(
  { weight: 2, arbitrary: fc.record({ kind: fc.constant('mount' as const), body: fc.constantFrom(0, 1, 2), diskIdx: fc.constantFrom(0, 1), scopeIdx: fc.integer({ min: 0, max: SCOPES.length - 1 }) }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('unmount' as const), body: fc.constantFrom(0, 1, 2) }) },
  { weight: 4, arbitrary: fc.record({ kind: fc.constant('edit' as const), body: fc.constantFrom(0, 1, 2), preset: fc.constantFrom('base' as const, 'edited' as const) }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant('editInverse' as const), body: fc.constantFrom(0, 1, 2) }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant('editAndSwitch' as const), body: fc.constantFrom(0, 1, 2), preset: fc.constantFrom('base' as const, 'edited' as const), scopeIdx: fc.integer({ min: 0, max: SCOPES.length - 1 }) }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('editAndUnmount' as const), body: fc.constantFrom(0, 1, 2), preset: fc.constantFrom('base' as const, 'edited' as const) }) },
  { weight: 3, arbitrary: fc.record({ kind: fc.constant('switch' as const), body: fc.constantFrom(0, 1, 2), scopeIdx: fc.integer({ min: 0, max: SCOPES.length - 1 }) }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('swapAll' as const), diskIdx: fc.constantFrom(0, 1) }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('swapOne' as const), body: fc.constantFrom(0, 1, 2), diskIdx: fc.constantFrom(0, 1) }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('swapFresh' as const), body: fc.constantFrom(0, 1, 2) }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant('advance' as const), ms: fc.constantFrom(1 as const, 299 as const, 300 as const, 301 as const) }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant('pagehide' as const) }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant('otherTab' as const), diskIdx: fc.constantFrom(0, 1), variant: fc.constantFrom('base' as const, 'unrelated' as const, 'shown' as const, 'nine' as const, 'duplicate' as const, 'malformed' as const, 'removeBase' as const, 'removeScopes' as const) }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('refuseWrite' as const), diskIdx: fc.constantFrom(0, 1), on: fc.boolean() }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('refuseRead' as const), diskIdx: fc.constantFrom(0, 1), on: fc.boolean() }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('denyAccessor' as const), on: fc.boolean() }) },
);

function assertPagehideCleaned(added: EventListenerOrEventListenerObject[], removed: EventListenerOrEventListenerObject[]) {
  for (const fn of added) expect(removed).toContain(fn);
}

let runCounter = 0;

function runDifferential({ world, mode, steps }: { world: 'platform' | 'standalone'; mode: 'single' | 'readers'; steps: Step[] }) {
  const persistKey = `cdiff-${world}-${mode}-${++runCounter}`;
  const keys: WorkspaceKeys = world === 'platform'
    ? workspaceStorageKeys('u1', 'home', persistKey, registry)
    : standaloneWorkspaceKeys(persistKey);
  const diskCount = world === 'platform' ? 1 : 2;
  let accessorDenied = false;

  const originalLocalStorage = Object.getOwnPropertyDescriptor(window, 'localStorage');
  const subDisks = Array.from({ length: diskCount }, () => makeDisk());
  // D6 bridge: oracle uses a stable adapter whose methods throw while accessor is denied.
  const oraDisks = Array.from({ length: diskCount }, () => makeDisk(world === 'platform' ? () => accessorDenied : undefined));
  const backingLs = makeBackingStorage(subDisks[0]!);
  if (world === 'platform') {
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      get() {
        if (accessorDenied) throw new Error('denied');
        return backingLs;
      },
    });
  }

  const addSpy = vi.spyOn(window, 'addEventListener');
  const removeSpy = vi.spyOn(window, 'removeEventListener');
  const addedPagehide = () => addSpy.mock.calls.filter(([t]) => t === 'pagehide').map(([, fn]) => fn);
  const removedPagehide = () => removeSpy.mock.calls.filter(([t]) => t === 'pagehide').map(([, fn]) => fn);

  const subBodies = new Map<number, { diskIdx: number; scope: string | undefined; storage: PanelWorkspaceStorage; expected: WorkspaceState }>();
  const oraBodies = new Map<string, { id: number; scope: string | undefined; ref: MutableRefObject<OracleBodyHandle | null>; latest: WorkspaceState }>();
  let nextOraId = 0;
  const pendingScopes = new Set<string | undefined>();
  const pendingStates = new Map<string | undefined, WorkspaceState>();
  const pendingDeadlines = new Map<string | undefined, number>();
  let now = 0;
  let oraDiskIdx = 0;
  let oraTargetStorage: PanelWorkspaceStorage = oraDisks[0]!.storage;
  let subTargetStorage: PanelWorkspaceStorage | null = null;
  let mustFlushAfterSwap = false;

  const markPending = (scope: string | undefined, state: WorkspaceState) => {
    // Re-insert so Map iteration order matches edit order (oldest first, newest last).
    pendingScopes.delete(scope);
    pendingScopes.add(scope);
    pendingStates.delete(scope);
    pendingStates.set(scope, state);
    pendingDeadlines.set(scope, now + 300);
  };
  const clearPending = (scope: string | undefined) => {
    pendingScopes.delete(scope);
    pendingStates.delete(scope);
    pendingDeadlines.delete(scope);
  };
  const clearAllPending = () => {
    pendingScopes.clear();
    pendingStates.clear();
    pendingDeadlines.clear();
  };
  const switchOraTarget = (diskIdx: number) => {
    oraDiskIdx = diskIdx;
    // Use a fresh wrapper on every target identity change so the oracle's WeakMap never resurrects cleared refusals.
    oraTargetStorage = oraDisks[diskIdx]!.freshWrapper();
  };

  const scopeKeyOf = (scope: string | undefined) => scope ?? '__unscoped__';
  const subReadersOf = (scope: string | undefined) => [...subBodies.values()].filter(b => b.scope === scope);
  const oracleTargetFor = (scope: string | undefined) =>
    scope === undefined ? oraTargetStorage : scopedWorkspaceStorage(scope, oraTargetStorage);

  const renderTree = () => {
    const subjectEls = [...subBodies.entries()].sort(([a], [b]) => a - b).map(([id, b]) => (
      <section key={`s-${id}`} aria-label={`Sub-${id}`}>
        <PanelWorkspace
          panels={allPanels.slice(0, 2)}
          presets={presets}
          initialPreset="base"
          initialMode="fit"
          label={{ ko: `Sub ${id}`, en: `Sub ${id}` }}
          persistKey={persistKey}
          persistenceScope={world === 'platform' ? b.scope : undefined}
          persistence={world === 'standalone' ? { key: persistKey, storage: b.storage } : undefined}
        />
      </section>
    ));
    const oracleEls = [...oraBodies.values()].sort((a, b) => a.id - b.id).map(ob => (
      <OracleBody
        key={`o-${ob.id}`}
        keys={keys}
        storage={oraTargetStorage}
        scope={ob.scope}
        spec={SPEC}
        handleRef={ob.ref}
        onState={s => { ob.latest = s; }}
      />
    ));
    const content = <>{subjectEls}{oracleEls}</>;
    return world === 'platform'
      ? <I18nProvider><PlatformProvider registry={registry} adapter={platformAdapter}>{content}</PlatformProvider></I18nProvider>
      : <I18nProvider>{content}</I18nProvider>;
  };

  const view = render(renderTree());

  const ensureOracle = (scope: string | undefined) => {
    const k = scopeKeyOf(scope);
    if (!oraBodies.has(k)) {
      oraBodies.set(k, { id: ++nextOraId, scope, ref: createRef<OracleBodyHandle | null>(), latest: BASE });
    }
    return oraBodies.get(k)!;
  };
  const dropEmptyOracle = (scope: string | undefined) => {
    if (subReadersOf(scope).length === 0) oraBodies.delete(scopeKeyOf(scope));
  };

  const compare = () => {
    for (let d = 0; d < diskCount; d++) {
      expect(sortedEntries(subDisks[d]!.map)).toEqual(sortedEntries(oraDisks[d]!.map));
      expect(sortedAttempts(subDisks[d]!.attempts)).toEqual(sortedAttempts(oraDisks[d]!.attempts));
    }
    for (const [id, b] of subBodies) {
      const region = screen.getByRole('region', { name: `Sub-${id}` });
      expect(readDomShown(region)).toEqual(expectedDomFromState(b.expected));
    }
  };

  const flushView = () => {
    act(() => { view.rerender(renderTree()); });
  };

  const maxBody = mode === 'single' ? 0 : 2;
  const runSteps = world === 'platform'
    ? steps
    : steps.filter(s => s.kind !== 'switch' && s.kind !== 'editAndSwitch' && s.kind !== 'denyAccessor');

  try {
    // Seed body 0 so single and readers start active.
    const initScope = world === 'platform' ? undefined : undefined;
    subBodies.set(0, { diskIdx: 0, scope: initScope, storage: subDisks[0]!.storage, expected: BASE });
    subTargetStorage = subDisks[0]!.storage;
    ensureOracle(initScope);
    flushView();
    subBodies.get(0)!.expected = oraBodies.get(scopeKeyOf(initScope))!.latest;
    compare();

    for (const rawStep of runSteps) {
      const step: Step = mode === 'single' && (rawStep.kind === 'mount' || rawStep.kind === 'unmount' || rawStep.kind === 'swapOne')
        ? { kind: 'advance', ms: 300 }
        : rawStep;
      const bodyId = 'body' in step ? Math.min(step.body, maxBody) : 0;

      // D7 bridge: after a standalone swap with a pending edit, flush next.
      if (mustFlushAfterSwap && step.kind !== 'advance' && step.kind !== 'pagehide' && step.kind !== 'unmount') {
        act(() => { vi.advanceTimersByTime(300); });
        now += 300;
        clearAllPending();
        mustFlushAfterSwap = false;
        compare();
      }

      if (step.kind === 'mount') {
        if (subBodies.has(bodyId)) continue;
        const scope = world === 'platform' ? SCOPES[step.scopeIdx] : undefined;
        // D4 bridge: baseline oracle Held.pending holds one put per key, so skip opens while two scopes are pending.
        if (pendingScopes.size >= 2) continue;
        const diskIdx = world === 'platform' ? 0 : step.diskIdx;
        const already = oraBodies.has(scopeKeyOf(scope));
        const subTarget = subDisks[diskIdx]!.storage;
        const targetChanged = world === 'standalone' && subTargetStorage !== null && subTargetStorage !== subTarget;
        const oldPendingState = pendingStates.get(scope);
        const after = targetChanged && oldPendingState ? { scope, state: oldPendingState } : null;
        if (world === 'standalone') {
          if (targetChanged || subTargetStorage === null) switchOraTarget(diskIdx);
          subTargetStorage = subTarget;
        }
        const expected = already
          ? restoreWorkspace(readWorkspacePreference(keys, oracleTargetFor(scope), after), CTX).state
          : BASE;
        subBodies.set(bodyId, { diskIdx, scope, storage: subTarget, expected });
        ensureOracle(scope);
        flushView();
        subBodies.get(bodyId)!.expected = already
          ? expected
          : oraBodies.get(scopeKeyOf(scope))!.latest;
        if (targetChanged && pendingScopes.size > 0) mustFlushAfterSwap = true;
      } else if (step.kind === 'unmount') {
        const b = subBodies.get(bodyId);
        if (!b) continue;
        const oldScope = b.scope;
        subBodies.delete(bodyId);
        if (subBodies.size === 0) {
          subTargetStorage = null;
          // Subject deletes Entry and its refused writes when the last holder unmounts; give the oracle a fresh wrapper.
          switchOraTarget(oraDiskIdx);
        }
        if (subReadersOf(oldScope).length === 0) {
          clearPending(oldScope);
        }
        dropEmptyOracle(oldScope);
        flushView();
        if (subBodies.size === 0 || pendingScopes.size === 0) mustFlushAfterSwap = false;
      } else if (step.kind === 'edit' || step.kind === 'editInverse') {
        const b = subBodies.get(bodyId);
        if (!b) continue;
        const region = screen.getByRole('region', { name: `Sub-${bodyId}` });
        const ob = oraBodies.get(scopeKeyOf(b.scope))!;
        const targetPreset = step.kind === 'editInverse'
          ? (b.expected.preset === 'base' ? 'edited' : 'base')
          : step.preset;
        const sequence: ('base' | 'edited')[] = step.kind === 'editInverse'
          ? [targetPreset, b.expected.preset === 'base' ? 'base' : 'edited']
          : [targetPreset];
        for (const p of sequence) {
          if (p === b.expected.preset) continue;
          const radioName = p === 'edited' ? 'Edited' : 'Base';
          act(() => {
            fireEvent.click(within(region).getByRole('radio', { name: radioName }));
            ob.ref.current?.edit({ type: 'preset', id: p });
          });
          markPending(b.scope, ob.latest);
          const reopened = restoreWorkspace(readWorkspacePreference(keys, oracleTargetFor(b.scope)), CTX).state;
          b.expected = ob.latest;
          for (const [otherId, other] of subBodies) {
            if (otherId !== bodyId && other.scope === b.scope) other.expected = reopened;
          }
        }
      } else if (step.kind === 'editAndSwitch') {
        const b = subBodies.get(bodyId);
        if (!b) continue;
        const nextScope = SCOPES[step.scopeIdx];
        if (nextScope === b.scope) continue;
        const oldScope = b.scope;
        const changed = step.preset !== b.expected.preset;
        if (pendingScopes.size >= 2) continue;
        if (changed && pendingScopes.size >= 1 && !pendingScopes.has(oldScope)) continue;
        const region = screen.getByRole('region', { name: `Sub-${bodyId}` });
        const oldOb = oraBodies.get(scopeKeyOf(oldScope))!;
        const radioName = step.preset === 'edited' ? 'Edited' : 'Base';
        const willBeEmpty = mode === 'single' || subReadersOf(oldScope).length === 1;
        const already = oraBodies.has(scopeKeyOf(nextScope));
        b.scope = nextScope;
        if (willBeEmpty && !already) {
          // Real origin/main OracleBody scope switch prop change and departure transition.
          const nextK = scopeKeyOf(nextScope);
          oraBodies.delete(scopeKeyOf(oldScope));
          oraBodies.set(nextK, oldOb);
          oldOb.scope = nextScope;
          act(() => {
            if (changed) {
              fireEvent.click(within(region).getByRole('radio', { name: radioName }));
              oldOb.ref.current?.edit({ type: 'preset', id: step.preset });
            }
            view.rerender(renderTree());
          });
          clearPending(oldScope);
          b.expected = oldOb.latest;
        } else {
          if (changed) {
            act(() => { oldOb.ref.current?.edit({ type: 'preset', id: step.preset }); });
            markPending(oldScope, oldOb.latest);
          }
          const freshExpected = already
            ? restoreWorkspace(readWorkspacePreference(keys, oracleTargetFor(nextScope)), CTX).state
            : BASE;
          if (!already) ensureOracle(nextScope);
          if (willBeEmpty) oraBodies.delete(scopeKeyOf(oldScope));
          act(() => {
            if (changed) fireEvent.click(within(region).getByRole('radio', { name: radioName }));
            view.rerender(renderTree());
          });
          if (willBeEmpty) {
            clearPending(oldScope);
          } else if (changed) {
            const reopened = restoreWorkspace(readWorkspacePreference(keys, oracleTargetFor(oldScope)), CTX).state;
            for (const other of subReadersOf(oldScope)) other.expected = reopened;
          }
          b.expected = already ? freshExpected : oraBodies.get(scopeKeyOf(nextScope))!.latest;
        }
      } else if (step.kind === 'editAndUnmount') {
        const b = subBodies.get(bodyId);
        if (!b) continue;
        const oldScope = b.scope;
        const region = screen.getByRole('region', { name: `Sub-${bodyId}` });
        const ob = oraBodies.get(scopeKeyOf(oldScope))!;
        const radioName = step.preset === 'edited' ? 'Edited' : 'Base';
        const changed = step.preset !== b.expected.preset;
        // Oracle: two acts (D3).
        if (changed) {
          act(() => { ob.ref.current?.edit({ type: 'preset', id: step.preset }); });
          markPending(oldScope, ob.latest);
        }
        subBodies.delete(bodyId);
        if (subBodies.size === 0) {
          subTargetStorage = null;
          switchOraTarget(oraDiskIdx);
        }
        const willBeEmpty = subReadersOf(oldScope).length === 0;
        if (willBeEmpty) {
          clearPending(oldScope);
          oraBodies.delete(scopeKeyOf(oldScope));
        }
        act(() => {
          if (changed) fireEvent.click(within(region).getByRole('radio', { name: radioName }));
          view.rerender(renderTree());
        });
        if (changed && !willBeEmpty) {
          const reopened = restoreWorkspace(readWorkspacePreference(keys, oracleTargetFor(oldScope)), CTX).state;
          for (const other of subReadersOf(oldScope)) other.expected = reopened;
        }
        if (subBodies.size === 0 || pendingScopes.size === 0) mustFlushAfterSwap = false;
      } else if (step.kind === 'switch') {
        const b = subBodies.get(bodyId);
        if (!b) continue;
        const nextScope = SCOPES[step.scopeIdx];
        if (nextScope === b.scope) continue;
        if (pendingScopes.size >= 2) continue;
        const oldScope = b.scope;
        const oldOb = oraBodies.get(scopeKeyOf(oldScope))!;
        const willBeEmpty = mode === 'single' || subReadersOf(oldScope).length === 1;
        const already = oraBodies.has(scopeKeyOf(nextScope));
        b.scope = nextScope;
        if (willBeEmpty && !already) {
          oraBodies.delete(scopeKeyOf(oldScope));
          oldOb.scope = nextScope;
          oraBodies.set(scopeKeyOf(nextScope), oldOb);
          flushView();
          clearPending(oldScope);
          b.expected = oldOb.latest;
        } else {
          const freshExpected = already
            ? restoreWorkspace(readWorkspacePreference(keys, oracleTargetFor(nextScope)), CTX).state
            : BASE;
          if (!already) ensureOracle(nextScope);
          if (willBeEmpty) oraBodies.delete(scopeKeyOf(oldScope));
          flushView();
          if (willBeEmpty) {
            clearPending(oldScope);
          }
          b.expected = already ? freshExpected : oraBodies.get(scopeKeyOf(nextScope))!.latest;
        }
      } else if (step.kind === 'swapAll' && world === 'standalone') {
        if (subBodies.size === 0) continue;
        const target = subDisks[step.diskIdx]!.storage;
        let changedAny = false;
        for (const b of subBodies.values()) {
          if (b.storage !== target) changedAny = true;
          b.diskIdx = step.diskIdx;
          b.storage = target;
        }
        const changedTarget = changedAny && subTargetStorage !== target;
        if (changedTarget) {
          subTargetStorage = target;
          switchOraTarget(step.diskIdx);
        }
        flushView();
        if (changedTarget && pendingScopes.size > 0) mustFlushAfterSwap = true;
      } else if (step.kind === 'swapOne' && world === 'standalone') {
        const b = subBodies.get(bodyId);
        if (!b) continue;
        const nextStorage = subDisks[step.diskIdx]!.storage;
        const changedIdentity = b.storage !== nextStorage;
        b.diskIdx = step.diskIdx;
        b.storage = nextStorage;
        const changedTarget = changedIdentity && subTargetStorage !== nextStorage;
        if (changedTarget) {
          subTargetStorage = nextStorage;
          switchOraTarget(step.diskIdx);
        }
        flushView();
        if (changedTarget && pendingScopes.size > 0) mustFlushAfterSwap = true;
      } else if (step.kind === 'swapFresh' && world === 'standalone') {
        const b = subBodies.get(bodyId);
        if (!b) continue;
        const freshSub = subDisks[b.diskIdx]!.freshWrapper();
        b.storage = freshSub;
        subTargetStorage = freshSub;
        switchOraTarget(b.diskIdx);
        flushView();
        if (pendingScopes.size > 0) mustFlushAfterSwap = true;
      } else if (step.kind === 'advance') {
        const ms = mustFlushAfterSwap && step.ms < 300 ? 300 : step.ms;
        act(() => { vi.advanceTimersByTime(ms); });
        now += ms;
        for (const [scope, deadline] of [...pendingDeadlines]) {
          if (now >= deadline) clearPending(scope);
        }
        if (pendingScopes.size === 0 || ms >= 300) {
          mustFlushAfterSwap = false;
        }
      } else if (step.kind === 'pagehide') {
        const scopedEditOrder = [...pendingStates.keys()].filter((s): s is string => s !== undefined);
        if (scopedEditOrder.length >= 2) {
          const oraMountOrder = [...oraBodies.values()]
            .sort((a, b) => a.id - b.id)
            .map(ob => ob.scope)
            .filter((s): s is string => s !== undefined && pendingStates.has(s));
          const sameOrder = scopedEditOrder.every((s, i) => s === oraMountOrder[i]);
          if (!sameOrder) {
            // Subject drains pending scopes in edit order (newest last -> front of index),
            // while origin/main OracleBody fires pagehide listeners in mount order.
            // Covered by directed test `pagehide drains multiple pending scopes in edit order`.
            continue;
          }
        }
        act(() => { fireEvent(window, new Event('pagehide')); });
        clearAllPending();
        mustFlushAfterSwap = false;
      } else if (step.kind === 'otherTab') {
        const diskIdx = world === 'platform' ? 0 : step.diskIdx;
        const shownScope = subBodies.get(0)?.scope;
        applyOtherTab(subDisks[diskIdx]!.map, keys, step.variant, shownScope);
        applyOtherTab(oraDisks[diskIdx]!.map, keys, step.variant, shownScope);
      } else if (step.kind === 'refuseWrite') {
        const diskIdx = world === 'platform' ? 0 : step.diskIdx;
        subDisks[diskIdx]!.refuseWrite = step.on;
        oraDisks[diskIdx]!.refuseWrite = step.on;
      } else if (step.kind === 'refuseRead') {
        const diskIdx = world === 'platform' ? 0 : step.diskIdx;
        subDisks[diskIdx]!.refuseRead = step.on;
        oraDisks[diskIdx]!.refuseRead = step.on;
      } else if (step.kind === 'denyAccessor' && world === 'platform') {
        accessorDenied = step.on;
      }
      compare();
    }
    subBodies.clear();
    oraBodies.clear();
    view.unmount();
    for (let d = 0; d < diskCount; d++) {
      expect(sortedEntries(subDisks[d]!.map)).toEqual(sortedEntries(oraDisks[d]!.map));
      expect(sortedAttempts(subDisks[d]!.attempts)).toEqual(sortedAttempts(oraDisks[d]!.attempts));
    }
    expect(vi.getTimerCount()).toBe(0);
    assertPagehideCleaned(addedPagehide(), removedPagehide());
  } finally {
    view.unmount();
    if (originalLocalStorage) Object.defineProperty(window, 'localStorage', originalLocalStorage);
    addSpy.mockRestore();
    removeSpy.mockRestore();
  }
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('matches origin/main OracleBody across platform and standalone worlds (single and readers)', async () => {
  const restoreSize = sizeScopedPanes();
  // Preload the lazy dock engine module (no render) so fake timers are installed before the first render.
  await engineChunk.preload();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    for (const world of ['platform', 'standalone'] as const) {
      for (const mode of ['single', 'readers'] as const) {
        fc.assert(fc.property(fc.array(stepArb, { minLength: 1, maxLength: 12 }), steps => {
          runDifferential({ world, mode, steps });
        }), { seed: 4443, numRuns: 15 });
      }
    }
  } finally {
    vi.useRealTimers();
    restoreSize();
  }
});

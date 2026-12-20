import fc from 'fast-check';
import { expect, it, vi } from 'vitest';
import { applyCommand } from '../commands';
import { restoreWorkspace } from '../read';
import { standaloneWorkspaceKeys, WORKSPACE_WRITE_DELAY_MS, type PanelWorkspaceStorage, type WorkspaceKeys } from '../storage';
import { holdWorkspace, readWorkspaceRecord, type Scope, type WorkspaceHandle } from '../store';
import type { Ctx, WorkspaceState } from '../types';
import {
  holdWorkspacePreference,
  readWorkspacePreference,
  scopedWorkspaceStorage,
  writeWorkspacePreference,
} from './oracle/storage';

const SCOPES: readonly Scope[] = [null, 'A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K'];
const PRIMARY_KEY = standaloneWorkspaceKeys('diff-primary');
const SECOND_KEY = standaloneWorkspaceKeys('diff-second');
const KEYS: readonly WorkspaceKeys[] = [PRIMARY_KEY, SECOND_KEY];
const PRESETS = [
  { id: 'base', layout: { type: 'group' as const, panels: ['a', 'b'], active: 'a' } },
  { id: 'edited', layout: { type: 'group' as const, panels: ['b', 'a'], active: 'b' } },
];
const CTX: Ctx = {
  viewport: null,
  spec: {
    panelIds: ['a', 'b'],
    primaryId: 'a',
    initialMode: 'fit',
    initialPreset: 'base',
    presets: PRESETS,
  },
};
const BASE_STATE: WorkspaceState = restoreWorkspace(null, CTX).state;
const EDITED_STATE: WorkspaceState = applyCommand(BASE_STATE, { type: 'preset', id: 'edited' }, CTX);

type Disk = {
  map: Map<string, string>;
  attempts: Map<string, number>;
  refuseWrite: boolean;
  refuseRead: boolean;
  storage: PanelWorkspaceStorage;
};

function createDisk(): Disk {
  const disk: Disk = {
    map: new Map(),
    attempts: new Map(),
    refuseWrite: false,
    refuseRead: false,
    storage: {
      getItem(key) {
        if (disk.refuseRead) throw new Error('read denied');
        return disk.map.get(key) ?? null;
      },
      setItem(key, value) {
        disk.attempts.set(key, (disk.attempts.get(key) ?? 0) + 1);
        if (disk.refuseWrite) throw new Error('quota');
        disk.map.set(key, value);
      },
    },
  };
  return disk;
}

function sortedEntries(map: Map<string, string>): [string, string][] {
  return [...map.entries()].sort(([a], [b]) => a.localeCompare(b));
}

function sortedAttempts(map: Map<string, number>): [string, number][] {
  return [...map.entries()].filter(([, v]) => v > 0).sort(([a], [b]) => a.localeCompare(b));
}

function toOracleTarget(disk: Disk, scope: Scope) {
  return scope === null ? disk.storage : scopedWorkspaceStorage(scope, disk.storage);
}

type Step =
  | { kind: 'mount'; body: number; keyIdx: number; diskIdx: number; scopeIdx: number }
  | { kind: 'unmount'; body: number }
  | { kind: 'edit'; body: number; preset: 'base' | 'edited' | 'toggle' }
  | { kind: 'revert'; body: number }
  | { kind: 'editAndUnmount'; body: number; preset: 'base' | 'edited' }
  | { kind: 'switch'; body: number; scopeIdx: number }
  | { kind: 'swap'; body: number; diskIdx: number }
  | { kind: 'swapWithSwitch'; body: number; diskIdx: number; scopeIdx: number }
  | { kind: 'followerSwap'; body: number; diskIdx: number }
  | { kind: 'advance'; ms: 1 | 299 | 300 | 301 }
  | { kind: 'pagehide' }
  | { kind: 'otherTab'; diskIdx: number; keyIdx: number; variant: 'base' | 'unrelated' | 'nine' | 'duplicate' | 'malformed' | 'removeBase' | 'removeScopes' }
  | { kind: 'refuseWrite'; diskIdx: number; on: boolean }
  | { kind: 'refuseRead'; diskIdx: number; on: boolean };

const primaryDiskArb = fc.constantFrom(0, 0, 0, 0, 0, 1);
const primaryKeyArb = fc.constantFrom(0, 0, 0, 0, 0, 1);
const stepArb: fc.Arbitrary<Step> = fc.oneof(
  { weight: 2, arbitrary: fc.record({ kind: fc.constant('mount' as const), body: fc.integer({ min: 0, max: 2 }), keyIdx: primaryKeyArb, diskIdx: primaryDiskArb, scopeIdx: fc.integer({ min: 0, max: SCOPES.length - 1 }) }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('unmount' as const), body: fc.integer({ min: 0, max: 2 }) }) },
  { weight: 4, arbitrary: fc.record({ kind: fc.constant('edit' as const), body: fc.integer({ min: 0, max: 2 }), preset: fc.constantFrom('base' as const, 'edited' as const, 'toggle' as const) }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant('revert' as const), body: fc.integer({ min: 0, max: 2 }) }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('editAndUnmount' as const), body: fc.integer({ min: 0, max: 2 }), preset: fc.constantFrom('base' as const, 'edited' as const) }) },
  { weight: 4, arbitrary: fc.record({ kind: fc.constant('switch' as const), body: fc.integer({ min: 0, max: 2 }), scopeIdx: fc.integer({ min: 0, max: SCOPES.length - 1 }) }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('swap' as const), body: fc.integer({ min: 0, max: 2 }), diskIdx: fc.constantFrom(0, 1) }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant('swapWithSwitch' as const), body: fc.integer({ min: 0, max: 2 }), diskIdx: fc.constantFrom(0, 1), scopeIdx: fc.integer({ min: 0, max: SCOPES.length - 1 }) }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant('followerSwap' as const), body: fc.integer({ min: 0, max: 2 }), diskIdx: fc.constantFrom(0, 1) }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant('advance' as const), ms: fc.constantFrom(1 as const, 299 as const, 300 as const, 301 as const) }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant('pagehide' as const) }) },
  { weight: 2, arbitrary: fc.record({
    kind: fc.constant('otherTab' as const),
    diskIdx: primaryDiskArb,
    keyIdx: primaryKeyArb,
    variant: fc.constantFrom('base' as const, 'unrelated' as const, 'nine' as const, 'duplicate' as const, 'malformed' as const, 'removeBase' as const, 'removeScopes' as const),
  }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant('refuseWrite' as const), diskIdx: primaryDiskArb, on: fc.boolean() }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('refuseRead' as const), diskIdx: primaryDiskArb, on: fc.boolean() }) },
);

it('matches origin/main oracle bytes, setItem counts, and shown states across generated handle sequences', () => {
  vi.useFakeTimers();
  try {
    fc.assert(fc.property(fc.array(stepArb, { minLength: 1, maxLength: 60 }), steps => {
      const subDisks = [createDisk(), createDisk()];
      const oraDisks = [createDisk(), createDisk()];
      let now = 0;

      type SubBody = {
        keyIdx: number;
        diskIdx: number;
        scope: Scope;
        handle: WorkspaceHandle;
        state: WorkspaceState;
        edit: { consumed: boolean } | null;
        stale: boolean;
      };
      type OraBody = {
        keyIdx: number;
        diskIdx: number;
        scope: Scope;
        release: () => void;
        state: WorkspaceState;
        edit: { consumed: boolean } | null;
      };
      type OraPending = {
        state: WorkspaceState;
        deadline: number;
        keys: WorkspaceKeys;
        token: { consumed: boolean };
        withdraw: () => void;
      };

      const subBodies = new Map<number, SubBody>();
      const oraBodies = new Map<number, OraBody>();
      // Track oracle pending writes per (diskIdx, keyIdx) in edit order.
      const oraPending = new Map<string, Map<Scope, OraPending>>();
      const keyOf = (diskIdx: number, keyIdx: number) => `${diskIdx}:${keyIdx}`;
      const pendingMap = (diskIdx: number, keyIdx: number) => {
        const id = keyOf(diskIdx, keyIdx);
        let map = oraPending.get(id);
        if (!map) {
          map = new Map();
          oraPending.set(id, map);
        }
        return map;
      };
      const countPending = (diskIdx: number, keyIdx: number) => pendingMap(diskIdx, keyIdx).size;
      const oraReaders = (diskIdx: number, keyIdx: number, scope: Scope) =>
        [...oraBodies.values()].filter(b => b.diskIdx === diskIdx && b.keyIdx === keyIdx && b.scope === scope);

      const syncSubStale = () => {
        for (const body of subBodies.values()) {
          if (!body.stale) continue;
          body.stale = false;
          const disk = subDisks[body.diskIdx]!;
          const keys = KEYS[body.keyIdx]!;
          const rec = readWorkspaceRecord(keys, disk.storage, body.scope);
          const opened = restoreWorkspace(rec.input, CTX).state;
          body.state = opened;
          body.edit = null;
          body.handle.enter(body.scope, rec.at);
          body.handle.show({ state: body.state, caps: null, edit: null });
        }
      };

      const flushOraScope = (diskIdx: number, keyIdx: number, scope: Scope) => {
        const map = pendingMap(diskIdx, keyIdx);
        const pending = map.get(scope);
        if (!pending) return;
        map.delete(scope);
        pending.withdraw();
        pending.token.consumed = true;
        writeWorkspacePreference(pending.keys, pending.state, toOracleTarget(oraDisks[diskIdx]!, scope));
      };

      const oraAnnounce = (body: OraBody, state: WorkspaceState, token: { consumed: boolean }) => {
        const map = pendingMap(body.diskIdx, body.keyIdx);
        const prev = map.get(body.scope);
        if (prev) {
          prev.withdraw();
          prev.token.consumed = true;
        }
        const keys = KEYS[body.keyIdx]!;
        const disk = oraDisks[body.diskIdx]!;
        const withdraw = holdAnnounce(keys, state, toOracleTarget(disk, body.scope));
        map.delete(body.scope);
        map.set(body.scope, { state, deadline: now + WORKSPACE_WRITE_DELAY_MS, keys, token, withdraw });
      };

      const holdAnnounce = (keys: WorkspaceKeys, state: WorkspaceState, target: ReturnType<typeof toOracleTarget>) => {
        // Defer oracle write announcement into readWorkspacePreference's departing argument during opens.
        void keys; void state; void target;
        return () => {};
      };

      const oraRead = (diskIdx: number, keyIdx: number, scope: Scope, extra?: { scope: Scope; state: WorkspaceState }) => {
        const map = pendingMap(diskIdx, keyIdx);
        const keys = KEYS[keyIdx]!;
        const disk = oraDisks[diskIdx]!;
        // Under D4 restriction, at most one scope is pending during any open.
        const first = map.entries().next();
        const after = extra
          ? { scope: extra.scope === null ? undefined : extra.scope, state: extra.state }
          : first.done ? null : { scope: first.value[0] === null ? undefined : first.value[0], state: first.value[1].state };
        return restoreWorkspace(readWorkspacePreference(keys, toOracleTarget(disk, scope), after), CTX).state;
      };

      const assertEqual = () => {
        syncSubStale();
        for (let d = 0; d < 2; d++) {
          expect(sortedEntries(subDisks[d]!.map)).toEqual(sortedEntries(oraDisks[d]!.map));
          expect(sortedAttempts(subDisks[d]!.attempts)).toEqual(sortedAttempts(oraDisks[d]!.attempts));
        }
        expect([...subBodies.keys()].sort()).toEqual([...oraBodies.keys()].sort());
        for (const [id, sb] of subBodies) {
          const ob = oraBodies.get(id)!;
          expect(sb.state).toEqual(ob.state);
        }
      };

      let cleanedUp = false;
      const cleanupAll = () => {
        if (cleanedUp) return;
        cleanedUp = true;
        for (const sb of [...subBodies.values()]) {
          sb.handle.leave();
          sb.handle.release();
        }
        subBodies.clear();
        for (const [id, ob] of [...oraBodies.entries()]) {
          oraBodies.delete(id);
          if (oraReaders(ob.diskIdx, ob.keyIdx, ob.scope).length === 0) {
            flushOraScope(ob.diskIdx, ob.keyIdx, ob.scope);
          }
          ob.release();
        }
      };

      try {
        for (const step of steps) {
          if (step.kind === 'mount') {
            if (subBodies.has(step.body)) continue;
            // D4 restriction: no open while two scopes of one key are pending.
            if (countPending(step.diskIdx, step.keyIdx) >= 2) continue;
            const scope = SCOPES[step.scopeIdx]!;
            const keys = KEYS[step.keyIdx]!;
            const subDisk = subDisks[step.diskIdx]!;

            const rec = readWorkspaceRecord(keys, subDisk.storage, scope);
            const subOpened = restoreWorkspace(rec.input, CTX).state;
            const body: SubBody = {
              keyIdx: step.keyIdx, diskIdx: step.diskIdx, scope,
              handle: null as unknown as WorkspaceHandle,
              state: subOpened, edit: null, stale: false,
            };
            body.handle = holdWorkspace(keys, subDisk.storage, () => { body.stale = true; });
            body.handle.enter(scope, rec.at);
            body.handle.show({ state: body.state, caps: null, edit: null });
            subBodies.set(step.body, body);

            const oraDisk = oraDisks[step.diskIdx]!;
            const oraOpened = oraRead(step.diskIdx, step.keyIdx, scope);
            const release = holdWorkspacePreference(keys, oraDisk.storage);
            oraBodies.set(step.body, {
              keyIdx: step.keyIdx, diskIdx: step.diskIdx, scope, release, state: oraOpened, edit: null,
            });
          } else if (step.kind === 'unmount') {
            const sb = subBodies.get(step.body);
            if (!sb) continue;
            subBodies.delete(step.body);
            sb.handle.leave();
            sb.handle.release();

            const ob = oraBodies.get(step.body)!;
            oraBodies.delete(step.body);
            if (oraReaders(ob.diskIdx, ob.keyIdx, ob.scope).length === 0) {
              flushOraScope(ob.diskIdx, ob.keyIdx, ob.scope);
            }
            ob.release();
          } else if (step.kind === 'revert') {
            const sb = subBodies.get(step.body);
            if (!sb) continue;
            const ob = oraBodies.get(step.body)!;
            const firstPreset = sb.state.preset === 'base' ? 'edited' : 'base';
            const backPreset = sb.state.preset;
            for (const presetId of [firstPreset, backPreset]) {
              const cmd = { type: 'preset' as const, id: presetId };
              const res = sb.handle.dispatch([cmd], CTX, { state: sb.state, caps: null, edit: sb.edit }, {
                declaredIds: ['a', 'b'], mint: true, writable: true, keys: KEYS[sb.keyIdx]!,
              });
              if (res && res.state !== sb.state) {
                sb.state = res.state;
                sb.edit = res.edit;
              }
              const oNext = applyCommand(ob.state, cmd, CTX);
              if (oNext !== ob.state) {
                const token = { consumed: false };
                ob.state = oNext;
                ob.edit = token;
                oraAnnounce(ob, oNext, token);
                for (const other of oraReaders(ob.diskIdx, ob.keyIdx, ob.scope)) {
                  if (other !== ob) {
                    other.state = oNext;
                    other.edit = null;
                  }
                }
              }
            }
          } else if (step.kind === 'edit' || step.kind === 'editAndUnmount') {
            const sb = subBodies.get(step.body);
            if (!sb) continue;
            const ob = oraBodies.get(step.body)!;
            const targetPreset = step.preset === 'toggle'
              ? (sb.state.preset === 'base' ? 'edited' : 'base')
              : step.preset;
            const cmd = { type: 'preset' as const, id: targetPreset };
            const res = sb.handle.dispatch([cmd], CTX, { state: sb.state, caps: null, edit: sb.edit }, {
              declaredIds: ['a', 'b'], mint: true, writable: true, keys: KEYS[sb.keyIdx]!,
            });
            if (res && res.state !== sb.state) {
              sb.state = res.state;
              sb.edit = res.edit;
            }
            const oNext = applyCommand(ob.state, cmd, CTX);
            if (oNext !== ob.state) {
              const token = { consumed: false };
              ob.state = oNext;
              ob.edit = token;
              oraAnnounce(ob, oNext, token);
              // D1: every other body on the same (disk, key, scope) reopens immediately.
              for (const other of oraReaders(ob.diskIdx, ob.keyIdx, ob.scope)) {
                if (other !== ob) {
                  other.state = oNext;
                  other.edit = null;
                }
              }
            }
            if (step.kind === 'editAndUnmount') {
              subBodies.delete(step.body);
              sb.handle.leave();
              sb.handle.release();
              oraBodies.delete(step.body);
              if (oraReaders(ob.diskIdx, ob.keyIdx, ob.scope).length === 0) {
                flushOraScope(ob.diskIdx, ob.keyIdx, ob.scope);
              }
              ob.release();
            }
          } else if (step.kind === 'switch') {
            const sb = subBodies.get(step.body);
            if (!sb) continue;
            const nextScope = SCOPES[step.scopeIdx]!;
            if (nextScope === sb.scope) continue;
            if (countPending(sb.diskIdx, sb.keyIdx) >= 2) continue;
            const keys = KEYS[sb.keyIdx]!;
            const subDisk = subDisks[sb.diskIdx]!;
            const rec = readWorkspaceRecord(keys, subDisk.storage, nextScope);
            sb.state = restoreWorkspace(rec.input, CTX).state;
            sb.edit = null;
            sb.scope = nextScope;
            sb.handle.enter(nextScope, rec.at);
            sb.handle.show({ state: sb.state, caps: null, edit: null });

            const ob = oraBodies.get(step.body)!;
            const oldScope = ob.scope;
            const opened = oraRead(ob.diskIdx, ob.keyIdx, nextScope);
            ob.scope = nextScope;
            ob.state = opened;
            ob.edit = null;
            if (oraReaders(ob.diskIdx, ob.keyIdx, oldScope).length === 0) {
              flushOraScope(ob.diskIdx, ob.keyIdx, oldScope);
            }
          } else if (step.kind === 'swap') {
            const sb = subBodies.get(step.body);
            if (!sb || sb.diskIdx === step.diskIdx) continue;
            const ob = oraBodies.get(step.body)!;
            const keys = KEYS[sb.keyIdx]!;
            const oldDisk = ob.diskIdx;
            const oldScope = ob.scope;
            const oldPending = pendingMap(oldDisk, ob.keyIdx).get(oldScope);
            const movingEdit = ob.edit && !ob.edit.consumed && oldPending?.token === ob.edit;

            sb.handle.withdraw();
            sb.handle.release(subDisks[step.diskIdx]!.storage);
            sb.diskIdx = step.diskIdx;
            sb.handle = holdWorkspace(keys, subDisks[sb.diskIdx]!.storage, () => { sb.stale = true; });
            sb.handle.enter(sb.scope, 0, true);
            sb.handle.show({ state: sb.state, caps: null, edit: sb.edit });
            if (sb.edit && !sb.edit.consumed) {
              sb.handle.commit({ state: sb.state, caps: null, edit: sb.edit }, ['a', 'b'], keys);
            }

            if (movingEdit) {
              pendingMap(oldDisk, ob.keyIdx).delete(oldScope);
              oldPending!.withdraw();
            }
            ob.release();
            ob.diskIdx = step.diskIdx;
            ob.release = holdWorkspacePreference(keys, oraDisks[ob.diskIdx]!.storage);
            if (movingEdit) {
              const targetMap = pendingMap(ob.diskIdx, ob.keyIdx);
              const existing = targetMap.get(ob.scope);
              if (existing) existing.token.consumed = true;
              targetMap.delete(ob.scope);
              targetMap.set(ob.scope, { ...oldPending!, deadline: now + WORKSPACE_WRITE_DELAY_MS });
            } else if (oraReaders(oldDisk, ob.keyIdx, oldScope).length === 0) {
              flushOraScope(oldDisk, ob.keyIdx, oldScope);
            }
          } else if (step.kind === 'swapWithSwitch') {
            const sb = subBodies.get(step.body);
            if (!sb || sb.diskIdx === step.diskIdx) continue;
            const nextScope = SCOPES[step.scopeIdx]!;
            if (nextScope === sb.scope) continue;
            if (countPending(step.diskIdx, sb.keyIdx) >= 2) continue;
            const ob = oraBodies.get(step.body)!;
            const keys = KEYS[sb.keyIdx]!;
            const oldDisk = sb.diskIdx;
            const oldScope = sb.scope;
            const owedDeparture = sb.edit && !sb.edit.consumed
              ? { scope: oldScope, state: sb.state, declaredIds: ['a', 'b'], edit: sb.edit, keys }
              : undefined;
            const rec = readWorkspaceRecord(keys, subDisks[step.diskIdx]!.storage, nextScope, owedDeparture);
            sb.handle.withdraw();
            sb.handle.release(subDisks[step.diskIdx]!.storage);
            sb.diskIdx = step.diskIdx;
            sb.scope = nextScope;
            sb.state = restoreWorkspace(rec.input, CTX).state;
            sb.edit = null;
            sb.handle = holdWorkspace(keys, subDisks[sb.diskIdx]!.storage, () => { sb.stale = true; });
            if (owedDeparture) sb.handle.flushDeparture(owedDeparture);
            sb.handle.enter(nextScope, rec.at);
            sb.handle.show({ state: sb.state, caps: null, edit: null });

            const oldPending = pendingMap(oldDisk, ob.keyIdx).get(oldScope);
            const movingEdit = ob.edit && !ob.edit.consumed && oldPending?.token === ob.edit;
            const oraOpened = oraRead(step.diskIdx, ob.keyIdx, nextScope, movingEdit ? { scope: oldScope, state: oldPending!.state } : undefined);
            if (movingEdit) {
              pendingMap(oldDisk, ob.keyIdx).delete(oldScope);
              oldPending!.withdraw();
              oldPending!.token.consumed = true;
            }
            ob.release();
            ob.diskIdx = step.diskIdx;
            ob.scope = nextScope;
            ob.state = oraOpened;
            ob.edit = null;
            ob.release = holdWorkspacePreference(keys, oraDisks[ob.diskIdx]!.storage);
            if (movingEdit) {
              writeWorkspacePreference(keys, oldPending!.state, toOracleTarget(oraDisks[ob.diskIdx]!, oldScope));
            } else if (oraReaders(oldDisk, ob.keyIdx, oldScope).length === 0) {
              flushOraScope(oldDisk, ob.keyIdx, oldScope);
            }
          } else if (step.kind === 'followerSwap') {
            const sb = subBodies.get(step.body);
            if (!sb || sb.diskIdx === step.diskIdx) continue;
            // Only exercise when sb is a follower holding an unowned pending edit as the sole reader.
            if (sb.edit && !sb.edit.consumed) continue;
            const oldDisk = sb.diskIdx;
            const oldScope = sb.scope;
            const ob = oraBodies.get(step.body)!;
            if (!pendingMap(oldDisk, ob.keyIdx).has(oldScope)) continue;
            const keys = KEYS[sb.keyIdx]!;

            sb.handle.withdraw();
            sb.handle.release(subDisks[step.diskIdx]!.storage);
            sb.diskIdx = step.diskIdx;
            sb.handle = holdWorkspace(keys, subDisks[sb.diskIdx]!.storage, () => { sb.stale = true; });
            sb.handle.enter(sb.scope, 0, true);
            sb.handle.show({ state: sb.state, caps: null, edit: sb.edit });

            ob.release();
            ob.diskIdx = step.diskIdx;
            ob.release = holdWorkspacePreference(keys, oraDisks[ob.diskIdx]!.storage);
            if (oraReaders(oldDisk, ob.keyIdx, oldScope).length === 0) {
              flushOraScope(oldDisk, ob.keyIdx, oldScope);
            }
          } else if (step.kind === 'advance') {
            const targetTime = now + step.ms;
            vi.advanceTimersByTime(step.ms);
            now = targetTime;
            // Fire all oracle deadlines <= now in deadline order.
            const due: { diskIdx: number; keyIdx: number; scope: Scope; deadline: number }[] = [];
            for (const [id, map] of oraPending) {
              const [dStr, kStr] = id.split(':');
              for (const [scope, p] of map) {
                if (p.deadline <= now) due.push({ diskIdx: Number(dStr), keyIdx: Number(kStr), scope, deadline: p.deadline });
              }
            }
            due.sort((a, b) => a.deadline - b.deadline);
            for (const item of due) flushOraScope(item.diskIdx, item.keyIdx, item.scope);
          } else if (step.kind === 'pagehide') {
            window.dispatchEvent(new Event('pagehide'));
            for (const [id, map] of oraPending) {
              const [dStr, kStr] = id.split(':');
              for (const scope of [...map.keys()]) {
                flushOraScope(Number(dStr), Number(kStr), scope);
              }
            }
          } else if (step.kind === 'otherTab') {
            const subMap = subDisks[step.diskIdx]!.map;
            const oraMap = oraDisks[step.diskIdx]!.map;
            const keys = KEYS[step.keyIdx]!;
            const idxKey = `${keys.current}:scopes`;
            const apply = (k: string, v: string | null) => {
              if (v === null) { subMap.delete(k); oraMap.delete(k); }
              else { subMap.set(k, v); oraMap.set(k, v); }
            };
            if (step.variant === 'base') apply(keys.current, JSON.stringify(EDITED_STATE));
            else if (step.variant === 'unrelated') apply(idxKey, JSON.stringify([['Z', JSON.stringify(EDITED_STATE)]]));
            else if (step.variant === 'nine') {
              const arr = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I'].map(s => [s, JSON.stringify(s === 'I' ? EDITED_STATE : BASE_STATE)]);
              apply(idxKey, JSON.stringify(arr));
            } else if (step.variant === 'duplicate') {
              apply(idxKey, JSON.stringify([['A', JSON.stringify(EDITED_STATE)], ['A', JSON.stringify(BASE_STATE)]]));
            } else if (step.variant === 'malformed') apply(idxKey, '{bad');
            else if (step.variant === 'removeBase') apply(keys.current, null);
            else if (step.variant === 'removeScopes') apply(idxKey, null);
          } else if (step.kind === 'refuseWrite') {
            subDisks[step.diskIdx]!.refuseWrite = step.on;
            oraDisks[step.diskIdx]!.refuseWrite = step.on;
          } else if (step.kind === 'refuseRead') {
            subDisks[step.diskIdx]!.refuseRead = step.on;
            oraDisks[step.diskIdx]!.refuseRead = step.on;
          }
          assertEqual();
        }
        cleanupAll();
        assertEqual();
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        cleanupAll();
      }
    }), { seed: 4443, numRuns: 500 });
  } finally {
    vi.useRealTimers();
  }
});

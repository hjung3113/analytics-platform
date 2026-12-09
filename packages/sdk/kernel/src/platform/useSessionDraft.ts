import { useCallback, useContext, useLayoutEffect, useState, type Dispatch, type SetStateAction } from 'react';
import { AppContext, LentPanelPlatformContext } from './contexts';
import { useHostPlatform } from './hooks';

type DraftInput = 'initial' | 'restored' | 'entered' | 'edited-restoration';
const wasRestored = (input: DraftInput) => input === 'restored' || input === 'edited-restoration';
const wasEdited = (input: DraftInput) => input === 'entered' || input === 'edited-restoration';

/**
 * Opt-in unsaved input, scoped to the menu, sorted route params, pane and caller's key. Memory only; never store server results here.
 * Survives only a same-user session-generation remount; ordinary unmount, discard and user changes clear it.
 * Pass `ready: false` until the screen's item access re-fetch under the NEW session succeeds; until then returns `initial`.
 * The shell rechecks menu permission before mounting. The menu owns item permission/readiness, dirty guards and calling discard after save.
 * `editBeforeReady` lets an empty form accept fresh input while access is being checked. Fresh input takes precedence over a carried draft.
 * `initial` is captured on activation; equality defaults to Object.is (provide isEqual for structured form input).
 */
export function useSessionDraft<T>(key: string, initial: T, options?: { ready?: boolean; editBeforeReady?: boolean; retainOnSessionLoss?: boolean; isEqual?: (value: T, initial: T) => boolean }): [T, Dispatch<SetStateAction<T>>, { restored: boolean; discard: () => void }] {
  const app = useContext(AppContext);
  const lent = useContext(LentPanelPlatformContext) !== null;
  const { route, paneId } = useHostPlatform();
  if (!app) throw new Error('useSessionDraft outside PlatformProvider');
  const store = app.internal.sessionDrafts;
  const owner = app.pub.user.id;
  const scopedKey = JSON.stringify([route?.menu.id, Object.entries(route?.params ?? {}).sort(([a], [b]) => a.localeCompare(b)), paneId, key]);
  const ready = !lent && (options?.ready ?? true);
  const editBeforeReady = options?.editBeforeReady === true;
  const editable = !lent && (ready || editBeforeReady);
  const read = (fresh?: { value: T; input: DraftInput }) => {
    const entry = !lent && store.owner === owner ? store.entries.get(scopedKey) : undefined;
    const carried = entry?.owner === owner ? entry : undefined;
    let value = initial;
    let input: DraftInput = 'initial';
    if (fresh !== undefined) {
      value = fresh.value;
      input = fresh.input;
    } else if (ready && carried !== undefined) {
      value = carried.value as T;
      input = 'restored';
    }
    return { store, key: scopedKey, ready, initial, carried, value, input };
  };
  const [state, setState] = useState(() => read());
  const sameDraft = state.store === store && state.key === scopedKey;
  const changed = !sameDraft || state.ready !== ready;
  const keepEntered = sameDraft && editBeforeReady && wasEdited(state.input);
  const current = changed ? read(keepEntered ? { value: state.value, input: state.input } : undefined) : state;
  if (changed) setState(current);
  const equal = options?.isEqual ?? Object.is;
  const retainOnSessionLoss = options?.retainOnSessionLoss ?? false;
  const publish = ready || wasEdited(current.input);
  useLayoutEffect(() => {
    if (publish && store.owner === owner) {
      if (equal(current.value, current.initial)) store.entries.delete(scopedKey);
      else store.entries.set(scopedKey, { owner, value: current.value, retainOnSessionLoss });
    }
  }, [store, scopedKey, publish, owner, current.value, current.initial, equal, retainOnSessionLoss]);
  // An unmount deletes at once, so a later mount or generation never sees it. StrictMode's cleanup/setup replay runs this setup again on
  // the same instance: it puts back the entry this instance was rendered with (a draft carried into a not-yet-ready mount), unless the
  // publishing effect above has already written a newer value.
  const carried = current.carried;
  useLayoutEffect(() => {
    if (lent) return;
    if (carried && !store.entries.has(scopedKey)) store.entries.set(scopedKey, carried);
    return () => { store.entries.delete(scopedKey); };
  }, [store, scopedKey, carried, lent]);
  const setValue = useCallback<Dispatch<SetStateAction<T>>>(next => {
    if (!editable) return;
    setState(held => {
      if (held.store !== store || held.key !== scopedKey) return held;
      const value = typeof next === 'function' ? (next as (value: T) => T)(held.value) : next;
      return { ...held, value, input: wasRestored(held.input) ? 'edited-restoration' : 'entered' };
    });
  }, [editable, scopedKey, store]);
  const discard = useCallback(() => {
    if (lent) return;
    store.entries.delete(scopedKey);
    store.checkpoint.delete(scopedKey);
    setState(held => held.store === store && held.key === scopedKey
      ? { ...held, value: held.initial, input: 'initial' }
      : held);
  }, [store, scopedKey, lent]);
  return [editable ? current.value : initial, setValue, { restored: ready && wasRestored(current.input), discard }];
}

/** The host calls this before retiring its subtree ahead of the next authenticated generation. */
export function useSessionDraftCheckpoint(): () => void {
  const store = useContext(AppContext)?.internal.sessionDrafts;
  return useCallback(() => {
    if (!store) return;
    for (const [key, entry] of store.entries) {
      if (entry.retainOnSessionLoss) store.checkpoint.set(key, entry);
    }
  }, [store]);
}

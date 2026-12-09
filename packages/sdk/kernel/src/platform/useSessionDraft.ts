import { useCallback, useContext, useLayoutEffect, useState, type Dispatch, type SetStateAction } from 'react';
import { AppContext, LentPanelPlatformContext } from './contexts';
import { useHostPlatform } from './hooks';
import type { SessionDraftEntry, SessionDraftStore } from './sessionDraft';

type DraftState<T> = {
  store: SessionDraftStore;
  key: string;
  ready: boolean;
  initial: T;
  carried: SessionDraftEntry | undefined;
  value: T;
  input: 'initial' | 'restored' | 'entered';
};

/**
 * Opt-in unsaved input, scoped to the menu, sorted route params, pane and caller's key. Memory only; never store server results here.
 * Survives only a same-user session-generation remount; ordinary unmount, discard and user changes clear it.
 * Pass `ready: false` until the screen's item access re-fetch under the NEW session succeeds; until then returns `initial`.
 * The shell rechecks menu permission before mounting. The menu owns item permission/readiness, dirty guards and calling discard after save.
 * A readiness recheck hides carried input, including edits to it, until access is confirmed again.
 * `editBeforeReady` lets the form accept fresh input while access is being checked. Fresh input replaces any hidden draft.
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
  const read = (): DraftState<T> => {
    const entry = !lent && store.owner === owner ? store.entries.get(scopedKey) : undefined;
    const carried = entry?.owner === owner ? entry : undefined;
    const snapshot = { store, key: scopedKey, ready, initial, carried };
    return ready && carried
      ? { ...snapshot, value: carried.value as T, input: 'restored' }
      : { ...snapshot, value: initial, input: 'initial' };
  };
  const [state, setState] = useState(() => read());
  const sameDraft = state.store === store && state.key === scopedKey;
  let current = state;
  if (!sameDraft || state.ready !== ready) {
    const keepInput = sameDraft && (state.input === 'restored' || (editBeforeReady && state.input === 'entered'));
    current = keepInput ? { ...state, ready } : read();
    setState(current);
  }
  const equal = options?.isEqual ?? Object.is;
  const retainOnSessionLoss = options?.retainOnSessionLoss ?? false;
  const publish = ready || current.input === 'entered';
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
      const fromRestoration = held.ready && held.input === 'restored';
      const visible = held.input === 'restored' && !held.ready ? held.initial : held.value;
      const value = typeof next === 'function' ? (next as (value: T) => T)(visible) : next;
      return { ...held, value, input: fromRestoration ? 'restored' : 'entered' };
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
  const showValue = editable && (ready || current.input !== 'restored');
  return [showValue ? current.value : initial, setValue, { restored: ready && current.input === 'restored', discard }];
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

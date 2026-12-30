import { useCallback, useContext, useLayoutEffect, useState, type Dispatch, type SetStateAction } from 'react';
import { AppContext, LentPanelPlatformContext } from './contexts';
import { useHostPlatform } from './hooks';
import { useFirstScreenKey } from './useMainTab';

/**
 * Opt-in unsaved input, scoped to the menu, sorted route params, pane or live tab, and caller's key. Memory only; never store server results here.
 * Survives only a same-user session-generation remount; ordinary unmount, discard and user changes clear it.
 * Pass `ready: false` until the screen's item access re-fetch under the NEW session succeeds; until then returns `initial`.
 * The shell rechecks menu permission before mounting. The menu owns item permission/readiness, dirty guards and calling discard after save.
 * `initial` is captured on activation; equality defaults to Object.is (provide isEqual for structured form input).
 */
export function useSessionDraft<T>(key: string, initial: T, options?: { ready?: boolean; isEqual?: (value: T, initial: T) => boolean }): [T, Dispatch<SetStateAction<T>>, { restored: boolean; discard: () => void }] {
  const app = useContext(AppContext);
  const lent = useContext(LentPanelPlatformContext) !== null;
  const { route, paneId } = useHostPlatform();
  const tab = useFirstScreenKey();
  if (!app) throw new Error('useSessionDraft outside PlatformProvider');
  const store = app.internal.sessionDrafts;
  const owner = app.pub.user.id;
  const scopedKey = JSON.stringify([route?.menu.id, Object.entries(route?.params ?? {}).sort(([a], [b]) => a.localeCompare(b)), paneId, key,
    ...(paneId === null && tab ? [tab] : [])]);
  const ready = !lent && (options?.ready ?? true);
  const read = () => {
    const entry = !lent && store.owner === owner ? store.entries.get(scopedKey) : undefined;
    const carried = entry?.owner === owner ? entry : undefined;
    const restored = ready && carried !== undefined;
    return { store, key: scopedKey, ready, initial, carried, value: restored ? carried.value as T : initial, restored };
  };
  const [state, setState] = useState(read);
  if (state.store !== store || state.key !== scopedKey || state.ready !== ready) setState(read());
  const current = state.store === store && state.key === scopedKey && state.ready === ready ? state : read();
  const equal = options?.isEqual ?? Object.is;
  useLayoutEffect(() => {
    if (ready && store.owner === owner) {
      if (equal(current.value, current.initial)) store.entries.delete(scopedKey);
      else store.entries.set(scopedKey, { owner, value: current.value });
    }
  }, [store, scopedKey, ready, owner, current.value, current.initial, equal]);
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
    if (!ready) return;
    setState(held => ({ ...held, value: typeof next === 'function' ? (next as (value: T) => T)(held.value) : next }));
  }, [ready]);
  const discard = useCallback(() => {
    if (lent) return;
    store.entries.delete(scopedKey);
    setState(held => ({ ...held, value: held.initial, restored: false }));
  }, [store, scopedKey, lent]);
  return [ready ? current.value : initial, setValue, { restored: ready && current.restored, discard }];
}

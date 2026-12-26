import { createContext, useContext, useMemo, useSyncExternalStore } from 'react';
import { sameItems } from '../stable';
import type { JsonValue } from '@ap/contracts';
import type { PreferenceController, PreferenceFailureKind, PreferenceState, ToldPreferenceFailures, UpdatingPreferenceController } from './preferenceController';

export type { PreferenceFailureKind, ToldPreferenceFailures };

/** With the host-only parts (`useConfirmedPreference`, `useToldPreferenceFailures`); menus get the public part. A read-only preview has no failures to tell. */
type HostPreferenceController = PreferenceController & Pick<UpdatingPreferenceController, 'confirmed'> & Partial<Pick<UpdatingPreferenceController, 'told'>>;
/** The Kernel-owned server preference seam; null when the assembly did not opt in (browser storage stays in charge). */
export const PreferenceContext = createContext<HostPreferenceController | null>(null);

export function usePreferenceController(): PreferenceController | null {
  return useContext(PreferenceContext);
}

const NO_STATE: PreferenceState = { status: 'ready', failure: null, version: 0 };
const noop = () => () => {};
/** The value of an account key the server confirmed last, never one still being saved. For what outlives this controller, such as the first-paint copy. */
export function useConfirmedPreference(key: string): JsonValue | undefined {
  const controller = useContext(PreferenceContext);
  return useSyncExternalStore(controller?.subscribe ?? noop, () => controller?.confirmed(key));
}
/** Where an item notes a failed value it tells itself, and hands it over on close (#4783). Undefined without an account. */
export const useToldPreferenceFailures = (): ToldPreferenceFailures | undefined => useContext(PreferenceContext)?.told;
/** Read controller health and the watched preference keys. Omit keys to follow every change. */
export function usePreferenceState(controller: PreferenceController | null, keys?: readonly string[]): PreferenceState {
  const signature = keys === undefined ? null : JSON.stringify(keys);
  const get = useMemo(() => {
    if (!controller) return () => NO_STATE;
    if (signature === null) return controller.state;
    const watched: string[] = JSON.parse(signature);
    let previous: PreferenceState | undefined;
    let values: ReturnType<PreferenceController['get']>[] = [];
    return () => {
      const state = controller.state();
      if (state === previous) return previous;
      const next = watched.map(key => controller.get(key));
      if (previous && previous.status === state.status && previous.failure === state.failure &&
        previous.partialImport === state.partialImport && previous.reverted === state.reverted && sameItems(values, next)) return previous;
      previous = state;
      values = next;
      return state;
    };
  }, [controller, signature]);
  return useSyncExternalStore(controller?.subscribe ?? noop, get);
}

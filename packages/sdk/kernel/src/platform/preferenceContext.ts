import { createContext, useContext, useMemo, useSyncExternalStore } from 'react';
import { sameItems } from '../stable';
import type { PreferenceController, PreferenceState } from './preferenceController';

/** The Kernel-owned server preference seam; null when the assembly did not opt in (browser storage stays in charge). */
export const PreferenceContext = createContext<PreferenceController | null>(null);

export function usePreferenceController(): PreferenceController | null {
  return useContext(PreferenceContext);
}

const NO_STATE: PreferenceState = { status: 'ready', failure: null, version: 0 };
const noop = () => () => {};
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

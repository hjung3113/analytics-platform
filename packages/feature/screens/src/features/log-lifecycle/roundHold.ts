import { createContext, useContext, useLayoutEffect, useMemo, useState, type ReactNode } from 'react';
import type { Params, ProtectedLifecycleApi } from './contracts';
import { isReadPending } from './readAdmission';

export const RoundWriteHold = createContext<{ locked: boolean; canDispatch(): boolean }>({ locked: false, canDispatch: () => true });
export const RoundHeldContent = createContext<ReactNode>(null);
export function CurrentRoundContent() {
  return useContext(RoundHeldContent);
}

/** Track mounted Round readers without making another request for their answers. */
export function useRoundHold(api: ProtectedLifecycleApi, outerHolding: boolean, outerReady: boolean, enabled = true) {
  const [releasing, setReleasing] = useState(false);
  const holding = enabled && (outerHolding || (outerReady && releasing));
  if (holding !== releasing) setReleasing(holding);

  const lifetime = useMemo(() => {
    const pending = new Set<symbol>();
    let checkQueued = false;
    let canRelease = false;
    let canDispatch = false;
    const checkReads = () => {
      if (!canRelease || checkQueued) return;
      checkQueued = true;
      // Descendants can mount the next exact read during the same commit as its predecessor settles.
      queueMicrotask(() => {
        checkQueued = false;
        if (canRelease && pending.size === 0) setReleasing(false);
      });
    };
    return {
      canDispatch: () => canDispatch,
      commit(ready: boolean, holding: boolean) {
        canRelease = ready && holding;
        canDispatch = ready && !holding;
        checkReads();
        return () => {
          canRelease = false;
          canDispatch = false;
        };
      },
      startRead() {
        const token = Symbol();
        pending.add(token);
        return () => {
          pending.delete(token);
          checkReads();
        };
      },
    };
  }, []);
  useLayoutEffect(() => lifetime.commit(!enabled || outerReady, holding), [lifetime, enabled, outerReady, holding]);
  const trackedApi = useMemo<ProtectedLifecycleApi>(() => {
    function usePendingRead(waiting: boolean) {
      useLayoutEffect(() => {
        if (waiting) return lifetime.startRead();
      }, [waiting]);
    }
    function useRead<T>(name: string, params: Params, enabled = true, key?: string, refreshIds?: readonly string[]) {
      const read = api.useRead<T>(name, params, enabled, key, refreshIds);
      usePendingRead(enabled && isReadPending(read));
      return read;
    }
    function useSharedRead<T>(name: Parameters<ProtectedLifecycleApi['useSharedRead']>[0], params: Params, enabled = true) {
      const read = (api.useSharedRead ?? api.useRead)<T>(name, params, enabled);
      usePendingRead(enabled && isReadPending(read));
      return read;
    }
    return { ...api, useRead, useSharedRead };
  }, [api, lifetime]);
  return { holding, trackedApi, writes: { locked: holding, canDispatch: lifetime.canDispatch } };
}

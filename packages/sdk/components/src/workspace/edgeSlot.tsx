import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';

/** The end of a `DrillLayout` path row. `claim` registers a workspace that draws its top chips there; it returns the release. */
type WorkspaceEdgeSlot = { host: HTMLElement | null; claim: () => () => void };

export const WorkspaceEdgeSlotContext = createContext<WorkspaceEdgeSlot | null>(null);
/** True below the workspace that owns the nearest slot: a workspace nested in its panels draws its own chip row. */
const WorkspaceEdgeSlotOwnedContext = createContext(false);

/** State of the slot a `DrillLayout` path row offers. `hasChips` tells the row to exist at depth 0. */
export function useWorkspaceEdgeSlotHost() {
  const [claims, setClaims] = useState(0);
  const [host, setHost] = useState<HTMLElement | null>(null);
  const claim = useCallback(() => {
    setClaims(count => count + 1);
    return () => setClaims(count => Math.max(0, count - 1));
  }, []);
  const context = useMemo(() => ({ host, claim }), [host, claim]);
  return { Provider: WorkspaceEdgeSlotContext.Provider, context, setHost, hasChips: claims > 0 };
}

/** The element a workspace with `hasTop` chips portals them into, or null to draw its own chip row. */
export function useWorkspaceEdgeSlot(hasTop: boolean): { host: HTMLElement | null; hostRef: RefObject<HTMLElement | null>; owns: boolean } {
  const slot = useContext(WorkspaceEdgeSlotContext);
  const owned = useContext(WorkspaceEdgeSlotOwnedContext);
  const owns = slot !== null && !owned;
  const host = owns ? slot?.host ?? null : null;
  // Event handlers written before the chips existed read the host from here, not from their stale closure.
  const hostRef = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => { hostRef.current = host; }, [host]);
  useLayoutEffect(() => {
    if (!owns || !hasTop || !slot) return;
    return slot.claim();
  }, [owns, hasTop, slot]);
  return { host, hostRef, owns };
}

export function WorkspaceEdgeSlotOwner({ owned, children }: { owned: boolean; children: ReactNode }) {
  return <WorkspaceEdgeSlotOwnedContext.Provider value={owned}>{children}</WorkspaceEdgeSlotOwnedContext.Provider>;
}

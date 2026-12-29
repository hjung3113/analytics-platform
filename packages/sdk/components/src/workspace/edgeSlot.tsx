import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useState } from 'react';

type WorkspaceId = symbol;
type Register = (id: WorkspaceId) => () => void;
type WorkspaceEdgeSlot = {
  host: HTMLElement | null;
  owner: WorkspaceId | undefined;
  register: Register;
  setHasChips: (id: WorkspaceId, hasChips: boolean) => void;
};

export const WorkspaceEdgeSlotContext = createContext<WorkspaceEdgeSlot | null>(null);
// A stable register function identifies its slot. Descendants only skip registration for that same slot.
export const WorkspaceEdgeSlotBoundary = createContext<Register | null>(null);

export function useWorkspaceEdgeSlotHost() {
  const [claim, setClaim] = useState<{ id: WorkspaceId; hasChips: boolean } | null>(null);
  const [host, setHost] = useState<HTMLElement | null>(null);
  const register = useCallback<Register>(id => {
    // A workspace that finds the slot taken keeps its fallback row.
    setClaim(current => current ?? { id, hasChips: false });
    return () => setClaim(current => current?.id === id ? null : current);
  }, []);
  const setHasChips = useCallback<WorkspaceEdgeSlot['setHasChips']>((id, hasChips) => {
    setClaim(current => current?.id === id && current.hasChips !== hasChips
      ? { id, hasChips }
      : current);
  }, []);
  const owner = claim?.id;
  const context = useMemo(() => ({ host, owner, register, setHasChips }), [host, owner, register, setHasChips]);
  return { context, setHost, hasChips: claim?.hasChips ?? false };
}

export function useWorkspaceEdgeSlot(hasTop: boolean) {
  const slot = useContext(WorkspaceEdgeSlotContext);
  const ancestor = useContext(WorkspaceEdgeSlotBoundary);
  const [id] = useState<WorkspaceId>(() => Symbol());
  const boundary = slot?.register ?? null;
  const register = boundary === ancestor ? null : boundary;
  const setHasChips = register ? slot?.setHasChips : undefined;
  useLayoutEffect(() => register?.(id), [register, id]);
  useLayoutEffect(() => { setHasChips?.(id, hasTop); }, [setHasChips, id, hasTop]);
  return { host: slot?.owner === id ? slot.host : null, owner: slot?.owner, boundary };
}

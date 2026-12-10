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
  const [workspaces, setWorkspaces] = useState<ReadonlyMap<WorkspaceId, boolean>>(() => new Map());
  const [host, setHost] = useState<HTMLElement | null>(null);
  const register = useCallback<Register>(id => {
    setWorkspaces(current => new Map(current).set(id, false));
    return () => setWorkspaces(current => {
      const remaining = new Map(current);
      remaining.delete(id);
      return remaining;
    });
  }, []);
  const setHasChips = useCallback<WorkspaceEdgeSlot['setHasChips']>((id, hasChips) => {
    setWorkspaces(current => current.has(id) && current.get(id) !== hasChips
      ? new Map(current).set(id, hasChips)
      : current);
  }, []);
  // Outermost siblings register in mount order. The first keeps the host even with no chips.
  const owner = workspaces.keys().next().value;
  const context = useMemo(() => ({ host, owner, register, setHasChips }), [host, owner, register, setHasChips]);
  return { context, setHost, hasChips: owner !== undefined && workspaces.get(owner) === true };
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
  return { host: slot?.owner === id ? slot.host : null, boundary };
}

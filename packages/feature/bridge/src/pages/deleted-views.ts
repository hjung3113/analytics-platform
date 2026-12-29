import { useSyncExternalStore } from 'react';

/**
 * Saved views the person deleted in this document. The server never gives an id a second time, so a view it confirmed as deleted is gone from every list
 * from then on: one read before the delete, one still being read, and one of a later session. No answer to a delete has to write to a list or stop a read.
 */
let gone: ReadonlySet<string> = new Set();
/** Views whose delete has no answer yet. A second press sends nothing, also after the sidebar was closed and opened. */
const waiting = new Set<string>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

export const useDeletedViews = (): ReadonlySet<string> => useSyncExternalStore(subscribe, () => gone);

/** Sends one delete for the view at a time; after a failure it can be sent again. */
export function deleteViewOnce(id: string, send: (id: string) => Promise<unknown>, onDeleted: () => void, onError: (error: unknown) => void): void {
  if (waiting.has(id) || gone.has(id)) return;
  waiting.add(id);
  void send(id).then(() => {
    gone = new Set([...gone, id]);
    for (const listener of [...listeners]) listener();
    onDeleted();
  }, onError).finally(() => { waiting.delete(id); });
}

/** Test-only: the cases of one file use the same ids. */
export function resetDeletedViewsForTests(): void { gone = new Set(); waiting.clear(); }

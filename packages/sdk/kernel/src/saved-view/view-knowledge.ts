import type { SavedView, SavedViewListItem } from '@ap/contracts';

/** `within`: the menu and Scope the view was seen in last. `goneAt`: the read, or the answer to the delete, that says it is gone. */
type Known = { view: SavedView | null; version: number; within: string; seenAt: number; goneAt: number | null };

/**
 * What is known of each view of one saved view store: its newest copy, that it cannot be read, or that it is gone (#4523). The one place that says whether a
 * late answer is still about the newest copy, whether a new view may be opened and what counts as saved.
 *
 * Reads and writes are ordered by when they started. A view is gone once this person's delete was answered, or once a full list of the menu and Scope it was
 * seen in, started after that, lacks it. An answer to what started before that does not bring it back.
 *
 * `owner`: whose server and store the views are of. Under another one nothing of what is known here says anything.
 */
export function createViewKnowledge(owner: string) {
  const views = new Map<string, Known>();
  let clock = 0;
  const see = (id: string, view: SavedView | null, within: string, startedAt: number): boolean => {
    const last = views.get(id);
    if (last && last.goneAt !== null && startedAt <= last.goneAt) return false;
    const known = last?.goneAt === null ? last : undefined;
    if (known && view && view.version < known.version) { known.seenAt = clock; return false; }
    views.set(id, { view, version: view?.version ?? known?.version ?? 0, within, seenAt: clock, goneAt: null });
    return true;
  };
  return {
    owner,
    /** Taken before a read or a write is sent, and given back with its answer. */
    start: () => ++clock,
    /** Takes a view an answer brought. Whether it is no older than what is known. */
    see: (view: SavedView, within: string, startedAt: number) => see(view.id, view, within, startedAt),
    /** Takes the view as one that cannot be read. */
    deny: (id: string, within: string, startedAt: number) => { see(id, null, within, startedAt); },
    /** The delete of this person was answered. */
    remove(id: string) {
      const known = views.get(id);
      views.set(id, { view: null, version: known?.version ?? 0, within: known?.within ?? '', seenAt: clock, goneAt: ++clock });
    },
    /** Takes a full list that ended in success. One that failed, was cancelled or brought only a part is never given here. */
    list(items: readonly SavedViewListItem[], within: string, startedAt: number) {
      const listed = new Set<string>();
      for (const item of items) {
        listed.add(item.denied ? item.id : item.view.id);
        if (item.denied) see(item.id, null, within, startedAt); else see(item.view.id, item.view, within, startedAt);
      }
      for (const [id, known] of views) if (known.goneAt === null && known.within === within && known.seenAt < startedAt && !listed.has(id)) Object.assign(known, { view: null, goneAt: startedAt });
    },
    /** The newest copy that can be read; null for one that cannot, is gone or was never seen. */
    copy: (id: string): SavedView | null => views.get(id)?.view ?? null,
  };
}
export type ViewKnowledge = ReturnType<typeof createViewKnowledge>;

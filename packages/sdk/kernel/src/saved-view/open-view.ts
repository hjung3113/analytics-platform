import type { SavedView, SavedViewSupport } from '@ap/contracts';
import { jsonEqual } from '../json-equal';
import type { TabRecord } from '../platform/tab-memory';

type OpenableView = Exclude<SavedView, { kind: 'custom-group' }>;
/** How an overwrite left its record for the next one, which waits for it. */
export type Overwritten = 'conflict' | 'other';

/**
 * The one record of the open view in a place of a live tab (#4725, #4523): the stored copy whose content the screen took, by opening, restoring or saving
 * it. An overwrite goes over this copy at its version, so what another tab or window stored since is a conflict and never lost. A list read does not
 * change it. Without a live record the screen never took the view's content, and there is nothing it could save over it.
 *
 * The tab memory keeps it while the tab is hidden and alone says when it is `ended`; a pane, which has no tab, holds its own for as long as it is mounted.
 * What a save that lands late does to it are two rules. The version moves while the record is live, still at the version the save was sent at, and its
 * panels are the same arrangement. The panels are bound to the view, also when the record ended, while the shown record has that arrangement.
 */
export type OpenView = TabRecord & {
  /** Null while no view is open: what the panels are is still known, for a save that is on its way. */
  view: OpenableView | null;
  /** Where the version is kept for a reload; null for a pane. A live record never reads it back. */
  readonly keptAt: string | null;
  /** The version an overwrite is sent at: the oldest one that anything on the screen is from. It is older than `view` where a tab came back with conditions of its own. */
  version: number;
  /** The oldest version this record moved on from by its own writes alone. A save that was started at one of these goes over the present one. */
  ownSince: number;
  /**
   * What a refused overwrite left (06 §21.2). `told`: the person saw on this screen that the store holds a newer copy, so the next overwrite goes over
   * the copy that is read then. `stale-schema`: that copy is of another menu version, and nothing is saved over it.
   */
  conflict: 'none' | 'told' | 'stale-schema';
  /** Stands for the panels of the screen: a new object once a save on its way is no longer of what is shown. */
  arrangement: object;
  /** The panels last seen, as their slot marks them and as they were. */
  seen: { readonly by: object; readonly value: unknown } | null;
  /** The version of the copy whose panels were handed to the screen and are not seen yet. */
  handed: number | null;
  /** The overwrite that is on its way. */
  writing: Promise<Overwritten> | null;
};

/** `panels`: the panels of an earlier record stay on the screen. */
export const openRecord = (view: OpenableView | null, version: number, scopeId: string | null, keptAt: string | null, panels?: Pick<OpenView, 'arrangement' | 'seen'>): OpenView =>
  ({ ended: false, scopeId, view, keptAt, version, ownSince: version, conflict: 'none', arrangement: panels?.arrangement ?? {}, seen: panels?.seen ?? null, handed: null, writing: null });

/**
 * Tells the record what the shown panels are now. Others than it last saw are another arrangement, and what is on the screen is then no newer than the
 * copy they came from. The same ones that came back with their tab are the old arrangement, though their page is another one.
 */
export function seePanels(open: OpenView, by: object, value: unknown): void {
  if (open.seen && open.seen.by !== by && !jsonEqual(open.seen.value, value)) {
    open.arrangement = {};
    if (open.handed !== null && open.handed < open.version) { open.version = open.handed; open.ownSince = open.handed; }
  }
  if (open.seen?.by !== by) open.handed = null;
  if (open.seen?.by !== by || open.seen.value !== value) open.seen = { by, value };
}

/** Whether the screen can take the view's content: a menu view of another schema version is never handed to it. */
export const isOpenable = (view: OpenableView, support: Pick<SavedViewSupport, 'menuSchemaVersion'>): boolean =>
  view.kind !== 'menu-view' || view.menuSchemaVersion === support.menuSchemaVersion;

/** Everything but who and what the view is called, so a field that is new here counts as content and is never lost unseen. */
function contentOf(view: OpenableView) {
  const { id: _id, name: _name, ownerId: _owner, version: _version, updatedAt: _at, visibility: _visibility, approval: _approval, approvalNote: _note, ...content } = view;
  if (content.kind !== 'menu-view') return content;
  const { myMenu: _mine, ...rest } = content;
  return rest;
}

/** Whether the store's answer to a write of this screen, such as a new name, leaves the content the record's own, so the record may take its version. */
export const keepsContent = (open: OpenView, view: OpenableView): boolean =>
  open.view !== null && view.id === open.view.id && open.version === open.view.version && view.version > open.version && jsonEqual(contentOf(open.view), contentOf(view));

/** The record's own write is in the store as `view`. */
export function moveOn(open: OpenView, view: OpenableView): void {
  Object.assign(open, { view, version: view.version, conflict: 'none' });
}

/** The record takes `view`, which may be somebody else's: a save started before is not one over this copy. */
export function takeCopy(open: OpenView, view: OpenableView): void {
  moveOn(open, view);
  open.ownSince = view.version;
}

/**
 * The view as a list read after a conflict holds it: the one place where a newer copy becomes the one an overwrite goes over. Without a conflict the
 * person was told of, or with nothing newer, the record stays. Whether it moved.
 */
export function rereadOpen(open: OpenView, view: OpenableView | undefined, support: Pick<SavedViewSupport, 'menuSchemaVersion'>): boolean {
  if (open.conflict === 'none' || !view || view.version <= open.version) return false;
  const openable = isOpenable(view, support);
  if (openable) takeCopy(open, view); else open.conflict = 'stale-schema';
  return openable;
}

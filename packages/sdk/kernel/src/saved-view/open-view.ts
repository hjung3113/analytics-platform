import type { SavedView, SavedViewSupport } from '@ap/contracts';
import { jsonEqual } from '../json-equal';

type OpenableView = Exclude<SavedView, { kind: 'custom-group' }>;

/**
 * The one record a tab's screen owns of its open view (#4725): the stored copy whose content the screen took, by opening, restoring or saving it.
 * An overwrite goes over this copy at its version, so what another tab or window stored since is a conflict and never lost. A list read does not
 * change it. Without a record the screen never took the view's content, and there is nothing it could save over it.
 */
export type OpenView = {
  /** The entry of the screen that took it: another tab, menu or path is another one. */
  readonly entry: object;
  /** Where the version is kept for when the tab comes back; null for a pane. */
  readonly keptAt: string | null;
  readonly scopeId: string | null;
  /** The session's at the time. A renewal starts the panels again, so until the view hands them out anew nothing is saved over it (#4733). */
  readonly revision: number;
  view: OpenableView;
  /** The version an overwrite is sent at: the oldest one that anything on the screen is from. It is older than `view` where a tab came back with conditions of its own. */
  version: number;
  /**
   * What a refused overwrite left (06 §21.2). `told`: the person saw on this screen that the store holds a newer copy, so the next overwrite goes over
   * the copy that is read then. `stale-schema`: that copy is of another menu version, and nothing is saved over it.
   */
  conflict: 'none' | 'told' | 'stale-schema';
};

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
  view.id === open.view.id && open.version === open.view.version && view.version > open.version && jsonEqual(contentOf(open.view), contentOf(view));

/**
 * The view as a list read after a conflict holds it: the one place where a newer copy becomes the one an overwrite goes over. Without a conflict the
 * person was told of, or with nothing newer, the record stays. Whether it moved.
 */
export function rereadOpen(open: OpenView, view: OpenableView | undefined, support: Pick<SavedViewSupport, 'menuSchemaVersion'>): boolean {
  if (open.conflict === 'none' || !view || view.version <= open.version) return false;
  const openable = isOpenable(view, support);
  Object.assign(open, openable ? { view, version: view.version, conflict: 'none' } : { conflict: 'stale-schema' });
  return openable;
}

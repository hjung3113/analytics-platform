import type { SavedView, SavedViewSupport } from '@ap/contracts';
import { jsonEqual } from '../json-equal';
import { keepOpenVersion, readOpenVersion } from './selection-storage';

type OpenableView = Exclude<SavedView, { kind: 'custom-group' }>;

/**
 * The one record a place has of its open view (#4725): the stored copy its content came from, by opening, restoring or saving it. A place is a person's
 * menu in one live tab, or one pane. An overwrite goes over this copy at its version, so what another tab or window stored since is a conflict and never
 * lost. A list read does not change it. Without a record the screen never took the view's content, and there is nothing it could save over it.
 */
export type OpenView = {
  readonly place: string;
  /** The live tab, empty for a pane and in a host without them. */
  readonly tab: string;
  /** Where the version is kept for a reload; null for a pane. */
  readonly keptAt: string | null;
  /** The screens it was handed to, by their entry. A tab that comes back is another entry: until the view is handed to it, nothing is saved there. */
  readonly takenBy: WeakSet<object>;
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
  /** The overwrites that are not answered yet, in their order: the panels each took, left out where it leaves the stored ones, and whether the next may go after it. */
  sent: readonly { readonly panels: unknown; readonly done: Promise<boolean> }[];
};

export type OpenRecords = ReturnType<typeof createOpenRecords>;
/**
 * The open records of one store and person (#4523). A main screen's outlives the mounted screen, so a late answer and a tab that comes back find it.
 * Another store or person gets other records, so a screen cannot reach one of a store that was replaced. `replaced`: they follow those of another store,
 * and nothing is open in this one.
 */
export function createOpenRecords(replaced = false) {
  const byPlace = new Map<string, OpenView>();
  return {
    replaced,
    /** What the window kept of the store before is still to be forgotten, and is not read until then. */
    forgets: replaced,
    /** Their store or person is no longer the one on screen: nothing more is sent or kept for them. */
    ended: false,
    at: (place: string): OpenView | null => byPlace.get(place) ?? null,
    /** The screen takes a copy. `version` is older than the copy's where something on the screen is from an older one. */
    begin(open: Pick<OpenView, 'place' | 'tab' | 'keptAt' | 'scopeId' | 'revision' | 'view' | 'version'>, screen: object): OpenView {
      const record: OpenView = { ...open, takenBy: new WeakSet([screen]), conflict: 'none', sent: [] };
      byPlace.set(open.place, record);
      keepOpenVersion(open.keptAt, open.view.id, open.version);
      return record;
    },
    /**
     * The record goes on to `view` as the store has it: the only place where the version of a record changes. The kept version follows while the record is
     * still its place's, and for a closed tab only from the version the record had, so a record that began there since keeps its own.
     */
    move(open: OpenView, view: OpenableView) {
      const { place, keptAt, version } = open, current = byPlace.get(place);
      const keeps = current === open || (current === undefined && keptAt !== null && readOpenVersion(keptAt, view.id) === version);
      Object.assign(open, { view, version: view.version, conflict: 'none' });
      if (keeps && !this.ended) keepOpenVersion(keptAt, view.id, view.version);
    },
    drop(place: string) { byPlace.delete(place); },
    /** A live tab was closed: opened again, it starts as after a reload. */
    close(tab: string) { for (const { place, tab: of } of [...byPlace.values()]) if (of === tab) byPlace.delete(place); },
  };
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
  view.id === open.view.id && open.version === open.view.version && view.version > open.version && jsonEqual(contentOf(open.view), contentOf(view));

/** Whether the store's copy has the panels, or the column groups, of the copy the screen came from. False where that copy is not known, as after a reload. */
const sameParts = (part: 'panels' | 'tables') => (open: OpenView, view: OpenableView): boolean => {
  const of = (from: OpenableView) => (from.kind === 'menu-view' ? from[part] ?? {} : {});
  return open.version === open.view.version && jsonEqual(of(open.view), of(view));
};
export const samePanels = sameParts('panels');
export const sameTables = sameParts('tables');

/**
 * The copy a list read brings after a conflict the person was told of, for the record to go on to. Null where it stays: without such a conflict, with
 * nothing newer, or with a copy of another menu version.
 */
export function readAfterConflict(open: OpenView, view: OpenableView | undefined, support: Pick<SavedViewSupport, 'menuSchemaVersion'>): OpenableView | null {
  if (open.conflict === 'none' || !view || view.version <= open.version) return null;
  if (isOpenable(view, support)) return view;
  open.conflict = 'stale-schema';
  return null;
}

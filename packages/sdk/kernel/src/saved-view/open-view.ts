import { useInsertionEffect, useState } from 'react';
import type { SavedView, SavedViewStore, SavedViewSupport } from '@ap/contracts';
import { jsonEqual } from '../json-equal';
import { createOpenings, type Openings } from './opening';
import { keepOpenVersion } from './selection-storage';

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
  /** Where the version is kept for a reload; null for a pane and in a host without live tabs. */
  readonly keptAt: string | null;
  /** The screens it was handed to, by their entry. A tab that comes back is another entry: until the view is handed to it, nothing is saved there. */
  readonly takenBy: WeakSet<object>;
  readonly scopeId: string | null;
  /** The last revision that admitted this view for this screen. */
  revision: number;
  view: OpenableView;
  /** The version an overwrite is sent at: the oldest one that anything on the screen is from. It is older than `view` where a tab came back with conditions of its own. */
  version: number;
  /** The version the store refused on an overwrite; cleared when this record's version changes (#4745). */
  refusedVersion: number | null;
  /**
   * It began while an overwrite of the record before it had no answer, so its version says nothing of what the store held since: a newer copy that looks like
   * this one can undo what that overwrite stored. It never goes on to one that was only handed out.
   */
  onlyVersion: boolean;
  /** Its tab was closed while an overwrite had no answer: nothing opens from it, and it goes with that answer. */
  closed: boolean;
  /**
   * What this screen's other writes of this view, such as a new name, stored over a version the record has not reached: their answers can come in any order
   * (#4828). By the version each went over. `raise` drops those it has passed.
   */
  readonly ahead: Map<number, OpenableView>;
  /** The one overwrite that has no answer yet. Until it has, only that answer moves the record, and no other overwrite is sent. */
  running: RunningOverwrite | null;
};
export type RunningOverwrite = {
  /** The panels the store has once it is stored; undefined where the screen cannot know them. */
  readonly panels: unknown;
  /** The panel arrangement token when the save started, so a returning tab with the same kept panels continues this record (#4523). */
  readonly lifetime?: object;
  /** Session revision in which the overwrite started. */
  readonly revision: number;
  /** What it stored, once that is answered. */
  stored: Pick<OpenView, 'view' | 'version'> | null;
};

export type OpenRecords = ReturnType<typeof createOpenRecords>;
/** `before`: the records of a store that was replaced. What is open stays open in the new one, as records of its own, so no answer of the old store reaches them. */
export function createOpenRecords(before: readonly OpenView[] = [], beforeOpenings?: Openings) {
  const byPlace = new Map(before.filter(open => !open.closed)
    .map(open => [open.place, { ...open, refusedVersion: null, onlyVersion: open.onlyVersion || open.running !== null, ahead: new Map(), running: null }] as [string, OpenView]));
  const openings = createOpenings(beforeOpenings);
  /** The only place where the version of a record changes. The kept one follows while the record is still its place's, so a record that began there since keeps its own. */
  const raise = (open: OpenView, view: OpenableView) => {
    Object.assign(open, { view, version: view.version, refusedVersion: null, onlyVersion: false });
    for (const sentAt of open.ahead.keys()) if (sentAt < open.version) open.ahead.delete(sentAt);
    if (byPlace.get(open.place) === open && !records.ended) keepOpenVersion(open.keptAt, view.id, view.version);
  };
  const closeOpen = (open: OpenView) => {
    if (open.running) open.closed = true;
    else byPlace.delete(open.place);
  };
  const records = {
    openings,
    all: (): readonly OpenView[] => [...byPlace.values()],
    /** Another store or person took their place: no version is kept for them. */
    ended: false,
    at: (place: string): OpenView | null => byPlace.get(place) ?? null,
    /** The screen takes a copy. `version` is older than the copy's where something on the screen is from an older one. */
    begin(open: Pick<OpenView, 'place' | 'tab' | 'keptAt' | 'scopeId' | 'revision' | 'view' | 'version' | 'onlyVersion'>, ...screens: object[]): OpenView {
      const record: OpenView = { ...open, takenBy: new WeakSet(screens), refusedVersion: null, closed: false, ahead: new Map(), running: null };
      byPlace.set(open.place, record);
      keepOpenVersion(open.keptAt, open.view.id, open.version);
      return record;
    },
    /** The record goes on to `view` as the store has it, for any reason but the answer of its own overwrite: while one runs it stays. */
    move(open: OpenView, view: OpenableView) { if (!open.running) raise(open, view); },
    /**
     * The store's answer to a write of this screen other than an overwrite. The record goes on to it, and to those that went over it in turn, while each went over
     * the record's own version and left its content: only then did nobody store anything in between, which the same content does not say (#4828).
     */
    wrote(open: OpenView, view: OpenableView, sentAt: number) {
      // Another view, a version the record has passed, or a write that changed nothing is no step from this record, and must not take the place of one.
      if (open.running || view.id !== open.view.id || sentAt < open.version || view.version <= sentAt) return;
      open.ahead.set(sentAt, view);
      for (let next = open.ahead.get(open.version); next && keepsContent(open, next); next = open.ahead.get(open.version)) raise(open, next);
    },
    run(open: OpenView, panels: unknown, revision: number, lifetime?: object): RunningOverwrite {
      open.running = { panels, revision, ...(lifetime !== undefined && { lifetime }), stored: null };
      return open.running;
    },
    /** The running overwrite of the record has ended; `view` is what it stored, null where it stored nothing. */
    finish(open: OpenView, running: RunningOverwrite, view: OpenableView | null) {
      open.running = null;
      if (view) {
        running.stored = structuredClone({ view, version: view.version });
        raise(open, view);
      }
      if (open.closed && byPlace.get(open.place) === open) byPlace.delete(open.place);
    },
    drop(place: string) { byPlace.delete(place); },
    /** A closed tab may finish its overwrite; eviction retires the open record even if the write is still running. */
    end(ends: (tab: string) => boolean, closing: boolean) {
      for (const open of byPlace.values()) {
        if (!ends(open.tab)) continue;
        if (closing) closeOpen(open);
        else byPlace.delete(open.place);
      }
      openings.dropTabs(ends);
    },
  };
  return records;
}
/**
 * The open records of one store and person (#4523). The provider holds those of the main screens, which outlive the mounted screen, so a late answer and
 * a tab that comes back find them; a pane holds its own. A store that is taken away and given back is the same one.
 */
export function useOpenRecords(store: SavedViewStore | undefined, userId: string): OpenRecords {
  const [held, setHeld] = useState(() => ({ store, userId, records: createOpenRecords() }));
  let { records } = held;
  const current = store ?? held.store;
  // Render-phase state adjustment, so no screen reaches the records an answer of the store before still finds.
  if (held.store !== current || held.userId !== userId) {
    records = createOpenRecords(
      held.userId === userId ? records.all() : [],
      held.userId === userId ? records.openings : undefined,
    );
    setHeld({ store: current, userId, records });
  }
  useInsertionEffect(() => {
    records.ended = false;
    return () => { records.ended = true; };
  }, [records]);
  return records;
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

/** Whether two views hold the same content (ignoring name, sharing, approval, version and myMenu). */
export const sameContent = (a: OpenableView, b: OpenableView): boolean => jsonEqual(contentOf(a), contentOf(b));

/** Whether `view`, stored over the record's own version, leaves its content, so the record may take its version. `view` is a later copy of the same one. Never where only the version is known. */
const keepsContent = (open: OpenView, view: OpenableView): boolean =>
  !open.onlyVersion && open.version === open.view.version && sameContent(open.view, view);

/** Whether the store's copy has the panels, or the column groups, of the copy the screen came from. False where only the version of that one is known. */
const sameParts = (part: 'panels' | 'tables') => (open: OpenView, view: OpenableView): boolean => {
  const of = (from: OpenableView) => (from.kind === 'menu-view' ? from[part] ?? {} : {});
  return !open.onlyVersion && open.version === open.view.version && jsonEqual(of(open.view), of(view));
};
export const samePanels = sameParts('panels');
export const sameTables = sameParts('tables');

import { readMenuViewPanels, type MenuViewPanels, type SavedView, type SavedViewSupport } from '@ap/contracts';
import { jsonEqual } from '../json-equal';
import type { TabRecord } from '../platform/tab-memory';
import { panelsInScope } from './restore';

export type OpenableView = Exclude<SavedView, { kind: 'custom-group' }>;
/** How an overwrite left its record for the next one, which waits for it. */
export type Overwritten = 'conflict' | 'other';

/** The panels of the screen: another object once a save on its way is no longer of what is shown. */
export type Arrangement = {
  /** The panels last seen, as their slot marks them and as they were. */
  seen: { readonly by: object; readonly value: unknown } | null;
  /** The menu views these panels were opened from or saved into, still there or not. */
  readonly views: Set<string>;
  /** What the screen was told last that those views store; null for none that can be read. Undefined: it was told of another store. */
  told: MenuViewPanels | null | undefined;
};
/** The stored copy the screen came from. `view` is null after a reload, when only its version is known; nothing is equal to a content that is not known. */
type Copy = { readonly id: string; readonly version: number; readonly view: OpenableView | null };

/**
 * The one record of the open view in a place of a live tab (#4725, #4523): the stored copy whose content the screen took, by opening, restoring or saving
 * it. An overwrite goes over this copy at its version, so what another tab or window stored since is a conflict and never lost. A list read does not
 * change it. Without a live record the screen never took the view's content, and there is nothing it could save over it.
 *
 * The tab memory keeps it while the tab is hidden and alone says when it is `ended`; a pane, which has no tab, holds its own for as long as it is mounted.
 * An ended one hands its copy to the next of the same view. A save that lands late moves the record on while it is live, still at the version the save was
 * sent at, and its panels are the same arrangement.
 */
export type OpenView = TabRecord & {
  /** Null while no view is open: what the panels are is still known, for a save that is on its way. */
  copy: Copy | null;
  /** A newer copy than `copy` that was handed to the screen as its tab came back. It becomes `copy` once the screen shows it. */
  offered: OpenableView | null;
  /** Where the version is kept for a reload; null for a pane. A live record never reads it back. */
  readonly keptAt: string | null;
  /** The oldest version this record moved on from by its own writes alone. A save that was started at one of these goes over the present one. */
  ownSince: number;
  /**
   * What a refused overwrite left (06 §21.2). `told`: the person saw on this screen that the store holds a newer copy, so the next overwrite goes over
   * the copy that is read then. `stale-schema`: that copy is of another menu version, and nothing is saved over it.
   */
  conflict: 'none' | 'told' | 'stale-schema';
  arrangement: Arrangement;
  /** The overwrite that is on its way. */
  writing: Promise<Overwritten> | null;
};

const NO_PANELS: MenuViewPanels = { version: 1, instances: [] };
/** The panels a view stores, as a screen in `scopeId` takes them. Those that cannot be read, also ones of an earlier form a store hands out as they are, are none. */
export const storedPanels = (view: OpenableView, scopeId: string | null): MenuViewPanels =>
  (view.kind === 'menu-view' && !view.panelsUnreadable && readMenuViewPanels(view.panels).status === 'ok' && panelsInScope(view, scopeId).panels) || NO_PANELS;

/** `view`: the menu view whose panels were handed to the screen. */
export const arrangementOf = (view: OpenableView | null, scopeId: string | null): Arrangement =>
  view?.kind === 'menu-view' ? { seen: null, views: new Set([view.id]), told: storedPanels(view, scopeId) } : { seen: null, views: new Set(), told: null };
export const copyOf = (view: OpenableView): Copy => ({ id: view.id, version: view.version, view });

export const openRecord = (copy: Copy | null, scopeId: string | null, keptAt: string | null, arrangement: Arrangement): OpenView =>
  ({ ended: false, scopeId, copy, offered: null, keptAt, ownSince: copy?.version ?? 0, conflict: 'none', arrangement, writing: null });

/**
 * Tells the record what the shown panels are now. Others than it last saw are another arrangement. The same ones that came back with their tab are the old
 * arrangement, though their page is another one.
 */
export function seePanels(open: OpenView, by: object, value: unknown): void {
  const { seen, views, told } = open.arrangement;
  if (seen && seen.by !== by && !jsonEqual(seen.value, value)) open.arrangement = { seen: { by, value }, views: new Set(views), told };
  else if (seen?.by !== by || seen.value !== value) open.arrangement.seen = { by, value };
}

const byId = (panels: MenuViewPanels | null | undefined, id: string) => panels?.instances.find(instance => instance.id === id);
/**
 * What the views of an arrangement are known to store, as one graph: a panel is in it as the screen has it where one of them stores it so. Null when none
 * of them can be read.
 */
export function storedNow(copies: readonly OpenableView[], shown: MenuViewPanels | null, scopeId: string | null): MenuViewPanels | null {
  const [first, ...rest] = copies.map(copy => storedPanels(copy, scopeId));
  if (!first || !rest.length) return first ?? null;
  const all = [first, ...rest];
  const ids = new Set(all.flatMap(({ instances }) => instances.map(({ id }) => id)));
  return { version: 1, instances: [...ids].flatMap(id => {
    const now = byId(shown, id), stored = all.flatMap(panels => byId(panels, id) ?? []);
    return stored.find(instance => jsonEqual(instance, now)) ?? stored.slice(0, 1);
  }) };
}
/** Whether the screen, told `told`, already answers for each of its panels as `stored` would have it. */
export const answersAs = (told: MenuViewPanels | null | undefined, stored: MenuViewPanels | null, shown: MenuViewPanels | null): boolean =>
  stored === null ? told === null : told !== undefined && (shown?.instances ?? []).every(({ id }) => jsonEqual(byId(told, id), byId(stored, id)));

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
export const keepsContent = ({ copy }: OpenView, view: OpenableView): boolean =>
  copy?.view != null && view.id === copy.id && view.version > copy.version && jsonEqual(contentOf(copy.view), contentOf(view));

/** The record's own write is in the store as `view`. */
export function moveOn(open: OpenView, view: OpenableView): void {
  Object.assign(open, { copy: copyOf(view), conflict: 'none', offered: open.offered && open.offered.version > view.version ? open.offered : null });
}

/** The record takes `view`, which may be somebody else's: a save started before is not one over this copy. */
export function takeCopy(open: OpenView, view: OpenableView): void {
  moveOn(open, view);
  open.ownSince = view.version;
}

/**
 * The view as a list read after a conflict holds it: the one place where a newer copy becomes the one an overwrite goes over without being shown. Without a
 * conflict the person was told of, or with nothing newer, the record stays. Whether it moved.
 */
export function rereadOpen(open: OpenView, view: OpenableView | undefined, support: Pick<SavedViewSupport, 'menuSchemaVersion'>): boolean {
  if (open.conflict === 'none' || !view || !open.copy || view.version <= open.copy.version) return false;
  const openable = isOpenable(view, support);
  if (openable) takeCopy(open, view); else open.conflict = 'stale-schema';
  return openable;
}

/** The version of a record's copy, kept beside the selection of a live tab for after a reload. An earlier version of the platform does not read it. */
const VERSION_KEY = 'platform:saved-view:open-version:v1:';
export const openVersionKey = (selection: string) => VERSION_KEY + selection;
/** What a window that refuses its storage keeps instead. */
const refused = new Map<string, string>();
const readKept = (key: string): string | null => {
  try { return refused.get(key) ?? window.sessionStorage.getItem(key); } catch { return null; }
};
const writeKept = (key: string, value: string) => {
  try { window.sessionStorage.setItem(key, value); refused.delete(key); } catch { refused.set(key, value); }
};
export function readOpenVersion(key: string, id: string): number | null {
  const kept = readKept(key), at = kept?.indexOf(':') ?? -1;
  const version = kept === null || kept.slice(at + 1) !== id ? NaN : Number(kept.slice(0, at));
  return Number.isInteger(version) ? version : null;
}
export function keepOpenVersion({ keptAt, copy }: OpenView): void {
  if (keptAt !== null && copy) writeKept(keptAt, `${copy.version}:${copy.id}`);
}
/** Another server or store took the place of the one the kept versions are of: each becomes 0, which is no version of its views. */
export function forgetOpenVersions(): void {
  const keys = new Set(refused.keys());
  try {
    const { sessionStorage } = window;
    for (let index = 0; index < sessionStorage.length; index++) keys.add(sessionStorage.key(index) ?? '');
  } catch { /* What this runtime keeps is all there is. */ }
  for (const key of keys) {
    const kept = key.startsWith(VERSION_KEY) ? readKept(key) : null;
    if (kept !== null) writeKept(key, `0${kept.slice(kept.indexOf(':'))}`);
  }
}

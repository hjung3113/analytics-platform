import { useMainMetadata, useMainScreenMetadata, useScreenMetadata } from '../platform/subscriptions';
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { buildQuery, validateSavedView, type ExpectedVersion, type JsonValue, type MenuView, type MenuViewPanels, type Pair, type PanelInstance, type Result, type SavedViewDraft, type SavedViewEntry, type SavedViewContext, type SavedViewListItem, type SavedViewStore, type SavedViewSupport, type TableViewState } from '@ap/contracts';
import { drillPathKeys } from '../context/drillReset';
import { hiddenKeysOf } from '../context/hiddenState';
import { useI18n, type Text } from '../i18n';
import { useHostPlatform, useLeaveGuard } from '../platform/hooks';
import { AppContext, LentPanelPlatformContext } from '../platform/contexts';
import { screenName } from '../platform/tab-memory';
import type { Place } from '../platform/tab-stamp';
import { useMainTabIdentity } from '../platform/useMainTab';
import { pathFor } from '../registry/registry';
import { type MyMenuPick } from './my-menus';
import { captureApplied, pagePairs, viewState, type ViewState } from './capture';
import { comparableApplied, overwritePatch, panelsInScope, restoreSavedView, savedInOtherScope, savedStateOf, setPageKeysOf, scopeLossOf, unsupportedOf, type MenuPanels, type RestoreFailure, type ScopeLoss, type Unsupported } from './restore';
import type { SavedViewOpenDetail } from '../context/analysisSelectionAvailability';
import { PANELS_SLOT, useMainScreenPanelSlots, type SavedViewPanelsOutcome, type UnsavedPanels } from './useSavedViewPanels';
import { resolveSavedViewSupport } from './useSavedViewSupport';
import { collectSaveBlocks, slotScreenKey } from './table-slots';
import { LEGACY_ENTRY_POLICY, OWNER_ENTRY_POLICY, sameSelectionKey, type EntryKey, type EntryPolicy, type SelectionKey } from './entry-decision';
import { differs, judgeSelection, selectedViewGone, type SelectionState } from './selection-judgement';
import { isOpenable, sameContent, samePanels, sameTables, useOpenRecords, type OpenView } from './open-view';
import { openingKey, useOpening } from './opening';
import { deliverPanels, receiptOf, type OutgoingPanels } from './panel-receipt';
import { mainSelectionKey, memory, openVersionKey, readKept, readOpenVersion, writeSelected } from './selection-storage';
import { jsonEqual } from '../json-equal';
import { createEntryRunner, type EntryIO, type EntryRunner } from './entry-runner';
import { createFirstSave } from './first-save';

/** `held` awaits the leave decision; `cancelled` was superseded. Both are silent and preserve the current selection. */
export type SelectOutcome = { ok: true; unsupported: readonly Unsupported[]; /** Context keys, and held-set panel input keys (#2862), a view saved in another Scope did not apply here (#2175); each key once. */ excludedByScope: readonly string[] } | { ok: false; reason: RestoreFailure | 'unavailable' | 'denied' | 'held' | 'cancelled' };
export type SaveInput = {
  name: string;
  kind: 'condition-set' | 'menu-view';
  chartOptions?: Record<string, JsonValue>;
  layout?: JsonValue;
  panels?: MenuViewPanels | null;
  myMenu?: true;
  /** After a successful save, gates selection, the panel view ID and the fresh snapshot. Defaults to current. */
  isCurrent?: () => boolean;
};
/**
 * `stale-schema`: the menu cannot show what the open view holds, so nothing is saved over it (#4725). `not-reopened`: the session was renewed and the
 * screen has not taken the view again since, so what it shows is not the view's (#4733). `saving`: an overwrite of the open view has no answer yet, so this one
 * was not sent; what is on the screen stays, and the next one after the answer saves it (#4523). `list-unread`: the store refused an overwrite and the newer
 * copy could not be read from the list (#4745). `newer-copy`: a newer copy became known before sending, so nothing was sent and the shell asks again (#4745).
 * `save-unknown`: a first save was sent and its answer was lost (`unavailable` or threw), so the store may already hold the view (#4803).
 */
type SaveResult = Result<SavedViewEntry> | typeof SAVE_BLOCKED | typeof STALE_SCHEMA | typeof NOT_REOPENED | typeof SAVING | typeof LIST_UNREAD | typeof NEWER_COPY | typeof SAVE_UNKNOWN;
/** What differs between the newest known stored copy and what this save would write (#4745). */
type OverwriteNewerCopy = {
  /** Whether the stored copy is newer than the one the screen opened. False where it is the same one and the save asks because the hand-over of its panels had not ended; other losses can come with either (#4857). */
  readonly changed: boolean;
  readonly name: string;
  readonly version: number;
  readonly conditions: boolean;
  readonly page: boolean;
  readonly tables: boolean;
  readonly changedPanels: readonly PanelInstance[];
  readonly removedPanels: readonly PanelInstance[];
  readonly panelOrder: boolean;
};
/** What an overwrite would lose or replace from the stored view, for the shell to ask about first. */
type OverwriteLoss = { crossScope: SavedViews['crossScopeSave']; unreadablePanels: boolean; newerCopy: OverwriteNewerCopy | null };
/**
 * One overwrite of one stored version (#4725, #4745). `save` writes at the version `loss` was read from and at no other, at most once. When `loss?.newerCopy`
 * is set, only a call with `confirmedVersion === loss.newerCopy.version` sends it; otherwise nothing is sent. Just before sending it compares with the newest
 * known copy again: if another copy is known by then, nothing is sent and it returns `newer-copy`. While another overwrite of the open view has no answer,
 * `loss` is null and `save` answers `saving` (#4523).
 */
type Overwrite = {
  /** Why this overwrite cannot run right now, e.g. another overwrite of the open view has no answer yet; null otherwise. */
  refused: Extract<SaveResult, { ok: false }> | null;
  /** Set only when the store refused this record's version and a list read is running (or one reread was started); resolves to the next Overwrite by the table. */
  waiting: Promise<Overwrite> | null;
  /** Null when there is nothing to ask. */
  loss: OverwriteLoss | null;
  /** As `SavedViews.saveToSelected`, with the content of the start. */
  save: (options?: { confirmedVersion?: number }) => Promise<SaveResult>;
};
/**
 * One save, holding its own copy of what was on screen when the user started it (#4592). Nothing that happens to the screen afterwards, and no edit of what is
 * returned here, changes what it writes. Both writes refuse once the store, session, user, menu or Scope is another one or the screen is gone.
 */
type SaveStart = {
  /** Why starting a save is refused here: a save block (a slot's own block refuses every write; a renewal reopening block refuses new menu views while `overwrite()` answers `not-reopened` and a direct condition-set `saveAs` stays allowed), or a screen that is gone or whose panels are not ready. */
  refused: Extract<SaveResult, { ok: false }> | null;
  /** Why a new menu view cannot be made from this start while condition sets stay allowed (e.g. tab memory holds panels while the page body is absent). */
  menuViewBlocked?: Text;
  /** The view that was open; `overwrite` writes to it. */
  view: RestorableEntry | null;
  /** The applied Context the save stores. */
  context: SavedViewContext;
  /** An overwrite of the version held since the start. After a conflict of this start the next call goes over the copy the list read since, once that read has answered. */
  overwrite: () => Overwrite;
  /** Whether `view` is still the selected one, so a message can say «current view». */
  isSelected: () => boolean;
  /**
   * Whether a pick that waited for this save would lose panel work (#4638): the screen has work in no view, and it was made since the start or the menu view
   * that was saved is no longer what holds the panels, as when a newer version is known. A condition set holds none, so it alone never says so.
   */
  overtaken: () => boolean;
  /** As `SavedViews.saveAs`, with the held content. */
  saveAs: (input: SaveInput) => Promise<SaveResult>;
};
export type SavedViews = {
  /** `disabled`: no store injected, the menu does not declare `features.savedView`, or no support is available. */
  status: 'disabled' | 'loading' | 'ready' | 'unavailable';
  support: SavedViewSupport | null;
  /** Views of this menu and condition sets (reusable across menus), as the store lists them; denied ones carry only their reason. */
  menuViews: readonly SavedViewListItem[];
  conditionSets: readonly SavedViewListItem[];
  defaultId: string | null;
  selected: RestorableEntry | null;
  state: ViewState;
  /** Whether the conditions, page keys or tables differ from the selected view, whatever its panels do: those answer for themselves in `unsavedPanels` (#4638). */
  modifiedBesidesPanels: boolean;
  /** Context the last restore left out (06 §6.4); cleared with the selection. */
  unsupported: readonly Unsupported[];
  /**
   * What the selected view does not apply because it was saved in another Scope (#2175), and that Scope's id. `keys`: the Context keys (as the user reads them),
   * Site-bound analysis selection page keys (#4764) and the input keys of held panel sets (#2862), each once; `contextKeys`, `pageKeys` and `panelKeys` keep the
   * three kinds apart until rendering so notices and confirmations can name each accurately. Derived from the selected view and the CURRENT Scope, so a Scope switch,
   * a reload and a fresh pick agree. Separate from `unsupported` (what this menu cannot restore): two reasons, two lists.
   */
  scopeExcluded: { savedScopeId: string; keys: readonly string[]; contextKeys?: readonly string[]; pageKeys?: readonly string[]; panelKeys?: readonly string[] } | null;
  /**
   * Set when `saveToSelected` would replace Site-bound Context values, Site-bound analysis selection page keys (#4764) or held panel sets saved in another Scope
   * (#2175, #2862): the shell asks before saving. `keys` are all stored keys that would be affected, each once; `contextKeys`, `pageKeys` and `panelKeys` keep the
   * three kinds apart so the confirmation names replaced screen values (Context and page) separately from panel inputs saved as currently configured. Null for a
   * same-Scope save, an old view (no recorded Scope) and a view with nothing Scope-bound.
   */
  crossScopeSave: { savedScopeId: string; keys: readonly string[]; contextKeys?: readonly string[]; pageKeys?: readonly string[]; panelKeys?: readonly string[] } | null;
  /**
   * Whether `saveToSelected` would now replace stored panels this build cannot read with the changed panels on screen (#4493): the shell asks before saving.
   * Read at call time from the selected view and the registered panels. While the panels are unchanged it is false and the save leaves the stored ones alone.
   */
  replacesUnreadablePanels: () => boolean;
  /**
   * Whether the session was renewed and the screen has not taken the selected view again since (#4733), read at call time. When `id` is given,
   * true only when that ID is the open view awaiting reopening (#4745). While it is true `saveToSelected` answers `not-reopened` and `select` of
   * the same view opens it: the shell lets the user pick it. A view of another menu version is `stale-schema` instead.
   */
  awaitsReopening: (id?: string) => boolean;
  /**
   * What the user made in the panels of the main screen and no view holds (#4638), as the screen rates it. Set: the shell asks before another view opens.
   * `costly`: leaving the screen asks too. Apart from `state`, which compares with the selected view; with a menu view selected it is set only while the panels differ from it.
   */
  unsavedPanels: UnsavedPanels | null;
  /** Reasons from the current screen's slots that prevent saving the applied conditions. */
  saveBlocked: readonly (string | Text)[];
  /** Reads the current slot reasons synchronously before a save or its sharing continuation. */
  readSaveBlocks: () => SavedViews['saveBlocked'];
  select: (id: string, options?: { via?: 'my-menus' }) => Promise<SelectOutcome>;
  clearSelection: () => void;
  /**
   * Starts a save: takes the conditions, tables, panels and open view (with its version) now, for a write that follows a question or a dialog (#4592).
   * The writes refuse only once the store, session, user, menu or Scope is another one. The saved view is selected only while the screen is still the one it was taken on.
   */
  startSave: () => SaveStart;
  /** 새 뷰로 저장: stores the APPLIED conditions (never the draft) as a new view and selects it, unless `input.isCurrent` returns false when the save completes (the view is still stored and listed). Starts and writes at once. */
  saveAs: (input: SaveInput) => Promise<SaveResult>;
  /** 현재 뷰에 저장: overwrites the selected view with the applied conditions at the version this screen opened or saved last, never a newer one a list read brought (#4725), keeping what this menu does not support, an unchanged relative period (`overwritePatch`) and unreadable panels the screen did not change; a conflict keeps the selection and the applied conditions and rereads the view list. Starts and writes at once. */
  saveToSelected: () => Promise<SaveResult>;
  /** 저장본으로 되돌리기: re-applies the selected view's saved copy. */
  revertToSaved: () => Promise<SelectOutcome>;
  /** Returns the deletion receipt, or null for a legacy store. */
  remove: SavedViewStore['remove'];
  /** Undoes a deletion through the captured store, including after the initiating screen unmounts. */
  restore: NonNullable<SavedViewStore['restore']>;
  setDefault: (id: string | null) => Promise<Result<null>>;
  /**
   * The shell's only write path for sharing, approval, migration and groups; same signatures as the store port, so a caller cannot send what the port would not take.
   * A call that was never sent (no enabled screen, a callback kept from an older store/session/revision/Scope/menu or an unmounted screen) or whose store call threw
   * returns `unavailable`. A store call that completed returns its Result unchanged, also when the generation changed meanwhile: the write happened, and reporting
   * it as unavailable would make a retry create a second group or share a stale version. Late results of an older generation refresh and select nothing.
   * These are not selection intents: they neither count as the user's latest pick nor discard one in flight.
   *
   * `update`: raw patch at an `expectedVersion` (migration, rename): unlike `saveToSelected` it does not capture the applied conditions.
   * On ok the view list refreshes; when the returned view is the selected one it shows the returned version until the list answers (a newer version is kept).
   * A current `conflict` refreshes the view list too (nothing else changes); `forbidden`, `unavailable` and `invalid` do not.
   */
  update: SavedViewStore['update'];
  /** On ok: same refresh and selected-view version rule as `update`. */
  setVisibility: SavedViewStore['setVisibility'];
  /** On ok: same refresh and selected-view version rule as `update`. */
  requestOfficial: SavedViewStore['requestOfficial'];
  /** On ok: same refresh and selected-view version rule as `update`. Returns unavailable if the store omits withdrawal. */
  withdraw: NonNullable<SavedViewStore['withdraw']>;
  /** On ok: same refresh and selected-view version rule as `update`. */
  decide: SavedViewStore['decide'];
  /** On ok: same refresh and selected-view version rule as `update`. */
  revoke: SavedViewStore['revoke'];
  /** Groups are not views: no view-list refresh of this hook's own (the share picker merges the groups it made); the published change still makes every active selector reread. */
  createGroup: SavedViewStore['createGroup'];
  /** Groups are not views: no view-list refresh of this hook's own; the published change still makes every active selector reread. */
  updateGroup: SavedViewStore['updateGroup'];
  refresh: () => void;
};

const NO_ITEMS: readonly SavedViewListItem[] = [];
type RestorableEntry = SavedViewEntry & { view: Exclude<SavedViewEntry['view'], { kind: 'custom-group' }> };
type SelectionDelivery =
  | { kind: 'select'; id: string }
  | { kind: 'clear' }
  | { kind: 'restore'; view: RestorableEntry['view']; scopeId: string | null }
  | { kind: 'apply'; view: RestorableEntry['view']; source: 'selected' | 'default'; scopeId: string | null };
/** The panels a view hands to the screen in `scopeId`: in another Scope its held sets follow instead (#2862). */
export function savedPanelsSlot(view: MenuView, scopeId: string | null): Record<string, SavedViewPanelsOutcome> {
  return { [PANELS_SLOT]: view.panelsUnreadable ? 'unreadable' : panelsInScope(view, scopeId).panels };
}
const NO_UNSUPPORTED: readonly Unsupported[] = [];
const NO_KEYS: readonly string[] = [];
const OFF = { ok: false, reason: 'unavailable' } as const satisfies Result<never>;
const FORBIDDEN = { ok: false, reason: 'forbidden' } as const satisfies Result<never>;
const SAVE_BLOCKED = { ok: false, reason: 'invalid', code: 'blocked' } as const;
const STALE_SCHEMA = { ok: false, reason: 'unavailable', code: 'stale-schema' } as const;
const NOT_REOPENED = { ok: false, reason: 'unavailable', code: 'not-reopened' } as const;
const SAVING = { ok: false, reason: 'unavailable', code: 'saving' } as const;
const LIST_UNREAD = { ok: false, reason: 'unavailable', code: 'list-unread' } as const;
const NEWER_COPY = { ok: false, reason: 'conflict', code: 'newer-copy' } as const;
const SAVE_UNKNOWN = { ok: false, reason: 'unavailable', code: 'save-unknown' } as const;
const NO_SAVE_BLOCKS: SavedViews['saveBlocked'] = [];
// Same unavailable-save wording as the saved-view form.
const SAVE_UNAVAILABLE: Text = { ko: '지금은 저장할 수 없습니다. 입력은 그대로이니 다시 시도하세요.', en: 'Saving is unavailable now. Your input is kept; try again.' };
const REOPENING_LOADING: Text = { ko: '뷰의 패널을 다시 불러오는 중입니다. 끝난 뒤 저장하세요.', en: 'The panels of this view are being loaded again. Save when that is done.' };
const REOPENING_FAILED: Text = { ko: '뷰의 패널을 다시 불러오지 못했습니다. 뷰 목록에서 다시 시도하거나 뷰를 다시 여세요.', en: 'The panels of this view could not be loaded again. Try again in the view list or open the view again.' };
const NO_START: SaveStart = { refused: OFF, view: null, context: {}, overwrite: () => ({ refused: OFF, waiting: null, loss: null, save: async () => OFF }), isSelected: () => false, overtaken: () => false, saveAs: async () => OFF };
const OFF_STATE: ViewState = { modified: false, unsaved: false, unapplied: false };
/** `tab`: the shown live tab, empty in a host without them. */
const selectionKey = (userId: string, menuId: string, paneId: string | null, tab: string, place: Place) => paneId === null
  ? mainSelectionKey(userId, menuId, tab, place)
  : `platform:saved-view:pane-selected:${JSON.stringify([userId, menuId, paneId])}`;

function legacySelectionKey(userId: string, menuId: string, registry: ReturnType<typeof useHostPlatform>['registry']): string | null {
  if (!menuId) return null;
  const owner = `${userId}:${menuId}`;
  for (let i = owner.indexOf(':'); i >= 0 && i < owner.length - 1; i = owner.indexOf(':', i + 1)) {
    if (i === userId.length) continue;
    const candidate = owner.slice(i + 1);
    if (registry.has(candidate) || registry.successorOf(candidate)) return null;
  }
  return `platform:saved-view:selected:${owner}`;
}

/** Says in this window that a tab has taken, or given up, what a version before live tabs kept for a person and menu (#4725). */
const claimKey = (userId: string, menuId: string) => `platform:saved-view:main-selected-claimed:v1:${JSON.stringify([userId, menuId])}`;

// Each live tab's main screen and each pane keep separate selections in the window's sessionStorage (06 §21.3).
type StoredSelection = { id: string | null; /** Kept by an earlier version under a key of no tab, and not yet this tab's own. */ earlier?: true };
/** What the tab has as its own by now, which can be newer than the `id` a render read, or that `id` where it has nothing yet. */
const latestSelection = (key: string, id: string | null) => { try { const own = readKept(key); return own === null ? id : own || null; } catch { return id; } };
/** `takesEarlier`: this tab may take what a version before live tabs kept, which only the first tab of the window does (#4725). */
function readSelected(
  key: string, paneId: string | null, userId: string, menuId: string, registry: ReturnType<typeof useHostPlatform>['registry'], takesEarlier: boolean,
): StoredSelection {
  if (paneId === null) {
    try {
      const storage = window.sessionStorage;
      const current = readKept(key);
      if (current !== null) return { id: current || null };
      if (!takesEarlier || readKept(claimKey(userId, menuId)) !== null) return { id: null };
      let earlier = storage.getItem(mainSelectionKey(userId, menuId, ''));
      if (earlier === null) {
        const legacy = legacySelectionKey(userId, menuId, registry);
        earlier = legacy === null ? null : storage.getItem(legacy);
      }
      return earlier ? { id: earlier, earlier: true } : { id: null };
    } catch {
      return { id: memory.get(key) || null };
    }
  }
  try { return { id: window.sessionStorage.getItem(key) }; } catch { return { id: memory.get(key) ?? null }; }
}
function formatScopeLoss(savedScopeId: string, { contextKeys, pageKeys, panelKeys }: ScopeLoss): NonNullable<SavedViews['crossScopeSave']> | null {
  const keys = [...new Set([...contextKeys, ...pageKeys, ...panelKeys])];
  return keys.length === 0 ? null : {
    savedScopeId,
    keys,
    ...(contextKeys.length ? { contextKeys } : {}),
    ...(pageKeys.length ? { pageKeys } : {}),
    ...(panelKeys.length ? { panelKeys } : {}),
  };
}
function crossScopeOf(view: RestorableEntry['view'] | undefined, scopeId: string | null, menu: MenuPanels | null): SavedViews['crossScopeSave'] {
  if (view?.savedScopeId === undefined || !savedInOtherScope(view, scopeId)) return null;
  return formatScopeLoss(view.savedScopeId, scopeLossOf(view, scopeId, menu));
}
const entryOf = (item: SavedViewListItem | null | undefined): RestorableEntry | null => (item && !item.denied && item.view.kind !== 'custom-group' ? item as RestorableEntry : null);

type ListVsRead =
  | { kind: 'entry'; entry: RestorableEntry }
  | { kind: 'denied' }
  | { kind: 'missing' }
  | { kind: 'none' };

/** Orders one finished list row against a by-ID read or accepted snapshot by version and request sequence (#4745). */
function orderListAndRead(
  list: { ready: boolean; item: SavedViewListItem | null; seq: number },
  read: { entry: RestorableEntry; seq: number } | null,
): ListVsRead {
  const listEntry = list.ready ? entryOf(list.item) : null;
  const listAfterRead = !read || list.seq > read.seq;
  if (list.ready && listEntry && (!read || listEntry.view.version > read.entry.view.version || (listAfterRead && listEntry.view.version === read.entry.view.version))) {
    return { kind: 'entry', entry: listEntry };
  }
  if (list.ready && !listEntry && listAfterRead) {
    return list.item?.denied ? { kind: 'denied' } : { kind: 'missing' };
  }
  return read ? { kind: 'entry', entry: read.entry } : { kind: 'none' };
}

/** Whether an arrival pick is asking (not ended, or its own discard question is still open, #4880). */
function isPickAsking(
  sidebarPick: MyMenuPick | undefined,
  ended: boolean,
  selection: ReturnType<EntryRunner['get']>['selection'],
): boolean {
  return (sidebarPick !== undefined && !ended) || (selection.kind === 'held' && selection.work.fromPick === true);
}

/** Whether an arrival pick or a discard question holds off arrival judgement and reports loading on an empty slot (#4880). */
function isAsking(
  sidebarPick: MyMenuPick | undefined,
  ended: boolean,
  selection: ReturnType<EntryRunner['get']>['selection'],
): boolean {
  return selection.kind === 'held' || (sidebarPick !== undefined && !ended);
}

/** Whether the Scope check has ended without «valid» (changes only the save answer while asking, #4880). */
function isScopeFailed(scope: Pick<ReturnType<typeof useHostPlatform>['scope'], 'scopeId' | 'status'>): boolean {
  return scope.scopeId !== null && scope.status !== 'valid' && scope.status !== 'validating';
}

/** Whether the screen's page body is not mounted right now (loading fallback or Scope still unconfirmed). */
function isPageAway(
  content: ReturnType<EntryRunner['get']>['content'],
  scopeId: string | null,
  scopeStatus: ReturnType<typeof useHostPlatform>['scope']['status'],
): boolean {
  return content === 'loading' || (scopeId !== null && scopeStatus !== 'valid');
}

type OpenViewPanels = 'with' | 'without' | 'unknown';

/** What is known of the open view's panels from the selected entry or the place's record (#4745). */
function openViewPanelsOf(
  selectedId: string | null,
  selected: RestorableEntry | null,
  record: OpenView | null,
): OpenViewPanels {
  if (selectedId === null) return 'without';
  const view = selected?.view ?? record?.view ?? null;
  if (!view) return 'unknown';
  return view.kind === 'menu-view' && view.panels != null ? 'with' : 'without';
}

/** The arrived address is rebuilt as the visible pairs, then the hidden ones (ADR-0105); the expected one must be in that order too. */
function arrivalHref(next: { global: ReturnType<typeof useHostPlatform>['global']; page: readonly (readonly [string, string])[] }, from: Pick<ReturnType<typeof useHostPlatform>, 'route' | 'pathname' | 'extras' | 'screenMode' | 'addressStateMode'>): string {
  const hidden = hiddenKeysOf(from.route?.menu, { mode: from.screenMode, addressStateMode: from.addressStateMode });
  const pairs = next.page.map(([key, value]): Pair => [key, value]);
  return from.pathname + buildQuery(next.global, [...pairs.filter(([key]) => !hidden.includes(key)), ...pairs.filter(([key]) => hidden.includes(key))], from.extras);
}

const ScreenSavedViewsContext = createContext<{ views: SavedViews; requestLists: () => () => void } | null>(null);
const ScreenLoadingContext = createContext<((loading: boolean) => void) | null>(null);

/** Place in a screen's Suspense fallback when its Saved View support is registered by the page. */
export function ScreenContentLoading() {
  const setLoading = useContext(ScreenLoadingContext);
  const lent = useContext(LentPanelPlatformContext) !== null;
  useLayoutEffect(() => {
    if (!setLoading || lent) return;
    setLoading(true);
    return () => setLoading(false);
  }, [setLoading, lent]);
  return null;
}

export type ScreenSavedViewEntry = { entry: EntryRunner; entryKey: EntryKey | null; materialize: (href: string) => boolean };

export function MainScreenSavedViews({ children }: { children: ReactNode }) {
  const savedViewEntry = useMainScreenMetadata(main => main?.savedViewEntry);
  if (!savedViewEntry) throw new Error('Screen Saved Views require a main screen');
  return <ScreenSavedViews {...savedViewEntry}>{children}</ScreenSavedViews>;
}

export function ScreenSavedViews({ entry, entryKey, materialize, children }: ScreenSavedViewEntry & { children: ReactNode }) {
  const host = useHostPlatform();
  const ownsViews = host.route?.menu.query?.mode === 'apply' && host.route.menu.query.autoApplyDefault === true && host.route.menu.features.savedView && host.savedViewStore !== undefined
    && host.canOpen(host.route.menu.id);
  const pick = useMainMetadata(main => main?.myMenus.pick) ?? undefined;
  const [controls, setControls] = useState(0);
  const requestLists = useCallback(() => {
    setControls(count => count + 1);
    return () => setControls(count => count - 1);
  }, []);
  const setLoading = useCallback((loading: boolean) => entry.send({ type: 'content', content: loading ? 'loading' : 'ready' }), [entry]);
  const views = useSavedViewController(host, ownsViews ? OWNER_ENTRY_POLICY : null, { entry, entryKey, materialize, readLists: controls > 0, pick });
  const value = useMemo(() => ownsViews ? { views, requestLists } : null, [ownsViews, views, requestLists]);
  return <ScreenLoadingContext.Provider value={ownsViews ? setLoading : null}>
    <ScreenSavedViewsContext.Provider value={value}>{children}</ScreenSavedViewsContext.Provider>
  </ScreenLoadingContext.Provider>;
}

/**
 * Host hook of the Saved View selector (`@ap/kernel/host`, shell): list/save/restore over the injected store, the selected view of this tab and the
 * three change states. Inactive without a store, a `features.savedView` menu and its Saved View support.
 */
export function useSavedViews(): SavedViews {
  const host = useHostPlatform();
  const owner = useContext(ScreenSavedViewsContext);
  const lent = useContext(LentPanelPlatformContext) !== null;
  const owned = host.screenMode === 'main' && !lent ? owner : null;
  const pick = useMainMetadata(main => main?.myMenus.pick) ?? undefined;
  const requestLists = owned?.requestLists;
  useLayoutEffect(() => requestLists?.(), [requestLists]);
  const paneWithoutPicker = host.screenMode === 'pane' && host.route?.menu.query?.mode === 'apply' && host.route.menu.query.autoApplyDefault === true;
  const views = useSavedViewController(host, lent || owned || paneWithoutPicker ? null : LEGACY_ENTRY_POLICY, { pick });
  return owned?.views ?? views;
}

function useSavedViewController(
  host: ReturnType<typeof useHostPlatform>,
  policy: EntryPolicy | null,
  { readLists = policy?.defaultSource === 'picker', entry, entryKey = null, materialize, pick }: {
    readLists?: boolean; entry?: EntryRunner; entryKey?: EntryKey | null; materialize?: (href: string) => boolean; pick?: MyMenuPick;
  } = {},
): SavedViews {
  const screenOwned = policy?.defaultSource === 'screen';
  const { t } = useI18n();
  const app = useContext(AppContext);
  const explicitEntry = useScreenMetadata(screen => policy !== null && screen?.explicitSavedViewEntry === true) === true;
  const viewOpened = useScreenMetadata(screen => screen?.analysisSelectionAvailability.viewOpened);
  const registry = policy === null ? undefined : app?.internal.savedViewSupports;
  const guard = app?.internal.guard;
  const changes = app?.internal.savedViewChanges;
  const store = host.savedViewStore;
  const route = host.route;
  const menu = route?.menu ?? null;
  const menuId = menu?.id ?? '';
  const userId = host.user.id;
  const tab = useMainTabIdentity(host.paneId);
  // Table slots belong to the main screen (ADR-0168) and are keyed by menu, Scope and live tab only, so a pane must not reach them.
  const tableSlots = host.paneId === null ? app?.internal.savedViewSlots : undefined;
  const slots = useMemo(() => tableSlots?.screen(slotScreenKey(menuId, host.global.scopeId, tab.key)), [tableSlots, menuId, host.global.scopeId, tab.key]);
  const slotRevision = useSyncExternalStore(slots?.subscribe ?? NOOP_SUBSCRIBE, slots?.snapshot ?? ZERO_SNAPSHOT);
  const panelSlots = useMainScreenPanelSlots(host);
  const panelRevision = useSyncExternalStore(panelSlots?.subscribe ?? NOOP_SUBSCRIBE, panelSlots?.snapshot ?? ZERO_SNAPSHOT);
  const support = useSyncExternalStore(registry?.subscribe ?? NOOP_SUBSCRIBE, () => (policy === null ? undefined : resolveSavedViewSupport(menu, registry)));
  const enabled = policy !== null && store !== undefined && menu?.features.savedView === true && support !== undefined;
  // An address the contract rejects (06 §6.4) is neither rewritten by a default nor replaced by a pick: the error and the original address stay.
  const blocked = host.contractError !== null;
  const identity = JSON.stringify([userId, menuId]);
  // One generation per store, session, permission revision, Scope state, menu and menu declaration: everything read or started in an older one is hidden or dropped (kernel guidance, 06 §21.2).
  const { session, revision, paneId, isCurrentGeneration } = host;
  const readSlotSaveBlocks = useCallback(() =>
    enabled && paneId === null ? collectSaveBlocks(panelSlots, slots) : NO_SAVE_BLOCKS,
  [enabled, paneId, panelSlots, slots]);
  const entryPath = screenOwned && route ? pathFor(route.menu, route.params) : null;
  // Another live tab of the same menu is another screen: nothing started or waiting in one reaches the other (#4725).
  // The Scope's own check (validating → valid) starts a new generation on the same screen, so a started save and the values a table or panel still waits for outlive it.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the inputs are triggers only: a new object whenever any of them changes
  const screen = useMemo(() => ({}), [store, session, revision, host.scope.scopeId, identity, enabled, support, paneId, entryPath, tab.key]);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the inputs are triggers only
  const gen = useMemo(() => ({}), [screen, host.scope.status]);
  // Leaving the screen drops what waits. A Scope check does not leave it, whatever it answers: the view stays open and its values wait until the table or panel is ready.
  // On a page that requires the Scope, a refusal puts that off until a later check confirms the same Scope (#4612).
  useEffect(() => () => {
    panelSlots?.select(null);
  }, [panelSlots, screen]);
  // The entry of a screen is not a security read: a revalidation (new `gen`) keeps a selection that is still allowed, only a real arrival re-judges it against the address.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the inputs are triggers only
  const entryGen = useMemo(() => ({}), [identity, enabled, paneId, entryPath, tab.key]);

  const key = policy === null ? null : selectionKey(userId, menuId, paneId, tab.id, tab.place);
  const takesEarlier = paneId === null && tab.key === '';
  const appRecords = app?.internal.openRecords;
  // A pane keeps its record with its mount.
  const paneRecords = useOpenRecords(store, userId);
  const records = paneId === null && appRecords ? appRecords : paneRecords;
  const readSelection = (): StoredSelection & { key: string | null } => ({ key, ...(key === null ? { id: null } : readSelected(key, paneId, userId, menuId, host.registry, takesEarlier)) });
  const [selection, setSelection] = useState(readSelection);
  if (selection.key !== key) setSelection(readSelection());
  const selectedId = selection.key === key ? selection.id : null;
  // Counts the views handed to the screen: a view opened at the same address and by an earlier pick still moves the screen of a started save.
  const opens = useRef(0);
  const currentScope = host.global.scopeId;
  // One arrival of the open view on this screen: a new object each time the page's panels start again, so Scope A, B and back to A are three (#4868).
  // Another adapter alone is none: the workspace keeps its panels then.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the inputs are triggers only
  const arrival = useMemo(() => ({}), [entryGen, currentScope, revision]);
  /** Keeps the selection as this tab's own. With it the tab that may take an earlier version's has taken or refused that one, for every later document too. */
  const keepSelection = useCallback((id: string | null) => {
    if (key === null) return;
    writeSelected(key, paneId, id);
    if (takesEarlier && tab.id) writeSelected(claimKey(userId, menuId), null, '1');
  }, [key, paneId, takesEarlier, tab.id, userId, menuId]);
  const anchor = policy === null ? null : host.adapter.defaultRangeTo();
  const place = key ?? '';
  const sessionGen = app?.internal.screenSessionGeneration ?? String(revision);
  const opening = useOpening(paneId === null ? records.openings : null, place, { scopeId: currentScope, revision: sessionGen, viewId: selectedId });
  useLayoutEffect(() => {
    if (enabled && paneId === null) records.openings.dropOtherView(place, selectedId);
  }, [enabled, paneId, records, place, selectedId]);
  const appliedNow = useScreenMetadata(screen => screen?.appliedNow);
  const committedConditions = useRef(appliedNow);
  useLayoutEffect(() => { committedConditions.current = appliedNow; });
  /** Begins the record of a copy this screen takes; `version` is older where something on the screen is from an older copy, and `onlyVersion` as in `OpenView`. */
  const takeContent = useCallback((view: RestorableEntry['view'], scopeId: string | null, version = view.version, onlyVersion = false) => records.begin({
    place, tab: tab.recordId, keptAt: key !== null && paneId === null && tab.id ? openVersionKey(key) : null, scopeId, revision, view, version, onlyVersion,
  }, entryGen, arrival), [records, place, tab.id, tab.recordId, key, paneId, revision, entryGen, arrival]);
  /** What the record of this place says of the view, also from before its tab was left or the session was renewed. */
  const readRecord = useCallback((id: string | null) => {
    const open = records.at(place);
    return open && !open.closed && open.view.id === id && support && isOpenable(open.view, support) ? open : null;
  }, [records, place, support]);
  /** The record of this screen's open view, or null while the screen has not taken its content. */
  const readOpenView = useCallback((id: string | null) => {
    const open = readRecord(id);
    return open?.revision === revision && open.takenBy.has(entryGen) ? open : null;
  }, [readRecord, revision, entryGen]);
  /** The latest panel handover of this visit (`entryGen`) and whether the registered page has not yet taken it (#4523). */
  const handover = useRef<{ entry: object; token: object; pending: boolean } | null>(null);
  const settleHandover = useCallback((forEntry: object, token?: object) => {
    const current = handover.current;
    if (current?.entry === forEntry && (token === undefined || current.token === token)) current.pending = false;
  }, []);
  /**
   * The view is handed to this screen again, after a tab return, a renewal, a Scope change or a reload (#4523). The record goes on, or a new one begins from
   * the copy and version kept. What is returned runs once the page has taken the panels: only then can the record go on to the newer copy it was handed,
   * where the screen shows all of it. Tables are not handed out again, so its column groups must be the ones the screen came with. It takes none while an
   * overwrite of its own runs: only that one's answer raises it, and what the store holds besides is a conflict.
   */
  const resume = useCallback((view: RestorableEntry['view'], scopeId: string | null): ((how: 'applied' | 'kept') => void) | undefined => {
    const kept = readRecord(view.id);
    const handed = view.kind === 'menu-view' ? savedPanelsSlot(view, scopeId)[PANELS_SLOT] : null;
    const running = kept?.running;
    const keepingPanels = view.kind === 'menu-view' && panelSlots !== undefined && panelSlots.keepsSlot(PANELS_SLOT, PANELS_SLOT, handed, view.id);
    const sameRunningArrangement = running?.lifetime !== undefined && panelSlots?.lifetimeOf(PANELS_SLOT, PANELS_SLOT) === running.lifetime;
    const runningMatchesHanded = running?.panels === undefined || jsonEqual(running.panels, handed);
    // After a renewal the current list must admit the view before its pending overwrite can
    // continue on the same panel arrangement. That answer still owns this open record.
    const sameRevisionOrRunning = kept?.revision === revision || (tab.id !== '' && sameRunningArrangement);
    const canContinueKept = kept !== null && sameRevisionOrRunning && kept.scopeId === scopeId && view.version >= kept.version
      && (!running || sameRunningArrangement || runningMatchesHanded);
    const takeNewer = (target: OpenView, how: 'applied' | 'kept') => {
      if (target.running) return;
      const now = committedConditions.current?.();
      if (records.at(place) !== target || !support || !now || now.global.scopeId !== scopeId || view.version <= target.version) return;
      // Where kept panels come back, the record moves only if the newer copy's panels equal those of the copy the kept panels started from.
      if (how === 'kept' && !samePanels(target, view)) return;
      if (sameTables(target, view) && !differs(view, now, support, anchor, scopeId, live.current.host.route?.menu ?? null)) {
        records.move(target, view);
        if (paneId === null && view.kind === 'menu-view') {
          const current = records.openings.forScreen(place, { scopeId, revision: sessionGen, viewId: view.id });
          if (current) records.openings.updateSource(place, current, view.tables, { version: view.version });
        }
      }
    };
    let open: OpenView;
    if (canContinueKept) {
      open = kept;
      open.revision = revision;
      open.takenBy.add(entryGen);
      open.takenBy.add(arrival);
    } else {
      const since = kept?.version ?? (key === null ? null : readOpenVersion(openVersionKey(key), view.id));
      // The record of a closed tab counts here too: what it sent can still be stored.
      const before = records.at(place);
      const onlyVersion = before?.view.id === view.id && (before.onlyVersion || before.running !== null);
      if (since === null || since >= view.version) open = takeContent(view, scopeId, view.version, onlyVersion);
      else open = takeContent(kept ? structuredClone(kept.view) : view, scopeId, since, onlyVersion);
    }
    if (open.running) return undefined;
    if (view.kind === 'menu-view' && panelSlots && (keepingPanels || !samePanels(open, view))) return how => takeNewer(open, how);
    takeNewer(open, 'applied');
    return undefined;
  }, [readRecord, takeContent, records, place, paneId, key, revision, sessionGen, entryGen, arrival, panelSlots, support, anchor, tab.id]);
  const tabWork = app?.internal.tabWork ?? null;
  const workAt = useMemo(() => app?.internal.mainTabs && paneId === null && route && policy
    ? { tab: tab.tab, place: tab.place, screen: screenName(route.menu.id, route.params), scopeId: currentScope }
    : null, [app?.internal.mainTabs, paneId, route, policy, tab.tab, tab.place, currentScope]);
  const keptPanels = useCallback(() => workAt && !panelSlots?.has(PANELS_SLOT, PANELS_SLOT) ? tabWork?.facts(workAt) : undefined, [workAt, panelSlots, tabWork]);
  const subscribeWork = app?.internal.tabMemory.unsaved.subscribe ?? NOOP_SUBSCRIBE;
  const absent = useSyncExternalStore(subscribeWork, keptPanels, () => undefined) !== undefined;
  const changePanelView = useCallback((stored?: null) => {
    if (workAt && keptPanels()) tabWork?.capture(workAt)?.send({ viewId: null, stored });
    else panelSlots?.changeViewId(PANELS_SLOT, PANELS_SLOT, null, stored);
  }, [panelSlots, workAt, keptPanels, tabWork]);
  const panelsNow = useCallback(() => {
    const kept = keptPanels();
    if (kept) return {
      value: kept.graph, lifetime: kept.lifetime, heldBy: kept.heldBy,
      unsaved: kept.made ?? (kept.heldBy !== null && tabWork?.asksFor(kept.heldBy) ? kept.alone?.facts.made ?? null : null),
    };
    const slot = panelSlots?.captureSlot(PANELS_SLOT, PANELS_SLOT);
    return { value: slot?.value, lifetime: slot?.lifetime, unsaved: panelSlots?.unsaved(PANELS_SLOT) ?? null, heldBy: slot?.heldBy ?? null };
  }, [panelSlots, keptPanels, tabWork]);
  const holderAsks = useSyncExternalStore(subscribeWork, () => {
    if (!workAt) return false;
    const id = panelsNow().heldBy;
    return id !== null && tabWork?.asksFor(id) === true;
  }, () => false);
  const deliverSelection = useCallback((delivery: SelectionDelivery) => {
    switch (delivery.kind) {
      case 'clear':
      case 'select': {
        const id = delivery.kind === 'clear' ? null : delivery.id;
        if (delivery.kind === 'clear') {
          settleHandover(entryGen);
          changePanelView();
        }
        panelSlots?.select(id);
        if (id === null) {
          records.drop(place);
          if (paneId === null) records.openings.drop(place);
        }
        keepSelection(id);
        setSelection({ key, id });
        break;
      }
      case 'restore':
      case 'apply': {
        const { view, scopeId } = delivery;
        const method = delivery.kind === 'restore' || delivery.source === 'default' ? 'restore' : 'apply';
        // A view that arrives by itself on panels that stay moves nothing: a save sent from them still belongs to this screen.
        const stays = delivery.kind === 'restore' && view.kind === 'menu-view' && panelSlots?.keepsSlot(PANELS_SLOT, PANELS_SLOT, savedPanelsSlot(view, scopeId)[PANELS_SLOT], view.id) === true;
        if (!stays) opens.current += 1;
        // A default that finds its view restored already hands out nothing again, so the content stays the one taken first.
        let onHanded: ((how: 'applied' | 'kept') => void) | undefined;
        let handPanels = false;
        if (method === 'apply') {
          takeContent(view, scopeId);
          handPanels = view.kind === 'menu-view';
        } else if (!readRecord(view.id)?.takenBy.has(arrival)) {
          if (delivery.kind === 'restore') onHanded = resume(view, scopeId);
          else takeContent(view, scopeId);
          handPanels = view.kind === 'menu-view';
        }
        if (view.kind === 'condition-set') settleHandover(entryGen);
        if (panelSlots) {
          const panels = view.kind === 'menu-view' ? { [PANELS_SLOT]: savedPanelsSlot(view, scopeId) } : {};
          if (view.kind === 'condition-set') panelSlots.changeViewId(PANELS_SLOT, PANELS_SLOT, null);
          let handed = onHanded;
          if (handPanels) {
            const token = {};
            handover.current = { entry: entryGen, token, pending: true };
            // Kept panels the view does not hold: it was never shown here, so an overwrite still asks.
            handed = how => {
              if (how === 'applied' || panelSlots.heldBy(PANELS_SLOT, PANELS_SLOT) === view.id) settleHandover(entryGen, token);
              onHanded?.(how);
            };
          }
          panelSlots[method](view.id, panels, handed);
          if (delivery.kind === 'restore') panelSlots.changed();
        }
        if (method === 'apply') viewOpened?.publish();
        break;
      }
    }
  }, [key, panelSlots, viewOpened, keepSelection, takeContent, resume, readRecord, records, place, paneId, entryGen, arrival, settleHandover, changePanelView]);

  /** The view that holds the panels on screen is gone, selected or not: nothing holds them any more (#4638). */
  const releasePanels = useCallback((isGone: (viewId: string) => boolean) => {
    const holder = panelsNow().heldBy;
    if (holder !== null && isGone(holder)) changePanelView(null);
  }, [panelsNow, changePanelView]);
  // The newest version of each view an answer of this store has told, selected or not.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the store is a trigger only: versions of another store say nothing here
  const versions = useMemo(() => new Map<string, number>(), [store]);
  /** Whether an answer is no older than what is known of its view: the one check before a late answer reaches the panels or the snapshot (#4638). */
  const isNewestOf = useCallback((id: string, version: number) => {
    if (version < (versions.get(id) ?? version)) return false;
    versions.set(id, version);
    return true;
  }, [versions]);
  /** The same for an answer that has the view, so it also brings back one this window deleted. */
  const isNewest = useCallback(({ id, version }: { id: string; version: number }, askedAt?: number) => {
    if (!isNewestOf(id, version)) return false;
    tabWork?.viewRead(store, id, version, askedAt);
    return true;
  }, [isNewestOf, tabWork, store]);

  const sidebarPick = host.screenMode === 'main' && pick?.kind === 'arrival' && pick.menuId === menuId ? pick : undefined;
  const sidebarPickEnded = useSyncExternalStore(
    sidebarPick?.subscribe ?? NOOP_SUBSCRIBE,
    sidebarPick?.ended ?? TRUE_SNAPSHOT,
    TRUE_SNAPSHOT,
  );
  const [tick, setTick] = useState(0);
  const readSeq = useRef(0);
  const listWaiters = useRef(new Set<() => void>());
  const wakeListWaiters = useCallback(() => {
    const pending = [...listWaiters.current];
    listWaiters.current.clear();
    for (const wake of pending) wake();
  }, []);
  const listSync = useRef<{
    screen: object;
    status: 'idle' | 'loading' | 'ready' | 'unavailable';
    items: readonly SavedViewListItem[];
    seq: number;
    finished: { items: readonly SavedViewListItem[]; seq: number } | null;
  }>({
    screen, status: 'idle', items: NO_ITEMS, seq: 0, finished: null,
  });
  // Schedules a re-render when `listSync.current.status` transitions outside `setData` (e.g. a list read started by `listRevision` or `gen`, #4745).
  const [, setListSyncTick] = useState(0);
  const setListSync = useCallback((next: typeof listSync.current) => {
    const statusChanged = listSync.current.status !== next.status;
    listSync.current = next;
    if (statusChanged) setListSyncTick(n => n + 1);
  }, []);
  const refresh = useCallback(() => {
    if (live.current.listReading && listSync.current.screen === live.current.screen) {
      setListSync({ ...listSync.current, status: 'loading' });
    }
    setTick(n => n + 1);
  }, [setListSync]);
  const publishChange = useCallback(() => {
    if (isCurrentGeneration()) changes?.publish();
  }, [changes, isCurrentGeneration]);
  const hasTabs = app?.internal.mainTabs === true;
  // A same-user save receipt can ask current readers in a mainTabs host to refresh (#4746).
  // The readers own list admission and selection; no entry from the receipt is published here.
  const publishSaveChange = useCallback(() => {
    if (isCurrentGeneration() || (hasTabs && !records.ended)) changes?.publish();
  }, [changes, isCurrentGeneration, hasTabs, records]);
  const defaultRead = useRef<{ gen: object; tick: number; result: Promise<string | null> } | null>(null);
  const readDefault = useCallback(() => {
    if (!store) return Promise.resolve(null);
    if (!screenOwned) return store.getDefaultId({ userId, menuId });
    if (defaultRead.current?.gen !== gen || defaultRead.current.tick !== tick) {
      defaultRead.current = { gen, tick, result: store.getDefaultId({ userId, menuId }) };
    }
    return defaultRead.current.result;
  }, [store, userId, menuId, screenOwned, gen, tick]);
  // The view the last restore or save was accepted with: it is the selected view's snapshot until a newer list answer replaces it.
  const [fresh, setFresh] = useState<{ gen: object; entry: SavedViewEntry; seq: number } | null>(null);
  const freshRef = useRef<{ screen: object; entry: RestorableEntry; seq: number } | null>(null);
  /** `seq`: when the store was asked for `entry`, so a list asked for later outranks it (#4745). A write's own answer is the newest. */
  const recordFresh = useCallback((at: object, entry: SavedViewEntry, seq = ++readSeq.current) => {
    const restorable = entryOf(entry);
    if (restorable) freshRef.current = { screen: live.current.screen, entry: restorable, seq };
    setFresh({ gen: at, entry, seq });
  }, []);
  const [data, setData] = useState<{ gen: object; tick: number; seq: number; status: 'ready' | 'unavailable'; menuViews: readonly SavedViewListItem[]; conditionSets: readonly SavedViewListItem[]; defaultId: string | null } | null>(null);
  const loaded = enabled && data !== null && data.gen === gen ? data : null;
  const status = !enabled ? 'disabled' : loaded?.status ?? 'loading';
  const menuViews = loaded?.menuViews ?? NO_ITEMS;
  const conditionSets = loaded?.conditionSets ?? NO_ITEMS;
  const defaultId = loaded?.defaultId ?? null;

  const findItem = useCallback((id: string | null) => id === null ? null : [...menuViews, ...conditionSets].find(item => (item.denied ? item.id : item.view.id) === id) ?? null, [menuViews, conditionSets]);
  const find = useCallback((id: string | null) => entryOf(findItem(id)), [findItem]);
  const freshEntry = selectedId !== null && fresh?.gen === gen && fresh.entry.view.id === selectedId ? entryOf(fresh.entry) : null;
  const listReady = loaded?.status === 'ready';
  const selectedResolved = orderListAndRead(
    { ready: listReady, item: findItem(selectedId), seq: loaded?.seq ?? 0 },
    freshEntry && fresh ? { entry: freshEntry, seq: fresh.seq } : null,
  );
  const selected = selectedResolved.kind === 'entry' ? selectedResolved.entry : null;
  const applied = useMemo(() => ({ global: host.global, page: host.page }), [host.global, host.page]);
  const selectedMenuView = selected?.view.kind === 'menu-view' ? selected.view : undefined;
  // Panels of another menu schema are never handed to the screen, so they are not compared either (R2862C C8).
  const comparesPanels = selectedMenuView !== undefined && selectedMenuView.menuSchemaVersion === support?.menuSchemaVersion;
  const panelsDiffer = useMemo(() => panelRevision >= 0 && comparesPanels
    && panelSlots?.differs(PANELS_SLOT, savedPanelsSlot(selectedMenuView, host.global.scopeId)) === true, [panelSlots, panelRevision, comparesPanels, selectedMenuView, host.global.scopeId]);
  const tablesDiffer = useMemo(() => slotRevision >= 0 && selectedMenuView !== undefined && slots?.differs('tables', selectedMenuView.tables) === true,
    [slots, slotRevision, selectedMenuView]);
  // The screen rates each panel by what a view holds of it. A panel closed and added again just as it was is a new one that no view holds, though the view keeps the same.
  const unsavedPanels = enabled && (absent || holderAsks || panelsDiffer || !comparesPanels) ? panelsNow().unsaved : null;
  useLeaveGuard(!absent && unsavedPanels === 'costly', { staysInTab: panelSlots?.staysInTab(PANELS_SLOT) });
  // Judged without the panels first; with a view selected, changed panels alone also modify it.
  const conditionState = useMemo(() => support === undefined ? OFF_STATE : viewState({ applied: selected ? comparableApplied(selected.view, captureApplied(applied, support)) : captureApplied(applied, support), saved: selected ? savedStateOf(selected.view, support, anchor, host.global.scopeId, menu) : null, draftDirty: host.queryDraft.dirty, slotModified: tablesDiffer, setKeys: setPageKeysOf(menu) }), [support, applied, selected, anchor, host.global.scopeId, host.queryDraft.dirty, tablesDiffer, menu]);
  const state = useMemo(() => panelsDiffer && !conditionState.modified && support !== undefined ? { ...conditionState, modified: true, unsaved: true } : conditionState, [conditionState, panelsDiffer, support]);
  // Derived from the saved copy, so a selection recovered after a reload lists the same Context as right after the pick.
  const unsupported = useMemo(() => selected && support ? unsupportedOf(selected.view, support, anchor) : NO_UNSUPPORTED, [selected, support, anchor]);
  const scopeExcluded = useMemo(() => {
    if (!selected || !support || selected.view.savedScopeId === undefined) return null;
    return formatScopeLoss(selected.view.savedScopeId, scopeLossOf(selected.view, currentScope, menu, support));
  }, [selected, support, currentScope, menu]);
  const crossScopeSave = useMemo(() => crossScopeOf(selected?.view, currentScope, menu), [selected, currentScope, menu]);

  const replacesUnreadablePanels = useCallback(() => selectedMenuView?.panelsUnreadable === true
    && (panelSlots?.captureSlot<MenuViewPanels | null>(PANELS_SLOT, PANELS_SLOT).value ?? null) !== null, [selectedMenuView, panelSlots]);

  // Latest values for async callbacks. `intent` numbers the user's latest restore/pick/save: a result that arrives after a newer one, a changed address or generation, or the screen's unmount is dropped.
  const latest = { gen, screen, entryGen, arrival, enabled, paneId, currentScope, revision, sessionGen, status, support, readRecord, readOpenView, host, entryKey, materialize, explicitEntry, t, applied, selectedId, selected, find, listReading: enabled && readLists, sidebarPick };
  const live = useRef(latest);
  const awaitsReopening = useCallback((onlyId?: string) => {
    const { selectedId: id, selected: shown, support: declared, readRecord: earlier, readOpenView: taken } = live.current;
    if (onlyId !== undefined && onlyId !== id) return false;
    return earlier(id)?.takenBy.has(live.current.entryGen) === true && taken(id) === null && !(shown && declared && !isOpenable(shown.view, declared));
  }, []);
  const intent = useRef(0);
  const [localEntry] = useState(() => entry ?? createEntryRunner(ZERO_SNAPSHOT, LEGACY_ENTRY_POLICY));
  const selectionRunner = entry ?? localEntry;
  const entrySnapshot = useSyncExternalStore(selectionRunner.subscribe, selectionRunner.get);
  const selectionPhase = entrySnapshot.selection;
  const retry = entrySnapshot.retry;
  const sharedList = useRef<Promise<[readonly SavedViewListItem[], readonly SavedViewListItem[], string | null]> | null>(null);
  const listChanges = enabled && readLists ? changes : undefined;
  const listRevision = useSyncExternalStore(listChanges?.subscribe ?? NOOP_SUBSCRIBE, listChanges?.snapshot ?? ZERO_SNAPSHOT, ZERO_SNAPSHOT);
  useEffect(() => {
    if (!enabled || !readLists) {
      setListSync({ screen, status: 'idle', items: NO_ITEMS, seq: 0, finished: listSync.current.screen === screen ? listSync.current.finished : null });
      wakeListWaiters();
      return;
    }
    let cancelled = false;
    const seq = ++readSeq.current;
    const askedAt = tabWork?.readStarted(store);
    setListSync(listSync.current.screen === screen
      ? { ...listSync.current, status: 'loading' }
      : { screen, status: 'loading', items: NO_ITEMS, seq, finished: null });
    const result = Promise.all([store.list({ userId, menuId }), store.list({ userId, menuId: null }), readDefault()]);
    sharedList.current = result;
    result.then(([menuViews, conditionSets, resolvedDefaultId]) => {
      if (cancelled) return;
      for (const item of [...menuViews, ...conditionSets]) if (!item.denied && item.capabilities.canView) isNewest(item.view, askedAt);
      const freshNow = freshRef.current?.screen === screen ? freshRef.current : null;
      const notReadable = (id: string) =>
        !menuViews.some(item => entryOf(item)?.view.id === id) && !(freshNow && freshNow.entry.view.id === id && freshNow.seq > seq);
      const open = records.at(place);
      if (open?.running && open.running.revision !== revision && open.view.kind === 'menu-view' && open.scopeId === currentScope && notReadable(open.view.id)) {
        records.drop(place);
      }
      releasePanels(notReadable);
      const mv = menuViews.filter(item => item.denied || item.view.kind === 'menu-view');
      const cs = conditionSets.filter(item => item.denied || item.view.kind === 'condition-set');
      if (listSync.current.screen === screen) {
        const items = [...mv, ...cs];
        setListSync({ screen, status: 'ready', items, seq, finished: { items, seq } });
        wakeListWaiters();
      }
      setData({ gen, tick, seq, status: 'ready', menuViews: mv, conditionSets: cs, defaultId: resolvedDefaultId });
      // The accepted snapshot stays while it was asked for later, or while this list still holds an older copy of it.
      setFresh(prev => (prev && ((freshRef.current?.seq ?? 0) > seq || [...mv, ...cs].some(item => !item.denied && item.view.id === prev.entry.view.id && item.view.version < prev.entry.view.version)) ? prev : null));
    }).catch(() => {
      if (cancelled) return;
      if (listSync.current.screen === screen) {
        setListSync({ screen, status: 'unavailable', items: NO_ITEMS, seq, finished: listSync.current.finished });
        wakeListWaiters();
      }
      setData({ gen, tick, seq, status: 'unavailable', menuViews: NO_ITEMS, conditionSets: NO_ITEMS, defaultId: null });
    });
    return () => { cancelled = true; sharedList.current = null; };
  }, [enabled, readLists, screen, store, userId, menuId, gen, tick, readDefault, listRevision, releasePanels, isNewest, wakeListWaiters, setListSync, records, place, currentScope, revision, tabWork]);
  useLayoutEffect(() => {
    live.current = latest;
    if (listSync.current.screen !== screen) {
      setListSync({ screen, status: enabled && readLists ? 'loading' : 'idle', items: NO_ITEMS, seq: 0, finished: null });
      wakeListWaiters();
    }
    // A replacement adapter supplies a different revision counter.
    if (entry && app) entry.setRevisionReader(app.internal.currentRevision);
    entry?.send({ type: 'activate', key: entryKey, generation: gen });
  });
  const judgementState = useRef<SelectionState>({ entry: null, arrival: null, traversal: { kind: 'none' } });
  // Schedules a re-render whenever `judgementState.current`'s judged arrival changes on its own (#4745, #4868).
  const [, setJudgementTick] = useState(0);
  const confirmationRequest = selectionPhase.kind === 'held' && selectionPhase.stage === 'confirmation' ? selectionPhase.request : null;
  const released = useMainMetadata(main => confirmationRequest !== null && main?.leave.released(confirmationRequest)) === true;
  const isCurrentArrival = useMainMetadata(main => selectionPhase.kind === 'held' ? main?.isCurrentArrival : null);
  const alive = useRef(true);
  useLayoutEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      wakeListWaiters();
      selectionRunner.send({ type: 'suspend' });
    };
  }, [selectionRunner, wakeListWaiters]);
  const stale = (at: object) => !alive.current || live.current.gen !== at;
  const clearSelection = useCallback(() => {
    intent.current += 1;
    deliverSelection({ kind: 'clear' });
  }, [deliverSelection]);
  /** Takes the panels and open table edits as they are now; the answer says whether something there became work since, by a change or because its view changed or went, and would be lost (#4638, #4826). */
  const watchPanels = useCallback(() => {
    const at = panelsNow(), before = JSON.stringify(at.value);
    const openingAt = paneId === null
      ? records.openings.forScreen(place, { scopeId: live.current.currentScope, revision: live.current.sessionGen, viewId: live.current.selectedId })
      : null;
    const editsBefore = openingAt?.edits ?? null;
    return () => {
      const panels = panelsNow();
      if (panels.unsaved !== null && (at.unsaved === null || JSON.stringify(panels.value) !== before)) return true;
      if (paneId === null && openingAt !== null) {
        const now = records.openings.forScreen(place, { scopeId: live.current.currentScope, revision: live.current.sessionGen, viewId: live.current.selectedId });
        if (now !== null && openingKey(now) === openingKey(openingAt) && Object.entries(now.edits).some(([k, v]) => !editsBefore || !Object.hasOwn(editsBefore, k) || !jsonEqual(v, editsBefore[k]))) {
          return true;
        }
      }
      return false;
    };
  }, [panelsNow, paneId, records, place]);
  /**
   * The last renewal of this screen's session, and what was made on the panels it started again (#4733). The view hands its own out by itself only over
   * panels nobody made since, as a pick does, and that is judged once: afterwards only the user opens it. Another Scope or entry is not a renewal.
   */
  const renewal = useRef<{ entry: object; scope: string | null; revision: number; overtaken: (() => boolean) | null; stays: boolean | null }>(null);
  useEffect(() => {
    const last = renewal.current, sameScreen = last?.entry === entryGen && last.scope === currentScope;
    if (sameScreen && last.revision === revision) return;
    renewal.current = { entry: entryGen, scope: currentScope, revision, overtaken: sameScreen ? watchPanels() : null, stays: null };
  }, [entryGen, currentScope, revision, watchPanels]);
  const reopens = useCallback(() => {
    const { current } = renewal;
    if (!current?.overtaken) return true;
    current.stays ??= current.overtaken();
    return !current.stays;
  }, []);
  /**
   * Whether the open view's panels are missing from this main screen while it reads lists (#4745, #4868):
   * - `'awaiting'`: the view has not reached this screen yet (also when the page is away).
   * - `'kept'`: tab memory has the panels while the body is absent.
   * - `'away'`: the view has been judged or taken here, and the page body is away or the slot was vacated.
   * - `'no'`: panels are present, not expected, or the page is mounted with no panel slot.
   */
  const panelsMissing = useCallback((
    at: Pick<typeof latest, 'listReading' | 'paneId' | 'screen' | 'arrival' | 'currentScope' | 'status' | 'selectedId' | 'selected' | 'support' | 'readRecord' | 'host' | 'sidebarPick'>,
    sync: typeof listSync.current,
    entryState: ReturnType<EntryRunner['get']>,
  ): 'no' | 'awaiting' | 'kept' | 'away' => {
    if (keptPanels()) return 'kept';
    if (!at.listReading || at.paneId !== null || !panelSlots) return 'no';
    const hasSlot = panelSlots.has(PANELS_SLOT, PANELS_SLOT);
    const slot = panelSlots.captureSlot(PANELS_SLOT, PANELS_SLOT);
    if (hasSlot && (slot.heldBy !== null || panelSlots.unsaved(PANELS_SLOT) !== null)) return 'no';
    // A registration without a `lifetime` cannot say what holds its panels, so having some is all there is to go by.
    if (hasSlot && slot.lifetime === undefined && slot.value !== null) return 'no';
    const away = isPageAway(entryState.content, at.currentScope, at.host.scope.status)
      || (at.host.route?.menu.requiresScope === true && at.currentScope === null)
      || slot.vacated;
    if (!hasSlot && !away) return 'no';
    const pickAsking = isPickAsking(at.sidebarPick, at.sidebarPick?.ended() ?? true, entryState.selection);
    if (pickAsking && !isScopeFailed(at.host.scope)) return 'awaiting';
    if (at.selectedId === null) return 'no';
    const listStatus = sync.screen === at.screen ? sync.status : at.status;
    if (selectedViewGone(at.status === 'ready' ? 'ready' : 'unavailable', { id: at.selectedId, view: at.selected?.view ?? null }) && listStatus === 'ready') return 'no';
    const record = at.readRecord(at.selectedId);
    if (openViewPanelsOf(at.selectedId, at.selected, record) === 'without') return 'no';
    if (at.selected && at.support && !isOpenable(at.selected.view, at.support)) return 'no';
    const awaiting = judgementState.current.arrival !== at.arrival && !record?.takenBy.has(at.arrival);
    if (awaiting && !(isAsking(at.sidebarPick, at.sidebarPick?.ended() ?? true, entryState.selection) && isScopeFailed(at.host.scope) && listStatus === 'ready')) {
      return 'awaiting';
    }
    return away ? 'away' : 'no';
  }, [panelSlots, keptPanels]);
  const missingBlockOf = useCallback((
    at: Pick<typeof latest, 'listReading' | 'paneId' | 'screen' | 'arrival' | 'currentScope' | 'status' | 'selectedId' | 'selected' | 'support' | 'readRecord' | 'host' | 'sidebarPick'>,
    sync: typeof listSync.current,
    entryState: ReturnType<EntryRunner['get']>,
  ): Text | null => {
    const missing = panelsMissing(at, sync, entryState);
    if (missing !== 'awaiting') return null;
    if (isAsking(at.sidebarPick, at.sidebarPick?.ended() ?? true, entryState.selection) && !isScopeFailed(at.host.scope)) return REOPENING_LOADING;
    const listStatus = sync.screen === at.screen ? sync.status : at.status;
    return listStatus === 'unavailable' ? REOPENING_FAILED : REOPENING_LOADING;
  }, [panelsMissing]);
  const readSaveBlocks = useCallback(() => {
    const base = readSlotSaveBlocks();
    const missing = missingBlockOf(live.current, listSync.current, selectionRunner.get());
    return missing === null ? base : base.length === 0 ? [missing] : [...base, missing];
  }, [readSlotSaveBlocks, missingBlockOf, selectionRunner]);
  const slotSaveBlocks = readSlotSaveBlocks();
  const missingBlock = missingBlockOf(latest, listSync.current, entrySnapshot);
  const saveBlocked = useMemo(
    () => missingBlock === null ? slotSaveBlocks : slotSaveBlocks.length === 0 ? [missingBlock] : [...slotSaveBlocks, missingBlock],
    [slotSaveBlocks, missingBlock],
  );

  useEffect(() => {
    // Guard replay can report its write before the matching address and leave state have reached this reader.
    if (selectionPhase.kind !== 'held') return;
    const observed: SelectionKey = {
      generation: gen, intent: intent.current, address: host.pathname + buildQuery(host.global, host.page, host.extras), revision: null,
    };
    // If this committed render already carries the exact arrival address, confirm it even when a child effect normalized the address in the same commit.
    const arrived = selectionPhase.stage === 'arrival' && sameSelectionKey(selectionPhase.work.arrival, observed);
    if (!arrived && isCurrentArrival?.() === false) return;
    selectionRunner.send({
      type: 'selection-observed', releasedRequest: released ? confirmationRequest : null,
      arrival: observed,
    });
  }, [selectionRunner, selectionPhase, confirmationRequest, released, isCurrentArrival, gen, host.pathname, host.global, host.page, host.extras]);

  const currentRevision = app?.internal.currentRevision;
  const apply = useCallback(async (id: string, source: 'selected' | 'default', fromSidebar?: MyMenuPick): Promise<SelectOutcome> => {
    if (!enabled || !support || blocked || stale(gen)) return { ok: false, reason: 'unavailable' };
    const at = gen;
    const mine = ++intent.current;
    const decision = live.current.entryKey;
    const ownsDecision = entry !== undefined && decision !== null && entry.claim(decision, at, mine);
    selectionRunner.startSelection(guard);
    const restoreKey: SelectionKey = {
      generation: at, intent: mine, address: fromSidebar ? null : live.current.host.appliedUrl, revision: screenOwned ? revision : null,
    };
    const currentKey = (action: number): SelectionKey | null => {
      if (!alive.current || (fromSidebar && !fromSidebar.isCurrent())) return null;
      return {
        generation: live.current.gen, intent: action, address: fromSidebar ? null : live.current.host.appliedUrl,
        revision: screenOwned ? currentRevision?.() ?? null : null,
      };
    };
    // The question was asked, or not needed, for the panels at the press. Work made while the view is on its way is a change of the screen like a new address.
    const overtaken = watchPanels();
    const restoresEntry = () => ownsDecision && entry.owns(decision, mine);
    const stillCurrent = () => {
      if (ownsDecision && source === 'default') return restoresEntry();
      return sameSelectionKey(restoreKey, currentKey(intent.current)) && (!ownsDecision || restoresEntry()) && !overtaken();
    };
    const settle = () => {
      if (ownsDecision) entry.send({ type: 'write', key: decision, intent: mine, outcome: 'none' });
    };
    const unchanged = () => {
      if (!ownsDecision) return;
      if (source === 'default') settle();
      else entry.send({ type: 'restore-released', key: decision, intent: mine });
    };
    // Always asks the store: a restore is judged on the view's current capabilities, never on an earlier list answer or the cached copy.
    let found: SavedViewListItem | null, askedAt = ++readSeq.current;
    let workRead = tabWork?.readStarted(store);
    try {
      const older = (item: SavedViewListItem | null) => item !== null && !item.denied && item.capabilities.canView && !isNewest(item.view, workRead);
      found = await store.get(id);
      // Read before a write or a delete that has landed since: its panels are no longer the view's (#4638). One more read, and what is still older is not available now.
      if (older(found) && stillCurrent()) {
        askedAt = ++readSeq.current;
        workRead = tabWork?.readStarted(store);
        found = await store.get(id);
        if (older(found)) found = null;
      }
    } catch { found = null; }
    if (!stillCurrent()) {
      // A pick superseded by a selection-only action can still leave this entry bare.
      if (source === 'selected' && sameSelectionKey(restoreKey, currentKey(mine)) && restoresEntry()) unchanged();
      // Only a default that nobody replaced (no newer intent) and that is still on screen is retried; the restore rule refuses it if the address now carries explicit Context.
      // The screen that asked is gone once another tab, menu or path is shown, and its answer says nothing about that one (#4725).
      if (source === 'default' && alive.current && intent.current === mine && live.current.entryGen === entryGen) {
        selectionRunner.send({
          type: 'default-overtaken', entry: entryGen,
          rearm: () => {
            if (judgementState.current.entry !== null) {
              judgementState.current = { ...judgementState.current, entry: null };
              setJudgementTick(n => n + 1);
            }
          },
        });
      }
      return { ok: false, reason: source === 'selected' ? 'cancelled' : 'unavailable' };
    }
    // A default never replaces what the user has already made on the screen it arrives at.
    if (source === 'default' && panelsNow().unsaved !== null) { settle(); return { ok: false, reason: 'cancelled' }; }
    const fail = (reason: Exclude<SelectOutcome, { ok: true }>['reason']): SelectOutcome => { clearSelection(); unchanged(); return { ok: false, reason }; };
    if (!found) return fail('unavailable');
    if (found.denied || !found.capabilities.canView) return fail('denied');
    const view = found.view;
    if (view.kind === 'custom-group') return fail('wrong-menu');
    // A relative period needs the server anchor; without one it is not restorable (absolute views still are).
    if (view.context.relativePeriod && anchor === null) return fail('unavailable');
    const current = live.current.host;
    const result = restoreSavedView({ view: found.view, support, current, extras: current.extras, pathname: current.pathname, anchor, source, explicitEntry: live.current.explicitEntry, menu: current.route?.menu ?? null });
    if (!result.ok) return fail(result.reason);
    // A list started after this by-ID read that has since ended with the view no longer given wins: hand nothing out (#4745).
    const sync = listSync.current;
    const finished = sync.screen === live.current.screen ? sync.finished : null;
    const listItem = finished ? finished.items.find(row => (row.denied ? row.id : row.view.id) === id) ?? null : null;
    const listVerdict = orderListAndRead({ ready: finished !== null, item: listItem, seq: finished?.seq ?? 0 }, { entry: found as RestorableEntry, seq: askedAt });
    if (listVerdict.kind === 'denied') return fail('denied');
    if (listVerdict.kind === 'missing') return fail('unavailable');
    if (!result.applied) { unchanged(); return { ok: true, unsupported: NO_UNSUPPORTED, excludedByScope: NO_KEYS }; }
    // One write: a default replaces the bare entry so Back leaves the app; a picked view is a normal push.
    // The address omits hidden page keys (ADR-0105), so "already here" also compares the full applied state.
    // With no hidden pair the address is the whole state; with some, only the full rebuilt query can equal the target.
    const sameAddress = (current.appliedUrl === current.url && result.href === current.url) || result.href === current.pathname + buildQuery(current.global, current.page, current.extras);
    const openedDetail: SavedViewOpenDetail | null = source === 'selected'
      ? { before: { global: current.global, page: current.page }, after: { global: result.next.global, page: result.next.page } }
      : null;
    const applySlots = () => deliverSelection({ kind: 'apply', view, source, scopeId: current.global.scopeId });
    const confirmSelection = () => {
      if (paneId === null) {
        if (view.kind === 'menu-view') {
          records.openings.open(place, { tab: tab.recordId, viewId: view.id, scopeId: current.global.scopeId, revision: sessionGen, sourceVersion: view.version, source: view.tables });
        } else {
          records.openings.drop(place);
        }
      }
      recordFresh(at, found, askedAt);
      deliverSelection({ kind: 'select', id });
      fromSidebar?.accept?.();
      if (openedDetail) viewOpened?.publishAccepted(openedDetail);
    };
    if (sameAddress) applySlots();
    if (!sameAddress && ownsDecision && source === 'default') {
      const writer = live.current.materialize;
      if (!writer || !entry.send({ type: 'view-ready', key: decision, intent: mine, href: result.href }, undefined, { materialize: writer, deliver: applySlots })) return fail('unavailable');
    } else if (!sameAddress) {
      const outcome = selectionRunner.navigateSelection({
        guard, isCurrent: stillCurrent,
        navigate: run => current.navigate(result.href, { replace: source === 'default', run }),
        work: {
          arrival: { generation: at, intent: mine, address: arrivalHref(result.next, current), revision: null },
          entry: ownsDecision ? { key: decision, intent: mine } : null,
          fromPick: fromSidebar?.kind === 'arrival',
          write: () => {
            applySlots();
            if (ownsDecision) entry.send({ type: 'write', key: decision, intent: mine, outcome: 'view' });
          },
          select: confirmSelection,
        },
      });
      if (outcome === 'held') return { ok: false, reason: 'held' };
      if (outcome === 'refused') return fail('unavailable');
    }
    confirmSelection();
    if (sameAddress) { if (fromSidebar && ownsDecision) settle(); else unchanged(); }
    return { ok: true, unsupported: result.unsupported, excludedByScope: result.excludedByScope };
  }, [enabled, support, blocked, gen, entryGen, store, anchor, clearSelection, deliverSelection, guard, screenOwned, currentRevision, revision, sessionGen, entry, selectionRunner, panelsNow, watchPanels, isNewest, recordFresh, paneId, records, place, tab.recordId, tabWork, viewOpened]);
  useEffect(() => {
    if (!enabled || blocked || host.scope.status === 'validating' || (host.scope.scopeId !== null && host.scope.status !== 'valid')) return;
    const id = sidebarPick?.take();
    if (id != null) {
      const currentPick = sidebarPick;
      void apply(id, 'selected', currentPick).then(outcome => {
        currentPick?.end();
        currentPick?.onOutcome?.(outcome);
      });
    }
  }, [enabled, blocked, host.scope.status, host.scope.scopeId, sidebarPick, apply]);
  useEffect(() => {
    if (!entry || !entryKey) return;
    const shared = sharedList.current;
    const io: EntryIO = {
      toast: () => {
        const latest = live.current;
        latest.host.toast(latest.t(latest.host.defaultRangeTo === null ? 'defaultViewTimeoutWithoutPeriod' : 'defaultViewTimeoutWithPeriod'), { tone: 'warning' });
      },
      readDefault: (source, answer) => {
        // Lookup or list failure falls back to the ordinary period. A shared id waits for the render that shows its list: sent below.
        if (source === 'shared' && shared) void shared.then(([, , id]) => { if (id === null) answer(null); }, () => answer(null));
        else void readDefault().then(answer, () => answer(null));
      },
      readView: (_key, id) => { void apply(id, 'default'); },
    };
    let readiness: 'waiting' | 'unavailable' | 'shared' | 'read';
    if (enabled) readiness = shared ? 'shared' : 'read';
    else if (entry.get().content === 'loading' || resolveSavedViewSupport(menu, registry) !== undefined) readiness = 'waiting';
    else readiness = 'unavailable';
    entry.send({ type: 'prepare', key: entryKey, generation: gen, read: shared ?? readDefault, support: readiness }, io);
    if (shared && loaded?.tick === tick && loaded.defaultId !== null) entry.send({ type: 'default-id', key: entryKey, read: shared, id: loaded.defaultId }, io);
  }, [entry, entryKey, entrySnapshot, enabled, gen, registry, menu, apply, readLists, readDefault, loaded, tick]);

  // Only accepted Back/Forward can keep a modified selection within the same Scope and drill path (06 §21.3, ADR-0115).
  const traversal = useMainMetadata(main => policy !== null && host.screenMode === 'main' ? main?.traversal : null) ?? null;
  const resumed = useMainMetadata(main => policy !== null && host.screenMode === 'main' && main?.resumed) === true;
  const picked = useMainMetadata(main => policy !== null && host.screenMode === 'main' && main?.picked) === true;
  const drillPath = useMemo(() => drillPathKeys(menu), [menu]);
  const comparisonSupport = enabled && !blocked ? support : undefined;
  const list = loaded?.status === 'ready' ? 'ready' : 'unavailable';
  const asking = isAsking(sidebarPick, sidebarPickEnded, selectionPhase);
  const sidebar = asking ? 'arrival' : 'none';
  const defaultOnEntry = explicitEntry ? null : defaultId;
  const knownRecord = readRecord(selectedId);
  const olderListPending = selected !== null && knownRecord !== null && selected.view.version < knownRecord.version
    && listSync.current.status === 'loading';
  useEffect(() => {
    if (absent || olderListPending) return;
    const prevJudgement = judgementState.current;
    const judgement = judgeSelection({ id: selectedId, view: selected?.view ?? null, binding: selection }, applied, comparisonSupport, {
      state: prevJudgement, entry: entryGen, arrival, scope: currentScope, traversal, resumed, list, sidebar, picked, drillPath, anchor, menu,
    });
    judgementState.current = judgement.state;
    if (prevJudgement.entry !== judgement.state.entry || prevJudgement.arrival !== judgement.state.arrival) {
      setJudgementTick(n => n + 1);
    }
    if (judgement.kind === 'clear') clearSelection();
    if (judgement.kind === 'keep') {
      // A clear or a pick can come before this effect of the render it was made on, and what it wrote stands. Every keep writes, since the storage can have refused before.
      if (selection.earlier && key !== null) keepSelection(latestSelection(key, selectedId));
      // Without its record the screen has not taken the selected view: one that was updated to this menu's schema since, or a condition set, which has nothing to hand to the screen.
      const open = records.at(place);
      // A condition set keeps its record and running overwrite across a Scope change (21-03).
      const taken = selected?.view.kind === 'condition-set'
        ? open?.takenBy.has(entryGen) === true && open.revision === revision
        : open?.takenBy.has(arrival) === true;
      const untaken = selected && comparisonSupport && sidebar === 'none' && !taken && isOpenable(selected.view, comparisonSupport)
        ? selected.view : null;
      const view = taken ? null : judgement.delivery === 'restore' ? judgement.view : untaken;
      if (view?.kind === 'condition-set') {
        if (paneId === null) records.openings.drop(place);
        resume(view, currentScope);
      } else if (view && reopens()) {
        if (paneId === null) {
          records.openings.reenter(place, { tab: tab.recordId, viewId: view.id, scopeId: currentScope, revision: sessionGen, sourceVersion: view.version, source: view.tables });
        }
        deliverSelection({ kind: 'restore', view, scopeId: currentScope });
      } else if (
        paneId === null
        && opening?.ended
        && list === 'ready'
        && selected?.view.kind === 'menu-view'
        && selected.view.id === opening.viewId
        && comparisonSupport
        && sidebar === 'none'
        && isOpenable(selected.view, comparisonSupport)
        && reopens()
      ) {
        records.openings.reenter(place, { tab: tab.recordId, viewId: selected.view.id, scopeId: currentScope, revision: sessionGen, sourceVersion: selected.view.version, source: selected.view.tables });
      }
    }
    if (judgement.kind !== 'wait' && judgement.delivery === 'consider-default' && defaultOnEntry !== null) {
      selectionRunner.send({ type: 'listed-default', id: defaultOnEntry }, { readView: (_key, id) => { void apply(id, 'default'); } });
    }
  }, [comparisonSupport, list, entryGen, arrival, retry, selectionRunner, selection, selected, selectedId, applied, anchor, apply, clearSelection, deliverSelection, keepSelection, resume, records, place, paneId, tab.recordId, opening, reopens, currentScope, revision, sessionGen, sidebar, picked, drillPath, traversal, resumed, defaultOnEntry, key, absent, olderListPending, menu]);

  const select = useCallback<SavedViews['select']>((id, options) => {
    if (options?.via !== 'my-menus') return apply(id, 'selected');
    if (pick?.kind !== 'current' || pick.viewId !== id || !pick.isCurrent()) return Promise.resolve({ ok: false, reason: 'cancelled' });
    return apply(id, 'selected', pick);
  }, [apply, pick]);
  // A written view that is still the selected one is the new snapshot, unless a newer version is known; picks and the selection stay untouched. `sentAt`: the version the write went over.
  const viewWritten = useCallback((entry: SavedViewEntry, at: object, sentAt: number) => {
    const open = records.at(place);
    if (open && entry.view.kind !== 'custom-group') {
      const beforeVersion = open.version;
      records.wrote(open, entry.view, sentAt);
      if (paneId === null && open.version !== beforeVersion && open.view.kind === 'menu-view') {
        const current = records.openings.forScreen(place, { scopeId: live.current.currentScope, revision: live.current.sessionGen, viewId: open.view.id });
        if (current) records.openings.updateSource(place, current, open.view.tables, { version: open.view.version });
      }
    }
    if (isNewest(entry.view) && live.current.selectedId === entry.view.id) recordFresh(at, entry);
    refresh();
  }, [records, place, paneId, refresh, isNewest, recordFresh]);
  /** Rule 1: newest readable copy of `id` (list vs `fresh`), store high-water version, and any read-boundary refusal. */
  const knownView = useCallback((id: string) => {
    const sync = listSync.current;
    const sameScreen = sync.screen === live.current.screen;
    // What the last finished list said holds until the next one has ended.
    const ready = sameScreen && (sync.status === 'ready' || (sync.status === 'loading' && sync.items !== NO_ITEMS));
    const listItem = ready ? sync.items.find(row => (row.denied ? row.id : row.view.id) === id) ?? null : null;
    const freshNow = freshRef.current?.screen === live.current.screen && freshRef.current.entry.view.id === id ? freshRef.current : null;
    const resolved = orderListAndRead({ ready, item: listItem, seq: sync.seq }, freshNow);
    const entry = resolved.kind === 'entry' ? resolved.entry : null;
    const highest = versions.get(id) ?? 0;
    let refusal: Extract<SaveResult, { ok: false }> | null = null;
    if (highest === Infinity || resolved.kind === 'missing') refusal = OFF;
    else if (resolved.kind === 'denied' || (entry && !entry.capabilities.canEdit)) refusal = FORBIDDEN;
    else if (workAt && tabWork?.asksFor(id) && !tabWork.isDeleted(id)) refusal = LIST_UNREAD;
    else if (entry && live.current.support && !isOpenable(entry.view, live.current.support)) refusal = STALE_SCHEMA;
    return { status: sameScreen ? sync.status : 'idle', entry, highest, refusal };
  }, [versions, workAt, tabWork]);
  const startSave = useCallback((): SaveStart => {
    if (!enabled || !support) return NO_START;
    const { applied, selectedId: openId, selected: shown, readRecord: recordOf, host: { appliedUrl, scope, route: saveRoute } } = live.current;
    const { scopeId } = applied.global;
    const workPlace = paneId === null && saveRoute ? { tab: tab.tab, place: tab.place, screen: screenName(saveRoute.menu.id, saveRoute.params), scopeId } : null;
    const panelCapture = panelSlots?.captureSlot<MenuViewPanels | null>(PANELS_SLOT, PANELS_SLOT);
    const readHandover = handover.current;
    const readDuring = {
      token: readHandover?.token ?? null,
      pending: readHandover?.entry === entryGen && readHandover.pending === true,
    };
    const read = { selected: shown, captured: captureApplied(applied, support), tables: slots?.capture<TableViewState>('tables'), panels: panelCapture?.value };
    // The screen and the list keep the values just read, and the host gets its own copy of what it shows: the writes and a retry use only this one.
    const { selected, captured, tables, panels } = structuredClone(read);
    const openingAtStart = paneId === null ? records.openings.forScreen(place, { scopeId, revision: sessionGen, viewId: openId }) : null;
    const openAtStart = openingAtStart && !openingAtStart.ended ? openingAtStart : null;
    const given = structuredClone({ view: selected, context: captured.context });
    // Panels are not ready while a confirmed pick waits for its address, and while the page that holds them is not mounted: a save would mix two screens or store none.
    const entryStateAtStart = selectionRunner.get();
    const { selection, content } = entryStateAtStart;
    const pageAway = isPageAway(content, scopeId, scope.status);
    const nothingToRead = paneId === null && panelCapture !== undefined && panels === undefined;
    const viewPanelsAway = nothingToRead && pageAway && openViewPanelsOf(openId, shown, null) === 'with';
    const unready = (selection.kind === 'held' && selection.stage === 'arrival') || panelCapture?.vacated === true || viewPanelsAway;
    const left = () => !alive.current || live.current.screen !== screen;
    const slotBlocked = readSlotSaveBlocks().length > 0;
    const missingAtStart = panelsMissing(live.current, listSync.current, entryStateAtStart);
    let refused: SaveStart['refused'] = null;
    if (slotBlocked || missingAtStart === 'awaiting') refused = SAVE_BLOCKED;
    else if (unready || missingAtStart === 'away' || left()) refused = OFF;
    const menuViewBlocked = missingAtStart === 'kept' ? SAVE_UNAVAILABLE : undefined;
    // A slot's own block comes first for every write; `panelsMissing` applies to new menu views only, leaving overwrite to answer `not-reopened` (#4745).
    const overwriteRefused: SaveStart['refused'] = slotBlocked ? SAVE_BLOCKED : unready || left() ? OFF : null;

    const openedAt = opens.current;
    const changed = watchPanels();
    const firstSave = createFirstSave();
    const holder = () => panelsNow().heldBy;
    /** Whether the menu view this start saved still holds the panels. Null until one is saved with a receipt. */
    let holds: (() => boolean) | null = null;
    let action = intent.current;
    // A write drops the pick that was looking up at the start, not a newer one. The saved view may take the selection only while the screen has not moved since the start.
    const begin = () => {
      if (intent.current === action) action = ++intent.current;
      const mine = action;
      return { at: live.current.gen, unmoved: () => intent.current === mine && opens.current === openedAt && live.current.host.appliedUrl === appliedUrl && (panelCapture?.isCurrent() ?? true) };
    };
    // The stored copy the overwrite goes over: the one this screen took, or a newer openable copy once confirmed (#4725, #4745).
    const open = live.current.readOpenView(shown?.view.id ?? null);
    const base = open ? { version: open.version, view: structuredClone(open.view), onlyVersion: open.onlyVersion } : null;
    const notReopened = awaitsReopening();
    const unreadable = (view: RestorableEntry['view']) => view.kind === 'menu-view' && view.panelsUnreadable === true;
    const buildOverwrite = (view: RestorableEntry['view']): { patch: ReturnType<typeof overwritePatch>; outgoing: OutgoingPanels } => {
      const patch = overwritePatch({ view, applied: captured, support, anchor, scopeId, menu: live.current.host.route?.menu ?? null, tables });
      if (view.kind !== 'menu-view') return { patch, outgoing: { source: 'none' } };
      if (panels !== undefined && panelCapture) {
        // Unreadable panels open as `null`: unchanged ones are left out, so the store keeps what it holds (#4493).
        if (unreadable(view) && panels === null) return { patch, outgoing: { source: 'none' } };
        return { patch, outgoing: { source: 'screen', graph: panels, read: panelCapture } };
      }
      // With no screen panels to capture the stored panels stay, except held sets saved in another Scope: they are saved as following here (#2862 R2862C C2).
      const inScope = !view.panelsUnreadable ? panelsInScope(view, scopeId) : null;
      if (inScope?.keys.length) return { patch, outgoing: { source: 'stored', graph: inScope.panels } };
      return { patch, outgoing: { source: 'none' } };
    };
    const currentHandover = () => (handover.current?.entry === entryGen ? handover.current : null);
    const diffAgainst = (view: RestorableEntry['view'], patch: ReturnType<typeof overwritePatch>, outgoing: OutgoingPanels, changed: boolean): OverwriteNewerCopy => {
      const conditions = !jsonEqual(patch.context, view.context);
      const page = view.kind === 'menu-view' && !jsonEqual(pagePairs(view.page), pagePairs(patch.page ?? []));
      // Only what the stored copy has can be replaced: a table that this screen alone shows is added.
      const tablesChanged = view.kind === 'menu-view' && Object.entries(view.tables ?? {}).some(([key, stored]) => !jsonEqual(stored, patch.tables?.[key]));
      const changedPanels: PanelInstance[] = [];
      const removedPanels: PanelInstance[] = [];
      let panelOrder = false;
      if (view.kind === 'menu-view' && !view.panelsUnreadable && outgoing.source !== 'none') {
        const stored = view.panels?.instances ?? [];
        const written = outgoing.graph?.instances ?? [];
        for (const inst of stored) {
          const next = written.find(candidate => candidate.id === inst.id);
          if (!next) removedPanels.push(inst);
          else if (!jsonEqual(inst, next)) changedPanels.push(inst);
        }
        const keptIds = stored.filter(inst => written.some(w => w.id === inst.id)).map(inst => inst.id);
        const writtenKeptIds = written.filter(w => stored.some(inst => inst.id === w.id)).map(w => w.id);
        panelOrder = keptIds.length > 1 && !jsonEqual(keptIds, writtenKeptIds);
      }
      return { changed, name: view.name, version: view.version, conditions, page, tables: tablesChanged, changedPanels, removedPanels, panelOrder };
    };
    const refusedOverwrite = (why: Extract<SaveResult, { ok: false }>): Overwrite => ({
      refused: why, waiting: null, loss: null, save: async () => why,
    });
    const waitForList = (allowReread: boolean): Promise<Overwrite> => new Promise<Overwrite>(resolve => {
      if (left() || !live.current.listReading || listSync.current.screen !== screen || listSync.current.status !== 'loading') {
        resolve(evaluateOverwrite(allowReread));
        return;
      }
      listWaiters.current.add(() => resolve(evaluateOverwrite(allowReread)));
    });
    const evaluateOverwrite = (allowReread: boolean): Overwrite => {
      if (overwriteRefused || left()) return refusedOverwrite(overwriteRefused ?? OFF);
      if (!open || !base) return refusedOverwrite(selected && !isOpenable(selected.view, support) ? STALE_SCHEMA : notReopened ? NOT_REOPENED : OFF);
      if (open.running) return refusedOverwrite(SAVING);

      const id = open.view.id;
      const known = knownView(id);
      if (known.refusal) return refusedOverwrite(known.refusal);

      const needed = Math.max(open.version, open.refusedVersion !== null ? open.refusedVersion + 1 : 0, known.highest);
      const newestView = known.entry && known.entry.view.version >= open.version ? known.entry.view : (!open.onlyVersion ? open.view : null);
      const newestVersion = newestView?.version ?? 0;
      if ((needed > open.version || (open.version > base.version && open.onlyVersion)) && (newestVersion < needed || known.status === 'loading')) {
        if (!live.current.listReading || known.status === 'idle') return refusedOverwrite(LIST_UNREAD);
        if (known.status === 'loading') return { refused: null, waiting: waitForList(allowReread), loss: null, save: async () => LIST_UNREAD };
        if (allowReread) { refresh(); return { refused: null, waiting: waitForList(false), loss: null, save: async () => LIST_UNREAD }; }
        return refusedOverwrite(LIST_UNREAD);
      }

      const isNewer = newestVersion > open.version || (open.version > base.version && (base.onlyVersion || open.onlyVersion || !sameContent(base.view, open.view)));
      const held = isNewer && newestView
        ? { view: structuredClone(newestView), version: newestView.version }
        : { view: structuredClone(open.view), version: open.version };
      const { patch, outgoing } = buildOverwrite(held.view);
      const asks = isNewer || (outgoing.source === 'screen' && (readDuring.pending || currentHandover()?.pending === true));
      const consent = Object.freeze({ viewId: held.view.id, version: held.version, handover: handover.current?.token ?? null });
      const crossScope = crossScopeOf(held.view, scopeId, live.current.host.route?.menu ?? null);
      const unreadablePanels = unreadable(held.view) && (panels ?? null) !== null;
      const newerCopy = asks ? diffAgainst(held.view, patch, outgoing, isNewer) : null;
      const loss: OverwriteLoss | null = crossScope || unreadablePanels || newerCopy ? { crossScope, unreadablePanels, newerCopy } : null;

      let used = false;
      const save = async (options?: { confirmedVersion?: number }): Promise<SaveResult> => {
        if (used) return OFF;
        if (overwriteRefused || left()) return overwriteRefused ?? OFF;
        if (open.running) return SAVING;
        if (asks && options?.confirmedVersion !== consent.version) return { ok: false, reason: 'conflict' };

        const now = knownView(id);
        if (now.refusal) return now.refusal;
        if (Math.max(open.version, open.refusedVersion !== null ? open.refusedVersion + 1 : 0, now.highest) > consent.version) {
          return live.current.listReading ? NEWER_COPY : LIST_UNREAD;
        }
        if (outgoing.source === 'screen' && (asks || currentHandover()?.pending === true) && (handover.current?.token ?? null) !== consent.handover) return NEWER_COPY;

        used = true;
        const receipt = receiptOf(outgoing);
        const { view } = held;
        const { at, unmoved } = begin();
        // What the store then holds; unreadable panels that stay are not known here.
        const panelsForRecord = outgoing.source === 'none'
          ? (view.kind !== 'menu-view' ? null : unreadable(view) ? undefined : view.panels ?? null)
          : outgoing.graph;
        const work = workPlace && tabWork ? tabWork.capture(workPlace) : null;
        const running = records.run(open, panelsForRecord, revision, panelCapture?.lifetime);
        const updatePatch = outgoing.source === 'none' ? patch : { ...patch, panels: outgoing.graph };
        let result: Result<SavedViewEntry>;
        try { result = await store.update(view.id, updatePatch, { expectedVersion: consent.version }); } catch { result = OFF; }
        // First of all, since what follows calls the host, which can throw.
        const ownsReceipt = currentRevision?.() === revision || records.at(place) === open;
        const savedView = result.ok && ownsReceipt && result.value.view.kind !== 'custom-group' ? result.value.view : null;
        records.finish(open, running, savedView);
        if (paneId === null && openAtStart && savedView?.kind === 'menu-view' && !records.ended) {
          records.openings.updateSource(place, openAtStart, savedView.tables, { version: savedView.version, sent: tables ?? {} });
        }
        if (result.ok) {
          if (receipt && consent.handover !== null) settleHandover(entryGen, consent.handover);
          publishSaveChange();
        }
        if (!result.ok && result.reason === 'conflict') {
          // Keep the version the store refused (never raises open.version); cleared when open.version changes (#4745).
          if (open.version <= consent.version) open.refusedVersion = Math.max(open.refusedVersion ?? 0, consent.version);
        }
        if (result.ok && receipt && !records.ended && ownsReceipt && (work?.live() ?? true)) {
          const shownNow = !left();
          const newestVersion = shownNow
            ? isNewest(result.value.view)
            : result.value.view.version >= (versions.get(result.value.view.id) ?? result.value.view.version);
          if (newestVersion && (!shownNow || opens.current === openedAt || holder() === view.id)) {
            const selectedForTab = shownNow
              ? live.current.selectedId === view.id
              : key === null || readSelected(key, paneId, userId, menuId, live.current.host.registry, takesEarlier).id === view.id;
            const delivered = deliverPanels(receipt, {
              viewId: selectedForTab ? view.id : null,
              opens: false,
            }, {
              slots: panelSlots,
              work: work?.send ?? null,
              unmovedHost: () => shownNow && ((!stale(at) && unmoved()) || holder() === view.id),
            });
            if (delivered) {
              const by = holder();
              holds = () => holder() === by;
            } else {
              holds = () => false;
            }
          } else {
            holds = () => false;
          }
        }
        if (stale(at)) return result;
        if (result.ok) {
          if (ownsReceipt) viewWritten(result.value, at, consent.version);
        // Both a conflict and a lost answer reread the list (06 §21.2, #4745): the selection and the applied conditions stay.
        } else if (result.reason === 'conflict' || result.reason === 'unavailable') refresh();
        return result;
      };
      return { refused: null, waiting: null, loss, save };
    };
    return {
      refused, ...(menuViewBlocked ? { menuViewBlocked } : {}), ...given,
      overwrite: () => evaluateOverwrite(true),
      isSelected: () => selected !== null && live.current.selectedId === selected.view.id,
      overtaken: () => changed() || (holds?.() === false && (panelSlots?.unsaved(PANELS_SLOT) ?? null) !== null),
      saveAs: async input => {
        if (slotBlocked) return SAVE_BLOCKED;
        const missingNow = input.kind === 'menu-view'
          ? (missingAtStart !== 'no' ? missingAtStart : left() ? 'no' : panelsMissing(live.current, listSync.current, selectionRunner.get()))
          : 'no';
        if (missingNow === 'awaiting' || missingNow === 'kept') return SAVE_BLOCKED;
        const outgoing: OutgoingPanels = input.kind !== 'menu-view'
          ? { source: 'none' }
          : panels !== undefined && panelCapture
            ? { source: 'screen', graph: panels, read: panelCapture }
            : { source: 'stored', graph: input.panels ?? null };
        // The Scope the content is saved in (#2175); with no current Scope nothing is recorded and the view reads as an old one.
        const scopeStamp = scopeId !== null ? { savedScopeId: scopeId } : {};
        const baseTables = paneId === null
          ? openAtStart?.source
          : (selected?.view.kind === 'menu-view' ? selected.view.tables : undefined);
        const draft = input.kind === 'condition-set'
          ? { schemaVersion: 1, kind: 'condition-set', name: input.name, context: captured.context, ...scopeStamp }
          : { schemaVersion: 1, kind: 'menu-view', name: input.name, menuId: support.menuId, menuSchemaVersion: support.menuSchemaVersion, context: captured.context, ...scopeStamp, page: captured.page, chartOptions: input.chartOptions ?? {}, layout: input.layout ?? null, panels: outgoing.source === 'none' ? null : outgoing.graph, tables: { ...baseTables, ...tables }, ...(input.myMenu === true && store.listMyMenus ? { myMenu: true } : {}) };
        const checked = validateSavedView(draft);
        if (!checked.ok) return checked;
        if (unready || left() || missingNow === 'away') return OFF;
        const receipt = receiptOf(outgoing);
        const { at, unmoved } = begin();
        const sentDraft = checked.value as SavedViewDraft;
        const sentPanels = sentDraft.kind === 'menu-view' ? (sentDraft.panels ?? null) : null;
        const { result, unknown, repeated } = await firstSave.send(store, sentDraft);
        if (unknown) {
          if (!stale(at)) refresh();
          return SAVE_UNKNOWN;
        }
        if (!result.ok) {
          if (repeated && result.reason === 'invalid' && result.detail === 'not-found' && !stale(at)) refresh();
          return result;
        }
        publishSaveChange();
        const { view } = result.value;
        const shownNow = !stale(at);
        if (shownNow) {
          if (unmoved() && (input.isCurrent?.() ?? true)) {
            settleHandover(entryGen);
            const panelsMatch = !repeated || (view.kind === 'menu-view' && !view.panelsUnreadable && jsonEqual(view.panels ?? null, sentPanels));
            if (view.kind === 'condition-set') {
              panelSlots?.changeViewId(PANELS_SLOT, PANELS_SLOT, null);
            } else if (receipt && isNewest(view) && !records.ended && panelsMatch) {
              const delivered = deliverPanels(receipt, { viewId: view.id, opens: true }, {
                slots: panelSlots,
                work: null,
                unmovedHost: () => true,
              });
              if (delivered) {
                const by = holder();
                holds = () => holder() === by;
              } else {
                holds = () => false;
              }
            } else if (receipt) {
              holds = () => false;
            }
            if (paneId === null) {
              if (view.kind === 'menu-view') {
                records.openings.carryOver(place, {
                  tab: tab.recordId,
                  viewId: view.id,
                  scopeId,
                  revision: sessionGen,
                  sourceVersion: view.version,
                  source: view.tables,
                  from: openAtStart,
                  sent: tables ?? {},
                });
              } else {
                records.openings.drop(place);
              }
            }
            if (view.kind !== 'custom-group') takeContent(view, scopeId);
            recordFresh(at, result.value);
            deliverSelection({ kind: 'select', id: view.id });
          } else if (receipt) {
            holds = () => false;
          }
          refresh();
        } else if (receipt) {
          holds = () => false;
        }
        return result;
      },
    };
  }, [enabled, support, screen, entryGen, anchor, store, selectionRunner, deliverSelection, viewWritten, knownView, isNewest, versions, recordFresh, refresh, publishSaveChange, slots, panelSlots, readSlotSaveBlocks, panelsMissing, watchPanels, panelsNow, currentRevision, revision, takeContent, awaitsReopening, records, place, sessionGen, paneId, tab.recordId, tab.tab, tab.place, tabWork, settleHandover, key, userId, menuId, takesEarlier]);
  const saveAs = useCallback<SavedViews['saveAs']>(async input => startSave().saveAs(input), [startSave]);
  const saveToSelected = useCallback<SavedViews['saveToSelected']>(async () => startSave().overwrite().save(), [startSave]);
  const revertToSaved = useCallback(async (): Promise<SelectOutcome> => selected ? apply(selected.view.id, 'selected') : { ok: false, reason: 'unavailable' }, [selected, apply]);
  const remove = useCallback<SavedViews['remove']>(async (id, opts) => {
    const at = gen;
    if (!enabled || stale(at)) return OFF;
    let result: Awaited<ReturnType<SavedViews['remove']>>;
    const end = tabWork?.startDelete(store, id);
    try { result = await store.remove(id, opts); } catch { result = OFF; }
    const reread = end?.(result);
    if (reread === null) return result;
    if (reread) publishSaveChange();
    // Whatever was read before the delete is older than it. A restored view is newer than its receipt; without one nothing brings the view back (#4638).
    if (result.ok) {
      const { version } = result.value ?? { version: Infinity };
      // The panels a hidden tab keeps have lost their view too, also when this screen was left before the answer (#4854).
      const newest = isNewestOf(id, version);
      if (newest && (tabWork ? tabWork.isDeleted(id) : !records.ended)) records.openings.endView(id);
      if (freshRef.current?.entry.view.id === id) freshRef.current = null;
      publishChange();
      if (newest && !stale(at) && (tabWork?.isDeleted(id) ?? true)) {
        if (live.current.selectedId === id) clearSelection();
        releasePanels(holder => holder === id);
        refresh();
      }
    }
    return result;
  }, [enabled, store, gen, clearSelection, releasePanels, refresh, publishChange, publishSaveChange, isNewestOf, tabWork, records]);
  const restore = useCallback<SavedViews['restore']>(async (id, opts) => {
    if (!enabled || host.screenMode === 'pane' || !store.restore) return OFF;
    let result: Awaited<ReturnType<SavedViews['restore']>>;
    try { result = await store.restore(id, opts); } catch { return OFF; }
    if (result.ok) {
      isNewest(result.value);
      publishChange();
      refresh();
    }
    return result;
  }, [enabled, host.screenMode, store, publishChange, refresh, isNewest]);
  const setDefault = useCallback(async (id: string | null): Promise<Result<null>> => {
    const at = gen;
    if (!enabled || stale(at)) return OFF;
    let result: Result<null>;
    try { result = await store.setDefault({ userId, menuId }, id); } catch { return OFF; }
    if (result.ok && !stale(at)) refresh();
    return result;
  }, [enabled, store, gen, userId, menuId, refresh]);
  // Store writes of the shell: sent only from the current generation; the Result of a completed call is returned unchanged, `after` runs only for a current ok.
  // A view write (`after` given) answered `conflict` in the current generation rereads the list, as `saveToSelected` does; group writes do not touch views.
  const write = useCallback(async <T,>(send: (store: SavedViewStore) => Promise<Result<T>>, after?: (value: T, at: object) => void): Promise<Result<T>> => {
    const at = gen;
    if (!enabled || stale(at)) return OFF;
    let result: Result<T>;
    try { result = await send(store); } catch { return OFF; }
    if (result.ok) publishChange();
    if (result.ok && !stale(at)) after?.(result.value, at);
    else if (after && !result.ok && result.reason === 'conflict' && !stale(at)) refresh();
    return result;
  }, [enabled, store, gen, refresh, publishChange]);
  const writeView = useCallback((opts: ExpectedVersion, send: (store: SavedViewStore, sent: ExpectedVersion) => Promise<Result<SavedViewEntry>>) => {
    const sent = { ...opts };
    return write(s => send(s, sent), (entry, at) => { viewWritten(entry, at, sent.expectedVersion); });
  }, [write, viewWritten]);
  const update = useCallback<SavedViewStore['update']>((id, patch, opts) => writeView(opts, (s, sent) => s.update(id, patch, sent)), [writeView]);
  const setVisibility = useCallback<SavedViewStore['setVisibility']>((id, visibility, opts) => writeView(opts, (s, sent) => s.setVisibility(id, visibility, sent)), [writeView]);
  const requestOfficial = useCallback<SavedViewStore['requestOfficial']>((id, opts) => writeView(opts, (s, sent) => s.requestOfficial(id, sent)), [writeView]);
  const withdraw = useCallback<SavedViews['withdraw']>((id, opts) => writeView(opts, async (s, sent) => s.withdraw?.(id, sent) ?? OFF), [writeView]);
  const decide = useCallback<SavedViewStore['decide']>((id, decision, note, opts) => writeView(opts, (s, sent) => s.decide(id, decision, note, sent)), [writeView]);
  const revoke = useCallback<SavedViewStore['revoke']>((id, opts) => writeView(opts, (s, sent) => s.revoke(id, sent)), [writeView]);
  const createGroup = useCallback<SavedViewStore['createGroup']>((...args) => write(s => s.createGroup(...args)), [write]);
  const updateGroup = useCallback<SavedViewStore['updateGroup']>((...args) => write(s => s.updateGroup(...args)), [write]);

  const { modified: modifiedBesidesPanels } = conditionState;
  return useMemo((): SavedViews => ({
    status, support: support ?? null, menuViews, conditionSets, defaultId, selected, state, modifiedBesidesPanels, unsupported, scopeExcluded, crossScopeSave, replacesUnreadablePanels, awaitsReopening, unsavedPanels, saveBlocked, readSaveBlocks,
    select, clearSelection, startSave, saveAs, saveToSelected, revertToSaved, remove, restore, setDefault, update, setVisibility, requestOfficial, withdraw, decide, revoke, createGroup, updateGroup, refresh,
  }), [status, support, menuViews, conditionSets, defaultId, selected, state, modifiedBesidesPanels, unsupported, scopeExcluded, crossScopeSave, replacesUnreadablePanels, awaitsReopening, unsavedPanels, saveBlocked, readSaveBlocks, select, clearSelection, startSave, saveAs, saveToSelected, revertToSaved, remove, restore, setDefault, update, setVisibility, requestOfficial, withdraw, decide, revoke, createGroup, updateGroup, refresh]);
}
const NOOP_SUBSCRIBE = () => () => {};
const ZERO_SNAPSHOT = () => 0;
const TRUE_SNAPSHOT = () => true;

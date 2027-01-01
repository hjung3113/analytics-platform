import { createContext } from 'react';
import type { createHierarchyRefresh } from './hierarchy-refresh';
import type { PaletteSession } from '../context/paletteFocus';
import type { PageFocus, createPageNavigation } from '../context/pageNavigation';
import type { PortCache } from '../scope/selection-port-cache';
import type { DraftStore } from '../query/draft-state';
import type { createQueryClient, QueryEngine } from '../query/query-engine';
import { PANE_USAGE_VIAS, type MainUsageVia, type Pair, type SpaceDef } from '@ap/contracts';
import type { createSavedViewChanges } from '../saved-view/my-menus';
import type { SupportRegistry } from '../saved-view/useSavedViewSupport';
import type { createViewSlotStore } from '../saved-view/table-slots';
import type { OpenRecords } from '../saved-view/open-view';
import type { HostPlatform, Recent, Toast } from './types';
import type { ScreenVisit } from './visit';
import type { SessionDraftStore } from './sessionDraft';
import type { TabMemory, TabWorkStore } from './tab-memory';
import type { CarriedSelection, CarryProof, OriginRecord } from './return-origin';
import type { NavigationGuard } from './navigationGuard';
import type { createAnalysisSelectionAvailability } from '../context/analysisSelectionAvailability';
import type { AddressStatePolicy } from '../context/address-state-location';
import type { DownloadAhead } from './link-preload';
import type { PaneScreen } from './PaneProviders';
import type { SideFocus } from './side-focus';
import type { MainTabAction } from './main-tab-action';
import type { Place, SideEdit, SideScreen, SideScreenInput } from './tab-stamp';
import type { RecentScreensStore, ScreenRecent } from '../context/recentScreens';

/** Fields of the screen state: what a menu page reads about the screen it is shown on (the main screen or one board pane). */
export type ScreenFields = 'visit' | 'detailExpanded' | 'setDetailExpanded' | 'settingsOpen' | 'setSettingsOpen' | 'queryHistory' | 'queryDraft' | 'queryPolicy' | 'url' | 'appliedUrl' | 'pathname' | 'route' | 'platformScreen' | 'arrivalNotice' | 'contractError' | 'metricInit' | 'global' | 'page' | 'extras' | 'pageParam' | 'pageParams' | 'pageNavigation' | 'navigate' | 'setGlobal' | 'setPage' | 'resetContext' | 'linkTo' | 'resolveLink' | 'objectLinks' | 'resolveSelectionLink' | 'objectSelectionLinks' | 'reportError' | 'reportShellError' | 'returnTarget' | 'returnOrigin' | 'scope' | 'scopeGeneration' | 'retryScope' | 'currentSpace';
/** Shell navigation state that always follows the main screen, even when read from inside a pane (ADR-0049). */
export type MainBoundFields = 'visibleMenus' | 'sidebarSpace' | 'spaceResume' | 'spaceEntry' | 'switchSpace' | 'recentHref';
export type ScreenState = Pick<HostPlatform, ScreenFields | 'screenMode' | 'paneId' | 'paneLabel'> & {
  rejectedBasis: { levelKey: string; /** A refused write left the address as it was; absent when the address recovered to the parent step. */ addressKept?: true } | null;
  explicitSavedViewEntry: boolean;
  setPage: (patch: Parameters<HostPlatform['setPage']>[0], options?: PageWriteOptions) => void;
  /** Event-time page values for kernel writers. Null means the source screen was left. */
  pageParamsNow: (key: string) => string[] | null;
  /** The applied conditions as the committed address says them at the call, also before a render has read it. Null means the source screen was left. */
  appliedNow: () => Pick<HostPlatform, 'global' | 'page'> | null;
  returnCarry?: CarriedSelection;
  /** «최근 본 화면» of the place this screen is drawn in, null where none is kept; read it with `useRecentScreens`. */
  recent: ScreenRecent | null;
  /** Identifies the validation that authorized this screen's current Scope. */
  scopeValidationId: number | null;
  analysisSelectionAvailability: ReturnType<typeof createAnalysisSelectionAvailability>;
};
export type PageWriteOptions = NonNullable<Parameters<HostPlatform['setPage']>[1]> & { run?: CommitOptions['run'] };
export type MainBound = Pick<HostPlatform, MainBoundFields>;
export type AppState = Omit<HostPlatform, ScreenFields | MainBoundFields | 'screenMode' | 'paneId' | 'paneLabel' | 'favorites'>;
/** App-internal handles the screen layers need; never part of the public `usePlatform()` value. */
export type AppInternal = {
  favorites: { get: () => string[]; subscribe: (listener: () => void) => () => void };
  selectionPortCache: PortCache;
  /** The Kernel's own query client and session generation (ADR-0086); never on `HostPlatform`. */
  queryEngine: QueryEngine;
  registerIsolatedReadClient: (client: ReturnType<typeof createQueryClient>) => () => void;
  hierarchyRefresh: ReturnType<typeof createHierarchyRefresh>;
  screenSessionGeneration: string;
  currentRevision: () => number;
  usageSessionId: string;
  /** Saved View support the screens declare (`useSavedViewSupport`), read by the host hook `useSavedViews`. */
  savedViewChanges: ReturnType<typeof createSavedViewChanges>;
  savedViewSupports: SupportRegistry;
  savedViewSlots: ReturnType<typeof createViewSlotStore>;
  /** The stored copy each main screen of this person came from, per store (#4523). */
  openRecords: OpenRecords;
  userIdRef: { readonly current: string };
  /** Main-screen navigation trail for usage `entry` (#605): the last navigation's `via` and the menu of the screen shown before. Never persisted. A board pane keeps its own trail in `useScreenState` (`PaneUsageTrail`). */
  usageNav: { current: UsageNavTrail };
  mainNavigation: ReturnType<typeof createPageNavigation>;
  /** Unsaved-edit guards and the pending leave request (ADR-0115). */
  guard: NavigationGuard;
  sessionDrafts: SessionDraftStore;
  /** What the Kernel remembers per live tab, as this generation sees it. */
  tabMemory: TabMemory;
  /** Its part that keeps what a person made in a screen (#4523); null where nothing brings a screen back, as in a preview. */
  tabWork: TabWorkStore | null;
  initialUrl: string;
  addressState?: ReturnType<typeof import('../context/address-state-location').createAddressStateLocation>;
  addressPolicy: AddressStatePolicy;
  /** The Host's ahead-of-need download runner; absent, a rest on a menu link downloads nothing (#4380). */
  downloadAhead: DownloadAhead | undefined;
  /** The host keeps live tabs on the main screen (ADR-0190). Fixed for the life of the Provider. */
  mainTabs: boolean;
  recordVisit: (menuId: string, url: string) => void;
  rememberScope: (scopeId: string) => void;
  /** Former space id → current id for the per-space resume store (`PlatformProvider.spaceIdMigrations`). */
  spaceIdMigrations: Readonly<Record<string, string>> | undefined;
};
export type UsageNavTrail = { user: string; via: MainUsageVia | null; seen: boolean; prev: string | null };
export type AppValue = { pub: AppState; internal: AppInternal };

export const IsolatedReadContext = createContext<{ engine: QueryEngine; readSignal: (callerSignal?: AbortSignal) => AbortSignal | null } | null>(null);
export const AppContext = createContext<AppValue | null>(null);

/** The main screen's live tabs (ADR-0190) for the person and deployment being drawn; null in a host that did not ask for `mainTabs`. */
export type MainTabs = {
  subscribe: (listener: () => void) => () => void;
  /** The committed address of the primary screen in this tab (readable from any pane). */
  mainUrl: () => string;
  screenKey: () => string;
  first: () => string | undefined;
  canCloseFirst: (id: string) => boolean;
  closeFirst: (id: string, options?: Pick<CommitOptions, 'onWritten' | 'run'>) => boolean;
  /** Adds the hidden tab's screens in order in one history push. The host updates its tab list in `onWritten`. */
  putBeside: (tab: string, places: readonly { place: Place; screen: PaneScreen }[],
    options?: Pick<CommitOptions, 'run'> & { onWritten?: (ids: readonly string[]) => void }) => boolean;
  /** The id of the live tab that is shown. */
  tab: () => string;
  /** The person has several tabs, as `setSeveral` said last, also before a reload. */
  several: () => boolean;
  setSeveral: (several: boolean) => void;
  /** `activate` and `open` take another tab than the shown one; for that one they write nothing, except `activate` at an address without a menu. */
  activate: (tab: string, href: string, side?: readonly SideScreenInput[], options?: TabWriteOptions) => boolean;
  open: (tab: string, href: string, options?: TabOpenOptions) => boolean;
  /** The screen beside the first one, as the shown entry says; null where there is none. The caller admits it before drawing it. */
  side: () => PaneScreen | null;
  /** Every side screen of the shown entry, with its id. */
  sides: () => readonly SideScreen[];
  /** How many times a screen was opened beside the first one or in place of the one there, a new range for the same menu included. An edit made in it, or Back, is no opening. */
  sideOpenings: () => number;
  /** The one request for the focus of a screen in the shown tab. */
  sideFocus: SideFocus;
  /** The record of what was seen in the side screen of `id` in the tab of `screenKey`. */
  sideRecent: (screenKey: string, place: Place) => RecentScreensStore;
  /** `tab` was closed: what was seen in it and beside it is gone, also when it comes back. What the person made there stays while `holdTabs` names it. */
  forget: (tab: string) => void;
  /** The tabs the person has, and the closed ones they can open again. A tab told before and now in neither ends at once, also under its own board; only the one that shows a menu waits for the next call. */
  holdTabs: (open: readonly string[], closed: readonly string[]) => void;
  /** What a screen of the shown tab holds that its address does not. A store of its own, so only who reads it renders with it. */
  unsavedWork: TabMemory['unsaved'];
  /** Writes a side-screen edit while the tab of `screenKey` is shown and `authority`, asked at each point where it counts, still allows it. `opens`: counted in `sideOpenings` once written, and it leaves the screen there when the address changes, also in the same menu. */
  writeSide: (screenKey: string, write: SideWrite, options: SideWriteOptions & Pick<CommitOptions, 'run' | 'amends'> & { kind: PaneWriteKind; authority?: () => boolean; opens?: boolean }) => boolean;
  /** Runs an opaque tab action built by `@ap/kernel/host` helpers (`applyConditions`, `restoreConditions`). */
  act: (screenKey: string, action: MainTabAction) => boolean;
  /** Internal: registers or clears a mounted side screen's live person-made chart channel reader. */
  setSideChartKeys: (screenKey: string, id: string, read: ChartKeysReader | null) => void;
  /** Live chart-channel reader for one place in `screenKey`, shared by preview and press. */
  chartKeysFor: (screenKey: string) => (place: Place) => ChartKeysReader | undefined;
  /** Subscribes to side chart-channel reader registrations (only used while a conditions menu is open). */
  subscribeChartKeys: (listener: () => void) => () => void;
  chartKeysVersion: () => number;
};
/** Live reader for a screen's person-made chart channel keys, tagged with its Scope. */
export type ChartKeysReader = () => { scopeId: string | null; keys: readonly string[] } | undefined;
/** A side-screen edit sent to `writeSide`; `open` gets its new id once before dispatch. */
export type SideWrite = Extract<SideEdit, { do: 'edit' | 'close' }> | Omit<Extract<SideEdit, { do: 'open' }>, 'id'>;
/** What a pane says of each of its writes: one that only fills in defaults is no move (#4523). */
export type PaneWriteKind = NonNullable<CommitOptions['kind']>;
export type TabWriteOptions = Pick<CommitOptions, 'onWritten' | 'onRefused' | 'onCancelled' | 'run'> & { replace?: boolean; first?: string | undefined };
export type TabOpenOptions = Pick<CommitOptions, 'onWritten'> & Pick<ScreenNavigationOptions, 'focus' | 'via'> & { side?: readonly SideScreenInput[] };
export type SideWriteOptions = Pick<CommitOptions, 'onWritten'> & { replace?: boolean };
export const MainTabContext = createContext<MainTabs | null>(null);
/** The side screen's id inside `SideScreenProvider`, or null outside it. Never empty while mounted. */
export const SideScreenContext = createContext<string | null>(null);
/** The accepted Back/Forward arrival, stable through repairs of its history entry. */
export type SavedViewTraversal = { departureMenuId: string | null; departureScopeId: string | null };
export const LentPanelPlatformContext = createContext<HostPlatform | null>(null);
/**
 * Inside a lent panel: the source output keys it may write, each to one receiver key (#2763). `receiver` is assembled from the
 * receiving screen's reads and a `setPage` limited to those keys; no navigation, Context, draft or other write is reachable.
 * `alive` turns false when the binding ends, so a callback kept from an earlier render cannot write.
 */
export type LentPanelOutputs = {
  receiver: Pick<HostPlatform, 'route' | 'pageParam' | 'pageParams' | 'registry'> & {
    setPage: (patch: Parameters<HostPlatform['setPage']>[0], options?: { onWritten?: () => void }) => void;
  };
  writerId: string;
  keys: ReadonlyMap<string, string>;
  alive: () => boolean;
};
export const LentPanelOutputsContext = createContext<LentPanelOutputs | null>(null);

// Shell state that changes often lives in contexts of its own, one per concern, so a toast, an overlay or a visit wakes only its readers
// and never a menu, a chart or a table behind `usePlatform()` (ADR-0076 supplement, #824).
export type OverlayState = { paletteOpen: boolean; paletteSession: PaletteSession | null; switcherOpen: boolean; switcherSession: PaletteSession | null };
export const ToastsContext = createContext<readonly Toast[] | null>(null);
export const OverlayContext = createContext<OverlayState | null>(null);
export const RecentContext = createContext<readonly Recent[] | null>(null);

/** `redirect`: replace an alias address by its canonical one (ADR-0093) — the same arrival, so a pending focus request and the address-bar hash survive. */
export type AddressTransition = { from: string; to: string };
export type ScreenNavigationOptions = Omit<NonNullable<Parameters<HostPlatform['navigate']>[1]>, 'via'> & {
  via?: MainUsageVia | null;
  restoreHidden?: readonly Pair[];
  onWritten?: () => void;
};
export type CommitOptions = {
  /** Defaults to navigation. Scope changes and arrival rewrites bypass the leave guard. */
  kind?: 'navigate' | 'materialize' | 'redirect' | 'scope-change';
  carryProof?: CarryProof;
  analysisSelection?: boolean;
  preserveSelectionUndo?: boolean;
  /** Another view of the shown step (`drill.viewKeys`): the main screen keeps its scroll place. */
  keepsScroll?: boolean;
  focus?: PageFocus;
  /** An alias redirect keeps the query and adds missing keys from a retired menu's preset (#2330). */
  redirectPage?: Readonly<Record<string, string>>;
  /** Destination hidden pairs restored on a return trip, validated against its declared hidden keys (F1). */
  restoreHidden?: readonly Pair[];
  /** Host only: a replace held by the unsaved-edit guard like a push (board open, #2061). */
  guard?: boolean;
  /** The screen rewrites its own conditions. Held for an answer, the write lands only if the discard moved no history. */
  amends?: boolean;
  /** Host only: runs after any confirmed leave and before the write. False cancels the move (#2061); so does a history move of its own (#4523). */
  run?: (address: AddressTransition) => boolean;
  /** Runs once after this write reached the address (`setPage` `onWritten`). */
  onWritten?: () => void;
  /** Runs when this write is refused or dropped without landing. */
  onRefused?: () => void;
  /** Runs when the person explicitly chooses to stay at the unsaved-work leave dialog. */
  onCancelled?: () => void;
  /** Runs when the address asked for is the one shown already, so nothing is written (`navigate` `onShown`). */
  onSame?: () => void;
};
export type ScreenAddress = {
  /** The browser URL for the main screen, or the pane's virtual path and query. */
  url: string;
  /** Main only: page pairs carried in the history entry, outside the browser URL (ADR-0105). */
  hidden?: readonly Pair[];
};

/** What the screen state hook needs from its owner: where the URL lives and how a write or a navigation lands. */
export type ScreenSource = ScreenAddress & {
  /** The settings window over the main screen (ADR-0191); a pane has none. */
  settingsOpen?: boolean;
  setSettingsOpen?: (on: boolean) => void;
  /** Fresh for each accepted My Menus visit, even if its source menu is already open. */
  arrivalNotice?: HostPlatform['arrivalNotice'];
  pendingAddressState?: boolean;
  myMenuVisit?: number;
  /** The explicit sidebar pick owns the saved-view decision for this arrival. */
  myMenuArrival?: boolean;
  origin?: OriginRecord;
  mintCarry?: (href: string, carried: CarriedSelection, scopeId: string | null) => CarryProof;
  draftStore?: DraftStore;
  /** Where the owner of the place keeps what was seen in it; absent (a board pane), nothing is kept. */
  recentStore?: RecentScreensStore;
  availability?: ScreenState['analysisSelectionAvailability'];
  mode: 'main' | 'pane';
  paneId: string | null;
  paneLabel?: string | null;
  /** Identity key for this screen visit, minted at the address owner. */
  visitKey: symbol;
  /** Reads the address owner's current visit key at call time, or null once the owner is gone. */
  readVisitKey: () => symbol | null;
  /** Event-time write base, including any pane proposal since the rendered address. */
  readAddress: () => ScreenAddress | null;
  /** Event-time accepted address from the owner. Never includes an unanswered pane proposal. */
  readAccepted: () => ScreenAddress | null;
  navigation: ReturnType<typeof createPageNavigation>;
  /** Writes this screen's own address (history for main, `onChange` for a pane). Stable identity. False when nothing was written. */
  commit: (next: string, how: 'push' | 'replace', options?: CommitOptions) => boolean;
  /** Imperative navigation to any app-relative href. Stable identity. */
  go: (href: string, options?: ScreenNavigationOptions) => boolean;
  /** A pane reads the sidebar space from the main screen; the main screen derives its own. */
  sidebarSpace?: SpaceDef | null;
  /** Main only: remember a Scope the server confirmed. */
  onScopeValid?: (scopeId: string) => void;
  /** False for a pane whose stay is already counted by its host. */
  countsUsage?: boolean;
};

/**
 * Consumes the pending navigation mark at the real entry (inside the stay's timer, so StrictMode's fake mount never
 * takes it) and moves the trail to this menu. Unmarked, the tab's first entry is `direct` with no previous menu; a new session
 * user starts the trail over so a previous user's menu never travels (docs/05, ADR-0020).
 */
export function takeNavigation(trail: UsageNavTrail, userId: string, menuId: string): { via: MainUsageVia; fromMenuId: string | null } {
  if (trail.user !== userId) Object.assign(trail, { user: userId, via: null, seen: false, prev: null });
  // A pending mark wins; with none, the tab's first entry is `direct` (opened, reloaded, typed) and a later one `link`.
  // A pane value that slipped past the types (a cast) is dropped: the server rejects a main entry carrying one.
  const marked = trail.via && !(PANE_USAGE_VIAS as readonly string[]).includes(trail.via) ? trail.via : null;
  const taken = { via: marked ?? (trail.seen ? 'link' : 'direct'), fromMenuId: trail.prev };
  Object.assign(trail, { via: null, seen: true, prev: menuId });
  return taken;
}

/**
 * Pane counterpart of `takeNavigation`: the first admitted screen of a pane is `paneOpen` (no previous menu), every later one
 * `paneReplace` with the menu the same pane showed right before. A new session user starts the trail over. Never persisted or shared.
 */
export type PaneUsageTrail = { user: string; seen: boolean; prev: string | null };
export function takePaneNavigation(trail: PaneUsageTrail, userId: string, menuId: string): { via: 'paneOpen' | 'paneReplace'; fromMenuId: string | null } {
  if (trail.user !== userId) Object.assign(trail, { user: userId, seen: false, prev: null });
  const taken = trail.seen ? { via: 'paneReplace' as const, fromMenuId: trail.prev } : { via: 'paneOpen' as const, fromMenuId: null };
  Object.assign(trail, { seen: true, prev: menuId });
  return taken;
}

export function makeStayId(): string {
  try { return crypto.randomUUID(); } catch { return `stay-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`; }
}

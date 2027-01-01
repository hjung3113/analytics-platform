import type { WriteAttemptStore } from './write-attempts';
import type { ScreenVisit } from './visit';
import type { CarryProof } from './return-origin';
import type { LucideIcon } from 'lucide-react';
import type { ComponentType, ReactNode } from 'react';
import type { PageFocus, PageNavigation } from '../context/pageNavigation';
import type { PlatformLocation } from '../context/location';
import type { MetricInit } from '../registry/metric-init';
import { CONTEXT_LABELS } from '../context/contextLabels';
import type { MenuEntry, Registry, RouteMatch } from '../registry/registry';
import type { QueryHistory } from '../query/query-history';
import type { QueryDraft, QueryMissing } from '../query/query-draft';
import type { RefreshEpochs } from '../query/refresh-epochs';
import type { ScopeSelectorRequest } from '../scope/scopeSelectorRequest';
import type { ContextKey, PageType, ContractError, EquipmentAxisDescriptor, GlobalContext, ModuleScopedId, Pair, Permission, PermissionRequestTarget, PeopleSearch, PlatformAdapter, QueryHistoryStore, SavedViewStore, ShareSnapshotStore, Session, SessionUser, SpaceDef, SpaceId, Text, MainUsageVia } from '@ap/contracts';

export type ScopeState = { scopeId: string | null; status: 'none' | 'validating' | 'valid' | 'forbidden' | 'unknown_scope' | 'error'; validatedFor: Session | null; grantedRooms: string[] };
export type Recent = { menuId: string; url: string; at: number };
export type ToastAction = { label: string; onAction: () => void };
export type Toast = { id: number; text: string; tone: 'info' | 'warning' | 'danger'; detail?: string; action?: ToastAction };
/** `tone` defaults to `'info'`. Auto-dismiss defaults to 5 s for a plain toast. Without `durationMs`, an action toast has no timer but is still subject to overflow. */
export type ToastOptions = { tone?: Toast['tone']; detail?: string; action?: ToastAction; durationMs?: number };
/** The essential auto-dismiss window while an undo toast remains visible (#946 Q8). */
export const UNDO_WINDOW_MS = 8000;
/**
 * Feature entry the shell draws for one space (ADR-0028, ADR-0072 decision 5). The app supplies the icon; `key` is only a React key,
 * the shell never branches on it. It opens a registered menu in the same tab through the Context Link helper (ADR-0081 decision 7, #760):
 * only `page` and `returnTo` are carried, never the global Context. The shell draws it only while `resolveLink(...).allowed`.
 */
export type FeatureEntry = { key: string; label: Text; menuId: string; page?: Record<string, string>; icon: LucideIcon };
/**
 * Space-scoped feature entries from the app's Managed System mapping (ADR-0045).
 * `entriesFor` returns null for a space without a mapping; an absent slot draws no block.
 */
export type FeatureSlot = {
  entriesFor: (spaceId: SpaceId) => readonly FeatureEntry[] | null;
  /** Block gate: the shell draws the feature block only while the user holds it (ADR-0081 decision 8). Absent = the block is not gated. */
  permission?: Permission;
};
/** A business system that is announced but cannot be entered yet. Display only — not in the Registry, no permission, no menu (ADR-0042). */
export type PlannedSpace = { id: string; label: Text; /** Optional second line in the switcher row; same non-blank ko/en rule as SpaceDef.subtitle. */ subtitle?: Text; icon: LucideIcon };
/**
 * The rail bell and the platform-menu unread badge (ADR-0070 decision 4, 15 §3.2, #652). Components, so the shell never imports a menu.
 * `UnreadCount` calls `children(count)` at one stable position on every render; `null` draws no badge (unknown, failed, no notification
 * server, session ended). `Recent` is the popover body. Absent slot → no bell and no badge.
 */
export type NotificationsSlot = { menuId: string; UnreadCount: ComponentType<{ children: (count: number | null) => ReactNode }>; Recent: ComponentType };
/** One frozen Context item shown as a removable chip in the VOC drawer (ADR-0070 decision 5). `id` is stable per kind: `menu`, `page:<key>`, `period`, `global:<key>`. */
export type VocComposeContextItem = { id: string; label: string; value: string };
/**
 * The Context frozen when the VOC drawer opened, minus the chips the user removed. `href` is the absolute URL of that screen rebuilt
 * from the kept items only (06 §8: a removed chip leaves the attached address too); null when there was no main screen (board) or the user removed the `menu` chip. `spaceId`/`menuId` describe the frozen screen for defaults only (e.g. the Managed System); they ignore chip removal and are never attached.
 * `carried` is the frozen screen's values of its carry set's page keys (empty when it has no set), including keys whose chips were removed; defaults only, never attached.
 * `traceId`/`errorMenuId` are set only when the drawer was opened from a screen's error view (#606): the client error id (`client-…`) and the id of the menu that failed. Unlike `spaceId`/`menuId` they are attached
 * (the `추적 번호` and `메뉴` chips), each is an independently removable chip, and removing the trace chip drops `traceId` (the report is then sent without it). Both are null on every other path (the rail button).
 */
export type VocComposeContext = { items: readonly VocComposeContextItem[]; href: string | null; spaceId: SpaceId | null; menuId: string | null; carried: Readonly<Record<string, string>>; traceId: string | null; errorMenuId: string | null };
export type VocComposeProps = {
  context: VocComposeContext;
  /** Called once after the VOC was created; the shell closes the drawer and drops the draft. */
  onSubmitted: (result: { vocId: string; displayId: string }) => void;
  /** The content's own cancel action; the shell runs the same close path as its close button (confirm when dirty). */
  onCancel: () => void;
  onDirtyChange: (dirty: boolean) => void;
};
/** Whether a VOC can be filed from a screen error view: `denied` = the actor cannot create one, `off` = this screen's Managed System takes none (or there is no server). */
export type VocAvailability = 'available' | 'denied' | 'off';
/**
 * The rail `VOC 등록` drawer body (ADR-0070 decisions 4–5, 06 §8). Absent slot → no rail button.
 * `availability` (optional, a plain function the shell calls while rendering an error view, never a hook) says what the app can know before submit; absent = `available`. A throw is read as `off`.
 */
export type VocComposeSlot = { Compose: ComponentType<VocComposeProps>; availability?: (target: { spaceId: SpaceId | null; menuId: string | null }) => VocAvailability };
/** Read state reported by one home task source. */
export type HomeTodoSourceState = 'loading' | 'rereading' | 'ready' | 'refused' | 'failed';
/** One value per home task source; Home alone derives empty, busy, refusal, retry eligibility and focus handover. */
export type HomeTodoSource = {
  id: string;
  /** Keyed list items. The home owns the enclosing list, focus handover and status presentation. */
  rows: readonly ReactNode[];
  state: HomeTodoSourceState;
  messages?: readonly string[];
  retry?: () => void;
  /** True while a failed source's retry read is already in flight. */
  retrying?: boolean;
};
/** The home `내 할 일` section (ADR-0070 decision 8, 15 §3.2): a component the app fills from another menu package, so one menu never imports another. It renders nothing when it has nothing to show. Absent slot → no section. The only slot a menu reads (`MenuPlatform.homeTodo`); the shell never reads it. */
export type HomeTodoSlot = {
  Todo: ComponentType<{
    render?: (sources: readonly HomeTodoSource[]) => ReactNode;
  }>;
};
/**
 * Slots the app fills at composition time (shell slots, plus `homeTodo`, which the home menu reads through `MenuPlatform`), so platform components never import the shell.
 * contextBar: rendered by PlatformPage above page content. topBarTools: extra controls at the bottom of the app rail (today the mock dev tools).
 * features: space-scoped in-shell entries (ADR-0028, ADR-0045).
 * plannedSpaces: the system switcher's not-yet-available rows (ADR-0042, 15 §3.2).
 * analysisActions: items the app adds to the `⋯` menu of every `pageType: 'analysis'` menu's main screen (#1424); see `AnalysisActionsSlot`.
 * scopeControl: a space's own sidebar list-scope control in place of the analytics `ScopeSelector` (ADR-0081 decision 4, 06 §8); `For` returns null for spaces and current menus that keep the default. A space with `SpaceDef.scopePresentation: 'hidden'` never falls back to the `ScopeSelector`: a component `For` returns still renders, null draws nothing (#1251).
 * The three sidebar slots (`scopeControl`, `navCounts`, `spaceNavSection`) resolve by the space and the current route's menu (`null` off a route), so a consumer can decline a menu by its own declaration before any of its subtree mounts (#1099c).
 * undeclaredMenus: operator-only list of menus no server declaration grants to anyone; the sidebar draws them greyed in place (#1846, see `UndeclaredMenusSlot`).
 * notifications: the rail bell and the platform-menu unread badge (ADR-0070 decision 4, #652).
 * vocCompose: the body of the rail `VOC 등록` docked drawer; the shell owns position, frozen Context chips, draft and close rules (ADR-0070 decision 5, #655).
 * navCounts: per-menu and per-`navViews` count badges in a space's sidebar (06 §8, #761).
 * spaceNavSection: a space's own sidebar section between the primary menu and favorites (06 §8, #761).
 * homeTodo: the home `내 할 일` section; the home menu reads it through `MenuPlatform.homeTodo`, the shell never does (ADR-0070 decision 8, ADR-0076, #657).
 * accessRequest: the blocked-place request entry (`AccessRequestSlot`, ADR-0154 decision 6); the shell and `PlatformPage` draw the places.
 */
export type ScopeControlSlot = {
  For: (spaceId: SpaceId, menu: MenuEntry | null) => ComponentType | null;
};
/**
 * Per-menu sidebar counts for one space (06 §8 `navCounts`, #761). `For` returns a module-level component (same stability rule as `scopeControl`:
 * the shell renders it once around the menu list, so its identity must not change between renders) or null for a space without counts.
 * It calls `children(counts)` at one stable position; keys are `menuId` for a row and `` `${menuId}/${viewId}` `` for a `navViews` item;
 * `null` (unknown, failed) or an absent key draws no badge.
 */
export type NavCountsSlot = { For: (spaceId: SpaceId, menu: MenuEntry | null) => ComponentType<{ children: (counts: Readonly<Record<string, number>> | null) => ReactNode }> | null };
/**
 * A space's own sidebar section after the primary menu and before favorites (06 §8 `spaceNavSection`, #761). The shell owns the expanded-only
 * rendering, the `<section aria-label>` landmark and the heading; `Body` takes no props and reads `usePlatform().route` to pick its surface.
 * `Body` must be module-level (stable identity), like `scopeControl`'s component.
 */
export type SpaceNavSectionSlot = { For: (spaceId: SpaceId, menu: MenuEntry | null) => { label: Text; Body: ComponentType } | null };
/**
 * What `AnalysisActionsSlot.Actions` is told about the screen whose `⋯` menu it fills: the menu id, the global Context and a snapshot of the
 * page state of the keys the menu declares (`pageKeys`, hidden keys included; a key with no value is absent, a repeated key is a list). A snapshot of the state, not of the address.
 */
export type AnalysisActionsProps = { menuId: string; global: GlobalContext; page: Readonly<Record<string, string | readonly string[]>>; /** Current values of the page keys the menu declares in `MenuMeta.subjectPageKeys` (#1429); a kind with no declared key or no value is absent. */ subject?: Readonly<Record<string, string>> };
/**
 * Items the app adds to the `⋯` page menu of a main screen whose `pageType` is in `pageTypes` (default `['analysis']`; main screen only, not a board pane), after the page's own
 * `secondaryActions` (#1424). `Actions` is rendered inside the menu, so it may use hooks and
 * `useHeaderOverflowDialog`; it must be module-level (stable identity). Draw each item with `HeaderOverflowItem` (`@ap/components`) so the row looks
 * like the other items and a user who may not use it sees it disabled with a reason, not hidden (06 §22 `allowed`). Absent slot → nothing added.
 * `appliesTo` (optional, a plain function called while rendering, never a hook) lets the app decline a menu: false → no item and no `⋯` of the slot's making.
 * Once it says true (or is absent), `Actions` must render at least one row (a not-allowed one is disabled, not omitted); a component that renders nothing leaves an empty menu.
 */
export type AnalysisActionsSlot = {
  Actions: ComponentType<AnalysisActionsProps>;
  appliesTo?: (menuId: string) => boolean;
  /** Page types whose main screen gets the slot (#1429). Absent = `['analysis']`, the original behaviour. */
  pageTypes?: readonly PageType[];
};
/** A blocked place's request state. A null `pending` leaves pending status unknown. `statusHref` links to the user's requests when available. */
export type AccessRequestState = {
  pending: boolean | null;
  statusHref: string | null;
  /** Request form URL. Omit for the host's legacy action. Pass null when the target cannot be requested. */
  requestHref?: string | null;
  /** The same capability was approved for a different Managed System, while this target remains blocked. */
  approvedPartial?: boolean;
  /**
   * The admin console's grant form for this target, prefilled for the reader (#3764 owner decision). Pass it only to an admin the
   * server lets grant the target to themself, and only once that read has settled: the place draws «운영 콘솔에서 직접 부여» beside its
   * request. Omit it and the place renders as before.
   */
  grantHref?: string;
  missing?: { permission: string; system?: string };
  /** The role the reader needs, shown as «필요한 역할» in place of the missing block. Omit to keep the standard permission display. */
  requiredRole?: string;
  /**
   * The place's own explanation for a wall that offers no request, shown in place of the generic «관리자에게 요청하세요» (for a permission that
   * cannot be requested, so «ask someone» would be a dead end). Plain text, already in the reader's language. Omit to keep the generic sentence.
   */
  note?: string;
  /**
   * Why `pending` is null, when the app knows (#1933): `checking` = the read is running, `error` = it failed (`retry` re-reads it). Absent = unknown for
   * another reason (a mock, a session not ready, a place with no mapping): the plain request entry, as before. Set `checking` only while a read really runs.
   */
  read?: 'checking' | 'error';
  /** Stable identity of the read, including its session and target. Changing it resets the deadline and retry state. */
  readKey?: string;
  /** Re-reads the request state; the entry offers 「다시 시도」 only when it is given. Supply it during checking to allow retries after a timeout. */
  retry?: () => void;
};
/**
 * The blocked-place request entry (ADR-0154 decision 6, contract/kernel.md §6.2 and §8). The shell and the page components own the entry's
 * place and look; the app owns the dialog, the pending read and the per-place pending rule. Absent slot → every place renders as without it.
 * Site and room places draw it only while `Session.requestableScopes` is present (a platform grant-table source).
 * `Pending` must be module-level (stable identity) and call `children(state)` at one stable position on every render.
 * `Dialog` is controlled: the place owns `open`, renders it outside any menu, and `returnTo` is the app-relative address of the blocked screen.
 */
export type AccessRequestSlot = {
  Pending: ComponentType<{ target: PermissionRequestTarget; children: (state: AccessRequestState) => ReactNode }>;
  /** The dialog binds the submitted target exactly when `exactTarget` is set. */
  supportsExactTarget?: true;
  Dialog: ComponentType<{ target: PermissionRequestTarget; returnTo: string; open: boolean; onOpenChange: (open: boolean) => void; exactTarget?: boolean }>;
};
/**
 * A menu whose permission no server declaration grants to anyone (#1846): hidden from every session list, so no actor's `visibleMenus` holds it.
 * `permission` is the permission key the menu requires, shown to the operator who reads the diagnostic.
 */
export type UndeclaredMenu = { menuId: string; permission: string };
/**
 * Operator-only diagnostic list for the sidebar (#1846, 06 §7 «권한 미선언»). `Read` renders `children(list)` once around the menu list, the same
 * shape as `NavCountsSlot`, so the app owns the permission check and the request: the app passes the real list only to an actor allowed to
 * read it and an empty list to everyone else. The shell draws one greyed, non-navigable row per entry and never names an app permission.
 * Absent slot → no rows, the behaviour before the slot.
 */
export type UndeclaredMenusSlot = { Read: ComponentType<{ children: (list: readonly UndeclaredMenu[]) => ReactNode }> };
export type PlatformSlots = { analysisActions?: AnalysisActionsSlot; scopeControl?: ScopeControlSlot; contextBar?: ReactNode; topBarTools?: ReactNode; features?: FeatureSlot; plannedSpaces?: readonly PlannedSpace[]; notifications?: NotificationsSlot; vocCompose?: VocComposeSlot; homeTodo?: HomeTodoSlot; navCounts?: NavCountsSlot; spaceNavSection?: SpaceNavSectionSlot; accessRequest?: AccessRequestSlot; sidebarNotice?: ReactNode; undeclaredMenus?: UndeclaredMenusSlot };
export type LinkOptions = { params?: Record<string, string>; /** A value may be a list for a repeated page key of the destination: one pair per item, in order. */ page?: Record<string, string | readonly string[] | null>; global?: Partial<GlobalContext>; returnTo?: boolean };
/**
 * Read `kind` first (06 §22, ADR-0158). `link`: the destination is registered. `none`: this assembly does not register it — draw no fixed entry,
 * show a recorded destination as plain text, never as a permission reason, and never build a URL from the id.
 */
export type LinkResolution = {
  kind: 'link';
  href: string;
  /** False when the signed-in user lacks the target's permission or, for a space menu, space entry. A global utility menu is permission only. Display only — never a permission proof. */
  allowed: boolean;
  /** Requested page keys the target menu does not register; they are not in `href`. */
  droppedPageKeys: string[];
  /** Required destination conditions absent from this link's carried address. Reported only for an allowed destination. */
  missingRequired?: readonly QueryMissing[];
} | { kind: 'none'; href: null; allowed: false; droppedPageKeys: [] };

export type ObjectLinkOptions = Pick<LinkOptions, 'returnTo' | 'page' | 'global'>;
export type ObjectSelectionLinkOptions = ObjectLinkOptions & {
  /** Source output key whose single selected value opens the object. */
  objectOutput?: string;
};
export type ObjectLink = Extract<LinkResolution, { kind: 'link' }> & { menuId: string; label: Text };

/** An analysis selection a link could not carry, by dimension, with why: no inbound declaration, more than one match, another Scope or the address length. */
export type DroppedSelection = { dimension: string; reason: 'noInbound' | 'ambiguous' | 'scope' | 'length' };
/** Selection-aware links also report dropped dimensions. `tooLong` has no href, even after every carried selection is dropped. */
export type SelectionLinkResolution =
  | (Extract<LinkResolution, { kind: 'link' }> & {
    droppedSelections?: readonly DroppedSelection[];
    /** Opaque proof for the carried selections on this action. Forward it to `navigate` when activating the link. */
    proof?: CarryProof;
  })
  | Extract<LinkResolution, { kind: 'none' }>
  | { kind: 'tooLong'; href: null; allowed: false; droppedPageKeys: []; droppedSelections: readonly DroppedSelection[] };
export type ObjectSelectionLink = Exclude<SelectionLinkResolution, { kind: 'none' }> & Pick<ObjectLink, 'menuId' | 'label'>;

/**
 * The full platform value the shell, the platform components and the app read through `useHostPlatform()` (`@ap/kernel/host`, ADR-0076).
 * Menus see the narrow `MenuPlatform` of the same runtime value, so a change to a shell-only field never breaks a menu.
 */
export type HostPlatform = {
  queryDraft: QueryDraft;
  queryHistory: QueryHistory;
  queryHistoryStore?: QueryHistoryStore;
  /** Host-only (never on `MenuPlatform`, ADR-0076). Not the feature-bridge `savedViewsSlot`, which is a sidebar slot. */
  savedViewStore?: SavedViewStore;
  /**
   * People search for menus: the host store's `searchPeople`, one identity per store; `undefined` without a store, and then a
   * menu offers only the people it already knows.
   */
  searchPeople?: PeopleSearch;
  /** Host-only share-snapshot port, when the assembly provides one. */
  shareSnapshotStore?: ShareSnapshotStore;
  /** Whether the main browser address uses the state store (ADR-0180). */
  addressStateMode: boolean;
  /** State mode only. Returns the absolute short address after acknowledgement, or the absolute v1 address when it exceeds the store limit. Rejects on failure or navigation. */
  ensureAddressStored?: () => Promise<string>;
  /** `drillGap`: a later drill step has a value while an earlier one is empty (06 §6.4 format error); menu queries stay closed.
   * `autoApplyingDefault`: an opted-in first entry is still waiting for its applied address. */
  queryPolicy: { ready: boolean; idle: boolean; drillGap: boolean; missing: readonly QueryMissing[]; autoApplyingDefault?: boolean };
  equipmentAxes: readonly EquipmentAxisDescriptor[];
  registry: Registry;
  /** The server port. Menus read it for the console and audit ports and the session-bound generation of the my-activity bridge; the query hooks are the usual route. */
  adapter: PlatformAdapter;
  location: PlatformLocation;
  absoluteUrl: (url: string) => string;
  url: string;
  /** `url` plus the hidden page pairs (ADR-0105): the identity of the applied state. Equal to `url` when the entry carries no hidden pair. Host-only. */
  appliedUrl: string;
  /** Host-only presentation state for the main screen; board and pane expansion stays in the shell's memory. */
  detailExpanded: boolean;
  /** Same-entry replace, never held by the unsaved guard. No-op on platform screens and panes. */
  setDetailExpanded: (on: boolean) => void;
  /** Host-only: the settings window is open over the main screen, which stays as it is (ADR-0191). Always false in a pane and on an unresolved share link. */
  settingsOpen: boolean;
  /**
   * Opens the window as one Back step at the same address, or closes it: by Back where opening made that step, also after a reload, else in place.
   * The screen under it does not arrive again and its unsaved input is not asked about. No-op in a pane and on an unresolved share link.
   */
  setSettingsOpen: (on: boolean) => void;
  pathname: string;
  route: RouteMatch | null;
  /**
   * The platform-owned screen the main screen shows instead of a Registry route (`'share'` under `/share`), else null.
   * On it `route` and `contractError` are null, the main Context is empty, and nothing is recorded as a visit, a resume URL or a menu usage event. Read-only; always null in a pane.
   */
  platformScreen: 'share' | null;
  /** Ephemeral notice for the main screen's current share arrival. */
  arrivalNotice: { kind: 'share'; issuedAt: number } | null;
  contractError: ContractError | null;
  metricInit: MetricInit;
  global: GlobalContext;
  page: Pair[];
  extras: Pair[];
  pageParam: (key: string) => string | null;
  /** Every value of a page key in address order; `[]` when absent. At most one for a key that is not in the menu's `repeatedPageKeys`. Includes hidden keys. */
  pageParams: (key: string) => string[];
  pageNavigation: PageNavigation;
  /**
   * `keepFragment` preserves the main address's fragment on an opted-in `replace`.
   * `guard` (host only, #2061): this `replace` is held by the unsaved-edit guard like a push (ADR-0115) — for a replace that leaves the menu screen,
   * such as a legacy `/board` fallback replace. Without it a `replace` is never held.
   * `run` (host only): a step that must happen only if the move does, such as checking that an old `/board` address is still the accepted arrival. It runs once, after a confirmed leave and just before the write; returning `false` cancels the move, and so does a history move it makes itself, which stays with its focus request (reported as `NavMovedUnderWrite`).
   * `onShown` (host only, main screen): runs once this address is the one shown: after the accepted write, also when a question came first, or at once where it is shown already. Not for a move that is refused, given up at the question or dropped by the browser; a `PlatformLocation` without `readState` cannot tell a dropped one.
   */
  navigate: (url: string, options?: { replace?: boolean; keepFragment?: boolean; focus?: PageFocus; via?: MainUsageVia; carryProof?: CarryProof; guard?: boolean; run?: () => boolean; onShown?: () => void; onRefused?: () => void; onCancelled?: () => void }) => boolean;
  setGlobal: (patch: Partial<GlobalContext>, options?: { replace?: boolean; silent?: boolean }) => void;
  /** A value may be a list for a `repeatedPageKeys` key (one pair per item; more than one value on another key throws `RangeError`); `[]` and null remove the key. A hidden key is written to a new history entry (or `replace`) whose address is unchanged. */
  setPage: (patch: Record<string, string | readonly string[] | null>, options?: {
    replace?: boolean; focus?: PageFocus;
    /** Keep selection undo through a display-only page replacement. */
    preserveSelectionUndo?: boolean;
    /**
     * Pure pre-write admission check evaluated after any unsaved-edit guard confirm and just before the history write.
     * Returning `false` writes nothing and suppresses `onWritten`. So does a history move made meanwhile, which is reported.
     */
    canWrite?: () => boolean;
    /**
     * Runs once when this write reaches the address: at once for a free write, after the confirm for one the unsaved-edit
     * guard holds. Never for a write the person keeps out («머무르기»), one dropped while another is held, a refused write, or
     * one that changes nothing. Ties what a move does on the screen (close a panel, open the next) to the write itself.
     */
    onWritten?: () => void;
  }) => void;
  resetContext: () => void;
  /** `resolveLink(...).href` as a string, for a destination the assembly guarantees (a menu of the same package, `linkTargets.required`). Throws `RegistryError` for an unregistered id (06 §22). */
  linkTo: (menuId: string, options?: LinkOptions) => string;
  /** What a menu needs to draw a link honestly: whether the destination is registered (`kind`), whether the user may open it and which page keys were dropped. Never throws for an unregistered id. */
  resolveLink: (menuId: string, options?: LinkOptions) => LinkResolution;
  /** Registered destinations for this object, in Registry order, excluding this menu (06 §22). */
  objectLinks: (object: { kind: string; id: string }, options?: ObjectLinkOptions) => ObjectLink[];
  /** Resolves a link with the current screen's eligible analysis selections (06 §22). */
  resolveSelectionLink: (menuId: string, options?: LinkOptions) => SelectionLinkResolution;
  /** Registered object destinations with eligible analysis selections, in Registry order, excluding this menu (06 §22). */
  objectSelectionLinks: (object: { kind: string; id: string }, options?: ObjectSelectionLinkOptions) => ObjectSelectionLink[];
  /**
   * Reports a render failure the route error boundary contained and returns the correlation id to show
   * (06 §4). Fire-and-forget: a rejected or throwing adapter is swallowed. Only the matched route's
   * identity fields go out — no URL, Context value or stack.
   */
  reportError: (error: unknown) => string;
  /** Host-only: `reportError` for a shell region failing beside a healthy screen. Same report, but the pending arrival focus of the screen stays. */
  reportShellError: (error: unknown) => string;
  returnTarget: () => string;
  /** Accepted `returnTo`: that menu's label and its leading drill values. Otherwise an openable parent (or home), an empty trail and no reverted Context. Accepted origins report changed global Context keys. `href` equals `returnTarget()` (06 §22, ADR-0025). */
  returnOrigin: () => ReturnOrigin;
  session: Session;
  user: SessionUser;
  /** Bumps whenever the adapter announces a change; part of every query identity. */
  revision: number;
  /** Host-only: the current visit of this screen. Compare with ===; call `isCurrent()` in async continuations. */
  visit: ScreenVisit;
  /** Host-only write guard for the rendered adapter, session and revision. Reads the live generation when called. */
  isCurrentGeneration: () => boolean;
  /** App-wide refresh counters per endpoint: a write bumps what it invalidates and mounted queries refetch (ADR-0054). */
  refreshEpochs: RefreshEpochs;
  /** Provider-owned write attempts for host hooks. */
  writeAttempts: WriteAttemptStore;
  can: (permission: Permission | ModuleScopedId) => boolean;
  /** Menu permission ∧ space entry, independent of URL generation and route parameters. False for an id this assembly does not register. */
  canOpen: (menuId: string) => boolean;
  /** Menus of the sidebar space the user may enter: menu permission ∧ space entry (06 §9.1). Empty when sidebarSpace is null. */
  visibleMenus: MenuEntry[];
  /** Permission-granted menus of global utility groups. Includes navHidden, the same inclusion as visibleMenus. */
  globalMenus: MenuEntry[];
  /** Menus of one space with granted permission; [] when the space is unknown or entry is denied. */
  menusInSpace: (spaceId: SpaceId) => MenuEntry[];
  /** Registration order; enterable and with at least one permission-visible menu. Global menus are not included. */
  accessibleSpaces: readonly SpaceDef[];
  /** The matched route's space — even when entry is denied; null on unmatched routes and on global-utility menus. */
  currentSpace: SpaceDef | null;
  /** currentSpace when accessible, else the first accessible space, else null. Throws only when the registry declares no spaces. */
  sidebarSpace: SpaceDef | null;
  /** Last admitted URL in this tab for a space, re-validated on every read. Null when missing or rejected. */
  spaceResume: (spaceId: SpaceId) => { menuId: string; href: string } | null;
  /** Rebuilds a recent visit's link with the current global Context and only that menu's own stored page state (06 §6.4, #3504). Null when invalid or not openable. */
  recentHref: (visit: Pick<Recent, 'menuId' | 'url'>) => string | null;
  /** Last screen, then openable home, then first openable sidebar menu (06 §9.1). `recorded`: the last screen's address as it was left; `href` carries the present conditions. */
  spaceEntry: (spaceId: SpaceId) => { menuId: string; href: string; resumed: boolean; recorded?: string } | null;
  /** No-op when spaceId is the current space or has no entry; else push spaceEntry. */
  switchSpace: (spaceId: SpaceId) => void;
  scope: ScopeState;
  /** Host-only copy proof tied to the generation that started the screen's Scope check. */
  scopeGeneration: HostPlatform['isCurrentGeneration'];
  /** Re-runs Scope validation for the requested scope after an `error` (no automatic retry in the Kernel, #167). */
  retryScope: () => void;
  lastScope: string | null;
  favorites: string[];
  toggleFavorite: (menuId: string) => void;
  /** Latest recent visits at call time (a stable function, ADR-0076 supplement #824). Read it in an event handler; render with `useRecentVisits()`. */
  readRecent: () => readonly Recent[];
  /** An allocated ID can belong to a toast omitted by the stack's overflow policy. */
  toast: (text: string, options?: ToastOptions) => number;
  dismissToast: (id: number) => void;
  /** Pauses (`true`) or resumes (`false`) a toast's remaining auto-dismiss time. */
  holdToast: (id: number, held: boolean) => void;
  defaultRangeTo: string | null;
  slots: PlatformSlots;
  /** = `slots.homeTodo ?? null`, raised for menus (ADR-0076). */
  homeTodo: HomeTodoSlot | null;
  setPaletteOpen: (open: boolean) => void;
  /** The business-system switcher takes part in the same arrival-focus gate as the palette (ADR-0032). Open state and sessions: `useOverlayState()`. */
  setSwitcherOpen: (open: boolean) => void;
  /** Opens the shell's Scope selector from a page body (a Scope gate's `Scope 선택`, #1938); one stable channel per Provider. */
  scopeSelector: ScopeSelectorRequest;
  /** `'main'` for the URL-bound screen, `'pane'` inside a `PaneScreenProvider` (ADR-0049). Read-only. */
  screenMode: 'main' | 'pane';
  /** The pane's id in a pane, null on the main screen. */
  paneId: string | null;
  /** The pane's caption (`칸 N · 메뉴`) the board passes to its `PaneScreenProvider`; null on the main screen. Read-only. */
  paneLabel: string | null;
};

/**
 * What a menu page sees through `usePlatform()` (ADR-0076): the same runtime value as `HostPlatform`, narrowed to the menu contract.
 * A field a menu needs that is missing here moves up from `HostPlatform`; a menu never imports `@ap/kernel/host`.
 */
export type MenuPlatform = Pick<HostPlatform, 'route' | 'url' | 'pathname' | 'absoluteUrl' | 'location' | 'global' | 'page' | 'pageParam' | 'pageParams' | 'setGlobal' | 'setPage' | 'resetContext' | 'linkTo' | 'resolveLink' | 'returnOrigin' | 'objectLinks' | 'resolveSelectionLink' | 'objectSelectionLinks' | 'session' | 'user' | 'revision' | 'can' | 'canOpen' | 'scope' | 'toast' | 'dismissToast' | 'registry' | 'adapter' | 'favorites' | 'toggleFavorite' | 'accessibleSpaces' | 'spaceEntry' | 'homeTodo' | 'searchPeople'> & {
  /** Main-screen replacements can opt into retaining the address fragment. */
  navigate: (url: string, options?: Omit<NonNullable<Parameters<HostPlatform['navigate']>[1]>, 'guard' | 'run' | 'onShown' | 'onRefused' | 'onCancelled'>) => boolean;
};

/** Context items named by return notifications, separate from menu capabilities. */
export type ReturnContextKey = ContextKey | 'scope';
export const RETURN_CONTEXT_LABELS: Record<ReturnContextKey, Text> = {
  ...CONTEXT_LABELS,
  scope: { ko: 'Scope', en: 'Scope' },
};

/** Where a destination's return control goes, including the origin menu name and drill trail (06 §22, ADR-0025). */
export type ReturnOrigin = {
  href: string;
  menuLabel: Text;
  trail: { label: Text; value: string; valueLabel?: string }[];
  revertedContext: ReturnContextKey[];
  /** True only when `href` is a `returnTo` that passed `safeReturnTo` and `canOpen`; parent/home fallbacks are false. */
  accepted: boolean;
  /** True when the current main history entry proves this return address. Absence means false. */
  recorded?: boolean;
  /** Space label of the accepted origin menu; null for a fallback or a global-menu origin. */
  spaceLabel: Text | null;
  /** Whether the accepted origin and destination are in the same Registry space. */
  sameSpace?: boolean;
};

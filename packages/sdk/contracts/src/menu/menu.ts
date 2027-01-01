import type { AnalysisSelectionShape, PanelBinding, PanelDeclaration } from './panels.js';
import type { MenuChartFields } from './chart-fields.js';
import type { Text } from '../i18n.js';
import type { PageConditions } from './page-conditions.js';
import type { GlobalContext, Pair } from '../links/url.js';
import type { ModuleScopedId } from '../host/host.js';

/**
 * Menu manifest metadata (docs/06 §5): menus declare, the shell consumes. Field names are Candidates.
 * Render bindings (icon, page component) are React-bound and live in the kernel's MenuEntry.
 */
export type ContextKey = 'time' | 'roomNames' | 'line' | 'prcGroup' | 'condition' | 'selection' | 'lot' | 'ppid' | 'recipe' | 'metric';
/**
 * Context keys bound to one Site (kernel.md §6): a Scope change clears them and a scope-free endpoint may not apply them.
 * The code source of the list; mock adapter and Kernel read it, the platform API pins a local copy against `vocab.json`.
 */
export const SITE_BOUND_CONTEXT_KEYS: readonly ContextKey[] = ['roomNames', 'line', 'prcGroup', 'condition', 'selection', 'lot', 'recipe', 'ppid'];
/** apply = direct query filter · reference = carried/visible, not a query filter · unsupported = preserved, not applied */
export type Capability = 'apply' | 'reference' | 'unsupported';
/**
 * A manifest's `context` record: every key `unsupported` except the ones the menu declares (06 §5). Returns a new object per call.
 * The base Record lists every ContextKey, so a new key fails typecheck here once instead of in every menu.
 */
export function contextCapabilities(declared: Partial<Record<ContextKey, Capability>> = {}): Record<ContextKey, Capability> {
  return {
    time: 'unsupported', roomNames: 'unsupported', line: 'unsupported', prcGroup: 'unsupported', condition: 'unsupported', selection: 'unsupported',
    lot: 'unsupported', ppid: 'unsupported', recipe: 'unsupported', metric: 'unsupported', ...declared,
  };
}
/** Base flags for a manifest. Saved views follow the Registry default unless explicitly declared. */
export const NO_FEATURES = Object.freeze({ export: false, annotate: false, compare: false });
export type PageType = 'overview' | 'analysis' | 'management' | 'catalog' | 'workflow';
declare const brand: unique symbol;
type Brand<Name extends string> = string & { readonly [brand]: Name };
/**
 * Menu vocabulary is open (ADR-0072): the app declares its groups, spaces and menu permissions and `createRegistry` checks them at startup.
 * The brand keeps a plain string, or an id of another kind, out of these slots at compile time. A module group is `<moduleId>:<name>` (ADR-0053).
 */
export type GroupId = Brand<'GroupId'>;
export type SpaceId = Brand<'SpaceId'>;
/** A permission a menu app declares; the platform's own are `KernelPermission`. */
export type MenuPermission = Brand<'MenuPermission'>;
/** A carry set the app declares (`createRegistry({ carrySets })`); menus join one with `MenuMeta.carrySet`. */
export type CarrySetId = Brand<'CarrySetId'>;
/** Identity casts that keep the literal, so an app derives narrow types from its own declarations. Shape checks belong to `createRegistry`. */
export const groupId = <const S extends string>(id: S) => id as S & GroupId;
export const spaceId = <const S extends string>(id: S) => id as S & SpaceId;
export const menuPermission = <const S extends string>(id: S) => id as S & MenuPermission;
export const carrySetId = <const S extends string>(id: S) => id as S & CarrySetId;
/**
 * Page keys that stay in the URL when the user moves between member menus of one set, in any space or outside every space (ADR-0081 decision 4 as replaced by #1099b, 06 §6.4 exception).
 * Set identity, not overlapping key names, decides propagation; two sets may reuse a key name. The registry rejects an unknown or duplicate set id, a global key, a key listed twice
 * and a member menu that does not declare every key in `pageKeys`. Listing `returnTo` makes the set return-aware (ADR-0081 UX-10, #760): the way back survives moves between members
 * (a link inside the set only carries it, never mints or replaces it), `PlatformPage` draws the return row for an accepted `returnTo`, and last-screen/recents never store it.
 */
export type CarrySetDef = { id: CarrySetId; pageKeys: readonly string[] };
/** Sidebar-visible group set + entry permission (06 §9.1). Groups declare membership via GroupDef.space, menus never do. */
export type SpaceDef = {
  id: SpaceId;
  label: Text;
  /** Optional second line under the system name in lists that describe systems (launcher card, switcher row). Short places show the label only. Registry rejects an empty ko or en string when present. */
  subtitle?: Text;
  /** One-line purpose on the platform-home card (ADR-0028). Registry rejects an empty ko or en string. */
  description: Text;
  /** Entry permission; absent means every signed-in user (analytics). */
  permission?: Permission;
  /** Landing menu inside this space whose path has no `:param`. */
  homeMenuId: string;
  /**
   * How the shell presents Scope for this space (#1251). Absent or `'default'`: the space's `scopeControl` component in the sidebar, else the analytics `ScopeSelector` chip in the page title row (#2727).
   * `'hidden'`: no analytics `ScopeSelector` fallback; a component the app's `scopeControl.For` returns still renders, otherwise nothing is drawn. Presentation only, no ACL or query change.
   * The registry refuses `'hidden'` on a space with any menu that has `requiresScope: true`. A menu in a hidden space must not use a Scope-requiring endpoint or action (the registry does not see them; the app's integration test checks endpoints only — actions are not checked automatically).
   */
  scopePresentation?: 'default' | 'hidden';
  /**
   * Present (`true`): the server registers this business system as a feedback-tracked system at startup (ADR-0110 decision 5). Absent: not registered automatically (it may still be registered by hand).
   * Declaration only: no ACL, query or UI change, and the link never grants permission (ADR-0068 decision 1). The registry refuses any value but `true`.
   */
  feedbackTracking?: true;
};
/** Permissions the platform's own features judge, whatever app is assembled — emitted to `vocab.json` for servers outside this workspace (#674). Canonical order. */
export const KERNEL_PERMISSIONS = ['platform:view', 'notice:view', 'voc:view', 'console:access', 'features:access'] as const;
export type KernelPermission = typeof KERNEL_PERMISSIONS[number];
export type Permission = KernelPermission | MenuPermission;

/** Every grant a menu needs, primary first (`permission` AND each `additionalPermissions` entry). Module menus carry a `<module>:<action>` primary and no extras; their string passes through unchanged. */
export function menuPermissions(menu: { readonly permission: string; readonly additionalPermissions?: readonly Permission[] }): readonly Permission[] {
  return [menu.permission as Permission, ...(menu.additionalPermissions ?? [])];
}

/** Explicit alternative to a drill step's implicit default basis. */
export type DrillBasis = { id: string; label: string | ((lang: keyof Text) => string) };

/** One drill step: a page key plus the name the path bar shows (06 §6.4, ADR-0025). */
export type DrillLevel = {
  key: string;
  label: Text;
  /** Display text for the raw page value in the current language. */
  valueLabel?: (value: string, lang: keyof Text) => string;
  bases?: readonly DrillBasis[];
  /**
   * Single page key for the selected alternative. Required when `bases` is non-empty.
   * Keep it registered after removing the last alternative so old links and views recover one level up.
   */
  basisKey?: string;
};

/** One selectable axis set of a menu's Condition (`MenuMeta.conditionPresets`, 06 §6.4, ADR-0083). `axes` are equipment axis ids. */
export type ConditionPreset = { id: string; label: Text; axes: readonly string[] };

/** One sidebar sub-item of a menu (`MenuMeta.navViews`). */
export type NavView = { id: string; label: Text; page: Readonly<Record<string, string>> };

/** Display names for a declared page key and its known wire values (e.g. attached screen info in VOC, #4694). */
export type PageKeyLabel = {
  label: Text;
  values?: Readonly<Record<string, Text>>;
};

export type MenuMeta = {
  /** Additional search terms for the command palette, including acronyms and alternate spellings. */
  searchAliases?: readonly string[];
  /** Optional one-line description between the result name and its Registry path. */
  paletteDescription?: Text;
  /** Optional panel declarations; createRegistry validates and indexes them (#2433). */
  panels?: readonly PanelDeclaration[];
  /** A link from another menu may fill `key` with a selection of this dimension and shape (ADR-0175/0176, 06 §22). */
  analysisSelectionInbound?: readonly { key: string; dimension: string; shape: AnalysisSelectionShape; label?: Text }[];
  /** Registered panels rendered within this menu, with read-only input bindings. */
  lentPanels?: readonly PanelBinding[];
  /** Measures and breakdowns (기준) a user may chart from settings in this menu's panel menu; createRegistry validates them (#2761). */
  chartFields?: MenuChartFields;
  id: string;
  group: GroupId;
  label: Text;
  description: Text;
  /** Route pattern; `:name` segments become params. A manifest declares its legacy path here; `createRegistry` hands out the canonical path (`/{space}/{menu-slug}` + the same `:param` segments, ADR-0093) and moves the legacy one to `aliases`. */
  path: string;
  /** Extra route patterns that still open this menu (legacy paths, ADR-0093). Same `:param` count as `path`. Output of `createRegistry` holds the manifest path here when it differs from the canonical one. */
  aliases?: readonly string[];
  permission: Permission;
  /** Application capability for scoped reads. The Registry carries this metadata alongside the Kernel permission. */
  requiredCapability?: {
    readonly id: string;
    /** Set when the screen renders its own scope picker. The default location is the sidebar. */
    readonly scopePicker?: 'page';
    /** Opt in to a capability request on a blocked menu and supply its localized labels. */
    readonly requestOnMenuDenial?: { readonly label: Text; readonly roleRequired: Text };
  };
  /** Further grants the actor must also hold (AND with `permission`, never OR). Platform vocabulary only: the registry rejects an empty list, a repeat of the primary or another entry, an unknown grant and any list on a module menu (ADR-0053 keeps one permission). Read access through `menuPermissions`. */
  additionalPermissions?: readonly Permission[];
  /** Carry set this menu belongs to (`createRegistry({ carrySets })`). Absent → nothing is carried to or from this menu. */
  carrySet?: CarrySetId;
  /** Scope must be selected and server-validated before this page queries data. */
  requiresScope: boolean;
  context: Record<ContextKey, Capability>;
  /** Initial period in whole hours for time-applying menus; positive integer so boundaries stay on whole seconds. Absent = 24 (§6.3). */
  defaultPeriodHours?: number;
  /** Analysis defaults to Apply; other archetypes default to live. The address remains the applied query. */
  query?:
    | { mode: 'live' }
    | {
        mode: 'apply';
        /** Apply the default period on a bare first entry. The main screen tries the personal default Saved View first. */
        autoApplyDefault?: boolean;
        /** With autoApplyDefault, fill only the missing period on a first entry carrying legacy conditions. */
        applyPeriodOnLegacyEntry?: boolean;
        required?: {
          context?: readonly ContextKey[];
          /** At least one of these applied Context keys must be present. Explicit empty sets count. */
          anyContext?: readonly ContextKey[];
          page?: readonly { key: string; label: Text }[];
        };
      };
  /** The menu screen registers Saved View support with useSavedViewSupport. */
  savedViews?: 'screen';
  /** This menu's screen has a timeline whose wheel, drag and keys a person can set in personal settings. Absent = none. */
  chartKeys?: true;
  pageType: PageType;
  /** Candidate: declarative page-owned conditions; absent preserves legacy behavior (§5/§6.4). */
  pageConditions?: PageConditions;
  features: { export: boolean; /** Defaults on for Apply analysis menus. */ savedView?: boolean; annotate: boolean; compare: boolean; /** The menu can be shown in an analysis-board pane (ADR-0049). Absent = false. */ board?: boolean };
  /** Registered page-owned URL keys (§6.1). Only these survive on this route besides globals/extras. */
  pageKeys: readonly string[];
  /** Optional display labels for declared `pageKeys` and their known wire values (e.g. attached screen info in VOC, #4694). Each key must be a declared `pageKeys` entry. */
  pageKeyLabels?: Readonly<Record<string, PageKeyLabel>>;
  /**
   * Subset of `pageKeys` that a deliberate global-Context change clears (e.g. the result-set page index).
   * The kernel drops them from the page pairs in the SAME navigation as `setGlobal`/`resetContext`.
   * History traversal (popstate, `navigate`, Back/Forward) never clears them — restored entries are exact (§6.4).
   */
  contextResetKeys?: readonly string[];
  /**
   * Subset of `pageKeys` that may appear more than once: a collection written as one URL pair per item, order kept (§6.1).
   * Every other page key still rejects a duplicate (`duplicate_page_key`). A repeated key may also be a carry-set key or a `contextResetKeys` entry.
   */
  repeatedPageKeys?: readonly string[];
  /**
   * Subset of `pageKeys` the main screen keeps out of the address bar (§6.1, ADR-0105). The Kernel holds them in the history entry's state and rewrites the
   * address without them; share links and saved menu views carry them. A hidden key may also be repeated, a carry-set key or a `contextResetKeys` entry.
   * A pane has no address bar, so there they are ordinary page state.
   */
  hiddenPageKeys?: readonly string[];
  /**
   * Which declared page key holds each of the menu's subjects (#1429): `{ equipment: 'drillEquipment' }`. The menu names the kind (an identifier,
   * e.g. `equipment`, `process`, `lot`); a consumer reads the kinds it knows and ignores the rest. Each value is a `pageKeys` entry that is
   * single-valued (not in `repeatedPageKeys`). The shell passes the key's current value to `AnalysisActionsProps.subject`, so a platform feature never
   * hard-codes a menu's key name. Absent = the menu names no subject.
   */
  subjectPageKeys?: Readonly<Record<string, string>>;
  /** Display-only inbound destinations (06 §22). Each kind uses one path param or single-value page key. */
  opensObject?: Readonly<Record<string, { param: string; pageKey?: never } | { pageKey: string; param?: never }>>;
  /** Opt into the page header's object links. true reads subjectPageKeys; param reads the current route. */
  subjectLinks?: Readonly<Record<string, true | { param: string }>>;
  /**
   * Ids of the other menus this menu links to (06 §22, ADR-0158; field names Candidate). Only menu ids: no Context, page or path value, no carried key,
   * no permission. `required`: the menu's main flow breaks without it — `createRegistry` rejects an unregistered one unless `linkTargetCheck: 'report'`.
   * `optional`: may be absent; its links resolve to `kind: 'none'`. Unregistered targets of either list appear in `registry.missingLinkTargets`.
   * Absent = nothing is checked. A module menu cannot declare it.
   */
  linkTargets?: { required?: readonly string[]; optional?: readonly string[] };
  /** Id-only metricId is completed from PUBLISHED_METRICS. Every other menu rejects it as metric_pair_incomplete. */
  initializesMetric?: boolean;
  /** Other names users call this menu, matched by the command palette after the menu name and before group/system names (ko/en lists, blanks ignored; spaces and case do not matter). Absent = none. The platform keeps no synonym dictionary: the menu owns its vocabulary (#1943). */
  keywords?: { ko?: readonly string[]; en?: readonly string[] };
  /** Detail/destination routes are reachable through Context Links, not the sidebar. */
  navHidden?: boolean;
  /** Omit the menu from regular sidebar sections while keeping search, favorites and recent visits. */
  sidebarHidden?: boolean;
  /**
   * Sub-items drawn under this menu's sidebar row (expanded sidebar only; 06 §8, ADR-0081). Each view links to this menu with its `page` preset.
   * Each preset has at least one key; keys must be declared `pageKeys`, not a carry-set page key (those follow the current screen) and not `focus`; ids are unique
   * within the menu; labels are non-blank ko/en; a `navHidden` menu has none. A view is current when every preset key equals the URL's page value.
   * Views are not palette entries and not favorite/recent targets.
   */
  navViews?: readonly NavView[];
  /**
   * Axis sets the menu can view its Condition through (06 §6.4, ADR-0083; field names Candidate). A preset narrows only what the menu
   * sends and what identifies its query: the global Condition, the URL `equipmentGroup`, pane copy and history stay whole.
   * At least 2 presets with unique ids, non-blank ko/en labels and non-empty `axes`; needs `conditionPreset`, and `context.condition` is `apply` or `reference`.
   * Each axis id must exist in the app's `equipmentAxes` (the Provider checks it).
   */
  conditionPresets?: readonly ConditionPreset[];
  /** The page key that holds the active preset id and the default id. An absent value infers the first preset covering the Condition's axes (else the default); an unknown explicit id uses the default. The key must be a declared `pageKeys` entry. */
  conditionPreset?: { key: string; default: string };
  /** Parent menu for breadcrumb/active-nav on detail routes. */
  parent?: string;
  /** Group's representative destination for the home group cards (08; field name Candidate, 06 §5). Exactly one per group. */
  primary?: boolean;
  /**
   * Ordered in-page drill (06 §6.4, ADR-0025). Each level key must also be a `pageKey` and a `contextResetKey`.
   * One or more levels, no upper bound (ADR-0063). `returnTo` is not a level key. Values stay page-owned and are not promoted to global Context.
   * `resetKeys` (field name Candidate): other `pageKeys` entries bound to the drill path (e.g. a picked row). A `setPage` write that changes
   * a level value or its basis drops them in the SAME navigation (one history entry), so enter, breadcrumb and `goTo` all clear them.
   * A reset key the same patch sets explicitly keeps that value. Writes that leave all level values and bases unchanged drop nothing.
   * History traversal (popstate, `navigate`, Back/Forward) never clears them — restored entries are exact (§6.4). Each entry must be a
   * declared `pageKeys` entry, not a level key, basis key or `returnTo`; it need not be a `contextResetKeys` entry.
   */
  drill?: {
    levels: readonly DrillLevel[];
    resetKeys?: readonly string[];
    /** Other `pageKeys` entries whose value shows another view of the same step (e.g. its source rows). «최근 본 화면» lists each view as a screen of its own. A `setPage` that changes the value of these keys only keeps the scroll place. Opening or previewing a menu view drops each one the view does not hold. */
    viewKeys?: readonly string[];
    /** Name of the view that `page` shows by its `viewKeys`; nothing for the plain step. «최근 본 화면» and the name of a tab say it after the steps, also while the menu is not on screen. */
    viewLabel?: (page: readonly Pair[], lang: keyof Text) => string | undefined;
    /** Availability of a declared alternative for the candidate page and applied Context. The server also checks every request. */
    isBasisAvailable?: (levelKey: string, basisId: string, context: GlobalContext, can: (permission: Permission | ModuleScopedId) => boolean, page: readonly Pair[]) => boolean;
  };
};

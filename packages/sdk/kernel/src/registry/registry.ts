import { registerPanels, type RegisteredPanel } from './panels';
import { registerLentPanels, type RegisteredLentPanel } from './lent-panels';
import { registerChartFields } from './chart-fields';
import { registerPageConditions } from './page-conditions';
import { singleValuePageKeyRoles } from './page-key-roles';
import { PRESENTATION_KEYS } from '../links/detail-expansion';
import { storedAppAddress } from '../context/location';
import type { ComponentType, LazyExoticComponent, ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { ADDRESS_STATE_KEY, GLOBAL_KEYS, KERNEL_PERMISSIONS, LOGIN_ATTEMPT_KEY, parseQuery, requiredContextError, RETURN_TO_KEY, menuPermissions, type CarrySetDef, type CarrySetId, type ContextKey, type GroupId, type HostFeature, type HierarchySource, type MenuMeta, type MenuPermission, type ModuleScopedId, type ModuleScreenProps, type PageType, type Permission, type SavedViewSupport, type SpaceDef, type SpaceId, type Text } from '@ap/contracts';
import { isIdShape, isObjectKindShape, isPermissionShape } from './shapes';

/** docs/06 §5: menus declare, the shell consumes. Metadata lives in @ap/contracts; this adds the React bindings. */
export type PageProps = { params: Record<string, string> };

export type PlatformMenuEntry = MenuMeta & {
  icon: LucideIcon;
  /** Use `screenModule` for a shared screen import, or React `lazy` for a Suspense-backed component. */
  component?: LazyExoticComponent<ComponentType<PageProps>>;
  /**
   * Starts optional code imports for this menu. On the startup address, a legacy preload runs during session assembly.
   * With `screenModule`, startup fetch-only hints may run during assembly, and this supplemental callback runs only
   * after the Host checks the current session, address and permission. A permitted `PlatformLink` rest starts the
   * managed import and this callback after about 50 ms. The Host suppresses failures of the returned download promises
   * until the code is needed. Keep these callbacks free of data requests and navigation (Kernel contract §5).
   */
  preload?: () => readonly Promise<unknown>[];
  /** Stable support for an auto-Apply Saved View menu, available before its screen mounts. */
  savedViewSupport?: SavedViewSupport;
  /** Transient page keys to drop when applying or previewing a saved view changes Context or drill. */
  savedViewResetKeys?: readonly string[];
  /** A stable module-level Source builds the menu-owned, Context-independent hierarchy source. */
  navTree?: {
    label: Text;
    Source: ComponentType<{ children: (source: HierarchySource) => ReactNode }>;
    mode?: 'drill' | 'tree';
    /** Endpoint IDs whose declared write invalidation also refreshes this hierarchy. */
    refreshOn?: readonly string[];
    /** A menu-owned action shown after an answered empty search. */
    EmptySearchAction?: ComponentType;
    levelIcon?: (kind: string) => ComponentType<{ className?: string }> | undefined;
    currentNodeId?: (location: { menuId: string; params: Record<string, string>; page: (key: string) => string | null }) => string | null;
  };
  module?: undefined;
  moduleScreen?: undefined;
};

/**
 * A menu a module brings (ADR-0053): open vocabulary, prefixed with `module`. `moduleScreen` is rendered with
 * `{ params, host }` (the shell's ModuleScreen); it has no `component` but still counts as implemented.
 */
export type ModuleMenuEntry = Omit<MenuMeta, 'group' | 'permission' | 'savedViews'> & {
  savedViews?: undefined;
  navTree?: undefined;
  module: string;
  group: ModuleScopedId;
  permission: ModuleScopedId;
  icon: LucideIcon;
  component?: undefined;
  preload?: undefined;
  savedViewSupport?: undefined;
  savedViewResetKeys?: undefined;
  moduleScreen: ComponentType<ModuleScreenProps>;
  /** Host features the module declared (`requires` ∪ `optional`) that this host provides; `mountModule` fills it. */
  moduleFeatures?: readonly HostFeature[];
  /** The manifest's `config` keys with the values the assembly gave; `mountModule` fills it. */
  moduleConfig?: Readonly<Record<string, string>>;
};

export type MenuEntry = PlatformMenuEntry | ModuleMenuEntry;

export function isImplementedMenu(menu: MenuEntry): boolean {
  return Boolean(menu.component || menu.moduleScreen);
}

/** Group ids a menu can name: one the app declares or a module-prefixed id. */
export type AnyGroupId = GroupId | ModuleScopedId;

type GroupBase = {
  label: Text;
  icon: LucideIcon;
  /** `null` is a global utility. Required, not optional, so omission cannot skip the space check (06 §9.1). */
  space: SpaceId | null;
  /** In the expanded sidebar, omit the section label when only one visible menu remains. */
  hideLabelWhenSingle?: boolean;
};
export type PlatformGroupDef = GroupBase & { id: GroupId; module?: undefined };
export type ModuleGroupDef = GroupBase & { id: ModuleScopedId; module: string };
export type GroupDef = PlatformGroupDef | ModuleGroupDef;

/**
 * `viaAlias` is true when the pathname matched a legacy alias instead of the menu's canonical path (ADR-0093). `params` always use the canonical path's parameter names.
 * `aliasPage` is the page-key preset of a retired menu's address (`createRegistry({ retiredMenus })`); the redirect adds the keys the address does not hold.
 */
export type RouteMatch = { menu: MenuEntry; params: Record<string, string>; viaAlias: boolean; aliasPage?: Readonly<Record<string, string>> };

/**
 * A menu id an assembly no longer registers, and the menu that now opens in its place (#2330). Stored references to the id (board panes,
 * recent visits, favorites) and its addresses open `successor`, with `page` added where the stored address does not hold that key. The
 * retired id is not registered, so it is never recorded in usage or recent visits.
 */
export type RetiredMenu = {
  id: string;
  /** A registered menu id. Not another retired id: chains are not followed. */
  successor: string;
  /** Page keys of `successor` the old menu stood for (for example a View). Keys the stored address already holds are kept. */
  page?: Readonly<Record<string, string>>;
  /**
   * Old addresses besides the derived one, with the successor's `:param` count (e.g. the old manifest path). The Registry already adds
   * `/{successor's space}/{slug of id}`, the canonical path the id had in that space (ADR-0093).
   */
  paths?: readonly string[];
};

/**
 * The successor of a retired menu id: the menu to open, the page keys it adds, and the id's old addresses (declared `paths` first, then the
 * derived one), which carry the old route parameter names a stored screen of the id uses.
 */
export type MenuSuccessor = { menu: MenuEntry; page: Readonly<Record<string, string>>; paths: readonly string[] };

/**
 * `search` (`''` or `?…`) with the `page` pairs whose keys it does not hold appended; the pairs it holds are kept as they are.
 * A retired menu's preset on redirects, recent visits and board panes (#2330).
 */
export function withPagePreset(search: string, page: Readonly<Record<string, string>> | undefined): string {
  const entries = Object.entries(page ?? {});
  if (entries.length === 0) return search;
  const body = search.startsWith('?') ? search.slice(1) : search;
  const held = new Set(body.split('&').filter(Boolean).map(pair => {
    const eq = pair.indexOf('=');
    const name = eq === -1 ? pair : pair.slice(0, eq);
    try { return decodeURIComponent(name.replace(/\+/g, ' ')); } catch { return name; }
  }));
  const added = entries.filter(([key]) => !held.has(key)).map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`);
  if (added.length === 0) return search;
  return `?${[body, ...added].filter(Boolean).join('&')}`;
}

export type Registry = {
  panels: (menuId: string) => readonly RegisteredPanel[];
  lentPanels: (receivingMenuId: string) => readonly RegisteredLentPanel[];
  panelsReading: (key: string) => readonly RegisteredPanel[];
  panelsWriting: (key: string) => readonly RegisteredPanel[];
  groups: readonly GroupDef[];
  menus: readonly MenuEntry[];
  spaces: readonly SpaceDef[];
  /** The app's declared carry sets (page keys that follow the user between member menus, any space). */
  carrySets: readonly CarrySetDef[];
  /** Every permission a menu or space may name: the kernel's, then the app's declared ones, in declaration order. The one runtime list for selects and validators. */
  permissions: readonly Permission[];
  groupById: (id: AnyGroupId) => GroupDef;
  spaceById: (id: SpaceId) => SpaceDef;
  /** Space of the menu's group — membership lives on the group, never on the menu. Null when the group is a global utility (06 §9.1). */
  spaceOf: (menu: MenuEntry) => SpaceDef | null;
  /** Carry set the menu joined with `carrySet`, or null. Independent of the menu's space. */
  carrySetOf: (menu: MenuEntry) => CarrySetDef | null;
  menuById: (id: string) => MenuEntry;
  /** True when this assembly registers a menu with this id; unlike `menuById` it never throws. */
  has: (menuId: string) => boolean;
  /** The menu that opens in place of a retired id (`createRegistry({ retiredMenus })`, #2330), or null when the id is not retired. Never throws. */
  successorOf: (menuId: string) => MenuSuccessor | null;
  /** All retired IDs in declaration order. Supplied by createRegistry; optional for existing Registry implementations. */
  readonly retiredMenuIds?: readonly string[];
  /**
   * Declared missing `linkTargets` (06 §22, ADR-0158), followed by any additional missing lending sources. With the default check only
   * `optional` entries appear (an unregistered `required` one is rejected); with `linkTargetCheck: 'report'` both do.
   */
  missingLinkTargets: readonly MissingLinkTarget[];
  /** Inbound destinations indexed once at assembly, in Registry order (06 §22). */
  objectDestinations: (kind: string) => readonly MenuEntry[];
  /** The menu at the platform home path, declared by `platformHomeMenuId`. Null when the app has no space-less `/` menu. */
  platformHome: MenuEntry | null;
  matchRoute: (pathname: string) => RouteMatch | null;
  /** The href in canonical path form (ADR-0093): a legacy alias path becomes the menu's canonical path; search is kept byte for byte, plus a retired menu's page preset for keys it does not hold. Anything else is returned as is. */
  canonicalHref: (href: string) => string;
  /**
   * Registry-dependent half of the URL contract (kept out of @ap/contracts — it needs the Registry; platform-packages.md §3).
   * Entry URL for “back”, or null. Registered non-detail menu, query parses for that menu.
   * Returns the original string so the entry URL is not rewritten.
   */
  safeReturnTo: (value: string | null) => string | null;
};

/** One declared link target the Registry does not hold (`Registry.missingLinkTargets`). */
export type MissingLinkTarget = { menuId: string; target: string; level: 'required' | 'optional' };

export class RegistryError extends Error {}

const namespaceOf = (permission: string): string => {
  const [namespace = ''] = permission.split(':');
  return namespace;
};
const KERNEL_NAMESPACES = new Set<string>(KERNEL_PERMISSIONS.map(namespaceOf));
/** True when `id` is the namespace of a kernel permission; a module id may not take one. `createRegistry` also reserves the namespaces of the app's declared permissions. */
export const isKernelNamespace = (id: string) => KERNEL_NAMESPACES.has(id);

const BOARD_ROOT = 'board';
const SHARE_ROOT = 'share';
const RESERVED_MENU_ROOTS = new Set([BOARD_ROOT, SHARE_ROOT]);
/** Roots the platform itself serves; a space id may not take one (ADR-0093). The app adds its own menu roots through `createRegistry`'s `reservedRoots`. */
const RESERVED_PLATFORM_ROOTS = new Set([...RESERVED_MENU_ROOTS, 'api', 'auth']);
/** Path segment derived from a menu id: `:` → `-`, camelCase → kebab-case, lower-case. */
export const menuSlug = (id: string) => id.replace(/:/g, '-').replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();

const segments = (path: string) => path.split('/').filter(Boolean);
const isParam = (seg: string) => seg.startsWith(':');

/** The analysis board's reserved path (docs/16 §7). A platform screen, not a Registry route; no menu may take it or live under it. */
export const BOARD_PATH = `/${BOARD_ROOT}` as const;
/** What an error report carries as its menu id when the board itself failed (`ClientErrorReport.menuId`). `createRegistry` refuses it as a menu id. */
export const BOARD_REPORT_ID = BOARD_ROOT;
/** True for `/board` itself, with or without a trailing slash. Deeper paths are not the board. */
export const isBoardPath = (pathname: string) => pathname.replace(/\/+$/, '') === BOARD_PATH;

export const SHARE_PATH = `/${SHARE_ROOT}` as const;
/** The reserved namespace includes malformed share routes so they can answer the same unavailable screen. */
export const isSharePath = (pathname: string) => pathname === SHARE_PATH || pathname.startsWith(SHARE_PATH + '/');

/**
 * Validates the declared IA once and returns the lookup functions the kernel and shell use
 * (docs/integration/platform-packages.md §5). Throws RegistryError on any violation.
 */
const RESERVED_PAGE_KEYS = [...PRESENTATION_KEYS, ADDRESS_STATE_KEY, LOGIN_ATTEMPT_KEY] as const;

export function createRegistry({ spaces, groups, menus: menusIn, permissions: declared = [], carrySets = [], platformHomeMenuId, reservedRoots = [], linkTargetCheck = 'enforce', endpoints = [], retiredMenus = [] }: { /** Endpoint ownership declarations used by pageConditions sources; no lookup or permission grant. */ endpoints?: readonly { id: string; menuId: string }[]; spaces: readonly SpaceDef[]; groups: readonly GroupDef[]; menus: readonly MenuEntry[]; /** The app's menu permissions. Omit when the menus use only kernel permissions. */ permissions?: readonly MenuPermission[]; /** The app's carry sets. Omit when no page key follows the user between menus. */ carrySets?: readonly CarrySetDef[]; /** Id of the menu at the platform home path. Required when a space-less menu declares `/`. */ platformHomeMenuId?: string; /** Roots the app serves outside the Registry (its menu roots, e.g. `voc`); a space id may not take one. Added to the platform's own `board`, `share`, `api` and `auth`. */ reservedRoots?: readonly string[]; /** `'report'` lists unregistered `linkTargets.required` in `missingLinkTargets` instead of rejecting them — only for a Registry that holds just its own menus (package tests, a start kit before other menus are added). A deployed assembly omits it (06 §22, ADR-0158). */ linkTargetCheck?: 'enforce' | 'report'; /** Menu ids this assembly no longer registers and the menu that opens in their place (#2330). Omit when no menu was retired. */ retiredMenus?: readonly RetiredMenu[] }): Registry {
  const fail = (message: string): never => { throw new RegistryError(message); };
  // Runtime config can hold non-strings the brand does not stop: check the shape before the namespace is taken.
  if (linkTargetCheck !== 'enforce' && linkTargetCheck !== 'report') fail(`linkTargetCheck must be "enforce" or "report"`);
  for (const p of declared) if (!isPermissionShape(p)) fail(`Declared permission "${String(p)}" must be "<namespace>:<action>" without whitespace or ? # & /`);
  for (const root of reservedRoots) if (!isIdShape(root)) fail(`Reserved root "${String(root)}" must be non-empty without whitespace or ? # & /`);
  const permissions: readonly Permission[] = [...KERNEL_PERMISSIONS, ...declared];
  const reserved = new Set<string>(permissions.map(namespaceOf));
  const isPlatformPermission = (value: string) => (permissions as readonly string[]).includes(value);
  const seenPermissions = new Set<string>();
  for (const p of declared) {
    if ((KERNEL_PERMISSIONS as readonly string[]).includes(p)) fail(`Declared permission "${p}" duplicates a kernel permission`);
    if (seenPermissions.has(p)) fail(`Duplicate declared permission "${p}"`);
    seenPermissions.add(p);
  }
  const carrySetByIdMap = new Map<CarrySetId, CarrySetDef>();
  for (const c of carrySets) {
    if (!isIdShape(c?.id)) fail(`Carry set id "${String(c?.id)}" must be non-empty without whitespace or ? # & /`);
    if (carrySetByIdMap.has(c.id)) fail(`Duplicate carry set id "${c.id}"`);
    carrySetByIdMap.set(c.id, c);
    if (!Array.isArray(c.pageKeys)) fail(`Carry set "${c.id}" pageKeys must be a list`);
    const seenCarried = new Set<string>();
    for (const key of c.pageKeys) {
      if (!isIdShape(key)) fail(`Carry set "${c.id}" page key "${String(key)}" must be non-empty without whitespace or ? # & /`);
      if (RESERVED_PAGE_KEYS.some(reservedKey => reservedKey === key)) fail(`Carry set "${c.id}" page key "${key}" is reserved for the platform`);
      if (GLOBAL_KEYS.has(key)) fail(`Carry set "${c.id}" page key "${key}" collides with a global Context key`);
      if (seenCarried.has(key)) fail(`Carry set "${c.id}" page key "${key}" is declared twice`);
      seenCarried.add(key);
    }
  }
  const spaceByIdMap = new Map<SpaceId, SpaceDef>();
  for (const s of spaces) {
    if (!isIdShape(s.id)) fail(`Space id "${String(s.id)}" must be non-empty without whitespace or ? # & /`);
    if (RESERVED_PLATFORM_ROOTS.has(s.id) || reservedRoots.includes(s.id)) fail(`Space id "${s.id}" is a reserved platform root`);
    if (s.permission !== undefined && !isPlatformPermission(s.permission)) fail(`Space "${s.id}" permission "${s.permission}" is not a platform permission (kernel or declared)`);
    if (spaceByIdMap.has(s.id)) fail(`Duplicate space id "${s.id}"`);
    spaceByIdMap.set(s.id, s);
  }
  const byId = new Map<string, MenuEntry>();
  for (const m of menusIn) {
    if (m.id === BOARD_REPORT_ID) fail(`Menu id "${m.id}" is reserved for the analysis board`);
    if (byId.has(m.id)) fail(`Duplicate menu id "${m.id}"`);
    byId.set(m.id, m);
  }
  // Retired ids (#2330): checked against the input menus; their addresses become aliases of the successor below.
  if (!Array.isArray(retiredMenus)) fail('retiredMenus must be a list');
  const retiredById = new Map<string, RetiredMenu>();
  const retiredBySuccessor = new Map<string, RetiredMenu[]>();
  for (const r of retiredMenus) {
    if (!isIdShape(r?.id)) fail(`Retired menu id "${String(r?.id)}" must be non-empty without whitespace or ? # & /`);
    if (r.id === BOARD_REPORT_ID) fail(`Retired menu id "${r.id}" is reserved for the analysis board`);
    if (byId.has(r.id)) fail(`Retired menu "${r.id}" is still registered`);
    if (retiredById.has(r.id)) fail(`Duplicate retired menu id "${r.id}"`);
    const successor = byId.get(r.successor) ?? fail(`Retired menu "${r.id}" successor "${String(r.successor)}" is not a registered menu`);
    if (r.page !== undefined && (typeof r.page !== 'object' || r.page === null || Array.isArray(r.page))) fail(`Retired menu "${r.id}" page must be an object`);
    for (const [key, value] of Object.entries(r.page ?? {})) {
      if (!(successor.pageKeys ?? []).includes(key)) fail(`Retired menu "${r.id}" page key "${key}" is not a page key of "${successor.id}"`);
      // A hidden key lives in history state, not the address the redirect keeps (hiddenState.ts): a preset could not reach it.
      if ((successor.hiddenPageKeys ?? []).includes(key)) fail(`Retired menu "${r.id}" page key "${key}" is a hidden page key of "${successor.id}"`);
      if (typeof value !== 'string' || value === '') fail(`Retired menu "${r.id}" page key "${key}" needs a non-empty string value`);
    }
    if (r.paths !== undefined && !Array.isArray(r.paths)) fail(`Retired menu "${r.id}" paths must be a list`);
    for (const path of r.paths ?? []) if (typeof path !== 'string' || !path.startsWith('/')) fail(`Retired menu "${r.id}" path "${String(path)}" must start with /`);
    retiredById.set(r.id, r);
    retiredBySuccessor.set(successor.id, [...(retiredBySuccessor.get(successor.id) ?? []), r]);
  }
  const aliasPages = new Map<string, Readonly<Record<string, string>>>();
  const retiredPaths = new Map<string, readonly string[]>();
  const groupIds = new Set<string>();
  const groupSpace = new Map<AnyGroupId, SpaceId | null>();
  const groupOwner = new Map<AnyGroupId, string | undefined>();
  for (const g of groups) {
    if (groupIds.has(g.id)) fail(`Duplicate group id "${g.id}"`);
    if (g.space !== null && !spaceByIdMap.has(g.space)) fail(`Group "${g.id}" uses undeclared space "${g.space}"`);
    if (!isIdShape(g.id)) fail(`Group id "${String(g.id)}" must be non-empty without whitespace or ? # & /`);
    if (g.module === undefined) {
      if (g.id.includes(':')) fail(`Group "${g.id}" has no module and is not a platform group id (no ":" allowed)`);
    } else {
      if (!g.id.startsWith(`${g.module}:`)) fail(`Group "${g.id}" of module "${g.module}" needs the "${g.module}:" prefix`);
      if (reserved.has(g.module)) fail(`Group "${g.id}" module "${g.module}" is a reserved platform namespace`);
    }
    groupIds.add(g.id);
    groupSpace.set(g.id, g.space);
    groupOwner.set(g.id, g.module);
  }
  // Canonical paths (ADR-0093): a menu in a space lives at /{space}/{menu-slug} + its manifest's :param segments; the manifest path becomes a legacy alias.
  const slugs = new Map<string, string>();
  const menus: MenuEntry[] = menusIn.map(input => {
    const analysis = input.pageType === 'analysis';
    const query = input.query ?? (analysis ? { mode: 'apply' as const } : undefined);
    const savedView = input.features.savedView ?? (analysis && query?.mode === 'apply');
    const resolved = query === input.query && savedView === input.features.savedView
      ? input : { ...input, query, features: { ...input.features, savedView } };
    const m = registerPageConditions(resolved, { carried: input.carrySet === undefined ? [] : carrySetByIdMap.get(input.carrySet)?.pageKeys ?? [], endpoints, fail });
    const space = groupSpace.get(m.group) ?? null;
    const params = segments(m.path).filter(isParam);
    // A retired id's addresses: its declared paths, plus the canonical path it had in the successor's space.
    const oldPaths = (retiredBySuccessor.get(m.id) ?? []).flatMap(r => {
      const paths = [...(r.paths ?? []), ...(space === null ? [] : ['/' + [space, menuSlug(r.id), ...params].join('/')])];
      if (r.page !== undefined && Object.keys(r.page).length > 0) for (const path of paths) aliasPages.set(`${m.id}\u0000${path}`, r.page);
      retiredPaths.set(r.id, paths);
      return paths;
    });
    const declaredAliases = [...(m.aliases ?? []), ...oldPaths];
    const own = [m.path, ...declaredAliases];
    for (const path of own) {
      const root = segments(path)[0];
      if (root !== undefined && RESERVED_MENU_ROOTS.has(root)) {
        const owner = root === BOARD_ROOT ? `the analysis board (${BOARD_PATH})` : `share links (${SHARE_PATH})`;
        fail(`Menu "${m.id}" path "${path}" is reserved for ${owner}`);
      }
    }
    for (const path of declaredAliases) if (segments(path).filter(isParam).length !== params.length) fail(`Menu "${m.id}" alias "${path}" must have the same parameters as its path`);
    if (space === null) {
      const clash = own.find(path => spaceByIdMap.has(segments(path)[0] as SpaceId));
      if (clash !== undefined) fail(`Menu "${m.id}" path "${clash}" starts with a space id; space-less paths may not use a space's root`);
      return (oldPaths.length > 0 ? { ...m, aliases: declaredAliases } : m) as MenuEntry;
    }
    const slug = menuSlug(m.id);
    if (!isIdShape(slug)) fail(`Menu "${m.id}" slug "${slug}" must be non-empty without whitespace or ? # & /`);
    const slugKey = `${space}/${slug}`;
    const sameSlug = slugs.get(slugKey);
    if (sameSlug !== undefined) fail(`Menus "${sameSlug}" and "${m.id}" in space "${space}" have the same slug "${slug}"`);
    slugs.set(slugKey, m.id);
    const canonical = '/' + [space, slug, ...params].join('/');
    const aliases = [...declaredAliases, ...(m.path === canonical ? [] : [m.path])];
    return { ...m, path: canonical, ...(aliases.length > 0 ? { aliases } : {}) } as MenuEntry;
  });
  byId.clear();
  for (const m of menus) byId.set(m.id, m);
  const treeGroups = new Set<AnyGroupId>();
  const shapes = new Map<string, string>();
  for (const m of menus) {
    if (!groupIds.has(m.group)) fail(`Menu "${m.id}" uses undeclared group "${m.group}"`);
    if (m.module === undefined) {
      if (!isPlatformPermission(m.permission)) fail(`Menu "${m.id}" has no module and permission "${m.permission}" is not a platform permission (kernel or declared)`);
      if ((m as { moduleScreen?: unknown }).moduleScreen !== undefined) fail(`Menu "${m.id}" carries a moduleScreen but no module`);
    } else {
      if (!m.permission.startsWith(`${m.module}:`)) fail(`Menu "${m.id}" of module "${m.module}" permission "${m.permission}" needs the "${m.module}:" prefix`);
      if (isPlatformPermission(m.permission)) fail(`Menu "${m.id}" of module "${m.module}" permission "${m.permission}" is a reserved platform permission`);
      if (reserved.has(m.module)) fail(`Menu "${m.id}" module "${m.module}" is a reserved platform namespace`);
    }
    if (m.linkTargets !== undefined) {
      if (m.module !== undefined) fail(`Menu "${m.id}" of module "${m.module}" cannot declare linkTargets (module contract 1, ADR-0053)`);
      if (typeof m.linkTargets !== 'object' || m.linkTargets === null || Array.isArray(m.linkTargets)) fail(`Menu "${m.id}" linkTargets must be an object`);
      const listed = new Set<string>();
      for (const level of ['required', 'optional'] as const) {
        const targets = m.linkTargets[level];
        if (targets === undefined) continue;
        if (!Array.isArray(targets)) fail(`Menu "${m.id}" linkTargets.${level} must be a list`);
        const seen = new Set<string>();
        for (const target of targets) {
          if (!isIdShape(target)) fail(`Menu "${m.id}" linkTargets.${level} entry "${String(target)}" must be a menu id (non-empty, without whitespace or ? # & /)`);
          if (seen.has(target)) fail(`Menu "${m.id}" linkTargets.${level} target "${target}" is listed twice`);
          if (listed.has(target)) fail(`Menu "${m.id}" linkTargets target "${target}" is both required and optional`);
          seen.add(target);
        }
        for (const target of seen) listed.add(target);
      }
    }
    if (m.additionalPermissions !== undefined) {
      if (m.module !== undefined) fail(`Menu "${m.id}" of module "${m.module}" cannot declare additionalPermissions (one permission per module menu, ADR-0053)`);
      if (!Array.isArray(m.additionalPermissions) || m.additionalPermissions.length === 0) fail(`Menu "${m.id}" additionalPermissions must be a non-empty list`);
      const needed = new Set<string>();
      for (const extra of menuPermissions(m)) {
        if (!isPermissionShape(extra) || !isPlatformPermission(extra)) fail(`Menu "${m.id}" additional permission "${String(extra)}" is not a platform permission (kernel or declared)`);
        if (needed.has(extra)) fail(`Menu "${m.id}" permission "${extra}" is listed twice`);
        needed.add(extra);
      }
    }
    if (groupOwner.get(m.group) !== m.module) fail(`Menu "${m.id}" and its group "${m.group}" belong to different modules`);
    if (m.parent !== undefined) {
      const parent = byId.get(m.parent) ?? fail(`Menu "${m.id}" has unknown parent "${m.parent}"`);
      // Breadcrumbs and returnTarget link to the parent without params, so a parent route must not need any.
      if (segments(parent.path).some(isParam)) fail(`Menu "${m.id}" has parent "${parent.id}" whose route needs parameters`);
      // A parent whose group is undeclared is reported by the parent's own iteration; only compare known spaces.
      const parentSpace = groupSpace.get(parent.group);
      if (parentSpace !== undefined && parentSpace !== groupSpace.get(m.group)) fail(`Menu "${m.id}" parent "${parent.id}" is in another space`);
    }
    for (const key of RESERVED_PAGE_KEYS) {
      if (m.pageKeys.includes(key) || m.hiddenPageKeys?.includes(key) || m.navViews?.some(view => Object.hasOwn(view.page, key))) {
        fail(`Menu "${m.id}" key "${key}" is reserved for the platform`);
      }
    }
    if (m.defaultPeriodHours !== undefined && (!Number.isInteger(m.defaultPeriodHours) || m.defaultPeriodHours <= 0 || m.context.time !== 'apply')) fail(`Menu "${m.id}" defaultPeriodHours must be a positive integer on a time-applying menu`);
    const clash = m.pageKeys.find(k => GLOBAL_KEYS.has(k));
    if (m.features.savedView === true && m.query?.mode !== 'apply') fail(`Menu "${m.id}" savedView requires query.mode: 'apply' with time: 'apply': saved views use the Apply query toolbar; remove features.savedView for a live menu`);
    // Manifest support decides before the screen mounts whether first entry waits for the personal default view (#2502); a mismatched id would silently drop it.
    if (m.savedViewSupport && m.savedViewSupport.menuId !== m.id) fail(`Menu "${m.id}" savedViewSupport.menuId "${m.savedViewSupport.menuId}" must equal the menu id "${m.id}"`);
    // Read the raw field independently: the public module entry type prohibits screen registration,
    // while runtime validation still needs to reject untyped module declarations that violate it.
    const savedViews = (m as { savedViews?: unknown }).savedViews;
    const isModuleMenu = 'module' in m && m.module !== undefined;
    if (savedViews !== undefined && savedViews !== 'screen') fail(`Menu "${m.id}" savedViews must be 'screen'`);
    if (m.savedViewSupport && savedViews === 'screen') fail(`Menu "${m.id}" cannot declare both savedViewSupport and savedViews: 'screen'; choose one`);
    if (savedViews === 'screen' && isModuleMenu) fail(`Module menu "${m.id}" cannot declare savedViews: 'screen'; module screens cannot register Saved View support`);
    if (savedViews === 'screen' && m.features.savedView !== true) fail(`Menu "${m.id}" savedViews: 'screen' requires resolved features.savedView: true`);
    if (m.query && m.query.mode !== 'apply' && m.query.mode !== 'live') fail(`Menu "${m.id}" query.mode must be 'apply' or 'live'`);
    if (m.query?.mode === 'live') {
      const raw = m.query as Record<string, unknown>;
      const applyOnly = ['autoApplyDefault', 'applyPeriodOnLegacyEntry', 'required'].filter(field => raw[field] !== undefined);
      if (applyOnly.length > 0) fail(`Menu "${m.id}" live query cannot declare Apply-only field(s) ${applyOnly.map(field => `"${field}"`).join(', ')}; use query.mode: 'apply' or remove them`);
    }
    if (m.query?.mode === 'apply') {
      if (m.context.time !== 'apply') {
        const optOut = m.pageType === 'analysis' ? "; declare query: { mode: 'live' } to opt out" : '';
        fail(`Menu "${m.id}" apply mode requires time: 'apply'${optOut}`);
      }
      const { required } = m.query;
      const contextError = requiredContextError(required?.context ?? [], m.context);
      if (contextError) {
        const detail = contextError.replace(/^required Context ([\s\S]*) must be applied$/, 'required Context "$1" must be applied');
        fail(`Menu "${m.id}" ${detail}`);
      }
      const anyContext = required?.anyContext;
      if (anyContext !== undefined) {
        const prefix = `Menu "${m.id}" required.anyContext`;
        if (!Array.isArray(anyContext) || anyContext.length === 0) fail(`${prefix} must be a nonempty list`);
        if (new Set(anyContext).size !== anyContext.length) fail(`${prefix} must not repeat keys`);
        if (anyContext.includes('time')) fail(`${prefix} cannot include "time"`);
        const overlap = anyContext.find(key => required?.context?.includes(key));
        if (overlap !== undefined) fail(`${prefix} key "${overlap}" is already required in context`);
        const error = requiredContextError(anyContext, m.context);
        if (error) fail(`${prefix}: ${error}`);
      }
      for (const { key, label } of required?.page ?? []) {
        if (anyContext && key === 'required.anyContext') fail(`Menu "${m.id}" required page key "${key}" is reserved for the alternative Context requirement`);
        if (!m.pageKeys.includes(key) || !label?.ko?.trim() || !label?.en?.trim()) fail(`Menu "${m.id}" required page "${key}" needs a declared key and nonempty labels`);
      }
    }
    if (m.features.savedView === true && !m.savedViewSupport && savedViews !== 'screen') {
      if (isModuleMenu) fail(`Module menu "${m.id}" resolves features.savedView: true but has no Saved View support; opt out with features: { ...NO_FEATURES, savedView: false } or query: { mode: 'live' }`);
      fail(`Menu "${m.id}" resolves features.savedView: true and must provide savedViewSupport or declare savedViews: 'screen'; opt out with features: { ...NO_FEATURES, savedView: false } or query: { mode: 'live' }`);
    }
    if (clash) fail(`Menu "${m.id}" page key "${clash}" collides with a global Context key`);
    for (const [field, keys] of [['repeatedPageKeys', m.repeatedPageKeys], ['hiddenPageKeys', m.hiddenPageKeys]] as const) {
      if (keys === undefined) continue;
      if (!Array.isArray(keys)) fail(`Menu "${m.id}" ${field} must be a list`);
      const seen = new Set<string>();
      for (const key of keys) {
        if (!m.pageKeys.includes(key)) fail(`Menu "${m.id}" ${field} key "${String(key)}" is not a declared page key`);
        if (seen.has(key)) fail(`Menu "${m.id}" ${field} key "${key}" is declared twice`);
        seen.add(key);
      }
    }
    if (m.subjectPageKeys !== undefined) {
      if (typeof m.subjectPageKeys !== 'object' || m.subjectPageKeys === null || Array.isArray(m.subjectPageKeys)) fail(`Menu "${m.id}" subjectPageKeys must be an object`);
      for (const [kind, key] of Object.entries(m.subjectPageKeys)) {
        if (!isObjectKindShape(kind)) fail(`Menu "${m.id}" subjectPageKeys kind "${kind}" must be an identifier`);
        if (!m.pageKeys.includes(key)) fail(`Menu "${m.id}" subjectPageKeys ${kind} key "${String(key)}" is not a declared page key`);
        if (m.repeatedPageKeys?.includes(key)) fail(`Menu "${m.id}" subjectPageKeys ${kind} key "${key}" cannot be a repeated page key`);
      }
    }
    const menuCarrySet = m.carrySet === undefined ? undefined : carrySetByIdMap.get(m.carrySet) ?? fail(`Menu "${m.id}" uses undeclared carry set "${String(m.carrySet)}"`);
    if (m.analysisSelectionInbound !== undefined && m.module !== undefined) fail(`Menu "${m.id}" cannot declare analysisSelectionInbound (module contract 1, ADR-0053)`);
    for (const field of ['opensObject', 'subjectLinks'] as const) {
      const declaration = m[field];
      if (declaration === undefined) continue;
      if (m.module !== undefined) fail(`Menu "${m.id}" cannot declare ${field} (module contract 1, ADR-0053)`);
      if (typeof declaration !== 'object' || declaration === null || Array.isArray(declaration)) fail(`Menu "${m.id}" ${field} must be an object`);
      for (const [kind, value] of Object.entries(declaration)) {
        const invalid = (): never => fail(`Menu "${m.id}" invalid ${field} declaration for kind "${kind}"`);
        if (!isObjectKindShape(kind)) invalid();
        if (field === 'subjectLinks' && value === true) {
          if (!Object.hasOwn(m.subjectPageKeys ?? {}, kind)) invalid();
          continue;
        }
        if (typeof value !== 'object' || value === null || Array.isArray(value) || Object.keys(value).length !== 1) invalid();
        const selector = value as { param?: unknown; pageKey?: unknown };
        const params = routeParamNames(m.path);
        if (Object.hasOwn(selector, 'param')) {
          if (typeof selector.param !== 'string' || !params.includes(selector.param)) invalid();
          if (field === 'opensObject' && params.length !== 1) invalid();
        } else if (field === 'opensObject' && Object.hasOwn(selector, 'pageKey')) {
          const key = selector.pageKey;
          if (typeof key !== 'string' || GLOBAL_KEYS.has(key) || !m.pageKeys.includes(key) || params.length !== 0
            || m.repeatedPageKeys?.includes(key) || m.hiddenPageKeys?.includes(key) || key === RETURN_TO_KEY || menuCarrySet?.pageKeys.includes(key)) invalid();
        } else invalid();
      }
    }
    const missingCarried = (menuCarrySet?.pageKeys ?? []).find(k => !m.pageKeys.includes(k));
    if (missingCarried) fail(`Menu "${m.id}" does not declare carry set "${menuCarrySet?.id}" page key "${missingCarried}" in pageKeys`);
    if (m.chartKeys !== undefined && m.chartKeys !== true) fail(`Menu "${m.id}" chartKeys must be true when present`);
    if (m.navTree !== undefined) {
      if (m.module !== undefined || m.navHidden || m.navViews !== undefined) fail(`Menu "${m.id}" navTree cannot coexist with module, navHidden or navViews`);
      if (typeof m.navTree.label?.ko !== 'string' || !m.navTree.label.ko.trim() || typeof m.navTree.label?.en !== 'string' || !m.navTree.label.en.trim()) fail(`Menu "${m.id}" navTree needs nonempty ko and en labels`);
      if (treeGroups.has(m.group)) fail(`Group "${m.group}" may declare only one navTree`);
      treeGroups.add(m.group);
    }
    // Sidebar sub-items: preset keys are the menu's own page keys, never carried or `focus`; ids unique (06 §8).
    if (m.navViews !== undefined) {
      if (m.navHidden && m.navViews.length > 0) fail(`Menu "${m.id}" is navHidden and cannot declare navViews`);
      const carriedKeys = menuCarrySet?.pageKeys ?? [];
      const viewIds = new Set<string>();
      for (const view of m.navViews) {
        if (typeof view.id !== 'string' || view.id.trim() === '') fail(`Menu "${m.id}" navView id must not be blank`);
        if (viewIds.has(view.id)) fail(`Menu "${m.id}" navView id "${view.id}" is duplicated`);
        viewIds.add(view.id);
        if (typeof view.label?.ko !== 'string' || view.label.ko.trim() === '' || typeof view.label?.en !== 'string' || view.label.en.trim() === '') fail(`Menu "${m.id}" navView "${view.id}" needs nonempty ko and en labels`);
        if (Object.keys(view.page).length === 0) fail(`Menu "${m.id}" navView "${view.id}" needs at least one preset key`);
        for (const key of Object.keys(view.page)) {
          if (key === 'focus') fail(`Menu "${m.id}" navView "${view.id}" preset key "focus" cannot be a view key`);
          if (!m.pageKeys.includes(key)) fail(`Menu "${m.id}" navView "${view.id}" preset key "${key}" is not a declared pageKeys entry`);
          if (carriedKeys.includes(key)) fail(`Menu "${m.id}" navView "${view.id}" preset key "${key}" is a carry set page key`);
        }
      }
    }
    // Condition presets narrow the menu's projection only; the page key holds the active id (06 §6.4, ADR-0083).
    if (m.conditionPresets !== undefined || m.conditionPreset !== undefined) {
      const presets = m.conditionPresets;
      const holder = m.conditionPreset;
      if (presets === undefined || holder === undefined) fail(`Menu "${m.id}" conditionPresets and conditionPreset must be declared together`);
      else {
        if (presets.length < 2) fail(`Menu "${m.id}" conditionPresets needs at least 2 presets, found ${presets.length}`);
        const presetIds = new Set<string>();
        for (const preset of presets) {
          if (typeof preset.id !== 'string' || preset.id.trim() === '') fail(`Menu "${m.id}" condition preset id must not be blank`);
          if (presetIds.has(preset.id)) fail(`Menu "${m.id}" condition preset id "${preset.id}" is duplicated`);
          presetIds.add(preset.id);
          if (typeof preset.label?.ko !== 'string' || preset.label.ko.trim() === '' || typeof preset.label?.en !== 'string' || preset.label.en.trim() === '') fail(`Menu "${m.id}" condition preset "${preset.id}" needs nonempty ko and en labels`);
          if (preset.axes.length === 0) fail(`Menu "${m.id}" condition preset "${preset.id}" needs at least one axis`);
        }
        if (!presetIds.has(holder.default)) fail(`Menu "${m.id}" conditionPreset default "${holder.default}" is not a declared preset id`);
        if (!m.pageKeys.includes(holder.key)) fail(`Menu "${m.id}" conditionPreset key "${holder.key}" is not a declared pageKeys entry`);
        if (m.drill?.levels.some(level => level.basisKey === holder.key)) fail(`Menu "${m.id}" conditionPreset key "${holder.key}" is a drill basisKey`);
        if (m.context.condition !== 'apply' && m.context.condition !== 'reference') fail(`Menu "${m.id}" conditionPresets need a condition capability of apply or reference`);
      }
    }
    const foreignReset = (m.contextResetKeys ?? []).find(k => !m.pageKeys.includes(k));
    if (foreignReset) fail(`Menu "${m.id}" contextResetKey "${foreignReset}" is not a declared pageKeys entry`);
    if (m.pageKeyLabels) {
      for (const [key, entry] of Object.entries(m.pageKeyLabels)) {
        if (!m.pageKeys.includes(key)) fail(`Menu "${m.id}" pageKeyLabels key "${key}" is not a declared pageKeys entry`);
        if (typeof entry.label?.ko !== 'string' || entry.label.ko.trim() === '' || typeof entry.label?.en !== 'string' || entry.label.en.trim() === '') {
          fail(`Menu "${m.id}" pageKeyLabels key "${key}" needs nonempty ko and en labels`);
        }
        if (entry.values) {
          for (const [value, text] of Object.entries(entry.values)) {
            if (typeof text?.ko !== 'string' || text.ko.trim() === '' || typeof text?.en !== 'string' || text.en.trim() === '') {
              fail(`Menu "${m.id}" pageKeyLabels key "${key}" value "${value}" needs nonempty ko and en labels`);
            }
          }
        }
      }
    }
    const foreignViewReset = m.savedViewResetKeys?.find(key => !m.pageKeys.includes(key));
    if (foreignViewReset !== undefined) fail(`Menu "${m.id}" savedViewResetKey "${foreignViewReset}" is not a declared pageKeys entry`);
    // Drill levels are page keys and contextResetKeys, at least one, never returnTo (06 §6.4, ADR-0063).
    if (m.drill) {
      const levels = m.drill.levels;
      if (levels.length < 1) fail(`Menu "${m.id}" drill needs at least 1 level, found ${levels.length}`);
      const seen = new Set<string>();
      for (const level of levels) {
        if (seen.has(level.key)) fail(`Menu "${m.id}" drill level key "${level.key}" is duplicated`);
        seen.add(level.key);
        if (!m.pageKeys.includes(level.key)) fail(`Menu "${m.id}" drill level key "${level.key}" is not a declared pageKeys entry`);
        if (!(m.contextResetKeys ?? []).includes(level.key)) fail(`Menu "${m.id}" drill level key "${level.key}" is not a declared contextResetKeys entry`);
        if (level.key === RETURN_TO_KEY) fail(`Menu "${m.id}" drill level key "${RETURN_TO_KEY}" cannot be a drill level`);
      }
      const basisKeys = new Set<string>();
      for (const { key, basisKey, bases } of levels) {
        const prefix = `Menu "${m.id}" drill level "${key}"`;
        if (basisKey === undefined) {
          if (bases?.length) fail(`${prefix} requires a basisKey for its bases`);
          continue;
        }
        if (basisKey === RETURN_TO_KEY) fail(`${prefix} basisKey "${basisKey}" cannot be returnTo`);
        if (seen.has(basisKey)) fail(`${prefix} basisKey "${basisKey}" conflicts with a drill level key`);
        if (basisKeys.has(basisKey)) fail(`${prefix} basisKey "${basisKey}" is duplicated`);
        if (!m.pageKeys.includes(basisKey)) fail(`${prefix} basisKey "${basisKey}" is not a declared pageKeys entry`);
        if (!m.contextResetKeys?.includes(basisKey)) fail(`${prefix} basisKey "${basisKey}" is not a declared contextResetKeys entry`);
        if (m.hiddenPageKeys?.some(hidden => hidden === key || hidden === basisKey)) fail(`${prefix} and its basisKey "${basisKey}" must be visible page keys`);
        basisKeys.add(basisKey);
        const ids = new Set<string>();
        for (const { id } of bases ?? []) {
          if (id.trim() === '') fail(`${prefix} basis id must not be blank`);
          if (ids.has(id)) fail(`${prefix} basis id "${id}" is duplicated`);
          ids.add(id);
        }
      }
      const seenReset = new Set<string>();
      for (const key of m.drill.resetKeys ?? []) {
        if (seenReset.has(key)) fail(`Menu "${m.id}" drill resetKey "${key}" is duplicated`);
        seenReset.add(key);
        if (!m.pageKeys.includes(key)) fail(`Menu "${m.id}" drill resetKey "${key}" is not a declared pageKeys entry`);
        if (seen.has(key)) fail(`Menu "${m.id}" drill resetKey "${key}" is a drill level key`);
        if (basisKeys.has(key)) fail(`Menu "${m.id}" drill resetKey "${key}" is a drill basisKey`);
        if (key === RETURN_TO_KEY) fail(`Menu "${m.id}" drill resetKey "${RETURN_TO_KEY}" cannot be reset by a drill step`);
      }
      const seenView = new Set<string>();
      for (const key of m.drill.viewKeys ?? []) {
        const prefix = `Menu "${m.id}" drill viewKey "${key}"`;
        if (seenView.has(key)) fail(`${prefix} is duplicated`);
        seenView.add(key);
        if (!m.pageKeys.includes(key)) fail(`${prefix} is not a declared pageKeys entry`);
        if (seen.has(key) || basisKeys.has(key) || key === RETURN_TO_KEY) fail(`${prefix} is a drill level key, a basisKey or returnTo`);
      }
    }
    // A repeated key holds a list; a drill level, a condition-preset holder and a navView preset key hold exactly one value (plan-review P1).
    if (m.repeatedPageKeys?.length) {
      const roles = singleValuePageKeyRoles(m);
      for (const key of m.repeatedPageKeys) {
        const match = roles.find(([, keys]) => keys.includes(key));
        if (match) {
          const [role] = match;
          fail(`Menu "${m.id}" repeatedPageKeys key "${key}" cannot also be ${role === 'conditionPreset key' ? 'the' : 'a'} ${role}`);
        }
      }
    }
    // Same shape once parameter names are erased (/a/:x vs /a/:y) is ambiguous; static-vs-param overlaps are resolved below.
    for (const path of [m.path, ...(m.aliases ?? [])]) {
      const shape = '/' + segments(path).map(s => (isParam(s) ? ':' : s)).join('/');
      const other = shapes.get(shape);
      if (other === m.id) fail(`Menu "${m.id}" declares the route shape ${shape} more than once`);
      if (other) fail(`Menus "${other}" and "${m.id}" declare the same route shape ${shape}`);
      shapes.set(shape, m.id);
    }
  }
  // Members of one carry set must agree on whether a carried key is a list, or a two-item source would land on a one-value destination.
  for (const set of carrySets) {
    for (const key of set.pageKeys) {
      const members = menus.filter(m => m.carrySet === set.id);
      const lists = members.filter(m => m.repeatedPageKeys?.includes(key));
      const single = members.find(m => !m.repeatedPageKeys?.includes(key));
      const [listed] = lists;
      if (listed !== undefined && single !== undefined) fail(`Carry set "${set.id}" key "${key}" is a repeated page key of menu "${listed.id}" but not of menu "${single.id}"`);
    }
  }
  const homeMenus = menus.filter(m => groupSpace.get(m.group) === null && [m.path, ...(m.aliases ?? [])].some(path => segments(path).length === 0));
  const [homeMenu] = homeMenus;
  let platformHome: MenuEntry | null = null;
  if (platformHomeMenuId !== undefined) {
    platformHome = byId.get(platformHomeMenuId) ?? fail(`platformHomeMenuId "${platformHomeMenuId}" is unknown`);
    if (groupSpace.get(platformHome.group) !== null) fail(`platformHomeMenuId "${platformHomeMenuId}" must be a menu outside every space`);
    if (segments(platformHome.path).some(isParam)) fail(`platformHomeMenuId "${platformHomeMenuId}" route must not need parameters`);
  } else if (homeMenu !== undefined) fail(`Menu "${homeMenu.id}" declares the platform home path "/": pass platformHomeMenuId`);
  for (const g of groups) {
    const primaries = menus.filter(m => m.group === g.id && m.primary).length;
    if (primaries !== 1) fail(`Group "${g.id}" needs exactly one primary menu, found ${primaries}`);
  }
  for (const s of spaces) {
    if (typeof s.description?.ko !== 'string' || s.description.ko.trim() === '' || typeof s.description?.en !== 'string' || s.description.en.trim() === '') fail(`Space "${s.id}" description must not be empty`);
    if (s.subtitle !== undefined && (typeof s.subtitle.ko !== 'string' || s.subtitle.ko.trim() === '' || typeof s.subtitle.en !== 'string' || s.subtitle.en.trim() === '')) fail(`Space "${s.id}" subtitle must not be empty`);
    if (s.scopePresentation !== undefined && s.scopePresentation !== 'default' && s.scopePresentation !== 'hidden') fail(`Space "${s.id}" scopePresentation must be "default" or "hidden"`);
    if (s.feedbackTracking !== undefined && s.feedbackTracking !== true) fail(`Space "${s.id}" feedbackTracking must be true when present`);
    if (s.scopePresentation === 'hidden') {
      const scoped = menus.find(m => m.requiresScope && groupSpace.get(m.group) === s.id);
      if (scoped !== undefined) fail(`Space "${s.id}" hides Scope but menu "${scoped.id}" requires Scope`);
    }
    const home = byId.get(s.homeMenuId) ?? fail(`Space "${s.id}" homeMenuId "${s.homeMenuId}" is unknown`);
    if (groupSpace.get(home.group) !== s.id) fail(`Space "${s.id}" homeMenuId "${s.homeMenuId}" is not in that space`);
    // Space entry lands on the home menu without params, so its route must not need any.
    if (segments(home.path).some(isParam)) fail(`Space "${s.id}" homeMenuId "${s.homeMenuId}" home route must not need parameters`);
    // The landing menu must not re-block a user who passed the space gate.
    if (s.permission !== undefined && (menuPermissions(home).length !== 1 || menuPermissions(home)[0] !== s.permission)) fail(`Space "${s.id}" home permission must be "${s.permission}"`);
  }

  // Declared link targets are checked once every menu is known; a module menu may be a target (06 §22, ADR-0158).
  const missingLinkTargets: MissingLinkTarget[] = [];
  for (const m of menus) {
    for (const level of ['required', 'optional'] as const) {
      for (const target of m.linkTargets?.[level] ?? []) {
        if (byId.has(target)) continue;
        if (level === 'required' && linkTargetCheck === 'enforce') fail(`Menu "${m.id}" requires link target "${target}", which this assembly does not register (register it, or pass linkTargetCheck: 'report' to a Registry that holds only its own menus)`);
        missingLinkTargets.push({ menuId: m.id, target, level });
      }
    }
  }

  const objectsByKind = new Map<string, MenuEntry[]>();
  for (const menu of menus) for (const kind of Object.keys(menu.opensObject ?? {})) {
    const destinations = objectsByKind.get(kind) ?? [];
    destinations.push(menu);
    objectsByKind.set(kind, destinations);
  }
  const noDestinations: readonly MenuEntry[] = [];
  const objectDestinations = (kind: string): readonly MenuEntry[] => objectsByKind.get(kind) ?? noDestinations;

  const registeredPanels = menus.flatMap(menu => {
    const carryKeys = menu.carrySet === undefined ? [] : carrySetByIdMap.get(menu.carrySet)?.pageKeys ?? [];
    return registerPanels(menu, carryKeys, fail);
  });
  for (const menu of menus) registerChartFields(menu, fail);
  const lentPanels = registerLentPanels(menus, registeredPanels, (menuId, target) => {
    if (!missingLinkTargets.some(entry => entry.menuId === menuId && entry.target === target)) {
      missingLinkTargets.push({ menuId, target, level: 'optional' });
    }
  }, fail);
  const panels = (menuId: string) => registeredPanels.filter(panel => panel.menuId === menuId);
  const panelsReading = (key: string) => registeredPanels.filter(panel => [panel.queryInputs, panel.displayInputs].some(inputs => inputs.context?.some(input => input === key) || inputs.page?.some(input => input.key === key)));
  const panelsWriting = (key: string) => registeredPanels.filter(panel => panel.outputs.some(output => output.key === key));

  const groupById = (id: AnyGroupId) => groups.find(g => g.id === id) ?? fail(`Unknown group ${id}`);
  const spaceById = (id: SpaceId) => spaceByIdMap.get(id) ?? fail(`Unknown space ${id}`);
  const spaceOf = (menu: MenuEntry): SpaceDef | null => {
    const space = groupById(menu.group).space;
    return space === null ? null : spaceById(space);
  };
  const carrySetOf = (menu: MenuEntry): CarrySetDef | null => (menu.carrySet === undefined ? null : carrySetByIdMap.get(menu.carrySet) ?? null);
  const menuById = (id: string) => byId.get(id) ?? fail(`Unknown menu ${id}`);
  const has = (menuId: string) => byId.has(menuId);
  const noPage: Readonly<Record<string, string>> = {};
  const successorOf = (menuId: string): MenuSuccessor | null => {
    const retired = retiredById.get(menuId);
    const menu = retired === undefined ? undefined : byId.get(retired.successor);
    return retired === undefined || menu === undefined ? null : { menu, page: retired.page ?? noPage, paths: retiredPaths.get(menuId) ?? [] };
  };

  // Static segments win over parameters, compared left to right, whatever the declaration order.
  const compiled = menus.flatMap(menu => [{ menu, pattern: segments(menu.path), canonical: segments(menu.path), viaAlias: false, aliasPage: undefined as Readonly<Record<string, string>> | undefined }, ...(menu.aliases ?? []).map(alias => ({ menu, pattern: segments(alias), canonical: segments(menu.path), viaAlias: true, aliasPage: aliasPages.get(`${menu.id}\u0000${alias}`) }))]);
  const specificity = (pattern: string[]) => pattern.map(s => (isParam(s) ? '0' : '1')).join('');
  compiled.sort((a, b) => (specificity(a.pattern) < specificity(b.pattern) ? 1 : specificity(a.pattern) > specificity(b.pattern) ? -1 : 0));
  // A pattern that wins over another menu's canonical pattern captures URLs that menu's pathFor builds (a param value equal to the static
  // segment): the redirect or the direct open would land on the wrong menu and permission. Static-over-param stays for legacy aliases only.
  const overlaps = (a: string[], b: string[]) => a.length === b.length && a.every((segment, i) => {
    const other = b[i];
    if (other === undefined) throw new Error('Equal-length route patterns must have matching segments');
    return isParam(segment) || isParam(other) || segment === other;
  });
  compiled.forEach((winner, i) => {
    for (const loser of compiled.slice(i + 1)) {
      if (loser.viaAlias || loser.menu.id === winner.menu.id || !overlaps(winner.pattern, loser.pattern)) continue;
      fail(`Menu "${winner.menu.id}" ${winner.viaAlias ? 'alias' : 'path'} "/${winner.pattern.join('/')}" captures canonical paths of menu "${loser.menu.id}" ("/${loser.pattern.join('/')}")`);
    }
  });

  const matchRoute = (pathname: string): RouteMatch | null => {
    if (isSharePath(pathname) || isBoardPath(pathname)) return null;
    // Empty segments are refused by the URL writer too; never mount a screen whose writes cannot commit.
    if (pathname.includes('//')) return null;
    const parts = segments(pathname.replace(/\/+$/, ''));
    for (const { menu, pattern, canonical, viaAlias, aliasPage } of compiled) {
      if (pattern.length !== parts.length) continue;
      // Collected as entries (#3510): assigning a param named `__proto__` would hit the inherited setter; fromEntries defines own keys.
      const entries: [string, string][] = [];
      let ok = true;
      let paramIndex = 0;
      for (let i = 0; i < pattern.length; i++) {
        const token = pattern[i];
        const part = parts[i];
        if (token === undefined || part === undefined) throw new Error('Route pattern and path must have matching segments');
        if (isParam(token)) {
          const name = canonical.filter(isParam)[paramIndex++];
          if (name === undefined) { ok = false; break; }
          try { entries.push([name.slice(1), decodeURIComponent(part)]); } catch { ok = false; break; }
        } else if (token !== part) { ok = false; break; }
      }
      if (!ok) continue;
      const params: Record<string, string> = Object.fromEntries(entries);
      return aliasPage === undefined ? { menu, params, viaAlias } : { menu, params, viaAlias, aliasPage };
    }
    return null;
  };

  const canonicalHref = (href: string): string => {
    const q = href.indexOf('?');
    const route = matchRoute(q === -1 ? href : href.slice(0, q));
    return route?.viaAlias ? pathFor(route.menu, route.params) + withPagePreset(q === -1 ? '' : href.slice(q), route.aliasPage) : href;
  };

  const safeReturnTo = (value: string | null): string | null => {
    if (value === null || value.includes('//')) return null;
    const address = storedAppAddress(value);
    if (!address) return null;
    const route = matchRoute(address.pathname);
    if (!route || route.menu.navHidden) return null;
    try { parseQuery(address.search, route.menu.pageKeys, { repeated: route.menu.repeatedPageKeys }); } catch { return null; }
    return value;
  };

  return { panels, lentPanels, panelsReading, panelsWriting, groups, menus, spaces, carrySets, permissions, groupById, spaceById, spaceOf, carrySetOf, menuById, has, successorOf, retiredMenuIds: [...retiredById.keys()], missingLinkTargets, objectDestinations, platformHome, matchRoute, canonicalHref, safeReturnTo };
}

/** The menus a pane may start from («분석 화면 넣기», «옆에 열기»): board-declared, listed in navigation, no route parameter to ask for, openable by the person. */
export function placeableMenus(registry: Registry, canOpen: (menuId: string) => boolean): MenuEntry[] {
  return registry.menus.filter(menu => menu.features.board === true && !menu.navHidden && routeParamNames(menu.path).length === 0 && canOpen(menu.id));
}

/** Parameter names declared by route segments, in route order. */
export function routeParamNames(path: string): string[] {
  return segments(path).filter(isParam).map(segment => segment.slice(1));
}

export function pathFor(menu: MenuEntry, params: Record<string, string> = {}): string {
  // Own keys only (#3510): an inherited member (`constructor`, `__proto__`) of a plain record is a missing param.
  const own = (name: string): string | undefined => (Object.hasOwn(params, name) ? params[name] : undefined);
  return '/' + segments(menu.path).map(seg => (isParam(seg) ? encodeURIComponent(own(seg.slice(1)) ?? missing(seg)) : seg)).join('/');
}
function missing(seg: string): never { throw new Error(`Missing route param ${seg}`); }

/** Axis label of the saved custom query group (ADR-0164): one source for the Kernel, shell and components copies. */
export const CUSTOM_GROUP_LABELS: { one: Text; many: Text } = {
  one: { ko: '커스텀 조회 그룹', en: 'Custom query group' },
  many: { ko: '커스텀 조회 그룹', en: 'Custom query groups' },
};

export const PAGE_TYPE_LABELS: Record<PageType, Text> = {
  overview: { ko: 'Overview', en: 'Overview' },
  analysis: { ko: 'Analysis Workspace', en: 'Analysis Workspace' },
  management: { ko: 'Management', en: 'Management' },
  catalog: { ko: 'Catalog', en: 'Catalog' },
  workflow: { ko: 'Workflow', en: 'Workflow' },
};

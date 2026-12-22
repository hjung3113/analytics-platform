import type { Text } from '@ap/contracts';
import type { PanelWorkspaceLayout, PanelWorkspacePanel, PanelWorkspacePreset, PanelWorkspaceProps, WorkspacePanelSplit } from '../PanelWorkspace';
import type {
  WorkspaceAddedRole,
  WorkspaceCompactDeclaration,
  WorkspaceConditionalRole,
  WorkspaceLayoutDeclaration,
  WorkspaceMode,
  WorkspaceRole,
  WorkspaceRoleEntry,
  WorkspaceTree,
} from './schema';

const DEFAULT_PRESET_ID = 'default';
/** The tree entry that stands for the panels of `added`. No panel id can equal it: ids start with a letter. */
const ADDED = '*';

type FiniteKeysOnly<K extends PropertyKey> =
  true extends (K extends unknown ? ({} extends Record<K, 1> ? true : false) : never)
    ? never
    : unknown;

type FixedRoleKeys<R, AllRoleKeys extends PropertyKey = R extends unknown ? keyof R : never> =
  [Exclude<AllRoleKeys, keyof R & string>] extends [never]
    ? FiniteKeysOnly<AllRoleKeys>
    : never;

type StaticRoleKeys<R> = {
  [K in keyof R]: R[K] extends { readonly conditional: true } ? never : K;
}[keyof R] & string;

function isConditionalRole(role: WorkspaceRoleEntry): role is WorkspaceConditionalRole {
  return 'conditional' in role && role.conditional === true;
}

/** The same object without its undefined fields, so an omitted option leaves no key in the output. */
function defined<T extends object>(fields: T): { [K in keyof T]?: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(fields).filter(([, field]) => field !== undefined)) as { [K in keyof T]?: Exclude<T[K], undefined> };
}

type TreeScope = {
  readonly roles: Readonly<Record<string, WorkspaceRoleEntry>>;
  readonly requiredRoleIds: readonly string[];
  /** Panels open now: a named role outside this set is left out of the compiled layout. */
  readonly openIds: ReadonlySet<string>;
  readonly added: readonly WorkspaceAddedRole[];
};

/** Every role a tree names, `'*'` included, after checking the references. Ignores which roles are enabled, so a wrong tree fails at once. */
function readTree(tree: WorkspaceTree, { roles, requiredRoleIds }: TreeScope, context: string): ReadonlySet<string> {
  const named = new Set<string>();
  const visit = (node: WorkspaceTree) => {
    if (node.kind === 'tabs') {
      for (const roleId of node.roles) {
        if (roleId !== ADDED && !Object.hasOwn(roles, roleId)) {
          throw new Error(`[workspace] ${context} names unknown role "${roleId}"`);
        }
        if (named.has(roleId)) {
          throw new Error(`[workspace] ${context} repeats role "${roleId}"`);
        }
        named.add(roleId);
      }
      return;
    }
    if (node.kind !== 'branch') {
      throw new Error(`[workspace] ${context} has invalid node kind`);
    }
    for (const [, child] of node.children) visit(child);
  };
  visit(tree);
  for (const roleId of requiredRoleIds) {
    if (!named.has(roleId)) {
      throw new Error(`[workspace] ${context} omits declared role "${roleId}"`);
    }
  }
  return named;
}

/** A role that can open later needs a declared place, or a neighbour that is always declared, in every tree that opens panels. */
function checkArrivals(tree: WorkspaceTree, scope: TreeScope, context: string): void {
  if (tree.kind === 'branch') {
    for (const [, child] of tree.children) checkArrivals(child, scope, context);
    return;
  }
  if (tree.roles.some(roleId => scope.requiredRoleIds.includes(roleId))) return;
  const homeless = tree.roles.find(roleId => roleId === ADDED || scope.roles[roleId]?.placement === undefined);
  if (homeless !== undefined) {
    throw new Error(`[workspace] ${context}: role "${homeless}" shares no tab group with a fixed role; declare placement`);
  }
}

/**
 * The layout of the open panels. A closed role leaves its group, an empty group goes with its weight, and a branch left with one child
 * becomes that child at the branch's own weight. Weights are relative, so the remaining siblings share the freed space in proportion.
 */
function openLayout(tree: WorkspaceTree, named: ReadonlySet<string>, { openIds, added }: TreeScope): PanelWorkspaceLayout | undefined {
  const visit = (node: WorkspaceTree): PanelWorkspaceLayout | undefined => {
    if (node.kind === 'tabs') {
      const panels = node.roles.flatMap(roleId => {
        if (roleId !== ADDED) return openIds.has(roleId) ? [roleId] : [];
        return added.filter(({ id, placement }) => !named.has(id) && !(typeof placement === 'object' && 'row' in placement)).map(({ id }) => id);
      });
      return panels.length ? { type: 'group', panels: [...new Set(panels)] } : undefined;
    }
    const open = node.children.flatMap(([weight, child]) => {
      const layout = visit(child);
      return layout ? [{ weight, layout }] : [];
    });
    if (open.length < 2) return open[0]?.layout;
    return { type: 'branch', dir: node.dir, sizes: open.map(({ weight }) => weight), children: open.map(({ layout }) => layout) };
  };
  return visit(tree);
}

/**
 * Compiles a declarative panel workspace directly into `PanelWorkspaceProps`.
 * Preserves JavaScript own-key role and preset order (integer-like IDs ascending first, then insertion order),
 * primary identity, and storage key semantics.
 * Validates every reference at runtime (primary, tree roles, duplicate/omitted fixed roles per tree,
 * and named layout defaults); types catch common mistakes earlier.
 */
export function workspace<const R extends Record<string, WorkspaceRoleEntry>>(value: {
  readonly key: string;
  readonly label: Text;
  readonly roles: R & FixedRoleKeys<R> & Required<R>;
  /** Panels whose ids come from data, after `roles` in `panels`. They open where a tree says `'*'`. */
  readonly added?: readonly WorkspaceAddedRole[];
  readonly primary: NoInfer<StaticRoleKeys<R>>;
  readonly layout: WorkspaceLayoutDeclaration<NoInfer<(keyof R & string) | '*'>>;
  readonly mode?: WorkspaceMode;
  /** Names this declaration among several on one `key`. An untouched layout follows a change of it or of `mode`; compiles to `defaultLayoutRevision`. */
  readonly form?: string;
  readonly compact?: WorkspaceCompactDeclaration<NoInfer<(keyof R & string) | '*'>>;
  readonly reveal?: PanelWorkspaceProps['revealRequest'];
  readonly addition?: PanelWorkspaceProps['analysisPanelAddition'];
  readonly away?: PanelWorkspaceProps['awayPanels'];
  readonly removed?: PanelWorkspaceProps['removedPanels'];
  readonly scope?: PanelWorkspaceProps['persistenceScope'];
  readonly recipe?: PanelWorkspaceProps['panelRecipe'];
  readonly toolbar?: PanelWorkspaceProps['toolbarActions'];
}): PanelWorkspaceProps {
  const { layout, added = [] } = value;
  const roleEntries = Object.entries(value.roles) as [string, WorkspaceRoleEntry][];
  const requiredRoleIds = roleEntries.filter(([, role]) => !isConditionalRole(role)).map(([id]) => id);
  if (!requiredRoleIds.includes(value.primary)) {
    throw new Error(`[workspace] primary names unknown role "${value.primary}"`);
  }
  const openRoles = roleEntries.filter(([, role]) => !isConditionalRole(role) || role.enabled);
  const scope: TreeScope = {
    roles: value.roles,
    requiredRoleIds,
    openIds: new Set([...openRoles.map(([id]) => id), ...added.map(({ id }) => id)]),
    added,
  };

  /** Roles that open as a tab beside a preset neighbour when they arrive later. */
  const presetRoles = new Set<string>();
  const compileTree = (tree: WorkspaceTree, context: string, opensPanels = true): PanelWorkspaceLayout => {
    const named = readTree(tree, scope, context);
    if (opensPanels) {
      checkArrivals(tree, scope, context);
      for (const id of named) if (!requiredRoleIds.includes(id)) presetRoles.add(id);
    }
    const compiled = openLayout(tree, named, scope);
    if (!compiled) throw new Error(`[workspace] ${context} opens no panel`);
    return compiled;
  };
  let presets: PanelWorkspacePreset[];
  let initialPreset: string;
  let stackPreset: string | undefined;

  if (layout.kind === 'named') {
    const presetIds = new Set(Object.keys(layout.presets));
    if (!presetIds.has(layout.defaults.fit)) {
      throw new Error(`[workspace] named defaults.fit names unknown preset "${layout.defaults.fit}"`);
    }
    if (!presetIds.has(layout.defaults.stack)) {
      throw new Error(`[workspace] named defaults.stack names unknown preset "${layout.defaults.stack}"`);
    }
    presets = Object.entries(layout.presets).map(([id, presetValue]) => ({
      id,
      label: presetValue.label,
      layout: compileTree(presetValue.tree, `preset "${id}"`),
    }));
    initialPreset = layout.defaults.fit;
    stackPreset = layout.defaults.stack !== layout.defaults.fit ? layout.defaults.stack : undefined;
  } else if (layout.kind === 'preset') {
    presets = [{ id: layout.id, label: layout.label, layout: compileTree(layout.tree, `preset "${layout.id}"`) }];
    initialPreset = layout.id;
  } else {
    presets = [{ id: DEFAULT_PRESET_ID, label: value.label, layout: compileTree(layout, 'layout') }];
    initialPreset = DEFAULT_PRESET_ID;
  }

  // A disabled role keeps its split, so its width returns to the role it was split from.
  const panelSplits: Record<string, WorkspacePanelSplit> = {};
  for (const [id, { placement }] of [...roleEntries, ...added.map(role => [role.id, role] as const)]) {
    if (typeof placement !== 'object' || 'row' in placement) continue;
    if ('before' in placement && !Object.hasOwn(value.roles, placement.before)) {
      throw new Error(`[workspace] role "${id}" is placed before unknown role "${placement.before}"`);
    }
    panelSplits[id] = placement;
  }
  const placementOf = ({ placement }: WorkspaceRole, inPreset: boolean): PanelWorkspacePanel['placement'] => {
    if (placement === undefined) return inPreset ? 'preset' : undefined;
    if (placement === 'below' || 'row' in placement) return placement;
    return 'below' in placement ? 'below' : undefined;
  };
  const panelOf = (id: string, role: WorkspaceRole, inPreset: boolean, primary = false): PanelWorkspacePanel => ({
    id,
    title: role.title,
    render: role.render,
    ...defined({
      primary: primary || undefined,
      icon: role.icon,
      minWidth: role.minWidth,
      minHeight: role.minHeight,
      preferredHeight: role.height,
      badge: role.badge,
      placement: placementOf(role, inPreset),
      analysisSelectionSourceId: role.selectionSourceId,
      onRemove: role.onRemove,
      onRemoveRequest: role.onRemoveRequest,
      declarationId: role.declarationId,
      analysisSelectionDrop: role.analysisSelectionDrop,
      onOpenSettings: role.onOpenSettings,
      collapse: role.collapse,
      float: role.float,
      preserveStackRowHeight: role.preserveStackRowHeight,
      pin: role.pin,
      keep: role.keep,
    }),
  });
  const panels = [
    ...openRoles.map(([id, role]) => panelOf(id, role, presetRoles.has(id), id === value.primary)),
    ...added.map(role => panelOf(role.id, role, presetRoles.has(ADDED) || presetRoles.has(role.id))),
  ];

  const menuItemsByRole = new Map<string, NonNullable<WorkspaceRole['menuItems']>>();
  for (const [id, role] of [...openRoles, ...added.map(role => [role.id, role] as const)]) {
    if (role.menuItems !== undefined) menuItemsByRole.set(id, role.menuItems);
  }

  return {
    persistKey: value.key,
    label: value.label,
    panels,
    presets,
    initialPreset,
    ...defined({
      stackPreset,
      initialMode: value.mode,
      defaultLayoutRevision: value.form === undefined ? undefined : `${value.form}:${value.mode ?? 'stack'}`,
      compactBelow: value.compact?.below,
      compactLayout: value.compact?.layout && compileTree(value.compact.layout, 'compact.layout', false),
      panelSplits: Object.keys(panelSplits).length ? panelSplits : undefined,
      revealRequest: value.reveal,
      analysisPanelAddition: value.addition,
      panelMenuItems: menuItemsByRole.size ? (panelId: string) => menuItemsByRole.get(panelId)?.() ?? [] : undefined,
      awayPanels: value.away,
      removedPanels: value.removed,
      persistenceScope: value.scope,
      panelRecipe: value.recipe,
      toolbarActions: value.toolbar,
    }),
  };
}

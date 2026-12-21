import type { Text } from '@ap/contracts';
import type { PanelWorkspaceLayout, PanelWorkspacePanel, PanelWorkspacePreset, PanelWorkspaceProps } from '../PanelWorkspace';
import type {
  WorkspaceCompactDeclaration,
  WorkspaceConditionalRole,
  WorkspaceLayoutDeclaration,
  WorkspaceMode,
  WorkspaceRole,
  WorkspaceRoleEntry,
  WorkspaceTree,
} from './schema';

const DEFAULT_PRESET_ID = 'default';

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

function compileTree(
  tree: WorkspaceTree,
  requiredRoleIds: readonly string[],
  declaredRoles: ReadonlySet<string>,
  context: string,
): PanelWorkspaceLayout {
  const seen = new Set<string>();
  const visit = (node: WorkspaceTree): PanelWorkspaceLayout => {
    if (node.kind === 'tabs') {
      for (const roleId of node.roles) {
        if (!declaredRoles.has(roleId)) {
          throw new Error(`[workspace] ${context} names unknown role "${roleId}"`);
        }
        if (seen.has(roleId)) {
          throw new Error(`[workspace] ${context} repeats role "${roleId}"`);
        }
        seen.add(roleId);
      }
      return { type: 'group', panels: [...node.roles] };
    }
    if (node.kind !== 'branch') {
      throw new Error(`[workspace] ${context} has invalid node kind`);
    }
    return {
      type: 'branch',
      dir: node.dir,
      sizes: node.children.map(([weight]) => weight),
      children: node.children.map(([, child]) => visit(child)),
    };
  };
  const compiled = visit(tree);
  for (const roleId of requiredRoleIds) {
    if (!seen.has(roleId)) {
      throw new Error(`[workspace] ${context} omits declared role "${roleId}"`);
    }
  }
  return compiled;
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
  readonly primary: NoInfer<StaticRoleKeys<R>>;
  readonly layout: WorkspaceLayoutDeclaration<NoInfer<StaticRoleKeys<R>>>;
  readonly mode?: WorkspaceMode;
  readonly compact?: WorkspaceCompactDeclaration<NoInfer<StaticRoleKeys<R>>>;
  readonly reveal?: PanelWorkspaceProps['revealRequest'];
  readonly addition?: PanelWorkspaceProps['analysisPanelAddition'];
}): PanelWorkspaceProps {
  const roleEntries = Object.entries(value.roles) as [string, WorkspaceRoleEntry][];
  const requiredRoleIds = roleEntries.filter(([, role]) => !isConditionalRole(role)).map(([id]) => id);
  const declaredRoles = new Set(requiredRoleIds);
  if (!declaredRoles.has(value.primary)) {
    throw new Error(`[workspace] primary names unknown role "${value.primary}"`);
  }
  const activeEntries = roleEntries.filter(([, role]) => !isConditionalRole(role) || role.enabled);

  const panels: PanelWorkspacePanel[] = activeEntries.map(([id, role]) => ({
    id,
    title: role.title,
    render: role.render,
    ...(id === value.primary ? { primary: true } : {}),
    ...(role.icon !== undefined ? { icon: role.icon } : {}),
    ...(role.minWidth !== undefined ? { minWidth: role.minWidth } : {}),
    ...(role.minHeight !== undefined ? { minHeight: role.minHeight } : {}),
    ...(role.height !== undefined ? { preferredHeight: role.height } : {}),
    ...(role.badge !== undefined ? { badge: role.badge } : {}),
    ...(role.placement !== undefined ? { placement: role.placement } : {}),
    ...(role.selectionSourceId !== undefined ? { analysisSelectionSourceId: role.selectionSourceId } : {}),
    ...(role.onRemove !== undefined ? { onRemove: role.onRemove } : {}),
    ...(role.onRemoveRequest !== undefined ? { onRemoveRequest: role.onRemoveRequest } : {}),
  }));

  const menuItemsByRole = new Map<string, NonNullable<WorkspaceRole['menuItems']>>();
  for (const [id, role] of activeEntries) {
    if (role.menuItems !== undefined) menuItemsByRole.set(id, role.menuItems);
  }
  const panelMenuItems = menuItemsByRole.size > 0
    ? (panelId: string) => menuItemsByRole.get(panelId)?.() ?? []
    : undefined;

  const { layout } = value;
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
      layout: compileTree(presetValue.tree, requiredRoleIds, declaredRoles, `preset "${id}"`),
    }));
    initialPreset = layout.defaults.fit;
    stackPreset = layout.defaults.stack !== layout.defaults.fit ? layout.defaults.stack : undefined;
  } else if (layout.kind === 'preset') {
    presets = [{
      id: layout.id,
      label: layout.label,
      layout: compileTree(layout.tree, requiredRoleIds, declaredRoles, `preset "${layout.id}"`),
    }];
    initialPreset = layout.id;
  } else {
    presets = [{
      id: DEFAULT_PRESET_ID,
      label: value.label,
      layout: compileTree(layout, requiredRoleIds, declaredRoles, 'layout'),
    }];
    initialPreset = DEFAULT_PRESET_ID;
  }

  return {
    persistKey: value.key,
    label: value.label,
    panels,
    presets,
    initialPreset,
    ...(stackPreset !== undefined ? { stackPreset } : {}),
    ...(value.mode !== undefined ? { initialMode: value.mode } : {}),
    ...(value.compact !== undefined ? { compactBelow: value.compact.below } : {}),
    ...(value.compact?.layout !== undefined
      ? { compactLayout: compileTree(value.compact.layout, requiredRoleIds, declaredRoles, 'compact.layout') }
      : {}),
    ...(value.reveal !== undefined ? { revealRequest: value.reveal } : {}),
    ...(value.addition !== undefined ? { analysisPanelAddition: value.addition } : {}),
    ...(panelMenuItems !== undefined ? { panelMenuItems } : {}),
  };
}

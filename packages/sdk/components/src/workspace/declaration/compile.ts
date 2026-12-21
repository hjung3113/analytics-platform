import type { Text } from '@ap/contracts';
import type { PanelWorkspaceLayout, PanelWorkspacePanel, PanelWorkspacePreset, PanelWorkspaceProps } from '../PanelWorkspace';
import type {
  WorkspaceCompactDeclaration,
  WorkspaceLayoutDeclaration,
  WorkspaceMode,
  WorkspaceRole,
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

function compileTree(
  tree: WorkspaceTree,
  roleIds: readonly string[],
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
    return {
      type: 'branch',
      dir: node.dir,
      sizes: node.children.map(([weight]) => weight),
      children: node.children.map(([, child]) => visit(child)),
    };
  };
  const compiled = visit(tree);
  for (const roleId of roleIds) {
    if (!seen.has(roleId)) {
      throw new Error(`[workspace] ${context} omits declared role "${roleId}"`);
    }
  }
  return compiled;
}

/**
 * Compiles a declarative fixed panel workspace directly into `PanelWorkspaceProps`.
 * Preserves JavaScript own-key role and preset order (integer-like IDs ascending first, then insertion order),
 * primary identity, and storage key semantics.
 * Validates every reference at runtime (primary, tree roles, duplicate/omitted roles per tree,
 * and named layout defaults); types catch common mistakes earlier.
 */
export function workspace<const R extends Record<string, WorkspaceRole>>(value: {
  readonly key: string;
  readonly label: Text;
  readonly roles: R & FixedRoleKeys<R> & Required<R>;
  readonly primary: NoInfer<keyof R & string>;
  readonly layout: WorkspaceLayoutDeclaration<NoInfer<keyof R & string>>;
  readonly mode?: WorkspaceMode;
  readonly compact?: WorkspaceCompactDeclaration<NoInfer<keyof R & string>>;
}): PanelWorkspaceProps {
  const roleEntries = Object.entries(value.roles) as [string, WorkspaceRole][];
  const roleIds = roleEntries.map(([id]) => id);
  const declaredRoles = new Set(roleIds);
  if (!declaredRoles.has(value.primary)) {
    throw new Error(`[workspace] primary names unknown role "${value.primary}"`);
  }
  const panels: PanelWorkspacePanel[] = roleEntries.map(([id, role]) => ({
    id,
    title: role.title,
    render: role.render,
    ...(id === value.primary ? { primary: true } : {}),
    ...(role.icon !== undefined ? { icon: role.icon } : {}),
    ...(role.minWidth !== undefined ? { minWidth: role.minWidth } : {}),
    ...(role.minHeight !== undefined ? { minHeight: role.minHeight } : {}),
    ...(role.height !== undefined ? { preferredHeight: role.height } : {}),
    ...(role.badge !== undefined ? { badge: role.badge } : {}),
  }));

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
      layout: compileTree(presetValue.tree, roleIds, declaredRoles, `preset "${id}"`),
    }));
    initialPreset = layout.defaults.fit;
    stackPreset = layout.defaults.stack !== layout.defaults.fit ? layout.defaults.stack : undefined;
  } else if (layout.kind === 'preset') {
    presets = [{
      id: layout.id,
      label: layout.label,
      layout: compileTree(layout.tree, roleIds, declaredRoles, `preset "${layout.id}"`),
    }];
    initialPreset = layout.id;
  } else {
    presets = [{
      id: DEFAULT_PRESET_ID,
      label: value.label,
      layout: compileTree(layout, roleIds, declaredRoles, 'layout'),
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
      ? { compactLayout: compileTree(value.compact.layout, roleIds, declaredRoles, 'compact.layout') }
      : {}),
  };
}

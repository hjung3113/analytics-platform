import type { Text } from '@ap/contracts';
import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import type { PanelWorkspacePanel } from '../PanelWorkspace';

export type WorkspaceMode = 'fit' | 'stack';

export type WorkspaceMenuItem = {
  readonly id: string;
  readonly label: Text;
  readonly onSelect: () => void;
};

export type WorkspaceRole = {
  title: Text;
  render: () => ReactNode;
  icon?: LucideIcon;
  minWidth?: number;
  minHeight?: number;
  /** Preferred body height in px (below the 40px tab strip); compiles to `preferredHeight`. */
  height?: number;
  badge?: PanelWorkspacePanel['badge'];
  /** Where the panel joins when the layout does not hold it yet; compiles to `placement`. */
  placement?: PanelWorkspacePanel['placement'];
  /** Declared analysis selection source hosted in this slot; compiles to `analysisSelectionSourceId`. */
  selectionSourceId?: string;
  /** Removal handler for user-added or closable panels; compiles to `onRemove`. */
  onRemove?: () => void;
  /** Deferred removal handler for guarded closes; compiles to `onRemoveRequest`. */
  onRemoveRequest?: (remove: (onRemoved: () => void) => void) => void;
  /** Menu-declared panel menu items; roles without items produce an empty list when any role declares items. */
  menuItems?: () => readonly WorkspaceMenuItem[];
};

export type WorkspaceConditionalRole = WorkspaceRole & {
  readonly conditional: true;
  readonly enabled: boolean;
};

export type WorkspaceRoleEntry = WorkspaceRole | WorkspaceConditionalRole;

export type WorkspacePart<K extends string = string> = readonly [weight: number, tree: WorkspaceTree<K>];

type NonEmptyRoles<K extends string> = readonly [K, ...K[]];
type TwoOrMoreParts<K extends string> = readonly [WorkspacePart<K>, WorkspacePart<K>, ...WorkspacePart<K>[]];

export type WorkspaceTree<K extends string = string> =
  | { readonly kind: 'tabs'; readonly roles: NonEmptyRoles<K> }
  | { readonly kind: 'branch'; readonly dir: 'row' | 'column'; readonly children: TwoOrMoreParts<K> };

export type WorkspaceNamedPreset<K extends string = string> = {
  readonly label: Text;
  readonly tree: WorkspaceTree<K>;
};

export type WorkspacePresetLayout<K extends string = string> = {
  readonly kind: 'preset';
  readonly id: string;
  readonly label: Text;
  readonly tree: WorkspaceTree<K>;
};

export type WorkspaceNamedLayout<N extends string = string, K extends string = string> = {
  readonly kind: 'named';
  readonly defaults: Readonly<Record<WorkspaceMode, N>>;
  readonly presets: Readonly<Record<N, WorkspaceNamedPreset<K>>>;
};

export type WorkspaceLayoutDeclaration<K extends string = string> =
  | WorkspaceTree<K>
  | WorkspacePresetLayout<K>
  | WorkspaceNamedLayout<string, K>;

export type WorkspaceCompactDeclaration<K extends string = string> = {
  readonly below: number;
  readonly layout?: WorkspaceTree<K>;
};

export function conditional(role: WorkspaceRole, enabled = true): WorkspaceConditionalRole {
  return { ...role, conditional: true, enabled };
}

export function tabs<const K extends string>(...roles: NonEmptyRoles<K>): WorkspaceTree<K> {
  return { kind: 'tabs', roles };
}

export function split<const K extends string>(...children: TwoOrMoreParts<K>): WorkspaceTree<K> {
  return { kind: 'branch', dir: 'row', children };
}

export function column<const K extends string>(...children: TwoOrMoreParts<K>): WorkspaceTree<K> {
  return { kind: 'branch', dir: 'column', children };
}

export function preset<const K extends string>(
  id: string,
  label: Text,
  tree: WorkspaceTree<K>,
): WorkspacePresetLayout<K> {
  return { kind: 'preset', id, label, tree };
}

export function named<const N extends string, const K extends string>(
  defaults: Readonly<Record<WorkspaceMode, NoInfer<N>>>,
  presets: Readonly<Record<N, WorkspaceNamedPreset<K>>>,
): WorkspaceNamedLayout<N, K> {
  return { kind: 'named', defaults, presets };
}

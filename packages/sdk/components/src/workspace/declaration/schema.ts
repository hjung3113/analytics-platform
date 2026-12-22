import type { Text } from '@ap/contracts';
import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import type { PanelOptionValues } from '../PanelOptions';
import type { PanelWorkspacePanel } from '../PanelWorkspace';

export type WorkspaceMode = 'fit' | 'stack';

export type WorkspaceMenuItem = {
  readonly id: string;
  readonly label: Text;
  readonly onSelect: () => void;
};

/** Panel fields a role passes on under their `PanelWorkspacePanel` names. */
type RolePassThrough = Pick<PanelWorkspacePanel, 'declarationId' | 'analysisSelectionDrop' | 'onOpenSettings'
  | 'collapse' | 'float' | 'preserveStackRowHeight' | 'pin' | 'keep'>;

/**
 * Where a panel joins a layout that does not hold it yet: a new last row (`below: n` gives its starting Fit share), a row shared under one name,
 * or `share` percent split off to the left of the role `before`. Omit it for a role that shares a tab group with a fixed role in the tree.
 */
export type WorkspacePlacement =
  | 'below'
  | { readonly row: string }
  | { readonly below: number }
  | { readonly before: string; readonly share: number };

/** A role body that reads the declared option values (`DeclaredWorkspace`). A plain `workspace()` role takes none. */
export type OptionsRender = (options: PanelOptionValues) => ReactNode;

export type WorkspaceRole<F extends OptionsRender = () => ReactNode> = RolePassThrough & {
  title: Text;
  render: F;
  icon?: LucideIcon;
  minWidth?: number;
  minHeight?: number;
  /** Preferred body height in px (below the 40px tab strip); compiles to `preferredHeight`. */
  height?: number;
  badge?: PanelWorkspacePanel['badge'];
  /** Where the panel joins when the layout does not hold it yet; compiles to `placement` and `panelSplits`. */
  placement?: WorkspacePlacement;
  /** Declared analysis selection source hosted in this slot; compiles to `analysisSelectionSourceId`. */
  selectionSourceId?: string;
  /** Removal handler for user-added or closable panels; compiles to `onRemove`. */
  onRemove?: () => void;
  /** Deferred removal handler for guarded closes; compiles to `onRemoveRequest`. */
  onRemoveRequest?: (remove: (onRemoved: () => void) => void) => void;
  /** Menu-declared panel menu items; roles without items produce an empty list when any role declares items. */
  menuItems?: () => readonly WorkspaceMenuItem[];
};

export type WorkspaceConditionalRole<F extends OptionsRender = () => ReactNode> = WorkspaceRole<F> & {
  readonly conditional: true;
  readonly enabled: boolean;
};

/** A panel whose id comes from data, such as one the user added. `'*'` in a tree stands for these. */
export type WorkspaceAddedRole<F extends OptionsRender = () => ReactNode> = WorkspaceRole<F> & { readonly id: string };

export type WorkspaceRoleEntry<F extends OptionsRender = () => ReactNode> = WorkspaceRole<F> | WorkspaceConditionalRole<F>;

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

export function conditional(role: WorkspaceRole, enabled?: boolean): WorkspaceConditionalRole;
export function conditional<F extends OptionsRender>(role: WorkspaceRole<F>, enabled?: boolean): WorkspaceConditionalRole<F>;
export function conditional<F extends OptionsRender>(role: WorkspaceRole<F>, enabled = true): WorkspaceConditionalRole<F> {
  return { ...role, conditional: true, enabled };
}

/** A tab group. `'*'` is where the panels of `added` go, in order. */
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

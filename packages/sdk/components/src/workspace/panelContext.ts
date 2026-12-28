import { createContext, createElement, useContext, type ReactElement, type ReactNode } from 'react';
import type { Assessment, Text, Trust } from '@ap/contracts';
import type { TrustFooterText } from '../state/trustFormat';

/** Effective visibility of the nearest dock panel, including any parent dock. */
export const WorkspacePanelVisibleContext = createContext(true);

export type PanelRestState = {
  /** The nearest panel, or one around it, is off the screen or not shown, and holds no focus. */
  resting: boolean;
  /** A reader of `resting` calls this for as long as it reads: a panel nobody asks about is not observed. Stable. */
  join: () => () => void;
  /** A reader calls this after each of its commits: a focused control that was removed leaves no event, and must not keep the panel awake. Stable. */
  recheckFocus: () => void;
};
/**
 * Whether the nearest dock panel rests; null outside one. Apart from `WorkspacePanelVisibleContext`, because false there also withdraws published
 * selections and open menus, which scrolling must not do. Read it through `useRestingValue`. Not a package export.
 */
export const PanelRestContext = createContext<PanelRestState | null>(null);

/**
 * What the nearest container around a card, chart frame or table is. `true` = a `PanelWorkspace` panel: the tab already shows the panel's
 * name, so a card or chart frame inside draws its title heading visually hidden (`sr-only`, the accessible name stays), and a table's row area
 * lets the wheel chain to the panel's scroll container at its edge (`overscroll-auto`). `'pane'` = a board pane body: the pane owns the border,
 * so the chart frame and table draw no border of their own, but titles stay visible. Both own the border, whatever the page density (#1166).
 * Internal; only `EmbeddedPane` is exported from the package.
 */
const InWorkspacePanelContext = createContext<boolean | 'pane'>(false);
export const QueryPanelContentContext = createContext<'current' | 'prior' | null>(null);

/** The workspace panel that declared `QueryView.panel`. Only charts inside that panel read it. Not a package export. */
export type DeclaredQueryPanel = {
  /** Trust of the result the panel is showing (current, refreshing or previous), or null before any result. */
  trust: TrustFooterText | null;
  /** The panel's language: formatter closures carry it where drawing equality cannot see it, so a change redraws. */
  lang: string;
};
export const DeclaredQueryPanelContext = createContext<DeclaredQueryPanel | null>(null);
/** Trust shown by an enclosing `QueryPanel` (workspace or page flow). Charts sharing the same Trust omit their own indicator. Not a package export. */
export const QueryPanelTrustContext = createContext<{ text: TrustFooterText; trust: Trust | null; assessments: Assessment[] } | null>(null);
export const useInQueryPanel = () => useContext(QueryPanelContentContext) !== null;
export const InWorkspacePanelProvider = InWorkspacePanelContext.Provider;
/** True inside a `PanelWorkspace` panel only (title and wheel behaviour). */
export const useInWorkspacePanel = () => useContext(InWorkspacePanelContext) === true;
/** True inside a panel or a board pane: the container owns the border, radius and outer padding. */
export function useEmbeddedChrome() {
  const embedded = useContext(InWorkspacePanelContext);
  return useInQueryPanel() || embedded !== false;
}

/** Board hosts wrap a pane's screen in this: chart frames and tables inside draw no card border of their own (the pane draws it). */
export function EmbeddedPane({ children }: { children: ReactNode }): ReactElement {
  return createElement(InWorkspacePanelContext.Provider, { value: 'pane' }, children);
}

export type WorkspacePanelRemove = {
  /** Permanently removes the enclosing `PanelWorkspace` panel and clears its kept dock place. */
  remove: (onRemove?: () => void) => void;
  /**
   * Why `remove` does nothing: the primary panel or a panel the menu keeps (`PanelWorkspacePanel.keep.reason`), translated by the caller.
   * Null when removal works: outside a workspace panel `remove` only calls `onRemove`.
   */
  blocked: Text | null;
};
const OUTSIDE: WorkspacePanelRemove = { remove: onRemove => onRemove?.(), blocked: null };
const WorkspacePanelRemoveContext = createContext<WorkspacePanelRemove>(OUTSIDE);
export const WorkspacePanelRemoveProvider = WorkspacePanelRemoveContext.Provider;
/**
 * Body close action for the enclosing `PanelWorkspace` panel. `onClick={remove}`: pass `onRemove` when the panel does not declare
 * `PanelWorkspacePanel.onRemove`; omit it to reuse `panel.onRemove`. When `blocked` is not null `remove` is a no-op: disable the button and
 * show the reason, as header `⋯` does for `keep`.
 */
export const useWorkspacePanelRemove = () => useContext(WorkspacePanelRemoveContext);

import { createContext, createElement, useContext, type ReactElement, type ReactNode } from 'react';
import type { TrustFooterText } from '../state/trustFormat';

/** Effective visibility of the nearest dock panel, including any parent dock. */
export const WorkspacePanelVisibleContext = createContext(true);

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

/**
 * Permanently removes the enclosing `PanelWorkspace` panel and clears its kept dock place.
 * Pass `onRemove` when the panel does not declare `PanelWorkspacePanel.onRemove`; omit it to reuse `panel.onRemove`.
 * Returns `null` outside a `PanelWorkspace` panel or inside the primary panel.
 */
const WorkspacePanelRemoveContext = createContext<((onRemove?: () => void) => void) | null>(null);
export const WorkspacePanelRemoveProvider = WorkspacePanelRemoveContext.Provider;
export const useWorkspacePanelRemove = () => useContext(WorkspacePanelRemoveContext);

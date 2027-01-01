import { createContext, useContext, type ReactNode } from 'react';

/**
 * What the shell gives a page and a header item asks of it. The shell reads these at the start, so they stand apart from `PlatformPage.tsx`,
 * which loads with the first page (#4380).
 */

/** What `HeaderOverflow` hands a dialog it hosts: `close`, and the `onCloseAutoFocus` that returns focus to `더보기` unless the user navigated. */
export type HeaderOverflowDialogControl = { close: () => void; onCloseAutoFocus: (event: Event) => void };
export type ShowHeaderDialog = (render: (control: HeaderOverflowDialogControl) => ReactNode) => void;
export const HeaderOverflowDialogContext = createContext<ShowHeaderDialog | null>(null);

/**
 * For an item inside the `⋯` menu that opens a dialog: the menu closes on any click inside and unmounts its items, so the dialog is
 * handed to the header, which keeps it mounted outside the menu. Null outside a page header's `⋯` menu.
 */
export function useHeaderOverflowDialog(): ShowHeaderDialog | null {
  return useContext(HeaderOverflowDialogContext);
}

/** Host wrapper for the mounted content body, leaving the page chrome outside its error boundary. */
export const PlatformPageBodyBoundary = createContext<((body: ReactNode) => ReactNode) | null>(null);
/** Host control drawn first in a main screen's title row, before the breadcrumb: the shell's analytics Scope chip (#2727). A pane has no title row. */
export const PlatformPageTitleLead = createContext<ReactNode>(null);
/** Host decision while two screens stand side by side: a page with a conditions line puts its name, Scope and menus on that line and drops the title row. */
export const PlatformPageOneLineHead = createContext(false);
/** Host control at the end of the head of a page that stands beside others, such as the shell's maximize button. It keeps its place while the row scrolls. */
export const PlatformPageHeadCorner = createContext<ReactNode>(null);
/** Whether the page did so. The shell's query bar then sticks to the top of the screen, not under a title row. */
export const PlatformPageHeadInLine = createContext(false);
/**
 * Items of the host in a page's `⋯`, drawn as a group of their own under `title`, also on a page that has nothing else there. They are mounted anew each time
 * the menu opens. `pick` closes the menu, runs the action and gives focus back to `⋯` unless the action moved it, all at once: only the layer takes its
 * time to go. A question that the action asks returns focus to `⋯`. An action that takes `⋯` itself away moves focus. One pick for each opening.
 */
export const PlatformPageMenuGroup = createContext<{ title: ReactNode; items: (pick: (action: () => void) => void) => ReactNode } | null>(null);

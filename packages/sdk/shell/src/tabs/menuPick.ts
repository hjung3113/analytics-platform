import { createContext, useCallback, useContext, type MouseEvent } from 'react';
import type { MainUsageVia } from '@ap/contracts';
import { useReadHostPlatform } from '@ap/kernel/host';
import type { LayoutNode, Sheet } from '../board/boardModel';
import type { PaneSplitter } from '../board/PaneSplitter';

// Apart from `menuTabs`, which loads the tab list: that code picks menus too, and would import its own loader.

/**
 * A menu picked by its name, not a link with conditions of its own: `href` is only where it opens when no tab shows it yet.
 * `newTab` opens one more tab also then. `row`: the menu's row in the sidebar, which also stands for the detail screens without a row under
 * it. `recorded`: only the tab that shows this address counts, not every one of the menu.
 */
export type MenuPick = { menuId: string; href: string; via: MainUsageVia; newTab?: boolean; row?: boolean; recorded?: string };
/**
 * `arrives`: focus goes to a page the person came to, or to the screen beside the first one. `stays`: the same page, or a tab as it was left, so
 * focus stays with who asked. `refused`: nothing was written, also while a question about unsaved input is open.
 */
export type PickOutcome = 'arrives' | 'stays' | 'refused';
type OnPicked = (outcome: PickOutcome) => void;
/** What the tab list does for the shell around it. Arrangement reports name the tab (and side, for a plain pair) they were made in. */
export type LiveTabsHandle = {
  pick: (pick: MenuPick) => PickOutcome;
  resize: (tab: string, side: string, share: number) => void;
  arrange: (tab: string, tree: LayoutNode) => void;
  openLayouts: () => void;
  focusLayouts: () => void;
  /** Sets the width that `resize` keeps, so it comes with the code of the list and not with the start. */
  Splitter: typeof PaneSplitter;
};
/** What is known of a pane: whether it is in front, whether it is alone in its group, and which group of the arrangement that is. */
export type PanePlace = { visible: boolean; lone: boolean; group: number };
export type PanePlaces = Readonly<Record<string, PanePlace>>;
/** Stands for one arrangement handed to the dock. Two of them can hold the same screens, so only this tells which one a report is of. */
export type ArrangementToken = { readonly ids: string };
/** What names a set of screens shown together, whatever their order, keeping id boundaries intact. */
export const setKeyOf = (ids: readonly string[]): string => JSON.stringify([...ids].sort());
/**
 * How the shown tab is arranged: the width of its first screen in percent of a plain pair, and `dock`, the sheet that the dock draws, null where no dock is
 * needed. `sides` is `setKeyOf` of the side ids this report was made for, null before the list has reported. Its `places` are those of the sheet's tree, for the time before the dock is there to tell them.
 */
export type Arranged = { tab: string | null; sides: string | null; share: number; dock: { sheet: Sheet; places: PanePlaces } | null };
export type MenuTabs = {
  /** `onPicked` is told at once, or when the code of the tab list has come. A later pick takes the place of one that still waits for it. */
  pick: (pick: MenuPick, onPicked?: OnPicked) => void;
  /** Menus picked by their name open a tab of their own until this is false again. */
  setNextInNewTab: (next: boolean) => void;
  /** Where the rail draws «탭 배치» and «최근 닫은 탭» while there is no tab strip; null until it is drawn. */
  setRailHost: (host: HTMLElement | null) => void;
};

const MenuTabsContext = createContext<MenuTabs | null>(null);
export const MenuTabsProvider = MenuTabsContext.Provider;

/** Opens a picked menu in the shown tab, as in a host without live tabs. `onShown` as of `navigate`. */
export function usePickInPlace() {
  const readPlatform = useReadHostPlatform();
  return useCallback(({ href, via }: MenuPick, onShown?: () => void): PickOutcome => {
    const { pathname, navigate } = readPlatform();
    const arrives = href.split('?')[0] !== pathname;
    if (!navigate(href, { ...(arrives && { focus: 'page' as const }), onShown, via })) return 'refused';
    return arrives ? 'arrives' : 'stays';
  }, [readPlatform]);
}

/** Opens a menu picked by its name: at the tab that shows it, else in a new one (ADR-0190). Null `newTab` in a host without live tabs. */
export function useMenuPick() {
  const tabs = useContext(MenuTabsContext);
  const inPlace = usePickInPlace();
  const pickInPlace = useCallback<MenuTabs['pick']>((pick, onPicked) => { const outcome = inPlace(pick); onPicked?.(outcome); }, [inPlace]);
  return { pick: tabs?.pick ?? pickInPlace, hasTabs: tabs !== null, setNextInNewTab: tabs?.setNextInNewTab, setRailHost: tabs?.setRailHost };
}

export const isPlainClick = (event: MouseEvent) => !event.defaultPrevented && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;

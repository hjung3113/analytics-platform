import { createContext, useCallback, useContext, type MouseEvent } from 'react';
import type { MainUsageVia } from '@ap/contracts';
import { useReadHostPlatform } from '@ap/kernel/host';
import type { CopySources } from './copySource';
import type { LayoutNode, Sheet } from './layout/model';
import type { PaneSplitter } from './layout/PaneSplitter';
import type { ConditionsPreview } from './tabConditions';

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
/** What applies conditions, in a chunk of its own that the item in the menu of a page loads. */
export type TabConditionsCode = typeof import('./tabConditions');
/** A pane as the menu of its page was drawn: of whom (`useTabsOwner`), and in which tab. */
export type PaneAsked = { owner: string; tab: string; pane: string };
/** Ownership handle for one accepted `/board` redirect arrival (#4523). */
export type BoardRedirectRequest = {
  sheetId: string | null;
  isCurrent: () => boolean;
  goHome: () => void;
  onStayed: () => void;
};
/** What the tab list does for the shell around it. Arrangement reports name the tab and set of pane ids they were made in. */
export type LiveTabsHandle = {
  pick: (pick: MenuPick) => PickOutcome;
  resize: (owner: string, tab: string, pair: readonly [string, string], share: number) => void;
  arrange: (owner: string, tab: string, tree: LayoutNode, interrupted?: boolean) => void;
  openLayouts: () => void;
  focusLayouts: () => void;
  /** Redirects a legacy `/board` arrival to a saved layout tab, home, or stayed page. */
  openBoard: (request: BoardRedirectRequest) => void;
  /** Sets the width that `resize` keeps, so it comes with the code of the list and not with the start. */
  Splitter: typeof PaneSplitter;
  applyConditions: (asked: PaneAsked, code: TabConditionsCode) => boolean;
  previewConditions: (asked: PaneAsked, code: TabConditionsCode) => ConditionsPreview | undefined;
};
/** What is known of a pane: whether it is in front, whether it is alone in its group, and which group of the arrangement that is. */
export type PanePlace = { visible: boolean; lone: boolean; group: number };
export type PanePlaces = Readonly<Record<string, PanePlace>>;
/** What names a set of screens shown together, whatever their order, keeping id boundaries intact. */
export const setKeyOf = (ids: readonly string[]): string => JSON.stringify([...ids].sort());
/**
 * How the shown tab is arranged: the width of its first screen in percent of a plain pair, and `dock`, the sheet that the dock draws, null where no dock is
 * needed. `sides` is `setKeyOf` of the side ids this report was made for, null before the list has reported. Its `places` are those of the sheet's tree, for the time before the dock is there to tell them.
 */
export type Arranged = { tab: string | null; first?: string; firstPane?: string; sides: string | null; share: number; dock: { sheet: Sheet; places: PanePlaces } | null };
export type MenuTabs = {
  /** `onPicked` is told at once, or when the code of the tab list has come. A later pick takes the place of one that still waits for it. */
  pick: (pick: MenuPick, onPicked?: OnPicked) => void;
  /** Menus picked by their name open a tab of their own until this is false again. */
  setNextInNewTab: (next: boolean) => void;
  /** Where the rail draws «탭 배치» and «최근 닫은 탭» while there is no tab strip; null until it is drawn. */
  setRailHost: (host: HTMLElement | null) => void;
  /** Redirects a legacy `/board` arrival to a saved layout tab, home, or stayed page. */
  openBoard: (request: BoardRedirectRequest) => void;
  /**
   * Applies the conditions of the pane, as they are now, to every other pane of its tab. False when nothing was written, also once another person or tab is
   * there. `code` is the loaded `tabConditions`.
   */
  applyConditions: (asked: PaneAsked, code: TabConditionsCode) => boolean;
  /** The current preview, when the tab belongs to the person who opened the menu and is still shown. */
  previewConditions: (asked: PaneAsked, code: TabConditionsCode) => ConditionsPreview | undefined;
  /** Changes when the preview can: a screen of the tab was judged anew. */
  conditionSources: Pick<CopySources, 'subscribe' | 'version'>;
  /** Bumped after `LiveTabs` commits new planner inputs. */
  conditionsCommit: Pick<CopySources, 'subscribe' | 'version'>;
};

const MenuTabsContext = createContext<MenuTabs | null>(null);
export const MenuTabsProvider = MenuTabsContext.Provider;
export const useMenuTabsContext = () => useContext(MenuTabsContext);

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
  return {
    pick: tabs?.pick ?? pickInPlace,
    hasTabs: tabs !== null,
    setNextInNewTab: tabs?.setNextInNewTab,
    setRailHost: tabs?.setRailHost,
    applyConditions: tabs?.applyConditions,
    previewConditions: tabs?.previewConditions,
    conditionSources: tabs?.conditionSources,
    conditionsCommit: tabs?.conditionsCommit,
  };
}

export const isPlainClick = (event: MouseEvent) => !event.defaultPrevented && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;

import { useCallback, useContext, useLayoutEffect, useSyncExternalStore } from 'react';
import { MainTabContext, type SideWriteOptions, type TabOpenOptions, type TabWriteOptions } from './contexts';
import { usePlace } from './hooks';
import type { MainTabAction } from './main-tab-action';
import type { PaneScreen } from './PaneProviders';
import type { TabNote } from './tab-memory';
import { placeKey, recordPlace, type Place, type SideScreen } from './tab-stamp';

const NO_SIDES: readonly SideScreen[] = [];
const noSubscribe = () => () => {};
const noTab = () => '';
const noFirst = () => undefined;
const noSide = () => null;
const noSides = () => NO_SIDES;
const noRequest = () => null;
const noOpenings = () => 0;
const notSeveral = () => false;
export type { MainTabAction, SideWriteOptions, TabOpenOptions, TabWriteOptions };

/**
 * What tells the main screen of one live tab from another's (ADR-0190): empty on the tab this document opened on and in a host without
 * `mainTabs`. An outlet keys the screen by it. Inside a board pane it is still the main screen's key, not the pane's: a reader that can be
 * drawn in one uses it only where `paneId` is null.
 */
export function useTabKey(): string {
  const tabs = useContext(MainTabContext);
  const read = tabs?.screenKey ?? noTab;
  return useSyncExternalStore(tabs?.subscribe ?? noSubscribe, read, read);
}

export function useFirstSideId(): string | undefined {
  const tabs = useContext(MainTabContext);
  const read = tabs?.first ?? noFirst;
  return useSyncExternalStore(tabs?.subscribe ?? noSubscribe, read, read);
}

/** The mount key of the drawn first screen. A promoted side has its own key within the tab. */
export function useFirstScreenKey(): string {
  return placeKey(useTabKey(), recordPlace(useFirstSideId()));
}

const NO_TAB = { key: '', id: '', tab: '', place: 'main' as const, recordId: '' };
/** First-screen identity for records, with both the document's tab key and the stable tab id used in storage. */
export function useMainTabIdentity(paneId: string | null): { key: string; id: string; tab: string; place: Place; recordId: string } {
  const tabs = useContext(MainTabContext);
  const tab = useTabKey();
  const place = recordPlace(useFirstSideId());
  const readId = tabs?.tab ?? noTab;
  const id = useSyncExternalStore(tabs?.subscribe ?? noSubscribe, readId, readId);
  return paneId === null ? { key: placeKey(tab, place), id, tab, place, recordId: placeKey(id, place) } : NO_TAB;
}

/**
 * The main screen's live tab, in a host that passes `mainTabs` to `PlatformProvider`; it throws in any other.
 * `tab` is the id of the shown live tab.
 * `activate` brings a tab to `href` as one Back step: no origin, no arrival focus, no scroll. With `replace` the shown entry becomes that
 * tab's, which closes the shown one; older entries of the closed tab stay and still show it. `open` opens `href` in a tab of a new id,
 * where the person arrives as by a link. Each asks about unsaved input in both screens first. False when nothing was written; `onWritten`
 * runs once it is, also after the question. Neither takes the id of the shown tab: that writes nothing and asks nothing, since `setSide`
 * changes what is beside it and `navigate` its address. Only at an address without a menu, such as the board, `activate` takes it too and
 * brings its screens back.
 * An id that a host makes itself for `activate` or `open` has no `~`: the part before it names the cell the screen stands in (`cellOf`).
 * When restoring a tab, pass the ids from its `sides`: an accepted menu entry ends the tab's side places whose ids it omits. The guard asks
 * first when the move would discard unsaved work.
 * `first` is the optional promoted side id. Pass it to `activate` to restore the tab. `canCloseFirst` checks whether a side may take over,
 * and `closeFirst` asks to do it as one Back step. False while waiting for confirmation or if the write was refused.
 * `setSeveral` says whether the person has several tabs, and `several` gives it back, also after a reload. While they have, a document
 * opened at an address the shown tab did not show, such as a pasted link, starts a tab of its own.
 * `side` is the screen beside the first one, read from the history entry: admit it before drawing it in `SideScreenProvider`.
 * `setSide` opens, replaces or (null) closes it as one Back step at the same address. False when nothing was written, also while the
 * person is asked about unsaved input in the side screen; `replace` never asks. It belongs to the tab it was drawn for: kept past that
 * tab, it writes nothing. `sideOpenings` grows with each opening or replacement by `setSide` or `useOpenBeside`, so a host can bring
 * the person there; a `replace` write, an edit in the side screen and Back leave it. `focusRequest` is the screen
 * that is to be shown now. Its `focus` is `give` for one that was opened, or that Back, Forward or a link put in the cell that had the focus, and `keep`
 * for one that stays there with the focus while the screens beside it change. An accepted address sets it, and so does `sideFocus.ask(pane)` for a screen that
 * is there already. The host brings it to the front, gives it the focus only for `give`, and calls `sideFocus.end(request)` once it is seen; it also
 * calls `end` where the person goes on. `sideFocus.attach` takes what tells the pane that has the focus, until the host's page is hidden or gone.
 * `forget` says that a tab was closed: what the person saw in it is gone, also when it is opened again. `holdTabs` tells the tabs of the
 * list, open and closed: what the person made in a tab (`useTabWork`) stays while it is one of them, and a reload asks for the open ones.
 * A tab told before and now in neither ends at once, also while its board is shown. The one that shows a menu
 * stays for that call, since the list can be a step behind: the next one names it.
 * A tab that was never told is not ended.
 * `unsavedWork.read(place, what)` says it of the first screen of the shown tab or the one beside it: `made`, whether it holds such work that a
 * reload would lose, or what the screen tells with `useTabNote`.
 * Read it through `useSyncExternalStore` with its `subscribe`: no other part of this value changes with it.
 */
export function useMainTab() {
  const tab = useMainTabOptional();
  if (!tab) throw new Error('useMainTab needs a PlatformProvider with mainTabs');
  return tab;
}

/** Tells what holds in the nearest screen, for `unsavedWork.read`, until it is drawn no more. Nothing in a pane of another host and without `mainTabs`. */
export function useTabNote(what: TabNote, on: boolean): void {
  const notes = useContext(MainTabContext)?.unsavedWork;
  const place = usePlace();
  useLayoutEffect(() => {
    if (!on || !notes || place === 'pane') return;
    notes.note(place, what, true);
    return () => { notes.note(place, what, false); };
  }, [notes, place, what, on]);
}

/** `useMainTab` for a shell part that also runs in a host without `mainTabs`: null there. */
export function useMainTabOptional() {
  const tabs = useContext(MainTabContext);
  const screenKey = useTabKey();
  const first = useFirstSideId();
  const side = useSyncExternalStore(tabs?.subscribe ?? noSubscribe, tabs?.side ?? noSide);
  const sides = useSyncExternalStore(tabs?.subscribe ?? noSubscribe, tabs?.sides ?? noSides);
  const sideOpenings = useSyncExternalStore(tabs?.subscribe ?? noSubscribe, tabs?.sideOpenings ?? noOpenings);
  const focusRequest = useSyncExternalStore(tabs?.sideFocus.subscribe ?? noSubscribe, tabs?.sideFocus.get ?? noRequest);
  const tab = useSyncExternalStore(tabs?.subscribe ?? noSubscribe, tabs?.tab ?? noTab);
  const several = useSyncExternalStore(tabs?.subscribe ?? noSubscribe, tabs?.several ?? notSeveral);
  const mainUrl = useSyncExternalStore(tabs?.subscribe ?? noSubscribe, tabs?.mainUrl ?? noTab);
  const setSide = useCallback((screen: PaneScreen | null, { replace, onWritten }: SideWriteOptions = {}) => {
    if (!tabs) return false;
    const firstId = tabs.sides()[0]?.id ?? null;
    if (screen === null) {
      if (firstId === null) return false;
      return tabs.writeSide(screenKey, { do: 'close', id: firstId }, { kind: 'navigate', replace, onWritten, opens: false });
    }
    return tabs.writeSide(screenKey, { do: 'open', over: firstId, screen }, { kind: 'navigate', replace, onWritten, opens: !replace });
  }, [tabs, screenKey]);
  const closeSide = useCallback((id: string, { replace, onWritten }: SideWriteOptions = {}) => {
    if (!tabs) return false;
    return tabs.writeSide(screenKey, { do: 'close', id }, { kind: 'navigate', replace, onWritten, opens: false });
  }, [tabs, screenKey]);
  const act = useCallback((action: MainTabAction) => (tabs ? tabs.act(screenKey, action) : false), [tabs, screenKey]);
  const chartKeysOf = useCallback((place: Place) => tabs?.chartKeysFor(screenKey)(place), [tabs, screenKey]);
  return tabs && { screenKey, tab, mainUrl, first, canCloseFirst: tabs.canCloseFirst, closeFirst: tabs.closeFirst, putBeside: tabs.putBeside, several, setSeveral: tabs.setSeveral, open: tabs.open, activate: tabs.activate, forget: tabs.forget, holdTabs: tabs.holdTabs, unsavedWork: tabs.unsavedWork, side, sides, sideOpenings, sideFocus: tabs.sideFocus, focusRequest, setSide, closeSide, act, chartKeysOf, subscribeChartKeys: tabs.subscribeChartKeys, chartKeysVersion: tabs.chartKeysVersion };
}

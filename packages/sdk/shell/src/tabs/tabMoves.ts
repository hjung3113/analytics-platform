import { recordPlace, sidePlace, type PaneScreen, type Place } from '@ap/kernel/host';
import { MAIN_PANE } from '../frame/sideSplit';
import { layoutVersionFor, samePane, type Sheet, type TabLayoutDoc } from './layout/model';
import { closeTab, dockSheetOf, MAX_LIVE_TABS, MAX_SCREENS, openLinkTo, placesOf, projectionOf, returnTab, screensOf, sheetFromLayout, sideIdsOf, showTab, startTabs, withLink, type LiveTabs, type ShownTab } from './liveTabs';

/**
 * Where each action on the live tabs leads and where focus is then (#4523). `planMove` is the only place that decides it; `WindowTabs` carries the
 * answer out. The tables of its answers are `__tests__/tabTable.ts` and, for saved layouts, `__tests__/layoutTable.ts`.
 */
/** `last`: the menu screens shown last, for the person who has no list yet and asks for a second tab from the board. */
export type TabsState = { tabs: LiveTabs | null; shown: ShownTab; last: ShownTab | null; /** The first screen of the shown tab stands behind another one. */ firstBehind?: boolean };
export type TabAction =
  /** A menu by its name. `row`: its row in the sidebar, which also stands for the detail screens without a row under it. */
  | { do: 'pick'; menuId: string; row?: boolean }
  /** The place a system was left at, as `addressOf` writes it. */
  | { do: 'resume'; address: string }
  /** One more tab, also for an open menu. */
  | { do: 'new' }
  | { do: 'show'; id: string; replace?: boolean }
  | { do: 'close'; id: string }
  | { do: 'duplicate'; id: string; newId: string }
  | { do: 'put'; id: string }
  /** `show` false puts the tab back in its place only. */
  | { do: 'reopen'; id: string; show: boolean }
  /** The saved layout `id` of the person's `board`, in the tab `newId` when no open one is linked to it. */
  | { do: 'layout'; board: TabLayoutDoc; id: string; newId: string; replace?: boolean };
/**
 * What the plan asks about menus: the one a window starts on, the one whose row stands for a detail screen, and the address of a screen without the state
 * that nobody sees, null where the app no longer has its menu. `canMount` admits a concrete screen for a side pane.
 */
export type MenuFacts = {
  startMenuId: string | undefined;
  rowOf: (menuId: string) => string | undefined;
  addressOf: (screen: PaneScreen) => string | null;
  canMount: (screen: PaneScreen) => boolean;
  /** Whether a concrete screen has a registered address and the current user may open it as a tab's first screen. */
  canOpenFirst?: (screen: PaneScreen) => boolean;
};

/**
 * `here`: the shown tab goes to the menu, as in a shell without tabs. `open`: a new tab arrives at it. For both the write gives focus. `show`: a tab as it was
 * left, as one Back step or in the place of the entry (`replace`). `none`: the history stays.
 */
export type TabWrite = { do: 'none' | 'here' | 'open' } | { do: 'show'; sheet: Sheet; replace?: boolean }
  | { do: 'put'; source: string; places: readonly { place: Place; screen: PaneScreen }[]; shown: ShownTab };
/**
 * `caller`: it stays with who asked. `{ side }`: the screen with that pane id, the first one (`MAIN_PANE`) too when it stands behind another. `tab`: the card of the shown tab, or the page's title where no strip is drawn.
 * `cards`: the card of the first of these other tabs that is still there and still hidden, else as `tab`.
 */
export type FocusAim = 'caller' | { side: string } | 'tab' | { cards: readonly string[] };
export type TabMove = {
  write: TabWrite;
  /** The list once the write is accepted, from the one there is by then. */
  list: (held: LiveTabs | null) => LiveTabs | null;
  focus: FocusAim;
  /** The tab stays marked for a moment: a menu click led there. */
  flash?: boolean;
  /** No more tabs may be opened. Nothing else happens. */
  full?: boolean;
  /** The app has the menu of no screen of the layout any more. Nothing else happens. */
  removed?: boolean;
  putBlocked?: 'full' | 'noMenu' | 'unavailable';
};

/** Whether the app still has the menu of a screen, with the params that the screen names. */
export type HasMenu = (screen: PaneScreen) => boolean;
/** One of the screens is of a menu that the app no longer has. */
export const hasRemoved = (screens: readonly PaneScreen[], hasMenu: HasMenu): boolean => !screens.every(hasMenu);
/** The removed screens of `held` that `kept` has not: another layout or tab in its place would drop them. */
export const removedBeyond = (held: readonly PaneScreen[], kept: readonly PaneScreen[], hasMenu: HasMenu): boolean => !held.every(screen => hasMenu(screen) || kept.some(one => samePane(one, screen)));

/**
 * The open tab that has the layout `sheet` and can be shown. One whose first screen is of a removed menu cannot, and one with such a screen that the
 * layout has not gives way too: the layout then opens in a new tab, which takes the link.
 */
export const openTabOf = (tabs: LiveTabs, sheet: string, layout: readonly PaneScreen[], hasMenu: HasMenu, canFirst: HasMenu = hasMenu): string | undefined => {
  const tab = openLinkTo(tabs, sheet)?.tab;
  const shows = tabs.board.sheets.find(({ id }) => id === tab);
  const screens = shows ? screensOf(shows) : [];
  return screens.length > 0 && canFirst(screens[0]) && !removedBeyond(screens, layout, hasMenu) ? tab : undefined;
};

const same = (held: LiveTabs | null) => held;
const stay = (focus: FocusAim): TabMove => ({ write: { do: 'none' }, list: same, focus });
const tabOf = (tabs: LiveTabs, id: string) => tabs.board.sheets.find(sheet => sheet.id === id);

/** The list as the entry shows it: a person with one tab has none yet. */
export const listNow = ({ tabs, shown, last }: TabsState): LiveTabs => (tabs ? showTab(tabs, shown) : startTabs(null, shown.screens.length === 0 && last?.tab === shown.tab ? last : shown));

/**
 * The open tab that shows what was picked. The best match comes first; for one match the shown tab with both its screens comes before the others, and
 * of those a first screen before one beside another.
 */
function findOpen({ board }: LiveTabs, shownId: string, matches: readonly ((screen: PaneScreen) => boolean)[]): { sheet: Sheet; pane: string | null } | null {
  const places = board.sheets.flatMap(sheet => sheet.panes.flatMap(({ id, screen }, at) => (screen ? [{ sheet, screen, pane: at > 0 ? id : null }] : [])));
  const rank = ({ sheet, pane }: { sheet: Sheet; pane: string | null }) => (sheet.id === shownId ? 0 : 2) + (pane !== null ? 1 : 0);
  places.sort((a, b) => rank(a) - rank(b));
  for (const match of matches) {
    const found = places.find(({ screen }) => match(screen));
    if (found) return { sheet: found.sheet, pane: found.pane };
  }
  return null;
}

function planPick(state: TabsState, action: Extract<TabAction, { do: 'pick' | 'resume' | 'new' }>, facts: MenuFacts): TabMove {
  const { shown } = state;
  const now = listNow(state);
  const matches = {
    pick: ({ menuId }: PaneScreen) => action.do === 'pick' && menuId === action.menuId,
    detail: ({ menuId }: PaneScreen) => action.do === 'pick' && action.row === true && facts.rowOf(menuId) === action.menuId,
    address: (screen: PaneScreen) => action.do === 'resume' && facts.addressOf(screen) === action.address,
  };
  const found = findOpen(now, shown.tab, Object.values(matches));
  if (found) {
    const { sheet, pane } = found;
    // The first screen can stand behind another one of its tab, and then has to come to the front.
    const inDock = dockSheetOf(sheet);
    const behind = inDock !== null && placesOf(inDock)[MAIN_PANE]?.visible === false;
    if (sheet.id !== shown.tab) return { ...showing(sheet), focus: pane !== null ? { side: pane } : behind ? { side: MAIN_PANE } : 'caller', flash: true };
    // From an address of no menu, such as the board, the tab comes back with both its screens.
    if (shown.screens.length === 0) return { ...showing(sheet), focus: pane !== null ? { side: pane } : behind ? { side: MAIN_PANE } : 'tab', flash: true };
    if (pane !== null) return stay({ side: pane });
    // The menu the shown tab is on leads to its start, as in a shell without tabs. The address it is at leads nowhere.
    const focus: FocusAim = state.firstBehind ? { side: MAIN_PANE } : 'caller';
    return action.do === 'pick' ? { write: { do: 'here' }, list: same, focus } : stay(focus);
  }
  // A tab whose record, open or closed, holds no screen has nothing to keep, and one that only ever showed the start screen gives way to a menu.
  // «새 탭» is always a tab of its own.
  // A visit to the board or a share address leaves no record: the list has no address to lose there, and Back still returns to it.
  const open = tabOf(now, shown.tab);
  const record = (open ?? now.closed.find(({ sheet }) => sheet.id === shown.tab)?.sheet)?.panes.flatMap(({ screen, previous }) => [screen, previous].flatMap(one => one ?? [])) ?? [];
  const gives = action.do === 'pick' ? record.every(({ menuId }) => menuId === facts.startMenuId) : action.do === 'resume' && record.length === 0;
  if (gives && open) return { write: { do: 'here' }, list: same, focus: 'caller' };
  if (now.board.sheets.length >= MAX_LIVE_TABS) return { ...stay('caller'), full: true };
  return gives ? { write: { do: 'here' }, list: same, focus: 'caller' } : { write: { do: 'open' }, list: held => held ?? now, focus: 'caller' };
}

const showing = (sheet: Sheet, { replace, list = same }: { replace?: boolean; list?: TabMove['list'] } = {}): TabMove => ({
  write: { do: 'show', sheet, replace },
  // The screens are the ones the entry is given, so the card is there with them.
  list: held => {
    const next = list(held);
    if (!next) return next;
    const sideIds = sideIdsOf(sheet);
    return showTab(next, { tab: sheet.id, screens: screensOf(sheet), ...(sideIds.length > 0 && { sideIds }), ...(sheet.first !== undefined && { first: sheet.first }) });
  },
  focus: 'tab',
});

/** The answer to `action`. Total: an action on a tab that is gone, or not closed any more, only says where focus goes. */
export function planMove(state: TabsState, action: TabAction, facts: MenuFacts): TabMove {
  const { shown } = state;
  const now = listNow(state);
  const full = now.board.sheets.length >= MAX_LIVE_TABS;
  switch (action.do) {
    case 'pick': case 'resume': case 'new': return planPick(state, action, facts);
    case 'show': {
      const sheet = tabOf(now, action.id);
      return !sheet || (sheet.id === shown.tab && shown.screens.length > 0) ? stay('tab') : showing(sheet, { replace: action.replace });
    }
    case 'duplicate': {
      const sheet = tabOf(now, action.id);
      if (!sheet) return stay('tab');
      if (full) return { ...stay('caller'), full: true };
      const { first: _first, originalPane: _original, ...rest } = sheet;
      const copy = { ...rest, id: action.newId };
      return showing(copy, { list: held => {
        if (!held) return held;
        const sheets = [...held.board.sheets, copy];
        return { ...held, board: { ...held.board, v: layoutVersionFor(sheets), sheets } };
      } });
    }
    case 'put': {
      const source = tabOf(now, action.id);
      if (!source || source.id === shown.tab) return stay('caller');
      if (shown.screens.length === 0) return { ...stay('caller'), putBlocked: 'noMenu' };
      const places = source.panes.flatMap(({ id, screen }, at) => screen ? [{ place: at === 0 ? recordPlace(source.first) : sidePlace(id), screen }] : []);
      if (shown.screens.length + places.length > MAX_SCREENS) return { ...stay('caller'), putBlocked: 'full' };
      if (places.length === 0 || places.some(({ screen }) => !facts.canMount(screen))) {
        return { ...stay('caller'), putBlocked: 'unavailable' };
      }
      return { ...stay('caller'), write: { do: 'put', source: source.id, places, shown } };
    }
    case 'reopen': {
      const closed = now.closed.find(({ sheet }) => sheet.id === action.id);
      if (!closed) return action.show ? planMove(state, { do: 'show', id: action.id }, facts) : stay('tab');
      if (full) return { ...stay('caller'), full: true };
      return action.show ? showing(closed.sheet) : { ...stay('tab'), list: held => held && returnTab(held, action.id) };
    }
    case 'layout': {
      const saved = action.board.sheets.find(({ id }) => id === action.id);
      const seen = saved && projectionOf(saved);
      if (!seen || seen.screens.length === 0) return stay('caller');
      const hasMenu: HasMenu = screen => facts.addressOf(screen) !== null;
      const canFirst: HasMenu = facts.canOpenFirst ?? hasMenu;
      const sheet = sheetFromLayout(saved, action.newId, canFirst);
      if (!sheet) return { ...stay('caller'), removed: true };
      const linked = openTabOf(now, action.id, seen.screens, hasMenu, canFirst);
      if (linked !== undefined) return planMove(state, { do: 'show', id: linked, replace: action.replace }, facts);
      if (full) return { ...stay('caller'), full: true };
      return showing(sheet, { replace: action.replace, list: held => {
        const { board, ...rest } = held ?? now;
        const links = rest.links?.filter(link => link.sheet !== action.id);
        const blank = action.replace && board.sheets.length === 1 && screensOf(board.sheets[0]).length === 0;
        const sheets = blank ? [sheet] : [...board.sheets, sheet];
        return withLink({ ...rest, links, board: { ...board, v: layoutVersionFor(sheets), sheets } }, sheet.id, { sheet: action.id, seen });
      } });
    }
    case 'close': {
      const closed = closeTab(now, action.id);
      if (!closed) return stay('tab');
      const list = (held: LiveTabs | null) => (held && closeTab(held, action.id)?.tabs) ?? held;
      if (action.id === shown.tab) return showing(closed.next, { replace: true, list });
      // Never the shown tab while another hidden one is left: one more Delete would close the screen the person is looking at (#4748).
      const { sheets } = now.board;
      const at = sheets.findIndex(({ id }) => id === action.id);
      const cards = [...sheets.slice(at + 1), ...sheets.slice(0, at).reverse()].map(({ id }) => id).filter(id => id !== shown.tab);
      return { ...stay({ cards }), list };
    }
  }
}

/** The one card that Tab reaches, and that gets the focus meant for the shown tab: the first one while the list does not hold the tab of the entry, as on a board entry of a closed tab. */
export const stopOf = (sheets: readonly Sheet[], entryId: string): string | undefined => (sheets.some(({ id }) => id === entryId) ? entryId : sheets.at(0)?.id);

/** The place focus goes to: a card by its id, a side screen by its pane id, the page's title, or null where it stays. */
export type FocusSpot = { card: string } | { side: string } | 'title' | null;
/**
 * The list and the place of focus once the write of `move` is done; `tab` is the one the entry then belongs to. `callerGone`: who asked cannot keep
 * focus, because a question about unsaved input took it first or, like a toast, it goes as it is pressed.
 */
export function landMove(move: TabMove, held: LiveTabs | null, tab: string, callerGone: boolean, putIds: readonly string[] = []): { tabs: LiveTabs | null; focus: FocusSpot } {
  if (move.write.do === 'put') {
    const { source, places, shown } = move.write;
    const first = putIds[0];
    if (!held || first === undefined || putIds.length !== places.length) return { tabs: held, focus: null };
    const expanded = showTab(held, { ...shown, screens: [...shown.screens, ...places.map(({ screen }) => screen)], sideIds: [...shown.sideIds ?? [], ...putIds] });
    return { tabs: closeTab(expanded, source)?.tabs ?? expanded, focus: { side: first } };
  }
  const tabs = move.list(held);
  if (typeof move.focus === 'object' && 'side' in move.focus) return { tabs, focus: move.focus };
  if (move.write.do === 'here' || move.write.do === 'open') return { tabs, focus: null };
  if (move.focus === 'caller' && !callerGone) return { tabs, focus: null };
  const sheets = tabs?.board.sheets ?? [];
  const { focus } = move;
  const aimed = (typeof focus === 'object' && 'cards' in focus ? focus.cards.find(id => id !== tab && sheets.some(sheet => sheet.id === id)) : undefined) ?? stopOf(sheets, tab);
  const card = sheets.length > 1 ? aimed : undefined;
  return { tabs, focus: card === undefined ? 'title' : { card } };
}

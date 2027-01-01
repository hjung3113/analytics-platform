import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { RETURN_TO_KEY } from '@ap/contracts';
import { pathFor, UNDO_WINDOW_MS, useI18n } from '@ap/kernel';
import { canMountPaneScreen, paneHref, useHostPlatformSelector, useLeaveRequest, useMainTab } from '@ap/kernel/host';
import type { CopySources } from './copySource';
import { hasAddress } from './layout/menus';
import { moveSheet, newSheet, type Sheet } from './layout/model';
import { MAIN_PANE } from '../frame/sideSplit';
import { useForPerson } from './forPerson';
import { dockSheetOf, MAX_LIVE_TABS, onTabs, placesOf, projectionOf, screensOf, shareOf, showTab, startTabs, treeKeyOf, withShare, withTree, type ShownTab } from './liveTabs';
import { useLiveTabs } from './liveTabsSession';
import { LayoutMenu } from './LayoutMenu';
import { PaneSplitter } from './layout/PaneSplitter';
import { setKeyOf, type Arranged, type BoardRedirectRequest, type LiveTabsHandle, type MenuPick, type PaneAsked, type PickOutcome, type TabConditionsCode } from './menuPick';
import { TabList } from './TabList';
import { landMove, planMove, type FocusSpot, type MenuFacts, type TabAction } from './tabMoves';
import { tabNames } from './tabNames';
import { tabsText } from './text';
import { TabStrip } from './TabStrip';
import { useShownTab } from './useShownTab';
import { useSavedLayouts } from './useSavedLayouts';
import { useTabScroll } from './useTabScroll';

// In the menu of each screen of a tab with several, which has this code by then.
export { ApplyConditionsItem, PaneGroupTitle } from './ApplyConditionsItem';

/** How long the tab a menu click led to stays marked. */
const FLASH_MS = 1200;

type Props = {
  owner: string;
  /** The menu screens shown last. */
  last: RefObject<ShownTab | null>;
  attach: (handle: LiveTabsHandle | null) => void;
  inPlace: (pick: MenuPick, onShown?: () => void) => PickOutcome;
  hidden: boolean;
  /** The two screens stand over each other and scroll together. */
  stacked: boolean;
  /** The panes a person sees: `MAIN_PANE`, and the ids of side screens. The others stand behind them or are not placed yet. */
  inFront: readonly string[];
  railHost: HTMLElement | null;
  copySources: CopySources;
  onConditionsCommit: () => void;
  onArranged: (arranged: Arranged) => void;
};

/** The live tabs of one person (`owner`, its key): keeps the list with what the history entry shows, opens and closes tabs, and draws the strip. */
export function LiveTabs({ owner, last, attach, inPlace, hidden, stacked, inFront, railHost, copySources, onConditionsCommit, onArranged }: Props) {
  const main = useMainTab();
  const leave = useLeaveRequest();
  const { registry, canOpen, toast, pageNavigation, isCurrentGeneration, appliedUrl } = useHostPlatformSelector(({ registry, canOpen, toast, pageNavigation, isCurrentGeneration, appliedUrl }) => ({ registry, canOpen, toast, pageNavigation, isCurrentGeneration, appliedUrl }), 'shallow');
  const { tabs, update } = useLiveTabs(owner, registry);
  const shown = useShownTab();
  // Before `attach`, which can open a tab at once: the place of the shown one is written down by then.
  const { onReturn } = useTabScroll(shown, stacked, inFront);
  const forPerson = useForPerson();
  const { lang, tx } = useI18n();
  const text = tabsText(lang);
  const [flash, setFlash] = useState<string | null>(null);
  const [listOpen, setListOpen] = useState(false);
  const [copies] = useState(() => new Map<string, number>());
  const [landing, setLanding] = useState<Exclude<FocusSpot, { side: string }>>(null);
  /** A pane is asked for as the write lands; the title and the tabs take the focus once they are drawn. */
  const landOn = (spot: FocusSpot) => {
    const pane = typeof spot === 'object' && spot !== null && 'side' in spot;
    if (pane) main.sideFocus.ask(spot.side);
    setLanding(pane ? null : spot);
  };
  const strip = useRef<{ focus: (id: string) => boolean }>(null);
  const layoutMenu = useRef<{ focus: () => void }>(null);

  // A person who goes on with one tab takes the closed ones along, not the others of an earlier list.
  const { several, setSeveral, holdTabs } = main;
  const started = useRef(false);
  useLayoutEffect(() => {
    if (started.current) return;
    started.current = true;
    if (!several) update(held => held && startTabs(held, shown));
  }, [several, shown, update]);
  useLayoutEffect(() => { update(held => held && showTab(held, shown)); }, [shown, tabs, update]);
  const count = tabs?.board.sheets.length ?? 1;
  useLayoutEffect(() => { setSeveral(count > 1); }, [count, setSeveral]);
  useLayoutEffect(() => {
    // The list as it is by now: the effects above can have changed it since this render, and a tab told here and missing later counts as closed.
    let now = tabs;
    update(held => (now = held), { save: false });
    if (!now) return;
    const open = now.board.sheets;
    const closed = now.closed.map(({ sheet }) => sheet);
    holdTabs(open.map(({ id }) => id), closed.map(({ id }) => id));
  }, [tabs, update, holdTabs]);

  // An effect, not a layout effect: a menu search that closes with the pick lets go of focus in the clean-up of its effects, which runs before.
  useEffect(() => {
    if (!landing) return;
    setLanding(null);
    if (landing !== 'title' && strip.current?.focus(landing.card)) return;
    pageNavigation.requestPage();
  }, [landing, pageNavigation]);
  const onScreen = shown.screens.length > 0;
  useLayoutEffect(() => {
    if (flash === null) return;
    const timer = setTimeout(() => { setFlash(null); }, FLASH_MS);
    return () => { clearTimeout(timer); };
  }, [flash]);

  // The one tab of a person without a list yet has a name too, for its layout.
  const named = useMemo(() => tabs ?? startTabs(null, shown), [tabs, shown]);
  const names = useMemo(() => tabNames(registry, named.board.sheets, copies, { lang, tx, unknown: text.unknown, canOpen, closed: named.closed.map(({ sheet }) => sheet) }), [registry, named, copies, lang, tx, text, canOpen]);
  // Of the list as the entry shows it, also in the commit before the list holds that itself: the screens are never drawn in the places of others.
  const active = useMemo(() => showTab(named, shown).board.sheets.find(({ id }) => id === shown.tab), [named, shown]);
  const starting = tabs === null ? named : null;
  useLayoutEffect(() => {
    if (!active) return;
    const sheet = dockSheetOf(active);
    onArranged({ tab: active.id, first: active.first, firstPane: active.panes[0].id, sides: setKeyOf(active.panes.slice(1).map(({ id }) => id)), share: shareOf(active), dock: sheet && { sheet, places: placesOf(sheet) } });
  }, [active, onArranged]);
  const nameOf = (id: string) => names.get(id)?.full ?? '';
  const startMenu = registry.platformHome;
  const canOpenFirst = (screen: { menuId: string; params: Record<string, string>; query: string }) =>
    hasAddress(registry, screen) && canOpen(screen.menuId);
  /** The address of a tab's first screen; the start screen where it has none any more. */
  const hrefOf = (sheet: Sheet) => {
    const [first] = screensOf(sheet);
    return first && canOpenFirst(first) ? paneHref(registry, first) : startMenu ? pathFor(startMenu, {}) : '/';
  };
  /** An address as a space remembers it, without the way back, and without the page state its menu keeps out of sight. */
  const placeOf = (href: string) => {
    const [path, query = ''] = href.split('?');
    const pairs = new URLSearchParams(query);
    for (const key of [RETURN_TO_KEY, ...(registry.matchRoute(path)?.menu.hiddenPageKeys ?? [])]) pairs.delete(key);
    return `${path}?${pairs.toString()}`;
  };
  const facts: MenuFacts = {
    startMenuId: startMenu?.id,
    rowOf: id => { const menu = registry.has(id) ? registry.menuById(id) : null; return menu?.navHidden ? menu.parent : undefined; },
    addressOf: screen => (hasAddress(registry, screen) ? placeOf(paneHref(registry, screen)) : null),
    canMount: screen => canMountPaneScreen(registry, canOpen, screen),
    canOpenFirst,
  };
  const moveFor = (action: TabAction) => planMove({ tabs, shown, last: last.current, firstBehind: inFront.length > 0 && !inFront.includes(MAIN_PANE) }, action, facts);

  /** Carries out what `planMove` answers. `picked` is the menu for a write that leads to one; `onDone` runs once the write is accepted. */
  const act = (action: TabAction, { picked, callerGone = false, onDone, run, onRefused, onCancelled }: { picked?: MenuPick; callerGone?: boolean; onDone?: () => void; run?: () => boolean; onRefused?: () => void; onCancelled?: () => void } = {}): PickOutcome => {
    const { write, ...move } = moveFor(action);
    if (move.putBlocked) return 'refused';
    if (move.full) toast(text.full(MAX_LIVE_TABS), { tone: 'warning' });
    if (move.removed) toast(text.layouts.noneOpens, { tone: 'warning' });
    let gone = callerGone;
    let outcome: PickOutcome = 'refused';
    const land = (tab: string, putIds?: readonly string[]) => {
      update(held => {
        const landed = landMove({ write, ...move }, held, tab, gone, putIds);
        landOn(landed.focus);
        outcome = landed.focus || write.do === 'open' ? 'arrives' : 'stays';
        return landed.tabs;
      });
      if (move.flash) setFlash(tab);
      onDone?.();
    };
    switch (write.do) {
      case 'here': {
        if (!picked) return outcome;
        const { focus } = landMove({ write, ...move }, tabs, shown.tab, gone);
        if (!focus) return inPlace(picked);
        // The screen comes to the front once its address is the one shown, also later, after a question. The focus is then not for who asked.
        let isShown = false;
        inPlace(picked, () => { isShown = true; landOn(focus); });
        return isShown ? 'arrives' : 'refused';
      }
      case 'open': {
        const id = newSheet('', new Set()).id;
        if (picked) main.open(id, picked.href, { via: picked.via, onWritten: () => { land(id); } });
        break;
      }
      case 'show': {
        const { sheet, replace } = write;
        const sides = sheet.panes.slice(1).flatMap(({ id, screen }) => (screen ? [{ id, screen }] : []));
        main.activate(sheet.id, hrefOf(sheet), sides, { replace, first: sheet.first, run, onWritten: () => { onReturn(sheet.id); land(sheet.id); }, onRefused, onCancelled });
        break;
      }
      case 'put': {
        main.putBeside(write.source, write.places, { run: () => leave === null, onWritten: ids => {
          land(shown.tab, ids);
          main.forget(write.source);
        } });
        break;
      }
      case 'none': land(shown.tab);
    }
    // The question takes focus from who asked, so what is written after it cannot leave it there.
    gone = true;
    return move.full || move.removed ? 'refused' : outcome;
  };
  const pick = (picked: MenuPick): PickOutcome => {
    const { menuId, row, recorded } = picked;
    return act(picked.newTab ? { do: 'new' } : recorded === undefined ? { do: 'pick', menuId, row } : { do: 'resume', address: placeOf(recorded) }, { picked });
  };
  const layouts = useSavedLayouts({ tabs, held: named, shown, last, onList: update });
  const openLayout = (id: string) => {
    const board = layouts.docWithSheet(id);
    if (board) act({ do: 'layout', board, id, newId: newSheet('', new Set()).id });
  };
  const openBoard = (request: BoardRedirectRequest) => {
    if (!request.isCurrent()) return;
    const { board, notice } = layouts.readBoard();
    const canOpenSheet = (sheet: Sheet) => projectionOf(sheet).screens.some(canOpenFirst);
    const candidates = [
      request.sheetId ? board.sheets.find(s => s.id === request.sheetId) : undefined,
      board.sheets.find(s => s.id === board.activeSheetId),
    ];
    const target = candidates.find((s): s is Sheet => s !== undefined && canOpenSheet(s));
    if (!target) {
      if (notice) toast(notice, { tone: 'warning' });
      request.goHome();
      return;
    }
    const action: TabAction = { do: 'layout', board, id: target.id, newId: newSheet('', new Set()).id, replace: true };
    if (moveFor(action).full) {
      toast(text.full(MAX_LIVE_TABS), { tone: 'warning' });
      request.goHome();
      return;
    }
    const stayed = () => { if (request.isCurrent()) request.onStayed(); };
    act(action, { run: request.isCurrent, onRefused: stayed, onCancelled: stayed });
  };
  /** Its popover belongs to what it was opened over: another tab or a review closes it. */
  const place = hidden ? null : `${shown.tab} ${onScreen}`;
  const [layoutsAt, setLayoutsAt] = useState<string | null>(null);
  if (layoutsAt !== null && layoutsAt !== place) setLayoutsAt(null);
  const openLayouts = () => { setLayoutsAt(place); };
  const conditionsEnv = () => ({ registry, canOpen, isCurrentGeneration, mainUrl: appliedUrl, getCopySource: copySources.get, lang, tx });
  const isShown = (asked: PaneAsked) => asked.owner === owner && asked.tab === shown.tab;
  const runConditions = (mod: TabConditionsCode, asked: PaneAsked) =>
    isShown(asked) && mod.runTabConditions(shown, asked.pane, { ...conditionsEnv(), act: main.act, toast, forPerson });
  const previewConditions = (mod: TabConditionsCode, asked: PaneAsked) =>
    (isShown(asked) ? mod.previewTabConditions(shown, asked.pane, conditionsEnv()) : undefined);

  const actions = useRef({ pick, act, openLayouts, openBoard, runConditions, previewConditions });
  useLayoutEffect(() => {
    actions.current = { pick, act, openLayouts, openBoard, runConditions, previewConditions };
    onConditionsCommit();
  });
  const shownForReports = useRef(shown);
  useLayoutEffect(() => { shownForReports.current = shown; }, [shown]);
  const show = (id: string) => { act({ do: 'show', id }); };
  const close = (id: string) => {
    if (count < 2 || !tabs?.board.sheets.some(sheet => sheet.id === id)) return;
    const name = nameOf(id);
    const undo = forPerson((back: boolean) => { actions.current.act({ do: 'reopen', id, show: back }, { callerGone: true }); });
    const wasShown = id === shown.tab;
    act({ do: 'close', id }, { onDone: () => { main.forget(id); toast(text.closed(name), { action: { label: text.undo, onAction: () => { undo(wasShown); } }, durationMs: UNDO_WINDOW_MS }); } });
  };

  useLayoutEffect(() => {
    attach({
      Splitter: PaneSplitter,
      pick: picked => actions.current.pick(picked),
      openLayouts: () => { actions.current.openLayouts(); },
      focusLayouts: () => { layoutMenu.current?.focus(); },
      openBoard: request => { actions.current.openBoard(request); },
      // Reports carry the tab and full set they were made in.
      resize: (ownerAtPress, tab, pair, next) => {
        if (ownerAtPress !== owner) return;
        update(held => {
          const list = held ?? starting;
          return list && withShare(list, tab, next, pair);
        });
      },
      arrange: (ownerAtPress, tab, tree, interrupted) => {
        if (ownerAtPress !== owner) return;
        update(held => {
          const list = held ?? starting;
          if (!list) return list;
          // A gesture canceled by the dock may save only to a set that the shell left.
          const entry = shownForReports.current;
          const current = interrupted ? showTab(list, entry) : list;
          const active = interrupted && entry.tab === tab && entry.screens.length > 0 && current.board.sheets.find(sheet => sheet.id === tab);
          if (active && treeKeyOf(tree) === treeKeyOf(active.tree)) return list;
          return withTree(current, tab, tree, true);
        });
      },
      applyConditions: (asked, code) => actions.current.runConditions(code, asked),
      previewConditions: (asked, code) => actions.current.previewConditions(code, asked),
    });
    return () => { attach(null); };
  }, [attach, update, starting, owner]);

  const sheets = tabs?.board.sheets ?? [];
  const list = tabs && <TabList tabs={tabs} shownId={shown.tab} names={names} open={listOpen} onOpenChange={setListOpen} text={text}
    onShow={show} onReopen={id => { act({ do: 'reopen', id, show: true }); }} />;
  if (hidden) return null;
  const alone = sheets.length < 2;
  const layoutsButton = <LayoutMenu ref={layoutMenu} layouts={layouts} open={layoutsAt === place} onOpenChange={next => { setLayoutsAt(next ? place : null); }} rail={alone}
    name={names.get(shown.tab)} mark={layouts.marks.get(shown.tab)} screens={shown.screens.length} onOpen={openLayout} />;
  if (!tabs || alone) return railHost && createPortal(<>{tabs && tabs.closed.length > 0 && list}{layoutsButton}</>, railHost);
  return <TabStrip ref={strip} sheets={sheets} entryId={shown.tab} onScreen={onScreen} names={names} marks={layouts.marks} flash={flash} text={text} list={list} hasClosed={tabs.closed.length > 0} layouts={layoutsButton}
    putReason={id => { const reason = planMove({ tabs, shown, last: null }, { do: 'put', id }, facts).putBlocked; return reason && text.putBlocked[reason]; }}
    onPut={id => { act({ do: 'put', id }); }}
    onShow={show} onClose={close} onDuplicate={id => { act({ do: 'duplicate', id, newId: newSheet('', new Set()).id }); }} onMove={(id, to) => { update(held => held && onTabs(held, board => moveSheet(board, id, to))); }} />;
}

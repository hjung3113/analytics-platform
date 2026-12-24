import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { RETURN_TO_KEY } from '@ap/contracts';
import { pathFor, UNDO_WINDOW_MS, useI18n } from '@ap/kernel';
import { paneHref, useHostPlatformSelector, useMainTab } from '@ap/kernel/host';
import { motionScroll } from '@ap/ui';
import { moveSheet, newSheet, type Sheet } from '../board/boardModel';
import { useForPerson } from './forPerson';
import { MAX_LIVE_TABS, onTabs, screensOf, shareOf, showTab, startTabs, withShare, type ShownTab } from './liveTabs';
import { useLiveTabs } from './liveTabsSession';
import type { LiveTabsHandle, MenuPick, PickOutcome } from './menuPick';
import { TabList } from './TabList';
import { landMove, planMove, type FocusSpot, type MenuFacts, type TabAction } from './tabMoves';
import { tabNames } from './tabNames';
import { tabsText } from './text';
import { TabStrip } from './TabStrip';
import { useShownTab } from './useShownTab';

/** What scrolls in the content area: the first screen, the one beside it, and both together where they are stacked. */
const SCROLLERS = ['#platform-main', '[data-side-scroll]', '[data-board-window-area]'];
/** All tabs share one scrollport, so a tab would open where the one before it stood. */
const toTop = () => {
  for (const element of SCROLLERS.map(selector => document.querySelector(selector))) if (element) motionScroll(element, () => { element.scrollTop = 0; });
};
/** How long the tab a menu click led to stays marked. */
const FLASH_MS = 1200;

type Props = {
  owner: string;
  /** The menu screens shown last. */
  last: RefObject<ShownTab | null>;
  attach: (handle: LiveTabsHandle | null) => void;
  inPlace: (pick: MenuPick) => PickOutcome;
  hidden: boolean;
  railHost: HTMLElement | null;
  /** The width of the first screen in the shown tab, in percent. */
  onShare: (share: number) => void;
  /** Brings the person to the screen beside the first one. */
  onSide: () => void;
};

/** The live tabs of one person (`owner`, its key): keeps the list with what the history entry shows, opens and closes tabs, and draws the strip. */
export function LiveTabs({ owner, last, attach, inPlace, hidden, railHost, onShare, onSide }: Props) {
  const main = useMainTab();
  const { tabs, update } = useLiveTabs(owner);
  const shown = useShownTab();
  const { registry, toast, pageNavigation } = useHostPlatformSelector(({ registry, toast, pageNavigation }) => ({ registry, toast, pageNavigation }), 'shallow');
  const forPerson = useForPerson();
  const { lang, tx } = useI18n();
  const text = tabsText(lang);
  const [flash, setFlash] = useState<string | null>(null);
  const [listOpen, setListOpen] = useState(false);
  const [copies] = useState(() => new Map<string, number>());
  const [landing, setLanding] = useState<FocusSpot>(null);
  const strip = useRef<{ focus: (id: string) => boolean }>(null);

  // A person who goes on with one tab takes the closed ones along, not the others of an earlier list.
  const { several, setSeveral } = main;
  const started = useRef(false);
  useLayoutEffect(() => {
    if (started.current) return;
    started.current = true;
    if (!several) update(held => held && startTabs(held, shown));
  }, [several, shown, update]);
  useLayoutEffect(() => { update(held => held && showTab(held, shown)); }, [shown, tabs, update]);
  const count = tabs?.board.sheets.length ?? 1;
  useLayoutEffect(() => { setSeveral(count > 1); }, [count, setSeveral]);

  const active = tabs?.board.sheets.find(({ id }) => id === shown.tab);
  const share = active ? shareOf(active) : 50;
  useLayoutEffect(() => { onShare(share); }, [share, shown.tab, onShare]);
  // An effect, not a layout effect: a menu search that closes with the pick lets go of focus in the clean-up of its effects, which runs before.
  useEffect(() => {
    if (!landing) return;
    setLanding(null);
    if (landing === 'side') { onSide(); return; }
    if (landing !== 'title' && strip.current?.focus(landing.card)) return;
    pageNavigation.requestPage();
    // A share address has no title that takes it.
    if (document.activeElement === document.body) document.getElementById('platform-main')?.focus({ preventScroll: true });
  }, [landing, onSide, pageNavigation]);
  const onScreen = shown.screens.length > 0;
  // By every way, Back too. From an address of no menu, such as the board, the same tab comes back.
  const drawn = useRef(onScreen ? shown.tab : null);
  useLayoutEffect(() => {
    if (onScreen && drawn.current !== shown.tab) toTop();
    drawn.current = onScreen ? shown.tab : null;
  }, [shown.tab, onScreen]);
  useLayoutEffect(() => {
    if (flash === null) return;
    const timer = setTimeout(() => { setFlash(null); }, FLASH_MS);
    return () => { clearTimeout(timer); };
  }, [flash]);

  const names = useMemo(() => tabNames(registry, [...(tabs?.board.sheets ?? []), ...(tabs?.closed ?? []).map(({ sheet }) => sheet)], copies, { lang, tx, unknown: text.unknown }), [registry, tabs, copies, lang, tx, text]);
  const nameOf = (id: string) => names.get(id)?.full ?? '';
  const startMenu = registry.platformHome;
  /** The address of a tab's first screen; the start screen where its menu is gone. */
  const hrefOf = (sheet: Sheet) => {
    const [first] = screensOf(sheet);
    return first && registry.has(first.menuId) ? paneHref(registry, first) : startMenu ? pathFor(startMenu, {}) : '/';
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
    addressOf: screen => (registry.has(screen.menuId) ? placeOf(paneHref(registry, screen)) : null),
  };

  /** Carries out what `planMove` answers. `picked` is the menu for a write that leads to one; `onDone` runs once the write is accepted. */
  const act = (action: TabAction, { picked, callerGone = false, onDone }: { picked?: MenuPick; callerGone?: boolean; onDone?: () => void } = {}): PickOutcome => {
    const { write, ...move } = planMove({ tabs, shown, last: last.current }, action, facts);
    if (move.full) toast(text.full(MAX_LIVE_TABS), { tone: 'warning' });
    let gone = callerGone;
    let outcome: PickOutcome = 'refused';
    const land = (tab: string) => {
      update(held => {
        const landed = landMove({ write, ...move }, held, tab, gone);
        setLanding(landed.focus);
        outcome = landed.focus || write.do === 'open' ? 'arrives' : 'stays';
        return landed.tabs;
      });
      if (move.flash) setFlash(tab);
      onDone?.();
    };
    switch (write.do) {
      case 'here': return picked ? inPlace(picked) : outcome;
      case 'open': {
        const id = newSheet('', new Set()).id;
        if (picked) main.open(id, picked.href, { via: picked.via, onWritten: () => { land(id); } });
        break;
      }
      case 'show': {
        const { sheet, replace } = write;
        const [, side] = screensOf(sheet);
        main.activate(sheet.id, hrefOf(sheet), side ? [side] : [], { replace, onWritten: () => { land(sheet.id); } });
        break;
      }
      case 'none': land(shown.tab);
    }
    // The question takes focus from who asked, so what is written after it cannot leave it there.
    gone = true;
    return move.full ? 'refused' : outcome;
  };
  const pick = (picked: MenuPick): PickOutcome => {
    const { menuId, row, recorded } = picked;
    return act(picked.newTab ? { do: 'new' } : recorded === undefined ? { do: 'pick', menuId, row } : { do: 'resume', address: placeOf(recorded) }, { picked });
  };
  const actions = useRef({ pick, act });
  useLayoutEffect(() => { actions.current = { pick, act }; });
  const show = (id: string) => { act({ do: 'show', id }); };
  const close = (id: string) => {
    if (count < 2 || !tabs?.board.sheets.some(sheet => sheet.id === id)) return;
    const name = nameOf(id);
    const undo = forPerson((back: boolean) => { actions.current.act({ do: 'reopen', id, show: back }, { callerGone: true }); });
    const wasShown = id === shown.tab;
    act({ do: 'close', id }, { onDone: () => { toast(text.closed(name), { action: { label: text.undo, onAction: () => { undo(wasShown); } }, durationMs: UNDO_WINDOW_MS }); } });
  };

  useLayoutEffect(() => {
    attach({
      pick: picked => actions.current.pick(picked),
      resize: next => { update(held => withShare(held ?? startTabs(null, shown), shown.tab, next)); },
    });
    return () => { attach(null); };
  }, [attach, update, shown]);

  const sheets = tabs?.board.sheets ?? [];
  const list = tabs && <TabList tabs={tabs} shownId={shown.tab} names={names} open={listOpen} onOpenChange={setListOpen} text={text}
    onShow={show} onReopen={id => { act({ do: 'reopen', id, show: true }); }} />;
  if (hidden || !tabs) return null;
  if (sheets.length < 2) return tabs.closed.length > 0 && railHost ? createPortal(list, railHost) : null;
  return <TabStrip ref={strip} sheets={sheets} entryId={shown.tab} onScreen={onScreen} names={names} flash={flash} text={text} list={list} hasClosed={tabs.closed.length > 0}
    onShow={show} onClose={close} onDuplicate={id => { act({ do: 'duplicate', id, newId: newSheet('', new Set()).id }); }} onMove={(id, to) => { update(held => held && onTabs(held, board => moveSheet(board, id, to))); }} />;
}

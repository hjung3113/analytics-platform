import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { RETURN_TO_KEY } from '@ap/contracts';
import { pathFor, UNDO_WINDOW_MS, useI18n } from '@ap/kernel';
import { paneHref, useHostPlatformSelector, useMainTab, type PaneScreen } from '@ap/kernel/host';
import { moveSheet, newSheet, type Sheet } from '../board/boardModel';
import { closeTab, MAX_LIVE_TABS, menuTarget, onTabs, returnTab, screensOf, shareOf, showTab, startTabs, withShare, type ShownTab } from './liveTabs';
import { useLiveTabs } from './liveTabsSession';
import { useShownTab, type LiveTabsHandle, type MenuPick, type PickOutcome } from './menuTabs';
import { TabList } from './TabList';
import { tabNames } from './tabNames';
import { tabsText } from './text';
import { useTabScroll } from './useTabScroll';
import { TabStrip } from './TabStrip';

/** Where focus goes once `tab` is on screen: its card (the page's title where no strip is drawn) or the screen beside the first one. */
type Landing = { tab: string; to: 'card' | 'side' };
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
  const { restore } = useTabScroll(shown);
  const { lang, tx } = useI18n();
  const text = tabsText(lang);
  const [flash, setFlash] = useState<string | null>(null);
  const [listOpen, setListOpen] = useState(false);
  const [copies] = useState(() => new Map<string, number>());
  const [landing, setLanding] = useState<Landing | null>(null);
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
  const listed = active !== undefined;
  useEffect(() => {
    // The list, and with it the card, learns a new tab after this render.
    if (!landing || (landing.to === 'card' && landing.tab === shown.tab && !listed)) return;
    setLanding(null);
    if (landing.tab !== shown.tab) return;
    if (landing.to === 'side') onSide();
    else if (!strip.current?.focus(shown.tab)) pageNavigation.requestPage();
  }, [landing, listed, shown.tab, onSide, pageNavigation]);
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
  const refuseFull = () => { toast(text.full(MAX_LIVE_TABS), { tone: 'warning' }); };
  const full = count >= MAX_LIVE_TABS;

  /** Shows a tab as it was left, as one Back step: also the shown one from an address of no menu, such as the board. `onWritten` runs too where nothing had to change. */
  const show = (sheet: Sheet, { replace, onWritten }: { replace?: boolean; onWritten?: () => void } = {}): boolean => {
    if (sheet.id === shown.tab && shown.screens.length > 0) { onWritten?.(); return true; }
    const [, side] = screensOf(sheet);
    return main.activate(sheet.id, hrefOf(sheet), side ? [side] : [], { replace, onWritten: () => { restore(sheet.id); onWritten?.(); } });
  };
  const landOn = (tab: string, to: Landing['to'] = 'card') => { setLanding({ tab, to }); };
  const bring = (sheet: Sheet) => { show(sheet, { onWritten: () => { landOn(sheet.id); } }); };
  /** An address as a space remembers it, without the way back, and without the page state its menu keeps out of sight. */
  const placeOf = (href: string) => {
    const [path, query = ''] = href.split('?');
    const pairs = new URLSearchParams(query);
    for (const key of [RETURN_TO_KEY, ...(registry.matchRoute(path)?.menu.hiddenPageKeys ?? [])]) pairs.delete(key);
    return `${path}?${pairs.toString()}`;
  };
  /** The list as it is, or the one it starts as: at an address of no menu with the screens the tab showed before. */
  const listNow = () => tabs ?? startTabs(null, shown.screens.length === 0 && last.current?.tab === shown.tab ? last.current : shown);
  const openNew = (href: string, via: MenuPick['via']): PickOutcome => {
    if (full) { refuseFull(); return 'refused'; }
    const id = newSheet('', new Set()).id;
    const before = listNow();
    return main.open(id, href, { via, onWritten: () => { update(held => held ?? before); } }) ? 'arrives' : 'refused';
  };
  const pick = (picked: MenuPick): PickOutcome => {
    if (picked.newTab) return openNew(picked.href, picked.via);
    const { menuId, recorded } = picked;
    const isDetailOf = (screen: PaneScreen) => { const menu = registry.has(screen.menuId) ? registry.menuById(screen.menuId) : null; return menu?.navHidden === true && menu.parent === menuId; };
    const now = listNow();
    const target = menuTarget(now, shown.tab, recorded !== undefined ? [screen => registry.has(screen.menuId) && placeOf(paneHref(registry, screen)) === placeOf(recorded)]
      : [screen => screen.menuId === menuId, ...(picked.row ? [isDetailOf] : [])], startMenu?.id);
    // `openNew` says so when there is no room.
    if (target.kind !== 'tab') return target.kind === 'here' ? inPlace(picked) : openNew(picked.href, picked.via);
    const toSide = target.place === 'side';
    if (target.tab === shown.tab && shown.screens.length > 0) {
      // The menu the shown tab is on: its row leads to its start, as in a shell without tabs.
      if (!toSide) return inPlace(picked);
      landOn(target.tab, 'side');
      return 'arrives';
    }
    const sheet = now.board.sheets.find(({ id }) => id === target.tab);
    if (!sheet) return 'refused';
    // The question takes focus from who asked, so the card gets it then.
    let asked = false;
    const written = show(sheet, { onWritten: () => {
      setFlash(sheet.id);
      if (toSide || asked) landOn(sheet.id, toSide ? 'side' : 'card');
    } });
    asked = !written;
    if (!written) return 'refused';
    return toSide ? 'arrives' : 'stays';
  };
  const reopen = (id: string, andShow: boolean) => {
    const closed = tabs?.closed.find(({ sheet }) => sheet.id === id);
    if (!closed) return;
    if (full) { refuseFull(); return; }
    if (andShow) { bring(closed.sheet); return; }
    update(held => held && returnTab(held, id));
    landOn(shown.tab);
  };
  const actions = useRef({ pick, reopen });
  useLayoutEffect(() => { actions.current = { pick, reopen }; });
  const close = (id: string) => {
    const result = tabs && closeTab(tabs, id);
    if (!result) return;
    const wasShown = id === shown.tab;
    const name = nameOf(id);
    const done = () => {
      landOn(wasShown ? result.next.id : shown.tab);
      update(held => (held && closeTab(held, id)?.tabs) ?? held);
      toast(text.closed(name), { action: { label: text.undo, onAction: () => { actions.current.reopen(id, wasShown); } }, durationMs: UNDO_WINDOW_MS });
    };
    if (wasShown) show(result.next, { replace: true, onWritten: done });
    else done();
  };
  const duplicate = (sheet: Sheet) => {
    if (full) { refuseFull(); return; }
    bring({ ...sheet, id: newSheet('', new Set()).id });
  };

  useLayoutEffect(() => {
    attach({
      pick: picked => actions.current.pick(picked),
      resize: next => {
        update(held => withShare(held ?? startTabs(null, shown), shown.tab, next));
      },
    });
    return () => { attach(null); };
  }, [attach, update, shown]);

  const sheets = tabs?.board.sheets ?? [];
  const list = tabs && <TabList tabs={tabs} shownId={shown.tab} names={names} open={listOpen} onOpenChange={setListOpen} text={text}
    onShow={id => { const sheet = sheets.find(one => one.id === id); if (sheet) bring(sheet); }} onReopen={id => { reopen(id, true); }} />;
  if (hidden || !tabs) return null;
  if (sheets.length < 2) return tabs.closed.length > 0 && railHost ? createPortal(list, railHost) : null;
  return <TabStrip ref={strip} sheets={sheets} entryId={shown.tab} onScreen={shown.screens.length > 0} names={names} flash={flash} text={text} list={list} hasClosed={tabs.closed.length > 0}
    onShow={bring} onClose={close} onDuplicate={duplicate} onMove={(id, to) => { update(held => held && onTabs(held, board => moveSheet(board, id, to))); }} />;
}

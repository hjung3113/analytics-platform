import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { pathFor, UNDO_WINDOW_MS, useI18n } from '@ap/kernel';
import { paneHref, useHostPlatformSelector, useMainTab, type PaneScreen } from '@ap/kernel/host';
import { moveSheet, newSheet, type Sheet } from '../board/boardModel';
import { closeTab, MAX_LIVE_TABS, menuTarget, onTabs, returnTab, screensOf, shareOf, showTab, startTabs, withShare, type ShownTab } from './liveTabs';
import { useLiveTabs } from './liveTabsSession';
import type { LiveTabsHandle, MenuPick, PickOutcome } from './menuTabs';
import { TabList } from './TabList';
import { tabNames } from './tabNames';
import { tabsText } from './text';
import { useTabScroll } from './useTabScroll';
import { TabStrip } from './TabStrip';

/** How long the tab a menu click led to stays marked. */
const FLASH_MS = 1200;

type Props = {
  attach: (handle: LiveTabsHandle | null) => void;
  inPlace: (pick: MenuPick) => PickOutcome;
  hidden: boolean;
  railHost: HTMLElement | null;
  /** The width of the first screen in the shown tab, in percent. */
  onShare: (share: number) => void;
  /** Brings the person to the screen beside the first one. */
  onSide: () => void;
};

/** The live tabs of the person being drawn: keeps the list with what the history entry shows, opens and closes tabs, and draws the strip. */
export function LiveTabs(props: Props) {
  const owner = useHostPlatformSelector(({ location, user }) => `${location.absoluteUrl('/')} ${user.id}`);
  return <OwnTabs key={owner} owner={owner} {...props} />;
}

function useShownTab(): ShownTab {
  const { tab, side } = useMainTab();
  const { route, platformScreen, appliedUrl } = useHostPlatformSelector(({ route, platformScreen, appliedUrl }) => ({ route, platformScreen, appliedUrl }), 'shallow');
  return useMemo(() => {
    // An alias address is replaced by its canonical one right after this render.
    if (!route || route.viaAlias || platformScreen !== null) return { tab, screens: [] };
    const at = appliedUrl.indexOf('?');
    const first: PaneScreen = { menuId: route.menu.id, params: { ...route.params }, query: at === -1 ? '' : appliedUrl.slice(at) };
    return { tab, screens: side ? [first, side] : [first] };
  }, [tab, side, route, platformScreen, appliedUrl]);
}

function OwnTabs({ owner, attach, inPlace, hidden, railHost, onShare, onSide }: Props & { owner: string }) {
  const main = useMainTab();
  const { tabs, update } = useLiveTabs(owner);
  const shown = useShownTab();
  const { registry, navigate, toast } = useHostPlatformSelector(({ registry, navigate, toast }) => ({ registry, navigate, toast }), 'shallow');
  const { restore } = useTabScroll(shown);
  const { lang, tx } = useI18n();
  const text = tabsText(lang);
  const [flash, setFlash] = useState<string | null>(null);
  const [listOpen, setListOpen] = useState(false);
  const [copies] = useState(() => new Map<string, number>());
  const sideWanted = useRef<string | null>(null);
  const focusWanted = useRef(false);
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
  useLayoutEffect(() => {
    if (sideWanted.current !== shown.tab) return;
    sideWanted.current = null;
    onSide();
  }, [shown.tab, onSide]);
  useLayoutEffect(() => {
    if (!focusWanted.current) return;
    focusWanted.current = false;
    if (count < 2 || !strip.current?.focus(shown.tab)) document.getElementById('platform-main')?.focus({ preventScroll: true });
  }, [count, shown.tab]);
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

  /** Shows a tab as it was left, as one Back step. */
  const show = (sheet: Sheet, { replace, onWritten }: { replace?: boolean; onWritten?: () => void } = {}): boolean => {
    const [, side] = screensOf(sheet);
    if (sheet.id !== shown.tab) return main.activate(sheet.id, hrefOf(sheet), side ? [side] : [], { replace, onWritten: () => { restore(sheet.id); onWritten?.(); } });
    // The shown tab is at an address of no menu, such as the board: its screens come back, and nobody arrives anywhere.
    if (shown.screens.length > 0) return true;
    const moved = navigate(hrefOf(sheet));
    if (moved) restore(sheet.id);
    if (moved && side) main.setSide(side, { replace: true });
    return moved;
  };
  const openNew = (href: string, via: MenuPick['via']): PickOutcome => {
    if (full) { refuseFull(); return 'refused'; }
    const id = newSheet('', new Set()).id;
    return main.open(id, href, { via, onWritten: () => { update(held => held ?? startTabs(null, shown)); } }) ? 'arrives' : 'refused';
  };
  const pick = (picked: MenuPick): PickOutcome => {
    if (picked.newTab) return openNew(picked.href, picked.via);
    const rowOf = (menuId: string) => { const menu = registry.has(menuId) ? registry.menuById(menuId) : null; return menu?.navHidden && menu.parent ? menu.parent : menuId; };
    const target = menuTarget(tabs ?? startTabs(null, shown), shown.tab, menuId => rowOf(menuId) === rowOf(picked.menuId), startMenu?.id);
    // `openNew` says so when there is no room.
    if (target.kind !== 'tab') return target.kind === 'here' ? inPlace(picked) : openNew(picked.href, picked.via);
    // The menu the shown tab is on: its row leads to its start, as in a shell without tabs.
    if (target.tab === shown.tab && target.place === 'first') return inPlace(picked);
    const sheet = tabs?.board.sheets.find(({ id }) => id === target.tab);
    const toSide = target.place === 'side';
    if (target.tab === shown.tab && shown.screens.length > 0) { onSide(); return 'stays'; }
    if (!sheet) return 'refused';
    if (!show(sheet, { onWritten: () => { setFlash(sheet.id); if (toSide) sideWanted.current = sheet.id; } })) return 'refused';
    return 'stays';
  };
  const reopen = (id: string, andShow: boolean) => {
    const closed = tabs?.closed.find(({ sheet }) => sheet.id === id);
    if (!closed) return;
    if (full) refuseFull();
    else if (andShow) show(closed.sheet);
    else update(held => held && returnTab(held, id));
  };
  const actions = useRef({ pick, reopen });
  useLayoutEffect(() => { actions.current = { pick, reopen }; });
  const close = (id: string) => {
    const result = tabs && closeTab(tabs, id);
    if (!result) return;
    const wasShown = id === shown.tab;
    const name = nameOf(id);
    const done = () => {
      focusWanted.current = true;
      update(held => (held && closeTab(held, id)?.tabs) ?? held);
      toast(text.closed(name), { action: { label: text.undo, onAction: () => { actions.current.reopen(id, wasShown); } }, durationMs: UNDO_WINDOW_MS });
    };
    if (wasShown) show(result.next, { replace: true, onWritten: done });
    else done();
  };
  const duplicate = (sheet: Sheet) => {
    if (full) { refuseFull(); return; }
    show({ ...sheet, id: newSheet('', new Set()).id });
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
    onShow={id => { const sheet = sheets.find(one => one.id === id); if (sheet) show(sheet); }} onReopen={id => { reopen(id, true); }} />;
  if (hidden || !tabs) return null;
  if (sheets.length < 2) return tabs.closed.length > 0 && railHost ? createPortal(list, railHost) : null;
  return <TabStrip ref={strip} sheets={sheets} entryId={shown.tab} onScreen={shown.screens.length > 0} names={names} flash={flash} text={text} list={list} hasClosed={tabs.closed.length > 0}
    onShow={sheet => { show(sheet); }} onClose={close} onDuplicate={duplicate} onMove={(id, to) => { update(held => held && onTabs(held, board => moveSheet(board, id, to))); }} />;
}

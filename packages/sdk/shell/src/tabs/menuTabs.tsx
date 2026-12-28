import { PanelsTopLeft } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useMessages } from '@ap/kernel';
import { createScreenModule, useDownloadAhead, useMainTabOptional, useReadHostPlatform } from '@ap/kernel/host';
import { ScreenPartBody } from '../frame/screenPart';
import { ShellBoundary } from '../frame/ShellBoundary';
import { SHELL_MESSAGES } from '../messages';
import { useForPerson, useTabsOwner } from './forPerson';
import type { ShownTab } from './liveTabs';
import type { LayoutNode } from '../board/boardModel';
import { usePickInPlace, type Arranged, type LiveTabsHandle, type MenuTabs } from './menuPick';
import { RAIL_BUTTON } from './railButton';
import { useShownTab } from './useShownTab';

// The start-up chunk carries no board code (ADR-0190): the list and its strip come with the first need of a second tab, or ahead of it.
const liveTabsModule = createScreenModule(() => import('./WindowTabs'));
const isReady = () => liveTabsModule.status().status === 'ready';
/** Long enough to stay behind what the opened screen itself downloads. */
const AHEAD_DELAY_MS = 2000;
/** Before the list has told it of a tab. */
const NOT_ARRANGED: Arranged = { tab: null, share: 50, dock: null };
const STRIP_HEIGHT = 'h-10 shrink-0';
const pairKey = (tab: string, side: string) => JSON.stringify([tab, side]);

/** Remembers the menu screens shown last: a person with one tab has no list yet, and may ask for a second one from the board. */
function KeepLastScreens({ last }: { last: RefObject<ShownTab | null> }) {
  const shown = useShownTab();
  useLayoutEffect(() => { if (shown.screens.length > 0) last.current = shown; }, [shown, last]);
  return null;
}

/**
 * The live tabs of a shell: `value` for `MenuTabsProvider` (null in a host without them), the `strip` above the screens and how the shown tab is
 * `arranged`. A tab with side screens needs the code of the list for that; `gaveUp` says that it could not be loaded. `strip` takes whether two screens stand over each other and the panes in front. It draws nothing while the person has one tab, and an empty row of its
 * height while its code is on the way.
 */
export function useMenuTabs({ hidden, onSide }: { hidden: boolean; onSide: (pane: string) => void }) {
  const main = useMainTabOptional();
  const enabled = main !== null;
  const several = main?.several ?? false;
  const beside = (main?.sides.length ?? 0) > 0;
  const owner = useTabsOwner();
  const forPerson = useForPerson();
  const inPlace = usePickInPlace();
  const downloadAhead = useDownloadAhead();
  const ready = useSyncExternalStore(liveTabsModule.subscribe, isReady);
  const [asked, setAsked] = useState(false);
  const [railHost, setRailHost] = useState<HTMLElement | null>(null);
  const [told, setTold] = useState<{ owner: string; arranged: Arranged }>({ owner, arranged: NOT_ARRANGED });
  /** Per-(tab, side) shares reported before the tab list attaches, shown only while that pair is on screen. */
  const [preview, setPreview] = useState<{ owner: string; shares: ReadonlyMap<string, number> }>(() => ({ owner, shares: new Map() }));
  const onArranged = useCallback((next: Arranged) => { setTold({ owner, arranged: next }); }, [owner]);
  const [gaveUp, setGaveUp] = useState(false);
  const handle = useRef<LiveTabsHandle | null>(null);
  /** What waits for that code: at most one resize per (tab, side), replayed in the order they were made. */
  const waiting = useRef<{ pick?: () => void; resizes: Map<string, () => void>; layouts?: () => void }>({ resizes: new Map() });
  const [attached, setAttached] = useState(false);
  const standIn = useRef<HTMLButtonElement>(null);
  const nextInNewTab = useRef(false);
  const last = useRef<ShownTab | null>(null);
  useLayoutEffect(() => () => {
    nextInNewTab.current = false;
    last.current = null;
    waiting.current = { resizes: new Map() };
  }, [owner]);

  const shownTab = main?.tab ?? null;
  const shownSide = main?.sides.length === 1 ? main.sides[0].id : null;
  const baseArranged = told.owner === owner ? told.arranged : NOT_ARRANGED;
  const previewShare = !attached && preview.owner === owner && shownTab !== null && shownSide !== null
    ? preview.shares.get(pairKey(shownTab, shownSide))
    : undefined;
  const arranged = previewShare !== undefined ? { ...baseArranged, share: previewShare } : baseArranged;

  useEffect(() => {
    if (!enabled || !downloadAhead) return;
    const timer = setTimeout(() => { downloadAhead(() => [liveTabsModule.load(true)]); }, AHEAD_DELAY_MS);
    return () => { clearTimeout(timer); };
  }, [enabled, downloadAhead]);

  const runWaiting = useCallback(() => {
    const { pick, resizes, layouts } = waiting.current;
    waiting.current = { resizes: new Map() };
    for (const run of resizes.values()) run();
    pick?.();
    layouts?.();
  }, []);
  const attach = useCallback((next: LiveTabsHandle | null) => {
    handle.current = next;
    setAttached(next !== null);
    if (!next) return;
    // The list draws the real button in this commit, and the one that stood for it is about to go.
    if (standIn.current && standIn.current === document.activeElement) next.focusLayouts();
    runWaiting();
  }, [runWaiting]);
  const value = useMemo<MenuTabs | null>(() => (enabled ? {
    pick: (picked, onPicked) => {
      const pick = nextInNewTab.current ? { ...picked, newTab: true } : picked;
      // Without the code of the list the person goes on with the one tab they have.
      const run = () => { const outcome = handle.current ? handle.current.pick(pick) : inPlace(pick); onPicked?.(outcome); };
      if (handle.current || liveTabsModule.status().status === 'failed') { run(); return; }
      waiting.current.pick = forPerson(run);
      setAsked(true);
    },
    setNextInNewTab: next => { nextInNewTab.current = next; },
    setRailHost,
  } : null), [enabled, inPlace, forPerson]);
  // Addressed to the tab and side the resize was made in so a late or queued report never lands on another set.
  const resize = useCallback((tab: string, side: string, next: number) => {
    if (handle.current) { handle.current.resize(tab, side, next); return; }
    const key = pairKey(tab, side);
    setPreview(now => {
      const shares = new Map(now.owner === owner ? now.shares : []);
      shares.set(key, next);
      return { owner, shares };
    });
    const run = forPerson(() => { handle.current?.resize(tab, side, next); });
    waiting.current.resizes.delete(key);
    waiting.current.resizes.set(key, run);
    setAsked(true);
  }, [owner, forPerson]);
  const arrange = useCallback((tab: string, tree: LayoutNode) => { handle.current?.arrange(tab, tree); }, []);
  const giveUp = useCallback(() => { setGaveUp(true); runWaiting(); }, [runWaiting]);

  const readPlatform = useReadHostPlatform();
  const m = useMessages(SHELL_MESSAGES);
  /** Pressed before that code is there. */
  const openLayouts = () => {
    const run = () => { if (handle.current) handle.current.openLayouts(); else readPlatform().toast(m('tabLayoutsFailed'), { tone: 'warning' }); };
    if (liveTabsModule.status().status === 'failed') { run(); return; }
    waiting.current.layouts = forPerson(run);
    setAsked(true);
  };

  const strip = (stacked: boolean, inFront: readonly string[]): ReactNode => enabled && <><KeepLastScreens key={owner} last={last} />
    {!attached && !several && !hidden && railHost && createPortal(<button ref={standIn} type="button" aria-label={m('tabLayouts')} title={m('tabLayouts')} aria-haspopup="dialog" onClick={openLayouts}
      className={RAIL_BUTTON}><PanelsTopLeft className="size-4" aria-hidden /></button>, railHost)}
    {(several || beside || asked || ready) && <ShellBoundary fallback={<GiveUp onGiveUp={giveUp} />}>
    <ScreenPartBody module={liveTabsModule} pending={several && !hidden && <div aria-hidden className={STRIP_HEIGHT} />}>
      {({ LiveTabs }) => <LiveTabs key={owner} owner={owner} last={last} attach={attach} inPlace={inPlace} hidden={hidden} stacked={stacked} inFront={inFront} railHost={railHost} onArranged={onArranged} onSide={onSide} />}
    </ScreenPartBody>
  </ShellBoundary>}</>;
  return { value, strip, arranged, resize, arrange, gaveUp };
}

function GiveUp({ onGiveUp }: { onGiveUp: () => void }) {
  useLayoutEffect(onGiveUp, [onGiveUp]);
  return null;
}

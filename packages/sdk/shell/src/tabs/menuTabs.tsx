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
import { usePickInPlace, type LiveTabsHandle, type MenuTabs } from './menuPick';
import { useShownTab } from './useShownTab';

// The start-up chunk carries no board code (ADR-0190): the list and its strip come with the first need of a second tab, or ahead of it.
const liveTabsModule = createScreenModule(() => import('./WindowTabs'));
const isReady = () => liveTabsModule.status().status === 'ready';
/** Long enough to stay behind what the opened screen itself downloads. */
const AHEAD_DELAY_MS = 2000;
const STRIP_HEIGHT = 'h-10 shrink-0';

/** Remembers the menu screens shown last: a person with one tab has no list yet, and may ask for a second one from the board. */
function KeepLastScreens({ last }: { last: RefObject<ShownTab | null> }) {
  const shown = useShownTab();
  useLayoutEffect(() => { if (shown.screens.length > 0) last.current = shown; }, [shown, last]);
  return null;
}

/**
 * The live tabs of a shell: `value` for `MenuTabsProvider` (null in a host without them), the `strip` above the screens and the `share` of the
 * first one. `strip` takes whether two screens stand over each other. It draws nothing while the person has one tab, and an empty row of its
 * height while its code is on the way.
 */
export function useMenuTabs({ hidden, onSide }: { hidden: boolean; onSide: () => void }) {
  const main = useMainTabOptional();
  const enabled = main !== null;
  const several = main?.several ?? false;
  const owner = useTabsOwner();
  const forPerson = useForPerson();
  const inPlace = usePickInPlace();
  const downloadAhead = useDownloadAhead();
  const ready = useSyncExternalStore(liveTabsModule.subscribe, isReady);
  const [asked, setAsked] = useState(false);
  const [railHost, setRailHost] = useState<HTMLElement | null>(null);
  const [sized, setSized] = useState({ owner, share: 50 });
  const share = sized.owner === owner ? sized.share : 50;
  const setShare = useCallback((next: number) => { setSized({ owner, share: next }); }, [owner]);
  const handle = useRef<LiveTabsHandle | null>(null);
  /** What waits for that code. */
  const waiting = useRef<{ pick?: () => void; share?: () => void; layouts?: () => void }>({});
  const [attached, setAttached] = useState(false);
  const standIn = useRef<HTMLButtonElement>(null);
  const nextInNewTab = useRef(false);
  const last = useRef<ShownTab | null>(null);
  useLayoutEffect(() => () => {
    nextInNewTab.current = false;
    last.current = null;
  }, [owner]);

  useEffect(() => {
    if (!enabled || !downloadAhead) return;
    const timer = setTimeout(() => { downloadAhead(() => [liveTabsModule.load(true)]); }, AHEAD_DELAY_MS);
    return () => { clearTimeout(timer); };
  }, [enabled, downloadAhead]);

  const runWaiting = useCallback(() => {
    const { pick, share: resized, layouts } = waiting.current;
    waiting.current = {};
    resized?.();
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
  const resize = useCallback((next: number) => {
    setShare(next);
    const run = () => { handle.current?.resize(next); };
    if (handle.current) { run(); return; }
    waiting.current.share = forPerson(run);
    setAsked(true);
  }, [setShare, forPerson]);

  const readPlatform = useReadHostPlatform();
  const m = useMessages(SHELL_MESSAGES);
  /** Pressed before that code is there. */
  const openLayouts = () => {
    const run = () => { if (handle.current) handle.current.openLayouts(); else readPlatform().toast(m('tabLayoutsFailed'), { tone: 'warning' }); };
    if (liveTabsModule.status().status === 'failed') { run(); return; }
    waiting.current.layouts = forPerson(run);
    setAsked(true);
  };

  const strip = (stacked: boolean): ReactNode => enabled && <><KeepLastScreens key={owner} last={last} />
    {!attached && !several && !hidden && railHost && createPortal(<button ref={standIn} type="button" aria-label={m('tabLayouts')} title={m('tabLayouts')} aria-haspopup="dialog" onClick={openLayouts}
      className="grid size-8 shrink-0 place-items-center rounded-md text-text-muted hover:bg-surface-row-hover"><PanelsTopLeft className="size-4" aria-hidden /></button>, railHost)}
    {(several || asked || ready) && <ShellBoundary fallback={<GiveUp onGiveUp={runWaiting} />}>
    <ScreenPartBody module={liveTabsModule} pending={several && !hidden && <div aria-hidden className={STRIP_HEIGHT} />}>
      {({ LiveTabs }) => <LiveTabs key={owner} owner={owner} last={last} attach={attach} inPlace={inPlace} hidden={hidden} stacked={stacked} railHost={railHost} onShare={setShare} onSide={onSide} />}
    </ScreenPartBody>
  </ShellBoundary>}</>;
  return { value, strip, share, resize };
}

function GiveUp({ onGiveUp }: { onGiveUp: () => void }) {
  useLayoutEffect(onGiveUp, [onGiveUp]);
  return null;
}

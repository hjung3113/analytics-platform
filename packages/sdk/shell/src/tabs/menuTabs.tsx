import { PanelsTopLeft } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type ContextType, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import type { PlatformPageMenuGroup } from '@ap/components';
import { useMessages } from '@ap/kernel';
import { createScreenModule, useDownloadAhead, useMainTabOptional, useReadHostPlatform } from '@ap/kernel/host';
import { ScreenPartBody } from '../frame/screenPart';
import { ShellBoundary } from '../frame/ShellBoundary';
import { SHELL_MESSAGES } from '../messages';
import { useForPerson, useTabsOwner } from './forPerson';
import type { ShownTab } from './liveTabs';
import type { CopySources } from './copySource';
import { setKeyOf, usePickInPlace, type Arranged, type LiveTabsHandle, type MenuTabs } from './menuPick';
import { RAIL_BUTTON } from './railButton';
import { readStoredPairArrangement } from './storedArrangement';
import { useShownTab } from './useShownTab';

// The start-up chunk carries no board code (ADR-0190): the list and its strip come with the first need of a second tab, or ahead of it.
const liveTabsModule = createScreenModule(() => import('./WindowTabs'));
const isReady = () => liveTabsModule.status().status === 'ready';
/** Long enough to stay behind what the opened screen itself downloads. */
const AHEAD_DELAY_MS = 2000;
/** Before the list has told it of a tab. */
const NOT_ARRANGED: Arranged = { tab: null, sides: null, share: 50, dock: null };
const STRIP_HEIGHT = 'h-10 shrink-0';
export type PaneItems = NonNullable<ContextType<typeof PlatformPageMenuGroup>>;

/** What the tabs keep for one person between renders. Another person, or the same one back after another, starts with a new one. */
const forOwner = (owner: string) => ({
  owner,
  /** The menu screens shown last. */
  last: { current: null as ShownTab | null },
  /** What waits for the code of the list. */
  waiting: { current: {} as { pick?: () => void; layouts?: () => void; board?: () => void } },
  nextInNewTab: { current: false },
});

/** Remembers the menu screens shown last: a person with one tab has no list yet, and may ask for a second one from the board. */
function KeepLastScreens({ last }: { last: RefObject<ShownTab | null> }) {
  const shown = useShownTab();
  useLayoutEffect(() => { if (shown.screens.length > 0) last.current = shown; }, [shown, last]);
  return null;
}

/**
 * The live tabs of a shell: `value` for `MenuTabsProvider` (null in a host without them), the `strip` above the screens and how the shown tab is
 * `arranged`. `paneItems` are what a pane adds to the menu of its page, null until the code of the list is there. A tab with side screens needs the code of the list for that; `gaveUp` says that it could not be loaded. `strip` takes whether two screens stand over each other and the panes in front. It draws nothing while the person has one tab, and an empty row of its
 * height while its code is on the way.
 */
export function useMenuTabs({ hidden, copySources }: { hidden: boolean; copySources: CopySources }) {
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
  const [told, setTold] = useState<{ owner: string; arranged: Arranged } | null>(null);
  const fromList = told?.owner === owner ? told.arranged : null;
  const hasList = fromList !== null;
  const tab = main?.tab ?? null;
  const sides = main?.sides;
  const recipientVersion = useRef(0);
  const recipientListeners = useRef(new Set<() => void>());
  const previousRecipients = useRef<{ tab: string | null; sides: typeof sides }>({ tab, sides });
  useEffect(() => {
    const prev = previousRecipients.current;
    const sameParams = (a: Readonly<Record<string, string>>, b: Readonly<Record<string, string>>) => {
      const keysA = Object.keys(a);
      return keysA.length === Object.keys(b).length && keysA.every(key => a[key] === b[key]);
    };
    const sameSides = (a: typeof sides, b: typeof sides) => {
      const listA = a ?? [];
      const listB = b ?? [];
      return listA.length === listB.length && listA.every((side, i) => {
        const other = listB[i];
        return other !== undefined && side.id === other.id && side.screen.menuId === other.screen.menuId
          && side.screen.query === other.screen.query && sameParams(side.screen.params, other.screen.params);
      });
    };
    if (prev.tab === tab && sameSides(prev.sides, sides)) return;
    previousRecipients.current = { tab, sides };
    recipientVersion.current += 1;
    recipientListeners.current.forEach(listener => listener());
  }, [tab, sides]);
  const conditionSources = useMemo(() => ({
    subscribe(listener: () => void) {
      recipientListeners.current.add(listener);
      const unsubscribeSources = copySources.subscribe(listener);
      return () => { recipientListeners.current.delete(listener); unsubscribeSources(); };
    },
    version: () => copySources.version() + recipientVersion.current,
  }), [copySources]);
  const first = main?.first;
  const onlySide = main?.sides.length === 1 ? main.sides[0]?.id ?? null : null;
  /** What the list will say of a pair, where what is stored makes that certain: side by side, so nothing about the pair is still open. */
  const foreseen = useMemo<Arranged>(() => {
    const stored = hasList || tab === null || onlySide === null ? null : readStoredPairArrangement(owner, tab, onlySide, first);
    return onlySide !== null && (stored?.kind === 'pair' || stored?.kind === 'new') ? { ...NOT_ARRANGED, tab, first, sides: setKeyOf([onlySide]), share: stored.kind === 'pair' ? stored.share : 50 } : NOT_ARRANGED;
  }, [hasList, owner, tab, first, onlySide]);
  const arranged = fromList ?? foreseen;
  const onArranged = useCallback((next: Arranged) => { setTold({ owner, arranged: next }); }, [owner]);
  const [gaveUp, setGaveUp] = useState(false);
  const handle = useRef<LiveTabsHandle | null>(null);
  const [Splitter, setSplitter] = useState<LiveTabsHandle['Splitter'] | null>(null);
  const standIn = useRef<HTMLButtonElement>(null);
  // Changed as it renders, not by an effect: a host that hides the shell stops its effects, and a person can change meanwhile.
  const [held, setHeld] = useState(() => forOwner(owner));
  const own = held.owner === owner ? held : forOwner(owner);
  if (own !== held) setHeld(own);
  const { last, waiting, nextInNewTab } = own;

  useEffect(() => {
    if (!enabled || !downloadAhead) return;
    const timer = setTimeout(() => { downloadAhead(() => [liveTabsModule.load(true)]); }, AHEAD_DELAY_MS);
    return () => { clearTimeout(timer); };
  }, [enabled, downloadAhead]);

  const runWaiting = useCallback(() => {
    const { pick, layouts, board } = waiting.current;
    waiting.current = {};
    pick?.();
    layouts?.();
    board?.();
  }, [waiting]);
  const attach = useCallback((next: LiveTabsHandle | null) => {
    handle.current = next;
    setSplitter(() => next?.Splitter ?? null);
    if (!next) return;
    // The list draws the real button in this commit, and the one that stood for it is about to go.
    if (standIn.current && standIn.current === document.activeElement) next.focusLayouts();
    runWaiting();
  }, [runWaiting]);
  const applyConditions = useCallback<MenuTabs['applyConditions']>((asked, code) => handle.current?.applyConditions(asked, code) ?? false, []);
  const previewConditions = useCallback<MenuTabs['previewConditions']>((asked, code) => handle.current?.previewConditions(asked, code), []);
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
    openBoard: request => {
      const run = () => {
        if (!request.isCurrent()) return;
        if (handle.current) handle.current.openBoard(request);
        else request.goHome();
      };
      if (handle.current || liveTabsModule.status().status === 'failed') { run(); return; }
      waiting.current.board = forPerson(run);
      setAsked(true);
    },
    applyConditions,
    previewConditions,
    conditionSources,
  } : null), [enabled, inPlace, forPerson, waiting, nextInNewTab, applyConditions, previewConditions, conditionSources]);
  // A report made as the list goes away has no list to be kept in.
  const resize = useCallback<LiveTabsHandle['resize']>((...report) => { handle.current?.resize(...report); }, []);
  const arrange = useCallback<LiveTabsHandle['arrange']>((...report) => { handle.current?.arrange(...report); }, []);
  const giveUp = useCallback(() => { setGaveUp(true); runWaiting(); }, [runWaiting]);

  /** The same value for a pane each time, so that its page is not drawn again. */
  const paneItems = useMemo(() => {
    const code = Splitter ? liveTabsModule.status() : null;
    if (code?.status !== 'ready') return null;
    const { ApplyConditionsItem, PaneGroupTitle } = code.value;
    const made = new Map<string, PaneItems>();
    return (pane: string) => {
      const items = made.get(pane) ?? { title: <PaneGroupTitle />, items: pick => <ApplyConditionsItem pane={pane} pick={pick} /> };
      made.set(pane, items);
      return items;
    };
  }, [Splitter]);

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
    {!Splitter && !several && !hidden && railHost && createPortal(<button ref={standIn} type="button" aria-label={m('tabLayouts')} title={m('tabLayouts')} aria-haspopup="dialog" onClick={openLayouts}
      className={RAIL_BUTTON}><PanelsTopLeft className="size-4" aria-hidden /></button>, railHost)}
    {(several || beside || asked || ready) && <ShellBoundary fallback={<GiveUp onGiveUp={giveUp} />}>
    <ScreenPartBody module={liveTabsModule} pending={several && !hidden && <div aria-hidden className={STRIP_HEIGHT} />}>
      {({ LiveTabs }) => <LiveTabs key={owner} owner={owner} last={last} attach={attach} inPlace={inPlace} hidden={hidden} stacked={stacked} inFront={inFront} railHost={railHost} copySources={copySources} onArranged={onArranged} />}
    </ScreenPartBody>
  </ShellBoundary>}</>;
  /** `resize` and `Splitter` are null until there is a list to keep a width in. */
  return { owner, value, strip, arranged, resize: Splitter ? resize : null, Splitter, arrange, gaveUp, paneItems };
}

function GiveUp({ onGiveUp }: { onGiveUp: () => void }) {
  useLayoutEffect(onGiveUp, [onGiveUp]);
  return null;
}

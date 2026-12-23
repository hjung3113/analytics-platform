import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type MouseEvent, type ReactNode, type RefObject } from 'react';
import type { MainUsageVia } from '@ap/contracts';
import { createScreenModule, useDownloadAhead, useHostPlatformSelector, useMainTab, useMainTabOptional, useReadHostPlatform, type PaneScreen } from '@ap/kernel/host';
import { ScreenPartBody } from '../frame/screenPart';
import { ShellBoundary } from '../frame/ShellBoundary';
import type { ShownTab } from './liveTabs';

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
/** What the tab list does for the shell around it. */
export type LiveTabsHandle = { pick: (pick: MenuPick) => PickOutcome; resize: (share: number) => void };
type MenuTabs = {
  /** `onPicked` is told at once, or when the code of the tab list has come. A later pick takes the place of one that still waits for it. */
  pick: (pick: MenuPick, onPicked?: OnPicked) => void;
  /** Menus picked by their name open a tab of their own until this is false again. */
  setNextInNewTab: (next: boolean) => void;
  /** Where the rail draws «최근 닫은 탭» while there is no tab strip; null until it is drawn. */
  setRailHost: (host: HTMLElement | null) => void;
};

// The start-up chunk carries no board code (ADR-0190): the list and its strip come with the first need of a second tab, or ahead of it.
const liveTabsModule = createScreenModule(() => import('./WindowTabs'));
const isReady = () => liveTabsModule.status().status === 'ready';
/** Long enough to stay behind what the opened screen itself downloads. */
const AHEAD_DELAY_MS = 2000;
const STRIP_HEIGHT = 'h-10 shrink-0';

const report = (outcome: PickOutcome, onPicked: OnPicked | undefined) => { onPicked?.(outcome); };

const MenuTabsContext = createContext<MenuTabs | null>(null);
export const MenuTabsProvider = MenuTabsContext.Provider;

/** Opens a picked menu in the shown tab, as in a host without live tabs. */
function usePickInPlace() {
  const readPlatform = useReadHostPlatform();
  return useCallback(({ href, via }: MenuPick): PickOutcome => {
    const { pathname, navigate } = readPlatform();
    const arrives = href.split('?')[0] !== pathname;
    if (!navigate(href, arrives ? { focus: 'page', via } : { via })) return 'refused';
    return arrives ? 'arrives' : 'stays';
  }, [readPlatform]);
}

/** Opens a menu picked by its name: at the tab that shows it, else in a new one (ADR-0190). Null `newTab` in a host without live tabs. */
export function useMenuPick() {
  const tabs = useContext(MenuTabsContext);
  const inPlace = usePickInPlace();
  const pickInPlace = useCallback<MenuTabs['pick']>((pick, onPicked) => { report(inPlace(pick), onPicked); }, [inPlace]);
  return { pick: tabs?.pick ?? pickInPlace, hasTabs: tabs !== null, setNextInNewTab: tabs?.setNextInNewTab, setRailHost: tabs?.setRailHost };
}

/** What the history entry shows, as the tab list sees it. */
export function useShownTab(): ShownTab {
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

/** Remembers the menu screens shown last: a person with one tab has no list yet, and may ask for a second one from the board. */
function KeepLastScreens({ last }: { last: RefObject<ShownTab | null> }) {
  const shown = useShownTab();
  useLayoutEffect(() => { if (shown.screens.length > 0) last.current = shown; }, [shown, last]);
  return null;
}

export const isPlainClick = (event: MouseEvent) => !event.defaultPrevented && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;

/**
 * The live tabs of a shell: `value` for `MenuTabsProvider` (null in a host without them), the `strip` above the screens and the `share` of the
 * first one. `strip` draws nothing while the person has one tab, and an empty row of its height while its code is on the way. A pick or a width
 * that waits for that code belongs to the person who asked for it (`owner`: a person in one deployment) and is dropped when another one comes.
 */
export function useMenuTabs({ hidden, onSide }: { hidden: boolean; onSide: () => void }) {
  const main = useMainTabOptional();
  const enabled = main !== null;
  const several = main?.several ?? false;
  const owner = useHostPlatformSelector(({ location, user }) => `${location.absoluteUrl('/')} ${user.id}`);
  const inPlace = usePickInPlace();
  const downloadAhead = useDownloadAhead();
  const ready = useSyncExternalStore(liveTabsModule.subscribe, isReady);
  const [asked, setAsked] = useState(false);
  const [railHost, setRailHost] = useState<HTMLElement | null>(null);
  const [sized, setSized] = useState({ owner, share: 50 });
  const share = sized.owner === owner ? sized.share : 50;
  const setShare = useCallback((next: number) => { setSized({ owner, share: next }); }, [owner]);
  const handle = useRef<LiveTabsHandle | null>(null);
  const waiting = useRef<{ pick?: { pick: MenuPick; onPicked?: OnPicked }; share?: number }>({});
  const nextInNewTab = useRef(false);
  const last = useRef<ShownTab | null>(null);
  // Runs before anything of the next person attaches: all clean-ups of a commit come before its layout effects.
  useLayoutEffect(() => () => {
    waiting.current = {};
    nextInNewTab.current = false;
    last.current = null;
  }, [owner]);

  useEffect(() => {
    if (!enabled || !downloadAhead) return;
    const timer = setTimeout(() => { downloadAhead(() => [liveTabsModule.load(true)]); }, AHEAD_DELAY_MS);
    return () => { clearTimeout(timer); };
  }, [enabled, downloadAhead]);

  const attach = useCallback((next: LiveTabsHandle | null) => {
    handle.current = next;
    if (!next) return;
    const { pick, share: resized } = waiting.current;
    waiting.current = {};
    if (resized !== undefined) next.resize(resized);
    if (pick) report(next.pick(pick.pick), pick.onPicked);
  }, []);
  /** Its code cannot be had, so the person goes on with the one tab they have. */
  const giveUp = useCallback(() => {
    const { pick } = waiting.current;
    waiting.current = {};
    if (pick) report(inPlace(pick.pick), pick.onPicked);
  }, [inPlace]);
  const value = useMemo<MenuTabs | null>(() => (enabled ? {
    pick: (picked, onPicked) => {
      const pick = nextInNewTab.current ? { ...picked, newTab: true } : picked;
      if (handle.current) { report(handle.current.pick(pick), onPicked); return; }
      if (liveTabsModule.status().status === 'failed') { report(inPlace(pick), onPicked); return; }
      waiting.current.pick = { pick, onPicked };
      setAsked(true);
    },
    setNextInNewTab: next => { nextInNewTab.current = next; },
    setRailHost,
  } : null), [enabled, inPlace]);
  const resize = useCallback((next: number) => {
    setShare(next);
    if (handle.current) handle.current.resize(next);
    else { waiting.current.share = next; setAsked(true); }
  }, [setShare]);

  const strip: ReactNode = enabled && <><KeepLastScreens key={owner} last={last} />{(several || asked || ready) && <ShellBoundary fallback={<GiveUp onGiveUp={giveUp} />}>
    <ScreenPartBody module={liveTabsModule} pending={several && !hidden && <div aria-hidden className={STRIP_HEIGHT} />}>
      {({ LiveTabs }) => <LiveTabs key={owner} owner={owner} last={last} attach={attach} inPlace={inPlace} hidden={hidden} railHost={railHost} onShare={setShare} onSide={onSide} />}
    </ScreenPartBody>
  </ShellBoundary>}</>;
  return { value, strip, share, resize };
}

function GiveUp({ onGiveUp }: { onGiveUp: () => void }) {
  useLayoutEffect(onGiveUp, [onGiveUp]);
  return null;
}

import { AlertTriangle, Info, X, XCircle } from 'lucide-react';
import { Suspense, memo, useCallback, useEffect, useInsertionEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react';
import { formatText, useEquipmentAxes, useI18n, useMessages, type Text, type Toast } from '@ap/kernel';
import { registerMainScrollReset, SavedViewPreview, useMainTabOptional, useHostPlatformSelector, useReadHostPlatform, useReadLiveScreenScope, useSubscribeScreen, useToastList, type HostPlatform } from '@ap/kernel/host';
import { KernelFormSurfaceHost, PlatformPageHeadCorner, PlatformPageOneLineHead, PlatformPageTitleLead, useCollapsePreference } from '@ap/components';
import { cn, DetailPanelFullscreenContext, DetailPanelSlotProvider, motionScroll, TransientOverlayScope, useDetailPanelSlotHost } from '@ap/ui';
import { CommandPalette } from '../routing/CommandPalette';
import { LeaveConfirmDialog } from '../routing/LeaveConfirmDialog';
import { AppSidebar, PageScopeChip, SIDEBAR_ID } from './AppSidebar';
import { PlatformSidebar } from './PlatformSidebar';
import { ScreenLoading } from './ScreenLoading';
import { SideScreenCard, type Following } from './SideScreenCard';
import { ScreenPartBody } from './screenPart';
import { ShellBoundary } from './ShellBoundary';
import { MAIN_PANE, SPLIT_AREA, SPLIT_CARD, SPLIT_GRIP, STACKED_CARD, useSideSplit } from './sideSplit';
import { tabDockModule, usePanes } from './usePanes';
import { STACKED_PANE_MIN_HEIGHT } from '../board/layout';
import { PaneSplitter } from '../board/PaneSplitter';
import { AppRail } from './AppRail';
import { SettingsWindowHost } from '../settings/SettingsWindowHost';
import { MotionPreferenceHost } from './MotionPreference';
import { ThemePreferenceHost } from './ThemePreference';
import { UndeclaredProvider } from './undeclared';
import { MenuTabsProvider } from '../tabs/menuPick';
import { useMenuTabs } from '../tabs/menuTabs';
import { useVocDrawer, VocDrawer, VocDrawerContext } from '../voc/VocDrawer';
import { BoardRestoreChip } from '../board/BoardRestoreChip';
import { useBoardPresentation } from '../board/boardPresentation';
import { useDocumentTitle } from './useDocumentTitle';
import { expandedDetailClass } from './expandedDetailClass';
import { useSessionKey } from './sessionKey';
import { SHELL_MESSAGES } from '../messages';
import { ScreenOutlet } from '../routing/RouteOutlet';
import { OpenApprovalReview, originLive, originShown, reviewShowable, type ApprovalReview, type ReviewHandle } from '../saved-view/approvalReview';
import type { ToastBottom } from '../board/windowLayout';

const TOAST_TONE_TEXT: Record<Toast['tone'], Text> = {
  info: SHELL_MESSAGES.toastToneInfo,
  warning: SHELL_MESSAGES.toastToneWarning,
  danger: SHELL_MESSAGES.toastToneDanger,
};

const COLLAPSE_KEY = 'platform:sidebar-collapsed';
/** Below this window width the sidebar starts collapsed when the user has not chosen: rail 52px + open sidebar 240px leaves ≥ 908px for the page body at 1200px (#1944). */
const SIDEBAR_OPEN_MIN_WIDTH = 1200;
const DOCKED_ASIDE_WIDTH = 'w-[clamp(360px,var(--detail-panel-width,440px),520px)]';

/** The analytics Scope selector a main screen draws at the start of its title row (#2727). */
const SCOPE_CHIP = <PageScopeChip />;

const NO_SIDES: NonNullable<ReturnType<typeof useMainTabOptional>>['sides'] = [];

/**
 * Says that the code of the dock did not load, above the screens that are drawn without it. It comes with the first tab that needs the dock, so the
 * report names that menu, and stays hidden on the others: a boundary that came back would report the one failure again. A new user or server
 * revision, which clears a boundary, starts over the same way.
 */
function DockFailure({ shown }: { shown: boolean }) {
  const failed = useSyncExternalStore(tabDockModule.subscribe, () => tabDockModule.status().status === 'failed');
  const source = useHostPlatformSelector(({ session, revision }) => `${session.user.id}|${revision}`);
  const [told, setTold] = useState({ source, here: false });
  if (told.source !== source || (failed && shown && !told.here)) setTold({ source, here: failed && shown });
  return failed && told.here && <div hidden={!shown}><ShellBoundary><ScreenPartBody module={tabDockModule} pending={null}>{() => null}</ScreenPartBody></ShellBoundary></div>;
}

function bindMainScrollReset(main: HTMLElement | null) {
  if (main) return registerMainScrollReset(main, () => motionScroll(main, () => { main.scrollTo({ top: 0 }); }));
}

/** Application Shell (§7): 52px rail, a 240px sidebar the rail opens and closes, page-owned 50px header; pages render into content and the registered detail slot. */
export function AppShell({ children, productName }: { children: ReactNode; /** Product name the host appends to the tab title (`<menu> — <system> · <product>`); none by default. */ productName?: string }) {
  const { detailExpanded, setDetailExpanded, platformScreen } = useHostPlatformSelector(({ detailExpanded, setDetailExpanded, platformScreen }) => ({ detailExpanded, setDetailExpanded, platformScreen }), 'shallow');
  const inBoard = platformScreen === 'board';
  return <DetailPanelSlotProvider expanded={inBoard ? undefined : detailExpanded} onExpandedChange={inBoard ? undefined : setDetailExpanded}><KernelFormSurfaceHost><MotionPreferenceHost /><ThemePreferenceHost /><DocumentTitle productName={productName} /><SettingsWindowHost><ShellLayout>{children}</ShellLayout></SettingsWindowHost></KernelFormSurfaceHost></DetailPanelSlotProvider>;
}

function DocumentTitle({ productName }: { productName: string | undefined }) {
  useDocumentTitle(productName);
  return null;
}

type ReviewSlot = { review: ApprovalReview; approved: boolean; id: number };

function createReviewSlotStore() {
  let slot: ReviewSlot | null = null;
  let visible = false;
  let seq = 0;
  let focusFrame: number | null = null;
  let main: HTMLElement | null = null;
  const listeners = new Set<() => void>();
  const notify = () => { for (const listener of listeners) listener(); };
  const cancelFocusFrame = () => {
    if (focusFrame !== null) {
      cancelAnimationFrame(focusFrame);
      focusFrame = null;
    }
  };
  const setSlot = (next: ReviewSlot | null) => {
    cancelFocusFrame();
    if (slot === next) return;
    slot = next;
    notify();
  };
  return {
    getSnapshot: () => slot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    setVisible(next: boolean) {
      visible = next;
      if (!next) cancelFocusFrame();
    },
    bindMain(el: HTMLElement | null) { main = el; },
    unbindMain(el: HTMLElement | null) { if (main === el) main = null; },
    open(review: ApprovalReview, readLiveScope: () => Pick<HostPlatform, 'route' | 'scope'>): ReviewHandle | null {
      if (!visible || !originLive(review.origin) || !reviewShowable(readLiveScope())) return null;
      const installed: ReviewSlot = { review, approved: false, id: ++seq };
      setSlot(installed);
      return {
        isOpen: () => visible && slot?.id === installed.id
          && originLive(review.origin) && reviewShowable(readLiveScope()),
      };
    },
    reconcile(platform: Pick<HostPlatform, 'visit' | 'appliedUrl' | 'route' | 'scope'>) {
      if (!slot || (originShown(slot.review.origin, platform) && reviewShowable(platform))) return;
      cancelFocusFrame();
      slot = null;
      return notify;
    },
    toggleApproved(expectedId: number) {
      if (!visible || !slot || slot.id !== expectedId) return;
      setSlot({ ...slot, approved: !slot.approved });
    },
    close(expectedId?: number) {
      const current = slot;
      if (!current) return;
      if (expectedId !== undefined && current.id !== expectedId) return;
      setSlot(null);
      const target = main;
      if (!visible || !target || !originLive(current.review.origin)) return;
      focusFrame = requestAnimationFrame(() => {
        focusFrame = null;
        if (visible && main === target && target.isConnected && originLive(current.review.origin)) {
          target.focus({ preventScroll: true });
        }
      });
    },
  };
}

function ShellLayout({ children }: { children: ReactNode }) {
  const detail = useDetailPanelSlotHost();
  const { lang, t, tx } = useI18n();
  const m = useMessages(SHELL_MESSAGES);
  const { registry, sidebarSpace, platformScreen, slots, session, canOpen } = useHostPlatformSelector(({ registry, sidebarSpace, platformScreen, slots, session, canOpen }) => ({ registry, sidebarSpace, platformScreen, slots, session, canOpen }), 'shallow');
  const route = useHostPlatformSelector(platform => platform.route);
  const readPlatform = useReadHostPlatform();
  const readLiveScope = useReadLiveScreenScope();
  const subscribeScreen = useSubscribeScreen();
  const [reviewStore] = useState(() => createReviewSlotStore());
  const slot = useSyncExternalStore(reviewStore.subscribe, reviewStore.getSnapshot, reviewStore.getSnapshot);
  useInsertionEffect(() => subscribeScreen(platform => reviewStore.reconcile(platform)), [subscribeScreen, reviewStore]);
  useLayoutEffect(() => {
    reviewStore.setVisible(true);
    return () => { reviewStore.setVisible(false); };
  }, [reviewStore]);
  const bindMain = useCallback((el: HTMLElement | null) => {
    reviewStore.bindMain(el);
    const cleanup = bindMainScrollReset(el);
    return () => {
      reviewStore.unbindMain(el);
      cleanup?.();
    };
  }, [reviewStore]);
  const openReview = useCallback((review: ApprovalReview): ReviewHandle | null => reviewStore.open(review, readLiveScope), [reviewStore, readLiveScope]);
  const review = useHostPlatformSelector(platform =>
    slot && originShown(slot.review.origin, platform) && reviewShowable(platform) ? slot.review : null);
  const reviewRequester = useReviewRequester(review?.requester);
  const copy = slot?.approved ? review?.approved : review?.proposal;
  const closeReview = (expectedId?: number) => reviewStore.close(expectedId);
  const approverSpaceId = review?.request?.approverSpace;
  const approverSpace = registry.spaces.find(space => space.id === approverSpaceId);
  const metric = review?.proposal.view.chartOptions.metricVersion;
  // A pending edit keeps the official visibility even when the approved copy cannot be opened.
  const proposalMode = review?.proposal.view.visibility.kind === 'official' ? 'edit' : 'publication';
  const reviewMode = review?.approved ? 'comparison' : proposalMode;

  // Platform screens and the global utilities have no business-system sidebar (docs/16 §4).
  const globalScreen = platformScreen !== null || (route !== null && registry.spaceOf(route.menu) === null);
  const showSidebar = sidebarSpace !== null && !globalScreen;
  // Registry screens outside every space (home, 내 활동, 공지) draw the platform sidebar; the board and unmatched paths do not (ADR-0070).
  const showPlatformSidebar = route !== null && registry.spaceOf(route.menu) === null;
  // Several screens need the width: the sidebar starts folded while they are shown, and opening it then does not touch the stored choice.
  const mainTab = useMainTabOptional();
  const sides = mainTab?.sides ?? NO_SIDES;
  const beside = sides.length > 0;
  const [splitSidebar, setSplitSidebar] = useState(false);
  if (!beside && splitSidebar) setSplitSidebar(false);
  const [working, setWorking] = useState(MAIN_PANE);
  const tab = mainTab?.tab ?? null;
  const [workingTab, setWorkingTab] = useState(tab);
  if (tab !== workingTab) { setWorkingTab(tab); setWorking(MAIN_PANE); }
  if (working !== MAIN_PANE && !sides.some(({ id }) => id === working)) setWorking(MAIN_PANE);
  // Back to a tab at the same address keeps the side card and the focus in it, and no focus event says so.
  useLayoutEffect(() => { setWorking(now => document.activeElement?.closest<HTMLElement>('[data-side-screen]')?.dataset.sideScreen ?? now); }, [tab]);
  // The kernel counts the openings of a tab, and each card needs its own: the one that is new, or shows another address than before.
  const opened = mainTab?.sideOpenings ?? 0;
  const [openings, setOpenings] = useState<{ counted: number; sides: typeof sides; of: ReadonlyMap<string, number>; following: ReadonlyMap<string, Following> }>({ counted: opened, sides, of: new Map(), following: new Map() });
  if (openings.counted !== opened || openings.sides !== sides) {
    const before = (id: string) => openings.sides.find(one => one.id === id)?.screen;
    const next = openings.counted === opened ? undefined
      : sides.find(({ id, screen }) => JSON.stringify(before(id)) !== JSON.stringify(screen))?.id;
    const left = openings.sides.filter(({ id }) => !sides.some(one => one.id === id));
    // Back or Forward between two openings of one menu: its card is another one, and it takes the focus only from the card it follows.
    const followingOf = ({ id, screen }: typeof sides[number]): Following | undefined => {
      if (id === next) return undefined;
      if (before(id)) return before(id)?.menuId === screen.menuId ? openings.following.get(id) : undefined;
      const same = left.filter(one => one.screen.menuId === screen.menuId);
      return same.length > 0 ? { left: same.map(one => one.id), working } : undefined;
    };
    const following = new Map<string, Following>();
    for (const one of sides) {
      const how = followingOf(one);
      if (how) following.set(one.id, how);
    }
    // Only the shown sides: an opened side has an id of its own, and its card starts anew when it comes back.
    setOpenings({ counted: opened, sides, of: new Map(sides.map(({ id }) => [id, (openings.of.get(id) ?? 0) + (id === next ? 1 : 0)])), following });
  }
  // Null at an address without a menu, such as the board: a tab that comes back from there opens nothing either.
  const drawn = route !== null && platformScreen === null ? tab : null;
  const drawnTab = useRef(tab);
  useLayoutEffect(() => { drawnTab.current = drawn; }, [drawn]);
  const focusPaneRef = useRef<(pane: string) => void>(() => {});
  const focusSide = useCallback((pane: string) => { focusPaneRef.current(pane); }, []);
  const menuTabs = useMenuTabs({ hidden: review !== null, onSide: focusSide });
  const stored = useCollapsePreference(COLLAPSE_KEY, '', { defaultCollapsed: typeof window !== 'undefined' && window.innerWidth < SIDEBAR_OPEN_MIN_WIDTH });
  const { toggle: storeCollapsed } = stored;
  const collapsed = beside ? !splitSidebar : stored.collapsed;
  const setCollapsed = useCallback((next: boolean) => { if (beside) setSplitSidebar(!next); else storeCollapsed(next); }, [beside, storeCollapsed]);
  // The VOC drawer and the detail aside share one right position; a newly visible detail (activation) takes it from the drawer (06 §13).
  const axes = useEquipmentAxes();
  const freezeVoc = useCallback(() => {
    const { route, platformScreen, global, page, absoluteUrl, registry } = readPlatform();
    return { route, platformScreen, global, page, absoluteUrl, registry, lang, axes, asOf: t('membershipAsOf') };
  }, [readPlatform, lang, axes, t]);
  const voc = useVocDrawer(slots.vocCompose, freezeVoc, detail.activation, session, canOpen);
  const detailShown = !review && detail.open && !voc?.visible;
  const surfaceOpen = detailShown || (!review && voc?.visible === true);
  const expanded = surfaceOpen && detail.expanded;
  const fullscreen = useMemo(() => ({ expanded, toggle: detail.toggle }), [expanded, detail.toggle]);
  const { expanded: slotExpanded, toggle: toggleExpanded, setSurfaceVisible } = detail;
  // The VOC drawer registers no detail, so the slot learns its visibility here (in-memory expansion on the board).
  const vocVisible = !review && voc?.visible === true;
  useLayoutEffect(() => { setSurfaceVisible(vocVisible); }, [setSurfaceVisible, vocVisible]);
  const wasOpen = useRef(false);
  useLayoutEffect(() => {
    if (!review && wasOpen.current && !surfaceOpen && slotExpanded) toggleExpanded();
    wasOpen.current = surfaceOpen;
  }, [review, surfaceOpen, slotExpanded, toggleExpanded]);
  const mainArea = useRef<HTMLDivElement>(null);
  const expandedStyle = useExpandedDetailArea(mainArea, expanded);
  const panes = usePanes({ mainTab, arranged: menuTabs.arranged, onWork: setWorking, gaveUp: menuTabs.gaveUp });
  useLayoutEffect(() => { focusPaneRef.current = panes.focusPane; }, [panes.focusPane]);
  const split = panes.kind === 'pair' && !review;
  const docked = panes.kind === 'dock' && !review;
  /** Several cards on one floor. */
  const several = split || docked;
  const halves = useSideSplit(mainArea, split ? panes.pair : null, menuTabs.arranged.share, menuTabs.resize);
  const mainPlace = panes.placeOf(MAIN_PANE);
  const mainHidden = !review && !mainPlace?.visible;
  const [mainSeenIn, setMainSeenIn] = useState<string | null>(null);
  if (!mainHidden && tab !== null && mainSeenIn !== tab) setMainSeenIn(tab);
  const mainMounted = tab === null || mainSeenIn === tab || !mainHidden;
  const closePane = (id: string, onWritten?: () => void) => { mainTab?.closeSide(id, { onWritten }); };
  /** The maximize button of a pane, at the end of its page's head. */
  const cornerOf = (pane: string) => (docked ? panes.corner?.(pane) : null);
  const board = useBoardPresentation();
  // Collapsing unmounts the sidebar: when focus was in it (its «사이드바 접기», a menu row), it moves to the rail button that reopens it (#2727).
  const refocusRail = useRef(false);
  const toggle = useCallback(() => {
    refocusRail.current = !collapsed && (document.getElementById(SIDEBAR_ID)?.contains(document.activeElement) ?? false);
    setCollapsed(!collapsed);
  }, [collapsed, setCollapsed]);
  useLayoutEffect(() => {
    if (!collapsed || !refocusRail.current) return;
    refocusRail.current = false;
    document.querySelector<HTMLElement>('[data-sidebar-toggle]')?.focus();
  }, [collapsed]);
  const railSidebar = useMemo(() => (showSidebar || showPlatformSidebar ? { collapsed, setCollapsed, platform: showPlatformSidebar } : undefined), [showSidebar, showPlatformSidebar, collapsed, setCollapsed]);
  const navigation = useMemo(() => <>
    <AppRail sidebar={railSidebar} />
    {showSidebar && !collapsed && <AppSidebar onToggle={toggle} />}
    {showPlatformSidebar && !collapsed && <PlatformSidebar onToggle={toggle} />}
  </>, [railSidebar, showSidebar, showPlatformSidebar, collapsed, toggle]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (e.key === '[' && !e.metaKey && !e.ctrlKey && !['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) && !target.isContentEditable) toggle();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [toggle]);

  // The provider wraps the whole layout (not only the rail), so a screen's error view can open the drawer too (#606).
  return <UndeclaredProvider><MenuTabsProvider value={menuTabs.value}><DetailPanelFullscreenContext.Provider value={fullscreen}><VocDrawerContext.Provider value={voc}><div className="flex h-full overflow-hidden">
    <a href="#platform-main" className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded-sm focus:bg-surface-card focus:px-3 focus:py-2">{t('skipToContent')}</a>
    {/* The menu is the second stop after the content link: Enter focuses the first menu link (the nav itself is not a focus stop). */}
    {(showSidebar || showPlatformSidebar) && !collapsed && <a href="#platform-nav" onClick={e => { const first = document.querySelector<HTMLElement>('#platform-nav a[href]'); if (first) { e.preventDefault(); first.focus(); } }} className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded-sm focus:bg-surface-card focus:px-3 focus:py-2">{t('skipToMenu')}</a>}
    {navigation}
    {/* The column stays unpositioned: a `relative` column would become the containing block of every `absolute` element inside main (sr-only text, popovers) and let them overflow it unclipped. */}
    <div className={review ? 'flex min-w-0 flex-1 flex-col' : 'contents'}>
    {review && slot && <review.parts.Frame key={slot.id} name={review.proposal.view.name} {...review.frame} reviewMode={reviewMode}
      activeCopy={copy && 'href' in copy ? (slot.approved ? 'approved' : 'proposal') : undefined} onClose={() => closeReview(slot.id)} />}
    <div className={review ? 'flex min-h-0 flex-1' : 'contents'}>
    <div data-shell-content className="flex min-w-0 flex-1 flex-col">
      {menuTabs.strip(split && halves.stacked, panes.inFront)}
      <DockFailure shown={panes.dockFailed && !review} />
      {/* The board window's area (893d2): a positioned box around main only, so a window is placed against main, not against its scrolling content, and never covers the rail, sidebar, or the chip row. It is `relative`, so every `absolute` element inside main (sr-only text, …) now has it as containing block: `contain: paint` clips what overflows it (as the root's clipping did before) without an `overflow` clip, which `contract-components` (PageFilterBar 접힘 요약) reads as a clipped ancestor of text. */}
      <div ref={mainArea} data-board-window-area style={{ '--split-basis': halves.basis, '--stacked-min-height': `${STACKED_PANE_MIN_HEIGHT}px` } as CSSProperties}
        className={cn('group/panes relative min-h-0 min-w-0 flex-1 [contain:paint]', several && SPLIT_AREA, split && halves.stacked && 'flex-col overflow-y-auto')}>
        {/* Before the cards, which stand over it. */}
        {panes.dock && route && <ShellBoundary><panes.dock.Dock key={tab} tab={tab} shownTab={drawnTab} area={mainArea} sheet={panes.dock.sheet} hidden={!!review} working={working} wanted={panes.dock.wanted}
          menus={[{ pane: MAIN_PANE, menuId: route.menu.id }, ...sides.map(({ id, screen }) => ({ pane: id, menuId: screen.menuId }))]}
          onPlaces={panes.dock.onPlaces} onCorner={panes.dock.onCorner} onArrange={menuTabs.arrange} onWork={setWorking} onClose={closePane} /></ShellBoundary>}
        <main id="platform-main" ref={bindMain} tabIndex={-1} hidden={mainHidden} inert={mainHidden} aria-label={several && route ? m('mainScreen', { menu: tx(route.menu.label) }) : undefined} data-working={several ? working === MAIN_PANE : undefined}
          onFocus={beside ? () => { setWorking(MAIN_PANE); } : undefined} onPointerDownCapture={beside ? () => { setWorking(MAIN_PANE); } : undefined}
          className={docked ? cn(SPLIT_CARD, panes.cardOf(MAIN_PANE), 'overflow-y-auto', mainHidden && 'hidden') : split ? cn(SPLIT_CARD, halves.stacked ? STACKED_CARD : 'min-h-0 shrink-0 basis-(--split-basis)', 'overflow-y-auto')
            : 'h-full min-h-0 min-w-0 overflow-y-auto outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring'}>
          <PlatformPageTitleLead.Provider value={SCOPE_CHIP}><PlatformPageOneLineHead.Provider value={several}><PlatformPageHeadCorner.Provider value={cornerOf(MAIN_PANE)}><Suspense fallback={<ScreenLoading />}>
            <OpenApprovalReview.Provider value={openReview}><TransientOverlayScope active={!review && !mainHidden}>
              <div hidden={!!review} inert={!!review} className={review ? 'hidden' : 'contents'}>{mainMounted ? children : null}</div>
            </TransientOverlayScope></OpenApprovalReview.Provider>
            {copy && <section aria-label={m('savedViewReviewBody')} className="h-full">
              {'href' in copy
                ? <SavedViewPreview view={copy.view} href={copy.href} readOnly>
                  <DetailPanelSlotProvider><TransientOverlayScope active={false}><ScreenOutlet /></TransientOverlayScope></DetailPanelSlotProvider>
                </SavedViewPreview>
                : <p role="status" className="p-4 text-sm text-text-muted">{copy.reason}</p>}
            </section>}
          </Suspense></PlatformPageHeadCorner.Provider></PlatformPageOneLineHead.Provider></PlatformPageTitleLead.Provider>
        </main>
        {split && halves.splitter && <PaneSplitter label={m('sideScreenResize')} controls="platform-main" grip={SPLIT_GRIP} {...halves.splitter} />}
        {mainTab && sides.map(({ id, screen }) => {
          const place = several ? panes.placeOf(id) : undefined;
          return <SideScreenCard key={id} id={id} screen={screen} tab={mainTab.tab} drawnTab={drawnTab} openings={openings.of.get(id) ?? 0} following={openings.following.get(id)} hidden={!place?.visible} dockFailed={panes.dockFailed} working={working === id} corner={cornerOf(id)}
            className={docked ? panes.cardOf(id) : halves.stacked ? STACKED_CARD : 'min-h-0 flex-1'} onWork={setWorking} onTakeOver={focusSide} onClose={closePane} />;
        })}
        {panes.loading && !review && <div data-pane-loading className="absolute inset-0 z-10 bg-surface-canvas"><ScreenLoading /></div>}
      </div>
      <BoardRestoreChip />
      {/* The toast anchor: a zero-height positioned strip at the column's bottom edge, so the stack centres on the content column and never reaches the detail aside or the VOC drawer (06 Toast). */}
      <div data-toast-anchor className="relative h-0"><Toasts bottom={platformScreen === 'board' ? 'bottom-14' : board.minimized ? 'bottom-16' : 'bottom-4'} /></div>
    </div>
    <aside ref={detail.ref} hidden={!detailShown} aria-label={m('detailPanel')} data-open={detailShown} data-expanded={detailShown && expanded} style={expanded && detailShown ? { '--detail-left': expandedStyle['--detail-left'], '--detail-top': expandedStyle['--detail-top'], '--detail-width': expandedStyle['--detail-width'], '--detail-height': expandedStyle['--detail-height'] } as CSSProperties : undefined}
      className={expanded && detailShown ? expandedDetailClass : cn('h-full max-w-[520px] shrink-0 overflow-hidden border-border-subtle bg-surface-detail',
        detailShown ? cn(DOCKED_ASIDE_WIDTH, 'relative z-30 min-w-[360px] border-l shadow-xl') : 'w-0 min-w-0 border-l-0')} />
    {review && <aside aria-label={m('savedViewReview')} className={cn(DOCKED_ASIDE_WIDTH, 'shrink-0 overflow-y-auto border-l border-border-subtle bg-surface-detail p-4')}>
      <review.parts.Panel requester={reviewRequester} requestedAt={review.request?.requestedAt} audience={{ kind: 'official' }}
        changes={review.request?.changes} publicationRequest={reviewMode === 'publication'}
        metricVersion={typeof metric === 'number' || typeof metric === 'string' ? metric : undefined}
        approverSpaceName={approverSpace && tx(approverSpace.label)}
        approved={review.approved && slot ? { shown: slot.approved, toggle: () => reviewStore.toggleApproved(slot.id) } : undefined} />
    </aside>}
    {voc && <VocDrawer voc={review ? { ...voc, visible: false } : voc} lang={lang} expandedStyle={expandedStyle} />}
    </div>
    </div>
    <CommandPalette />
    <LeaveConfirmDialog />
  </div></VocDrawerContext.Provider></DetailPanelFullscreenContext.Provider></MenuTabsProvider></UndeclaredProvider>;
}

/** Measure the actual header and content box; the page owns inert below its header. */
type DetailAreaStyle = Record<'--detail-left' | '--detail-top' | '--detail-width' | '--detail-height', string>;

function useReviewRequester(requester: ApprovalReview['requester'] | undefined): string {
  const subscribe = useCallback(
    (listener: () => void) => (typeof requester === 'object' ? requester.subscribe(listener) : () => {}),
    [requester],
  );
  const getSnapshot = useCallback(
    () => (typeof requester === 'object' ? requester.get() : (requester ?? '')),
    [requester],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

function useExpandedDetailArea(areaRef: { current: HTMLDivElement | null }, expanded: boolean): DetailAreaStyle {
  const [area, setArea] = useState({ left: 0, top: 0, width: 0, height: 0 });
  useLayoutEffect(() => {
    const areaNode = areaRef.current;
    if (!expanded || !areaNode) return;
    let header: HTMLElement | null = null;
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => measure());
    const measure = () => {
      const nextHeader = areaNode.querySelector<HTMLElement>('[data-page-sticky-header] header') ?? areaNode.querySelector('[data-board-heading]')?.closest('header') ?? null;
      if (nextHeader !== header) { if (header) observer?.unobserve(header); header = nextHeader; if (header) observer?.observe(header); }
      const rect = areaNode.getBoundingClientRect();
      const top = Math.min(rect.bottom, Math.max(rect.top, header?.getBoundingClientRect().bottom ?? rect.top));
      const next = { left: rect.left, top, width: rect.width, height: Math.max(0, rect.bottom - top) };
      setArea(previous => Object.keys(next).every(key => previous[key as keyof typeof next] === next[key as keyof typeof next]) ? previous : next);
    };
    measure(); observer?.observe(areaNode);
    const mutation = new MutationObserver(measure);
    mutation.observe(areaNode, { childList: true, subtree: true });
    window.addEventListener('resize', measure); window.addEventListener('scroll', measure, true);
    return () => { observer?.disconnect(); mutation.disconnect(); window.removeEventListener('resize', measure); window.removeEventListener('scroll', measure, true); };
  }, [areaRef, expanded]);
  return { '--detail-left': `${area.left}px`, '--detail-top': `${area.top}px`, '--detail-width': `${area.width}px`, '--detail-height': `${area.height}px` };
}

/**
 * One persistent stack in the content column, newest at the bottom whatever the tone. The visible list carries no liveness; announcement
 * lives in two persistent visually-hidden regions (polite for info/warning, assertive for danger) that receive a toast's text once, when it
 * is raised — a layout change or a dismissal announces nothing.
 */
/** `bottom` clears the strip under main: the board's sheet strip (56px) or the minimized board's chip row (64px, so its focus ring is not clipped). */
const Toasts = memo(function Toasts({ bottom }: { bottom: ToastBottom }) {
  const toasts = useToastList();
  const heard = useRef<Set<number> | null>(null);
  const displacedFocus = useRef(false);
  const markDisplacedFocus = useCallback(() => { displacedFocus.current = true; }, []);
  useLayoutEffect(() => {
    // The surviving stack hands off focus after removal. A shell unmount has no main to hand off to.
    if (!displacedFocus.current) return;
    displacedFocus.current = false;
    if (document.activeElement === document.body) focusToastMain();
  }, [toasts]);
  // Announcements are frozen strings: a later language switch must not rewrite (and so re-announce) what was already said.
  const [polite, setPolite] = useState<{ id: number; said: string }[]>([]);
  const [assertive, setAssertive] = useState<{ id: number; said: string }[]>([]);
  const { lang } = useI18n();
  const m = useMessages(SHELL_MESSAGES);
  const langRef = useRef(lang);
  langRef.current = lang;
  // The sr-only copies are this session generation's too (#2075): a new generation empties both regions in the same render the Kernel drops
  // its toasts, so nothing the previous session was told stays in the DOM. The regions themselves stay mounted (persistent live regions).
  const sessionKey = useSessionKey();
  const [saidFor, setSaidFor] = useState(sessionKey);
  if (saidFor !== sessionKey) {
    setSaidFor(sessionKey);
    setPolite([]);
    setAssertive([]);
  }
  // The first render only records what is already there; later renders announce the ids not yet heard.
  useEffect(() => {
    const seen = heard.current ?? new Set<number>();
    const fresh = toasts.filter(tst => !seen.has(tst.id));
    heard.current = new Set(toasts.map(tst => tst.id));
    if (fresh.length === 0) return;
    // The tone is not visible to a screen reader (an icon), so the announcement names it first, in the language of the moment it is raised.
    const toneWord = (tone: Toast['tone']) => formatText(TOAST_TONE_TEXT[tone], langRef.current);
    const entry = (tst: Toast) => ({ id: tst.id, said: `${toneWord(tst.tone)}: ${tst.text}${tst.detail ? ` ${tst.detail}` : ''}` });
    setPolite(list => [...list, ...fresh.filter(tst => tst.tone !== 'danger').map(entry)].slice(-4));
    setAssertive(list => [...list, ...fresh.filter(tst => tst.tone === 'danger').map(entry)].slice(-4));
  }, [toasts]);
  const said = (item: { id: number; said: string }) => <p key={item.id}>{item.said}</p>;
  // Toasts sit above the command palette scrim (z-60) so their dismiss stays clickable (#310), and above the board's dock sashes (z-99, #886).
  // The board keeps its 41px sheet strip at the column bottom: the stack sits above it (06 Toast, bottom bars).
  return <div data-toast-stack role="region" aria-label={m('toastRegion')} className={cn('pointer-events-none absolute inset-x-4 z-[100] mx-auto max-w-[420px]', bottom)}>
    <div className="flex flex-col gap-2">
      {toasts.map(tst => <ToastItem key={tst.id} toast={tst} onFocusedRemoval={markDisplacedFocus} />)}
    </div>
    <div aria-live="polite" aria-atomic="false" className="sr-only">{polite.map(said)}</div>
    <div aria-live="assertive" aria-atomic="false" className="sr-only">{assertive.map(said)}</div>
  </div>;
});

function focusToastMain() {
  document.getElementById('platform-main')?.focus({ preventScroll: true });
}

const ToastItem = memo(function ToastItem({ toast: tst, onFocusedRemoval }: { toast: Toast; onFocusedRemoval: () => void }) {
  const { dismissToast, holdToast } = useHostPlatformSelector(({ dismissToast, holdToast }) => ({ dismissToast, holdToast }), 'shallow');
  const { t } = useI18n();
  const m = useMessages(SHELL_MESSAGES);
  const { id, action } = tst;
  // Every toast waits while focus or the pointer is inside it (WCAG 2.2.1) and resumes its remaining time once both have left.
  const inside = useRef({ focus: false, pointer: false });
  const hold = (key: 'focus' | 'pointer', on: boolean) => {
    inside.current[key] = on;
    holdToast(id, inside.current.focus || inside.current.pointer);
  };
  // Unmounting while held (cap eviction, shell remount) releases the hold; releasing an evicted id is a no-op.
  useEffect(() => () => {
    if (inside.current.focus || inside.current.pointer) holdToast(id, false);
  }, [id, holdToast]);
  const Icon = tst.tone === 'danger' ? XCircle : tst.tone === 'warning' ? AlertTriangle : Info;
  // A toast that leaves with focus inside hands focus to main. An action that moves focus itself runs after and wins (#886).
  const root = useRef<HTMLDivElement>(null);
  const leave = () => { if (root.current?.contains(document.activeElement)) focusToastMain(); };
  // Check actual focus before React detaches the item, including on overflow.
  useLayoutEffect(() => () => {
    if (root.current?.contains(document.activeElement)) onFocusedRemoval();
  }, [onFocusedRemoval]);
  return <div ref={root} data-toast-item
    onFocus={() => hold('focus', true)} onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) hold('focus', false); }}
    onPointerEnter={() => hold('pointer', true)} onPointerLeave={() => hold('pointer', false)}
    className={cn('pointer-events-auto flex items-start gap-2 rounded-md border bg-surface-card px-3 py-2.5 text-xs shadow-lg',
      tst.tone === 'danger' ? 'border-accent-danger' : tst.tone === 'warning' ? 'border-accent-warn' : 'border-border-strong')}>
    <Icon className={cn('mt-0.5 size-4 shrink-0', tst.tone === 'danger' ? 'text-accent-danger' : tst.tone === 'warning' ? 'text-accent-warn' : 'text-accent-primary')} aria-hidden />
    <span className="flex-1 break-keep">{tst.text}
      {/* Same named detail as StateMessage's server detail (#304 F2): the original stays visible, outside the body. */}
      {tst.detail && <span role="note" aria-label={t('serverDetail')} className="mt-0.5 block max-w-full break-all text-tiny">{tst.detail}</span>}
    </span>
    {action && <button type="button" onClick={() => { leave(); action.onAction(); dismissToast(id); }} className="font-medium text-accent-primary hover:underline">{action.label}</button>}
    <button type="button" aria-label={m('dismissToast')} onClick={() => { leave(); dismissToast(id); }} className="text-text-muted hover:text-text-primary"><X className="size-3.5" aria-hidden /></button>
  </div>;
});

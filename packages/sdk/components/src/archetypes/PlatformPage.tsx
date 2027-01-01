import { PageHeldStatusContext } from './pageHeldStatus';
import { PlatformPageHeadReady, type PageHeadReadiness } from './pageHeadReady';
import { NextAnalysisBridge } from '../chart/NextAnalysisBridge';
import { DeclaredPageConditions, PageConditionTriggerSlot, type PageConditionLayerOptions } from '../filters/DeclaredPageConditions';
import { PageDensityProvider, pageInsetX, useCompactPageDensity } from '../pageDensity';
import { carriesReturnTo, pageConditionKeys } from '@ap/contracts';
import { formatQuerySummary, summaryPreset } from '../filters/querySummary';
import { QueryBarExtensionContext, usePublishQueryBarExtension, type QueryBarExtension } from '../filters/QueryBarExtension';
import { QueryBarStatusContext, type ContextEditorFocus, useQueryBarStatus, type QueryBarStatus } from '../filters/QueryBarStatus';
import { OutcomeBanners, OutcomeScope } from '../filters/OutcomeScope';
import { focusQueryBarFallback, focusQueryRowFallback, LeavePageMenuContext, PageLineHeadContext, WorkspacePageFilterSummaryContext, WorkspaceQueryBarContext } from './WorkspaceQueryBar';
import { isInlineEditor, usePageExtension, type PageExtensionSurface } from './usePageExtension';
import { PageFilterExpandedContext } from '../filters/pageFilterPresentation';
import { createPortal } from 'react-dom';
import type { PageFilterSummaryItem } from '../filters/PageFilterBar';
import { PageContextHead, PageHeadBody } from './PageContextHead';
import { ChevronRight, Info, Loader2, MapPinOff, MoreHorizontal, RotateCw, ServerCrash, Star } from 'lucide-react';
import { isValidElement, useCallback, useContext, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { errorGuidance, formatSummaryTime, type MenuEntry, PlatformLink, type QueryStatus, useConditionPreset, useI18n, useMessages } from '@ap/kernel';
import { COMPONENTS_MESSAGES } from '../messages';
import { type HostPlatform, useAfterPress, useArrivalFocus, useHostPlatformSelector, useScreenIdentity, useScreenPlace } from '@ap/kernel/host';
import { Alert, AlertDescription, Button, cn, DetailPanelFullscreenContext, PermissionBlockedPanel, Popover, PopoverContent, PopoverTrigger, Tooltip, TooltipContent, TooltipProvider, TooltipTrigger, TransientOverlayScope, isFocusUnclaimed } from '@ap/ui';
import { AccessRequestEntry, accessRequestBody, useScopeAccessRequest } from '../state/AccessRequestEntry';
import { ReturnLink, ReturnRowShown, useReturnNavigation } from './DrillLayout';
import { type HeaderYield, HeaderTrustYieldContext, nextHeaderYield, openHeaderYield, trustFoldOrder } from './headerYield';
import { drillDestinationOf, focusPageFallback } from '../state/pageFocus';
import { useDetachFocusFallback } from '../state/useDetachFocusFallback';
import { PageBoundContext, PageFlowContext } from '../pageFlow';
import { measureStickyChrome } from '../visibleArea';
import { StateMessage } from '../state/StateMessage';
import { ObjectLinkItems } from './ObjectLinkItems';
import { HeaderOverflowDialogContext, PlatformPageBodyBoundary, PlatformPageHeadCorner, PlatformPageHeadInLine, PlatformPageMenuGroup, PlatformPageOneLineHead, PlatformPageTitleLead, type HeaderOverflowDialogControl, type ShowHeaderDialog } from './pageHost';

function HeaderOverflowGroup({ title, alone = false, children }: { title: ReactNode; alone?: boolean; children: ReactNode }) {
  const headingId = useId();
  return <>
    {!alone && <div role="separator" className="-mx-1 h-px bg-border-subtle" />}
    <div role="group" aria-labelledby={headingId} className="grid gap-2">
      <div id={headingId} className="break-keep px-3 py-1.5 text-sm font-semibold text-text-primary">{title}</div>
      {children}
    </div>
  </>;
}

/** A press or focus move into a layer that a control of this menu opened. */
const inOpenedLayer = (target: EventTarget | null) => target instanceof Element && target.closest('[data-radix-popper-content-wrapper], [role="dialog"]') !== null;

/** `tools`: controls that open layers of their own (the workspace's), so using them leaves this menu open. */
function HeaderOverflow({ actions, tools, menu: trigger }: { actions: ReactNode; tools?: ReactNode; menu: RefObject<HTMLButtonElement | null> }) {
  const hostGroup = useContext(PlatformPageMenuGroup);
  const [openings, setOpenings] = useState(0);
  const m = useMessages(COMPONENTS_MESSAGES);
  const label = m('chartMore');
  const group = m('pageOtherActions');
  const [open, setOpen] = useState(false);
  const [dialog, setDialog] = useState<((control: HeaderOverflowDialogControl) => ReactNode) | null>(null);
  const location = useHostPlatformSelector(platform => platform.location);
  const openingPath = useRef<string | null>(null);
  const content = useRef<HTMLDivElement>(null);
  const hostedDialogOpening = useRef(false);
  const show = useCallback<ShowHeaderDialog>(render => {
    // The menu is about to close because of this click; it must not pull focus back to the trigger over the dialog.
    hostedDialogOpening.current = true;
    setDialog(() => render);
  }, []);
  const control = useMemo<HeaderOverflowDialogControl>(() => ({
    close: () => setDialog(null),
    onCloseAutoFocus: event => {
      event.preventDefault();
      // A destination page owns focus after navigation (06 §26).
      if ((location.read()?.split('?')[0] ?? null) === openingPath.current) trigger.current?.focus({ preventScroll: true });
    },
  }), [location, trigger]);
  const leave = useCallback(() => {
    hostedDialogOpening.current = true;
    setOpen(false);
  }, []);
  const pick = (action: () => void) => {
    // The layer still takes a second click while it goes.
    if (hostedDialogOpening.current) return;
    leave();
    const picked = document.activeElement;
    // Before focus moves: what listens to it can bring another person, tab or address, and the action is for the one that was picked in.
    action();
    // An action that draws at once can take the item away, and focus with it.
    if (document.activeElement === picked || isFocusUnclaimed()) trigger.current?.focus({ preventScroll: true });
  };
  return <HeaderOverflowDialogContext.Provider value={show}>
    <Popover open={open} onOpenChange={next => {
      if (next) {
        openingPath.current = location.read()?.split('?')[0] ?? null;
        // A layer that was opened again, or taken away, before it was gone never came to its close.
        hostedDialogOpening.current = false;
        setOpenings(count => count + 1);
      }
      setOpen(next);
    }}>
      <PopoverTrigger asChild>
        <Button ref={trigger} type="button" variant="ghost" size="icon-sm" aria-label={label} title={label}><MoreHorizontal className="size-3.5" aria-hidden /></Button>
      </PopoverTrigger>
      <PopoverContent ref={content} align="end" role="group" aria-label={group} className="min-w-56" padding="compact"
        onInteractOutside={event => { if (tools && inOpenedLayer(event.target)) event.preventDefault(); }}
        onOpenAutoFocus={event => {
          // Radix's default autofocus skips anchors; secondary actions can be links.
          const focusable = Array.from(content.current?.querySelectorAll<HTMLElement>('a[href], button, input, select, textarea, [tabindex]') ?? [])
            .filter(control => control.tabIndex >= 0 && !control.matches(':disabled, input[type="hidden"]')
              && !control.closest('[hidden], [inert]') && getComputedStyle(control).display !== 'none' && getComputedStyle(control).visibility !== 'hidden');
          // A blocked (`aria-disabled`) row is reachable by Tab, but the menu lands on an enabled row when there is one.
          const first = focusable.find(control => control.getAttribute('aria-disabled') !== 'true') ?? focusable[0];
          if (first) { event.preventDefault(); first.focus(); }
        }}
        onCloseAutoFocus={event => {
          if (hostedDialogOpening.current) { hostedDialogOpening.current = false; event.preventDefault(); return; }
          // A destination page owns focus after navigation (06 §26).
          if ((location.read()?.split('?')[0] ?? null) !== openingPath.current) event.preventDefault();
        }}>
        {tools && <LeavePageMenuContext.Provider value={leave}><div className="flex flex-col items-start gap-2 p-1">{tools}</div></LeavePageMenuContext.Provider>}
        {(actions || hostGroup) && <div className="grid gap-2 p-1" onClick={() => setOpen(false)}>
          {actions}
          {hostGroup && <HeaderOverflowGroup key={openings} title={hostGroup.title} alone={!actions && !tools}>{hostGroup.items(pick)}</HeaderOverflowGroup>}
        </div>}
      </PopoverContent>
    </Popover>
    {dialog?.(control)}
  </HeaderOverflowDialogContext.Provider>;
}

export type PlatformPageProps = {
  /** Overrides the registry label (e.g. detail pages show the object ID). */
  title?: ReactNode;
  description?: ReactNode;
  primaryAction?: ReactNode;
  secondaryActions?: ReactNode;
  /** Page-owned controls. The context line opens them in the page editor on an apply workspace or a live page with an applied page summary. */
  contextExtension?: ReactNode;
  /**
   * Explanatory notes, one array element per note (`null`/`false` elements are dropped).
   * The context line puts them in the notices popover. Other pages show them above `contextExtension`.
   */
  contextNotes?: readonly ReactNode[];
  /**
   * Page-level arrival or state notice (`null`/`false` omits it). On Apply pages it renders directly above the Apply
   * query bar (`slots.contextBar`), so an automatically opened conditions editor never covers it; on live pages it
   * renders at the top of the page body below the sticky header and live context/query bar.
   */
  notice?: ReactNode;
  dataTrustSummary?: ReactNode;
  queryBarExtension?: QueryBarExtension;
  /** Optional S2 option adapter for declared page conditions; the SDK mounts the layer. */
  pageConditionOptions?: PageConditionLayerOptions;
  /** Completion of the consumer's authoritative summary query, including terminal error responses. */
  queryResult?: { completedAt: number | null; status: QueryStatus; /** Whether the completed summary response failed. */ failed?: boolean;
    /** The failed response's message, so a query the Kernel refused before sending reads as «not queried», not as a load failure (#2440). */ message?: string };
  /** Extra crumbs between the menu and the current object. */
  crumbs?: { label: ReactNode; href?: string }[];
  /**
   * `flow` (default): the page grows with its content. `fill`: the page takes its container's height (the main area, or a board pane's
   * body) and the body takes what the header leaves, so a `PanelWorkspace` child fills it; the body keeps at least 520 px (a 300 px plot plus the card chrome), so a tall chrome scrolls the page instead of crushing the workspace. Opt in only for a workspace page.
   */
  layout?: 'flow' | 'fill';
  /** Visual spacing inherited by SDK descendants; compact by default (#1217) — `comfortable` is the explicit developer option. Never persisted. */
  density?: 'comfortable' | 'compact';
  /**
   * `'none'` removes the content body's horizontal inset and top/bottom padding so an edge-to-edge child (a list shell, a board, a split pane) meets the page edges; for screens that draw their own full-bleed frame. A gate message and the outcome banners keep the inset. Visual only; `default` leaves the body as is (#1291).
   */
  bodyInset?: 'default' | 'none';
  /** Defaults to true. Disable when the menu uses `returnTo` as input without offering return navigation. */
  showReturnRow?: boolean;
  /** Where `page`/`return` arrival focus lands instead of the heading, while the returned element is connected (a `drill` arrival keeps the current step). */
  arrivalTarget?: () => HTMLElement | null;
  children: ReactNode;
};

/** §8 Shell Slots. Pages never insert global UI outside these slots. */
export function PlatformPage(props: PlatformPageProps) {
  const route = useHostPlatformSelector(platform => platform.route);
  const declaration = route?.menu.pageConditions;
  return <NextAnalysisBridge>
    {declaration ? <DeclaredPageConditions declaration={declaration} options={props.pageConditionOptions} extension={props.queryBarExtension}>
      {binding => <PlatformPageFrame {...props} queryBarExtension={binding.extension} conditionTrigger={binding.trigger} conditionLayer={binding.layer} />}
    </DeclaredPageConditions> : <PlatformPageFrame {...props} />}
  </NextAnalysisBridge>;
}

const emptyCrumbs: NonNullable<PlatformPageProps['crumbs']> = [];

function samePageMetadata<T>(a: T, b: T): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function requirePageRoute(route: HostPlatform['route']) {
  if (!route) throw new TypeError('PlatformPage requires an active menu route');
  return route;
}

function PageArrivalFocus({ onArrival }: { onArrival: Parameters<typeof useArrivalFocus>[0] }) {
  const url = useHostPlatformSelector(platform => platform.url);
  useArrivalFocus(onArrival, { rereadKey: url });
  return null;
}

function PlatformPageFrame({ title, description, primaryAction, secondaryActions, contextExtension, contextNotes, notice, dataTrustSummary, queryBarExtension, queryResult, crumbs = emptyCrumbs, layout = 'flow', density = 'compact', bodyInset = 'default', showReturnRow = true, arrivalTarget, children, conditionTrigger, conditionLayer }: PlatformPageProps & { conditionTrigger?: ReactNode; conditionLayer?: ReactNode }) {
  const wrapBody = useContext(PlatformPageBodyBoundary);
  const titleLead = useContext(PlatformPageTitleLead);
  const { global, equipmentAxes, route, favorites, toggleFavorite, scope, retryScope, setGlobal, lastScope, registry, slots, currentSpace, screenMode, arrivalNotice, canOpen, scopeSelector } = useHostPlatformSelector(({ global, equipmentAxes, route, favorites, toggleFavorite, scope, retryScope, setGlobal, lastScope, registry, slots, currentSpace, screenMode, arrivalNotice, canOpen, scopeSelector }) => ({ global, equipmentAxes, route, favorites, toggleFavorite, scope, retryScope, setGlobal, lastScope, registry, slots, currentSpace, screenMode, arrivalNotice, canOpen, scopeSelector }), 'shallow');
  const detailFullscreen = useContext(DetailPanelFullscreenContext);
  const covered = detailFullscreen?.expanded === true;
  const [heldStatusHost, setHeldStatusHost] = useState<HTMLDivElement | null>(null);
  const conditionPreset = useConditionPreset();
  // A board pane draws content only: the board owns the pane head and the Context bar, and no arrival focus moves here (ADR-0049).
  // The screen beside the first one draws its own head and conditions; what belongs to the app's one main screen stays off in both.
  const place = useScreenPlace();
  const inPane = place === 'pane';
  const isMain = place === 'main';
  usePublishQueryBarExtension(queryBarExtension);
  // The query bar inside this page reports what it shows; a board pane's bar lives in another tree and arrives through the shared store.
  const [barStatus, setBarStatus] = useState<QueryBarStatus | null>(null);
  const [parameterTarget, setParameterTarget] = useState<HTMLDivElement | null>(null);
  const [livePinTarget, setLivePinTarget] = useState<HTMLDivElement | null>(null);
  const [toolbarTarget, setToolbarTarget] = useState<HTMLDivElement | null>(null);
  const toolbarTargetRef = useRef<HTMLDivElement | null>(null);
  const handleSetToolbarTarget = useCallback((target: HTMLDivElement | null) => {
    toolbarTargetRef.current = target;
    setToolbarTarget(target);
  }, []);
  const [workspaceCount, setWorkspaceCount] = useState(0);
  const workspaceCountRef = useRef(0);
  const registerToolbar = useCallback(() => {
    workspaceCountRef.current += 1;
    setWorkspaceCount(count => count + 1);
    return () => {
      workspaceCountRef.current -= 1;
      setWorkspaceCount(count => count - 1);
    };
  }, []);
  const [filterSummaries, setFilterSummaries] = useState<readonly { items: readonly PageFilterSummaryItem[] }[]>([]);
  const publishSummary = useCallback((items: readonly PageFilterSummaryItem[]) => {
    const registration = { items };
    setFilterSummaries(current => [...current, registration]);
    return () => setFilterSummaries(current => current.filter(entry => entry !== registration));
  }, []);
  const [editorFocus, setEditorFocus] = useState<ContextEditorFocus | null>(null);
  const localBarStatus = useMemo(() => ({ status: barStatus, report: setBarStatus, editorFocus, setEditorFocus }), [barStatus, editorFocus]);
  const paneBarStatus = useQueryBarStatus();
  const shownBarStatus = barStatus ?? paneBarStatus;
  const { t, tx, lang } = useI18n();
  const heading = useRef<HTMLHeadingElement>(null);
  const programmaticHeadingFocus = useRef(false);
  const [headingTooltipOpen, setHeadingTooltipOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  // A workspace that shows its rows at their own heights (`PanelWorkspace` stack mode) registers here; the fill page then sizes to it and the main area scrolls.
  const [flowing, setFlowing] = useState(0);
  const registerFlow = useCallback(() => { setFlowing(count => count + 1); return () => { setFlowing(count => count - 1); }; }, []);
  const [bounding, setBounding] = useState(0);
  const registerBound = useCallback(() => { setBounding(count => count + 1); return () => { setBounding(count => count - 1); }; }, []);
  const stickyHeader = useRef<HTMLDivElement>(null);
  const pageHeader = useRef<HTMLElement>(null);
  const headerCorner = useRef<HTMLSpanElement>(null);
  const headerMenu = useRef<HTMLButtonElement>(null);
  const yieldFocus = useRef<HTMLElement | null>(null);
  const beside = useContext(PlatformPageOneLineHead);
  const hostCorner = useContext(PlatformPageHeadCorner);
  const hostMenu = useContext(PlatformPageMenuGroup) !== null;
  const titleLeadElement = useRef<HTMLDivElement>(null);
  const breadcrumb = useRef<HTMLElement>(null);
  const descriptionText = useRef<HTMLDivElement>(null);
  const descriptionButton = useRef<HTMLButtonElement>(null);
  const restoreDescriptionFocus = useRef(false);
  const programmaticDescriptionFocus = useRef(false);
  const [descriptionTooltipOpen, setDescriptionTooltipOpen] = useState(false);
  const yieldRef = useRef(openHeaderYield);
  const measureRef = useRef<() => void>(() => {});
  const restoreBreadcrumbFit = useRef<() => void>(() => {});
  const measuredYield = useRef(openHeaderYield.yielded);
  const [headerYield, setHeaderYield] = useState<HeaderYield>(openHeaderYield.yielded);
  const tight = isTight(headerYield);
  const shareArrival = arrivalNotice?.kind === 'share';
  const leadKey = useMemo(() => titleLead === null ? undefined : { titleLead, scopeId: global.scopeId, lang }, [titleLead, global.scopeId, lang]);
  useLayoutEffect(() => {
    const header = stickyHeader.current;
    if (!header) return;
    const measure = () => {
      const page = root.current;
      const { headerHeight, height } = measureStickyChrome(page);
      page?.style.setProperty('--page-sticky-offset', `${height}px`);
      if (shareArrival && headerHeight > 0) page?.style.setProperty('--page-query-sticky-top', `${headerHeight}px`);
      else page?.style.removeProperty('--page-query-sticky-top');
      const band = pageHeader.current;
      // The whole row: what the host's corner takes shows as overflow, as it did inside the row.
      const width = (band?.getBoundingClientRect().width ?? 0) + (headerCorner.current?.getBoundingClientRect().width ?? 0);
      if (!band || width <= 0) return;
      // Resize/font events may arrive before React commits the previous measurement.
      if (measuredYield.current !== yieldRef.current.yielded) return;
      restoreBreadcrumbFit.current();
      // Use the original allocation for stage thresholds and breadcrumb visibility.
      const title = heading.current;
      const titleTextWidth = title ? fitTitleFloor(title, isTight(measuredYield.current) ? TIGHT_TITLE_FLOOR_REM : TITLE_FLOOR_REM) : 0;
      const crumbs = breadcrumb.current;
      const prev = yieldRef.current;
      // A truncated title lead can fit its wrapper and the band because `truncate` clips the label inside it.
      const lead = titleLeadElement.current;
      const leadOverflows = lead !== null && (
        lead.scrollWidth > lead.clientWidth ||
        Array.from(lead.querySelectorAll('.truncate')).some(label => label.scrollWidth > label.clientWidth)
      );
      const trust = band.querySelector<HTMLElement>('[data-header-trust]');
      const trustParts = trust ? trustFoldOrder.filter(part => trust.hasAttribute(`data-header-trust-${part}`)) : [];
      // Alone on the screen the head keeps its title and its action and scrolls (ADR-0035); beside another screen it has one more step.
      const trustMeasurement = trust || beside ? {
        name: trust?.getAttribute('aria-label') ?? '',
        parts: beside ? [...trustParts, 'tight' as const] : trustParts,
      } : undefined;
      const overflow = band.scrollWidth - band.clientWidth;
      const stageWidth = prev.yielded.stages || (prev.yielded.description && overflow > 0)
        ? width - measureStageChrome(band, trust)
        : width;
      if (title && crumbs?.getClientRects().length) {
        restoreBreadcrumbFit.current = fitBreadcrumb(crumbs, title, titleTextWidth);
      }
      const next = nextHeaderYield(width, prev, overflow, leadKey && { key: leadKey, overflows: leadOverflows }, trustMeasurement, stageWidth);
      const descriptionChanged = next.yielded.description !== prev.yielded.description;
      if (!descriptionChanged && next.yielded.stages === prev.yielded.stages) {
        yieldRef.current = { ...next, yielded: prev.yielded };
        return;
      }
      yieldRef.current = next;
      if (descriptionChanged) {
        const trigger = prev.yielded.description ? descriptionButton.current : descriptionText.current;
        restoreDescriptionFocus.current = trigger != null && document.activeElement === trigger;
      }
      const active = document.activeElement;
      yieldFocus.current = active instanceof HTMLElement && !isFocusUnclaimed() && band.contains(active) ? active : null;
      setHeaderYield(next.yielded);
    };
    measureRef.current = measure;
    // No direct measure() here: the [headerYield] layout effect below measures once on mount, after this assignment.
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    // A late web font changes the title's text width without resizing anything observed.
    const fonts: FontFaceSet | undefined = document.fonts;
    fonts?.addEventListener('loadingdone', measure);
    // Data Trust text or actions arriving later widen the content without resizing the header.
    for (const child of Array.from(pageHeader.current?.children ?? [])) observer.observe(child);
    if (titleLeadElement.current) observer.observe(titleLeadElement.current);
    if (breadcrumb.current) observer.observe(breadcrumb.current);
    observer.observe(header);
    const inlineBar = root.current?.querySelector('[data-query-bar]');
    if (inlineBar) observer.observe(inlineBar);
    return () => { observer.disconnect(); fonts?.removeEventListener('loadingdone', measure); };
  }, [shareArrival, leadKey, beside]);
  useLayoutEffect(() => {
    if (!restoreDescriptionFocus.current) return;
    restoreDescriptionFocus.current = false;
    const target = headerYield.description ? descriptionButton.current : descriptionText.current;
    setDescriptionTooltipOpen(false);
    programmaticDescriptionFocus.current = true;
    try { target?.focus({ preventScroll: true }); }
    finally { programmaticDescriptionFocus.current = false; }
  }, [headerYield.description]);
  // The page's own action moves into `⋯` with the last stage and back: focus on it goes to that button.
  useLayoutEffect(() => {
    const from = yieldFocus.current;
    yieldFocus.current = null;
    if (from && !from.isConnected && isFocusUnclaimed()) headerMenu.current?.focus({ preventScroll: true });
  }, [headerYield]);
  // Remeasure after stages change so overflow can close the next stage before paint.
  useLayoutEffect(() => {
    measuredYield.current = headerYield;
    measureRef.current();
  }, [headerYield, shareArrival, leadKey, global.scopeId, lang, title, description, primaryAction, dataTrustSummary, crumbs, currentSpace, route?.menu]);
  function focusPageDestination(target: HTMLElement) {
    programmaticHeadingFocus.current = target === heading.current;
    if (programmaticHeadingFocus.current) setHeadingTooltipOpen(false);
    try { target.focus({ preventScroll: true }); }
    finally { programmaticHeadingFocus.current = false; }
  }
  // A palette selection remains pending until Dialog's close autofocus completes; the hook reads it again then.
  const handleArrival: Parameters<typeof useArrivalFocus>[0] = request => {
    // A pane takes no automatic arrival focus; its explicit drill/return requests still land inside the pane.
    if (!isMain && request === 'page') return;
    const currentStep = request === 'drill' && root.current ? drillDestinationOf(root.current) : null;
    const registered = request === 'drill' ? null : arrivalTarget?.();
    const target = currentStep ?? (registered?.isConnected ? registered : null) ?? heading.current;
    if (!target) { if (inPane) focusPageFallback(root.current); return; }
    focusPageDestination(target);
  };
  // If contextExtension unmounts while focus is inside its portaled controls, keep focus in the query row or page fallback (#3684).
  const watchExtensionContent = useDetachFocusFallback(() => focusQueryRowFallback(root.current));
  // The whole conditions line can leave with focus on one of its chips or in their `+n` list (#4819).
  const chipList = useRef<HTMLDivElement>(null);
  const watchChips = useDetachFocusFallback(() => focusQueryBarFallback(root.current), () => [chipList.current]);
  // If the favorite button disappears while focused, keep focus on the adjacent heading without opening its tooltip (#3684).
  const watchFavoriteButton = useDetachFocusFallback(() => {
    const target = heading.current;
    if (target?.isConnected) focusPageDestination(target);
    else focusPageFallback(root.current);
  });
  const { menu, params } = requirePageRoute(route);
  // `분석 보드에 열기…` (docs/16 §6): the app's slot item, only on the main screen of a menu that declares board support and the user can open.
  const boardEntry = isMain && menu.features.board === true && canOpen(menu.id) ? slots.boardEntry : null;
  // Items the app adds to every analysis screen's `⋯` (#1424): the same main-screen gate as the board entry; the page keys are the ones this menu declares.
  const analysisSlot = slots.analysisActions;
  const AnalysisActions = isMain && (analysisSlot?.pageTypes ?? ['analysis']).includes(menu.pageType) && (analysisSlot?.appliesTo?.(menu.id) ?? true) ? analysisSlot?.Actions : undefined;
  const analysisPage = useHostPlatformSelector(({ pageParams }) => Object.fromEntries(
    (AnalysisActions ? menu.pageKeys : Object.values(menu.subjectPageKeys ?? {})).flatMap(key => {
      const values = pageParams(key);
      const [first] = values;
      return first === undefined ? [] : [[key, menu.repeatedPageKeys?.includes(key) ? values : first]];
    }),
  ), samePageMetadata);
  const analysisSubject = Object.fromEntries(Object.entries(menu.subjectPageKeys ?? {}).flatMap(([kind, key]) => { const value = analysisPage[key]; return typeof value === 'string' ? [[kind, value]] : []; }));
  const analysisActions = AnalysisActions ? <AnalysisActions menuId={menu.id} global={global} page={analysisPage} {...(Object.keys(analysisSubject).length ? { subject: analysisSubject } : {})} /> : null;
  // Match analysisActions: header additions are main-screen only; pane headers belong to their host.
  const groups = useHostPlatformSelector(({ objectLinks }) => !isMain ? [] : Object.entries(menu.subjectLinks ?? {}).flatMap(([kind, source]) => {
    const id = source === true ? analysisSubject[kind] : params[source.param];
    if (!id) return [];
    const links = objectLinks({ kind, id }, { returnTo: true });
    return links.length ? [{ kind, id, links }] : [];
  }), samePageMetadata);
  const objectGroups = groups.map(({ kind, id, links }) =>
    <HeaderOverflowGroup key={kind} title={<><span className="font-mono">{id}</span> {t('objectLinks')}</>}>
      <ObjectLinkItems links={links} />
    </HeaderOverflowGroup>);
  const parentHref = useHostPlatformSelector(({ linkTo }) => menu.parent ? linkTo(menu.parent) : '');
  const favoriteTarget = menu.navHidden ? null : menu;
  const isFavorite = favoriteTarget ? favorites.includes(favoriteTarget.id) : false;
  const parent: MenuEntry | null = menu.parent ? registry.menuById(menu.parent) : null;
  // <system> › <section> › <menu> (15 §3.2, same rule as the palette): a section name equal to the name drawn right before or after it is written once.
  const sectionName = tx(registry.groupById(menu.group).label);
  const sectionShown = currentSpace !== null && sectionName !== tx(currentSpace.label) && sectionName !== tx((parent ?? menu).label);
  // #353: a gate action button disappears with the state change it triggers, so keyboard focus must
  // move before that — §19 banner dismissal rule: main landmark, page content element outside a shell.

  // `Scope 선택` (#1938) only opens the shell's selector; it is drawn on the main screen while a selector is mounted to answer it (a pane has no selector that answers for it).
  const selectorAvailable = useSyncExternalStore(scopeSelector.subscribe, scopeSelector.available, scopeSelector.available) && screenMode === 'main';
  const gate: ReactNode = menu.requiresScope && scope.status !== 'valid' ? <ScopeGate root={root} selectorAvailable={selectorAvailable} /> : null;
  const notes = useMemo(() => (contextNotes ?? []).filter(note => note != null && note !== false), [contextNotes]);
  const headVisible = (notes.length > 0 || Boolean(contextExtension)) && !gate;
  // Declared keys already have their own chips and polite region; legacy head metadata keeps only menu-published keys.
  const legacySummary = queryBarExtension?.pageSummary;
  const appliedSummary = queryBarExtension?.appliedPageSummary;
  const withoutDeclaredConditions = (items: readonly PageFilterSummaryItem[]) => items.filter(item => !conditionTrigger || !menu.pageConditions?.categories.some(category => pageConditionKeys(category).includes(item.key)));
  const headSummary = withoutDeclaredConditions(appliedSummary ?? legacySummary ?? []);
  const titleResolved = title ?? tx(menu.label);
  const descriptionResolved = description ?? tx(menu.description);
  const hasDescription = typeof descriptionResolved === 'string' ? descriptionResolved.trim().length > 0 : descriptionResolved != null && descriptionResolved !== false;
  const m = useMessages(COMPONENTS_MESSAGES);
  const descriptionName = typeof descriptionResolved === 'string' && descriptionResolved.trim().length > 0
    ? descriptionResolved
    : m('pageDescription');

  // rem like the classes it mirrors: 7rem = h1 min-w-28, 1.5rem = size-6 controls, 0.5rem = gap-2; the breadcrumb and an un-yielded description shrink to 0.
  const favoriteName = m(isFavorite ? 'screenFavoriteRemove' : 'screenFavoriteAdd');
  const leftGroupItems = 1 + (favoriteTarget ? 1 : 0) + (hasDescription ? 1 : 0) + (currentSpace || parent || crumbs.length > 0 ? 1 : 0);
  const leftGroupControls = (favoriteTarget ? 1 : 0) + (hasDescription && headerYield.description ? 1 : 0);
  // CSS reserves the Scope chip's 3.875rem minimum plus its gap only while the title lead renders content.
  const leadReserve = titleLead === null ? '' : ' + var(--header-lead-reserve)';
  const leftGroupMinWidth = `calc(${tight ? TIGHT_TITLE_FLOOR_REM : TITLE_FLOOR_REM}rem + ${leftGroupControls * 1.5}rem + ${(leftGroupItems - 1) * 0.5}rem${leadReserve})`;

  const fixedFill = layout === 'fill' && flowing === 0;
  // A folded bar that is not editing already prints the applied values in its summary (#1170): the strip keeps only the completion time.
  const appliedValuesShown = !(shownBarStatus?.folded && !shownBarStatus.editing);
  const workspacePage = !inPane && layout === 'fill' && menu.pageType === 'analysis' && menu.query?.mode === 'apply' && Boolean(slots.contextBar);
  const workspaceCandidate = workspacePage && !gate;
  // Draft-only extension metadata still belongs to the legacy page-condition disclosure.
  const draftOnlySummary = appliedSummary === undefined && legacySummary !== undefined;
  const workspaceRegistered = workspaceCandidate && workspaceCount > 0 && !draftOnlySummary;
  // The one owner of the line: the query bar, its legacy row, the toolbar target and the page head all follow it.
  const workspaceActive = useAfterPress(workspaceRegistered, workspacePage && !workspaceRegistered);
  const liveCandidate = !inPane && menu.query?.mode !== 'apply' && Boolean(slots.contextBar);
  const livePageEditor = liveCandidate && !gate && appliedSummary !== undefined;
  const canRegisterWorkspace = workspaceCandidate && !draftOnlySummary && workspaceCount === 0;
  const [registrationChecked, setRegistrationChecked] = useState(false);
  if (!canRegisterWorkspace && registrationChecked) setRegistrationChecked(false);
  const expectingToolbarTarget = (workspaceActive || liveCandidate) && toolbarTarget === null;
  const [absentBar, setAbsentBar] = useState<ReactNode>(null);
  const toolbarHostAbsent = expectingToolbarTarget && absentBar === slots.contextBar;
  const waitingForRegistration = canRegisterWorkspace && !registrationChecked;
  const waitingForActivation = workspaceRegistered !== workspaceActive;
  const waitingForToolbarTarget = expectingToolbarTarget && !toolbarHostAbsent;
  const headReady = !waitingForRegistration && !waitingForActivation && !waitingForToolbarTarget;
  // Child layout effects (WorkspaceToolbar registration and WorkspaceQueryBarRow target mount) run before this parent layout effect in the same commit.
  useLayoutEffect(() => {
    if (waitingForRegistration && workspaceCountRef.current === 0) setRegistrationChecked(true);
    if (waitingForToolbarTarget && toolbarTargetRef.current === null) setAbsentBar(slots.contextBar);
  }, [waitingForRegistration, waitingForToolbarTarget, slots.contextBar]);
  const headReadiness = useMemo<PageHeadReadiness>(() => ({
    ready: headReady,
    isReady: () => {
      if (!headReady) return false;
      const registeredNow = workspaceCandidate && workspaceCountRef.current > 0 && !draftOnlySummary;
      if (registeredNow !== workspaceActive) return false;
      if ((workspaceActive || liveCandidate) && toolbarTargetRef.current === null && !toolbarHostAbsent) return false;
      return true;
    },
  }), [headReady, workspaceCandidate, draftOnlySummary, workspaceActive, liveCandidate, toolbarHostAbsent]);
  const contextLineReady = (workspaceActive || livePageEditor) && toolbarTarget !== null;
  let extensionSurface: PageExtensionSurface = 'none';
  if (headVisible) {
    if (contextLineReady) extensionSurface = 'line';
    else if (layout === 'flow') extensionSurface = 'flow';
    else extensionSurface = workspaceCandidate && parameterTarget ? 'head' : 'inline';
  }
  const extensionKey = useScreenIdentity();
  const renderExtension = headVisible && contextExtension != null && typeof contextExtension !== 'boolean';
  const pageExtension = usePageExtension({
    surface: extensionSurface, pageKey: extensionKey, enabled: renderExtension, workspacePage, menuId: menu.id,
    issues: queryBarExtension?.issues?.map(({ key }) => key),
    titleMenu: headerMenu,
  });
  const { controls: headControls, watch: headWatch, isMoving: headIsMoving } = pageExtension.focus;
  const headFocus = useMemo(() => ({ controls: headControls, watch: headWatch, isMoving: headIsMoving }), [headControls, headWatch, headIsMoving]);
  const hasExtension = Boolean(contextExtension) && !gate;
  const legacyQueryRowReady = !workspaceActive && parameterTarget !== null;
  const failedKey = queryResult?.failed && errorGuidance(queryResult.message).blocked ? 'sharedOutcomeBlocked' : 'stateError';
  const completion = queryResult?.completedAt != null
    ? `${queryResult.failed ? t(failedKey) : m('workspaceQueryCompleted')} ${formatSummaryTime(queryResult.completedAt, lang)}`
    : null;
  const phase = queryResult?.status;
  const completedAt = queryResult?.completedAt ?? null;
  const completedText = queryResult?.failed ? t(failedKey) : m('workspaceQueryCompleted');
  const workspaceStatus = useMemo(() => phase && phase !== 'idle' ? <span role="status" className="shrink-0 whitespace-nowrap t-caption text-text-secondary">
    {phase === 'loading' || phase === 'refreshing'
      ? <>{t(phase)}{completedAt !== null && <> {formatSummaryTime(completedAt, lang)}</>}</>
      : completion ?? completedText}
  </span> : null, [phase, t, completedAt, lang, completion, completedText]);
  const completionShown = completion && (phase === 'done' || phase === 'refreshing');
  const issueCount = queryBarExtension?.issues?.length ?? 0;
  const pending = useHostPlatformSelector(({ queryDraft }) => queryDraft.dirty.some(key => menu.pageKeys.includes(key)));
  const pageSummary = new Map(filterSummaries.flatMap(entry => entry.items).map(item => [item.key, item]));
  for (const item of withoutDeclaredConditions(appliedSummary ?? [])) pageSummary.set(item.key, item);
  const summaryKey = JSON.stringify([...pageSummary.values()]);
  const summary = useMemo<PageFilterSummaryItem[]>(() => JSON.parse(summaryKey), [summaryKey]);
  const carriesOrigin = carriesReturnTo(registry.carrySetOf(menu));
  const navigation = useReturnNavigation({ announceReverted: !carriesOrigin });
  const showReturn = showReturnRow && !gate && navigation.origin.accepted;
  const headerActions = showReturn && isValidElement(secondaryActions) && secondaryActions.type === ReturnLink ? undefined : secondaryActions;
  const content = <OutcomeScope>
    {bodyInset === 'none'
      ? <div className={cn(pageInsetX(density === 'compact'), density === 'compact' ? 'has-[[data-outcome-banner]]:pt-3' : 'has-[[data-outcome-banner]]:pt-7')}><OutcomeBanners compact /></div>
      : <OutcomeBanners compact />}
    {layout === 'fill' ? <div data-platform-page-fill className={fixedFill ? 'flex min-h-[520px] flex-1 flex-col' : 'flex flex-1 flex-col'}>{children}</div> : children}
  </OutcomeScope>;
  const extension = hasExtension && contextLineReady ? pageExtension : null;
  const pendingText = pending ? t('pageFilterPendingChanges') : '';
  const issues = issueCount > 0 ? t('pageIssuesCount', { count: issueCount }) : '';
  const legacyFolded = shownBarStatus?.folded === true;
  const queryRow = useMemo(() => ({
    status: workspaceStatus, parameterTarget, setParameterTarget, toolbarTarget, setToolbarTarget: handleSetToolbarTarget, legacyFolded,
    focus: headFocus, chips: { watch: watchChips, list: chipList },
    line: { active: workspaceActive, extension, notes,
      noticeStatus: completion ? <p className="mb-2 t-caption text-text-secondary">{completion}</p> : workspaceStatus,
      summary, pending: pendingText, issues, registerToolbar },
  }), [headFocus, watchChips, workspaceStatus, parameterTarget, setParameterTarget, toolbarTarget, handleSetToolbarTarget, legacyFolded, workspaceActive,
    extension, notes, completion, summary, pendingText, issues, registerToolbar]);
  // Scope the live line bridge to the host slot. Workspace toolbars, declared triggers and KPI tiles still belong to the page.
  const liveRow = useMemo(() => ({
    ...queryRow, status: null, live: { pinnedTarget: livePinTarget },
    line: { ...queryRow.line, active: true, extension: livePageEditor ? queryRow.line.extension : null,
      notes: livePageEditor ? queryRow.line.notes : [], summary: livePageEditor ? queryRow.line.summary : [] },
  }), [queryRow, livePinTarget, livePageEditor]);
  // The line is mounted exactly while its toolbar slot is.
  const oneLine = beside && !inPane;
  const headInLine = oneLine && toolbarTarget !== null;
  const Heading = place === 'side' ? 'h2' : 'h1';
  const headingNode = (short: boolean, squeeze = false) => <TooltipProvider><Tooltip open={headingTooltipOpen} onOpenChange={open => {
    if (!open || !programmaticHeadingFocus.current) setHeadingTooltipOpen(open);
  }}><TooltipTrigger asChild>
    <Heading ref={heading} data-platform-page-title tabIndex={0} title={typeof titleResolved === 'string' ? titleResolved : undefined} className={cn('truncate text-text-primary', headInLine ? ['t-card-title max-w-40', squeeze ? 'min-w-0 shrink' : short ? 'min-w-12 shrink' : 'shrink-0'] : ['t-section-title shrink', short ? 'min-w-12' : ['min-w-28', headerYield.stages && 'max-w-0']])}>{titleResolved}</Heading>
  </TooltipTrigger><TooltipContent portal>{titleResolved}</TooltipContent></Tooltip></TooltipProvider>;
  const cornered = !inPane && (place === 'side' || hostCorner !== null);
  // The wrapper is there without a corner too: the head must keep its elements, which hold focus and are being measured, when a corner comes or goes.
  const withCorner = (header: ReactNode) => <div className={cornered ? 'flex' : 'contents'}>{header}{corner('border-border-subtle bg-surface-canvas')}</div>;
  // The line, and a title row at its narrowest, have no room for a button with a text, so there the page's own action leads the `⋯`.
  const primaryFolded = headInLine || tight;
  const primaryInMenu = primaryFolded ? primaryAction : null;
  const hasPageActions = Boolean(primaryInMenu || headerActions || boardEntry || analysisActions || objectGroups.length > 0);
  const headActions = (tools?: ReactNode, menuButton: RefObject<HTMLButtonElement | null> = headerMenu) => <>
    {!gate && !headInLine && <HeaderTrustYieldContext.Provider value={headerYield.stages ?? []}>{dataTrustSummary}</HeaderTrustYieldContext.Provider>}
    {!gate && (hasPageActions || hostMenu || tools) && <HeaderOverflow tools={tools} menu={menuButton} actions={hasPageActions && <>{primaryInMenu}{headerActions}{boardEntry}{analysisActions}{objectGroups}</>} />}
    {!gate && !primaryFolded && primaryAction}
  </>;
  // The host draws the side screen's close button over the end of the head. Its room stands beside the scrolling row, so nothing can slide under it.
  const corner = (className: string) => cornered && <span ref={headerCorner} aria-hidden={hostCorner === null ? true : undefined} data-page-head-corner className={cn('flex shrink-0 items-center border-b', place === 'side' ? hostCorner === null ? 'w-9' : 'pr-10' : 'pr-2', className)}>{hostCorner}</span>;
  const lineHead = !oneLine ? null : {
    lead: (short: boolean, squeeze?: boolean) => headInLine && <>{headingNode(short, squeeze)}{titleLead !== null && <div data-title-lead={squeeze ? 'short' : ''} className={cn('flex max-w-36 items-center empty:hidden', squeeze ? 'min-w-0 shrink' : 'min-w-20 shrink-[99]')}>{titleLead}</div>}</>,
    // On the line only what the person works with stays: the Trust summary goes into `⋯` with the tools.
    tail: (menuButton: RefObject<HTMLButtonElement | null>, tools: ReactNode) => headInLine && headActions(<>{!gate && dataTrustSummary}{tools}</>, menuButton),
    corner: corner('border-border-chrome'),
    hosted: cornered && hostCorner !== null,
  };
  const liveBar = liveCandidate ? <WorkspaceQueryBarContext.Provider value={liveRow}>{slots.contextBar}</WorkspaceQueryBarContext.Provider> : slots.contextBar;
  return <PlatformPageHeadReady.Provider value={headReadiness}><PlatformPageHeadInLine.Provider value={headInLine}><PageLineHeadContext.Provider value={lineHead}><WorkspaceQueryBarContext.Provider value={workspaceCandidate ? queryRow : null}><PageDensityProvider value={density}><QueryBarExtensionContext.Provider value={queryBarExtension}><QueryBarStatusContext.Provider value={localBarStatus}><PageFlowContext.Provider value={layout === 'fill' ? registerFlow : null}><PageBoundContext.Provider value={layout === 'fill' ? registerBound : null}><ReturnRowShown.Provider value={showReturn}><div ref={root} data-platform-page data-page-layout={layout === 'fill' ? 'fill' : undefined} className={fixedFill ? 'flex h-full min-h-0 flex-col' : 'flex min-h-full flex-col'}>
    {!inPane && <div ref={stickyHeader} data-page-sticky-header data-canvas-band className={cn('sticky top-0 z-20 shrink-0 border-b border-border-chrome bg-surface-band', headInLine && !shareArrival && menu.query?.mode === 'apply' && 'hidden')}>
      {!headInLine && withCorner(<header ref={pageHeader} onFocus={event => {
        const header = event.currentTarget;
        // Popover portals bubble through React but are outside this scroll container.
        if (!header.contains(event.target) || header.scrollWidth <= header.clientWidth) return;
        const headerRect = header.getBoundingClientRect();
        const targetRect = event.target.getBoundingClientRect();
        const left = headerRect.left + header.clientLeft;
        const right = left + header.clientWidth;
        // scrollLeft is whole pixels; round away from the edge so a fractional rect lands fully inside.
        if (targetRect.left < left) header.scrollLeft += Math.floor(targetRect.left - left);
        else if (targetRect.right > right) header.scrollLeft += Math.ceil(targetRect.right - right);
      }} className={cn('flex h-[50px] shrink-0 overflow-x-auto items-center justify-between gap-3 border-b border-border-subtle bg-surface-canvas px-4', cornered && 'min-w-0 flex-1')}>
        {/* Explicit min-width = only the parts that cannot shrink (title minimum 7rem, less for a shorter title (`fitTitleFloor`), + star 1.5rem + yielded description
            icon 1.5rem + gaps 0.5rem). The automatic minimum would be the nowrap text's min-content (min-w-0 does not lower
            that contribution), so an un-yielded header overflowed; a fixed 7rem let the shrink-0 controls spill
            into the right group (#398 AA2-1). */}
        <div style={{ '--header-left-min': leftGroupMinWidth } as CSSProperties}
          className="relative flex min-w-[var(--header-left-min)] flex-1 items-center gap-2 [--header-lead-reserve:0rem] has-[>[data-title-lead]:not(:empty)]:[--header-lead-reserve:4.375rem]">
          {titleLead !== null && <div ref={titleLeadElement} data-title-lead className="flex min-w-15.5 shrink items-center empty:hidden">{titleLead}</div>}
          {(currentSpace || parent || crumbs.length > 0) && <nav ref={breadcrumb} aria-label={t('breadcrumb')} className="flex min-w-0 items-center gap-1 overflow-hidden text-xs text-text-muted">
            {currentSpace && <><span data-breadcrumb-label data-breadcrumb-system className="min-w-0 truncate" title={tx(currentSpace.label)}>{tx(currentSpace.label)}</span><ChevronRight className="size-3 shrink-0" aria-hidden /></>}
            {sectionShown && <><span data-breadcrumb-label data-breadcrumb-section className="min-w-0 truncate" title={sectionName}>{sectionName}</span><ChevronRight className="size-3 shrink-0" aria-hidden /></>}
            {parent && <><PlatformLink data-breadcrumb-label className="min-w-0 truncate hover:text-accent-primary" title={tx(parent.label)} href={parentHref}>{tx(parent.label)}</PlatformLink><ChevronRight className="size-3 shrink-0" aria-hidden /></>}
            {crumbs.map((crumb, index) => <span key={index} className="flex min-w-0 items-center gap-1">
              {crumb.href ? <PlatformLink data-breadcrumb-label className="min-w-0 truncate hover:text-accent-primary" title={typeof crumb.label === 'string' ? crumb.label : undefined} href={crumb.href}>{crumb.label}</PlatformLink> : <span data-breadcrumb-label className="truncate">{crumb.label}</span>}
              <ChevronRight className="size-3 shrink-0" aria-hidden />
            </span>)}
          </nav>}
          {headingNode(tight)}
          {favoriteTarget && <button ref={watchFavoriteButton} type="button" onClick={() => toggleFavorite(favoriteTarget.id)} aria-pressed={isFavorite}
            aria-label={favoriteName} title={`${favoriteName}. ${m('screenFavoriteScope')}`}
            className="grid size-6 shrink-0 place-items-center rounded-md text-text-muted hover:bg-surface-row-hover hover:text-accent-warn">
            <Star className={cn('size-3.5', isFavorite && 'fill-accent-warn text-accent-warn')} aria-hidden />
          </button>}
          {hasDescription && <TooltipProvider><Tooltip open={descriptionTooltipOpen} onOpenChange={open => {
            if (!open || !programmaticDescriptionFocus.current) setDescriptionTooltipOpen(open);
          }}><TooltipTrigger asChild>
            {headerYield.description ? <button ref={descriptionButton} type="button" aria-label={descriptionName} title={typeof descriptionResolved === 'string' ? descriptionResolved : undefined} className="grid size-6 shrink-0 place-items-center rounded-md text-text-muted hover:bg-surface-row-hover">
              <Info className="size-3.5" aria-hidden />
            </button> : <div ref={descriptionText} tabIndex={0} className="min-w-0 flex-1 basis-0 truncate text-xs text-text-muted" title={typeof descriptionResolved === 'string' ? descriptionResolved : undefined}>{descriptionResolved}</div>}
          </TooltipTrigger><TooltipContent portal className="max-w-72 wrap-anywhere">{descriptionResolved}</TooltipContent></Tooltip></TooltipProvider>}
        </div>
        <div className="flex shrink-0 flex-nowrap items-center gap-2 whitespace-nowrap">
          {headActions()}
        </div>
      </header>)}
      {shareArrival && <div className="px-4 py-2">
        <Alert role="status">
          <Info className="size-4 shrink-0 text-accent-primary" aria-hidden />
          <AlertDescription className="break-keep">{t('shareArrivalNotice', { issuedAt: formatSummaryTime(arrivalNotice.issuedAt, lang) })}</AlertDescription>
        </Alert>
      </div>}
      {menu.query?.mode !== 'apply' && <div className="contents" inert={covered || undefined}>{liveBar}</div>}
    </div>}
    {covered && <div ref={setHeldStatusHost} data-page-held-status className="sr-only" />}
    <PageHeldStatusContext.Provider value={covered ? heldStatusHost : null}>
    <div data-platform-page-body className="contents" inert={covered || undefined}>
    {showReturn && <ReturnRow navigation={navigation} />}
    {!gate && notice != null && notice !== false && <div data-platform-page-notice className={cn('shrink-0 border-b border-border-subtle bg-surface-band py-2', pageInsetX(density === 'compact'))}>{notice}</div>}
    {liveCandidate && toolbarTarget && <div ref={setLivePinTarget} className="empty:hidden" />}
    {!inPane && menu.query?.mode === 'apply' && slots.contextBar}
    {!contextLineReady && !legacyQueryRowReady && !gate && menu.query?.mode === 'apply' && queryResult && (appliedValuesShown || completionShown) && <section role="region" aria-label={m('pageAppliedQueryConditions')} className="flex flex-wrap gap-2 border-b border-border-subtle px-4 py-2 text-xs text-text-secondary">
      {appliedValuesShown && <span className="min-w-0 [overflow-wrap:anywhere]">{formatQuerySummary(global, { lang, axes: equipmentAxes, context: menu.context, pageSummary: queryBarExtension?.appliedPageSummary, preset: summaryPreset(conditionPreset, 'applied') })}</span>}
      {completionShown && <span>{completion}</span>}
    </section>}
    {!gate && conditionTrigger && <PageConditionTriggerSlot>{conditionTrigger}</PageConditionTriggerSlot>}
    {!contextLineReady && headVisible && (layout === 'fill'
      ? <PageContextHead key={menu.id} notes={notes} extension={pageExtension}
          summary={headSummary}
          pendingChanges={pending} issueCount={issueCount} />
      : <div className={cn(pageInsetX(density === 'compact'), 'pt-3')}><PageHeadBody notes={notes} extension={renderExtension && <div ref={pageExtension.adopt} />} /></div>)}
    {renderExtension && pageExtension.host && createPortal(
      <WorkspacePageFilterSummaryContext.Provider value={contextLineReady ? publishSummary : null}>
        <PageFilterExpandedContext.Provider value={extensionSurface === 'head' || extensionSurface === 'line' || isInlineEditor(pageExtension.state)}>
          <TransientOverlayScope active={pageExtension.overlayActive}>
            <div ref={watchExtensionContent} className="contents" onFocusCapture={pageExtension.recordInteraction} onPointerDownCapture={pageExtension.recordInteraction}>{contextExtension}</div>
          </TransientOverlayScope>
        </PageFilterExpandedContext.Provider>
      </WorkspacePageFilterSummaryContext.Provider>,
      pageExtension.host, extensionKey,
    )}
    {!gate && conditionLayer}
    <div data-platform-page-content tabIndex={-1} data-body-inset={bodyInset === 'none' ? 'none' : undefined} className={cn(conditionLayer && 'isolate', layout === 'fill' ? 'flex flex-1 flex-col' : 'flex-1', fixedFill && bounding > 0 && 'min-h-0', bodyInset === 'none' ? undefined : [pageInsetX(density === 'compact'), density === 'compact' ? 'pb-4 pt-3' : 'pb-9 pt-7'])}>{gate
      ? bodyInset === 'none' ? <div className={cn(pageInsetX(density === 'compact'), density === 'compact' ? 'pb-4 pt-3' : 'pb-9 pt-7')}>{gate}</div> : gate
      : wrapBody ? wrapBody(content) : content}</div>
    </div>
    </PageHeldStatusContext.Provider>
  </div><PageArrivalFocus onArrival={handleArrival} /></ReturnRowShown.Provider></PageBoundContext.Provider></PageFlowContext.Provider></QueryBarStatusContext.Provider></QueryBarExtensionContext.Provider></PageDensityProvider></WorkspaceQueryBarContext.Provider></PageLineHeadContext.Provider></PlatformPageHeadInLine.Provider></PlatformPageHeadReady.Provider>;
}

/** h1 `min-w-28`, the same 7rem the left group's minimum counts. */
const TITLE_FLOOR_REM = 7;
/** `min-w-12`, the title's floor on a head beside another screen once everything else has yielded. */
const TIGHT_TITLE_FLOOR_REM = 3;
const isTight = (yielded: HeaderYield) => yielded.stages?.some(({ stage }) => stage === 'tight') ?? false;

function measureStageChrome(band: HTMLElement, trust: HTMLElement | null) {
  const left = band.firstElementChild;
  const right = band.lastElementChild;
  if (!left || !right) throw new TypeError('PlatformPage header band requires left and right groups');
  // The left minimum includes the resolved title floor, lead reserve and breadcrumb gap.
  const leftMinimum = parseFloat(getComputedStyle(left).minWidth) || 0;
  // The Trust slot can shrink around the button. Include each box up to the right group,
  // since display: contents ancestors have no width of their own.
  let trustSlotWidth = 0;
  for (let box = right.contains(trust) ? trust : null; box && box !== right; box = box.parentElement) {
    trustSlotWidth = Math.max(trustSlotWidth, box.getBoundingClientRect().width);
  }
  return leftMinimum + right.getBoundingClientRect().width - trustSlotWidth;
}

function fitBreadcrumb(crumbs: HTMLElement, title: HTMLHeadingElement, titleTextWidth: number) {
  const labels = Array.from(crumbs.querySelectorAll<HTMLElement>('[data-breadcrumb-label]'), label => {
    // A clipped label needs room for a glyph and its ellipsis, including full-width glyphs.
    const client = label.clientWidth;
    const fits = client > 0 && (client >= label.scrollWidth || client >= 2 * parseFloat(getComputedStyle(label).fontSize));
    const separator = label.nextElementSibling;
    // A custom crumb owns a wrapper containing its label and chevron.
    const wrapper = label.parentElement;
    const boxes = wrapper && wrapper !== crumbs ? [wrapper] :
      [label, ...(separator instanceof SVGElement ? [separator] : [])];
    return { label, boxes, fits, width: label.getBoundingClientRect().width };
  });
  const readable = labels.some(({ fits }) => fits) && crumbs.scrollWidth <= crumbs.clientWidth;
  if (readable && labels.every(({ fits }) => fits)) return () => {};

  const originalWidth = crumbs.getBoundingClientRect().width;
  const originalTitleWidth = title.getBoundingClientRect().width;
  let releasedWidth: number;
  if (readable) {
    // Keep the visible crumbs at their original widths, including any ellipsis.
    for (const { label, boxes, fits, width } of labels) {
      if (fits) label.style.inlineSize = `${width}px`;
      else for (const box of boxes) box.style.display = 'none';
    }
    crumbs.style.flex = 'none';
    releasedWidth = originalWidth - crumbs.getBoundingClientRect().width;
  } else {
    // Keep the hidden navigation measurable while taking it and its flex gap out of the row.
    const row = title.parentElement;
    const gap = row ? parseFloat(getComputedStyle(row).columnGap) || 0 : 0;
    crumbs.style.visibility = 'hidden';
    crumbs.style.position = 'absolute';
    crumbs.style.insetInlineStart = '0';
    crumbs.style.inlineSize = `${originalWidth}px`;
    releasedWidth = originalWidth + gap;
  }
  if (releasedWidth > 0 && titleTextWidth > originalTitleWidth) {
    const width = Math.min(titleTextWidth, originalTitleWidth + releasedWidth);
    title.style.flex = `0 0 ${width}px`;
    title.style.maxWidth = `${width}px`;
  }
  return () => {
    title.style.flex = '';
    title.style.maxWidth = '';
    crumbs.style.flex = '';
    crumbs.style.visibility = '';
    crumbs.style.position = '';
    crumbs.style.insetInlineStart = '';
    crumbs.style.inlineSize = '';
    for (const { label, boxes } of labels) {
      label.style.inlineSize = '';
      for (const box of boxes) box.style.display = '';
    }
  };
}

/** Lowers the title floor to the title's own text width when that is shorter (#4036), for the h1 and the group holding it. */
function fitTitleFloor(heading: HTMLHeadingElement, floorRem: number) {
  const range = document.createRange();
  range.selectNodeContents(heading);
  // A range reports the full text even while `truncate` clips it; 0 = no layout to measure (jsdom).
  const text = Math.ceil(range.getBoundingClientRect?.().width ?? 0);
  const floor = floorRem * (parseFloat(getComputedStyle(document.documentElement).fontSize) || 16);
  const unused = text > 0 ? Math.max(0, floor - text) : 0;
  heading.style.minWidth = unused ? `${floor - unused}px` : '';
  const group = heading.parentElement;
  if (group) group.style.minWidth = unused ? `calc(var(--header-left-min) - ${unused}px)` : '';
  return text;
}

/** The screen standing in for a page whose Scope is not usable: one branch per `scope.status` (everything but `valid`; `forbidden` is the default branch and carries the request entry, place (c)). */
function ScopeGate({ root, selectorAvailable }: { root: React.RefObject<HTMLDivElement | null>; selectorAvailable: boolean }) {
  const { scope, retryScope, setGlobal, lastScope, scopeSelector, registry, resolveLink, sidebarSpace } = useHostPlatformSelector(({ scope, retryScope, setGlobal, lastScope, scopeSelector, registry, resolveLink, sidebarSpace }) => ({ scope, retryScope, setGlobal, lastScope, scopeSelector, registry, resolveLink, sidebarSpace }), 'shallow');
  const accessRequest = useScopeAccessRequest();
  const { t, lang } = useI18n();
  switch (scope.status) {
    case 'validating':
      return <StateMessage icon={<Loader2 className="size-4 animate-spin" aria-hidden />} title={t('scopeValidating')} />;
    case 'none':
      return <StateMessage icon={<MapPinOff className="size-4" aria-hidden />} title={t('selectScope')} body={t('selectScopeBody')}
        action={(lastScope || selectorAvailable) && <>
          {lastScope && <Button size="sm" onClick={() => { focusPageFallback(root.current); setGlobal({ scopeId: lastScope }); }}>{t('applySuggested')}: {lastScope}</Button>}
          {selectorAvailable && <Button size="sm" variant={lastScope ? 'secondary' : 'default'} aria-haspopup="menu" onClick={() => scopeSelector.open()}>{t('scopeNone')}</Button>}
        </>} />;
    case 'error':
      return <StateMessage tone="danger" icon={<ServerCrash className="size-4" aria-hidden />} title={t('scopeErrorTitle')}
        body={t('scopeErrorBody')}
        action={<Button size="sm" variant="secondary" onClick={() => { focusPageFallback(root.current); retryScope(); }}><RotateCw className="size-3.5" />{t('retry')}</Button>} />;
    case 'unknown_scope':
      return <StateMessage icon={<MapPinOff className="size-4" aria-hidden />} title={t('scopeUnknownTitle')} body={t('scopeUnknownBody')} />;
    case 'forbidden':
    case 'valid':
    default: {
      let homeLink: string | null = null;
      for (const id of [registry.platformHome?.id, sidebarSpace?.homeMenuId]) {
        if (id === undefined || registry.menuById(id).requiresScope) continue;
        const link = resolveLink(id, { global: { scopeId: null } });
        if (link.allowed) {
          homeLink = link.href;
          break;
        }
      }
      const homeHref = homeLink;
      const exit = homeHref ? <Button asChild size="sm" variant="secondary"><PlatformLink href={homeHref}>{t('goToHome')}</PlatformLink></Button> : null;
      const category = t('stateForbidden');
      return accessRequest && scope.scopeId !== null
        ? <AccessRequestEntry slot={accessRequest} emphasis="primary" target={{ kind: 'site', site: scope.scopeId }}
          renderPendingAction={href => href === null ? null : <Button asChild size="sm" variant="secondary"><PlatformLink href={href}>{t('accessRequestViewMine')}</PlatformLink></Button>}>
          {(state, action) => {
            const unavailable = state.requestHref === null && !state.pending;
            let description: string | undefined;
            if (unavailable) description = t('scopeAccessDeniedBody');
            else if (!state.pending) description = accessRequestBody(t, state, true);
            const availableStatus = state.pending ? 'pending' : 'none';
            return <PermissionBlockedPanel layout="card" headingLevel={2} announceBody lang={lang} category={category}
              state={unavailable ? 'blocked_not_requestable' : 'request_access'}
              description={description} missing={state.missing}
              requestStatus={unavailable ? 'not-requestable' : availableStatus}
              requestAction={unavailable ? null : action} exitAction={exit} />;
          }}
        </AccessRequestEntry>
        : <PermissionBlockedPanel layout="card" headingLevel={2} announceBody lang={lang} category={category} state="blocked_not_requestable"
          description={t('scopeAccessDeniedBody')} requestStatus="not-requestable" exitAction={exit} />;
    }
  }
}

/** The return row uses only an accepted origin (ADR-0081 UX-10). */
function ReturnRow({ navigation: { origin, displayTrail, onNavigate } }: { navigation: ReturnType<typeof useReturnNavigation> }) {
  const { t, tx } = useI18n();
  const compact = useCompactPageDensity();
  const label = origin.recorded ? t('returnRowBack', { menu: tx(origin.menuLabel) }) : t('returnRowPrevious');
  return <div data-return-row className={cn('flex min-h-8 shrink-0 flex-wrap items-center gap-x-3 border-b border-border-subtle py-1 text-xs break-keep', pageInsetX(compact))}>
    <PlatformLink via="return" href={origin.href} onNavigate={onNavigate} className="font-medium text-accent-primary hover:underline [overflow-wrap:anywhere]">{label}{displayTrail && ` (${displayTrail})`}</PlatformLink>
    {origin.recorded && origin.spaceLabel !== null && !origin.sameSpace && <span className="text-text-muted">{t('returnRowFrom', { system: tx(origin.spaceLabel) })}</span>}
  </div>;
}

/** panel-card: hairline border, shared radius and one top-level shadow. */
export { Panel } from './Panel';

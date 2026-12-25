import { createContext, Fragment, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject, type ReactNode } from 'react';
import { useI18n, useMessages } from '@ap/kernel';
import { useHostPlatformOptional } from '@ap/kernel/host';
import { cn, TransientOverlayScope, useSurfacePaused } from '@ap/ui';
import { createPortal } from 'react-dom';
import { PageHeldStatusContext } from '../archetypes/pageHeldStatus';
import { HeldScrollContext, ScrollOwner } from '../heldScroll';
import { COMPONENTS_MESSAGES } from '../messages';
import { LoadingSkeletonLines } from '../state/LoadingSkeletonLines';
import { WorkspacePanelVisibleContext } from '../workspace/panelContext';
import { HeldRegionGeometry } from './HeldRegionGeometry';
import { followScrollOffset, isScrollable, scrollContainerOf, useHeldStandInPosition, useVisibleAreaHeight, type FollowEnd } from '../visibleArea';

/** Menus declare content; the SDK owns its width-dependent placement. */
export interface DetailDrawerRegions {
  body: ReactNode;
  properties?: ReactNode;
  activity?: ReactNode;
  /**
   * Narrow-width section navigation. The drawer places it above the scroll root, hides it at the
   * two-column width, and passes the scroll root that holds every region's anchors.
   */
  navigation?: (scrollRoot: RefObject<HTMLElement | null>) => ReactNode;
  /**
   * True while the detail is being read (again) and the declared regions stand in for it, such as a loading state. The drawer shows the
   * stand-in and keeps the regions it last drew outside a reading pass mounted behind it, hidden and inert: their local state, typed input
   * and writes in flight survive, and `useDetailReading()` is true inside them. They are the elements of that last render: their
   * components keep their own state and context but get no new props until the pass ends. When this turns false the regions declared
   * then take their place, so a refusal, failure or not-found declared at that point replaces them and nothing of the earlier answer
   * stays. The reader's scroll offsets from before (the body and activity scroll, and the properties column's own scroll at two columns)
   * are put back, clamped to the room the new content has. Before a first answer there is nothing to keep, and the stand-in shows alone.
   * Omitted or false: the declared regions replace the drawn ones and scroll behaves as before.
   */
  reading?: boolean;
}

const DetailReadingContext = createContext(false);
// Null outside the opt-in page form. Legacy reading never conceals a drawer rendered in its regions.
const PageHoldContext = createContext(false);

export function usePageHold(): boolean {
  return useContext(PageHoldContext);
}

/**
 * True while the page or drawer keeps the regions around the caller behind a `reading` pass: mounted, but hidden and inert, so the browser
 * has moved focus out of them. Content whose own state learned an answer meanwhile (a write it owns) and that would move focus does it when
 * this turns false. False outside detail regions and outside a pass.
 */
export function useDetailReading(): boolean {
  const legacyReading = useContext(DetailReadingContext);
  return usePageHold() || legacyReading;
}

/**
 * The regions to keep behind a reading pass: those last drawn outside one, while a pass runs; `null` outside a pass and in a pass that
 * started before any answer. State rather than a ref, because the render that starts the pass reads it.
 */
function useHeldRegions<R extends Pick<DetailDrawerRegions, 'reading'>>(regions: R): R | null {
  const reading = regions.reading === true;
  const [drawn, setDrawn] = useState<R | null>(reading ? null : regions);
  if (!reading && drawn !== regions) setDrawn(regions);
  return reading ? drawn : null;
}

/**
 * The page form flows in a page body: the page scrolls body and activity under its sticky head, and the properties column sticks below that
 * chrome. A page has no scroll root of its own to hand a section navigation, so it takes no `navigation`. `reading` works as in the drawer,
 * with the page's scroll container as the body and activity scroll. The drawer form (`DrawerRegions`) stays internal: it needs the
 * `detail-panel` container and bounded height only `DetailDrawer` provides.
 */
type PageRegionsProps = { regions: Omit<DetailDrawerRegions, 'navigation'> & { navigation?: never } };

type PageSingleRegionProps = {
  regions?: never;
  /** During a read, show a stand-in and retain the last answer for this identity. */
  reading?: boolean;
  /** Drop the earlier answer and its geometry, and render children as a fresh outcome. Takes precedence over reading. */
  terminal?: boolean;
  /** Visual stand-in for the read. */
  standIn?: ReactNode;
  /** Whether to provide the accessible loading status. Defaults to true. */
  announce?: boolean;
  /** Change with the subject to discard its rendered output and geometry immediately. */
  identity?: string | number;
  className?: string;
  children: ReactNode;
};

export type DetailRegionsProps = (PageRegionsProps & {
  reading?: never;
  terminal?: never;
  standIn?: never;
  announce?: never;
  identity?: never;
  className?: never;
  children?: never;
}) | PageSingleRegionProps;

export function DetailRegions(props: DetailRegionsProps) {
  return props.regions === undefined ? <PageSingleRegion {...props} /> : <PageRegions regions={props.regions} />;
}

function PageSingleRegion({ reading = false, terminal = false, standIn, announce = true, identity, className, children }: PageSingleRegionProps) {
  const root = useRef<HTMLDivElement>(null);
  const answerKey = identity === undefined ? undefined : `${typeof identity}:${identity}`;
  return <div ref={root} data-detail-region-root className={className}>
    {terminal ? children : <PageRegionAnswer key={answerKey} root={root} identity={identity} reading={reading} standIn={standIn} announce={announce}>{children}</PageRegionAnswer>}
  </div>;
}

function PageRegionAnswer({ root, identity, reading, standIn, announce, children }: {
  root: RefObject<HTMLDivElement | null>;
  identity: string | number | undefined;
  reading: boolean;
  standIn: ReactNode;
  announce: boolean;
  children: ReactNode;
}) {
  const covered = usePageHold();
  const parent = useContext(HeldScrollContext);
  const owner = useMemo(() => new ScrollOwner(root, parent, 'region', identity), [root, parent, identity]);
  useEffect(() => { owner.connect(); }, [owner]);
  const statusHost = useContext(PageHeldStatusContext);
  const dockVisible = useContext(WorkspacePanelVisibleContext);
  const paused = useSurfacePaused();
  const { t } = useI18n();
  const platform = useHostPlatformOptional();
  const m = useMessages(COMPONENTS_MESSAGES);
  const parts = useLoadingParts();
  const [answer, setAnswer] = useState<ReactNode>(reading ? null : children);
  if (!reading && answer !== children) setAnswer(children);
  const holding = reading && declared(answer);
  useDetailPartLoading(holding && !covered);
  const placeholder = useRef<HTMLDivElement>(null);
  useHeldStandInPosition(placeholder, holding && !covered && !paused && dockVisible);
  const [destination, setDestination] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const unavailable = '[inert], [hidden], [aria-hidden="true"]';
    // The stand-in ref is attached before this layout effect, even when the surrounding region is new.
    const boundary = placeholder.current?.closest(unavailable);
    const pageCovered = boundary?.matches('[data-platform-page-body][inert]');
    setDestination(pageCovered && statusHost && !statusHost.closest(unavailable) ? statusHost : null);
  }, [statusHost, reading, covered, paused, dockVisible]);
  const status = announce && reading && !covered && !paused && dockVisible && <span role="status" className="sr-only">{t('loading')}</span>;
  const relocate = destination !== null && statusHost === destination;

  return <>
    <HeldRegionGeometry owner={owner} holding={holding} paused={paused} preserveBlockSize
      waitWhile={() => parts.size > 0} onGaveUp={() => platform?.toast(m('detailPlaceNotRestored'))} />
    {reading && <div ref={placeholder} data-detail-reading-stand-in className={holding ? 'sticky top-[var(--held-stand-in-top,var(--page-sticky-offset,0px))]' : undefined}>
      {relocate ? createPortal(status, destination) : status}
      <div aria-hidden="true" inert data-detail-default-stand-in={standIn == null ? '' : undefined} className={standIn == null ? 'space-y-2 brightness-(--stand-in-brightness)' : undefined}>
        {standIn ?? <LoadingSkeletonLines rows={3} appearance="panel" />}
      </div>
    </div>}
    {(holding || !reading) && <DetailPartsContext.Provider value={parts}>
      <HeldScrollContext.Provider value={owner}>
        <PageHoldContext.Provider value={covered || holding}>
          <TransientOverlayScope active={!holding} keepModals>
            <div data-detail-held-body hidden={holding || undefined} inert={holding || undefined}>{holding ? answer : children}</div>
          </TransientOverlayScope>
        </PageHoldContext.Provider>
      </HeldScrollContext.Provider>
    </DetailPartsContext.Provider>}
  </>;
}

type RegionClasses = { grid: string; body: string; properties: string; activity: string };

const TWO_COLUMNS = '@[60rem]/detail-panel:grid-cols-[minmax(0,1fr)_18rem] @[60rem]/detail-panel:grid-rows-[auto_1fr]';

// Literal strings per form: Tailwind reads classes from source, so the container-query variants cannot be composed.
const REGION_CLASSES = {
  drawer: {
    grid: 'grid min-h-full grid-cols-1 content-start',
    body: 'min-w-0 px-5 py-3 @[60rem]/detail-panel:col-start-1 @[60rem]/detail-panel:row-start-1',
    properties: 'min-h-0 min-w-0 px-5 py-3 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring focus-visible:ring-offset-0 @[60rem]/detail-panel:sticky @[60rem]/detail-panel:top-0 @[60rem]/detail-panel:col-start-2 @[60rem]/detail-panel:row-start-1 @[60rem]/detail-panel:row-span-2 @[60rem]/detail-panel:max-h-[100cqh] @[60rem]/detail-panel:self-start scrollbar-panel @[60rem]/detail-panel:overflow-y-auto @[60rem]/detail-panel:overscroll-contain',
    activity: 'min-w-0 px-5 py-3 @[60rem]/detail-panel:col-start-1 @[60rem]/detail-panel:row-start-2',
  },
  // The page body already carries the page inset, so the regions add only the gap between them.
  page: {
    grid: 'grid grid-cols-1 content-start gap-6',
    body: 'min-w-0 @[60rem]/detail-panel:col-start-1 @[60rem]/detail-panel:row-start-1',
    properties: 'min-h-0 min-w-0 rounded-sm focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-offset-2 focus-visible:ring-offset-surface-canvas @[60rem]/detail-panel:sticky @[60rem]/detail-panel:top-[var(--page-sticky-offset,0px)] @[60rem]/detail-panel:col-start-2 @[60rem]/detail-panel:row-start-1 @[60rem]/detail-panel:row-span-2 @[60rem]/detail-panel:max-h-[var(--detail-properties-height)] @[60rem]/detail-panel:self-start scrollbar-panel @[60rem]/detail-panel:overflow-y-auto @[60rem]/detail-panel:overscroll-contain',
    activity: 'min-w-0 @[60rem]/detail-panel:col-start-1 @[60rem]/detail-panel:row-start-2',
  },
} as const satisfies Record<'drawer' | 'page', RegionClasses>;

const declared = (node: ReactNode) => node !== undefined && node !== null && node !== false;

/**
 * Body, properties and activity of one detail. DOM and keyboard order stay body → properties → activity at every width; from 60rem of the
 * `detail-panel` container the properties take an 18rem right track that sticks and scrolls on its own, without reparenting or a second copy.
 * The page scrolls the left track under its sticky head; the properties cap is what the user sees of the page's scroll container below that chrome.
 */
function PageRegions({ regions }: PageRegionsProps) {
  const root = useRef<HTMLDivElement>(null);
  const visible = useVisibleAreaHeight(root, declared(regions.properties));
  const parts = useLoadingParts();
  return <div ref={root} className="@container/detail-panel">
    <ReadingScrollKeeper regionsRoot={root} mainOf={scrollContainerOf} parts={parts} reading={regions.reading === true} />
    <DetailPartsContext.Provider value={parts}>
      <HeldRegions regions={regions} classes={REGION_CLASSES.page} propertiesHeight={visible} />
    </DetailPartsContext.Provider>
  </div>;
}

/** The drawer's main scroll is the root that holds its regions. */
const ownScroll = (regionsRoot: HTMLElement) => regionsRoot;

/**
 * The main scrollport carries the left track; the properties track sticks inside it and scrolls independently. Size containment supplies its
 * available block size in cqh without geometry observers.
 */
export function DrawerRegions({ regions, concealed = false }: { regions: DetailDrawerRegions; concealed?: boolean }) {
  const { t } = useI18n();
  const scrollRoot = useRef<HTMLDivElement | null>(null);
  const parts = useLoadingParts();
  // No token covers size containment or a 100cqh cap: properties use this scrollport's height, not the viewport's.
  return <>
    {regions.navigation && <DeclaredNavigation render={regions.navigation} scrollRoot={scrollRoot} concealed={concealed} />}
    <div hidden={concealed || undefined} inert={concealed || undefined} className="min-h-0 flex-1 [container-type:size]">
    <div ref={scrollRoot} role="region" aria-label={t('detailBodyActivity')} tabIndex={0} data-detail-main-scroll
      className="h-full scrollbar-panel overflow-auto focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring focus-visible:ring-offset-0">
      <ReadingScrollKeeper regionsRoot={scrollRoot} mainOf={ownScroll} parts={parts} reading={regions.reading === true} />
      <DetailPartsContext.Provider value={parts}>
        <HeldRegions regions={regions} classes={REGION_CLASSES.drawer} />
      </DetailPartsContext.Provider>
    </div>
    </div>
  </>;
}

type Area = 'main' | 'properties';
type Offsets = Record<Area, number>;
const AREAS: readonly Area[] = ['main', 'properties'];
/** How long a restore keeps following content that is still growing, such as a region that reads on its own after the detail. */
const FOLLOW_MS = 1000;

/**
 * What the keeper does with scroll. `tracking` records the reader's place; `holding` keeps it while the regions read, ignoring the scroll the
 * shrunk stand-in causes (the browser clamps it); `restoring` follows the place back in the areas named in `following` and records only the
 * others, so a clamped step of its own restore never becomes the place. It ends with `stop` (or when every area has ended on its own).
 */
type Phase = { kind: 'tracking' } | { kind: 'holding' } | { kind: 'restoring'; following: ReadonlyMap<Area, () => void>; stop: () => void };

type MainOf = (regionsRoot: HTMLElement) => HTMLElement | null;
const propertiesOf = (regionsRoot: HTMLElement) => regionsRoot.querySelector<HTMLElement>(':scope > [data-detail-regions] > [data-detail-region="properties"]');
const areaOf = (regionsRoot: HTMLElement, area: Area, mainOf: MainOf) => (area === 'main' ? mainOf(regionsRoot) : propertiesOf(regionsRoot));
/** The element with focus inside `area`'s own scroll (not inside a properties column that scrolls on its own within the main scroll). */
function focusedIn(area: Area, element: HTMLElement, regionsRoot: HTMLElement): HTMLElement | null {
  const active = element.ownerDocument.activeElement;
  if (!(active instanceof HTMLElement) || active === element || !element.contains(active)) return null;
  const properties = propertiesOf(regionsRoot);
  const inOwnProperties = !!properties && properties.contains(active) && isScrollable(properties);
  return (area === 'properties') === inOwnProperties ? active : null;
}

/** The parts of the regions that read on their own and are still loading (`useDetailPartLoading`). */
type LoadingParts = Set<symbol>;
/**
 * The registry of the nearest detail regions. `DetailDrawer` resets it to `null` at its portal entry: a drawer rendered inside another detail
 * reads and scrolls on its own surface, so its loading parts must not hold the outer detail's restore (only its own regions provide one).
 */
export const DetailPartsContext = createContext<LoadingParts | null>(null);

/**
 * A part of the detail regions that reads on its own after the detail (an activity stream, a list that pages in) reports while it loads.
 * After a `reading` pass the reader's place lands only once the content has arrived, so the drawer or page keeps following that place,
 * without spending its time bound, until every such part has answered or 30 s have passed on the clock since the restore started. If the
 * 30 s ran out and the 1 s follow after them then ran out too with the place still out of reach, the shell's status notice says once that
 * it could not be restored; not when the reader took over the scroll in between. Outside detail regions it
 * does nothing; inside a `DetailDrawer` opened within another detail it reports to that drawer's regions only. `ActivityStream` reports
 * its own loading. A consumer reports every read whose answer can change the height above the reader's place (a name or label that
 * adds a line), not only the long ones: a read that answers after the others, once the follow has ended, moves the place.
 */
export function useDetailPartLoading(loading: boolean): void {
  const parts = useContext(DetailPartsContext);
  useLayoutEffect(() => {
    if (!loading || !parts) return;
    const part = Symbol('detail part');
    parts.add(part);
    return () => { parts.delete(part); };
  }, [loading, parts]);
}

/** The registry of loading parts one form of the regions provides to its content and its keeper. */
function useLoadingParts(): LoadingParts {
  const [parts] = useState<LoadingParts>(() => new Set());
  return parts;
}

/**
 * Keeps the reader's place through a `reading` pass of the detail regions (both forms). Rendered before the grids, so its layout
 * effect puts the place back before the content's own layout effects run: a control the content focuses on arrival then scrolls from the
 * restored place. Offsets are recorded from scroll events, because by the time the stand-in has committed the browser has already clamped them.
 *
 * Each area (the main scroll; the properties column when it scrolls on its own) is written at once, clamped by the browser to the room the
 * new content has, and written again each frame while content is still growing: while a part still loads (`useDetailPartLoading`), then
 * for up to `FOLLOW_MS`. An area stops following on user input in it. Focus that the content moves itself (a control that returns focus
 * after its own write) does not stop it: that is the content answering, not the reader moving away, and the place returns the reader to
 * where the control was. But a place that, as the browser lands it (clamped to the room there is), hides the focused element of that area
 * entirely gives way: the area goes to the nearest offset that shows it and stops there. While the focus shows, the follow goes on. At two columns a focus in the properties column is kept in view there, and the main scroll goes on.
 */
function ReadingScrollKeeper(props: ReadingScrollProps) {
  const parent = useContext(HeldScrollContext);
  return parent ? <ComposedReadingScrollKeeper {...props} parent={parent} /> : <LegacyReadingScrollKeeper {...props} />;
}

function ComposedReadingScrollKeeper({ regionsRoot, mainOf, parts, reading, parent }: ReadingScrollProps & { parent: ScrollOwner }) {
  const owner = useMemo(() => new ScrollOwner(regionsRoot, parent, 'region'), [regionsRoot, parent]);
  const platform = useHostPlatformOptional();
  const m = useMessages(COMPONENTS_MESSAGES);
  useEffect(() => { owner.connect(); }, [owner]);
  return <HeldRegionGeometry owner={owner} holding={reading}
    areas={root => AREAS.map(area => areaOf(root, area, mainOf))}
    focusWithin={(element, root) => focusedIn(element === propertiesOf(root) ? 'properties' : 'main', element, root)}
    waitWhile={() => parts.size > 0} onGaveUp={() => platform?.toast(m('detailPlaceNotRestored'))} />;
}

type ReadingScrollProps = {
  /** The element whose grids hold the regions: the drawer's scroll root, or the page form's container. */
  regionsRoot: RefObject<HTMLElement | null>;
  /** The body and activity scroll: the drawer's own scroll root, or the page's scroll container (`null` when only the window scrolls). */
  mainOf: MainOf;
  parts: LoadingParts;
  reading: boolean;
};

function LegacyReadingScrollKeeper({ regionsRoot, mainOf, parts, reading }: ReadingScrollProps) {
  const place = useRef<Offsets>({ main: 0, properties: 0 });
  const phase = useRef<Phase>({ kind: 'tracking' });
  const platform = useHostPlatformOptional();
  const m = useMessages(COMPONENTS_MESSAGES);
  // The shell's status notice, read when a restore gives up (the effect keeps no stale copy of it).
  const notice = useRef<() => void>(() => undefined);
  useLayoutEffect(() => { notice.current = () => platform?.toast(m('detailPlaceNotRestored')); });
  useEffect(() => {
    // A passive effect: on mount the regions root's ref is attached only after this component's layout effects.
    const root = regionsRoot.current;
    if (!root) return;
    // The main scroll holds the regions, so its capture phase also sees the properties column's own scroll.
    const scroller = mainOf(root) ?? root;
    const record = () => {
      const current = phase.current;
      if (current.kind === 'holding') return;
      const next = { ...place.current };
      for (const area of AREAS) if (current.kind !== 'restoring' || !current.following.has(area)) next[area] = areaOf(root, area, mainOf)?.scrollTop ?? 0;
      place.current = next;
    };
    // Scroll does not bubble: listen in the capture phase.
    scroller.addEventListener('scroll', record, { capture: true, passive: true });
    return () => {
      scroller.removeEventListener('scroll', record, { capture: true });
      if (phase.current.kind === 'restoring') phase.current.stop();
    };
  }, [regionsRoot, mainOf]);
  useLayoutEffect(() => {
    const current = phase.current;
    if (reading) {
      if (current.kind === 'restoring') current.stop();
      phase.current = { kind: 'holding' };
      return;
    }
    const root = regionsRoot.current;
    if (current.kind !== 'holding' || !root) return;
    const targets = new Map<Area, { element: HTMLElement; offset: number }>();
    for (const area of AREAS) {
      const element = areaOf(root, area, mainOf);
      const offset = place.current[area];
      if (element && offset > 0) targets.set(area, { element, offset });
    }
    const following = new Map<Area, () => void>();
    const end = (area: Area) => {
      if (!following.delete(area)) return;
      // The place is the area as left: a later reading pass returns there, not to the target it may never have reached.
      place.current = { ...place.current, [area]: targets.get(area)?.element.scrollTop ?? 0 };
      if (following.size === 0) stop();
    };
    const stop = () => {
      for (const stopArea of following.values()) stopArea();
      following.clear();
      if (phase.current.kind === 'restoring' && phase.current.stop === stop) phase.current = { kind: 'tracking' };
    };
    phase.current = { kind: 'restoring', following, stop };
    const arriving = () => parts.size > 0;
    // Said once per restore: the wait for arriving content ran out and an area is still short of the reader's place.
    let gaveUp = false;
    const ended = (area: Area, { reason, waitedOut }: FollowEnd) => {
      end(area);
      // Only when the wait and then the 1 s budget both ran out by themselves: not on the reader's own input or a detached area.
      if (waitedOut && reason === 'expired' && !gaveUp) {
        gaveUp = true;
        notice.current();
      }
    };
    for (const [area, { element, offset }] of targets) {
      following.set(area, followScrollOffset(element, offset, {
        until: { ms: FOLLOW_MS }, waitWhile: arriving, keepInView: () => focusedIn(area, element, root), onEnd: result => ended(area, result),
      }));
    }
    if (following.size === 0) stop();
  }, [reading, regionsRoot, mainOf, parts]);
  return null;
}

/**
 * The declared regions, or during a reading pass the declared stand-in in front of the regions drawn before it, kept mounted (see
 * `DetailDrawerRegions.reading`). The kept grid holds one place in both states, so it never remounts. Transient overlays it opened
 * (popovers, menus) close when the pass starts, as for a hidden surface; their owners' other state stays.
 */
function HeldRegions({ regions, classes, propertiesHeight }: { regions: Omit<DetailDrawerRegions, 'navigation'>; classes: RegionClasses; propertiesHeight?: number | null }) {
  const held = useHeldRegions(regions);
  return <>
    {held && <RegionGrid regions={regions} classes={classes} propertiesHeight={propertiesHeight} />}
    <DetailReadingContext.Provider value={held !== null}>
      {/* Popovers and menus the kept regions opened are portaled outside the hidden grid: the pass closes them (SDK overlay policy). */}
      <TransientOverlayScope active={held === null}>
        <RegionGrid regions={held ?? regions} classes={classes} propertiesHeight={propertiesHeight} held={held !== null} />
      </TransientOverlayScope>
    </DetailReadingContext.Provider>
  </>;
}

/**
 * `propertiesHeight`: the page form's measured cap for the sticky properties column; the drawer caps it in CSS (100cqh). `held`: regions
 * kept behind a reading pass: out of sight, the accessibility tree and the tab order. `hidden` also drops their room, so the scroll room is
 * the stand-in's.
 */
function RegionGrid({ regions, classes, propertiesHeight = null, held = false }: { regions: Omit<DetailDrawerRegions, 'navigation'>; classes: RegionClasses; propertiesHeight?: number | null; held?: boolean }) {
  const { t } = useI18n();
  const hasProperties = declared(regions.properties);
  return <div data-detail-regions hidden={held || undefined} inert={held || undefined} className={cn(classes.grid, hasProperties && TWO_COLUMNS)}>
    <section aria-label={t('detailBody')} data-detail-region="body" className={classes.body}>{regions.body}</section>
    {hasProperties && <section role="region" aria-label={t('detailProperties')} tabIndex={0} data-detail-region="properties"
      style={propertiesHeight === null ? undefined : { '--detail-properties-height': `${propertiesHeight}px` } as CSSProperties}
      className={classes.properties}>{regions.properties}</section>}
    {declared(regions.activity) && <section aria-label={t('detailActivity')} data-detail-region="activity" className={classes.activity}>{regions.activity}</section>}
  </div>;
}

function DeclaredNavigation({ render, scrollRoot, concealed }: { render: NonNullable<DetailDrawerRegions['navigation']>; scrollRoot: RefObject<HTMLElement | null>; concealed: boolean }) {
  const wrapper = useRef<HTMLDivElement>(null);
  const [generation, setGeneration] = useState(0);
  // CSS hides this at two columns, but a menu it opened lives in a portal. Remounting closes it.
  useEffect(() => {
    const element = wrapper.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    let shown = true;
    const observer = new ResizeObserver(entries => {
      if (element.hidden) return;
      const nowShown = (entries[0]?.contentRect.width ?? 0) > 0;
      if (shown && !nowShown) setGeneration(value => value + 1);
      shown = nowShown;
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return <div ref={wrapper} data-detail-navigation hidden={concealed || undefined} inert={concealed || undefined} className="@[60rem]/detail-panel:hidden"><Fragment key={generation}>{render(scrollRoot)}</Fragment></div>;
}

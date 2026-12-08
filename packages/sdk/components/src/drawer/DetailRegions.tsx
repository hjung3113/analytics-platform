import { Fragment, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject, type ReactNode } from 'react';
import { useI18n } from '@ap/kernel';
import { cn } from '@ap/ui';
import { restoreScrollOffset, useVisibleAreaHeight } from '../visibleArea';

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
   * True while the declared regions stand in for a detail that is being read (again): a loading state in place of the content. The drawer
   * keeps the reader's scroll offsets from before (the body and activity scroll, and the properties column's own scroll at two columns) and
   * puts them back, clamped to the room the new content has, when this turns false. Omitted or false: scroll behaves as before.
   */
  reading?: boolean;
}

/**
 * The page form flows in a page body: the page scrolls body and activity under its sticky head, and the properties column sticks below that
 * chrome. A page has no scroll root of its own to hand a section navigation, so it takes no `navigation`. The drawer form (`DrawerRegions`)
 * stays internal: it needs the `detail-panel` container and bounded height only `DetailDrawer` provides.
 */
type DetailRegionsProps = { regions: Omit<DetailDrawerRegions, 'navigation' | 'reading'> & { navigation?: never; reading?: never } };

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
export function DetailRegions({ regions }: DetailRegionsProps) {
  const root = useRef<HTMLDivElement>(null);
  const visible = useVisibleAreaHeight(root, declared(regions.properties));
  return <div ref={root} className="@container/detail-panel">
    <RegionGrid regions={regions} classes={REGION_CLASSES.page} propertiesHeight={visible} />
  </div>;
}

/**
 * The main scrollport carries the left track; the properties track sticks inside it and scrolls independently. Size containment supplies its
 * available block size in cqh without geometry observers.
 */
export function DrawerRegions({ regions }: { regions: DetailDrawerRegions }) {
  const { t } = useI18n();
  const scrollRoot = useRef<HTMLDivElement | null>(null);
  // No token covers size containment or a 100cqh cap: properties use this scrollport's height, not the viewport's.
  return <>
    {regions.navigation && <DeclaredNavigation render={regions.navigation} scrollRoot={scrollRoot} />}
    <div className="min-h-0 flex-1 [container-type:size]">
    <div ref={scrollRoot} role="region" aria-label={t('detailBodyActivity')} tabIndex={0} data-detail-main-scroll
      className="h-full scrollbar-panel overflow-auto focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring focus-visible:ring-offset-0">
      <ReadingScrollKeeper scrollRoot={scrollRoot} reading={regions.reading === true} />
      <RegionGrid regions={regions} classes={REGION_CLASSES.drawer} />
    </div>
    </div>
  </>;
}

type Offsets = { main: number; properties: number };
/**
 * What the keeper does with scroll. `tracking` records the reader's place; `holding` keeps it while the regions read, ignoring the scroll the
 * shrunk stand-in causes (the browser clamps it); `restoring` has put the place back and may still retry while the new content grows, until
 * `stop` (a focus inside, the next reading pass or unmount). It records like `tracking`.
 */
type Phase = { kind: 'tracking' } | { kind: 'holding' } | { kind: 'restoring'; stop: () => void };

const propertiesScrollOf = (root: HTMLElement) => root.querySelector<HTMLElement>(':scope > [data-detail-regions] > [data-detail-region="properties"]');

/**
 * Keeps the reader's place through a `reading` pass of the drawer regions. Rendered before the grid inside the scroll root, so its layout
 * effect puts the place back before the content's own layout effects run: a control the content focuses on arrival then scrolls from the
 * restored place, and that focus ends the retries (the content has chosen what to show). Offsets are recorded from scroll events, because by
 * the time the stand-in has committed the browser has already clamped them.
 */
function ReadingScrollKeeper({ scrollRoot, reading }: { scrollRoot: RefObject<HTMLElement | null>; reading: boolean }) {
  const place = useRef<Offsets>({ main: 0, properties: 0 });
  const phase = useRef<Phase>({ kind: 'tracking' });
  useEffect(() => {
    // A passive effect: on mount the scroll root's ref is attached only after this component's layout effects.
    const root = scrollRoot.current;
    if (!root) return;
    const record = () => {
      if (phase.current.kind !== 'holding') place.current = { main: root.scrollTop, properties: propertiesScrollOf(root)?.scrollTop ?? 0 };
    };
    // Scroll does not bubble; the capture phase also sees the properties column's own scroll.
    root.addEventListener('scroll', record, { capture: true, passive: true });
    return () => {
      root.removeEventListener('scroll', record, { capture: true });
      if (phase.current.kind === 'restoring') phase.current.stop();
    };
  }, [scrollRoot]);
  useLayoutEffect(() => {
    const current = phase.current;
    if (reading) {
      if (current.kind === 'restoring') current.stop();
      phase.current = { kind: 'holding' };
      return;
    }
    const root = scrollRoot.current;
    if (current.kind !== 'holding' || !root) return;
    const { main, properties } = place.current;
    const propertiesScroll = propertiesScrollOf(root);
    const cancels = [
      main > 0 ? restoreScrollOffset(root, main) : null,
      propertiesScroll && properties > 0 ? restoreScrollOffset(propertiesScroll, properties) : null,
    ].filter(cancel => cancel !== null);
    const stop = () => {
      cancels.forEach(cancel => cancel());
      root.removeEventListener('focusin', stop);
      if (phase.current.kind === 'restoring') phase.current = { kind: 'tracking' };
    };
    phase.current = { kind: 'restoring', stop };
    root.addEventListener('focusin', stop);
  }, [reading, scrollRoot]);
  return null;
}

/** `propertiesHeight`: the page form's measured cap for the sticky properties column; the drawer caps it in CSS (100cqh). */
function RegionGrid({ regions, classes, propertiesHeight = null }: { regions: Omit<DetailDrawerRegions, 'navigation'>; classes: RegionClasses; propertiesHeight?: number | null }) {
  const { t } = useI18n();
  const hasProperties = declared(regions.properties);
  return <div data-detail-regions className={cn(classes.grid, hasProperties && TWO_COLUMNS)}>
    <section aria-label={t('detailBody')} data-detail-region="body" className={classes.body}>{regions.body}</section>
    {hasProperties && <section role="region" aria-label={t('detailProperties')} tabIndex={0} data-detail-region="properties"
      style={propertiesHeight === null ? undefined : { '--detail-properties-height': `${propertiesHeight}px` } as CSSProperties}
      className={classes.properties}>{regions.properties}</section>}
    {declared(regions.activity) && <section aria-label={t('detailActivity')} data-detail-region="activity" className={classes.activity}>{regions.activity}</section>}
  </div>;
}

function DeclaredNavigation({ render, scrollRoot }: { render: NonNullable<DetailDrawerRegions['navigation']>; scrollRoot: RefObject<HTMLElement | null> }) {
  const wrapper = useRef<HTMLDivElement>(null);
  const [generation, setGeneration] = useState(0);
  // CSS hides this at two columns, but a menu it opened lives in a portal. Remounting closes it.
  useEffect(() => {
    const element = wrapper.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    let shown = true;
    const observer = new ResizeObserver(entries => {
      const nowShown = (entries[0]?.contentRect.width ?? 0) > 0;
      if (shown && !nowShown) setGeneration(value => value + 1);
      shown = nowShown;
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return <div ref={wrapper} data-detail-navigation className="@[60rem]/detail-panel:hidden"><Fragment key={generation}>{render(scrollRoot)}</Fragment></div>;
}

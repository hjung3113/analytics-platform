import { detailFocusFallback, pageFallbackTarget } from '../state/pageFocus';
import { OutcomeBanners, OutcomeScope } from '../filters/OutcomeScope';
import { SearchX } from 'lucide-react';
import { Fragment, useContext, useEffect, useId, useInsertionEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject, type RefObject, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { buildQuery, shortId } from '@ap/contracts';
import { invalidValueSentence, PlatformLink, useI18n, useMessages } from '@ap/kernel';
import { RecoverButton } from '../state/RecoverButton';
import { buildShareLink, useHostPlatformSelectorOptional, useScreenPlace } from '@ap/kernel/host';
import { Button, useFocusHome, DetailPanelFullscreenContext, DetailPanelHeader, DetailPanelHeaderActions, DetailPanelReadingColumn, useDetailPanelEscape, Tabs, TabsContent, TabsList, TabsTrigger, TransientOverlayScope, useDetailPanelSlot, useSurfacePaused, cn, canTakeFocus, isFocusUnclaimed, listenForFocusClaim } from '@ap/ui';
import type { DetailPanelHeaderProps } from '@ap/ui';
import { COMPONENTS_MESSAGES } from '../messages';
import { DRAWER_MESSAGES } from './messages';
import { StateMessage } from '../state/StateMessage';
import { itemAt } from '../itemAt';
import { DetailPartsContext, DrawerRegions, usePageHold, type DetailDrawerRegions } from './DetailRegions';
import { HeldScrollContext, ScrollOwner } from '../heldScroll';
import { HeldRegionGeometry } from './HeldRegionGeometry';
import { LoadingSkeletonLines } from '../state/LoadingSkeletonLines';

export type { DetailDrawerRegions } from './DetailRegions';

export type DetailDrawerTab = { id: string; label: ReactNode } & (
  | { content: ReactNode; regions?: never }
  | { regions: DetailDrawerRegions; content?: never }
);

type DetailDrawerProps = {
  /** For consumers with a detail identity other than focus=: false preserves arrival focus; true claims a user-opened detail. Default follows Kernel navigation. */
  focusOnOpen?: boolean;
  /** Close this drawer when another registrant takes the detail slot. */
  closeOnSuperseded?: boolean;
  /** Focus return target. If the opener becomes unavailable, the drawer checks the ref again when it closes. */
  returnFocusRef?: RefObject<HTMLElement | null>;
  /** Restore a trigger that can move or remount. Return false to use the normal drawer fallback. */
  returnFocus?: () => boolean;
  /** A changed value brings this detail in front again while another drawer holds the slot (the user opened the same detail again); nothing while it is in front (#3662). */
  reveal?: unknown;
  /** Settled membership in the applied list. While unknown, omit it. False closes the drawer. */
  isInList?: boolean;
  /** The focusable list destination for automatic closure, separate from the manual opener. */
  listFocusRef?: RefObject<HTMLElement | null>;
  /** Optional list-driven close action. Manual close and Escape still use onClose. */
  onListLeave?: () => void;
  /**
   * Which target the drawer shows (a row id, a record key). When it changes while the drawer stays open, the tab content restarts:
   * scroll returns to the top, an uncontrolled tab returns to the first one and the tab content mounts afresh. The drawer itself
   * (header, expansion, focus claim, footer) is not remounted. Omit it and a changed target keeps scroll and tab as before.
   */
  identity?: string | number;
  /** Copy the applied page with these registered page keys replaced. An empty patch opts in without focus=; null hides copy. */
  copyPage?: Readonly<Record<string, string | null>> | null | undefined;
  fullPageHref?: string;
  titleLines?: DetailPanelHeaderProps['titleLines'];
  subtitle?: ReactNode; headerActions?: ReactNode; context?: ReactNode; footer?: ReactNode;
  onClose: () => void; tab?: string; onTabChange?: (tab: string) => void; onTabRecover?: () => void;
} & (
  | { missing?: false; id?: string; title?: ReactNode; tabs: DetailDrawerTab[] }
  | { missing: true; id: string; title?: never; tabs?: never }
);

function focusInitialClose(button: HTMLButtonElement) {
  // An automatically focused icon must not open a tooltip that takes the first Escape.
  button.setAttribute('data-detail-initial-focus', '');
  button.focus({ preventScroll: true });
  button.removeAttribute('data-detail-initial-focus');
}

/** §13: URL-controlled detail content rendered into the shell-owned docked slot. */
export function DetailDrawer(props: DetailDrawerProps) {
  const parent = useContext(HeldScrollContext);
  return parent ? <DrawerAdmission {...props} /> : <AdmittedDrawer {...props} concealed={false} />;
}

function DrawerAdmission(props: DetailDrawerProps) {
  const concealed = usePageHold();
  const [admitted, setAdmitted] = useState(false);
  useLayoutEffect(() => {
    if (!concealed) setAdmitted(true);
  }, [concealed]);
  return admitted || !concealed ? <AdmittedDrawer {...props} concealed={concealed} /> : null;
}

function AdmittedDrawer({ concealed, ...props }: DetailDrawerProps & { concealed: boolean }) {
  const { onClose } = props;
  const paneId = useHostPlatformSelectorOptional(platform => platform.paneId) ?? undefined;
  const closeLatest = useRef(onClose);
  useInsertionEffect(() => { closeLatest.current = onClose; });
  // Set while another detail holds the slot, so the outgoing content's cleanup and replays neither return focus nor auto-close.
  // Same-pane details hand off and resume by default (#3002). An opted-in drawer closes on any takeover.
  const superseded = useRef(false);
  const handedOff = useRef(false);
  // The trigger focused when this detail first opened; it outlives content remounts after a handoff, so a resumed detail still returns there.
  const opener = useRef<HTMLElement | null | undefined>(undefined);
  useLayoutEffect(() => {
    // Remember the opener before the portal mounts and a child can take initial focus.
    if (opener.current === undefined) opener.current = document.activeElement as HTMLElement | null;
  }, []);
  const host = useDetailPanelSlot({
    reveal: props.reveal,
    localExpansion: paneId != null,
    scope: paneId,
    onSuperseded: ({ sameScope }: { sameScope: boolean }) => {
      superseded.current = true;
      if (props.closeOnSuperseded || (paneId != null && !sameScope)) closeLatest.current();
      else handedOff.current = true;
    },
  });
  // Back in the slot after a handoff: a fresh content lifetime again owns focus return and list closure. Insertion runs before the content's effects.
  useInsertionEffect(() => {
    if (host && handedOff.current) { handedOff.current = false; superseded.current = false; }
  }, [host]);
  useCloseOnPaneChange(onClose);
  // A drawer whose owning surface is covered stays mounted in the hidden host; its own transient UI is dismissed, as a docked detail owns its visibility.
  const paused = useSurfacePaused();
  // A drawer rendered from a hidden reading region conceals its header and body behind a visual-only stand-in while keeping its subtree mounted.
  // The portal keeps the React context of where it is rendered; the loading-part registry of an outer detail stops here (its own regions provide one).
  return host ? createPortal(<DetailPartsContext.Provider value={null}><TransientOverlayScope active={!paused && !concealed} keepModals={concealed && !paused} detached={!concealed || paused}><OutcomeScope><DetailContent {...props} concealed={concealed} host={host} superseded={superseded} opener={opener} /></OutcomeScope></TransientOverlayScope></DetailPartsContext.Provider>, host) : null;
}

/**
 * Docs/16 §5: a panel opened from a board pane belongs to the screen and Context that pane had then; when either changes it closes.
 * Runs in the drawer itself, not its portaled content, so changes are noticed even before a host is attached.
 */
function useCloseOnPaneChange(onClose: () => void) {
  const identity = useHostPlatformSelectorOptional(({ paneId, pathname, global }) => paneId == null ? null : `${pathname}\0${buildQuery(global)}`);
  const openedAs = useRef(identity);
  const closeLatest = useRef(onClose);
  useLayoutEffect(() => { closeLatest.current = onClose; });
  const closedByChange = useRef(false);
  useEffect(() => {
    // Once: a menu that fills in its default period right after a screen change would otherwise ask twice.
    if (identity === openedAs.current || closedByChange.current) return;
    closedByChange.current = true;
    closeLatest.current();
  }, [identity]);
}

function DetailContent({ concealed, identity, focusOnOpen, host, superseded, id: recordId, title, titleLines = 1, fullPageHref, copyPage, missing, subtitle, headerActions, context, footer, tabs = [], onClose, tab, onTabChange, onTabRecover, returnFocusRef, returnFocus, isInList, listFocusRef, onListLeave = onClose, opener: firstOpener }: DetailDrawerProps & { concealed: boolean; host: HTMLElement; superseded: MutableRefObject<boolean>; opener: MutableRefObject<HTMLElement | null | undefined> }) {
  const { lang, t } = useI18n();
  const m = useMessages(DRAWER_MESSAGES);
  const common = useMessages(COMPONENTS_MESSAGES);
  const onKeyDown = useDetailPanelEscape(onClose);
  const close = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const parent = useContext(HeldScrollContext);
  const owner = useMemo(
    () => parent && new ScrollOwner(panel, parent, 'region', identity), [parent, identity],
  );
  useEffect(() => { owner?.connect(); }, [owner]);
  const concealedRef = useRef(concealed);
  useInsertionEffect(() => { concealedRef.current = concealed; });
  // #353: whether focus lives inside the panel. Unmount blur has no relatedTarget, so it must not
  // clear this; only focus landing on an outside element or an outside pointerdown does (06 §13, §26).
  const focusInside = useRef(false);
  // What is lost inside stays in the panel, before the screen that stands beside it.
  const { onFocus: enterHome, onBlur: leaveHome } = useFocusHome<HTMLDivElement>();
  // The element inside that has focus now, as React tells it, so also in a dialog the panel opened, which the panel's element does not contain.
  const insideTarget = useRef<Element | null>(null);
  // A press in a dialog the panel opened reaches the document first, as an outside one; React then tells the panel, which takes the record back.
  const insideBeforePress = useRef(false);
  // #3991: where a focus move was heading when the control that had focus blurred (its relatedTarget); cleared when focus lands.
  const movingTo = useRef<HTMLElement | null>(null);
  const id = useId();
  const toast = useHostPlatformSelectorOptional(platform => platform.toast);
  const autoClosed = useRef(false);
  const listClosedMessage = m('drawerListClosed');
  const pageNavigation = useHostPlatformSelectorOptional(platform => platform.pageNavigation);
  // Read live by the mount claim and the close cleanup: a covered surface's drawer must not move or restore focus on the screen in front.
  const pausedNow = useSurfacePaused();
  const paused = useRef(pausedNow);
  useInsertionEffect(() => { paused.current = pausedNow; });
  const hasBeenVisible = useRef(false);
  const [entryRetired, setEntryRetired] = useState(false);
  useLayoutEffect(() => {
    // Only retire the entrance after this mounted drawer has been shown.
    if (!pausedNow) hasBeenVisible.current = true;
    else if (hasBeenVisible.current) setEntryRetired(true);
  }, [pausedNow]);
  // Read live by the close cleanup: an expanded panel's covered body (its opener) is inert until the slot collapses right after the close.
  const expandedValue = useContext(DetailPanelFullscreenContext)?.expanded === true;
  const expandedNow = useRef(expandedValue);
  useInsertionEffect(() => { expandedNow.current = expandedValue; });
  const returnFocusLatest = useRef(returnFocus);
  useInsertionEffect(() => { returnFocusLatest.current = returnFocus; });
  const paneId = useHostPlatformSelectorOptional(platform => platform.paneId);
  const place = useScreenPlace();
  const paneLabel = useHostPlatformSelectorOptional(platform => platform.paneLabel);
  useEffect(() => {
    if (isInList !== false || missing || pausedNow || concealed || superseded.current || autoClosed.current) return;
    autoClosed.current = true;
    // A focus nobody has goes to the list with the drawer's own; focus that lands outside before the drawer leaves takes it back.
    if (isFocusUnclaimed()) focusInside.current = true;
    onListLeave();
    toast?.(listClosedMessage);
  }, [isInList, listClosedMessage, missing, onListLeave, pausedNow, concealed, toast, superseded]);
  // StrictMode replay and prop changes keep the same decision for this body lifetime.
  const receivedHandover = useRef<'unchecked' | 'received' | 'none'>('unchecked');
  const removed = useRef(false);
  useInsertionEffect(() => () => { removed.current = true; }, []);
  const pendingRestoreTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useLayoutEffect(() => {
    if (pendingRestoreTimer.current !== null) {
      clearTimeout(pendingRestoreTimer.current);
      pendingRestoreTimer.current = null;
    }
    const opener = returnFocusRef?.current ?? firstOpener.current ?? null;
    const openerFallback = returnFocusRef ? pageFallbackTarget(opener) : null;
    const destination = { close: null as HTMLButtonElement | null };
    const restoreFocus = () => {
      if (returnFocusLatest.current?.()) return;
      for (const target of [opener, returnFocusRef?.current ?? null]) {
        if (!canTakeFocus(target)) continue;
        target.focus({ preventScroll: true });
        if (document.activeElement === target) return;
      }
      if (canTakeFocus(destination.close)) {
        focusInitialClose(destination.close);
        if (document.activeElement === destination.close) return;
      }
      const fallback = canTakeFocus(openerFallback) ? openerFallback : detailFocusFallback(null, paneId, place, canTakeFocus);
      fallback?.focus({ preventScroll: true });
    };
    const closeButton = close.current;
    if (receivedHandover.current === 'unchecked' && closeButton && !paused.current && !concealedRef.current) {
      // The slot accepts this claim only for the registrant exposed by a real unregister.
      const claimEvent = new CustomEvent('platform:detail-claim-focus-return', { detail: closeButton, cancelable: true });
      receivedHandover.current = host.dispatchEvent(claimEvent) ? 'none' : 'received';
    }
    // Arrival with focus= leaves the title focused (§26). Same-screen open still moves here.
    const claim = receivedHandover.current !== 'received' && (focusOnOpen ?? pageNavigation?.claimsDetailFocus() ?? true) && !paused.current && !concealedRef.current;
    const ownsFocusReturn = () => !superseded.current && !paused.current && !concealedRef.current;
    // A child such as FormSurface can focus its first field while attaching its ref.
    if (claim && closeButton && !panel.current?.contains(document.activeElement)) focusInitialClose(closeButton);
    return () => {
      if (!ownsFocusReturn()) return;
      const explicitReturn = returnFocusRef !== undefined || returnFocusLatest.current !== undefined;
      if (explicitReturn && removed.current) {
        host.dispatchEvent(new CustomEvent('platform:detail-offer-focus-return', { detail: destination }));
      }
      if (autoClosed.current && listFocusRef) {
        if (!removed.current) return;
        // The list of an expanded drawer is inert until this commit ends. Focus that lands outside until then still clears the record.
        queueMicrotask(() => {
          // eslint-disable-next-line react-hooks/exhaustive-deps -- the list as it stands after this commit takes the focus, not a mount-time copy
          const list = listFocusRef.current;
          if (focusInside.current && isFocusUnclaimed() && canTakeFocus(list)) list.focus({ preventScroll: true });
        });
        return;
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps -- the cleanup asks the live panel node whether focus is inside, not a mount-time copy
      const inside = panel.current?.contains(document.activeElement) ?? false;
      // A panel that never took focus must not treat the untouched body as its own.
      // `focusInside` follows React's tree, so a dialog the panel opened (portaled to body, e.g. a discard confirm) counts: closing through it still returns focus.
      const restore = inside || focusInside.current || (claim && (isFocusUnclaimed() || explicitReturn));
      if (!restore) return;
      const restoreIfUnclaimed = () => {
        const unclaimed = isFocusUnclaimed();
        if (unclaimed && ownsFocusReturn()) restoreFocus();
      };
      // A modal dialog the panel opened (a discard confirm) hides everything else with aria-hidden until it unmounts, which is after this cleanup;
      // the opener is unavailable only because of it (not hidden or inert), so wait one task and restore only if focus has landed nowhere.
      // Closing an expanded panel: the opener is inert only until the slot collapses in this same commit, so restore one task later, once the body is usable again.
      const deferredByOverlayOrExpand = Boolean(
        opener?.isConnected && !opener.closest('[hidden]')
        && ((!opener.closest('[inert]') && opener.closest('[aria-hidden="true"]')) || (expandedNow.current && opener.closest('[inert]'))),
      );
      if (deferredByOverlayOrExpand || explicitReturn) {
        pendingRestoreTimer.current = setTimeout(() => {
          pendingRestoreTimer.current = null;
          restoreIfUnclaimed();
        }, 0);
        return;
      }
      restoreFocus();
      if (place === 'side' || (opener && document.activeElement === opener)) {
        // A sibling can remove the opener later in this commit, after this cleanup focused it; a side screen that closes removes its card too.
        queueMicrotask(restoreIfUnclaimed);
      }
    };
  }, [host, pageNavigation, paneId, place, superseded, firstOpener, paused, focusOnOpen, returnFocusRef, listFocusRef]);
  useLayoutEffect(() => {
    // A pointerdown outside the panel is the user choosing a focus destination (often body).
    const onPointerDown = (e: PointerEvent) => {
      insideBeforePress.current = focusInside.current;
      if (panel.current?.contains(e.target as Node)) return;
      focusInside.current = false;
      movingTo.current = null;
    };
    // Focus that lands outside after a loss (a removed control, `blur`) had no `relatedTarget` to say so. A dialog the panel
    // opened sets this again in `onFocus`, which React runs after this capture; a hold is nobody's focus and leaves it. A press
    // or key claims a held focus where it is, without a focus event: only there `insideTarget` says whose it is.
    const onClaim = (target: Element, held: boolean) => {
      if (panel.current?.contains(target) || (held && target === insideTarget.current)) return;
      focusInside.current = false;
      movingTo.current = null;
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    const stopListening = listenForFocusClaim(document, onClaim);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      // After the hand-over to the list, which the cleanup above queued in this same commit.
      queueMicrotask(stopListening);
    };
  }, []);
  useLayoutEffect(() => {
    // The focused control can disappear in any commit: history Back rewrites the controlled tab while
    // the tab list stays, and Radix Presence drops the inactive content one commit AFTER the value
    // change — no [tab] effect runs on that later commit. Watch the panel subtree for its lifetime
    // instead; the callback only checks the #353 condition (06 §13, §26).
    const restore = () => {
      if (concealedRef.current || !focusInside.current || !isFocusUnclaimed()) return;
      // #3991: the outgoing control named where the browser is taking focus (Tab, Shift+Tab, a click) and that
      // destination can still hold it, so a child dropped on blur (an inline tooltip, the control itself as an editor
      // closing) is no loss to recover from; acting here would cancel the move and loop Tab. A destination that
      // cannot hold focus is a real loss.
      if (canTakeFocus(movingTo.current)) return;
      movingTo.current = null;
      const target = panel.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]') ?? panel.current;
      target?.focus({ preventScroll: true });
    };
    const node = panel.current;
    if (!node) return;
    // Capture on the panel runs before the control's own `blur` listeners, which may remove DOM (an editor closing, a
    // floating menu) and so wake the observer before React sees `focusout`. React's `onBlur` still covers portaled dialogs.
    const noteMove = (e: FocusEvent) => { movingTo.current = e.relatedTarget instanceof HTMLElement ? e.relatedTarget : null; };
    node.addEventListener('blur', noteMove, true);
    const observer = new MutationObserver(restore);
    observer.observe(node, { childList: true, subtree: true });
    return () => { node.removeEventListener('blur', noteMove, true); observer.disconnect(); };
  }, []);
  const heading = fullPageHref && title != null
    ? <PlatformLink href={fullPageHref} className={cn(titleLines === 1 && 'block truncate', 'rounded-sm hover:underline focus-visible:-outline-offset-2 [&>[data-equipment-selection-notice]]:block')}>{title}</PlatformLink>
    : title;
  const shared = useHostPlatformSelectorOptional(platform => !missing && copyPage !== null && (copyPage !== undefined || platform.pageParam('focus'))
    ? buildShareLink({ kind: 'conditions', route: platform.route, global: platform.global, page: platform.page, pageOverride: copyPage, absoluteUrl: platform.absoluteUrl })
    : null, (a, b) => a === b || (a !== null && b !== null && (a.ok && b.ok ? a.href === b.href : !a.ok && !b.ok && a.reason === b.reason)));
  const copyError = shared && !shared.ok
    ? m(shared.reason === 'too-long' ? 'drawerShareTooLong' : 'drawerShareInvalid')
    : common('copyLinkFailed');
  const copyAction = shared && toast && <DetailPanelHeaderActions copyUrl={shared.ok ? shared.href : null}
    notify={{ success: message => toast(message), error: message => toast(message, { tone: 'warning' }) }}
    messages={{ copy: m('drawerCopyLink'), success: m('drawerLinkCopied'), error: copyError }} />;
  const invalidTab = !missing && tabs.length > 0 && tab !== undefined && !tabs.some(candidate => candidate.id === tab);
  const onlyTab = !missing && tabs.length === 1 && !invalidTab ? itemAt(tabs, 0) : undefined;
  const displayId = recordId === undefined ? undefined : shortId(recordId);
  const fullId = displayId !== recordId ? recordId : undefined;
  return <HeldScrollContext.Provider value={owner}><div ref={panel} role="dialog" tabIndex={-1} aria-modal="false" aria-labelledby={concealed ? undefined : `${id}-t`} aria-label={concealed ? t('loading') : undefined} aria-description={concealed ? undefined : fullId} aria-busy={concealed || undefined}
    onFocus={e => { enterHome(e); focusInside.current = true; insideTarget.current = e.target; movingTo.current = null; }}
    onPointerDownCapture={() => { focusInside.current = insideBeforePress.current; movingTo.current = null; }}
    onBlur={e => {
      leaveHome(e);
      insideTarget.current = null;
      const to = e.relatedTarget as Node | null;
      if (to && !panel.current?.contains(to)) focusInside.current = false;
      movingTo.current = to instanceof HTMLElement ? to : null;
    }}
    onKeyDown={onKeyDown}
    className={cn('flex h-full min-h-0 w-full flex-col bg-surface-detail group/detail-drawer', !pausedNow && !entryRetired && 'detail-drawer-enter', tabs.some(tb => tb.regions !== undefined) && '@container/detail-panel')}>
    {owner && <HeldRegionGeometry key={`${typeof identity}:${identity}`} owner={owner} holding={concealed} paused={pausedNow} />}
    {!missing && !concealed && paneLabel && <p data-detail-pane-label className="truncate px-5 pt-2 text-xs text-text-muted">{paneLabel}</p>}
    <DetailPanelHeader id={concealed ? undefined : displayId} idTitle={concealed ? undefined : fullId} title={missing || concealed ? undefined : heading} titleLines={titleLines} headingId={`${id}-t`}
      onClose={onClose} closeRef={close} closeLabel={m('drawerCloseDetails')} showExpand={!missing && !concealed}
      expandLabel={t('detailExpand')} collapseLabel={t('detailCollapse')}
      extras={!missing && <>{!concealed && copyAction}{parent === null || headerActions == null ? headerActions : (
        <div hidden={concealed || undefined} inert={concealed || undefined} className="contents">{headerActions}</div>
      )}</>}
      metadata={!missing && !concealed && subtitle && <div className="truncate text-xs text-text-muted">{subtitle}</div>} />
    {concealed && <div aria-hidden="true" data-detail-reading-stand-in className="min-h-0 flex-1 space-y-2 px-5 py-3">
      <LoadingSkeletonLines rows={3} />
    </div>}
    {missing ? <div hidden={concealed || undefined} inert={concealed || undefined} className="px-5 py-3 break-keep">
      <StateMessage compact icon={<SearchX className="size-4" aria-hidden />} title={m('drawerMissingItem')}
        action={<Button type="button" size="sm" variant="secondary" onClick={onClose}>{m('drawerClearSelection')}</Button>} />
    </div> : <>
    {context && <div hidden={concealed || undefined} inert={concealed || undefined} className="border-b border-border-subtle bg-surface-sunken px-5 py-2 text-xs text-text-secondary">{context}</div>}
    {!concealed && <OutcomeBanners />}
    {/* One tab draws no tab row (06 §13, #886 UX-8); the content stays a focusable, named scroll region like a tabpanel. */}
    <Fragment key={parent === null ? identity : `${typeof identity}:${identity}`}>
    {tabs.length > 0 && (invalidTab && tab !== undefined
      ? <div role="alert" hidden={concealed || undefined} inert={concealed || undefined} className="grid gap-2 px-5 py-3"><p>{invalidValueSentence(lang, 'value', DRAWER_MESSAGES.drawerDetailTabField, tab)}</p><RecoverButton onRecover={onTabRecover ?? (() => onTabChange?.(itemAt(tabs, 0).id))} label={m('drawerClearTabValue')} /></div>
      : onlyTab !== undefined
      ? onlyTab.regions !== undefined ? <DrawerRegions regions={onlyTab.regions} concealed={concealed} /> : <div role="region" tabIndex={0} aria-labelledby={`${id}-t`} hidden={concealed || undefined} inert={concealed || undefined} className="min-h-0 flex-1 scrollbar-panel overflow-auto px-5 py-3 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring focus-visible:ring-offset-0"><DetailPanelReadingColumn>{onlyTab.content}</DetailPanelReadingColumn></div>
      : <Tabs value={tab} defaultValue={tab ? undefined : itemAt(tabs, 0).id} onValueChange={onTabChange} hidden={concealed || undefined} inert={concealed || undefined} className="flex min-h-0 flex-1 flex-col">
        <TabsList aria-label={m('drawerDetailTabs')} className="mx-5 mt-3 w-auto">
          {tabs.map(tb => <TabsTrigger key={tb.id} value={tb.id}>{tb.label}</TabsTrigger>)}
        </TabsList>
        {tabs.map(tb => (
          // eslint-disable-next-line shadcn/no-restyle -- the aside clips overflow, so the focus ring must sit inside the panel (#914 A1)
          <TabsContent key={tb.id} value={tb.id} className={tb.regions !== undefined ? 'flex min-h-0 flex-1 flex-col overflow-hidden focus-visible:ring-inset focus-visible:ring-offset-0' : 'min-h-0 flex-1 scrollbar-panel overflow-auto px-5 py-3 focus-visible:ring-inset focus-visible:ring-offset-0'}>{tb.regions !== undefined ? <DrawerRegions regions={tb.regions} concealed={concealed} /> : <DetailPanelReadingColumn>{tb.content}</DetailPanelReadingColumn>}</TabsContent>
        ))}
      </Tabs>)}
    </Fragment>
    {footer !== undefined && <DetailPanelReadingColumn asChild><div hidden={concealed || undefined} inert={concealed || undefined} className="shrink-0 border-t border-border-subtle px-5 py-3 group-has-[[data-detail-main-scroll]]/detail-drawer:max-w-none">{footer}</div></DetailPanelReadingColumn>}
    </>}
    </div></HeldScrollContext.Provider>;
}

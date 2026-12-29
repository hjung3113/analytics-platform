import { use, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import type { PortCache } from '../scope/selection-port-cache';
import type { QueryEngine } from '../query/query-engine';
import type { MenuEntry } from '../registry/registry';
import type { EquipmentAxisDescriptor, MainUsageVia } from '@ap/contracts';
import type { FailurePlace, HostPlatform, MenuPlatform, Recent, Toast } from './types';
import type { GuardOptions, LeaveRequest, UnsavedGuardOptions } from './navigationGuard';
import { sidePlace, type Place } from './tab-stamp';
import { AppContext, BoardFailureContext, IsolatedReadContext, LentPanelPlatformContext, OverlayContext, RecentContext, SideScreenContext, ToastsContext, type OverlayState } from './contexts';
import { equipmentSelectionChange, equipmentSelectionNoticeKey, EquipmentSelectionNotice } from './equipment-selection-notice';
import { LINK_PRELOAD_DELAY_MS, linkPreloadTarget, startMenuDownload, type DownloadAhead, type Timeout } from './link-preload';
import { useI18n } from '../i18n';
import { useHostPlatformSelector, useHostPlatformSelectorOptional, usePanePresent, useReadHostPlatform, useScreenMetadata, useWholePlatform } from './subscriptions';

function useMerged(): HostPlatform | null {
  return useWholePlatform(use(LentPanelPlatformContext));
}

/** The rendering generation and lent-panel status for the write-attempt hook. */
export function useWriteAttemptContext() {
  const app = useContext(AppContext);
  const lent = useContext(LentPanelPlatformContext) !== null;
  if (!app) throw new Error('Write attempts outside PlatformProvider');
  return { store: app.pub.writeAttempts, gen: app.internal.queryEngine.gen, isCurrent: app.pub.isCurrentGeneration, lent };
}

/**
 * Says whose failure a boundary below contains (#4641): the board marks what it draws (`value`), and the one outlet that mounts menu screens
 * clears the mark (`value={false}`). Nothing else decides it, so neither the address nor a pane's provider can be mistaken for the owner.
 */
export const BoardFailureScope = BoardFailureContext.Provider;
/** Where a boundary's failure belongs: `board` in what the board draws, undefined in a menu screen (a pane's too) and in the shell's own regions. */
export function useFailurePlace(): FailurePlace | undefined {
  return useContext(BoardFailureContext) ? 'board' : undefined;
}

/** Provider generation for host state that can retain screen data. */
export function useScreenSessionGeneration(): string {
  const app = useContext(AppContext);
  if (!app) throw new Error('Screen session outside PlatformProvider');
  return app.internal.screenSessionGeneration;
}

/**
 * Identifies the active validated Scope check (`number` once valid, `null` while validating, absent or failed).
 * Matches `useMenuQuery`'s Scope validation identity so menus retaining state across query changes never restore a prior Scope check.
 */
export function useScopeValidationId(): number | null {
  return useScreenMetadata(screen => screen?.scopeValidationId ?? null);
}

/** Recent visits of the main screen, newest first. For a rendered list; an event handler reads `readRecent()` (host). Throws outside a provider. */
export function useRecentVisits(): readonly Recent[] {
  const value = useContext(RecentContext);
  if (value === null) throw new Error('useRecentVisits outside PlatformProvider');
  return value;
}

const EMPTY_RECENT_LINKS: readonly { menu: MenuEntry; href: string; at: number }[] = Object.freeze([]);

/**
 * Newest-first links resolved with the main screen's current Context. Skips visits that cannot be resumed.
 * A pane or a lent-panel source receives the same empty list across renders.
 */
export function useRecentLinks(): readonly { menu: MenuEntry; href: string; at: number }[] {
  const embedded = usePanePresent() || use(LentPanelPlatformContext) !== null;
  const visits = embedded ? null : use(RecentContext);
  const recentHref = useHostPlatformSelectorOptional(platform => embedded ? undefined : platform.recentHref);
  const registry = embedded ? undefined : use(AppContext)?.pub.registry;
  return useMemo(() => {
    if (embedded) return EMPTY_RECENT_LINKS;
    if (!visits || !recentHref || !registry) throw new Error('useRecentLinks outside PlatformProvider');
    return visits.flatMap(visit => {
      const href = recentHref(visit);
      return href === null ? [] : [{ menu: registry.menuById(visit.menuId), href, at: visit.at }];
    });
  }, [embedded, visits, recentHref, registry]);
}

/** The shell toast list (`@ap/kernel/host`). Raising and dismissing stay `toast`/`dismissToast`. Throws outside a provider. */
export function useToastList(): readonly Toast[] {
  const value = useContext(ToastsContext);
  if (value === null) throw new Error('useToastList outside PlatformProvider');
  return value;
}

/** Open state and focus-gate sessions of the command palette and the system switcher (`@ap/kernel/host`). Throws outside a provider. */
export function useOverlayState(): OverlayState {
  const value = useContext(OverlayContext);
  if (value === null) throw new Error('useOverlayState outside PlatformProvider');
  return value;
}

/** The menu contract (ADR-0076). The same runtime value as `useHostPlatform()`, typed down to `MenuPlatform`. */
export function usePlatform(): MenuPlatform {
  return useHostPlatform();
}

/** Provider value, or null where there is no provider. Always a hook call — never try/catch. */
export function usePlatformOptional(): MenuPlatform | null {
  return useMerged();
}

/** The full platform value for the shell, the platform components and the app (`@ap/kernel/host`, ADR-0076). Menus use `usePlatform()`. */
export function useHostPlatform(): HostPlatform {
  const value = useMerged();
  if (!value) throw new Error('usePlatform outside PlatformProvider');
  return value;
}

/** `useHostPlatform()`, or null where there is no provider. Always a hook call — never try/catch. */
export function useHostPlatformOptional(): HostPlatform | null {
  return useMerged();
}

/** The Host's `downloadAhead`, for code a screen will probably need. Undefined where the Host gives none: then download nothing ahead, since a failure would show the Host's stale-version notice for something nobody asked for. */
export function useDownloadAhead(): DownloadAhead | undefined {
  return useContext(AppContext)?.internal.downloadAhead;
}

/** Anchor that navigates through the kernel (keeps modifier-click/open-in-new-tab behavior). */
export function PlatformLink({ href, children, className, onNavigate, via, ...rest }: React.ComponentPropsWithRef<'a'> & { href: string; onNavigate?: () => void; /** How this link is reported in the usage entry it leads to (default `link`). */ via?: MainUsageVia }) {
  const readPlatform = useReadHostPlatform();
  const location = useHostPlatformSelector(platform => platform.location);
  const noticeId = useId();
  const enabled = rest['aria-disabled'] !== true && rest['aria-disabled'] !== 'true' && (rest.download === undefined || rest.download === false);
  // #4380: a rest (pointer or focus) starts the linked menu's code download after a short wait; leaving, blurring or unmounting cancels the wait.
  const app = useContext(AppContext);
  const downloadAhead = app?.internal.downloadAhead;
  const change = useHostPlatformSelector(({ global, registry, canOpen, scope }) => enabled
    ? equipmentSelectionChange(href, global.selection, { registry, canOpen, scope, app: app?.internal.addressState ? app : null })
    : null);
  const restTimer = useRef<Timeout | null>(null);
  // The wait ends on the link, permission and Host as they are then, not as they were when it began.
  const latest = useRef({ enabled, href, readPlatform, downloadAhead });
  useLayoutEffect(() => { latest.current = { enabled, href, readPlatform, downloadAhead }; });
  const endRest = useCallback(() => { clearTimeout(restTimer.current ?? undefined); restTimer.current = null; }, []);
  // A layout effect, so a link hidden behind a Suspense fallback ends its wait too: while hidden it no longer follows the permission.
  useLayoutEffect(() => endRest, [endRest]);
  const startRest = () => {
    endRest();
    if (!downloadAhead) return;
    restTimer.current = setTimeout(() => {
      restTimer.current = null;
      // A rest that is not a link to another menu, or that the person asked the browser to spare, downloads nothing.
      const { enabled, href, readPlatform, downloadAhead } = latest.current;
      const platform = readPlatform();
      const target = enabled && !(navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData ? linkPreloadTarget(href, platform) : null;
      if (target) downloadAhead?.(() => {
        if (platform.session === platform.adapter.session()) return startMenuDownload(target);
      });
    }, LINK_PRELOAD_DELAY_MS);
  };
  const showNotice = change !== null;
  const description = showNotice ? [rest['aria-describedby'], noticeId].filter(Boolean).join(' ') : rest['aria-describedby'];
  return <a href={location.href(href)} className={className} {...rest} aria-describedby={description}
    onPointerEnter={e => { rest.onPointerEnter?.(e); startRest(); }}
    onPointerLeave={e => { rest.onPointerLeave?.(e); endRest(); }}
    onFocus={e => { rest.onFocus?.(e); startRest(); }}
    onBlur={e => { rest.onBlur?.(e); endRest(); }}
    onClick={e => {
    rest.onClick?.(e);
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    const { pathname, navigate } = readPlatform();
    const focus = href.split('?')[0] !== pathname ? { focus: 'page' as const } : undefined;
    if (navigate(href, via ? { ...focus, via } : focus)) onNavigate?.();
  }}>{children}{showNotice && <>{' '}<EquipmentSelectionNotice id={noticeId} change={change} /></>}</a>;
}

function useLinkEquipmentSelectionChange({ global: { selection }, registry, canOpen, scope }: Pick<MenuPlatform, 'global' | 'registry' | 'canOpen' | 'scope'>) {
  const app = useContext(AppContext);
  const address = app?.internal.addressState ? app : null;
  return useCallback((href: string) => equipmentSelectionChange(href, selection, { registry, canOpen, app: address, scope }),
    [selection, registry, canOpen, address, scope]);
}

/** Host actions that navigate through the same Kernel address boundary as PlatformLink. */
export function useLinkEquipmentSelectionNotice() {
  const compare = useLinkEquipmentSelectionChange(useHostPlatformSelector(({ global, registry, canOpen, scope }) => ({ global, registry, canOpen, scope }), 'shallow'));
  const { t } = useI18n();
  return (href: string) => {
    const change = compare(href);
    return change ? t(equipmentSelectionNoticeKey(change)) : undefined;
  };
}

/** App-supplied axes; an omitted prop deliberately supports no Condition axes. */
export function useEquipmentAxes(): readonly EquipmentAxisDescriptor[] {
  const app = useContext(AppContext);
  if (!app) throw new Error('useEquipmentAxes outside PlatformProvider');
  return app.pub.equipmentAxes;
}

/** The Kernel's internal query client and session generation (ADR-0086); intentionally absent from the SDK index. */
export function useQueryEngine(): QueryEngine {
  const app = useContext(AppContext);
  const isolated = useContext(IsolatedReadContext);
  if (!app) throw new Error('Kernel queries outside PlatformProvider');
  return isolated?.engine ?? app.internal.queryEngine;
}

/** Internal screen request store; intentionally absent from the SDK index. */
export function useSelectionPortCache(): PortCache {
  const app = useContext(AppContext);
  if (!app) throw new Error('Selection ports outside PlatformProvider');
  return app.internal.selectionPortCache;
}

/**
 * Where the nearest screen is drawn: the main screen, the screen beside it (`SideScreenProvider`), or a pane of another host such as the
 * board. `screenMode` is `pane` for both of the last two. A side screen draws its own page head and conditions; a board draws them for its panes.
 */
export function useScreenPlace(): 'main' | 'side' | 'pane' {
  const inPane = usePanePresent();
  const sideId = useContext(SideScreenContext);
  if (sideId !== null) return 'side';
  return inPane ? 'pane' : 'main';
}

/** Internal: `'main'`, `'side:<id>'` inside `SideScreenProvider`, or `'pane'` in a board pane. */
export function usePlace(): Place | 'pane' {
  const inPane = usePanePresent();
  const sideId = useContext(SideScreenContext);
  if (sideId !== null) return sidePlace(sideId);
  return inPane ? 'pane' : 'main';
}

/**
 * Declares unsaved edits (ADR-0115). While `dirty` is true, leaving the menu (or the whole address with `leaves: 'address'`, or a change of the page keys named by `leaves: { pageKeys }`) by a link, `navigate`,
 * the browser Back/Forward or a reload asks first; the shell shows the dialog. Same-pathname writes never ask unless the chosen mode watches what they change (`'address'`, `{ pageKeys }`); `replace`, Scope or session changes never ask.
 * Inside a board pane, only document reload/tab close asks; main/pane navigation never blocks or discards pane edits. In the screen beside the
 * main one (`SideScreenProvider`) the same rules hold for that screen's own address: closing it, opening another address in its place (also of the same menu), its menu moves and a tab switch ask.
 * Unregisters when `dirty` turns false or the component unmounts. A no-op outside a provider.
 */
export function useUnsavedGuard(dirty: boolean, options?: UnsavedGuardOptions): () => void {
  return useLeaveGuard(dirty, options);
}

/** `useUnsavedGuard` for the Kernel's own guards, which can say that the work stays in its live tab. */
export function useLeaveGuard(dirty: boolean, options?: GuardOptions): () => void {
  const guard = useContext(AppContext)?.internal.guard;
  const screen = usePlace();
  const lent = useContext(LentPanelPlatformContext) !== null;
  const latest = useRef<GuardOptions>(options ?? {});
  const unregister = useRef<(() => void) | null>(null);
  useLayoutEffect(() => { latest.current = options ?? {}; });
  useEffect(() => {
    if (!dirty || !guard || lent) return;
    const release = guard.register(() => latest.current, screen);
    unregister.current = release;
    return () => {
      release();
      unregister.current = null;
    };
  }, [dirty, guard, screen, lent]);
  return useCallback(() => {
    unregister.current?.();
    unregister.current = null;
  }, []);
}

/** The navigation waiting for the person's answer, or null (`@ap/kernel/host`). The shell renders the confirmation and calls `confirm()` or `cancel()`. Throws outside a provider. */
export function useLeaveRequest(): LeaveRequest | null {
  const guard = useContext(AppContext)?.internal.guard;
  const lent = useContext(LentPanelPlatformContext) !== null;
  if (!guard) throw new Error('useLeaveRequest outside PlatformProvider');
  const request = useSyncExternalStore(guard.subscribe, guard.getRequest);
  return lent ? null : request;
}

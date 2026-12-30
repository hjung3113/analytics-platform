import { Ban, FileQuestion, Link2Off, Loader2 } from 'lucide-react';
import { Suspense, isValidElement, memo, useCallback, useRef, type ReactNode } from 'react';
import { PlatformLink, contractErrorSentence, routeParamNames, useI18n, useMessages, type MenuEntry, type AccessRequestState } from '@ap/kernel';
import { BoardFailureScope, createScreenModule, isImplementedMenu, menuAccess, screenModuleFor, ScreenContentLoading, useScreenModule, useArrivalFocus, useScreenPlace, useHostPlatform, useHostPlatformSelector, useShareArrival, useFirstScreenKey, type HostPlatform } from '@ap/kernel/host';
import { PlatformPageBodyBoundary, StateMessage, focusPageFallback, useAccessRequestState } from '@ap/components';
import { Button, PermissionBlockedPanel, shortcutLabel } from '@ap/ui';
import type { Permission } from '@ap/contracts';
import { HomeLink, useHomeHref } from '../frame/HomeLink';
import { ScreenLoading } from '../frame/ScreenLoading';
import { screenPartFromModule, ScreenPartBody } from '../frame/screenPart';
import { declareStartDownloads } from '../frame/startDownloads';
import { contextBarModule, GlobalContextBar, loadContextBar, menuUsesContextBar } from '../context/LazyGlobalContextBar';
import { RegionRetry, ShellBoundary } from '../frame/ShellBoundary';
import { SHELL_MESSAGES } from '../messages';
import { RouteErrorBoundary, RouteErrorView } from './RouteErrorBoundary';
import { useBoardDisplay, useBoardPresentationSync } from '../board/boardPresentation';
import { useSessionKey } from '../frame/sessionKey';

// The page frame (module screens, planned menus) is one lazy chunk: only those routes draw it (#4380).
const pageFrameModule = createScreenModule(() => import('./ModuleScreen'));
const ModuleScreen = screenPartFromModule(pageFrameModule, module => module.ModuleScreen);
const PlannedPage = screenPartFromModule(pageFrameModule, module => module.PlannedPage);

// The board is a lazy chunk: only `/board` needs it, and the start-up chunk stays without it (#821, `pnpm check:lazy-chunks`).
const boardModule = createScreenModule(() => import('../board/BoardHost'));

/**
 * The main screen's outlet: `ScreenOutlet` for the URL-bound screen, and the analysis board (a platform screen, docs/16) beside it. The board is mounted
 * from the first time it is opened and stays mounted — the same React instance — while an ordinary screen is shown (minimized): its container is only
 * `hidden` and `inert`, never re-keyed or moved, so sheet, selection, drafts and results are still there when the user comes back. Before the first
 * open nothing of the board is loaded (ADR-0087). The board's container is the child of `FloatingWindow` (ADR-0091): `off` while maximized or minimized,
 * `window` or `fill` while it is a window — the same React place in every display, so the mode changes the frame, never the board's instance.
 */
export function RouteOutlet() {
  return <><BoardAddressSync /><RouteOutletBody /></>;
}

function BoardAddressSync() {
  useBoardPresentationSync();
  return null;
}

const RouteOutletBody = memo(function RouteOutletBody() {
  const { mounted, maximized, floating } = useBoardDisplay();
  const tabKey = useFirstScreenKey();
  // Own boundaries, so the outlet works without the shell's (tests, other hosts); the fallback matches the shell's page fallback. The ordinary screen
  // has its own: a lazy screen that suspends under a shared boundary makes React hide the mounted board sibling and re-run its layout effects (ECharts disposed).
  return <>
    {!maximized && <Suspense fallback={<><ScreenLoading /><ScreenContentLoading /></>}><ScreenOutlet key={tabKey} /></Suspense>}
    {/* A stale board chunk (or a board render throw) shows the trace number and a retry in place of the open or windowed board; only a really minimized board draws nothing. The rail and the screen stay (#1876). */}
    {mounted && <BoardFailureScope value><ShellBoundary fallback={({ retry, correlationId }) => maximized ? <RouteErrorView correlationId={correlationId} onRetry={retry} /> : floating ? <RegionRetry correlationId={correlationId} onRetry={retry} /> : null}><Suspense fallback={maximized ? <ScreenLoading /> : null}><ScreenPartBody module={boardModule} pending={maximized ? <ScreenLoading /> : null}>
      {({ BoardHost }) => <BoardHost Outlet={ScreenOutlet} display={maximized ? 'maximized' : floating ? 'window' : 'minimized'} />}
    </ScreenPartBody></Suspense></ShellBoundary></BoardFailureScope>}
  </>;
});

declareStartDownloads(RouteOutlet, menu => [
  ...(menu === undefined || Boolean(menu.moduleScreen) || !isImplementedMenu(menu) ? [pageFrameModule.load(true)] : []),
  ...(menu === undefined || menuUsesContextBar(menu) ? [loadContextBar()] : []),
]);

/**
 * Renders whatever the nearest screen state points at — the matched menu page, or the kernel's not-found / contract-error /
 * permission / planned states (docs/06 §17, §19). Inside a board pane (`PaneScreenProvider`, ADR-0049) it runs the same gate
 * chain for that pane's menu, so a denied pane shows its own permission state. Every menu screen is mounted here, so here a failure becomes
 * that screen's, also inside the board (#4641).
 */
export function ScreenOutlet(): React.JSX.Element | null {
  return <BoardFailureScope value={false}><ScreenOutletBody /></BoardFailureScope>;
}

const ScreenOutletBody = memo(function ScreenOutletBody() {
  const { route, platformScreen, contractError, can, session, metricInit, currentSpace, slots } = useHostPlatformSelector(({ route, platformScreen, contractError, can, session, metricInit, currentSpace, slots }) => ({ route, platformScreen, contractError, can, session, metricInit, currentSpace, slots }), 'shallow');
  const place = useScreenPlace();
  const sessionKey = useSessionKey();
  const { t, tx } = useI18n();
  const m = useMessages(SHELL_MESSAGES);
  if (platformScreen === 'share') return <ShareArrivalScreen />;
  if (!route) return <UnmatchedAddress />;
  // An alias address is replaced by the canonical one right after this render (ADR-0093): the screen waits, so nothing queries on the legacy path.
  if (route.viaAlias) return null;
  if (contractError) return <ContractErrorView />;
  // Space entry is checked before the menu permission (06 §9.1/§2): the route still matches, but the page never mounts and nothing redirects.
  const access = menuAccess(currentSpace, route.menu, can);
  if (access.deniedSpace) {
    const { label } = access.deniedSpace;
    return <KernelMessage heading={tx(label)} tone="warning" icon={<Ban className="size-4" aria-hidden />} title={t('spaceDenied')}
      body={<>{tx(label)}. {t('askAccessOwner')}</>} />;
  }
  // A requirement this server never gives (ADR-0069) decides the wall before the metric pair is judged: clearing the pair would only reveal a menu that cannot open.
  const missingAll = access.missing;
  const grantable = session.grantablePermissions;
  if (grantable !== undefined && missingAll.some(permission => !grantable.includes(permission))) return <KernelStatePage title={tx(route.menu.label)}>
    <MenuUnavailable key={`${route.menu.id}|${sessionKey}`} />
  </KernelStatePage>;
  if (metricInit.phase === 'confirm') {
    // This is a transient URL-stamping step; the final menu owns the pending arrival focus.
    return <div className="p-6"><StateMessage icon={<Link2Off className="size-4" aria-hidden />} title={m('metricConfirmingTitle')}
      body={m('metricConfirmingBody')} action={<HomeLink />} /></div>;
  }
  if (metricInit.phase === 'blocked') return <BlockedMetric reason={metricInit.reason} />;
  // Direct URL to a menu hidden by permission: the server check still answers (§17), distinct from "no data".
  const missing = missingAll[0];
  if (missing !== undefined) return <KernelStatePage title={tx(route.menu.label)}>
    <MenuPermissionBlocked key={`${route.menu.id}|${sessionKey}`} permission={missing} heading={tx(route.menu.label)} />
  </KernelStatePage>;
  const module = screenModuleFor(route.menu);
  const waitsForBar = module !== undefined && place !== 'pane' && isValidElement(slots.contextBar)
    && slots.contextBar.type === GlobalContextBar && menuUsesContextBar(route.menu);
  // Every screen is a different instance per session generation (#2075): a session change notice (revision), another user or an adapter
  // swap (its revision count restarts at 0, even for the same user) remounts it and drops its local state; URL state survives because it comes from the URL.
  const instanceKey = `${route.menu.id}${JSON.stringify(route.params)}|${sessionKey}`;
  if (!isImplementedMenu(route.menu)) return <PlannedPage />;
  return <AdmittedScreen instanceKey={instanceKey} entry={route.menu} params={route.params} waitsForBar={waitsForBar} />;
});

function UnmatchedAddress() {
  const url = useHostPlatformSelector(platform => platform.url);
  const { t } = useI18n();
  return <KernelMessage heading={t('notFoundTitle')} icon={<FileQuestion className="size-4" aria-hidden />} title={t('notFound')} body={<span className="t-mono">{url}</span>} extra={<OpenPaletteButton />} />;
}

type MetricBlock = Extract<HostPlatform['metricInit'], { phase: 'blocked' }>;

function BlockedMetric({ reason }: { reason: MetricBlock['reason'] }) {
  const { global: { metricId: id }, setGlobal } = useHostPlatform();
  const m = useMessages(SHELL_MESSAGES);
  const blockedBody = reason === 'unknown_metric'
    ? (id ? m('metricUnknownWithId', { id }) : m('metricUnknownGeneric'))
    : m('metricNoReleasedVersionBody');
  return <div className="p-6"><StateMessage tone="warning" icon={<Link2Off className="size-4" aria-hidden />}
    title={reason === 'unknown_metric' ? m('metricUnknownTitle') : m('metricNoReleasedVersionTitle')}
    body={blockedBody}
    action={<Button size="sm" variant="secondary" onClick={event => { focusPageFallback(event.currentTarget); setGlobal({ metricId: null, metricVersion: null }, { replace: true }); }}>{m('metricClearPair')}</Button>} /></div>;
}

const AdmittedScreen = memo(function AdmittedScreen({ instanceKey, entry, params, waitsForBar }: {
  instanceKey: string;
  entry: MenuEntry;
  params: Record<string, string>;
  waitsForBar: boolean;
}) {
  const { reportError, adapter, session } = useHostPlatformSelector(({ reportError, adapter, session }) => ({ reportError, adapter, session }), 'shallow');
  const wrapBody = useCallback((body: ReactNode) => <ScreenBodyBoundary body={body} instanceKey={instanceKey} />, [instanceKey]);
  const Page = entry.component;
  const module = screenModuleFor(entry);
  const screen = entry.moduleScreen
    ? <ModuleScreen key={instanceKey} entry={entry} params={params} />
    : module ? <ManagedScreen key={instanceKey} module={module} params={params} waitsForBar={waitsForBar} mayStart={() => session === adapter.session()} />
    : Page && <Page key={instanceKey} params={params} />;
  return <RouteErrorBoundary onError={error => {
    module?.clearFailure();
    return reportError(error);
  }} resetKey={instanceKey}>
    <PlatformPageBodyBoundary.Provider value={wrapBody}>{screen}</PlatformPageBodyBoundary.Provider>
  </RouteErrorBoundary>;
});

function ScreenBodyBoundary({ body, instanceKey }: { body: ReactNode; instanceKey: string }) {
  const { url, reportError } = useHostPlatformSelector(({ url, reportError }) => ({ url, reportError }), 'shallow');
  return <RouteErrorBoundary body onError={reportError} resetKey={instanceKey + url}>{body}</RouteErrorBoundary>;
}

function ManagedScreen({ module, params, waitsForBar, mayStart }: {
  module: NonNullable<ReturnType<typeof screenModuleFor>>;
  params: Record<string, string>;
  waitsForBar: boolean;
  mayStart: () => boolean;
}) {
  const snapshot = useScreenModule(module, mayStart);
  const bar = useScreenModule(waitsForBar ? contextBarModule : undefined);
  if (snapshot.status === 'failed') throw snapshot.error;
  if (snapshot.status !== 'ready' || (waitsForBar && (bar.status === 'idle' || bar.status === 'loading'))) {
    return <><ScreenLoading /><ScreenContentLoading /></>;
  }
  const Page = snapshot.value.default;
  return <Page params={params} />;
}

function ShareArrivalScreen() {
  const arrival = useShareArrival();
  const navigate = useHostPlatformSelector(platform => platform.navigate);
  const fallbackHref = arrival.kind === 'unavailable' ? arrival.fallbackHref : undefined;
  const home = useHomeHref();
  const { t } = useI18n();
  const m = useMessages(SHELL_MESSAGES);
  if (arrival.kind === 'loading') return <ScreenLoading />;
  if (arrival.kind === 'done') return null;

  const icon = <Link2Off className="size-4" aria-hidden />;
  return <div className="grid min-h-full place-items-center p-5">
    {arrival.kind === 'unavailable'
      ? <StateMessage icon={icon} title={m('shareUnavailableTitle')} body={m('shareUnavailableBody')}
          action={fallbackHref
            ? <Button type="button" size="sm" variant="secondary" onClick={() => navigate(fallbackHref, { replace: true, focus: 'page' })}>{m('addressStateOpenWithoutConditions')}</Button>
            : home && <Button asChild size="sm" variant="secondary"><PlatformLink href={home}>{t('goToHome')}</PlatformLink></Button>} />
      : <StateMessage icon={icon} tone="warning" title={m('shareErrorTitle')} body={m('shareErrorBody')}
          action={<Button type="button" size="sm" variant="secondary" onClick={event => {
            focusPageFallback(event.currentTarget);
            arrival.retry();
          }}>{t('retry')}</Button>} />}
  </div>;
}

/** No menu chrome or Scope/query slots: these screens can have no route or no permission to mount menu content. */
function KernelStatePage({ title, children }: { title: string; children: React.ReactNode }) {
  const place = useScreenPlace();
  const heading = useRef<HTMLHeadingElement>(null);
  const Heading = place === 'side' ? 'h2' : 'h1';
  // Explicit arrival only, including delayed dialog release; the board owns a pane's heading and automatic arrival focus (ADR-0049).
  useArrivalFocus(() => heading.current?.focus({ preventScroll: true }), { enabled: place === 'main' });
  return <div data-platform-page className="flex min-h-full flex-col">
    {place !== 'pane' && <header data-canvas-band className="flex h-[50px] shrink-0 items-center border-b border-border-chrome bg-surface-band px-4">
      <Heading ref={heading} tabIndex={0} title={title} className="min-w-0 truncate t-section-title text-text-primary">{title}</Heading>
    </header>}
    <div data-platform-page-content tabIndex={-1} className="p-6">{children}</div>
  </div>;
}

function KernelMessage({ heading, icon, title, body, tone, extra }: { heading?: string; icon: React.ReactNode; title: string; body: React.ReactNode; tone?: 'warning' | 'danger'; extra?: React.ReactNode }) {
  return <KernelStatePage title={heading ?? title}><StateMessage tone={tone} icon={icon} title={title} body={body} action={<><HomeLink />{extra}</>} /></KernelStatePage>;
}

/** `메뉴 검색 (⌘K)`: the way out of an address nothing answers to; it opens the same palette the rail and the shortcut open. */
function OpenPaletteButton() {
  const { t } = useI18n();
  const setPaletteOpen = useHostPlatformSelector(platform => platform.setPaletteOpen);
  return <Button type="button" size="sm" variant="secondary" aria-haspopup="dialog" aria-keyshortcuts="Meta+K Control+K" onClick={() => setPaletteOpen(true)}>{t('paletteName')} ({shortcutLabel('K')})</Button>;
}

/** The server never gives this menu's permission (ADR-0069 before site and room grants): say so and offer no request, which could never succeed. */
function MenuUnavailable() {
  const { t, lang } = useI18n();
  const homeHref = useHomeHref();
  return <PermissionBlockedPanel layout="card" headingLevel={2} announceBody lang={lang} state="blocked_not_requestable" category={t('menuUnavailable')} description={t('menuUnavailableBody')}
    exitAction={homeHref ? <Button asChild size="sm" variant="secondary"><PlatformLink href={homeHref}>{t('goToHome')}</PlatformLink></Button> : undefined} />;
}

function MenuPermissionBlocked({ permission, heading }: { permission: Permission; heading: string }) {
  const slots = useHostPlatformSelector(platform => platform.slots);
  const Pending = slots.accessRequest?.Pending;
  const fallback = <MenuPermissionCard heading={heading} state={{ pending: null, statusHref: null }} />;
  if (!Pending) return fallback;
  return <ShellBoundary fallback={fallback}><Pending target={{ kind: 'permission', permission }}>
    {state => <MenuPermissionCard key={permission} heading={heading} state={state} />}
  </Pending></ShellBoundary>;
}

function MenuPermissionCard({ heading, state }: { heading: string; state: AccessRequestState }) {
  const { t, lang } = useI18n();
  const homeHref = useHomeHref();
  const card = useRef<HTMLDivElement>(null);
  const request = useAccessRequestState(state, { lang, kind: 'link', container: card });
  const { href, shown, checking } = request;
  const requestAction = href ? <Button asChild size="sm" variant={shown.pending ? 'secondary' : 'primary'}>
    <PlatformLink href={href}>{request.label}</PlatformLink>
  </Button> : null;
  const exitAction = homeHref ? <Button asChild size="sm" variant="secondary"><PlatformLink href={homeHref}>{t('goToHome')}</PlatformLink></Button> : null;
  const explanationKey = shown.requiredRole === undefined ? 'askAccessOwner' : 'askAdministratorToChangeRole';
  const explanation = shown.pending || href || checking ? undefined : shown.note ?? t(explanationKey);
  const action = checking ? <Button type="button" size="sm" variant="primary" {...request.busyProps}>
    <Loader2 className="mr-1.5 size-3.5 animate-spin" aria-hidden />{request.label}
  </Button> : requestAction;
  const retryAction = request.showRetry
    ? <Button type="button" size="sm" variant="secondary" {...request.retryProps}>{request.retryLabel}</Button>
    : null;
  // An admin who may grant the permission to themself also gets the console's prefilled grant form (#3764).
  const grantAction = shown.grantHref !== undefined
    ? <Button asChild size="sm" variant="secondary"><PlatformLink href={shown.grantHref}>{t('accessRequestDirectGrant')}</PlatformLink></Button>
    : null;
  // On the card, not on each action, so no action can miss it.
  return <div ref={card} className="contents" {...request.focusProps}><PermissionBlockedPanel layout="card" headingLevel={2} announceBody lang={lang} state={href || checking ? 'request_access' : 'blocked_not_requestable'} category={t('menuDenied')}
    description={request.readMessage ?? explanation}
    reason={request.readMessage && explanation}
    missing={shown.missing}
    requiredRole={shown.requiredRole}
    requestStatus={request.requestStatus}
    requestAction={retryAction || grantAction ? <>{action}{retryAction}{grantAction}</> : action}
    exitAction={exitAction}
  /></div>;
}

function ContractErrorView() {
  const { contractError, resetContext, url } = useHostPlatformSelector(({ contractError, resetContext, url }) => ({ contractError, resetContext, url }), 'shallow');
  const { t, lang } = useI18n();
  if (contractError === null) throw new Error('ContractErrorView is shown only while a contract error is set');
  return <KernelStatePage title={t('contractError')}><StateMessage tone="danger" icon={<Link2Off className="size-4" aria-hidden />} title={t('contractError')}
    body={<><p>{contractErrorSentence(lang, contractError)}</p><p className="t-mono mt-2 break-all">{url}</p></>}
    action={<Button size="sm" variant="secondary" onClick={event => { focusPageFallback(event.currentTarget); resetContext(); }}>{t('resetContext')}</Button>} /></KernelStatePage>;
}

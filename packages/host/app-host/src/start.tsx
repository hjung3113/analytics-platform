import { createElement, StrictMode, useMemo, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBasePathLocation, createBrowserLocation, I18nProvider, type MenuEntry, type PlatformLocation, type PlatformSlots, type Registry } from '@ap/kernel';
import { menuAccess, preloadScreenFile, screenModuleFor, startMenuPreload } from '@ap/kernel/host';
import { GlobalContextBar, OpenInBoardAction, RouteOutlet } from '@ap/shell';
import { AppRoot } from './app-root';
import { buildRegistry } from './build-registry';
import { downloadAhead, installStaleChunkNotice } from './stale-chunk-notice';
import { StartupBoundary, startOrFail } from './startup-failure';
import type { HostAssembly, StartAppHostOptions } from './types';

/** How long a still-unsettled assembly leaves the root empty before `pendingScreen` shows: a normal start (a few hundred ms) never flashes it (#3559). */
const STARTUP_PENDING_DELAY_MS = 1000;

/** The shell's own chunks that nearly every screen draws: `@ap/shell` puts the function that starts them on `RouteOutlet` under this key (`frame/startDownloads.ts`), outside the SDK API. */
const SHELL_START_DOWNLOADS = Symbol.for('platform:shell-start-downloads');
type ShellStart = { [SHELL_START_DOWNLOADS]?: (menu?: MenuEntry) => readonly Promise<unknown>[] };

/**
 * Builds the Registry from the injected declarations, asks `createAssembly` for the outcome and mounts it into `container`:
 * `{ redirect }` calls `redirect` once and renders nothing (what the page's own HTML put in the container stays), `{ screen }` renders the node without `PlatformProvider`, an assembly is
 * mounted as `<StrictMode><I18nProvider><AppRoot/></I18nProvider></StrictMode>`. A throw in any step renders `StartupFailure`, and so does a later
 * render throw that no inner boundary contains (`StartupBoundary`, #1876).
 * It also installs the global stale-chunk notice once (`vite:preloadError`, unhandled chunk-load rejection: a reload button, never an automatic reload, #1981).
 * With `pendingScreen`, an assembly still unsettled after 1 s shows that node until its outcome (or the failure screen) replaces it (#3559).
 * The Host merges three generic slots (`contextBar`, `boardEntry`, `topBarTools`) under the caller's `slots`.
 */
export async function startAppHost<A extends HostAssembly = HostAssembly>(options: StartAppHostOptions<A>): Promise<void> {
  const root = createRoot(options.container);
  let retired = false;
  const render = (node: ReactNode) => { if (!retired) root.render(node); };
  installStaleChunkNotice();
  let pendingShown = false;
  const showPending = () => {
    pendingShown = true;
    // Its own boundary key: a pending node that threw must not leave a failed boundary for the outcome that replaces it.
    render(<StrictMode><StartupBoundary key="pending" onStartupError={options.onStartupError}>{options.pendingScreen}</StartupBoundary></StrictMode>);
  };
  const pending = options.pendingScreen === undefined ? undefined : setTimeout(showPending, STARTUP_PENDING_DELAY_MS);
  const retireApp = () => {
    if (retired) return;
    retired = true;
    clearTimeout(pending);
    root.unmount();
  };
  await startOrFail({ render }, async () => {
    const settle = async () => {
      try {
        const registry = buildRegistry(options.declarations);
        const base = options.basePath;
        const location = base === undefined || base === '/' ? undefined : createBasePathLocation(base);
        const menu = startMenu(registry, location);
        preloadStartScreen(menu);
        const startDownloads = (RouteOutlet as ShellStart)[SHELL_START_DOWNLOADS];
        // An unmatched start path renders the eager not-found page, which needs neither chunk.
        if (startDownloads && menu) downloadAhead(() => startDownloads(menu));
        return { registry, location, outcome: await options.createAssembly({ registry, basePath: options.basePath ?? '/', retireApp }) };
      } catch (error) {
        if (!retired) throw error;
        // The retiring session already owns the next screen. Its late bootstrap failure is obsolete.
        return undefined;
      } finally {
        // Settled either way (a synchronous throw included): the pending screen must never paint over what renders next.
        clearTimeout(pending);
      }
    };
    const settled = await settle();
    if (retired || settled === undefined) return;
    const { registry, location, outcome } = settled;
    if ('redirect' in outcome) {
      // A redirect leaves what the page's own HTML put in the root; only a shown pending screen is cleared.
      if (pendingShown) render(null);
      (options.redirect ?? ((url: string) => window.location.replace(url)))(outcome.redirect);
      return;
    }
    if ('screen' in outcome) {
      render(<StrictMode><StartupBoundary onStartupError={options.onStartupError}>{outcome.screen}</StartupBoundary></StrictMode>);
      return;
    }
    const assembly = outcome;
    options.onAssembly?.(assembly, registry);
    if (retired) return;
    await loadAuthorizedStartScreen(registry, assembly, () => retired, location);
    render(
      <StrictMode>
        <StartupBoundary onStartupError={options.onStartupError}>
          <I18nProvider>
            <HostRoot options={options} assembly={assembly} registry={registry} location={location} />
          </I18nProvider>
        </StartupBoundary>
      </StrictMode>,
    );
  }, options.onStartupError);
}

/** The start screen's code downloads while the session is still being asked for. Nothing that goes wrong here stops the start: the screen's own load reports it. */
function preloadStartScreen(menu: MenuEntry | undefined): void {
  preloadScreenFile(menu, document);
  // Keep a legacy declaration's preload contract. Managed screens have a separate fetch-only path.
  if (!screenModuleFor(menu)) downloadAhead(() => startMenuPreload(menu));
}

/** Kick the first import before scheduling React, but leave the outlet in charge of every render gate. */
async function loadAuthorizedStartScreen(registry: Registry, { adapter }: HostAssembly, retired: () => boolean, location = createBrowserLocation()): Promise<void> {
  const address = location.read();
  const route = address && registry.matchRoute(address.split(/[?#]/)[0] ?? '');
  if (!route || route.viaAlias) return;
  const { menu } = route;
  const module = screenModuleFor(menu);
  if (!module) return;

  const session = adapter.session();
  // Let pending session notifications and retirement run before claiming the import.
  // A skipped start leaves the declaration idle for the outlet to demand later.
  await Promise.resolve();
  const allowed = () => !retired() && address === location.read() && session === adapter.session()
    && menuAccess(registry.spaceOf(menu), menu, permission => session.user.permissions.includes(permission)).missing?.length === 0;
  if (!allowed()) return;
  downloadAhead(() => startMenuPreload(menu));
  if (allowed()) void module.load();
}

function startMenu(registry: Registry, location: PlatformLocation = createBrowserLocation()) {
  const pathname = location.read()?.split(/[?#]/)[0];
  return pathname ? registry.matchRoute(pathname)?.menu : undefined;
}

/**
 * Renders `AppRoot` with the merged slots. `options.slots` runs in this component's render on every render, so it may use React hooks
 * (keep the hook order fixed) and an assembler whose slots depend on a store returns the current slots; the three generic defaults are
 * built once per assembly and sit under the caller's slots.
 */
function HostRoot<A extends HostAssembly>({ options, assembly, registry, location }: { options: StartAppHostOptions<A>; assembly: A; registry: Registry; location: PlatformLocation | undefined }): ReactNode {
  const defaults = useMemo<PlatformSlots>(() => ({ contextBar: createElement(GlobalContextBar), boardEntry: createElement(OpenInBoardAction), topBarTools: assembly.topBarTools }), [assembly]);
  const slots: PlatformSlots = { ...defaults, ...options.slots?.(assembly) };
  return (
    <AppRoot assembly={assembly} registry={registry} queryHistory={options.queryHistory} location={location} slots={slots} spaceIdMigrations={options.spaceIdMigrations} equipmentAxes={options.equipmentAxes} productName={options.productName} mainTabs={options.mainTabs}>
      {options.children?.(assembly)}
    </AppRoot>
  );
}

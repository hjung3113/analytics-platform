import { useEffect, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { randomUuidV4 } from '@ap/contracts';
import { createBasePathLocation, usePlatform } from '@ap/kernel';
import { clearAddressStateCache, retireAddressStateSession } from '@ap/kernel/host';
import { Alert, AlertDescription, AlertTitle, Button, AlertDialog, AlertDialogContent, AlertDialogHeader, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter, AlertDialogAction } from '@ap/ui';
import { StartupPending, type HostAssemblyInput } from '@ap/app-host';
import { fetchSpaceLinks, retireFeatureSession, type FeatureApi } from '@ap/feature-bridge';
import { bootstrapHttpAdapter, type BootstrapResult, type HttpAdapterOptions, type SessionLossDetails } from '@ap/http-adapter';
import { FEATURE_API_PREFIX } from '../../scripts/real-dev-proxy.ts';
import type { AssemblyOutcome, CreateAssembly } from '#platform-assembly';
import { takeEarlySession } from './early-session';
import { afterImport, runLocalImport, type LocalImportDeps } from './local-import';
import { createEndpointInvalidation, withNoticeInvalidation } from './endpoint-invalidation';
import { attemptAddress, restoreLoginReturn, saveLoginReturn, splitAttempt, supersedeLegacyReturn } from './login-return';
import { loginNoticeMessages, loginReturnRestoreFailed, throttledMessages } from './messages';
import { platformAddressMode } from '../address-mode';

/**
 * This repo's real-server assembly (#154, http-adapter-contract §3 안 B): `vite --mode real` aliases `#platform-assembly`
 * here, and an in-house production build may point `AP_PLATFORM_ASSEMBLY` at it too. It imports no mock and nothing
 * from `src/dev/**` (ADR-0009, `check:prod-graph`).
 */

type Where = { pathname: string; search: string };

// Must match apps/platform-api/src/modules/auth/return-to.ts; the parity test guards the server's transport cap.
export const LOGIN_RETURN_TO_LIMIT = 2048;

/** Feature reads `return_to` raw, so encode it whole; long conditions travel once in this tab instead (#2195). */
export const loginHref = (where: Where, onSaveFailure?: () => void, actorId?: string): string => {
  const { rest } = splitAttempt(where.search);
  // An id with no other conditions is a login still in progress: send it again, so that login can still restore its record.
  const address = where.pathname + (rest === '' ? where.search : rest);
  let returnTo = address;
  if (actorId !== undefined || address.length > LOGIN_RETURN_TO_LIMIT) {
    const attempt = randomUuidV4();
    const bound = attemptAddress(where.pathname, attempt);
    const fits = bound.length <= LOGIN_RETURN_TO_LIMIT;
    if (fits && saveLoginReturn(attempt, where.pathname, rest, actorId)) returnTo = bound;
    else {
      // The server opens the home page for a longer address, so a path that leaves no room for the id goes alone.
      if (actorId !== undefined || !fits) returnTo = where.pathname;
      onSaveFailure?.();
    }
  } else {
    supersedeLegacyReturn();
  }
  return `/auth/login?return_to=${encodeURIComponent(returnTo)}`;
};

/** Available before bootstrap mounts a provider and after session loss; acknowledge before leaving the page. */
function acknowledgeLoginNotice({ saveFailed, uploadInterrupted }: { saveFailed: boolean; uploadInterrupted: boolean }): Promise<void> {
  const lang = document.documentElement.lang === 'en' ? 'en' : 'ko';
  const messages = loginNoticeMessages[lang];
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  return new Promise<void>(resolve => {
    root.render(
      <AlertDialog open>
        <AlertDialogContent above>
          <AlertDialogHeader>
            <AlertDialogTitle>{uploadInterrupted ? messages.uploadInterruptedTitle : messages.saveFailedTitle}</AlertDialogTitle>
            <AlertDialogDescription>
              {uploadInterrupted && messages.uploadInterrupted}
              {uploadInterrupted && saveFailed && <br />}
              {saveFailed && messages.saveFailed}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogAction onClick={() => resolve()}>{messages.continueLogin}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>,
    );
  }).finally(() => { root.unmount(); container.remove(); });
}

/** Mounted under the normal provider through the app-owned tools slot; storage failure never blocks routing. */
function LoginReturnNotice() {
  const { toast } = usePlatform();
  const announced = useRef(false);
  useEffect(() => {
    if (announced.current) return;
    announced.current = true;
    toast(loginReturnRestoreFailed, { tone: 'warning' });
  }, [toast]);
  return null;
}

/** No Kernel, no shell, no i18n provider: only `@ap/ui` parts, fixed Korean copy, the correlation id the person can read out. */
function Unavailable({ correlationId }: { correlationId: string }) {
  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-4 p-6">
      <Alert variant="destructive">
        <AlertTitle>서버에 연결할 수 없습니다</AlertTitle>
        <AlertDescription>
          문제가 계속되면 아래 번호를 담당자에게 알려 주세요.
          <br />
          <code>{correlationId}</code>
        </AlertDescription>
      </Alert>
      <Button onClick={() => window.location.reload()}>다시 시도</Button>
    </main>
  );
}

/** The rate-limit wait phrase's rounding, matching the platform copy (feature `rate-limit.ts`): `{n}초` below a minute, then rounded-up `{m}분`; a non-positive value has no phrase. */
function retryAfterPhrase(retryAfterSeconds?: number): string | undefined {
  if (retryAfterSeconds === undefined || retryAfterSeconds <= 0) return undefined;
  return retryAfterSeconds < 60 ? `${retryAfterSeconds}초` : `${Math.ceil(retryAfterSeconds / 60)}분`;
}

/** Same static shape as Unavailable for a full rate limit (#1179): the wait the server named, no countdown, no timer. */
function Throttled({ basePath, correlationId, retryAfterSeconds }: { basePath: string; correlationId: string; retryAfterSeconds?: number }) {
  const wait = retryAfterPhrase(retryAfterSeconds);
  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-4 p-6">
      <Alert variant="destructive">
        <AlertTitle>요청이 너무 많습니다</AlertTitle>
        <AlertDescription>
          {wait === undefined ? '잠시 후 다시 시도해 주세요.' : `${wait} 후 다시 시도해 주세요.`}
          <br />
          문제가 계속되면 아래 번호를 담당자에게 알려 주세요.
          <br />
          <code>{correlationId}</code>
        </AlertDescription>
      </Alert>
      <Button onClick={() => window.location.reload()}>다시 시도</Button>
      <Button asChild variant="secondary">
        <a href={basePath}>{throttledMessages.home}</a>
      </Button>
    </main>
  );
}

type Deps = {
  bootstrap: (options: HttpAdapterOptions) => Promise<BootstrapResult>;
  where: () => Where;
  /** Browser storage and Web Locks of the one-time local saved-view import; default to the page's own. */
  importEnvironment?: () => Pick<LocalImportDeps, 'storage' | 'locks'>;
  /** Opens the current address again in a new document; defaults to the browser's reload. */
  reload?: () => void;
};

const pageEnvironment = (): Pick<LocalImportDeps, 'storage' | 'locks'> => ({
  storage: window.localStorage,
  locks: typeof navigator === 'undefined' ? undefined : navigator.locks,
});

/**
 * The server saved-view store (ADR-0099) on the adapter's own transport and session. The legacy browser-local rows of the
 * signed-in actor are offered to the server once per assembly; reads wait for that one bounded attempt and never fall back to
 * the browser when it fails.
 */
function serverSavedViews(ready: Extract<BootstrapResult, { kind: 'ready' }>, environment: () => Pick<LocalImportDeps, 'storage' | 'locks'>) {
  const imported = Promise.resolve()
    .then(() => runLocalImport({ ...environment(), actorId: () => ready.adapter.session().user.id, importLocal: ready.importLocal }))
    .catch(() => undefined);
  return afterImport(ready.store, imported);
}

/** `createAssembly` with its two environment reads injected, so the branches are testable without a server. The Host passes the deployment base path (production assemblies read no Vite environment). */
export function createRealAssembly({ bootstrap, where, importEnvironment = pageEnvironment, reload = () => window.location.reload() }: Deps): (input?: Partial<Pick<HostAssemblyInput, 'basePath' | 'retireApp'>>) => Promise<AssemblyOutcome> {
  let pendingNotice: Promise<void> | undefined;
  const loginDestination = (target: Where, { actorId, uploadInterrupted = false, retire }: { actorId?: string | undefined; uploadInterrupted?: boolean; retire?: () => void } = {}): string | Promise<string> => {
    let saveFailed = false;
    const href = loginHref(target, () => { saveFailed = true; }, actorId);
    retire?.();
    if (!saveFailed && !uploadInterrupted) return href;
    pendingNotice ??= acknowledgeLoginNotice({ saveFailed, uploadInterrupted }).finally(() => { pendingNotice = undefined; });
    return pendingNotice.then(() => href);
  };
  return async ({ basePath = '/', retireApp } = {}) => {
    let ready: Extract<BootstrapResult, { kind: 'ready' }> | undefined;
    let redirecting = false;
    const leaveSession = (details?: SessionLossDetails) => {
      const target = where();
      const actor = ready?.adapter.session().user.id;
      const href = ready && actor !== undefined ? retireAddressStateSession(ready.addressStates, actor) : undefined;
      if (href === undefined && actor !== undefined) clearAddressStateCache(createBasePathLocation(basePath), actor);
      const retire = () => {
        if (ready) retireFeatureSession(ready.adapter);
        retireApp?.();
      };
      if (details?.reason === 'account-changed') {
        // The address stays as it is: a short one opens on the server for the new account, and its history copy names the old one.
        // Another user is signed in already, so the new page needs no login, return address or notice.
        try { retire(); } finally { reload(); }
        return;
      }
      const uploadInterrupted = details?.reason === 'upload-interrupted';
      const query = href?.indexOf('?') ?? -1;
      const destination = href && query >= 0
        ? loginDestination({ pathname: href.slice(0, query), search: href.slice(query) }, { actorId: actor, uploadInterrupted, retire })
        : loginDestination(target, { uploadInterrupted, retire });
      if (typeof destination === 'string') window.location.replace(destination);
      else void destination.then(href => window.location.replace(href));
    };
    const onSessionLost = (details?: SessionLossDetails) => {
      if (redirecting) return;
      redirecting = true;
      // Leave any React commit before retiring the root and starting the notice or navigation. Only the session store reports
      // `account-changed`, never from a commit: end the old account's page in that same call, before its code runs again.
      if (retireApp && details?.reason !== 'account-changed') queueMicrotask(() => leaveSession(details));
      else leaveSession(details);
    };
    const result = await bootstrap({ onSessionLost });
    if (result.kind === 'ready') {
      // startAppHost awaits this outcome before creating the router; normal route/Scope checks read the restored URL.
      const loginReturn = restoreLoginReturn(result.adapter.session().user.id);
      // One decorated adapter per bootstrap (never per render): a notice write refreshes the Home banner (#1106).
      const invalidation = createEndpointInvalidation();
      const adapter = withNoticeInvalidation(result.adapter, invalidation);
      ready = { ...result, adapter };
      const confirmSessionLoss = result.confirmSessionLoss ?? onSessionLost;
      const featureApi: FeatureApi = {
        basePath: FEATURE_API_PREFIX,
        onSessionLost: Object.assign(() => confirmSessionLoss(), { retiresFeatureSession: true } as const),
        // The session store's own answer. It changes with the confirmed end, ahead of the teardown `onSessionLost` may defer (#4342).
        isSessionOver: result.isSessionOver,
      };
      // Space → system links (#1289 node j): read with the same feature API the bridge screens use; `main.tsx` loads it once per session.
      return { adapter, topBarTools: loginReturn === 'rejected' ? <LoginReturnNotice /> : null, serverPreferences: true, savedViews: serverSavedViews(result, importEnvironment), shareSnapshots: result.shareSnapshots, addressMode: platformAddressMode(), addressStates: result.addressStates, featureApi, spaceSystems: createSpaceSystemsSource(featureApi), invalidation: { subscribe: invalidation.subscribe } };
    }
    if (result.kind === 'login') return { redirect: await loginDestination(where()) };
    if (result.kind === 'throttled') return { screen: <Throttled basePath={basePath} correlationId={result.correlationId} retryAfterSeconds={result.retryAfterSeconds} /> };
    return { screen: <Unavailable correlationId={result.correlationId} /> };
  };
}

/** The space-links source: passes the store's abort signal and session identity to the transport so a 401 binds to the session it started under. */
const createSpaceSystemsSource = (featureApi: FeatureApi) =>
  (signal?: AbortSignal, identity?: readonly unknown[]) => fetchSpaceLinks(featureApi, signal, identity);

export const createAssembly: CreateAssembly = createRealAssembly({ bootstrap: options => bootstrapHttpAdapter({ ...options, ...takeEarlySession() }), where: () => window.location });
// The bootstrap waits on the backend (up to its 30 s timeout when nothing answers): show the waiting card in the failure screen's place (#3559).
createAssembly.pendingScreen = <StartupPending />;

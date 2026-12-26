import type { AddressStateStore, PlatformAdapter, SavedViewStore, ShareSnapshotStore } from '@ap/contracts';
import { createHttpAdapter } from '../adapter.js';
import { newRequestId } from '../calls/correlation.js';
import { DEFAULT_TIMEOUT_MS } from '../calls/request-init.js';
import { createSessionStore, readBootstrap, type SessionLossDetails } from './session.js';
import { createTransport } from '../calls/transport.js';
import { createHttpSavedViews, type ImportLocal } from '../saved-views/store.js';
import { createHttpAddressStates } from '../address-states/store.js';
import { createHttpShareSnapshots } from '../share-snapshots/store.js';

export type HttpAdapterOptions = {
  fetch?: typeof fetch;
  /** Id of the first bootstrap read, when the host already sent that request (`bootstrapRequest`). Later reads use fresh ids; so does the first without it. */
  bootstrapCorrelationId?: string;
  /** Override the browser XHR factory for upload transport tests. */
  createUploadXhr?: () => XMLHttpRequest;
  /** Origin prefix of every request; `''` (default) is the same origin. */
  base?: string;
  /** `session-state` poll interval while someone is subscribed. Default 5 min. */
  pollMs?: number;
  /** Envelope and plain calls. Default 30 s. */
  timeoutMs?: number;
  /** `recordUsage`, `reportClientError`. Default 10 s. */
  fireAndForgetTimeoutMs?: number;
  /**
   * Digest of the menu declaration snapshot this web was built with, sent with menu queries and actions (contract §8). By default the
   * one the build wrote into the page. A value that is not `sha256:<64 lowercase hex>` is not sent.
   */
  declarationsDigest?: string;
  /**
   * A re-bootstrap confirmed that this session is over; called once. The host signs in again, with optional recovery guidance.
   * With `reason: 'account-changed'` another user is already signed in: the host reloads the current address instead of opening the login.
   */
  onSessionLost?: (details?: SessionLossDetails) => void;
};

export type BootstrapResult =
  /**
   * `store` and `importLocal` share the adapter's transport, session and CSRF token (ADR-0099). `importLocal` is not part of the
   * `SavedViewStore` port: only the real assembly's one-time browser-local import calls it.
   * `bootstrapHttpAdapter` provides `confirmSessionLoss` so the host can report an independent authentication failure,
   * which may belong to an earlier sign-in. It starts the store's shared re-check and returns at once: `onSessionLost`
   * follows only when the server answers that a login is needed or answers for another user. Other injected bootstrap implementations may omit it.
   * `isSessionOver` reads the session store's own answer: true from the moment the end is confirmed, before `onSessionLost` runs, and for good.
   * A host that sends requests of its own under this session asks it before each one. Other bootstrap implementations may omit it too.
   */
  | { kind: 'ready'; adapter: PlatformAdapter; store: SavedViewStore; importLocal: ImportLocal; shareSnapshots: ShareSnapshotStore; addressStates: AddressStateStore; confirmSessionLoss?: () => void; isSessionOver?: () => boolean }
  | { kind: 'login' }
  | { kind: 'unavailable'; correlationId: string }
  /** 429: the rate limit is full. `retryAfterSeconds` is the server's `Retry-After` when it sent a parseable delay in seconds (#1179). */
  | { kind: 'throttled'; correlationId: string; retryAfterSeconds?: number };

/** The digest `menuDeclarationSnapshotPlugin` (`@ap/contracts/build`) wrote into the page. None on a dev server or in a page of an older build. */
const pageDigest = (): string | undefined => globalThis.document?.querySelector<HTMLMetaElement>('meta[name="ap-declarations"]')?.content;

/**
 * Reads `GET /api/v1/platform/bootstrap` and, when it answers, returns the adapter. Never rejects: the host picks
 * the screen from `kind` (contract §3).
 */
export async function bootstrapHttpAdapter(options: HttpAdapterOptions = {}): Promise<BootstrapResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  try {
    const transport = createTransport({
      fetch: options.fetch ?? ((input, init) => globalThis.fetch(input, init)),
      base: options.base ?? '',
      createUploadXhr: options.createUploadXhr,
    });
    const read = await readBootstrap(transport, timeoutMs, options.bootstrapCorrelationId);
    if (read.kind === 'login') return { kind: 'login' };
    if (read.kind === 'throttled') {
      const retryAfterSeconds = read.retryAfterSeconds;
      return { kind: 'throttled', correlationId: read.correlationId, ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }) };
    }
    if (read.kind === 'failed') return { kind: 'unavailable', correlationId: read.correlationId || newRequestId() };
    const store = createSessionStore(read.payload, { transport, pollMs: options.pollMs ?? 300_000, timeoutMs, onSessionLost: options.onSessionLost });
    const context = { base: options.base ?? '', transport, store, timeoutMs, fireAndForgetTimeoutMs: options.fireAndForgetTimeoutMs ?? 10_000, declarationsDigest: options.declarationsDigest ?? pageDigest() };
    const adapter = createHttpAdapter(context);
    const savedViews = createHttpSavedViews(context);
    return {
      kind: 'ready', adapter, store: savedViews.store, importLocal: savedViews.importLocal,
      shareSnapshots: createHttpShareSnapshots(context),
      addressStates: createHttpAddressStates(context),
      confirmSessionLoss: () => { void store.recheck(); },
      isSessionOver: () => store.generation() === null,
    };
  } catch {
    return { kind: 'unavailable', correlationId: newRequestId() };
  }
}

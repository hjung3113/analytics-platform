import type { PublishedMetric, Session } from '@ap/contracts';
import { parseJson, type Transport } from '../calls/transport.js';
import { toBootstrap, toSessionVersion, type BootstrapPayload } from '../validate.js';

export const BOOTSTRAP_PATH = '/api/v1/platform/bootstrap';
export const SESSION_STATE_PATH = '/api/v1/platform/session-state';

/** Waits after a failed re-check: 5 s, 30 s, then 5 min (contract §4). */
const BACKOFF_MS = [5_000, 30_000, 300_000] as const;

export type BootstrapRead =
  | { kind: 'ok'; payload: BootstrapPayload }
  | { kind: 'login' }
  | { kind: 'throttled'; correlationId: string; retryAfterSeconds?: number }
  | { kind: 'failed'; correlationId: string };

export type SessionLossDetails = { reason?: 'upload-interrupted' };
export const UPLOAD_INTERRUPTED = { reason: 'upload-interrupted' } as const satisfies SessionLossDetails;

/** One `GET bootstrap`, under a fresh id unless one is given. Never rejects: every failure is a value. */
export async function readBootstrap(transport: Transport, timeoutMs: number, correlationId?: string): Promise<BootstrapRead> {
  const raw = await transport.send({ method: 'GET', path: BOOTSTRAP_PATH, timeoutMs, correlationId });
  if (raw.kind === 'redirect' || (raw.kind === 'response' && raw.status === 401)) return { kind: 'login' };
  // 429: the rate limit is full — the host shows the wait instead of the "server unreachable" screen (#1179).
  if (raw.kind === 'response' && raw.status === 429) {
    const retryAfterSeconds = raw.retryAfterSeconds;
    return { kind: 'throttled', correlationId: raw.correlationId, ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }) };
  }
  if (raw.kind === 'response' && raw.ok) {
    const parsed = parseJson(raw.text);
    const payload = parsed.ok ? toBootstrap(parsed.value) : null;
    return payload ? { kind: 'ok', payload } : { kind: 'failed', correlationId: raw.correlationId };
  }
  // `aborted` needs a Kernel signal and bootstrap sends none.
  return { kind: 'failed', correlationId: raw.kind === 'aborted' ? '' : raw.correlationId };
}

export type SessionStoreConfig = {
  transport: Transport;
  pollMs: number;
  timeoutMs: number;
  onSessionLost?: (details?: SessionLossDetails) => void;
};

/**
 * Whose session the cookie holds. A 401 leaves that open until the server answers one bootstrap read, so whoever sends
 * requests of its own reads this first (contract §6).
 */
export type SessionCheck = Readonly<{
  /** `checking` until the server answers; `failed` when it gave no answer, until a retry does; `lost` after a login answer. */
  state: 'confirmed' | 'checking' | 'failed' | 'lost';
  /** Moves with `sessionVersion`: another account, permissions or Scope. A new CSRF token alone does not move it. */
  revision: number;
  /** Number of checks started, so a request can tell that one ran while it was in flight. */
  started: number;
  /** Resolves when the running check ends, whatever its result; already resolved when none runs. Never rejects. */
  settled: Promise<void>;
}>;

export type SessionStore = {
  session(): Session;
  publishedMetrics(): readonly PublishedMetric[];
  defaultRangeTo(): string | null;
  /** In-memory only: never written to storage. Replaced by every successful bootstrap. */
  csrfToken(): string;
  /** Revision of the live session and its CSRF token, or null after confirmed loss. */
  generation(): number | null;
  check(): SessionCheck;
  subscribe(onChange: () => void): () => void;
  beginUpload(): () => void;
  /**
   * Starts a re-check (single-flight). `onChange` or `onSessionLost` is the observable result; a server answer or a
   * throwing listener never rejects it, only an internal bug does. A caller can add a reason to a pending check.
   */
  recheck(details?: SessionLossDetails): Promise<void>;
};

export function createSessionStore(initial: BootstrapPayload, config: SessionStoreConfig): SessionStore {
  const { transport, pollMs, timeoutMs, onSessionLost } = config;
  const listeners = new Set<() => void>();
  let session = initial.session;
  let sessionVersion = initial.sessionVersion;
  let csrfToken = initial.csrfToken;
  const publishedMetrics = initial.publishedMetrics;
  const defaultRangeTo = initial.defaultRangeTo;

  let generation: number | null = 0;
  let revision = 0;
  let checksStarted = 0;
  /** From the start of a check until the server confirms the session; a failed check leaves it set. */
  let unconfirmed = false;
  let inflight: Promise<void> | null = null;
  let pendingLossReason: SessionLossDetails['reason'];
  let uploadsInFlight = 0;
  let failures = 0;
  let blockedUntil = 0;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  let polling = false;

  const stopTimers = () => {
    if (retryTimer !== null) clearTimeout(retryTimer);
    if (pollTimer !== null) clearTimeout(pollTimer);
    retryTimer = null;
    pollTimer = null;
  };

  // A throwing `onChange` listener must not stop the others or turn the re-check into a rejection; the browser still
  // reports it (`reportError`). Anything else that throws in a re-check stays visible as a rejection.
  const notify = () => {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch (error) {
        globalThis.reportError?.(error);
      }
    }
  };

  /** Only a login answer to the store's own bootstrap read gets here (contract §6). */
  const endSession = () => {
    generation = null;
    stopTimers();
    const reason = uploadsInFlight > 0 ? UPLOAD_INTERRUPTED.reason : pendingLossReason;
    pendingLossReason = undefined;
    // Same isolation as notify(): a throwing consumer callback is reported, never a rejection of recheck().
    try {
      if (reason === undefined) onSessionLost?.();
      else onSessionLost?.({ reason });
    } catch (error) {
      globalThis.reportError?.(error);
    }
  };

  const scheduleRetry = (delay: number) => {
    if (listeners.size === 0) return;
    if (retryTimer !== null) clearTimeout(retryTimer);
    retryTimer = setTimeout(() => {
      retryTimer = null;
      void recheck();
    }, delay);
  };

  const run = async () => {
    const read = await readBootstrap(transport, timeoutMs);
    if (generation === null) return;
    if (read.kind === 'login') {
      endSession();
      return;
    }
    if (read.kind === 'failed' || read.kind === 'throttled') {
      const delay = BACKOFF_MS[Math.min(failures, BACKOFF_MS.length - 1)] ?? BACKOFF_MS[0];
      failures += 1;
      blockedUntil = Date.now() + delay;
      scheduleRetry(delay);
      return;
    }
    failures = 0;
    blockedUntil = 0;
    unconfirmed = false;
    pendingLossReason = undefined;
    const revisionChanged = read.payload.sessionVersion !== sessionVersion;
    if (revisionChanged || read.payload.csrfToken !== csrfToken) generation += 1;
    // The token follows the cookie session, not the session content (contract §3 identity rule 2).
    csrfToken = read.payload.csrfToken;
    if (revisionChanged) {
      revision += 1;
      session = read.payload.session;
      sessionVersion = read.payload.sessionVersion;
      notify();
    }
  };

  function recheck(details?: SessionLossDetails): Promise<void> {
    if (generation === null) return Promise.resolve();
    pendingLossReason ??= details?.reason;
    if (inflight) return inflight;
    if (Date.now() < blockedUntil) return Promise.resolve();
    // This check takes the place of a queued retry; left alone, the retry would ask again right after it.
    if (retryTimer !== null) clearTimeout(retryTimer);
    retryTimer = null;
    unconfirmed = true;
    checksStarted += 1;
    inflight = run().finally(() => {
      inflight = null;
    });
    return inflight;
  }

  const poll = async () => {
    pollTimer = null;
    polling = true;
    try {
      const raw = await transport.send({ method: 'GET', path: SESSION_STATE_PATH, timeoutMs });
      if (raw.kind === 'redirect' || (raw.kind === 'response' && raw.status === 401)) {
        await recheck();
      } else if (raw.kind === 'response' && raw.ok) {
        const parsed = parseJson(raw.text);
        const remote = parsed.ok ? toSessionVersion(parsed.value) : null;
        if (remote !== null && remote !== sessionVersion) await recheck();
      }
      // A failed poll is not an event: the next interval tries again.
    } finally {
      polling = false;
      if (listeners.size > 0) startPolling();
    }
  };

  function startPolling() {
    if (generation === null || pollTimer !== null || polling) return;
    pollTimer = setTimeout(() => void poll(), pollMs);
  }

  const check = (): SessionCheck => {
    const ignore = () => undefined;
    let state: SessionCheck['state'] = 'confirmed';
    if (generation === null) state = 'lost';
    else if (inflight !== null) state = 'checking';
    else if (unconfirmed) state = 'failed';
    return { state, revision, started: checksStarted, settled: inflight?.then(ignore, ignore) ?? Promise.resolve() };
  };

  return {
    session: () => session,
    publishedMetrics: () => publishedMetrics,
    defaultRangeTo: () => defaultRangeTo,
    csrfToken: () => csrfToken,
    generation: () => generation,
    check,
    beginUpload() {
      uploadsInFlight += 1;
      return () => { uploadsInFlight -= 1; };
    },
    recheck,
    subscribe(onChange) {
      // A fresh wrapper per call so subscribing the same function twice keeps two independent entries.
      const entry = () => onChange();
      listeners.add(entry);
      startPolling();
      // A check that failed while nothing listened scheduled no retry: the first listener takes it over.
      if (generation !== null && failures > 0 && retryTimer === null && inflight === null) scheduleRetry(Math.max(0, blockedUntil - Date.now()));
      return () => {
        if (!listeners.delete(entry)) return;
        if (listeners.size === 0) stopTimers();
      };
    },
  };
}

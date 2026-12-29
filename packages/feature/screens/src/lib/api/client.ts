import { SESSION_ACTOR_HEADER } from '@ap/feature-shared';
import { mintIdempotencyKey } from './idempotency';
import { LazyApiParser } from './lazy-parser';
import {
  ApiError,
  type ApiErrorEnvelope,
  ApiParseError,
  type ApiParseIssue,
  type RateLimitInfo,
  parseRetryAfter,
} from './types';

export interface ApiClientOptions {
  body?: unknown;
  /**
   * Multipart body. When set, `body` is ignored and Content-Type is NOT set
   * (browser fills in `multipart/form-data; boundary=...`). Used by
   * POST /attachments (PLAN-22 C5).
   */
  formData?: FormData;
  idempotencyKey?: string;
  ifMatch?: string;
  ifNoneMatch?: string;
  signal?: AbortSignal;
  headers?: Record<string, string>;
  /** Suppress unauthorized handling if this operation's originating session ended. */
  isSessionCurrent?: () => boolean;
}

export interface ApiResponse<T> {
  status: number;
  data: T;
  etag: string | undefined;
  requestId: string | undefined;
  rateLimit?: RateLimitInfo;
  retryAfterSeconds?: number;
}

// PUT is intentionally excluded: the locked API contract auto-mints Idempotency-Key
// only for POST/PATCH/DELETE. Include PUT explicitly if a future endpoint opts in.

/** One session's transport. Never changed after it is configured, so a request keeps the one it started under. */
type Transport = Readonly<{
  basePath: string;
  /** Actor id of this session, sent with every request: only the server can compare it with the cookie (#4342). */
  actorId: string | null;
  onUnauthorized: (() => void) | undefined;
  isSessionCurrent: () => boolean;
  /** Asked before each send. Once the session is over nothing is sent, and a call ends like one the server refused (#4342). */
  isSessionOver: () => boolean;
  /** A newer session generation took over: a read that answers this one late no longer reaches its caller. */
  isSuperseded: () => boolean;
}>;

function createTransport(config: {
  basePath: string;
  actorId?: string | null;
  onUnauthorized?: () => void;
  isSessionCurrent?: () => boolean;
  isSessionOver?: () => boolean;
  isSuperseded?: () => boolean;
}): Transport {
  return {
    basePath: config.basePath,
    actorId: config.actorId ?? null,
    onUnauthorized: config.onUnauthorized,
    isSessionCurrent: config.isSessionCurrent ?? (() => true),
    isSessionOver: config.isSessionOver ?? (() => false),
    isSuperseded: config.isSuperseded ?? (() => false),
  };
}

/** The mounted session's transport: what a new request, link or save binds to. */
let mounted = createTransport({ basePath: '' });
let sessionVersion = 0;
const sessionListeners = new Set<() => void>();

/** Use for completion effects that belong to the exact session generation hosting the screen. */
export function captureApiSession(): () => boolean {
  return mounted.isSessionCurrent;
}

/** Use for a command that may finish in a newer generation for the same user while both sessions remain open. */
export function captureApiSessionUser(): () => boolean {
  const origin = mounted;
  return () => mounted.actorId === origin.actorId && !origin.isSessionOver() && !mounted.isSessionOver();
}

/** Subscribe to session generation changes triggered by {@link configureApiClient}. */
export function subscribeApiSession(listener: () => void): () => void {
  sessionListeners.add(listener);
  return () => {
    sessionListeners.delete(listener);
  };
}

/** Monotonic version incremented whenever {@link configureApiClient} switches to a different session. */
export function getApiSessionVersion(): number {
  return sessionVersion;
}

/** Whether the currently configured transport belongs to an active, non-retired session. */
export function isApiSessionActive(): boolean {
  return mounted.isSessionCurrent() && !mounted.isSessionOver() && !mounted.isSuperseded();
}

/** The bridge configures the transport for the mounted feature session. */
export function configureApiClient(config: Parameters<typeof createTransport>[0]): void {
  const previous = mounted;
  const next = createTransport(config);
  mounted = next;
  const sessionChanged =
    !previous.isSessionCurrent() ||
    previous.isSessionOver() ||
    previous.isSuperseded() ||
    previous.actorId !== next.actorId ||
    previous.basePath !== next.basePath;
  if (sessionChanged) {
    sessionVersion += 1;
    for (const listener of [...sessionListeners]) listener();
  }
}

/** An API path prefixed with the configured base path, for links the browser follows itself (e.g. downloads). */
export function apiHref(path: string): string {
  return mounted.basePath + path;
}

const MUTATION_METHODS = new Set(['POST', 'PATCH', 'DELETE']);

/**
 * Structural parser contract for {@link apiRequest}: any Zod schema satisfies
 * it (its `parse` method matches), and plain `(data: unknown) => T` functions
 * work too.
 */
export type ApiParser<T> = ((data: unknown) => T) | { parse(data: unknown): T };

/** Raw transport outcome before any success-payload typing is applied. */
interface RawApiResponse {
  status: number;
  /** 304: body was not sent; `text` is undefined and must not be parsed. */
  notModified: boolean;
  /**
   * Unparsed success body. JSON decoding is deferred to the adapters so a
   * non-JSON 2xx body can surface as a TYPED error from `apiRequest` while
   * `apiClient` keeps its historical behavior.
   */
  text: string | undefined;
  etag: string | undefined;
  requestId: string | undefined;
  rateLimit?: RateLimitInfo;
  retryAfterSeconds?: number;
}

/**
 * The one place that talks to the network: headers, idempotency, fetch,
 * 304 short-circuit, error-envelope handling. Both {@link apiClient} and
 * {@link apiRequest} are thin adapters over this.
 */
async function sendRequest(
  method: string,
  path: string,
  opts: ApiClientOptions,
  transport: Transport = mounted,
): Promise<RawApiResponse> {
  const upper = method.toUpperCase();
  if (transport.isSessionOver()) {
    opts.signal?.throwIfAborted();
    throw new ApiError(401, { code: 'auth.session_invalid', message: 'The session of this page is over' });
  }
  const headers: Record<string, string> = { Accept: 'application/json', ...opts.headers };
  if (transport.actorId !== null) {
    // Header names ignore case: a caller's other spelling would be sent beside this one and joined to it.
    for (const name of Object.keys(headers)) {
      if (name.toLowerCase() === SESSION_ACTOR_HEADER.toLowerCase()) delete headers[name];
    }
    headers[SESSION_ACTOR_HEADER] = transport.actorId;
  }

  // Only JSON bodies set Content-Type; multipart leaves it to the browser
  // so it can append the boundary parameter.
  if (opts.formData === undefined && opts.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  if (MUTATION_METHODS.has(upper)) {
    headers['Idempotency-Key'] = opts.idempotencyKey ?? mintIdempotencyKey();
  }
  if (opts.ifMatch) headers['If-Match'] = opts.ifMatch;
  if (opts.ifNoneMatch) headers['If-None-Match'] = opts.ifNoneMatch;

  const fetchInit: RequestInit = {
    method: upper,
    headers,
    credentials: 'include',
  };
  const { signal } = opts;
  if (signal != null) fetchInit.signal = signal;
  if (opts.formData !== undefined) {
    fetchInit.body = opts.formData;
  } else if (opts.body !== undefined) {
    fetchInit.body = JSON.stringify(opts.body);
  }
  // A superseded generation's read never settles, so its result cannot reach the next generation's cache. A write
  // always settles: the server may have committed it, and the caller's compensation, refetch and rollback hang on the
  // result. Every POST here writes, so only the safe methods count as reads. A request its caller aborted still rejects.
  const isRead = upper === 'GET' || upper === 'HEAD';
  const isDropped = () => isRead && transport.isSuperseded() && !signal?.aborted;
  const never = () => new Promise<never>(() => {});
  let res: Response;
  try {
    res = await fetch(transport.basePath + path, fetchInit);
  } catch (error) {
    if (isDropped()) return never();
    throw error;
  }
  if (isDropped()) return never();

  const etag = res.headers.get('etag') ?? undefined;
  const requestId = res.headers.get('x-request-id') ?? undefined;
  const { rateLimit, retryAfterSeconds } = parseRateLimitHeaders(res.headers);

  if (res.status === 304) {
    const base: RawApiResponse = {
      status: 304,
      notModified: true,
      text: undefined,
      etag,
      requestId,
    };
    if (rateLimit) base.rateLimit = rateLimit;
    if (retryAfterSeconds !== undefined) base.retryAfterSeconds = retryAfterSeconds;
    return base;
  }

  // A file download (`Content-Disposition: attachment`) is never an API success body, whatever its
  // Content-Type: refuse it before reading, for both adapters (#2049).
  if (res.ok && isAttachmentDisposition(res.headers.get('content-disposition'))) {
    void res.body?.cancel().catch(() => undefined);
    throw new ApiParseError(res.status, endpointOf(upper, path), [], requestId);
  }

  let text: string;
  try {
    text = await res.text();
  } catch (error) {
    if (isDropped()) return never();
    throw error;
  }
  if (isDropped()) return never();

  if (!res.ok) {
    if (res.status === 401 && !signal?.aborted && transport.isSessionCurrent() && (opts.isSessionCurrent?.() ?? true)) {
      transport.onUnauthorized?.();
    }
    // Error envelopes are decoded here. A non-JSON error body (a proxy's HTML
    // or plain-text page) falls back to the generic envelope below, so the
    // ApiError keeps the real status instead of a status-less SyntaxError.
    let errorData: unknown;
    try {
      errorData = text ? (JSON.parse(text) as unknown) : undefined;
    } catch {
      errorData = undefined;
    }
    const envelope: ApiErrorEnvelope =
      errorData && typeof errorData === 'object' && 'code' in errorData
        ? (errorData as ApiErrorEnvelope)
        : { code: 'internal.unexpected', message: `HTTP ${res.status}` };
    throw new ApiError(res.status, envelope, requestId, rateLimit, retryAfterSeconds);
  }

  const base: RawApiResponse = {
    status: res.status,
    notModified: false,
    text,
    etag,
    requestId,
  };
  if (rateLimit) base.rateLimit = rateLimit;
  if (retryAfterSeconds !== undefined) base.retryAfterSeconds = retryAfterSeconds;
  return base;
}

/** `METHOD /path` without the query string: the endpoint label of an {@link ApiParseError}. */
function endpointOf(method: string, path: string): string {
  const query = path.indexOf('?');
  return `${method} ${query === -1 ? path : path.slice(0, query)}`;
}

/** Whether a Content-Disposition value has the `attachment` disposition type (case-insensitive, RFC 6266). */
function isAttachmentDisposition(value: string | null): boolean {
  return value !== null && /^\s*attachment\s*(;|$)/i.test(value);
}

function rawToResponse<T>(raw: RawApiResponse, data: T): ApiResponse<T> {
  const base: ApiResponse<T> = {
    status: raw.status,
    data,
    etag: raw.etag,
    requestId: raw.requestId,
  };
  if (raw.rateLimit) base.rateLimit = raw.rateLimit;
  if (raw.retryAfterSeconds !== undefined) base.retryAfterSeconds = raw.retryAfterSeconds;
  return base;
}

/**
 * Extracts only issue paths and machine codes from a parser failure. Zod
 * issues carry the offending values inside their messages, so the messages
 * themselves are dropped — response payload values never surface in the
 * thrown error. Non-Zod parser exceptions yield an empty issue list.
 */
function parseIssuesFrom(cause: unknown): ApiParseIssue[] {
  if (!(cause instanceof Error)) return [];
  const issues = (cause as { issues?: unknown }).issues;
  if (!Array.isArray(issues)) return [];
  const out: ApiParseIssue[] = [];
  for (const issue of issues) {
    if (issue && typeof issue === 'object') {
      const { path, code } = issue as { path?: unknown; code?: unknown };
      out.push({
        path: Array.isArray(path) ? path.map(String) : [],
        code: typeof code === 'string' ? code : 'custom',
      });
    }
  }
  return out;
}

type LoadedParser<T> = { ok: true; parser: ApiParser<T> } | { ok: false; error: unknown };

/** Never rejects: the request can fail first, and nobody reads the load then. */
const settledLoad = <T>(source: LazyApiParser<T>): Promise<LoadedParser<T>> =>
  source.load().then((parser) => ({ ok: true, parser }), (error: unknown) => ({ ok: false, error }));

/** The wait of one caller: its abort ends it at once, while the file goes on loading for the others. */
async function unlessAborted<T>(wait: Promise<T>, signal: AbortSignal | null | undefined): Promise<T> {
  if (signal == null) return wait;
  signal.throwIfAborted();
  let stop!: () => void;
  const aborted = new Promise<never>((_resolve, reject) => {
    stop = () => reject(signal.reason);
    signal.addEventListener('abort', stop, { once: true });
  });
  try {
    return await Promise.race([wait, aborted]);
  } finally {
    signal.removeEventListener('abort', stop);
  }
}

/**
 * GET/POST/... with REQUIRED runtime validation of the success payload.
 * Performs the same request, headers, and error-envelope handling as
 * {@link apiClient}; on a 2xx non-304 response it runs `parser.parse(data)`
 * and throws {@link ApiParseError} (a subclass of ApiError) when the payload
 * does not match. 304 responses skip parsing (`data` undefined, as today).
 * A Zod schema satisfies `parser` structurally; plain functions work too.
 *
 * New product endpoints MUST use this (see
 * `lib/api/api-unparsed-allowlist.txt` for the audited legacy exceptions).
 */
export async function apiRequest<T>(
  method: 'GET',
  path: string,
  parser: LazyApiParser<T>,
  opts?: ApiClientOptions,
): Promise<ApiResponse<T>>;
export async function apiRequest<T>(
  method: string,
  path: string,
  parser: ApiParser<T>,
  opts?: ApiClientOptions,
): Promise<ApiResponse<T>>;
export async function apiRequest<T>(
  method: string,
  path: string,
  source: ApiParser<T> | LazyApiParser<T>,
  opts: ApiClientOptions = {},
): Promise<ApiResponse<T>> {
  const transport = mounted;
  const loading = source instanceof LazyApiParser ? settledLoad(source) : undefined;
  const raw = await sendRequest(method, path, opts, transport);
  if (raw.notModified) return rawToResponse(raw, undefined as T);

  let parser = source as ApiParser<T>;
  if (loading !== undefined) {
    // The wait for the file is part of the read: a caller gone or a generation replaced meanwhile ends as it does during the request.
    const loaded = await unlessAborted(loading, opts.signal);
    // The file can win the race in the turn the caller aborts.
    opts.signal?.throwIfAborted();
    if (transport.isSuperseded()) return new Promise<never>(() => {});
    if (!loaded.ok) throw loaded.error;
    parser = loaded.parser;
  }
  const parse = typeof parser === 'function' ? parser : (input: unknown) => parser.parse(input);
  const endpoint = endpointOf(method.toUpperCase(), path);
  let json: unknown;
  try {
    json = raw.text ? (JSON.parse(raw.text) as unknown) : undefined;
  } catch {
    // A 2xx body that is not JSON (HTML error page, truncated body): typed
    // error, no body text in the message.
    throw new ApiParseError(raw.status, endpoint, [], raw.requestId);
  }
  let data: T;
  try {
    data = parse(json);
  } catch (cause) {
    throw new ApiParseError(raw.status, endpoint, parseIssuesFrom(cause), raw.requestId);
  }
  return rawToResponse(raw, data);
}

/**
 * @deprecated Use {@link apiRequest} with a shared schema; see
 * `lib/api/api-unparsed-allowlist.txt`. Kept only for legacy endpoints that
 * have not migrated yet — it trusts the network (`data as T`) and MUST NOT be
 * called from new product endpoints.
 */
export async function apiClient<T = unknown>(
  method: string,
  path: string,
  opts: ApiClientOptions = {},
): Promise<ApiResponse<T>> {
  const raw = await sendRequest(method, path, opts);
  if (raw.notModified) return rawToResponse(raw, undefined as T);
  const data = raw.text ? (JSON.parse(raw.text) as unknown) : undefined;
  return rawToResponse(raw, data as T);
}

// Parses fastify @fastify/rate-limit response headers.
// `x-ratelimit-reset` is unix epoch seconds; `retry-after` is delta-seconds.
// All four headers must be present and integer-parseable for rateLimit to be populated;
// otherwise the field is omitted (callers fall back to generic copy).
function parseRateLimitHeaders(headers: Headers): {
  rateLimit?: RateLimitInfo;
  retryAfterSeconds?: number;
} {
  const limit = parseIntHeader(headers.get('x-ratelimit-limit'));
  const remaining = parseIntHeader(headers.get('x-ratelimit-remaining'));
  const reset = parseIntHeader(headers.get('x-ratelimit-reset'));
  const retryAfter = parseRetryAfter(headers.get('retry-after'));

  const rateLimit: RateLimitInfo | undefined =
    limit !== undefined && remaining !== undefined && reset !== undefined
      ? { limit, remaining, resetAt: new Date(reset * 1000) }
      : undefined;

  const result: { rateLimit?: RateLimitInfo; retryAfterSeconds?: number } = {};
  if (rateLimit) result.rateLimit = rateLimit;
  if (retryAfter !== undefined) result.retryAfterSeconds = retryAfter;
  return result;
}

function parseIntHeader(raw: string | null): number | undefined {
  if (raw == null) return undefined;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) ? n : undefined;
}

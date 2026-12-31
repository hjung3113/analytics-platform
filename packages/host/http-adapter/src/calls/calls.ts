import { isRecord, PORT_ERROR_CODES, PortError, UPLOAD_RELOGIN_REQUIRED, type ActionResponse, type ApiResponse, type MenuAction, type MenuQueryResponse, type PortErrorCode, type UploadedFile, type UploadFileResponse } from '@ap/contracts';
import { newRequestId } from './correlation.js';
import { abortError, parseJson, type Parsed, type Raw, type SendRequest, type Transport } from './transport.js';
import { UPLOAD_INTERRUPTED, type SessionStore } from '../session/session.js';
import type { Answer } from '../answers.js';
import { safeMessage, toActionResponse, toEnvelope, toUploadResponse } from '../validate.js';

/**
 * A transport failure of a non-envelope or fire-and-forget method. `code` is one of the short strings of contract §2.1
 * (`client_timeout`, `network_error`, `session_expired`, `http_<status>`, `invalid_response`) and is all it carries:
 * no URL, body or stack reaches the screen (#101). Never named `AbortError`.
 */
export class TransportError extends Error {
  constructor(readonly code: string, readonly correlationId: string) {
    super(code);
    this.name = 'TransportError';
  }
}

export type CallContext = {
  transport: Transport;
  store: SessionStore;
  timeoutMs: number;
  fireAndForgetTimeoutMs: number;
};

type CallOptions = {
  signal?: AbortSignal;
  /** State-changing POST: sends `X-CSRF-Token`; a 403 re-bootstraps to refresh it, the call is not resent. */
  csrf?: boolean;
  headers?: Record<string, string>;
  correlationId?: string;
  keepalive?: boolean;
  timeoutMs?: number;
  /** Identifies a route's pre-write schema rejection for a compatibility retry. */
  commandSchemaRejectionMessage?: string;
};

type Fail = { code: string; correlationId: string };

/** Every adapter and store call leaves here. Once the session is over nothing is sent; the call ends like one the server refused. */
async function send(context: CallContext, request: Omit<SendRequest, 'timeoutMs'>, options: CallOptions): Promise<Raw> {
  if (context.store.generation() === null) {
    const correlationId = options.correlationId ?? newRequestId();
    return options.signal?.aborted ? { kind: 'aborted' } : { kind: 'response', status: 401, ok: false, text: '', correlationId };
  }
  const headers = { ...request.headers, ...(options.csrf ? { 'X-CSRF-Token': context.store.csrfToken() } : {}), ...options.headers };
  const raw = await context.transport.send({
    ...request,
    headers,
    signal: options.signal,
    timeoutMs: options.timeoutMs ?? context.timeoutMs,
    correlationId: options.correlationId,
    keepalive: options.keepalive,
  });
  if (raw.kind === 'redirect' || (raw.kind === 'response' && raw.status === 401)) {
    void context.store.recheck(request.formData ? UPLOAD_INTERRUPTED : undefined);
  } else if (options.csrf && raw.kind === 'response' && raw.status === 403) {
    void context.store.recheck();
  }
  return raw;
}

/** Only the upload caller stops waiting. The shared check still updates the session store. */
async function waitForUploadRecheck(pending: Promise<void>, signal?: AbortSignal): Promise<void> {
  if (!signal) return pending;
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(abortError());
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
  });
  try {
    await Promise.race([pending, aborted]);
  } finally {
    if (onAbort) signal.removeEventListener('abort', onAbort);
  }
}

/** The short code of a failure that is not a usable 2xx; null when the response is a 2xx to be read. */
function failure(raw: Raw): Fail | null {
  switch (raw.kind) {
    case 'timeout':
      return { code: 'client_timeout', correlationId: raw.correlationId };
    case 'network':
      return { code: 'network_error', correlationId: raw.correlationId };
    case 'redirect':
      return { code: 'session_expired', correlationId: raw.correlationId };
    case 'aborted':
      return null;
    case 'response':
      if (raw.status === 401) return { code: 'session_expired', correlationId: raw.correlationId };
      return raw.ok ? null : { code: `http_${raw.status}`, correlationId: raw.correlationId };
  }
}

function body(raw: Raw): Parsed {
  return raw.kind === 'response' ? parseJson(raw.text) : { ok: false };
}

/**
 * Envelope methods (06 §19) never reject; the only exception is Kernel cancellation, which the Kernel discards.
 * Every failure becomes an `error`/`timeout` envelope with a short code (contract §2.1).
 */
async function sendEnvelope<T>(context: CallContext, request: Omit<SendRequest, 'timeoutMs'>, options: CallOptions, includeRateLimitCapacity: boolean): Promise<MenuQueryResponse<T>> {
  const raw = await send(context, request, options);
  if (raw.kind === 'aborted') throw abortError();
  const converted = (outcome: 'error' | 'timeout', message: string, correlationId: string): ApiResponse<T> =>
    ({ outcome, data: null, assessments: [], trust: null, correlationId, message });
  const failed = failure(raw);
  if (failed) {
    const result = converted(raw.kind === 'timeout' ? 'timeout' : 'error', failed.code, failed.correlationId);
    const transient = raw.kind === 'timeout' || raw.kind === 'network'
      || (raw.kind === 'response' && (raw.status === 429 || raw.status === 504 || (raw.status === 503 && raw.retryAfterSeconds !== undefined)));
    const capacity = includeRateLimitCapacity && raw.kind === 'response' && raw.status === 429
      ? { reason: 'rate_limit' as const, ...(raw.retryAfterSeconds === undefined ? {} : { retryAfterSeconds: raw.retryAfterSeconds }) }
      : undefined;
    return {
      ...result,
      ...(transient ? { recovery: { retryable: true } } : {}),
      ...(capacity ? { capacity } : {}),
    };
  }
  const correlationId = raw.kind === 'response' ? raw.correlationId : '';
  const parsed = body(raw);
  if (!parsed.ok) return converted('error', 'invalid_response', correlationId);
  const envelope = toEnvelope(parsed.value);
  return envelope ? (envelope as ApiResponse<T>) : converted('error', 'invalid_envelope', correlationId);
}

export async function envelopeCall<T>(context: CallContext, request: Omit<SendRequest, 'timeoutMs'>, options: CallOptions = {}): Promise<ApiResponse<T>> {
  return sendEnvelope<T>(context, request, options, false);
}

/** Menu query envelope call: carries the adapter-derived HTTP 429 `capacity` signal alongside the ordinary envelope. */
export async function menuQueryCall<T>(context: CallContext, request: Omit<SendRequest, 'timeoutMs'>, options: CallOptions = {}): Promise<MenuQueryResponse<T>> {
  return sendEnvelope<T>(context, request, options, true);
}

/**
 * The write envelope. A reply that is not a well-formed `ActionResponse` of a 2xx — network, timeout, 5xx, any other
 * status, bad JSON — leaves the write's effect unknown, so it is `unknown` (never `error`, which means "answered and
 * changed nothing", checklist §2). Only the server's own judged answer is passed through. An upload names its `file`.
 */
export async function actionCall(context: CallContext, request: Omit<SendRequest, 'timeoutMs'>, action: MenuAction, signal?: AbortSignal, timeoutMs?: number, file?: Answer<UploadedFile>): Promise<ActionResponse<unknown> & Pick<UploadFileResponse, 'capacity'>> {
  const headers: Record<string, string> = { 'Idempotency-Key': action.idempotencyKey };
  if (action.expectedVersion !== undefined) headers['If-Match'] = action.expectedVersion;
  const raw = await send(context, request, { signal, csrf: true, headers, ...(timeoutMs === undefined ? {} : { timeoutMs }) });
  if (raw.kind === 'aborted') throw abortError();
  const unknown = (message: string, correlationId: string): ActionResponse<unknown> =>
    ({ outcome: 'unknown', data: null, version: null, fieldErrors: [], replayed: false, correlationId, message });
  const failed = failure(raw);
  if (failed) {
    if (request.formData) {
      if (raw.kind === 'response' && raw.status === 429) {
        const { retryAfterSeconds } = raw;
        return {
          ...unknown(failed.code, failed.correlationId),
          capacity: { reason: 'rate_limit', ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }) },
        };
      }
      if (failed.code === 'session_expired') return unknown(UPLOAD_RELOGIN_REQUIRED, failed.correlationId);
      if (raw.kind === 'network') {
        // XHR hides a cross-origin SSO redirect behind the same failure event as a network outage.
        // The existing bootstrap uses manual redirects and can confirm which case occurred.
        await waitForUploadRecheck(context.store.recheck(UPLOAD_INTERRUPTED), signal);
        if (signal?.aborted) throw abortError();
        if (context.store.generation() === null) return unknown(UPLOAD_RELOGIN_REQUIRED, failed.correlationId);
      }
    }
    return unknown(failed.code, failed.correlationId);
  }
  const correlationId = raw.kind === 'response' ? raw.correlationId : '';
  const parsed = body(raw);
  if (!parsed.ok) return unknown('invalid_response', correlationId);
  const envelope = toActionResponse(parsed.value);
  if (!envelope) return unknown('invalid_envelope', correlationId);
  const response = file ? toUploadResponse(envelope, parsed.value, file) : envelope;
  if (!response) return unknown('invalid_response', envelope.correlationId);
  // Upload admission refuses before reading the file, with a judged error and Retry-After on HTTP 200.
  if (request.formData && response.outcome === 'error' && raw.kind === 'response' && raw.retryAfterSeconds !== undefined) {
    return { ...response, capacity: { reason: 'busy', retryAfterSeconds: raw.retryAfterSeconds } };
  }
  return response;
}

/** A parsed 2xx body and the response's correlation id, kept so a later shape check can still name the response. */
export type PlainReply = { value: unknown; correlationId: string };

/** The parsed 2xx body of a non-envelope call, or a rejection with a short code. */
function plainResult(raw: Raw): PlainReply {
  const failed = failure(raw);
  if (failed) throw new TransportError(failed.code, failed.correlationId);
  const correlationId = raw.kind === 'response' ? raw.correlationId : '';
  const parsed = body(raw);
  if (!parsed.ok) throw new TransportError('invalid_response', correlationId);
  return { value: parsed.value, correlationId };
}

/** Non-envelope reads (and fire-and-forget): the parsed 2xx body, or a rejection with a short code. */
export async function plainCall(context: CallContext, request: Omit<SendRequest, 'timeoutMs'>, options: CallOptions = {}): Promise<PlainReply> {
  const raw = await send(context, request, options);
  if (raw.kind === 'aborted') throw abortError();
  if (raw.kind === 'response' && raw.status === 422 && options.commandSchemaRejectionMessage !== undefined) {
    const parsed = body(raw);
    if (parsed.ok && isRecord(parsed.value)
      && parsed.value['code'] === 'validation.malformed_request'
      && parsed.value['message'] === options.commandSchemaRejectionMessage) {
      throw new TransportError('command_schema_rejected', raw.correlationId);
    }
  }
  return plainResult(raw);
}

/** The live session generation a command is bound to. After confirmed loss nothing is sent. */
export function commandGeneration(context: CallContext): number {
  const generation = context.store.generation();
  if (generation === null) throw new TransportError('session_expired', newRequestId());
  return generation;
}

/** One versioned `/commands` POST with the CSRF token, never resent. Transport failures reject; each store keeps its own policy. */
export function sendCommand(context: CallContext, path: string, command: Record<string, unknown>, signal?: AbortSignal): Promise<PlainReply> {
  return plainCall(context, { method: 'POST', path, body: { version: 1, ...command } }, { csrf: true, signal });
}

/**
 * The checks every `/commands` reply passes. Synchronous, so a store runs it right after its own last await and the
 * public promise settles with no gap a session change could slip into: a reply the caller stopped waiting for is an
 * abort, a reply that crossed a session change is `session_expired`, and a reply the guard refuses is `invalid_response`.
 */
export function finishCommand<T>(context: CallContext, reply: PlainReply, guard: (value: unknown) => value is T, { generation, signal }: { generation: number; signal?: AbortSignal | undefined }): T {
  signal?.throwIfAborted();
  if (context.store.generation() !== generation) throw new TransportError('session_expired', reply.correlationId);
  if (!guard(reply.value)) throw new TransportError('invalid_response', reply.correlationId);
  return reply.value;
}

/** A PortError `field` names an input field; anything that does not look like one is dropped (same reason as `safeMessage`). */
function safeField(field: unknown): string | undefined {
  return typeof field === 'string' && /^[A-Za-z0-9_.[\]-]{1,100}$/.test(field) ? field : undefined;
}

/** Selection metadata ports: a judged 4xx `{code,message,field?}` is a PortError, everything else a transport rejection. */
export async function portCall(context: CallContext, request: Omit<SendRequest, 'timeoutMs'>, signal?: AbortSignal): Promise<PlainReply> {
  const raw = await send(context, request, { signal });
  if (raw.kind === 'aborted') throw abortError();
  if (raw.kind === 'response' && raw.status >= 400 && raw.status < 500 && raw.status !== 401) {
    const parsed = parseJson(raw.text);
    const value = parsed.ok ? parsed.value : null;
    if (isRecord(value) && typeof value['code'] === 'string' && (PORT_ERROR_CODES as readonly string[]).includes(value['code']) && typeof value['message'] === 'string') {
      throw new PortError(value['code'] as PortErrorCode, safeMessage(value['message']), safeField(value['field']));
    }
  }
  return plainResult(raw);
}

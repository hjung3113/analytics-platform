import type { ErrorCode, ErrorEnvelope } from '@ap/feature-shared';

// Re-export the shared envelope under the FE alias so callers don't need
// to import from two packages. The shape is authoritative in @ap/feature-shared
// (packages/feature/shared/src/errors/codes.ts); do NOT duplicate it here.
export type { ErrorEnvelope as ApiErrorEnvelope } from '@ap/feature-shared';

export interface RateLimitInfo {
  limit: number;
  remaining: number;
  resetAt: Date;
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly envelope: ErrorEnvelope,
    public readonly requestId?: string,
    public readonly rateLimit?: RateLimitInfo,
    public readonly retryAfterSeconds?: number,
    /** The API path that answered, without its query string. */
    public readonly path?: string,
  ) {
    super(envelope.message);
    this.name = 'ApiError';
  }
  get code(): ErrorCode {
    return this.envelope.code;
  }
  get detail(): Record<string, unknown> | undefined {
    return this.envelope.detail;
  }
}

export function isRateLimited(error: unknown): error is ApiError & { status: 429 } {
  return error instanceof ApiError && error.status === 429;
}

export function parseRetryAfter(value: string | null): number | undefined {
  const trimmed = value?.trim() ?? '';
  if (trimmed.length === 0) return undefined;

  const seconds = Number(trimmed);
  if (Number.isFinite(seconds)) return Math.max(0, seconds);

  const retryAt = Date.parse(trimmed);
  if (!Number.isFinite(retryAt)) return undefined;
  return Math.max(0, Math.ceil((retryAt - Date.now()) / 1000));
}

export function retryAfterSeconds(error: ApiError): number | undefined {
  const wait = error.retryAfterSeconds ?? error.detail?.retry_after_seconds;
  return typeof wait === 'number' && Number.isFinite(wait) && wait >= 0 ? wait : undefined;
}

const DEFAULT_RATE_LIMIT_WAIT_SECONDS = 5;

/** Bound repeated writes away from a tight loop when a limiter rounds its remaining time to zero. */
export function rateLimitWaitSeconds(error: ApiError): number {
  return Math.max(1, Math.ceil(retryAfterSeconds(error) ?? DEFAULT_RATE_LIMIT_WAIT_SECONDS));
}

export function isPermissionDenied(error: unknown): error is ApiError {
  return (
    error instanceof ApiError &&
    error.status === 403 &&
    (error.code === 'permission.denied' || error.code === 'permission.scope_required')
  );
}

export type Tone = 'error' | 'warning' | 'info';
export interface MappedError {
  tone: Tone;
  message: string;
  action?: { label: string; run: () => void } | undefined;
}

/** One sanitized parse-failure issue: the zod issue path and machine code only. */
export interface ApiParseIssue {
  path: string[];
  code: string;
}

const MAX_PARSE_ISSUES = 5;

/**
 * Thrown by `apiRequest` when a 2xx (non-304) response body fails its runtime
 * parser. Extending ApiError keeps the `instanceof ApiError` code paths
 * working (errorMapper catalog, hooks' retry predicates); the envelope reuses
 * `internal.unexpected`, which the errorMapper already maps to the generic
 * user-facing copy. Privacy: the envelope carries NO offending payload values
 * and no parser messages that could echo them — only issue paths and codes.
 */
export class ApiParseError extends ApiError {
  constructor(status: number, endpoint: string, issues: ApiParseIssue[], requestId?: string) {
    super(
      status,
      {
        code: 'internal.unexpected',
        message: 'invalid response payload',
        detail: { endpoint, issues: issues.slice(0, MAX_PARSE_ISSUES) },
      },
      requestId,
    );
    this.name = 'ApiParseError';
  }
}

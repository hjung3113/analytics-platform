import type { PermissionRequestTarget } from './adapter.js';

/** Response envelope (docs/06 §18–19): exclusive `outcome` plus declared `assessments[]`. Field names are Candidates. */
/** The outcome vocabulary at runtime — emitted to `vocab.json` (#674). */
export const OUTCOMES = ['ok', 'empty', 'error', 'forbidden', 'too_large', 'timeout'] as const;
export type Outcome = typeof OUTCOMES[number];
/** The server answered with data the screen can read: `ok` or `empty` (every other outcome is a refusal or a failure). One home for the test the clients repeated by hand (#2189). */
export const isAnswered = (outcome: Outcome): outcome is 'ok' | 'empty' => outcome === 'ok' || outcome === 'empty';
/** §19: the platform owns the kind list; a query must not drop an applicable kind because its source is unimplemented. */
export type AssessmentKind = 'collection' | 'processing_delay' | 'coverage' | 'time_domain' | 'respondent_history';
export type Assessment = {
  kind: AssessmentKind;
  state: 'confirmed' | 'clear' | 'unknown';
  statusSource?: string;
  observedAt?: string;
  reason?: 'source_unavailable' | 'check_failed';
  explainsEmpty?: boolean;
  detail?: string;
};
export type Trust = {
  updatedAt: string;
  dataThrough: string | null;
  coverage: number | null;
  metricVersion?: string;
  /**
   * Parser logic versions behind the queried range (06 §18). Present ⇒ non-empty, distinct, non-empty strings; unknown
   * is expressed by omitting the field, never `[]`. Order is the server's and means nothing; values are opaque.
   */
  sourceLogicVersions?: string[];
  provisional: boolean;
  source: string;
};
/** Optional, server-verified recovery parameters for the request that produced this reply. */
export type QueryRecovery = {
  affectedEquipmentIds?: string[];
  /** Effective submitted equipment after authorization and all requested filters, before removing affected IDs. */
  authorizedEquipmentIds?: string[];
  maxHours?: number;
  retryable?: boolean;
  deniedScope?: Exclude<PermissionRequestTarget, { kind: 'permission' }>;
};

export type ResponseCapacityReason = 'busy' | 'rate_limit';
export type ResponseCapacity<R extends ResponseCapacityReason = ResponseCapacityReason> = {
  reason: R;
  /** Server delay in whole seconds, when supplied. */
  retryAfterSeconds?: number;
};

export type ApiResponse<T> = {
  outcome: Outcome;
  data: T | null;
  assessments: Assessment[];
  trust: Trust | null;
  correlationId: string;
  message?: string;
  recovery?: QueryRecovery;
};

/** The menu-query result may carry the adapter's rate-limit capacity signal alongside the ordinary read envelope. */
export type MenuQueryResponse<T> = ApiResponse<T> & {
  /** Adapter-derived capacity signal (HTTP 429 rate limit); never populated from a 200 envelope body. */
  capacity?: ResponseCapacity<'rate_limit'>;
};

/**
 * What the read answered is no longer the person's to see: access was refused, the answer is over the limit, or the server says asking
 * again will not help (`retryable: false` on an `error` or `timeout`). A client that holds values of an earlier answer of the same read
 * withdraws them, and shows none again until the read answers (`isAnswered`). A failure without that explicit `false` may still pass, so
 * it is not lost, and neither is a read without an answer (`null`) (#4702).
 * The Kernel's `QueryState.previousResult` is not such a copied value: within the current open read identity, only refused access, a closed
 * gate or a request that was not sent clears it. The panel greys it and shows its time, and the renderer uses `{ stale }` to block actions on it.
 */
export const isLostRead = (response: Pick<ApiResponse<unknown>, 'outcome' | 'recovery'> | null): boolean => {
  switch (response?.outcome) {
    case 'forbidden':
    case 'too_large': return true;
    case 'error':
    case 'timeout': return response.recovery?.retryable === false;
    case 'ok':
    case 'empty':
    case undefined:
    default: return false;
  }
};

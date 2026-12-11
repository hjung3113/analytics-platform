/** Optional display metadata declared when a worker claims an attempt. */
export interface ValidationWorkerIdentity {
  kind: string;
  name?: string;
}

export const VALIDATION_WORKER_KIND_MAX = 32;
export const VALIDATION_WORKER_KIND = new RegExp(`^[a-z0-9_-]{1,${VALIDATION_WORKER_KIND_MAX}}(?![\\s\\S])`);
export const VALIDATION_WORKER_NAME_MAX = 80;

/** The wire query carries the one-based attempt number as a decimal path value. */
/** Query of GET /requests/:id/files/:order, where order is the claimed sample entry’s order. */
export interface ValidationFileReadQuery { attemptNo: string }

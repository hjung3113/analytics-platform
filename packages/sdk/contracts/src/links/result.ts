export const RESULT_FAILURE_REASONS = ['conflict', 'forbidden', 'unavailable', 'invalid'] as const;

/** A failed or conflicting call leaves the stored state unchanged. */
export type Result<T> = { ok: true; value: T } | { ok: false; reason: typeof RESULT_FAILURE_REASONS[number]; detail?: string };

export const RESULT_FAILURE_REASONS = ['conflict', 'forbidden', 'unavailable', 'invalid'] as const;

/** A refused call (`conflict`, `forbidden`, `invalid`) leaves the stored state unchanged. `unavailable` is a call that was not sent or got no answer: a write's effect is then unknown. */
export type Result<T> = { ok: true; value: T } | { ok: false; reason: typeof RESULT_FAILURE_REASONS[number]; detail?: string };

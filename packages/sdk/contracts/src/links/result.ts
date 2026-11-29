/** A failed or conflicting call leaves the stored state unchanged. */
export type Result<T> = { ok: true; value: T } | { ok: false; reason: 'conflict' | 'forbidden' | 'unavailable' | 'invalid'; detail?: string };

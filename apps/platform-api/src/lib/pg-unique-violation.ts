// #2040: the PostgreSQL error behind a driver or Drizzle wrapper. Drizzle (0.44 and later) throws its own
// `DrizzleQueryError` with the driver's error in `cause`, and puts the statement and its parameters in the wrapper's
// message. So read a database error only through this file, never from the caught value itself.
import { DrizzleQueryError } from 'drizzle-orm/errors';

export interface PgErrorFields {
  code: string;
  message: string;
  constraint?: string;
  routine?: string;
}

/** What the driver threw: the error without Drizzle's query wrapper (whose message holds the parameters). */
export function driverError(error: unknown): unknown {
  let current = error;
  while (current instanceof DrizzleQueryError && current.cause !== undefined) current = current.cause;
  return current;
}

/** The first error of the `cause` chain that carries a SQLSTATE. */
export function pgError(error: unknown): PgErrorFields | null {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current && typeof current === 'object'; depth += 1) {
    const e = current as { code?: unknown; message?: unknown; constraint?: unknown; routine?: unknown; cause?: unknown };
    if (typeof e.code === 'string' && /^[0-9A-Z]{5}$/.test(e.code)) {
      return {
        code: e.code,
        message: typeof e.message === 'string' ? e.message : '',
        ...(typeof e.constraint === 'string' ? { constraint: e.constraint } : {}),
        ...(typeof e.routine === 'string' ? { routine: e.routine } : {}),
      };
    }
    current = e.cause;
  }
  return null;
}

/** A unique violation, of the named constraint when one is given. */
export function isUniqueViolation(error: unknown, constraint?: string): boolean {
  const pg = pgError(error);
  return pg?.code === '23505' && (constraint === undefined || pg.constraint === constraint);
}

export function isDeadlock(error: unknown): boolean {
  return pgError(error)?.code === '40P01';
}

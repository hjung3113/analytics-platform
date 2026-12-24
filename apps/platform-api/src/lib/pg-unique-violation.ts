// #2040: the PostgreSQL error behind a driver or Drizzle wrapper. Drizzle (0.44 and later) throws its own
// `DrizzleQueryError` with the driver's error in `cause`, and puts the statement and its parameters in the wrapper's
// message. So read a database error only through this file, never from the caught value itself.
import { DrizzleQueryError } from 'drizzle-orm/errors';
import pg from 'pg';

export interface PgErrorFields {
  code: string;
  message: string;
  constraint?: string;
  routine?: string;
}

/** What the driver threw: the error without Drizzle's query wrapper (whose message holds the parameters). */
export function driverError(error: unknown): unknown {
  const seen = new Set<unknown>();
  let current = error;
  while (current instanceof DrizzleQueryError && current.cause !== undefined && !seen.has(current)) {
    seen.add(current);
    current = current.cause;
  }
  return current;
}

/** Every SQLSTATE PostgreSQL defines has a digit; Node's transport codes of the same length (`EPIPE`) have none. */
const isSqlstate = (code: unknown): code is string => typeof code === 'string' && /^(?=.*\d)[0-9A-Z]{5}$/.test(code);

/** The first match among the caught value and all it holds in `cause` and `AggregateError.errors`, outermost first. */
function firstIn(error: unknown, matches: (one: object) => boolean): object | undefined {
  const seen = new Set<unknown>();
  const rest = [error];
  while (rest.length > 0) {
    const one = rest.pop();
    if (typeof one !== 'object' || one === null || seen.has(one)) continue;
    if (matches(one)) return one;
    seen.add(one);
    const { cause, errors } = one as { cause?: unknown; errors?: unknown };
    if (Array.isArray(errors)) for (const each of errors.toReversed()) rest.push(each);
    rest.push(cause);
  }
  return undefined;
}

const isAnswer = (one: object): boolean => one instanceof pg.DatabaseError;

/** The outermost error made by `pg` or Drizzle. The class decides: any error can carry a code shaped like a SQLSTATE. */
export function databaseErrorIn(error: unknown): object | undefined {
  return firstIn(error, (one) => isAnswer(one) || one instanceof DrizzleQueryError);
}

export interface DatabaseErrorFields {
  /** Class of the caught value. */
  type: string;
  /** SQLSTATE, or the transport code when the server never answered. */
  code?: string;
  constraint?: string;
  schema?: string;
  table?: string;
  column?: string;
}

/**
 * All that a log line, a stored job output or a command may say about a database error; null when the caught value holds
 * none. The texts stay out: Drizzle's message has the statement with its parameters, and PostgreSQL's message, detail,
 * hint and where quote the values.
 */
export function databaseErrorFields(error: unknown): DatabaseErrorFields | null {
  const outermost = databaseErrorIn(error);
  if (!outermost) return null;
  const source = (firstIn(error, isAnswer) ?? driverError(outermost)) as Record<string, unknown>;
  const fields: DatabaseErrorFields = { type: (error as object).constructor?.name ?? 'Object' };
  for (const name of ['code', 'constraint', 'schema', 'table', 'column'] as const) {
    const value = source[name];
    if (typeof value === 'string') fields[name] = value;
  }
  return fields;
}

/** The first error of the `cause` chain that carries a SQLSTATE. */
export function pgError(error: unknown): PgErrorFields | null {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current && typeof current === 'object'; depth += 1) {
    const e = current as { code?: unknown; message?: unknown; constraint?: unknown; routine?: unknown; cause?: unknown };
    if (isSqlstate(e.code)) {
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

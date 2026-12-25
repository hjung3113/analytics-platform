// What a command prints about a database error: one line of allowed fields (#4701).
import { dbTimeoutKind } from './db-timeout.js';
import { databaseErrorFields } from './pg-unique-violation.js';

/** `<type> code=… constraint=… …`, or null when the caught value holds no database error. */
export function databaseFailureText(error: unknown): string | null {
  const fields = databaseErrorFields(error);
  if (!fields) return null;
  const { type, ...names } = fields;
  // A lost connection has no code: its kind is all that tells it apart.
  const kind = dbTimeoutKind(error);
  return [type, ...Object.entries({ ...names, ...(kind ? { kind } : {}) }).map(([name, value]) => `${name}=${value}`)].join(' ');
}

/** The whole line for stderr. It names what is left out, so an operator knows where to look. */
export function databaseFailureLine(command: string, error: unknown): string | null {
  const text = databaseFailureText(error);
  return text && `${command} failed: ${text} (statement, values and server message left out; see the PostgreSQL server log)`;
}

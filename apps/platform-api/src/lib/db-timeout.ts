// DB time-budget errors → HTTP 503 (#1266 b3, FO ADR-0012 envelope).
//
// The runtime pool sets statement_timeout / lock_timeout /
// idle_in_transaction_session_timeout and a pool acquire timeout (db/client.ts).
// When one of them fires the request fails fast with a retryable 503
// `service.unavailable` instead of an opaque 500. Shared by the root error
// handler and the plugin-scoped platform transport handler.

import { DrizzleQueryError } from 'drizzle-orm/errors';
import type { FastifyReply, FastifyRequest } from 'fastify';

import { statusForCode } from './errors.js';

/** pg-pool raises these without a code when `connectionTimeoutMillis` expires. */
const ACQUIRE_TIMEOUT_MESSAGES: ReadonlySet<string> = new Set([
  'timeout exceeded when trying to connect',
  'Connection terminated due to connection timeout',
]);

/**
 * After PostgreSQL kills a checked-out session (25P03 etc.) the transaction's
 * ROLLBACK fails with one of these pg-client messages and replaces the original
 * reason; the original is reported by the client error listener (db/client.ts).
 */
const CONNECTION_LOST_MESSAGES: ReadonlySet<string> = new Set([
  'Client has encountered a connection error and is not queryable',
  'Connection terminated unexpectedly',
  'Connection terminated',
]);

/**
 * These messages carry no code, so the message alone is not evidence: any code
 * can `throw new Error('Connection terminated')`. pg raises them from
 * pg/lib/client.js, so require the error's creation site (top stack frame) to
 * be in the pg client. pg-pool replaces that stack on a pooled query; there the proof
 * is Drizzle's query wrapper, whose `cause` is what the driver call threw. That holds while
 * we register no value converter (`toPostgres`, a pg type parser), which pg would run inside the call.
 */
const PG_CLIENT_FRAME = /[\\/]pg[\\/]lib[\\/]client\.js:/;

function raisedByPgClient(err: Error): boolean {
  const topFrame = err.stack?.split('\n').find((line) => line.trimStart().startsWith('at '));
  return topFrame !== undefined && PG_CLIENT_FRAME.test(topFrame);
}

export type DbTimeoutKind =
  | 'statement'
  | 'lock'
  | 'idle_in_transaction'
  | 'pool_acquire'
  | 'connection_lost';

/** Postgres SQLSTATEs raised by the budgets. */
const KIND_BY_SQLSTATE: ReadonlyMap<string, DbTimeoutKind> = new Map([
  ['57014', 'statement'], // query_canceled (statement_timeout)
  ['55P03', 'lock'], // lock_not_available (lock_timeout)
  ['25P03', 'idle_in_transaction'], // idle_in_transaction_session_timeout
]);

/** The first DB time-budget error of `err` and its `cause` chain: its kind and the SQLSTATE that error itself carries. */
function dbTimeout(err: unknown): { kind: DbTimeoutKind; sqlstate?: string } | null {
  let current: unknown = err;
  let thrownByDriver = false;
  for (let depth = 0; depth < 5 && current instanceof Error; depth += 1) {
    const code = (current as { code?: unknown }).code;
    const kind = typeof code === 'string' ? KIND_BY_SQLSTATE.get(code) : undefined;
    if (kind) return { kind, sqlstate: code as string };
    if (ACQUIRE_TIMEOUT_MESSAGES.has(current.message)) return { kind: 'pool_acquire' };
    if (CONNECTION_LOST_MESSAGES.has(current.message) && (thrownByDriver || raisedByPgClient(current))) {
      return { kind: 'connection_lost' };
    }
    thrownByDriver = current instanceof DrizzleQueryError;
    current = (current as { cause?: unknown }).cause;
  }
  return null;
}

/** Classify `err` (or its `cause` chain) as a DB time-budget error, else null. */
export function dbTimeoutKind(err: unknown): DbTimeoutKind | null {
  return dbTimeout(err)?.kind ?? null;
}

/**
 * Reply 503 `service.unavailable` when `err` is a DB time-budget error.
 * Returns the reply when handled, else null. The warn log carries the request
 * id (logger binding), the kind and the SQLSTATE only — never SQL text,
 * parameters, row data or the driver message.
 */
export function replyIfDbTimeout(
  err: unknown,
  req: FastifyRequest,
  reply: FastifyReply,
): FastifyReply | null {
  const timeout = dbTimeout(err);
  if (!timeout) return null;
  req.log.warn(timeout, 'db time budget exceeded');
  return reply.code(statusForCode('service.unavailable')).send({
    code: 'service.unavailable',
    message: 'service temporarily unavailable',
  });
}

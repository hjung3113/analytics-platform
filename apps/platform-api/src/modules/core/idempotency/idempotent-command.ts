// apps/platform-api/src/modules/core/idempotency/idempotent-command.ts
//
// Shared idempotency frame for application commands (#392, #393). Owns the
// transaction boundary that VOC HTTP routes previously owned, and reproduces
// the manual frame exactly — statement order, error code/message, recorded
// status — per the zero-behavior-change constraint:
//
//   1. pg_advisory_xact_lock(hashtext(actor_id), hashtext(key))
//   2. lookup(actor_id, key, hash) — match → replay stored response
//                                   — mismatch → conflict.idempotency_key_reuse
//   3. work(tx)
//   4. record(tx, actor_id, key, hash, status, body)
//
// createVocCommand intentionally does NOT use this helper: the route ran
// `idempotencyService.runIdempotent` for POST /vocs, whose mismatch error
// carries detail fields (FO ADR-0015) — preserved as-is.

import { sql } from 'drizzle-orm';

import type { Db } from '../../../db/client.js';
import { lockRecoveryCommand } from '../../../db/recovery-command-lock.js';
import type { Tx } from '../../../db/tx.js';
import { HttpError } from '../../../lib/errors.js';
import type { IdempotencyService } from './idempotency-service.js';

export interface IdempotentCommandArgs<TBody, TStored = TBody> {
  db: Db;
  idempotencyService: Pick<IdempotencyService, 'lookup' | 'record'>;
  actorId: string;
  idempotencyKey: string;
  requestHash: string;
  /** HTTP status recorded with the response and returned on replay. */
  status: number;
  /** Recovery writers serialize before the idempotency lock as well. */
  recoveryWorkspaceId?: string;
  /**
   * Optional: runs inside the transaction after the idempotency lock and before the replay lookup, so a caller can
   * judge current permission on a replay as well as on a first run. Throwing aborts with no replay body.
   */
  beforeReplay?: (tx: Tx) => Promise<void>;
  /**
   * Optional: maps the first-run command result to the payload stored in the idempotency record
   * (e.g. a receipt without a large or permission-sensitive projection). When omitted, the full
   * result is stored as-is.
   */
  toStoredBody?: (body: TBody) => TStored;
  /**
   * Optional: runs inside the transaction ONLY on a matched replay, before returning the stored body.
   * Throwing aborts with no replay body; returning a value replaces the replayed body (e.g., to build
   * the full response envelope from a stored receipt under the actor's current read scope).
   */
  onReplay?: (
    tx: Tx,
    stored: { status: number; body: TStored },
  ) => Promise<TBody | undefined> | Promise<void>;
  /** Optional per-call stored-response size bound (bytes). Omitted keeps the 16 KiB default. */
  responseBodyMaxBytes?: number;
  /**
   * Optional: runs inside the transaction as the last statement before COMMIT — on a first run (after the
   * idempotency record) and on a matched replay (before returning the stored body). Throwing rolls the
   * transaction back with nothing recorded and no body returned.
   */
  beforeCommit?: (tx: Tx) => Promise<void>;
  work: (tx: Tx) => Promise<TBody>;
  /** Cancellation is observed before and during the transaction body, up to the point COMMIT can start. */
  signal?: AbortSignal;
  /**
   * Set to true once the transaction body has finished and only COMMIT remains. A rejection while this is false
   * happened before COMMIT (the transaction rolled back); a rejection while it is true is ambiguous because the
   * COMMIT acknowledgement may have been lost after the server committed.
   */
  commitPhase?: { reached: boolean };
}

export async function runIdempotentCommand<TBody, TStored = TBody>(
  args: IdempotentCommandArgs<TBody, TStored>,
): Promise<{ status: number; body: TBody }> {
  const { db, idempotencyService, actorId, idempotencyKey, requestHash, status, work } = args;

  return db.transaction(async (tx) => {
    if (args.recoveryWorkspaceId) await lockRecoveryCommand(tx, args.recoveryWorkspaceId);
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${actorId}), hashtext(${idempotencyKey}))`,
    );
    args.signal?.throwIfAborted();
    if (args.beforeReplay) await args.beforeReplay(tx);
    const hit = await idempotencyService.lookup(tx, actorId, idempotencyKey, requestHash);
    args.signal?.throwIfAborted();
    if (hit.kind === 'match') {
      const stored = { status: hit.status, body: hit.body as TStored };
      const replacement = args.onReplay ? await args.onReplay(tx, stored) : undefined;
      if (args.beforeCommit) await args.beforeCommit(tx);
      args.signal?.throwIfAborted();
      if (args.commitPhase) args.commitPhase.reached = true;
      return {
        status: hit.status,
        body: replacement === undefined ? (stored.body as unknown as TBody) : replacement,
      };
    }
    if (hit.kind === 'mismatch') {
      throw new HttpError(
        'conflict.idempotency_key_reuse',
        'Idempotency-Key reused with different request body',
      );
    }
    const envelope = await work(tx);
    const bodyToStore = args.toStoredBody ? args.toStoredBody(envelope) : envelope;
    if (args.responseBodyMaxBytes !== undefined) {
      await idempotencyService.record(tx, actorId, idempotencyKey, requestHash, status, bodyToStore, {
        responseBodyMaxBytes: args.responseBodyMaxBytes,
      });
    } else {
      await idempotencyService.record(tx, actorId, idempotencyKey, requestHash, status, bodyToStore);
    }
    args.signal?.throwIfAborted();
    if (args.beforeCommit) await args.beforeCommit(tx);
    args.signal?.throwIfAborted();
    if (args.commitPhase) args.commitPhase.reached = true;
    return { status, body: envelope };
  });
}

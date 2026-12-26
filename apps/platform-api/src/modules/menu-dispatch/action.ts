// `menuAction` judgment (real-server-checklist §3 «menuAction 판정 순서» 1–8, platform ADR-0054). Order is
// contract. Steps 1–2 need no database; permission is judged before the transaction (cheap refusal)
// and again on it after the (actor, key) advisory lock; replay precedes input values, so the same
// key with another input — an extra key included — is `error`, not `invalid`. Only an `ok` answer
// is recorded. The engine writes no audit row: the declaration's handler does, in the same transaction.
// Every action (#4174) gets one more judgment as the LAST statement of its write transaction, after the
// idempotency record: the token (for a token call), the actor's role re-read from the database, then
// `authorizeAtCommit ?? authorize`. Every lock the write waited on is behind it, so a right lost during
// any of those waits rolls the whole write back.

import { Buffer } from 'node:buffer';

import { sql } from 'drizzle-orm';

import type { Db } from '../../db/client.js';
import type { Tx } from '../../db/tx.js';
import { hashRequestBody } from '../core/idempotency/canonicalize.js';
import { createIdempotencyService } from '../core/idempotency/idempotency-service.js';
import {
  type PlatformActor,
  type TokenActiveCheck,
  currentPlatformActor,
  judgePreCommitAuthority,
} from '../platform-port/permissions.js';
import { resolveRequestScopes } from './query.js';
import type { MenuDispatchRegistry } from './registry.js';
import { type DeclarationFailure, type DeclarationsMismatch, staleDeclarationsMessage } from './stale-declarations.js';
import { receiptProblems } from './receipt-path-validation.js';
import {
  type ActionAnswer,
  type ActionHandlerContext,
  type ActionOutcome,
  type FieldError,
  type MenuActionDeclaration,
  type ReplayVisibility,
  MenuActionForbiddenError,
  MenuActionInvalidError,
  MenuActionNotFoundError,
} from './types.js';

/**
 * Stored-answer bound for a replay. An `ok` answer is recorded in full or not at all: when its JSON
 * exceeds this size the transaction rolls back and the answer is `error` (`response too large to
 * record`), because an `ok` that cannot replay would break step 5. A handler's `data` must fit.
 */
export const MENU_ACTION_REPLAY_MAX_BYTES = 128 * 1024;

export const REPLAY_TOO_LARGE_MESSAGE = 'response too large to record';

/** True when the answer is small enough for `core.idempotency_keys` to keep whole. */
export const fitsReplayRecord = (answer: unknown): boolean =>
  Buffer.byteLength(JSON.stringify(answer) ?? 'null', 'utf8') <= MENU_ACTION_REPLAY_MAX_BYTES;

class ReplayTooLargeError extends Error {}

/** The savepoint every menu action writes inside (#3431 F11, #4174). */
const WRITE_SAVEPOINT = 'menu_action_write';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const isPlain = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

export type ActionShape =
  | {
      ok: true;
      declaration: MenuActionDeclaration;
      input: Record<string, unknown>;
      context: Record<string, unknown>;
      expectedVersion: string | null;
      /** Raw `idempotencyKey` as sent; judged by step 2. */
      idempotencyKey: unknown;
    }
  | ({ ok: false; message: string } & DeclarationFailure);

/** Whether the body meets the shared request shape (#4459): only envelope keys, each of its wire type, and a valid idempotency key. */
const meetsSharedActionShape = ({ action, context, input, idempotencyKey, ...rest }: Record<string, unknown>): boolean =>
  typeof action === 'string'
  && Object.keys(rest).every((key) => key === 'expectedVersion')
  && isPlain(context) && Object.entries(context).every(([key, value]) => key === 'scopeId' && (value === null || typeof value === 'string'))
  && isPlain(input)
  && (!Object.hasOwn(rest, 'expectedVersion') || typeof rest.expectedVersion === 'string')
  && judgeIdempotencyKey(idempotencyKey) === null;

/** Step 1: request shape. DB-free. */
export function judgeActionShape(body: unknown, registry: MenuDispatchRegistry): ActionShape {
  if (!isPlain(body)) return { ok: false, message: 'Malformed menu action' };
  // Every refusal of a body that meets the shared shape comes from this server's declaration.
  const shapeFail = (message: string): ActionShape => ({ ok: false, message, ...(meetsSharedActionShape(body) ? { undeclared: true as const } : {}) });
  const declaration = typeof body.action === 'string' ? registry.action(body.action) : undefined;
  if (!declaration) return shapeFail('Unknown action');
  const { spec } = declaration;
  const versioned = spec.concurrency === 'version';
  const allowed = ['action', 'context', 'input', 'idempotencyKey', ...(versioned ? ['expectedVersion'] : [])];
  for (const key of Object.keys(body)) {
    if (!allowed.includes(key)) return shapeFail(`${spec.id}: unexpected request key ${key}`);
  }
  for (const key of ['context', 'input']) {
    if (!Object.hasOwn(body, key)) return shapeFail(`${spec.id} needs ${key}`);
  }
  const contextKeys = spec.requiresScope ? ['scopeId'] : [];
  if (!isPlain(body.context)) return shapeFail(`${spec.id} takes no context`);
  const { context } = body;
  if (Object.keys(context).some((key) => !contextKeys.includes(key)) || contextKeys.some((key) => !Object.hasOwn(context, key))) {
    return shapeFail(`${spec.id} takes no context`);
  }
  if (spec.requiresScope && context.scopeId !== null && typeof context.scopeId !== 'string') {
    return shapeFail(`${spec.id} takes no context`);
  }
  if (!isPlain(body.input)) return shapeFail(`${spec.id}: input must be an object`);
  if (versioned && typeof body.expectedVersion !== 'string') {
    return shapeFail(`${spec.id} needs expectedVersion`);
  }
  return {
    ok: true,
    declaration,
    input: body.input,
    context,
    expectedVersion: versioned ? (body.expectedVersion as string) : null,
    idempotencyKey: body.idempotencyKey,
  };
}

/** Step 2: the idempotency key. `null` = acceptable. */
export function judgeIdempotencyKey(key: unknown, format?: MenuActionDeclaration['spec']['idempotencyKeyFormat']): FieldError | null {
  if (key === undefined || key === null || key === '') {
    return { path: ['idempotencyKey'], code: 'required' };
  }
  if (typeof key !== 'string' || !UUID.test(key) || (format === 'uuid-v4' && (key.length !== 36 || !UUID_V4.test(key)))) {
    return { path: ['idempotencyKey'], code: 'malformed' };
  }
  return null;
}

export interface MenuActionEngineDeps {
  db: Db;
  registry: MenuDispatchRegistry;
  /** The actor as stored now, read on the transaction (default: `core.actors`); `null` = gone. */
  currentActor?: (tx: Tx, actor: PlatformActor) => Promise<PlatformActor | null>;
  /** Whether an API token is still active, read on the transaction. Required for the pre-commit and replay authority checks. */
  tokenIsActive: TokenActiveCheck;
}

export function createMenuActionEngine(deps: MenuActionEngineDeps) {
  const idempotency = createIdempotencyService();
  const currentActor = deps.currentActor ?? currentPlatformActor;
  const { tokenIsActive } = deps;

  /**
   * The final authority check (#3431, #4174): every write and every matched replay.
   * Throws to roll back: `auth.token_invalid` (HTTP 401) for a token no longer active, `MenuActionForbiddenError` for a lost right.
   */
  async function judgeFinalAuthority(
    declaration: MenuActionDeclaration, tx: Tx, actor: PlatformActor, input: Record<string, unknown>,
    beforeCommit?: (freshActor: PlatformActor, tx: Tx) => Promise<void>,
  ) {
    const judge = declaration.authorizeAtCommit ?? declaration.authorize;
    await judgePreCommitAuthority({
      tx,
      actor,
      tokenIsActive,
      currentActor,
      authorize: async (fresh, handle) => {
        if (!(await judge.call(declaration, fresh, handle, input))) return false;
        await beforeCommit?.(fresh, handle);
        return true;
      },
      onDenied: () => new MenuActionForbiddenError(),
    });
  }

  const answer = (
    correlationId: string,
    outcome: ActionOutcome,
    over: Partial<Omit<ActionAnswer, 'outcome' | 'correlationId'>> = {},
  ): ActionAnswer => ({
    outcome,
    data: null,
    version: null,
    fieldErrors: [],
    replayed: false,
    correlationId,
    ...over,
  });

  /** Steps 1–8. `body` is the parsed JSON (or `null` for malformed JSON); `mismatch` is a web built from other declarations (#4459). */
  async function run(
    actor: PlatformActor, body: unknown, correlationId: string, signal?: AbortSignal, mismatch?: DeclarationsMismatch,
  ): Promise<ActionAnswer> {
    const shape = judgeActionShape(body, deps.registry);
    if (!shape.ok) return answer(correlationId, 'error', { message: staleDeclarationsMessage(mismatch, shape) ?? shape.message });
    const keyError = judgeIdempotencyKey(shape.idempotencyKey, shape.declaration.spec.idempotencyKeyFormat);
    if (keyError) return answer(correlationId, 'invalid', { fieldErrors: [keyError] });
    // The uuid column folds spelling, so lock, lookup and record all use one canonical spelling.
    const key = (shape.idempotencyKey as string).toLowerCase();
    const { declaration, input, expectedVersion, context } = shape;
    const { spec } = declaration;

    const checkReceipt = (data: unknown, version: string | null) => {
      const [problem] = receiptProblems(declaration.receiptPaths, data, version);
      if (problem !== undefined) throw new Error(`action ${spec.id}: receipt path ${problem} is not declared`);
    };

    const forbidden = () =>
      answer(correlationId, 'forbidden', { message: `No permission ${spec.permission}` });
    // Step 3, before any lock: authorize can also conceal a missing or inaccessible target.
    try {
      if (!(await declaration.authorize(actor, deps.db, input))) return forbidden();
    } catch (error) {
      if (error instanceof MenuActionNotFoundError) return answer(correlationId, 'not_found');
      throw error;
    }

    const scopes = spec.requiresScope
      ? await resolveRequestScopes(deps.registry.scopeResolver, actor, context, signal)
      : [];
    if (scopes === null) return answer(correlationId, 'forbidden');

    const actionContext: ActionHandlerContext = {
      correlationId,
      idempotencyKey: key,
      scopeId: spec.requiresScope ? context.scopeId as string : null,
      scopes,
      ...(signal ? { signal } : {}),
    };
    const requestHash = hashRequestBody({
      action: spec.id,
      workspaceId: actor.workspace_id,
      scopeId: actionContext.scopeId,
      expectedVersion,
      input,
    });

    try {
      return await deps.db.transaction(async (tx: Tx): Promise<ActionAnswer> => {
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtext(${actor.actor_id}), hashtext(${key}))`,
        );
        // Judged on the transaction after the lock wait: a grant lost while queued writes nothing.
        if (!(await declaration.authorize(actor, tx, input))) return forbidden();

        // Step 5: replay.
        const hit = await idempotency.lookup(tx, actor.actor_id, key, requestHash);
        if (hit.kind === 'match') {
          const saved = hit.body as ActionAnswer;
          checkReceipt(saved.data, saved.version);
          let visibility: ReplayVisibility = 'visible';
          for (const { kind, id } of declaration.replayTargets(input, saved.data)) {
            const judge = deps.registry.replayJudge(kind);
            if (!judge) throw new Error(`action ${spec.id}: no replay judge for ${kind}`);
            visibility = await judge(tx, actor, id);
            if (visibility !== 'visible') break;
          }
          await judgeFinalAuthority(declaration, tx, actor, input);
          if (visibility === 'forbidden') return forbidden();
          if (visibility !== 'visible') return answer(correlationId, 'not_found');
          return { ...saved, replayed: true, correlationId };
        }
        if (hit.kind === 'mismatch') {
          if (declaration.authorizeKeyMismatch && !await declaration.authorizeKeyMismatch(actor, tx, input)) return forbidden();
          return answer(correlationId, 'error', {
            message: 'idempotency_key_reuse',
            fieldErrors: [{ path: ['idempotencyKey'], code: 'idempotency_key_reuse' }],
          });
        }

        // Step 6: input values.
        const unexpected = Object.keys(input).filter((k) => !spec.inputKeys.includes(k));
        if (unexpected.length > 0) {
          const stale = staleDeclarationsMessage(mismatch, { undeclared: true });
          if (stale !== undefined) return answer(correlationId, 'error', { message: stale });
          return answer(correlationId, 'invalid', {
            fieldErrors: unexpected.map((k) => ({ path: [k], code: 'unexpected_field' })),
          });
        }
        const invalid = declaration.validate(input);
        if (invalid.length > 0) return answer(correlationId, 'invalid', { fieldErrors: invalid });

        // Step 7: version.
        if (spec.concurrency === 'version') {
          const current = await declaration.currentVersion?.(tx, actor, input, actionContext);
          if (current === undefined) {
            throw new Error(`action ${spec.id}: concurrency 'version' without a currentVersion reader`);
          }
          // The read may have queued behind a writer; re-read the actor and judge permission again before revealing anything.
          const judgeActor = await currentActor(tx, actor);
          if (!judgeActor || !(await declaration.authorize(judgeActor, tx, input))) return forbidden();
          if (current === null) return answer(correlationId, 'not_found');
          if (current !== expectedVersion) {
            return answer(correlationId, 'conflict', { version: current });
          }
        }

        // Step 8: the write. Every write runs inside a savepoint (#3431 F11, #4174): a database error that aborts the
        // transaction (a unique violation the handler maps to `invalid`) is rolled back to it, so the pre-commit judgment still
        // runs on a live transaction and a right lost while the write waited is answered `forbidden`, never with the state of
        // the object the write collided with.
        await tx.execute(sql.raw(`SAVEPOINT ${WRITE_SAVEPOINT}`));
        let result: ActionAnswer;
        let beforeCommit: Parameters<typeof judgeFinalAuthority>[4];
        try {
          const written = await declaration.handle(tx, actor, input, actionContext);
          if (spec.concurrency === 'version' && typeof written.version !== 'string') {
            throw new Error(`action ${spec.id}: a versioned write must return the new version`);
          }
          beforeCommit = written.beforeCommit;
          const data: unknown = JSON.parse(JSON.stringify(written.data ?? null));
          result = answer(correlationId, 'ok', { data, version: written.version });
          // Never answer `ok` for a write that cannot replay: roll back the dispatcher's transaction.
          if (!fitsReplayRecord(result)) throw new ReplayTooLargeError();
          checkReceipt(data, written.version);
          await idempotency.record(tx, actor.actor_id, key, requestHash, 200, result, {
            responseBodyMaxBytes: MENU_ACTION_REPLAY_MAX_BYTES,
          });
        } catch (error) {
          // Any failure of a write is judged before it is answered: a lost right (`forbidden`) or token (401) wins;
          // otherwise the original failure stands. The dispatcher's transaction rolls back either way.
          await tx.execute(sql.raw(`ROLLBACK TO SAVEPOINT ${WRITE_SAVEPOINT}`));
          await judgeFinalAuthority(declaration, tx, actor, input);
          throw error;
        }
        // Last statement before COMMIT: nothing the write waited on can come after this judgment. The savepoint is left
        // open (COMMIT releases it), so the success path pays one extra statement only.
        await judgeFinalAuthority(declaration, tx, actor, input, beforeCommit);
        return result;
      });
    } catch (error) {
      if (error instanceof ReplayTooLargeError) {
        return answer(correlationId, 'error', { message: REPLAY_TOO_LARGE_MESSAGE });
      }
      // A permission lost while the write waited (the pre-commit judgment or the handler): the transaction rolled back.
      if (error instanceof MenuActionForbiddenError) return forbidden();
      // A DB-judged refusal thrown by the declaration: the transaction already rolled back.
      if (error instanceof MenuActionNotFoundError) return answer(correlationId, 'not_found');
      if (error instanceof MenuActionInvalidError) {
        return answer(correlationId, 'invalid', { fieldErrors: error.fieldErrors });
      }
      throw error;
    }
  }

  return { run };
}

export type MenuActionEngine = ReturnType<typeof createMenuActionEngine>;

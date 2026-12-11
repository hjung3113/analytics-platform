// `menuAction` judgment (real-server-checklist §3 «menuAction 판정 순서» 1–8, platform ADR-0054). Order is
// contract. Steps 1–2 need no database; permission is judged before the transaction (cheap refusal)
// and again on it after the (actor, key) advisory lock; replay precedes input values, so the same
// key with another input — an extra key included — is `error`, not `invalid`. Only an `ok` answer
// is recorded. The engine writes no audit row: the declaration's handler does, in the same transaction.
// A declaration with `authorizeAtCommit` (#3431) gets one more judgment as the LAST statement of its write transaction, after the
// idempotency record: the token (for a token call), the actor's role re-read from the database, then the hook. Every lock the
// write waited on is behind it, so a right lost during any of those waits rolls the whole write back.

import { Buffer } from 'node:buffer';

import { sql } from 'drizzle-orm';

import type { Db } from '../../db/client.js';
import type { Tx } from '../../db/tx.js';
import { hashRequestBody } from '../core/idempotency/canonicalize.js';
import { createIdempotencyService } from '../core/idempotency/idempotency-service.js';
import { currentAuthContext } from '../../lib/auth-context.js';
import { HttpError } from '../../lib/errors.js';
import { type PlatformActor, currentPlatformActor } from '../platform-port/permissions.js';
import { resolveRequestScopes } from './query.js';
import type { MenuDispatchRegistry } from './registry.js';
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

/** The savepoint a declaration with `authorizeAtCommit` writes inside (#3431 F11). */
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
  | { ok: false; message: string };

const shapeFail = (message: string): ActionShape => ({ ok: false, message });

/** Step 1: request shape. DB-free. */
export function judgeActionShape(body: unknown, registry: MenuDispatchRegistry): ActionShape {
  if (!isPlain(body)) return shapeFail('Malformed menu action');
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
  if (!isPlain(body.context) || Object.keys(body.context).some((key) => !contextKeys.includes(key)) ||
    (spec.requiresScope && !Object.hasOwn(body.context, 'scopeId')) ||
    (spec.requiresScope && body.context.scopeId !== null && typeof body.context.scopeId !== 'string')) {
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
    context: body.context,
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
  /** The actor as stored now, read on the transaction (default: `core.actors`); `null` = gone. Used for declarations with `authorizeAtCommit`. */
  currentActor?: (tx: Tx, actor: PlatformActor) => Promise<PlatformActor | null>;
  /** Whether an API token is still active, read on the transaction. Required as soon as one declaration has `authorizeAtCommit`. */
  tokenIsActive?: (tokenId: string, tx: Tx) => Promise<boolean>;
}

export function createMenuActionEngine(deps: MenuActionEngineDeps) {
  const idempotency = createIdempotencyService();
  const currentActor = deps.currentActor ?? currentPlatformActor;
  const tokenIsActive = deps.tokenIsActive;
  // Fail closed at startup: a pre-commit judgment that could not judge the token of a token call would let a revoked token write.
  const judged = deps.registry.actionIds.filter((id) => deps.registry.action(id)?.authorizeAtCommit);
  if (judged.length > 0 && !tokenIsActive) {
    throw new Error(`menu action engine: ${judged.join(', ')} declare authorizeAtCommit, which needs tokenIsActive`);
  }

  /** The actor to judge a hooked declaration with after a wait: re-read, so a role demoted meanwhile counts (#3431 F6). */
  const actorAfterWait = (declaration: MenuActionDeclaration, tx: Tx, actor: PlatformActor) =>
    declaration.authorizeAtCommit ? currentActor(tx, actor) : Promise.resolve(actor);

  /**
   * The final authority check (#3431): write hooks and every matched replay, after target checks.
   * Throws to roll back: `auth.token_invalid` (HTTP 401) for a token no longer active, `MenuActionForbiddenError` for a lost right.
   */
  async function judgeFinalAuthority(
    declaration: MenuActionDeclaration, tx: Tx, actor: PlatformActor, input: Record<string, unknown>, replay = false,
  ) {
    const hook = declaration.authorizeAtCommit ?? (replay ? declaration.authorize : undefined);
    if (!hook) return;
    const auth = currentAuthContext();
    if (auth.kind === 'token' && !(await tokenIsActive?.(auth.tokenId, tx))) {
      throw new HttpError('auth.token_invalid', 'API token is not valid');
    }
    const fresh = await currentActor(tx, actor);
    if (!fresh || !(await hook.call(declaration, fresh, tx, input))) throw new MenuActionForbiddenError();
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

  /** Steps 1–8. `body` is the parsed JSON (or `null` for malformed JSON). */
  async function run(actor: PlatformActor, body: unknown, correlationId: string, signal?: AbortSignal): Promise<ActionAnswer> {
    const shape = judgeActionShape(body, deps.registry);
    if (!shape.ok) return answer(correlationId, 'error', { message: shape.message });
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
          await judgeFinalAuthority(declaration, tx, actor, input, true);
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
          // The read may have queued behind a writer; judge permission again before revealing anything.
          const judgeActor = await actorAfterWait(declaration, tx, actor);
          if (!judgeActor || !(await declaration.authorize(judgeActor, tx, input))) return forbidden();
          if (current === null) return answer(correlationId, 'not_found');
          if (current !== expectedVersion) {
            return answer(correlationId, 'conflict', { version: current });
          }
        }

        // Step 8: the write. A hooked declaration writes inside a savepoint (#3431 F11): a database error that aborts the
        // transaction (a unique violation the handler maps to `invalid`) is rolled back to it, so the pre-commit judgment still
        // runs on a live transaction and a right lost while the write waited is answered `forbidden`, never with the state of
        // the object the write collided with. A declaration without the hook pays nothing.
        const hooked = declaration.authorizeAtCommit !== undefined;
        if (hooked) await tx.execute(sql.raw(`SAVEPOINT ${WRITE_SAVEPOINT}`));
        let result: ActionAnswer;
        try {
          const written = await declaration.handle(tx, actor, input, actionContext);
          if (spec.concurrency === 'version' && typeof written.version !== 'string') {
            throw new Error(`action ${spec.id}: a versioned write must return the new version`);
          }
          const data: unknown = JSON.parse(JSON.stringify(written.data ?? null));
          result = answer(correlationId, 'ok', { data, version: written.version });
          // Never answer `ok` for a write that cannot replay: roll back the dispatcher's transaction.
          if (!fitsReplayRecord(result)) throw new ReplayTooLargeError();
          checkReceipt(data, written.version);
          await idempotency.record(tx, actor.actor_id, key, requestHash, 200, result, {
            responseBodyMaxBytes: MENU_ACTION_REPLAY_MAX_BYTES,
          });
        } catch (error) {
          // Any failure of a hooked write is judged before it is answered: a lost right (`forbidden`) or token (401) wins;
          // otherwise the original failure stands. The dispatcher's transaction rolls back either way.
          if (hooked) {
            await tx.execute(sql.raw(`ROLLBACK TO SAVEPOINT ${WRITE_SAVEPOINT}`));
            await judgeFinalAuthority(declaration, tx, actor, input);
          }
          throw error;
        }
        // Last statement before COMMIT: nothing the write waited on can come after this judgment. The savepoint is left
        // open (COMMIT releases it), so the success path pays one extra statement only.
        await judgeFinalAuthority(declaration, tx, actor, input);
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

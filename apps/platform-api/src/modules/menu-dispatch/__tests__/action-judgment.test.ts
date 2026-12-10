import { randomUUID } from 'node:crypto';

import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  COOKIE,
  CSRF,
  stubDb,
  stubSessionService,
  transportApp,
} from '../../../test-support/platform-route-stubs.js';
import { runAsToken } from '../../../lib/auth-context.js';
import {
  MENU_ACTION_REPLAY_MAX_BYTES,
  createMenuActionEngine,
  fitsReplayRecord,
  judgeActionShape,
  judgeIdempotencyKey,
} from '../action.js';
import { menuActionRoutes } from '../routes.js';
import { MenuActionInvalidError, MenuActionNotFoundError } from '../types.js';
import { registryOf, testAction } from './test-declarations.js';

const recorded: unknown[] = [];
vi.mock('../../core/idempotency/idempotency-service.js', () => ({
  createIdempotencyService: () => ({
    lookup: async () => ({ kind: 'miss' }),
    record: async (...args: unknown[]) => {
      recorded.push(args);
    },
  }),
}));

const key = randomUUID();
const base = { action: 'test.save', context: {}, input: { name: 'a' }, idempotencyKey: key };
const versioned = { ...base, expectedVersion: '1' };

describe('judgeIdempotencyKey (step 2)', () => {
  it('accepts a UUID', () => expect(judgeIdempotencyKey(key)).toBeNull());
  it.each([
    ['undefined', undefined, 'required'],
    ['null', null, 'required'],
    ['empty', '', 'required'],
    ['not a string', 7, 'malformed'],
    ['not a UUID', 'abc', 'malformed'],
    ['UUID with a suffix', `${key}x`, 'malformed'],
  ])('rejects %s with idempotencyKey/%s', (_name, value, code) => {
    expect(judgeIdempotencyKey(value)).toEqual({ path: ['idempotencyKey'], code });
  });
});

describe('judgeActionShape (step 1)', () => {
  const plain = registryOf([], [testAction().declaration]);
  const version = registryOf([], [testAction({ concurrency: 'version' }).declaration]);

  it('accepts the exact request, with or without a key (step 2 judges the key)', () => {
    expect(judgeActionShape(base, plain)).toMatchObject({ ok: true, expectedVersion: null });
    const { idempotencyKey: _key, ...noKey } = base;
    expect(judgeActionShape(noKey, plain)).toMatchObject({ ok: true });
    expect(judgeActionShape(versioned, version)).toMatchObject({ ok: true, expectedVersion: '1' });
  });

  it.each([
    ['null body', null, plain],
    ['array body', [], plain],
    ['unknown action', { ...base, action: 'test.gone' }, plain],
    ['extra top-level key', { ...base, extra: 1 }, plain],
    ['actor smuggled at top level', { ...base, actorId: 'x' }, plain],
    ['missing context', { action: base.action, input: base.input, idempotencyKey: key }, plain],
    ['missing input', { action: base.action, context: {}, idempotencyKey: key }, plain],
    ['context carries scopeId', { ...base, context: { scopeId: 'MEM' } }, plain],
    ['context not an object', { ...base, context: [] }, plain],
    ['input not an object', { ...base, input: null }, plain],
    ['expectedVersion on a none action', { ...base, expectedVersion: '1' }, plain],
    ['version action without expectedVersion', base, version],
    ['version action with a non-string expectedVersion', { ...base, expectedVersion: 1 }, version],
  ])('rejects %s as an error', (_name, body, registry) => {
    expect(judgeActionShape(body, registry)).toMatchObject({ ok: false });
  });
});

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

async function build(allow = true) {
  const { declaration, calls } = testAction({}, { allow });
  const stub = stubDb();
  const instance = await transportApp(async (scoped) => {
    await scoped.register(menuActionRoutes, {
      prefix: '/api/v1/menu-action',
      sessionService: stubSessionService(),
      workspaceId: '11111111-1111-4111-8111-111111111111',
      db: stub.db,
      registry: registryOf([], [declaration]),
    });
  }, null);
  app = instance;
  return { app: instance, calls };
}

const send = (
  instance: FastifyInstance,
  payload: unknown,
  headers: Record<string, string> = { ...COOKIE, 'x-csrf-token': CSRF },
) =>
  instance.inject({ method: 'POST', url: '/api/v1/menu-action', headers, payload: payload as never });

describe('POST /api/v1/menu-action (judgment before the transaction)', () => {
  it('answers 401 without a session, before the shape or CSRF', async () => {
    const { app: instance } = await build();
    expect((await send(instance, { nonsense: true }, {})).statusCode).toBe(401);
  });

  it.each([
    ['no CSRF header', COOKIE],
    ['a wrong CSRF token', { ...COOKIE, 'x-csrf-token': 'nope' }],
  ])('answers 403 csrf.invalid with %s, never reaching the handler', async (_name, headers) => {
    const { app: instance, calls } = await build();
    const res = await send(instance, base, headers);
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ code: 'csrf.invalid' });
    expect(calls.handled).toBe(0);
  });

  it.each([
    ['unknown action', { ...base, action: 'test.gone' }],
    ['extra top-level key', { ...base, extra: 1 }],
    ['context key', { ...base, context: { scopeId: null } }],
  ])('judges %s as HTTP 200 error without a transaction', async (_name, payload) => {
    const { app: instance, calls } = await build();
    const res = await send(instance, payload);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ outcome: 'error', data: null, version: null, fieldErrors: [], replayed: false });
    expect(typeof res.json().correlationId).toBe('string');
    expect(calls.handled).toBe(0);
  });

  it('judges malformed JSON as an error answer, not a framework 4xx', async () => {
    const { app: instance } = await build();
    const res = await instance.inject({
      method: 'POST',
      url: '/api/v1/menu-action',
      headers: { ...COOKIE, 'x-csrf-token': CSRF, 'content-type': 'application/json' },
      payload: '{not json',
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ outcome: 'error' });
  });

  it.each([
    ['missing', undefined, 'required'],
    ['empty', '', 'required'],
    ['not a UUID', 'abc', 'malformed'],
  ])('answers invalid idempotencyKey/%s before permission', async (_name, value, code) => {
    // The action is denied to everyone: invalid still wins, because step 2 precedes step 3.
    const { app: instance, calls } = await build(false);
    const { idempotencyKey: _key, ...rest } = base;
    const res = await send(instance, value === undefined ? rest : { ...rest, idempotencyKey: value });
    expect(res.json()).toMatchObject({
      outcome: 'invalid',
      fieldErrors: [{ path: ['idempotencyKey'], code }],
    });
    expect(calls.handled).toBe(0);
  });

  it('answers forbidden before any transaction when the action permission is missing', async () => {
    const { app: instance, calls } = await build(false);
    const res = await send(instance, base);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ outcome: 'forbidden', data: null, version: null });
    expect(calls.handled).toBe(0);
  });

  it('does not claim a sibling path', async () => {
    const { app: instance } = await build();
    const res = await instance.inject({
      method: 'POST',
      url: '/api/v1/menu-action/other',
      headers: { ...COOKIE, 'x-csrf-token': CSRF },
      payload: base,
    });
    expect(res.statusCode).toBe(404);
  });
});

describe('fitsReplayRecord (F4)', () => {
  it('accepts an answer within the replay bound and refuses one over it, counting UTF-8 bytes', () => {
    expect(fitsReplayRecord({ data: { text: 'x'.repeat(1000) } })).toBe(true);
    expect(fitsReplayRecord({ data: { text: 'x'.repeat(MENU_ACTION_REPLAY_MAX_BYTES) } })).toBe(false);
    // 3 bytes per char: under the limit by length, over it by bytes.
    expect(fitsReplayRecord({ data: '가'.repeat(MENU_ACTION_REPLAY_MAX_BYTES / 3) })).toBe(false);
  });
});

describe('MenuActionInvalidError (step 8 channel for DB-judged refusals)', () => {
  const actor = { actor_id: 'a', workspace_id: 'w', role_level: 'admin' } as never;

  async function runWith(handle: () => Promise<{ data: unknown; version: string | null }>) {
    const { declaration } = testAction();
    declaration.handle = handle;
    let rolledBack = false;
    const db = {
      transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
        try {
          return await fn({ execute: async () => undefined });
        } catch (error) {
          rolledBack = true;
          throw error;
        }
      },
    };
    const engine = createMenuActionEngine({ db: db as never, registry: registryOf([], [declaration]) });
    return { result: await engine.run(actor, base, 'corr-1'), rolledBack: () => rolledBack };
  }

  it('answers invalid with the thrown field errors, rolls back and records nothing', async () => {
    recorded.length = 0;
    const run = await runWith(async () => {
      throw new MenuActionInvalidError([{ path: ['code'], code: 'duplicate' }]);
    });
    expect(run.result).toMatchObject({
      outcome: 'invalid',
      data: null,
      version: null,
      replayed: false,
      fieldErrors: [{ path: ['code'], code: 'duplicate' }],
    });
    expect(run.rolledBack()).toBe(true);
    expect(recorded).toEqual([]);
  });

  it('lets any other handler throw escape (a programmer error is not an invalid answer)', async () => {
    await expect(
      runWith(async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
  });

  it('keeps the success shape: a normal handler answers ok and records the answer', async () => {
    recorded.length = 0;
    const run = await runWith(async () => ({ data: { saved: true }, version: '2' }));
    expect(run.result).toMatchObject({ outcome: 'ok', version: '2' });
    expect(recorded).toHaveLength(1);
  });
});

describe('authorize receives the raw request input (before replay and after the idempotency lock)', () => {
  it('passes `input` at both call sites', async () => {
    const { declaration } = testAction();
    const authorize = vi.fn(async () => true);
    declaration.authorize = authorize;
    const db = { transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn({ execute: async () => undefined }) };
    const engine = createMenuActionEngine({ db: db as never, registry: registryOf([], [declaration]) });
    const result = await engine.run({ actor_id: 'a', workspace_id: 'w', role_level: 'admin' } as never, base, 'corr-2');
    expect(result.outcome).toBe('ok');
    expect(authorize).toHaveBeenCalledTimes(2);
    for (const call of authorize.mock.calls as unknown[][]) expect(call[2]).toEqual({ name: 'a' });
  });
});

it('prepares a fresh action outside its transactions and rechecks permission before writing', async () => {
  const { declaration } = testAction();
  let transactions = 0;
  let allowed = true;
  const write = vi.fn(async () => ({ data: { prepared: true }, version: null }));
  declaration.authorize = async () => allowed;
  declaration.prepare = () => async () => {
    expect(transactions).toBe(0);
    allowed = false;
    return write;
  };
  const db = {
    async transaction(fn: (tx: unknown) => Promise<unknown>) {
      transactions += 1;
      try {
        return await fn({ execute: async () => undefined });
      } finally {
        transactions -= 1;
      }
    },
  };
  const engine = createMenuActionEngine({ db: db as never, registry: registryOf([], [declaration]) });
  const actor = { actor_id: 'a', workspace_id: 'w', role_level: 'admin' } as never;
  expect(await engine.run(actor, base, 'prepared')).toMatchObject({ outcome: 'forbidden' });
  expect(write).not.toHaveBeenCalled();
});

// #3431: a declaration with `authorizeAtCommit` gets one judgment as the last statement of its write transaction.
describe('authorizeAtCommit (the pre-commit judgment, #3431)', () => {
  const requestActor = { actor_id: 'a', workspace_id: 'w', role_level: 'admin' };
  const demoted = { ...requestActor, role_level: 'developer' };

  function engineWith(
    hook: (actor: { role_level: string }) => Promise<boolean>,
    opts: {
      handle?: () => Promise<{ data: unknown; version: string | null }>;
      fresh?: typeof demoted | null;
      tokenActive?: boolean;
      concurrency?: 'none' | 'version';
      authorize?: (actor: { role_level: string }) => Promise<boolean>;
    } = {},
  ) {
    const { declaration } = testAction(opts.concurrency ? { concurrency: opts.concurrency } : {});
    if (opts.handle) declaration.handle = opts.handle;
    if (opts.authorize) declaration.authorize = opts.authorize as never;
    const seen = { recordedBeforeHook: -1, hookActors: [] as unknown[] };
    declaration.authorizeAtCommit = async (actor) => {
      seen.recordedBeforeHook = recorded.length;
      seen.hookActors.push(actor);
      return hook(actor);
    };
    let rolledBack = false;
    const db = {
      transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
        try {
          return await fn({ execute: async () => undefined });
        } catch (error) {
          rolledBack = true;
          throw error;
        }
      },
    };
    const currentActor = vi.fn(async () => (opts.fresh === undefined ? demoted : opts.fresh));
    const tokenIsActive = vi.fn(async () => opts.tokenActive ?? true);
    const engine = createMenuActionEngine({ db: db as never, registry: registryOf([], [declaration]), currentActor, tokenIsActive });
    return { engine, seen, currentActor, tokenIsActive, rolledBack: () => rolledBack };
  }
  const body = (concurrency?: 'version') => (concurrency ? versioned : base);

  it('runs after the idempotency record; false answers forbidden and rolls the record back', async () => {
    recorded.length = 0;
    const t = engineWith(async () => false);
    const result = await t.engine.run(requestActor, body(), 'corr-h1');
    expect(result).toMatchObject({ outcome: 'forbidden', data: null, version: null, replayed: false });
    expect(t.seen.recordedBeforeHook).toBe(1);
    expect(t.rolledBack()).toBe(true);
  });

  it('true keeps the ok answer', async () => {
    recorded.length = 0;
    const t = engineWith(async () => true);
    expect(await t.engine.run(requestActor, body(), 'corr-h2')).toMatchObject({ outcome: 'ok', version: '2' });
    expect(t.rolledBack()).toBe(false);
    expect(recorded).toHaveLength(1);
  });

  it('receives the actor re-read on the transaction, not the request actor (role demoted while waiting)', async () => {
    const t = engineWith(async (actor) => actor.role_level === 'admin');
    expect((await t.engine.run(requestActor, body(), 'corr-h3')).outcome).toBe('forbidden');
    expect(t.seen.hookActors).toEqual([demoted]);
    expect(t.currentActor).toHaveBeenCalledWith(expect.anything(), requestActor);
  });

  it('an actor row gone from the workspace answers forbidden without calling the hook', async () => {
    const t = engineWith(async () => true, { fresh: null });
    expect((await t.engine.run(requestActor, body(), 'corr-h4')).outcome).toBe('forbidden');
    expect(t.seen.hookActors).toEqual([]);
    expect(t.rolledBack()).toBe(true);
  });

  it('a handler refusal is answered forbidden when the right is gone, and as invalid while it holds', async () => {
    const refuse = async () => {
      throw new MenuActionInvalidError([{ path: ['code'], code: 'duplicate' }]);
    };
    const lost = engineWith(async () => false, { handle: refuse });
    expect((await lost.engine.run(requestActor, body(), 'corr-h5')).outcome).toBe('forbidden');
    const kept = engineWith(async () => true, { handle: refuse });
    expect(await kept.engine.run(requestActor, body(), 'corr-h6')).toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['code'], code: 'duplicate' }] });
  });

  it.each([[true, 'not_found'], [false, 'forbidden']])('rolls back a missing target and judges the commit permission (%s)', async (allowed, outcome) => {
    recorded.length = 0;
    const handle = async () => { throw new MenuActionNotFoundError(); };
    const t = engineWith(async () => allowed, { handle });
    expect(await t.engine.run(requestActor, body(), 'corr-missing')).toMatchObject({
      outcome, data: null, version: null, replayed: false, fieldErrors: [],
    });
    expect(t.rolledBack()).toBe(true);
    expect(t.currentActor).toHaveBeenCalled();
    expect(recorded).toEqual([]);
  });

  it('a token call whose token is no longer active throws auth.token_invalid and rolls back', async () => {
    const t = engineWith(async () => true, { tokenActive: false });
    await expect(runAsToken('tok-1', ['test'], () => t.engine.run(requestActor, body(), 'corr-h7'))).rejects.toMatchObject({ code: 'auth.token_invalid' });
    expect(t.tokenIsActive).toHaveBeenCalledWith('tok-1', expect.anything());
    expect(t.rolledBack()).toBe(true);
  });

  it('a session call never looks a token up', async () => {
    const t = engineWith(async () => true, { tokenActive: false });
    expect((await t.engine.run(requestActor, body(), 'corr-h8')).outcome).toBe('ok');
    expect(t.tokenIsActive).not.toHaveBeenCalled();
  });

  it('step 7 re-authorizes a versioned write with the re-read actor: a demoted actor gets forbidden, not conflict', async () => {
    const authorize = vi.fn(async (actor: { role_level: string }) => actor.role_level === 'admin');
    const stale = engineWith(async () => true, { concurrency: 'version', authorize });
    const answer = await stale.engine.run(requestActor, { ...versioned, expectedVersion: 'stale' }, 'corr-h9');
    expect(answer.outcome).toBe('forbidden');
  });

  it('a declaration without the hook runs as before: no actor re-read, no token lookup', async () => {
    recorded.length = 0;
    const { declaration } = testAction();
    const currentActor = vi.fn(async () => demoted);
    const tokenIsActive = vi.fn(async () => false);
    const db = { transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn({ execute: async () => undefined }) };
    const engine = createMenuActionEngine({ db: db as never, registry: registryOf([], [declaration]), currentActor, tokenIsActive });
    const answer = await runAsToken('tok-2', ['test'], () => engine.run(requestActor, base, 'corr-h10'));
    expect(answer.outcome).toBe('ok');
    expect(currentActor).not.toHaveBeenCalled();
    expect(tokenIsActive).not.toHaveBeenCalled();
  });

  it('refuses to build when a declaration has the hook but no token check is wired (fail closed at startup)', () => {
    const { declaration } = testAction();
    declaration.authorizeAtCommit = async () => true;
    const db = { transaction: async () => undefined };
    expect(() => createMenuActionEngine({ db: db as never, registry: registryOf([], [declaration]) })).toThrow(/tokenIsActive/);
  });
});

// #3431 review round 2 (F11): a hooked write runs inside a savepoint, so a database error that aborts the transaction (a unique
// violation mapped to `invalid`) is rolled back to the savepoint and the pre-commit judgment still runs on a live transaction.
describe('authorizeAtCommit after a database error (savepoint, #3431 F11)', () => {
  const requestActor = { actor_id: 'a', workspace_id: 'w', role_level: 'admin' };
  const aborted = () => Object.assign(new Error('current transaction is aborted'), { code: '25P02' });
  const statementOf = (query: { queryChunks?: { value?: string[] }[] }) =>
    (query.queryChunks ?? []).map((chunk) => chunk.value?.join('') ?? '?').join('').trim();

  /** A transaction that is aborted by the handler's failed insert until `ROLLBACK TO SAVEPOINT`, like PostgreSQL's. */
  function abortingEngine(hold: boolean, opts: { hook?: boolean; tokenActive?: boolean } = {}) {
    const { declaration } = testAction();
    const statements: string[] = [];
    const state = { aborted: false };
    const tx = {
      execute: async (query: never) => {
        const text = statementOf(query);
        if (state.aborted && !text.startsWith('ROLLBACK TO SAVEPOINT')) throw aborted();
        if (text.startsWith('ROLLBACK TO SAVEPOINT')) state.aborted = false;
        statements.push(text.split(' ')[0] === 'SELECT' ? 'lock' : text);
      },
    };
    declaration.handle = async () => {
      state.aborted = true;
      throw new MenuActionInvalidError([{ path: ['modelId'], code: 'open_project_exists' }]);
    };
    if (opts.hook !== false) {
      declaration.authorizeAtCommit = async () => {
        if (state.aborted) throw aborted();
        return hold;
      };
    }
    const db = { transaction: async (fn: (handle: unknown) => Promise<unknown>) => fn(tx) };
    const currentActor = vi.fn(async (_tx: unknown, actor: typeof requestActor) => {
      if (state.aborted) throw aborted();
      return actor;
    });
    const tokenIsActive = vi.fn(async () => {
      if (state.aborted) throw aborted();
      return opts.tokenActive ?? true;
    });
    const engine = createMenuActionEngine({ db: db as never, registry: registryOf([], [declaration]), currentActor, tokenIsActive });
    return { engine, statements };
  }

  it('a right lost while waiting answers forbidden, not the duplicate (no state of the open target)', async () => {
    const t = abortingEngine(false);
    const answer = await t.engine.run(requestActor, base, 'corr-s1');
    expect(answer).toMatchObject({ outcome: 'forbidden', fieldErrors: [], data: null, version: null });
    expect(t.statements).toEqual(['lock', 'SAVEPOINT menu_action_write', 'ROLLBACK TO SAVEPOINT menu_action_write']);
  });

  it('a right kept answers the original invalid', async () => {
    const t = abortingEngine(true);
    expect(await t.engine.run(requestActor, base, 'corr-s2')).toMatchObject({
      outcome: 'invalid',
      fieldErrors: [{ path: ['modelId'], code: 'open_project_exists' }],
    });
  });

  it('a token revoked while waiting answers 401 after the rollback to the savepoint', async () => {
    const t = abortingEngine(true, { tokenActive: false });
    await expect(runAsToken('tok-s', ['test'], () => t.engine.run(requestActor, base, 'corr-s3'))).rejects.toMatchObject({ code: 'auth.token_invalid' });
  });

  it('a declaration without the hook pays no savepoint', async () => {
    const t = abortingEngine(true, { hook: false });
    expect((await t.engine.run(requestActor, base, 'corr-s4')).outcome).toBe('invalid');
    expect(t.statements).toEqual(['lock']);
  });
});

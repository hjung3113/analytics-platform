import { randomUUID } from 'node:crypto';

import { expect, it, vi } from 'vitest';

import { runAsToken } from '../../../lib/auth-context.js';
import type { PlatformActor } from '../../platform-port/permissions.js';
import { createMenuActionEngine } from '../action.js';
import { registryOf, testAction } from './test-declarations.js';

const { lookup, record } = vi.hoisted(() => ({
  lookup: vi.fn<() => Promise<unknown>>(),
  record: vi.fn<() => Promise<void>>(),
}));
vi.mock('../../core/idempotency/idempotency-service.js', () => ({
  createIdempotencyService: () => ({ lookup, record }),
}));

const base = { action: 'test.save', context: {}, input: { name: 'a' }, idempotencyKey: randomUUID() };

it.each(['match', 'mismatch'] as const)('judges a %s receipt under the key lock before reading domain data', async kind => {
  const { declaration } = testAction();
  declaration.receiptPaths = { metadata: { roundId: 'Synthetic replay marker.' } };
  const trace: string[] = [];
  declaration.validate = vi.fn(() => []);
  declaration.handle = vi.fn(async () => ({ data: null, version: null }));
  const db = {
    transaction: async (run: (tx: unknown) => Promise<unknown>) => {
      trace.push('transaction');
      return run({ execute: async () => { trace.push('key lock'); } });
    },
  };
  lookup.mockImplementationOnce(async () => {
    trace.push('receipt');
    return { kind, body: { outcome: 'ok', data: { roundId: 'saved' } } };
  });
  const engine = createMenuActionEngine({
    db: db as never,
    registry: registryOf([], [declaration]),
    currentActor: async (_tx, actor) => { trace.push('actor refresh'); return actor; },
    tokenIsActive: async () => true,
  });
  const actor = { actor_id: 'a', workspace_id: 'w', role_level: 'admin' } as never;
  const result = await engine.run(actor, base, 'receipt');
  expect(result).toMatchObject(kind === 'match'
    ? { outcome: 'ok', replayed: true, data: { roundId: 'saved' } }
    : { outcome: 'error', message: 'idempotency_key_reuse' });
  expect(trace).toEqual(kind === 'match' ? ['transaction', 'key lock', 'receipt', 'actor refresh'] : ['transaction', 'key lock', 'receipt']);
  expect(declaration.validate).not.toHaveBeenCalled();
  expect(declaration.handle).not.toHaveBeenCalled();
});

it.each(['visible', 'missing'] as const)('judges authority lost during a %s replay target wait', async visibility => {
  const { declaration } = testAction();
  const requestActor = { actor_id: 'a', workspace_id: 'w', role_level: 'admin' } as const;
  let actor: PlatformActor = requestActor;
  let startTarget: () => void = () => undefined;
  let judgeTarget: (result: typeof visibility) => void = () => undefined;
  const started = new Promise<void>(resolve => { startTarget = resolve; });
  const judged = new Promise<typeof visibility>(resolve => { judgeTarget = resolve; });
  declaration.receiptPaths = { targets: ['id'] };
  declaration.replayTargets = () => [{ kind: 'test.target', id: 'saved' }];
  declaration.authorizeAtCommit = async current => current.role_level === 'admin';
  const handle = vi.spyOn(declaration, 'handle');
  lookup.mockResolvedValueOnce({ kind: 'match', body: { outcome: 'ok', data: { id: 'saved' } } });
  const db = { transaction: async (run: (tx: unknown) => Promise<unknown>) => run({ execute: async () => undefined }) };
  const registry = registryOf([], [declaration], {
    'test.target': async () => {
      startTarget();
      return judged;
    },
  });
  const engine = createMenuActionEngine({
    db: db as never,
    registry,
    currentActor: async () => actor,
    tokenIsActive: async () => true,
  });
  const replay = engine.run(requestActor, base, 'corr-replay');
  await Promise.race([started, replay]);
  actor = { ...requestActor, role_level: 'developer' };
  judgeTarget(visibility);
  expect(await replay).toMatchObject({ outcome: 'forbidden', data: null, replayed: false });
  expect(handle).not.toHaveBeenCalled();
});

it.each([
  ['missing', 'not_found'],
  ['forbidden', 'forbidden'],
] as const)('judges replay targets in order and stops at %s', async (visibility, outcome) => {
  const { declaration } = testAction();
  declaration.receiptPaths = { targets: ['id'] };
  declaration.replayTargets = () => ['first', 'second', 'third'].map(id => ({ kind: 'test.target', id }));
  const seen: string[] = [];
  const registry = registryOf([], [declaration], {
    'test.target': async (_tx, _actor, id) => {
      seen.push(id);
      return id === 'second' ? visibility : 'visible';
    },
  });
  const db = { transaction: async (run: (tx: unknown) => Promise<unknown>) => run({ execute: async () => undefined }) };
  lookup.mockResolvedValueOnce({ kind: 'match', body: { outcome: 'ok', data: { id: 'saved' } } });
  const engine = createMenuActionEngine({ db: db as never, registry, currentActor: async (_tx, actor) => actor, tokenIsActive: async () => true });
  const actor = { actor_id: 'a', workspace_id: 'w', role_level: 'admin' } as const;
  expect(await engine.run(actor, base, 'corr-replay')).toMatchObject({ outcome, data: null, replayed: false });
  expect(seen).toEqual(['first', 'second']);
});

it('refuses a hook-less token replay when the token is revoked during target judgment', async () => {
  const { declaration } = testAction();
  let active = true;
  declaration.receiptPaths = { targets: ['id'] };
  declaration.replayTargets = () => [{ kind: 'test.target', id: 'saved' }];
  lookup.mockResolvedValueOnce({ kind: 'match', body: { outcome: 'ok', data: { id: 'saved' } } });
  const registry = registryOf([], [declaration], {
    'test.target': async () => {
      active = false;
      return 'visible';
    },
  });
  const db = { transaction: async (run: (tx: unknown) => Promise<unknown>) => run({ execute: async () => undefined }) };
  const engine = createMenuActionEngine({
    db: db as never,
    registry,
    tokenIsActive: async () => active,
    currentActor: async (_tx, actor) => actor,
  });
  const actor = { actor_id: 'a', workspace_id: 'w', role_level: 'admin' } as const;
  await expect(runAsToken('token', ['test'], () => engine.run(actor, base, 'receipt')))
    .rejects.toMatchObject({ code: 'auth.token_invalid' });
});

it('throws on an unregistered replay target kind', async () => {
  const { declaration } = testAction();
  declaration.receiptPaths = { targets: ['id'] };
  declaration.replayTargets = () => [{ kind: 'test.unregistered', id: 'saved' }];
  lookup.mockResolvedValueOnce({ kind: 'match', body: { outcome: 'ok', data: { id: 'saved' } } });
  const db = { transaction: async (run: (tx: unknown) => Promise<unknown>) => run({ execute: async () => undefined }) };
  const engine = createMenuActionEngine({ db: db as never, registry: registryOf([], [declaration]), tokenIsActive: async () => true });
  const actor = { actor_id: 'a', workspace_id: 'w', role_level: 'admin' } as const;
  await expect(engine.run(actor, base, 'corr-replay')).rejects.toThrow('test.unregistered');
});

const receiptDb = {
  transaction: async (run: (tx: unknown) => Promise<unknown>) => run({ execute: async () => undefined }),
};
const receiptActor = { actor_id: 'a', workspace_id: 'w', role_level: 'admin' } as const;

it.each([
  ['a string', 'slug'],
  ['a serialized Date', new Date('2026-01-01T00:00:00Z')],
])('rejects an undeclared write receipt with %s before recording it', async (_value, unexpected) => {
  const { declaration } = testAction({}, { write: { data: { unexpected }, version: null } });
  lookup.mockResolvedValueOnce({ kind: 'miss' });
  record.mockClear();
  const engine = createMenuActionEngine({
    db: receiptDb as never,
    registry: registryOf([], [declaration]),
    currentActor: async (_tx, actor) => actor,
    tokenIsActive: async () => true,
  });

  await expect(engine.run(receiptActor, base, 'receipt')).rejects.toThrow('action test.save: receipt path receipt.unexpected is not declared');
  expect(record).not.toHaveBeenCalled();
});

it('gives authority lost during an invalid write precedence over its receipt error', async () => {
  const { declaration } = testAction({}, { write: { data: { unexpected: 'slug' }, version: null } });
  declaration.authorizeAtCommit = async actor => actor.role_level === 'admin';
  lookup.mockResolvedValueOnce({ kind: 'miss' });
  record.mockClear();
  const engine = createMenuActionEngine({
    db: receiptDb as never,
    registry: registryOf([], [declaration]),
    currentActor: async (_tx, actor) => ({ ...actor, role_level: 'developer' }),
    tokenIsActive: async () => true,
  });

  expect(await engine.run(receiptActor, base, 'receipt')).toMatchObject({ outcome: 'forbidden', data: null });
  expect(record).not.toHaveBeenCalled();
});

it('rejects an undeclared stored receipt before judging targets or returning stored data', async () => {
  const { declaration } = testAction();
  declaration.receiptPaths = { targets: ['id'] };
  declaration.replayTargets = () => [{ kind: 'test.target', id: 'saved' }];
  lookup.mockResolvedValueOnce({ kind: 'match', body: { outcome: 'ok', data: { id: 'saved', unexpected: 'stored' } } });
  const judge = vi.fn(async () => 'visible' as const);
  const engine = createMenuActionEngine({
    db: receiptDb as never,
    registry: registryOf([], [declaration], { 'test.target': judge }),
    currentActor: async (_tx, actor) => actor,
    tokenIsActive: async () => true,
  });

  await expect(engine.run(receiptActor, base, 'receipt')).rejects.toThrow('action test.save: receipt path receipt.unexpected is not declared');
  expect(judge).not.toHaveBeenCalled();
});

it('rejects a literal key that aliases a declared target before any replay judgment', async () => {
  const { declaration } = testAction();
  declaration.receiptPaths = { targets: ['id', 'item.id'] };
  declaration.replayTargets = () => [{ kind: 'test.target', id: 'saved' }];
  lookup.mockResolvedValueOnce({ kind: 'match', body: { outcome: 'ok', data: { id: 'saved', 'item.id': 'aliased' } } });
  const judge = vi.fn(async () => 'visible' as const);
  const engine = createMenuActionEngine({
    db: receiptDb as never,
    registry: registryOf([], [declaration], { 'test.target': judge }),
    currentActor: async (_tx, actor) => actor,
    tokenIsActive: async () => true,
  });

  await expect(engine.run(receiptActor, base, 'receipt')).rejects.toThrow('receipt["item.id"]');
  expect(judge).not.toHaveBeenCalled();
});

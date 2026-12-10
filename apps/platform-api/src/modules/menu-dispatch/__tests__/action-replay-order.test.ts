import { randomUUID } from 'node:crypto';

import { expect, it, vi } from 'vitest';

import { createMenuActionEngine } from '../action.js';
import { registryOf, testAction } from './test-declarations.js';

const lookup = vi.hoisted(() => vi.fn<() => Promise<unknown>>());
vi.mock('../../core/idempotency/idempotency-service.js', () => ({
  createIdempotencyService: () => ({ lookup }),
}));

const base = { action: 'test.save', context: {}, input: { name: 'a' }, idempotencyKey: randomUUID() };

it.each(['match', 'mismatch'] as const)('judges a %s receipt under the key lock before reading domain data', async kind => {
  const { declaration } = testAction();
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
  const engine = createMenuActionEngine({ db: db as never, registry: registryOf([], [declaration]) });
  const actor = { actor_id: 'a', workspace_id: 'w', role_level: 'admin' } as never;
  const result = await engine.run(actor, base, 'receipt');
  expect(result).toMatchObject(kind === 'match'
    ? { outcome: 'ok', replayed: true, data: { roundId: 'saved' } }
    : { outcome: 'error', message: 'idempotency_key_reuse' });
  expect(trace).toEqual(['transaction', 'key lock', 'receipt']);
  expect(declaration.validate).not.toHaveBeenCalled();
  expect(declaration.handle).not.toHaveBeenCalled();
});

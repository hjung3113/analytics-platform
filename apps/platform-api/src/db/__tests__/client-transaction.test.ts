import type { PgTransactionConfig } from 'drizzle-orm/pg-core';
import type pg from 'pg';
import { describe, expect, it, vi } from 'vitest';

import { driverError } from '../../lib/pg-unique-violation.js';
import { createDb, dbOnClient, transactionOnPool } from '../client.js';

function syntheticClient(failures: ReadonlyMap<string, Error> = new Map()) {
  const query = vi.fn(async ({ text }: { text: string }) => {
    const failure = failures.get(text);
    if (failure) throw failure;
    return { rows: [] };
  });
  const release = vi.fn();
  return {
    client: { query, release } as unknown as pg.PoolClient,
    commands: () => query.mock.calls.map(([{ text }]) => text),
    release,
  };
}

async function withPool<T>(
  client: pg.PoolClient,
  test: (handle: ReturnType<typeof createDb>) => Promise<T>,
): Promise<T> {
  const handle = createDb('');
  vi.spyOn(handle.pool, 'connect').mockImplementation(async () => client);
  try {
    return await test(handle);
  } finally {
    await handle.close();
  }
}

describe('createDb transactions', () => {
  it('settles the checkout when initialization rejects', async () => {
    const failure = new Error('Initialization failed');
    const { client, commands, release } = syntheticClient(new Map([['begin', failure]]));
    const work = vi.fn(async () => 'value');

    await withPool(client, async ({ db }) => {
      expect(await db.transaction(work).catch(driverError)).toBe(failure);
      expect(work).not.toHaveBeenCalled();
      expect(commands()).toEqual(['begin']);
      expect(release.mock.calls).toEqual([[true]]);
    });
  });

  const configured: PgTransactionConfig = {
    isolationLevel: 'repeatable read',
    accessMode: 'read only',
    deferrable: false,
  };

  it.each([
    { mode: 'default', config: undefined, begin: 'begin' },
    { mode: 'empty', config: {}, begin: 'begin ' },
    { mode: 'explicit', config: configured, begin: 'begin isolation level repeatable read read only not deferrable' },
  ])('settles a successful checkout with $mode options', async ({ config, begin }) => {
    const { client, commands, release } = syntheticClient();

    await withPool(client, async ({ db }) => {
      await expect(db.transaction(async tx => tx.transaction(async () => 'value'), config))
        .resolves.toBe('value');
      expect(commands()).toEqual([begin, 'savepoint sp1', 'release savepoint sp1', 'commit']);
      expect(release.mock.calls).toEqual([[]]);
    });
  });

  it('preserves the callback rejection after rollback', async () => {
    const failure = { reason: 'Work failed' };
    const { client, commands, release } = syntheticClient();

    await withPool(client, async ({ db }) => {
      await expect(db.transaction(async () => { throw failure; })).rejects.toBe(failure);
      expect(commands()).toEqual(['begin', 'rollback']);
      expect(release.mock.calls).toEqual([[]]);
    });
  });

  it('starts a fresh transaction when the pool reuses a connection', async () => {
    const { client, commands, release } = syntheticClient();

    await withPool(client, async ({ db }) => {
      const first = await db.transaction(async tx => tx, { accessMode: 'read only' });
      const second = await db.transaction(async tx => tx);
      expect(second).not.toBe(first);
      expect(commands()).toEqual(['begin read only', 'commit', 'begin', 'commit']);
      expect(release.mock.calls).toEqual([[], []]);
    });
  });

  it.each(['commit', 'rollback'] as const)('settles the checkout when %s rejects', async terminal => {
    const failure = new Error('Terminal command failed');
    const { client, commands, release } = syntheticClient(new Map([[terminal, failure]]));

    await withPool(client, async ({ db }) => {
      const work = async () => {
        if (terminal === 'rollback') throw failure;
      };
      expect(await db.transaction(work).catch(driverError)).toBe(failure);
      expect(commands()).toEqual(terminal === 'commit' ? ['begin', 'commit', 'rollback'] : ['begin', 'rollback']);
      expect(release.mock.calls).toEqual([[true]]);
    });
  });

  it('leaves a client-bound checkout with its caller after a nested rollback', async () => {
    const failure = new Error('Nested work failed');
    const { client, commands, release } = syntheticClient();

    await dbOnClient(client).transaction(async tx => {
      await expect(tx.transaction(async () => { throw failure; })).rejects.toBe(failure);
    });
    expect(commands()).toEqual(['begin', 'savepoint sp1', 'rollback to savepoint sp1', 'commit']);
    expect(release).not.toHaveBeenCalled();
  });

  it('supports an explicit pool transaction with its own options', async () => {
    const { client, commands, release } = syntheticClient();

    await withPool(client, async ({ db }) => {
      await expect(transactionOnPool(db, async () => 'value', configured)).resolves.toBe('value');
      expect(commands()).toEqual(['begin isolation level repeatable read read only not deferrable', 'commit']);
      expect(release.mock.calls).toEqual([[]]);
    });
  });
});

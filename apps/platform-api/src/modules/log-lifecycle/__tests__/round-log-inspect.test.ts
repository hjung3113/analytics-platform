import { randomUUID } from 'node:crypto';

import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { expect, it, vi } from 'vitest';

import type { Db } from '../../../db/client.js';
import { roundLogInspectEndpoint } from '../round-log-inspect.js';

it('budgets and returns manifests from the same snapshot when a purge commits between reads', async () => {
  const actor = { actor_id: randomUUID(), workspace_id: randomUUID(), role_level: 'admin' } as const;
  const attachmentIds = Array.from({ length: 11 }, () => randomUUID());
  const entries = Array.from({ length: 100 }, (_, index) => ({
    name: `log-${index}.txt`, order: index + 1, sha256: 'b'.repeat(64), lineCount: 1, inflatedBytes: 1,
  }));
  let live = attachmentIds;
  const dialect = new PgDialect();
  const execute = (snapshot?: string[]) => async (statement: SQL) => {
    const state = snapshot ?? live;
    const { sql, params } = dialect.sqlToQuery(statement);
    const requested = params[0] as string[];
    const visible = state.filter(id => requested.includes(id));
    if (sql.includes('with owned as materialized')) {
      // Commit the purge after the metadata statement has captured its visible rows.
      live = attachmentIds.slice(1);
      return { rows: visible.map(id => ({
        id, name: 'received.zip', size_bytes: '100', sha256: 'a'.repeat(64), files: 100, inflated_bytes: '100',
        intake_profile: 'log-archive', owned: true, linked: false,
      })) };
    }
    expect(sql).toContain('select id, archive_entries');
    return { rows: visible.map(id => ({ id, archive_entries: entries })) };
  };
  const db = {
    execute: execute(),
    transaction: vi.fn(async (
      run: (tx: { execute: ReturnType<typeof execute> }) => Promise<unknown>,
      config?: Parameters<Db['transaction']>[1],
    ) => run({ execute: execute(config?.isolationLevel === 'repeatable read' ? live : undefined) })),
  };
  const inspect = roundLogInspectEndpoint({ db } as never);
  const request = {
    actor, scopes: [], context: {}, params: { attachmentIds }, sessionVersion: async () => '', correlationId: 'round-log-inspect',
  };

  expect(await inspect.handle(request)).toMatchObject({ outcome: 'ok', data: { rows: [
    ...attachmentIds.slice(0, 10).map(attachmentId => ({ attachmentId, ok: true })),
    { attachmentId: attachmentIds[10], ok: false, error: { code: 'log_total_too_large' } },
  ] } });
  expect(db.transaction).toHaveBeenCalledExactlyOnceWith(expect.any(Function), {
    isolationLevel: 'repeatable read', accessMode: 'read only',
  });
});

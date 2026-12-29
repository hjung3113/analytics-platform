import { describe, expect, it } from 'vitest';

import type { Tx } from '../../../../db/tx.js';
import {
  IDEMPOTENCY_RESPONSE_BODY_MAX_BYTES,
  createIdempotencyService,
} from '../idempotency-service.js';

// A DB-free spy: `record` only calls insert().values().onConflictDoNothing().
function spyTx() {
  const inserted: Array<Record<string, unknown>> = [];
  const tx = {
    insert: () => ({
      values: (row: Record<string, unknown>) => {
        inserted.push(row);
        return { onConflictDoNothing: async () => undefined };
      },
    }),
  } as unknown as Tx;
  return { tx, inserted };
}

const service = createIdempotencyService();
const bodyOf = (bytes: number) => ({ text: 'x'.repeat(bytes) });

describe('idempotency response byte bound', () => {
  it('defaults to 16 KiB for every caller that passes no option', async () => {
    const { tx, inserted } = spyTx();
    await service.record(tx, 'a', 'k', 'h', 200, bodyOf(IDEMPOTENCY_RESPONSE_BODY_MAX_BYTES));
    expect(inserted[0]?.requestHash).toBe('response-body-skipped:h');
    expect(inserted[0]?.responseBody).toEqual({
      skipped: true,
      reason: 'response_body_exceeds_16kb',
    });
  });

  it('stores a body under the default bound unchanged', async () => {
    const { tx, inserted } = spyTx();
    const body = bodyOf(100);
    await service.record(tx, 'a', 'k', 'h', 200, body);
    expect(inserted[0]).toMatchObject({ requestHash: 'h', responseBody: body });
  });

  it('stores a body above 16 KiB when the caller passes a larger finite bound', async () => {
    const { tx, inserted } = spyTx();
    const body = bodyOf(40 * 1024);
    await service.record(tx, 'a', 'k', 'h', 200, body, { responseBodyMaxBytes: 128 * 1024 });
    expect(inserted[0]).toMatchObject({ requestHash: 'h', responseBody: body });
  });

  it('honors a custom response bound through runIdempotent', async () => {
    const { tx, inserted } = spyTx();
    const transaction = Object.assign(tx, {
      execute: async () => undefined,
      select: () => ({ from: () => ({ where: () => ({ limit: async () => [] }) }) }),
    });
    const body = bodyOf(40 * 1024);
    await service.runIdempotent(
      transaction,
      'a',
      'k',
      'h',
      async () => ({ status: 200, body }),
      { responseBodyMaxBytes: 128 * 1024 },
    );
    expect(inserted[0]?.requestHash).toBe('h');
    expect(inserted[0]?.responseBody).toEqual(body);
  });

  it('still marks a body over the caller bound as skipped', async () => {
    const { tx, inserted } = spyTx();
    await service.record(tx, 'a', 'k', 'h', 200, bodyOf(2048), { responseBodyMaxBytes: 1024 });
    expect(inserted[0]?.requestHash).toBe('response-body-skipped:h');
    expect(inserted[0]?.responseBody).toEqual({
      skipped: true,
      reason: 'response_body_exceeds_limit',
    });
  });

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    'rejects the non-finite or non-positive-integer bound %s',
    async (bound) => {
      const { tx } = spyTx();
      await expect(
        service.record(tx, 'a', 'k', 'h', 200, {}, { responseBodyMaxBytes: bound }),
      ).rejects.toThrow(/responseBodyMaxBytes/);
    },
  );

  it('runIdempotent stores the projected receipt when toStoredBody is provided (C2)', async () => {
    const rows = new Map<string, { requestHash: string; responseStatus: number; responseBody: unknown }>();
    const tx = {
      execute: async () => ({ rows: [] }),
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => {
              const hit = rows.get('a:k');
              return hit ? [hit] : [];
            },
          }),
        }),
      }),
      insert: () => ({
        values: (row: { requestHash: string; responseStatus: number; responseBody: unknown }) => ({
          onConflictDoNothing: async () => {
            if (!rows.has('a:k')) rows.set('a:k', row);
          },
        }),
      }),
    } as unknown as Tx;

    const large = { id: 'voc-1', screen_context: { path: `/${'x'.repeat(20 * 1024)}` } };
    const first = await service.runIdempotent(
      tx,
      'a',
      'k',
      'hash-1',
      async () => ({ status: 201, body: large }),
      {
        toStoredBody: (body) => ({ id: body.id }),
        beforeReplay: async ({ body }) => ({ ...body, screen_context: large.screen_context }),
      },
    );
    expect(first).toEqual({ status: 201, body: large });
    expect(rows.get('a:k')?.requestHash).toBe('hash-1');
    expect(rows.get('a:k')?.responseBody).toEqual({ id: 'voc-1' });

    const replay = await service.runIdempotent<typeof large>(
      tx,
      'a',
      'k',
      'hash-1',
      async () => {
        throw new Error('handler must not re-run on replay');
      },
      {
        beforeReplay: async ({ body }) => ({ ...body, screen_context: large.screen_context }),
      },
    );
    expect(replay).toEqual({ status: 201, body: large });
  });
});

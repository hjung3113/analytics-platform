import { describe, expect, it, vi } from 'vitest';

import type { Db } from '../../../../db/client.js';
import type { Tx } from '../../../../db/tx.js';
import { runIdempotentCommand } from '../idempotent-command.js';

describe('runIdempotentCommand: abort signal with beforeCommit hook', () => {
  it.each(['while recording', 'in the hook'] as const)(
    'rolls back without committing and leaves commitPhase.reached false on first-run abort %s',
    async (when) => {
      const controller = new AbortController();
      const abortReason = new Error(`aborted ${when}`);
      let committed = false;
      const tx = { execute: vi.fn(async () => ({ rows: [] })) } as unknown as Tx;
      const db = {
        transaction: async <T>(fn: (t: Tx) => Promise<T>): Promise<T> => {
          const result = await fn(tx);
          committed = true;
          return result;
        },
      } as unknown as Db;

      const beforeCommit = vi.fn(async () => {
        if (when === 'in the hook') controller.abort(abortReason);
      });
      const commitPhase = { reached: false };

      await expect(
        runIdempotentCommand({
          db,
          idempotencyService: {
            lookup: vi.fn(async () => ({ kind: 'miss' as const })),
            record: vi.fn(async () => {
              if (when === 'while recording') controller.abort(abortReason);
            }),
          },
          actorId: 'actor-1',
          idempotencyKey: 'key-1',
          requestHash: 'hash-1',
          status: 201,
          work: vi.fn(async () => ({ ok: true })),
          beforeCommit,
          signal: controller.signal,
          commitPhase,
        }),
      ).rejects.toBe(abortReason);

      expect(committed).toBe(false);
      expect(commitPhase.reached).toBe(false);
      if (when === 'while recording') {
        expect(beforeCommit).not.toHaveBeenCalled();
      } else {
        expect(beforeCommit).toHaveBeenCalledTimes(1);
      }
    },
  );
});

describe('runIdempotentCommand: onReplay and responseBodyMaxBytes', () => {
  function makeDb() {
    const tx = { execute: vi.fn(async () => ({ rows: [] })) } as unknown as Tx;
    const db = {
      transaction: async <T>(fn: (t: Tx) => Promise<T>): Promise<T> => fn(tx),
    } as unknown as Db;
    return { db, tx };
  }

  it('runs onReplay on a matched replay and blocks returning the stored body when it throws', async () => {
    const { db } = makeDb();
    const denied = new Error('permission denied on replay');
    const work = vi.fn(async () => ({ ok: true }));
    const onReplay = vi.fn(async () => {
      throw denied;
    });

    await expect(
      runIdempotentCommand({
        db,
        idempotencyService: {
          lookup: vi.fn(async () => ({ kind: 'match' as const, status: 201, body: { secret: 1 } })),
          record: vi.fn(async () => {}),
        },
        actorId: 'actor-1',
        idempotencyKey: 'key-1',
        requestHash: 'hash-1',
        status: 201,
        onReplay,
        work,
      }),
    ).rejects.toBe(denied);

    expect(onReplay).toHaveBeenCalledTimes(1);
    expect(work).not.toHaveBeenCalled();
  });

  it('replaces the replayed body when onReplay returns a replacement, and skips onReplay on miss', async () => {
    const { db } = makeDb();
    type Body = { full?: boolean; downgraded?: boolean; fresh?: boolean };
    const onReplay = vi.fn(async (): Promise<Body> => ({ downgraded: true }));

    const replayed = await runIdempotentCommand<Body>({
      db,
      idempotencyService: {
        lookup: vi.fn(async () => ({ kind: 'match' as const, status: 201, body: { full: true } })),
        record: vi.fn(async () => {}),
      },
      actorId: 'actor-1',
      idempotencyKey: 'key-1',
      requestHash: 'hash-1',
      status: 201,
      onReplay,
      work: vi.fn(async () => ({ full: true })),
    });

    expect(replayed).toEqual({ status: 201, body: { downgraded: true } });

    onReplay.mockClear();
    const record = vi.fn(async () => {});
    const created = await runIdempotentCommand<Body>({
      db,
      idempotencyService: {
        lookup: vi.fn(async () => ({ kind: 'miss' as const })),
        record,
      },
      actorId: 'actor-1',
      idempotencyKey: 'key-2',
      requestHash: 'hash-2',
      status: 201,
      onReplay,
      responseBodyMaxBytes: 128 * 1024,
      work: vi.fn(async () => ({ fresh: true })),
    });

    expect(created).toEqual({ status: 201, body: { fresh: true } });
    expect(onReplay).not.toHaveBeenCalled();
    expect(record).toHaveBeenCalledWith(
      expect.anything(),
      'actor-1',
      'key-2',
      'hash-2',
      201,
      { fresh: true },
      { responseBodyMaxBytes: 128 * 1024 },
    );
  });

  it('omits responseBodyMaxBytes when not specified so other commands keep the 16 KiB default', async () => {
    const { db } = makeDb();
    const record = vi.fn(async () => {});

    await runIdempotentCommand({
      db,
      idempotencyService: {
        lookup: vi.fn(async () => ({ kind: 'miss' as const })),
        record,
      },
      actorId: 'actor-1',
      idempotencyKey: 'key-3',
      requestHash: 'hash-3',
      status: 200,
      work: vi.fn(async () => ({ ok: true })),
    });

    expect(record).toHaveBeenCalledWith(
      expect.anything(),
      'actor-1',
      'key-3',
      'hash-3',
      200,
      { ok: true },
    );
  });

  it('maps the recorded payload through toStoredBody while returning the full result on miss', async () => {
    const { db } = makeDb();
    const record = vi.fn(async () => {});
    const onReplay = vi.fn(async (_tx: Tx, stored: { status: number; body: { id: string } }) => ({
      id: stored.body.id,
      voc: { fresh: true },
    }));

    const created = await runIdempotentCommand<{ id: string; voc: { fresh: boolean } }, { id: string }>({
      db,
      idempotencyService: {
        lookup: vi.fn(async () => ({ kind: 'miss' as const })),
        record,
      },
      actorId: 'actor-1',
      idempotencyKey: 'key-4',
      requestHash: 'hash-4',
      status: 201,
      toStoredBody: ({ id }) => ({ id }),
      onReplay,
      work: vi.fn(async () => ({ id: 'entry-1', voc: { fresh: false } })),
    });

    expect(created).toEqual({ status: 201, body: { id: 'entry-1', voc: { fresh: false } } });
    expect(record).toHaveBeenCalledWith(
      expect.anything(),
      'actor-1',
      'key-4',
      'hash-4',
      201,
      { id: 'entry-1' },
    );

    const replayed = await runIdempotentCommand<{ id: string; voc: { fresh: boolean } }, { id: string }>({
      db,
      idempotencyService: {
        lookup: vi.fn(async () => ({ kind: 'match' as const, status: 201, body: { id: 'entry-1' } })),
        record: vi.fn(async () => {}),
      },
      actorId: 'actor-1',
      idempotencyKey: 'key-4',
      requestHash: 'hash-4',
      status: 201,
      toStoredBody: ({ id }) => ({ id }),
      onReplay,
      work: vi.fn(async () => ({ id: 'entry-2', voc: { fresh: false } })),
    });

    expect(replayed).toEqual({ status: 201, body: { id: 'entry-1', voc: { fresh: true } } });
  });
});

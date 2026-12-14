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

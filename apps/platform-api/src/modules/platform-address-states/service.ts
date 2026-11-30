import {
  addressStateId, ADDRESS_STATE_ID_PATTERN, ADDRESS_STATE_TTL_MS, isAddressStateHref,
  type AddressStateOpenResult, type AddressStateStore,
} from '@ap/contract-schemas/address-state-policy';

import type { Db } from '../../db/client.js';
import * as repository from './repository.js';

type Put = { href: string; id?: string | undefined };
type PutReply = ReturnType<AddressStateStore['put']>;
export const unavailable = { ok: false, reason: 'unavailable' } as const;
const invalid = { ok: false, reason: 'invalid' } as const;
const cutoffAt = (at: number) => new Date(at - ADDRESS_STATE_TTL_MS);
const PURGE_BATCH_SIZE = 1_000;
// The stored ID is always 16 base62 characters.
const IMPOSSIBLE_ID = '';

interface AddressStateServiceDeps {
  db: Db;
  now?: (() => number) | undefined;
}

export function createAddressStateService({ db, now = Date.now }: AddressStateServiceDeps) {
  // Puts and opens track ordinary navigation. Neither operation creates audit events.
  async function put(workspaceId: string, input: Put): PutReply {
    const { href } = input;
    if (!isAddressStateHref(href)) return invalid;
    const id = addressStateId(href);
    if (input.id !== undefined && input.id !== id) return invalid;

    const timestamp = now();
    const at = new Date(timestamp);
    const row = await repository.upsert(db, { workspaceId, id, href, createdAt: at, lastUsedAt: at }, cutoffAt(timestamp));
    return row ? { ok: true, value: row } : { ok: false, reason: 'conflict' };
  }

  async function open(workspaceId: string, id: unknown): Promise<AddressStateOpenResult> {
    const key = typeof id === 'string' && ADDRESS_STATE_ID_PATTERN.test(id) ? id : IMPOSSIBLE_ID;
    const timestamp = now();
    const row = await repository.touchLive(db, workspaceId, key, cutoffAt(timestamp), new Date(timestamp));
    return row ? { ok: true, value: row } : unavailable;
  }

  async function purgeExpired(workspaceId: string, batchSize = PURGE_BATCH_SIZE): Promise<number> {
    if (!Number.isSafeInteger(batchSize) || batchSize < 1) throw new RangeError('Invalid address-state purge batch size');
    const cutoff = cutoffAt(now());
    let batches = 0;
    let deleted: number;
    do {
      // Each statement commits independently so a retry continues from the remaining rows.
      deleted = await repository.deleteExpiredBatch(db, workspaceId, cutoff, batchSize);
      batches++;
    } while (deleted === batchSize);
    return batches;
  }

  return { put, open, purgeExpired };
}

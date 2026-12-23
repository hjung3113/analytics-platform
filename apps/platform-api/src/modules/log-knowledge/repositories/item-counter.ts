// Per-workspace display numbers of the Log modules' items (`KI-<n>`, `IM-<n>`). One atomic upsert on the workspace's
// counter row: the first item of a workspace inserts the row, every later one increments it. Two concurrent allocations
// serialize on that row (the second waits for the first transaction, then increments) and never see the same
// number; the unique `(workspace_id, item_no)` index is the backstop. A rolled-back transaction rolls the counter
// back with it, so numbers stay gap-free.
// Each module calls this with the counter table it owns; the ownership check charges the write to that call.

import { sql } from 'drizzle-orm';
import type { PgTableWithColumns } from 'drizzle-orm/pg-core';

import type { itemCounters } from '../../../db/schema/knowledge.js';
import type { Tx } from '../../../db/tx.js';

/** An `item_counter` table of any schema: `workspace_id` as the key and `last_item_no`. */
export type ItemCounterTable = PgTableWithColumns<
  Omit<(typeof itemCounters)['_']['config'], 'schema'> & { schema: string }
>;

/** The workspace's next number, or undefined when the upsert returned no row (the caller words that error). */
export async function nextItemNo(
  tx: Tx,
  counter: ItemCounterTable,
  workspaceId: string,
): Promise<number | undefined> {
  const [row] = await tx
    .insert(counter)
    .values({ workspaceId, lastItemNo: 1 })
    .onConflictDoUpdate({
      target: counter.workspaceId,
      set: { lastItemNo: sql`${counter.lastItemNo} + 1` },
    })
    .returning({ n: counter.lastItemNo });
  return row?.n;
}

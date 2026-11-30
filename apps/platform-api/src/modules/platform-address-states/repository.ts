import { and, eq, gt, sql } from 'drizzle-orm';
import { addressStates } from '../../db/schema/platform-address-states.js';
import type { Tx } from '../../db/tx.js';

const byId = (workspaceId: string, id: string) =>
  and(eq(addressStates.workspaceId, workspaceId), eq(addressStates.id, id));

const latestUse = (at: Date) => sql`greatest(${addressStates.lastUsedAt}, ${at.toISOString()}::timestamptz)`;

export async function deleteExpiredBatch(tx: Tx, workspaceId: string, cutoff: Date, limit: number): Promise<number> {
  const result = await tx.execute(sql`
    delete from ${addressStates}
    where ctid = any(array(
      select ctid from ${addressStates}
      where ${addressStates.workspaceId} = ${workspaceId}
        and ${addressStates.lastUsedAt} <= ${cutoff.toISOString()}::timestamptz
      order by ${addressStates.lastUsedAt}
      limit ${limit}
      for update
    ))
  `);
  return result.rowCount ?? 0;
}

export async function upsert(tx: Tx, input: typeof addressStates.$inferInsert, cutoff: Date) {
  const [stored] = await tx.insert(addressStates).values(input).onConflictDoUpdate({
    target: [addressStates.workspaceId, addressStates.id],
    set: {
      createdAt: sql`case when ${addressStates.lastUsedAt} <= ${cutoff.toISOString()}::timestamptz
        then excluded.created_at else ${addressStates.createdAt} end`,
      lastUsedAt: latestUse(input.lastUsedAt),
    },
    // A collision on the shortened hash never replaces the original address.
    setWhere: eq(addressStates.href, input.href),
  }).returning({ id: addressStates.id });
  return stored;
}

export async function touchLive(tx: Tx, workspaceId: string, id: string, cutoff: Date, at: Date) {
  const [row] = await tx.update(addressStates).set({ lastUsedAt: latestUse(at) })
    .where(and(byId(workspaceId, id), gt(addressStates.lastUsedAt, cutoff)))
    .returning({ href: addressStates.href });
  return row;
}

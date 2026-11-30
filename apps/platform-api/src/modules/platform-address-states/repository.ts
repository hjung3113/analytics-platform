import { and, eq, gt, lte, sql } from 'drizzle-orm';
import { addressStates } from '../../db/schema/platform-address-states.js';
import type { Tx } from '../../db/tx.js';

const byId = (workspaceId: string, id: string) =>
  and(eq(addressStates.workspaceId, workspaceId), eq(addressStates.id, id));

const latestUse = (at: Date) => sql`greatest(${addressStates.lastUsedAt}, ${at.toISOString()}::timestamptz)`;

export async function deleteExpired(tx: Tx, workspaceId: string, cutoff: Date, id?: string): Promise<void> {
  const target = id === undefined ? eq(addressStates.workspaceId, workspaceId) : byId(workspaceId, id);
  await tx.delete(addressStates).where(and(target, lte(addressStates.lastUsedAt, cutoff)));
}

export async function upsert(tx: Tx, input: typeof addressStates.$inferInsert) {
  const [stored] = await tx.insert(addressStates).values(input).onConflictDoUpdate({
    target: [addressStates.workspaceId, addressStates.id],
    set: { lastUsedAt: latestUse(input.lastUsedAt) },
    // A collision on the shortened hash never replaces the original address.
    setWhere: eq(addressStates.href, input.href),
  }).returning({ id: addressStates.id });
  return stored;
}

export async function touchLive(tx: Tx, workspaceId: string, id: string, cutoff: Date, at: Date) {
  const [row] = await tx.update(addressStates).set({ lastUsedAt: latestUse(at) })
    .where(and(byId(workspaceId, id), gt(addressStates.lastUsedAt, cutoff)))
    .returning({ menuId: addressStates.menuId, href: addressStates.href });
  return row;
}

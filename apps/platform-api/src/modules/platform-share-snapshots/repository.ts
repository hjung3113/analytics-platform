import { and, count, eq, gt, isNull, lte, sql } from 'drizzle-orm';
import { shareSnapshots } from '../../db/schema/platform-share-snapshots.js';
import type { Tx } from '../../db/tx.js';

type NewSnapshot = typeof shareSnapshots.$inferInsert;

export async function lockIssuance(tx: Tx, workspaceId: string): Promise<void> {
  // Issues in one workspace share an expiry sweep. Serialize it and the live-count check with the insert.
  await tx.execute(
    sql`select pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(${`platform-share-snapshots:${workspaceId}`}, 0))`,
  );
}

const byId = (workspaceId: string, id: string) =>
  and(eq(shareSnapshots.workspaceId, workspaceId), eq(shareSnapshots.id, id));

export async function deleteExpired(tx: Tx, workspaceId: string, now: Date): Promise<void> {
  await tx.delete(shareSnapshots)
    .where(and(eq(shareSnapshots.workspaceId, workspaceId), lte(shareSnapshots.expiresAt, now)));
}

export async function countLive(tx: Tx, workspaceId: string, issuerId: string, now: Date): Promise<number> {
  const [row] = await tx.select({ total: count() }).from(shareSnapshots).where(and(
    eq(shareSnapshots.workspaceId, workspaceId),
    eq(shareSnapshots.issuerId, issuerId),
    isNull(shareSnapshots.revokedAt),
    gt(shareSnapshots.expiresAt, now),
  ));
  return row?.total ?? 0;
}

export async function insert(tx: Tx, input: NewSnapshot): Promise<void> {
  await tx.insert(shareSnapshots).values(input);
}

export async function lockSnapshot(tx: Tx, workspaceId: string, id: string) {
  const [row] = await tx.select().from(shareSnapshots).where(byId(workspaceId, id)).for('update');
  return row;
}

export async function remove(tx: Tx, workspaceId: string, id: string): Promise<void> {
  await tx.delete(shareSnapshots).where(byId(workspaceId, id));
}

export async function revoke(tx: Tx, workspaceId: string, id: string, now: Date): Promise<void> {
  await tx.update(shareSnapshots).set({ revokedAt: now }).where(byId(workspaceId, id));
}

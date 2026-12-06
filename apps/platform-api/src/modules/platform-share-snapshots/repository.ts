import { and, count, eq, gt, isNull, lte, or, sql } from 'drizzle-orm';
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

const liveAt = (cutoff: Date) =>
  and(isNull(shareSnapshots.revokedAt), gt(shareSnapshots.expiresAt, cutoff));

export async function deleteExpired(tx: Tx, workspaceId: string, now: Date): Promise<void> {
  await tx.delete(shareSnapshots)
    .where(and(eq(shareSnapshots.workspaceId, workspaceId), lte(shareSnapshots.expiresAt, now)));
}

export async function countLive(tx: Tx, workspaceId: string, issuerId: string, now: Date): Promise<number> {
  const [row] = await tx.select({ total: count() }).from(shareSnapshots).where(and(
    eq(shareSnapshots.workspaceId, workspaceId),
    eq(shareSnapshots.issuerId, issuerId),
    liveAt(now),
  ));
  return row?.total ?? 0;
}

export async function insert(tx: Tx, input: NewSnapshot): Promise<void> {
  await tx.insert(shareSnapshots).values(input);
}

export async function deleteExpiredById(tx: Tx, workspaceId: string, id: string, cutoff: Date): Promise<void> {
  await tx.delete(shareSnapshots).where(and(byId(workspaceId, id), lte(shareSnapshots.expiresAt, cutoff)));
}

export async function findLive(tx: Tx, workspaceId: string, id: string, cutoff: Date) {
  const { menuId, href, issuedAt, expiresAt } = shareSnapshots;
  const [row] = await tx.select({ menuId, href, issuedAt, expiresAt }).from(shareSnapshots)
    .where(and(byId(workspaceId, id), liveAt(cutoff)));
  return row;
}

export async function revoke(
  tx: Tx,
  { workspaceId, id, actorId, isAdmin, cutoff }: {
    workspaceId: string; id: string; actorId: string; isAdmin: boolean; cutoff: Date;
  },
) {
  const [updated] = await tx.update(shareSnapshots).set({ revokedAt: cutoff }).where(and(
    byId(workspaceId, id),
    liveAt(cutoff),
    or(eq(shareSnapshots.issuerId, actorId), sql`${isAdmin}::boolean`),
  )).returning({ menuId: shareSnapshots.menuId });
  return updated;
}

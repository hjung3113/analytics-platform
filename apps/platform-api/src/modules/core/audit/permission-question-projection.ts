import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Tx } from '../../../db/tx.js';

/** Caller owns request authorization; Core exposes only the allowed question metadata. */
export async function latestPermissionRequestQuestion(
  tx: Tx,
  workspaceId: string,
  requestId: string,
): Promise<{ note: string; created_at: string } | null> {
  const result = await tx.execute<{ note: string; created_at: Date }>(sql`
    SELECT * FROM core.latest_permission_request_question(${workspaceId}::uuid, ${requestId}::uuid)
  `);
  const row = result.rows[0];
  if (!row) return null;
  const note = z.string().min(1).parse(row.note);
  return { note, created_at: new Date(row.created_at).toISOString() };
}

/** The reviewer's reason of the latest rejection or explicit deny of one request; the caller has already shown the request to its owner. */
export async function latestPermissionRequestDecision(
  tx: Tx,
  workspaceId: string,
  requestId: string,
): Promise<{ reason: string; created_at: string } | null> {
  const result = await tx.execute<{ reason: string | null; created_at: Date }>(sql`
    SELECT * FROM core.latest_permission_request_decision(${workspaceId}::uuid, ${requestId}::uuid)
  `);
  const row = result.rows[0];
  if (!row?.reason) return null;
  return { reason: row.reason, created_at: new Date(row.created_at).toISOString() };
}

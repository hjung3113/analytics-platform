// Audit rows are readable and deletable only through the migration role.
import { createDb } from '../../../db/client.js';

const MIGRATE_URL = process.env.DATABASE_URL_MIGRATE ?? '';

export async function getAuditRows(
  vocId: string,
): Promise<Array<{ event_type: string; detail: Record<string, unknown> }>> {
  if (!MIGRATE_URL) return [];
  const ops = createDb(MIGRATE_URL);
  try {
    const rows = await ops.pool.query<{ event_type: string; detail: Record<string, unknown> }>(
      `select event_type, detail from core.audit_log where subject_id = $1 order by created_at asc`,
      [vocId],
    );
    return rows.rows;
  } finally {
    await ops.close();
  }
}

/** Deletes the audit rows of every VOC under the Managed Systems whose slug starts with `slugPrefix`. */
export async function cleanupAuditLog(slugPrefix: string, workspaceId: string): Promise<void> {
  if (!MIGRATE_URL) return;
  const ops = createDb(MIGRATE_URL);
  try {
    await ops.pool.query(
      `delete from core.audit_log
        where subject_id in (
          select id from voc.vocs
           where primary_managed_system_id in (
             select id from core.managed_systems where slug like $1 and workspace_id = $2
           )
        )`,
      [`${slugPrefix}%`, workspaceId],
    );
  } finally {
    await ops.close();
  }
}

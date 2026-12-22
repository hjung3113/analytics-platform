import type { EntityLinkStatus } from '@ap/feature-shared/enums';
import { sql } from 'drizzle-orm';
import type { Db } from '../../db/client.js';
import { stateLiteral } from '../../db/schema/check-values.js';
import { vocs } from '../../db/schema/voc.js';
import type { Tx } from '../../db/tx.js';
import type { LinkEndpointRow } from '../entity-links/index.js';

/** The permission subject of a live VOC, for Entity Links and VOC-sourced Finding evidence. */
export async function resolveVocEndpoint(
  db: Db | Tx,
  workspaceId: string,
  vocId: string,
): Promise<(LinkEndpointRow & { managed_system_id: string }) | null> {
  const result = await (db as Db).execute<Record<string, unknown>>(sql`
    SELECT workspace_id, primary_managed_system_id AS managed_system_id, reporter_id
    FROM ${vocs}
    WHERE id = ${vocId}
      AND workspace_id = ${workspaceId}
      AND archived_at IS NULL
  `);
  const row = result.rows[0];
  if (!row) return null;
  return {
    workspace_id: row.workspace_id as string,
    managed_system_id: row.managed_system_id as string,
    reporter_id: row.reporter_id as string,
  };
}

/** A release-time, canonical VOC -> Task link snapshot. */
export interface ReleasedTaskVocLink {
  voc_id: string;
  entity_link_id: string;
}

/**
 * The VOCs a released Task must review, oldest link first; the Task service only snapshots the result. It reads canonical
 * links through the shared view `core.entity_links_app` (rule 13 `sharedReads`). The VOC join keeps a detached, archived
 * or cross-workspace source from becoming a later public-update obligation.
 */
export async function selectEligibleVocLinksForReleasedTask(
  db: Db | Tx,
  input: { workspaceId: string; taskId: string },
): Promise<ReleasedTaskVocLink[]> {
  const result = await (db as Db).execute<Record<string, unknown>>(sql`
    SELECT link.source_id AS voc_id, link.id AS entity_link_id
    FROM core.entity_links_app AS link
    JOIN voc.vocs AS voc
      ON voc.id = link.source_id
     AND voc.workspace_id = link.workspace_id
     AND voc.archived_at IS NULL
    WHERE link.workspace_id = ${input.workspaceId}
      AND link.source_type = 'voc'
      AND link.target_type = 'task'
      AND link.target_id = ${input.taskId}
      AND link.relation_type = 'evidence_of'
      AND link.status = ${stateLiteral<EntityLinkStatus>('active')}
    ORDER BY link.created_at ASC, link.id ASC
  `);
  return result.rows.map((row) => ({
    voc_id: row.voc_id as string,
    entity_link_id: row.entity_link_id as string,
  }));
}

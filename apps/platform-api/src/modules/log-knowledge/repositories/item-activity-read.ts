import {
  KNOWLEDGE_ITEM_ACTIVITY_CATEGORIES,
  KNOWLEDGE_ITEM_ACTIVITY_KINDS_BY_CATEGORY,
  type KnowledgeItemActivityEntry,
  type KnowledgeItemActivityResponse,
} from '@ap/feature-shared';
import { type SQL, sql } from 'drizzle-orm';

import type { Tx } from '../../../db/tx.js';
import { attachmentArchivedSql } from '../../attachments/index.js';
import { visibleItemSql, type Viewer } from './access-visibility.js';
import { itemCommentReferencesSql } from './item-comment-references.js';
import { isoInstantSql } from '../../../lib/pg-timestamp.js';

type Kind = KnowledgeItemActivityEntry['kind'];

interface ActivitySource {
  rank: number;
  table: SQL;
  at: SQL;
  id: SQL;
  actor: SQL;
  payload: SQL;
}

const sources: Record<Kind, ActivitySource> = {
  comment: {
    rank: 0,
    table: sql`knowledge.item_comment`,
    at: sql`c.created_at`,
    id: sql`c.id::text`,
    actor: sql`c.author_actor_id`,
    payload: sql`jsonb_build_object('body', c.body, 'bodyRichContent', c.body_rich_content, 'correctsCommentId', c.corrects_comment_id,
      'references', ${itemCommentReferencesSql(sql`c`)})`,
  },
  assessment: {
    rank: 1,
    table: sql`knowledge.item_assessment_event`,
    at: sql`c.observed_at`,
    id: sql`c.id::text`,
    actor: sql`c.actor_id`,
    payload: sql`jsonb_build_object('axis', c.dimension, 'from', c.prior_state, 'to', c.new_state, 'rationale', c.rationale)`,
  },
  revision: {
    rank: 2,
    table: sql`knowledge.knowledge_item_revision`,
    at: sql`c.published_at`,
    id: sql`c.revision_no::text`,
    actor: sql`c.published_by`,
    payload: sql`jsonb_build_object('revisionNo', c.revision_no)`,
  },
  attachment: {
    rank: 3,
    table: sql`knowledge.item_attachment_event`,
    at: sql`c.created_at`,
    id: sql`c.id::text`,
    actor: sql`c.actor_id`,
    payload: sql`jsonb_build_object('attachmentId', c.attachment_id, 'action', c.action)
      || (select jsonb_build_object('fileName', case when f.deleted then null else a.name end,
        'sizeBytes', a.size_bytes)
        || case when f.deleted then jsonb_build_object('deleted', true, 'reason', c.reason) else '{}'::jsonb end
        from voc.voc_attachments a
        cross join lateral (select ${attachmentArchivedSql(sql`a`)} as deleted) f
        where a.id = c.attachment_id)`,
  },
};

export interface ItemActivityPosition {
  at: string;
  kind: Kind;
  id: string;
  snapshot: string;
}

interface ActivityQuery {
  itemId: string;
  categories?: readonly (typeof KNOWLEDGE_ITEM_ACTIVITY_CATEGORIES)[number][] | undefined;
  limit: number;
  before: ItemActivityPosition | null;
}

interface ActivityResult {
  page: NonNullable<KnowledgeItemActivityResponse>;
  olderAfter?: ItemActivityPosition;
}

export async function readItemActivity(tx: Tx, viewer: Viewer, query: ActivityQuery): Promise<ActivityResult | null> {
  const { itemId, categories, limit, before } = query;
  const kinds = (categories ?? KNOWLEDGE_ITEM_ACTIVITY_CATEGORIES).flatMap((category) =>
    KNOWLEDGE_ITEM_ACTIVITY_KINDS_BY_CATEGORY[category]);
  const target = sql`${itemId}::uuid`;
  const visible = visibleItemSql(viewer, target);
  if (kinds.length === 0) {
    const { rows } = await tx.execute<{ visible: boolean }>(sql`select ${visible} as visible`);
    return rows[0]?.visible ? { page: { rows: [] } } : null;
  }

  const branches = kinds.map((kind) => {
    const { rank, table, at, id, actor, payload } = sources[kind];
    return sql`select ${at} as at, ${rank}::int as rank, ${kind}::text || ':' || ${id} as id,
      ${kind}::text as kind, ${actor} as actor_id, ${payload} as payload
      from ${table} c where c.workspace_id = ${viewer.workspaceId}::uuid and c.item_id = ${target}`;
  });
  const { rows } = await tx.execute<{ snapshot: string; entries: KnowledgeItemActivityEntry[] }>(sql`
    with visible as materialized (
      select coalesce(${before?.snapshot ?? null}::timestamptz, clock_timestamp()) as snapshot
      where ${visible}
    ), activity as (
      ${sql.join(branches, sql` union all `)}
    ), page as (
      select a.* from visible v cross join activity a
      where a.at <= v.snapshot
      ${before ? sql`and (a.at, a.rank, a.id collate "C") <
        (${before.at}::timestamptz, ${sources[before.kind].rank}::int, ${before.id}::text collate "C")` : sql``}
      order by a.at desc, a.rank desc, a.id collate "C" desc
      limit ${limit + 1}
    )
    select snapshot::text as snapshot, coalesce((
      select jsonb_agg(payload || jsonb_build_object(
        'id', id, 'kind', kind, 'actorId', actor_id,
        'at', ${isoInstantSql(sql`at`)}
      ) order by at desc, rank desc, id collate "C" desc) from page
    ), '[]'::jsonb) as entries from visible
  `);
  const result = rows[0];
  if (!result) return null;
  const newest = result.entries.slice(0, limit);
  const oldest = newest.at(-1);
  return {
    page: { rows: newest.reverse() },
    ...(oldest && result.entries.length > limit ? {
      olderAfter: { at: oldest.at, kind: oldest.kind, id: oldest.id, snapshot: result.snapshot },
    } : {}),
  };
}

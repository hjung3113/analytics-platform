import type { VocClusterSuggestionState, VocRecommendationState } from '@ap/feature-shared/enums';
import { type SQL, sql } from 'drizzle-orm';
import { stateLiteral } from '../../../db/schema/check-values.js';
import { sqlUuidArray } from '../../../db/sql-arrays.js';
import type { Tx } from '../../../db/tx.js';
import { managedSystemIsLiveSql } from '../../managed-systems/read-projections.js';
import {
  type ActorContextLite,
  type Scope,
  similarVocVisibilityPredicate,
} from '../authorization.js';
import type { EmbeddingProvider } from '../embedding/port.js';
import { deriveVocEmbeddingInput } from '../embedding/text.js';

export const VOC_CLUSTER_SUGGESTION_CUT = 0.85;
export const SUGGESTION_PAGE_SIZE = 100;
export const SUGGESTION_READ_SCAN_CEILING = 10_000;
export const SUGGESTION_PENDING_CAP = 20;
export const SUGGESTION_HOURLY_CAP = 5;

export interface SuggestionRow extends Record<string, unknown> {
  id: string;
  workspace_id: string;
  primary_managed_system_id: string;
  voc_a_id: string;
  voc_b_id: string;
  state: VocClusterSuggestionState;
  revision: number;
  provider: string;
  model: string;
  dimensions: number;
  embedding_version: number;
  source_hash_a: string;
  source_hash_b: string;
  embedding_watermark_a: Date;
  embedding_watermark_b: Date;
  score: number;
  cut: number;
  discarded_by_actor_id: string | null;
  discarded_at: Date | null;
  voc_cluster_id: string | null;
}
export interface PairVoc extends Record<string, unknown> {
  id: string;
  workspace_id: string;
  primary_managed_system_id: string;
  reporter_id: string;
  title: string;
  display_id: string;
  description_rich_content: Record<string, unknown> | null;
  archived_at: Date | null;
  updated_at: Date;
}
export interface EmbeddingRow extends Record<string, unknown> {
  voc_id: string;
  provider: string;
  model: string;
  dimensions: number;
  embedding_version: number;
  source_hash: string;
  actual_dimensions: number;
  updated_at: Date;
}

export async function lockSuggestions(tx: Tx, ws: string): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`voc-cluster-suggestions:${ws}`}, 0))`,
  );
}
export async function suggestionById(tx: Tx, ws: string, id: string, lock = false) {
  const result = await tx.execute<SuggestionRow>(sql`SELECT * FROM voc.voc_cluster_suggestions
    WHERE workspace_id = ${ws} AND id = ${id} ${lock ? sql`FOR UPDATE` : sql``}`);
  return result.rows[0];
}
export async function pairVocs(
  tx: Tx,
  row: Pick<SuggestionRow, 'workspace_id' | 'voc_a_id' | 'voc_b_id'>,
  lock = false,
) {
  const result = await tx.execute<PairVoc>(sql`SELECT
      id, workspace_id, primary_managed_system_id, reporter_id,
      title, display_id, description_rich_content, archived_at, updated_at
    FROM voc.vocs
    WHERE workspace_id = ${row.workspace_id} AND id IN (${row.voc_a_id}, ${row.voc_b_id})
    ORDER BY id ${lock ? sql`FOR SHARE` : sql``}`);
  return result.rows;
}

/** SQL half of C6; derived text is checked in TS below, including generation. */
export function livePairPredicate(s: SQL, version: number): SQL {
  return sql`${s}.embedding_version = ${version} AND ${s}.cut = ${VOC_CLUSTER_SUGGESTION_CUT}
    AND ${s}.score >= ${s}.cut
    AND ${managedSystemIsLiveSql(sql`${s}.primary_managed_system_id`)}
    AND NOT EXISTS (SELECT 1 FROM voc_cluster.voc_cluster_members m
      JOIN voc_cluster.voc_clusters c ON c.id = m.cluster_id
      WHERE c.workspace_id = ${s}.workspace_id AND c.primary_managed_system_id = ${s}.primary_managed_system_id
        AND m.voc_id IN (${s}.voc_a_id, ${s}.voc_b_id))
    AND NOT EXISTS (SELECT 1 FROM voc.voc_recommendation_decisions d
      WHERE d.workspace_id = ${s}.workspace_id AND d.embedding_version = ${version} AND d.state = ${stateLiteral<VocRecommendationState>('dismissed')}
        AND ((d.source_voc_id = ${s}.voc_a_id AND d.candidate_voc_id = ${s}.voc_b_id)
          OR (d.source_voc_id = ${s}.voc_b_id AND d.candidate_voc_id = ${s}.voc_a_id)))`;
}

export async function eligiblePair(
  tx: Tx,
  row: SuggestionRow,
  version: number,
  identity: ReturnType<EmbeddingProvider['identity']>,
  vocs?: PairVoc[],
): Promise<boolean> {
  if (
    row.embedding_version !== version ||
    row.provider !== identity.provider ||
    row.model !== identity.model ||
    row.dimensions !== identity.dimensions ||
    row.cut !== VOC_CLUSTER_SUGGESTION_CUT ||
    row.score < row.cut
  )
    return false;
  const current = vocs ?? (await pairVocs(tx, row));
  if (current.length !== 2) return false;
  const valid = await tx.execute(sql`SELECT 1 FROM voc.voc_cluster_suggestions s
    WHERE s.id = ${row.id} AND ${livePairPredicate(sql`s`, version)}`);
  if (valid.rows.length === 0) return false;
  // Compare watermarks in SQL, preserving PostgreSQL microseconds that JS Dates lose.
  const embeds =
    await tx.execute<EmbeddingRow>(sql`SELECT e.voc_id, e.provider, e.model, e.dimensions,
    e.embedding_version, e.source_hash, vector_dims(e.embedding) AS actual_dimensions, e.updated_at
    FROM voc.voc_embeddings e JOIN voc.vocs v ON v.id=e.voc_id AND v.workspace_id=e.workspace_id
    JOIN voc.voc_cluster_suggestions s ON s.id=${row.id} AND s.workspace_id=e.workspace_id
    JOIN voc.voc_embeddings other ON other.workspace_id=e.workspace_id AND other.embedding_version=e.embedding_version
      AND other.voc_id=CASE WHEN e.voc_id=s.voc_a_id THEN s.voc_b_id ELSE s.voc_a_id END
    WHERE e.workspace_id = ${row.workspace_id} AND e.embedding_version = ${version}
      AND e.voc_id IN (${row.voc_a_id}, ${row.voc_b_id}) AND e.updated_at>=v.updated_at
      AND e.updated_at=CASE WHEN e.voc_id=s.voc_a_id THEN s.embedding_watermark_a ELSE s.embedding_watermark_b END
      AND CASE WHEN vector_dims(e.embedding)=vector_dims(other.embedding)
        THEN (1-(e.embedding <=> other.embedding)) BETWEEN s.cut AND 1 ELSE false END
    ORDER BY e.voc_id`);
  return current.every((v, i) => {
    const e = embeds.rows[i];
    const hash = i === 0 ? row.source_hash_a : row.source_hash_b;
    return (
      v.id === (i === 0 ? row.voc_a_id : row.voc_b_id) &&
      v.workspace_id === row.workspace_id &&
      v.primary_managed_system_id === row.primary_managed_system_id &&
      !v.archived_at &&
      !!e &&
      e.voc_id === v.id &&
      e.provider === row.provider &&
      e.model === row.model &&
      e.dimensions === row.dimensions &&
      e.actual_dimensions === row.dimensions &&
      e.source_hash === hash &&
      deriveVocEmbeddingInput({
        title: v.title,
        descriptionRichContent: v.description_rich_content,
      }).sourceHash === hash
    );
  });
}

export interface PagePosition {
  id: string;
  score: number;
  voc_a_id: string;
  voc_b_id: string;
}
export async function pendingPage(
  tx: Tx,
  ws: string,
  after?: PagePosition,
  ms?: string,
  pageSize = SUGGESTION_PAGE_SIZE,
  visibility?: { actor: ActorContextLite; findingScope: Scope; readScope: Scope },
) {
  const finding =
    !visibility || visibility.findingScope.kind === 'all'
      ? sql`true`
      : sql`s.primary_managed_system_id = ANY(${sqlUuidArray(visibility.findingScope.managedSystemIds)})`;
  const result = await tx.execute<SuggestionRow>(sql`SELECT s.* FROM voc.voc_cluster_suggestions s
    WHERE s.workspace_id = ${ws} AND s.state = ${stateLiteral<VocClusterSuggestionState>('pending')}
      ${ms ? sql`AND s.primary_managed_system_id = ${ms}` : sql``}
      AND ${finding}
      ${
        visibility
          ? sql`AND EXISTS (SELECT 1 FROM voc.vocs a
        WHERE a.workspace_id=s.workspace_id AND a.id=s.voc_a_id
          AND ${similarVocVisibilityPredicate(visibility.readScope, visibility.actor.actor_id, sql`a`)})
        AND EXISTS (SELECT 1 FROM voc.vocs b
        WHERE b.workspace_id=s.workspace_id AND b.id=s.voc_b_id
          AND ${similarVocVisibilityPredicate(visibility.readScope, visibility.actor.actor_id, sql`b`)})`
          : sql``
      }
      ${
        after
          ? sql`AND (s.score < ${after.score} OR (s.score = ${after.score}
        AND (s.voc_a_id, s.voc_b_id, s.id) > (${after.voc_a_id}::uuid, ${after.voc_b_id}::uuid, ${after.id}::uuid)))`
          : sql``
      }
    ORDER BY s.score DESC, s.voc_a_id, s.voc_b_id, s.id LIMIT ${pageSize}`);
  return result.rows;
}
/** Occupancy is workspace-wide, with no actor scope or read scan ceiling. */
export async function eligiblePending(
  tx: Tx,
  ws: string,
  version: number,
  identity: ReturnType<EmbeddingProvider['identity']>,
  budget?: () => Promise<void>,
  pageSize = SUGGESTION_PAGE_SIZE,
): Promise<SuggestionRow[]> {
  const eligible: SuggestionRow[] = [];
  let after: PagePosition | undefined;
  for (;;) {
    const page = await pendingPage(tx, ws, after, undefined, pageSize);
    for (const row of page) {
      await budget?.();
      if (await eligiblePair(tx, row, version, identity)) eligible.push(row);
    }
    if (page.length < pageSize) break;
    after = page[page.length - 1];
  }
  return eligible;
}
export async function writeCounter(tx: Tx, ws: string, count: number) {
  await tx.execute(sql`INSERT INTO voc.voc_cluster_suggestion_counters (workspace_id, eligible_pending_count)
    VALUES (${ws}, ${count}) ON CONFLICT (workspace_id) DO UPDATE
    SET eligible_pending_count = EXCLUDED.eligible_pending_count, updated_at = now()`);
}
export { sqlUuidArray };

export async function discardSuggestion(tx: Tx, id: string, actorId: string) {
  return tx.execute<SuggestionRow>(sql`UPDATE voc.voc_cluster_suggestions
              SET state = ${stateLiteral<VocClusterSuggestionState>('discarded')}, discarded_by_actor_id = ${actorId}, discarded_at = clock_timestamp(),
                revision = revision + 1 WHERE id = ${id} RETURNING *`);
}

export async function confirmSuggestion(tx: Tx, id: string, actorId: string, clusterId: string) {
  return tx.execute<SuggestionRow>(sql`UPDATE voc.voc_cluster_suggestions SET state = ${stateLiteral<VocClusterSuggestionState>('confirmed')},
              voc_cluster_id = ${clusterId}, confirmed_by_actor_id = ${actorId}, confirmed_at = now(),
              revision = revision + 1 WHERE id = ${id} RETURNING *`);
}

export async function restoreSuggestion(tx: Tx, id: string) {
  return tx.execute<SuggestionRow>(sql`UPDATE voc.voc_cluster_suggestions SET state = ${stateLiteral<VocClusterSuggestionState>('pending')},
                discarded_by_actor_id = NULL, discarded_at = NULL, revision = revision + 1 WHERE id = ${id} RETURNING *`);
}

export async function upsertPendingSuggestion(
  tx: Tx,
  args: {
    ws: string;
    ms: string;
    p: {
      a: string;
      b: string;
      provider: string;
      model: string;
      dimensions: number;
      hash_a: string;
      hash_b: string;
      watermark_a: string;
      watermark_b: string;
      score: number;
    };
    embeddingVersion: number;
    correlationId: string;
  },
) {
  const { ws, ms, p, embeddingVersion, correlationId } = args;
  return tx.execute(sql`INSERT INTO voc.voc_cluster_suggestions(workspace_id,primary_managed_system_id,
        voc_a_id,voc_b_id,provider,model,dimensions,embedding_version,source_hash_a,source_hash_b,
        embedding_watermark_a,embedding_watermark_b,score,cut,run_correlation_id)
        VALUES(${ws},${ms},${p.a},${p.b},${p.provider},${p.model},${p.dimensions},${embeddingVersion},
          ${p.hash_a},${p.hash_b},${p.watermark_a}::timestamptz,${p.watermark_b}::timestamptz,${p.score},${VOC_CLUSTER_SUGGESTION_CUT},${correlationId})
        ON CONFLICT(workspace_id,primary_managed_system_id,voc_a_id,voc_b_id) DO UPDATE SET
          provider=EXCLUDED.provider,model=EXCLUDED.model,dimensions=EXCLUDED.dimensions,embedding_version=EXCLUDED.embedding_version,
          source_hash_a=EXCLUDED.source_hash_a,source_hash_b=EXCLUDED.source_hash_b,
          embedding_watermark_a=EXCLUDED.embedding_watermark_a,embedding_watermark_b=EXCLUDED.embedding_watermark_b,
          score=EXCLUDED.score,cut=EXCLUDED.cut,run_correlation_id=EXCLUDED.run_correlation_id,refreshed_at=now(),
          revision=voc.voc_cluster_suggestions.revision+1
        WHERE voc.voc_cluster_suggestions.state=${stateLiteral<VocClusterSuggestionState>('pending')} AND
          (voc.voc_cluster_suggestions.provider,voc.voc_cluster_suggestions.model,voc.voc_cluster_suggestions.dimensions,
           voc.voc_cluster_suggestions.embedding_version,voc.voc_cluster_suggestions.source_hash_a,voc.voc_cluster_suggestions.source_hash_b,
           voc.voc_cluster_suggestions.embedding_watermark_a,voc.voc_cluster_suggestions.embedding_watermark_b,
           voc.voc_cluster_suggestions.score,voc.voc_cluster_suggestions.cut)
          IS DISTINCT FROM (EXCLUDED.provider,EXCLUDED.model,EXCLUDED.dimensions,EXCLUDED.embedding_version,
            EXCLUDED.source_hash_a,EXCLUDED.source_hash_b,EXCLUDED.embedding_watermark_a,EXCLUDED.embedding_watermark_b,EXCLUDED.score,EXCLUDED.cut)
        RETURNING id`);
}

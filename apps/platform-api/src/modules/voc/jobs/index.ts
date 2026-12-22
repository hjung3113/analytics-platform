// VOC module job registrations (#168 step 3). Mirrors registerCoreJobs:
// one `register<Module>Jobs(boss, deps)` called by the
// backend entrypoint between pg-boss start and Fastify listen (FO ADR-0009:22-27).

import type { PgBoss } from 'pg-boss';

import type { Db } from '../../../db/client.js';
import type { JobLog } from '../../../lib/job-log.js';
import type { EmbeddingProvider } from '../embedding/port.js';
import type { PublicUpdateReviewCandidatesService } from '../public-update-review-candidates/service.js';
import { VOC_SIMILARITY_PREVIEW_CLEANUP_QUEUE, registerSimilarityPreviewCleanup } from '../similarity-preview/cleanup.js';
import { VOC_CLUSTER_AUTOGEN_SHADOW_QUEUE, registerVocClusterAutogenShadow } from './cluster-autogen-shadow.js';
import { VOC_CLUSTER_SUGGESTIONS_QUEUE, registerVocClusterSuggestions } from './cluster-suggestions.js';
import { VOC_EMBED_QUEUE, registerEmbedVoc } from './embed-voc.js';
import { VOC_EMBEDDING_BACKFILL_QUEUE, registerVocEmbeddingBackfill } from './embedding-backfill.js';
import { TASK_RELEASED_REVIEW_CANDIDATES_QUEUE } from './released-review-candidates-contract.js';
import { registerReleasedReviewCandidates } from './released-review-candidates.js';

/** Queues `registerVocJobs` attaches a worker to, in its order. */
export const VOC_JOB_QUEUES = [
  VOC_SIMILARITY_PREVIEW_CLEANUP_QUEUE,
  VOC_EMBED_QUEUE,
  VOC_EMBEDDING_BACKFILL_QUEUE,
  VOC_CLUSTER_AUTOGEN_SHADOW_QUEUE,
  VOC_CLUSTER_SUGGESTIONS_QUEUE,
  TASK_RELEASED_REVIEW_CANDIDATES_QUEUE,
] as const;

export interface VocJobDeps {
  db: Db;
  provider: EmbeddingProvider;
  embeddingVersion: number;
  embeddingEnabled: boolean;
  publicUpdateReviewCandidatesService: PublicUpdateReviewCandidatesService;
  /** Structured job logger (FO ADR-0013, amended 2026-09-22). Required in prod wiring. */
  log: JobLog;
}

export async function registerVocJobs(boss: PgBoss, deps: VocJobDeps): Promise<void> {
  await registerSimilarityPreviewCleanup(boss, { db: deps.db, log: deps.log });
  await registerEmbedVoc(boss, {
    db: deps.db,
    provider: deps.provider,
    embeddingVersion: deps.embeddingVersion,
    embeddingEnabled: deps.embeddingEnabled,
    log: deps.log,
  });
  await registerVocEmbeddingBackfill(boss, {
    db: deps.db,
    embeddingVersion: deps.embeddingVersion,
    embeddingEnabled: deps.embeddingEnabled,
    log: deps.log,
  });
  await registerVocClusterAutogenShadow(boss, {
    db: deps.db,
    embeddingVersion: deps.embeddingVersion,
    embeddingEnabled: deps.embeddingEnabled,
    log: deps.log,
  });
  await registerVocClusterSuggestions(boss, {
    db: deps.db,
    embeddingVersion: deps.embeddingVersion,
    embeddingEnabled: deps.embeddingEnabled,
    embeddingIdentity: deps.provider.identity(),
    log: deps.log,
  });
  await registerReleasedReviewCandidates(boss, {
    publicUpdateReviewCandidatesService: deps.publicUpdateReviewCandidatesService,
    log: deps.log,
  });
}

export {
  VOC_CLUSTER_AUTOGEN_SHADOW_CRON,
  VOC_CLUSTER_AUTOGEN_SHADOW_MAX_PAIRS_PER_MANAGED_SYSTEM_PER_RUN,
  VOC_CLUSTER_AUTOGEN_SHADOW_MEASUREMENT_FLOOR,
  VOC_CLUSTER_AUTOGEN_SHADOW_QUEUE,
  VOC_CLUSTER_AUTOGEN_SHADOW_STATEMENT_TIMEOUT_MS,
  runVocClusterAutogenShadow,
  registerVocClusterAutogenShadow,
  type VocClusterAutogenShadowResult,
} from './cluster-autogen-shadow.js';
export {
  VOC_EMBED_QUEUE,
  embedVoc,
  embedVocHandler,
  registerEmbedVoc,
  type EmbedVocDeps,
  type EmbedVocOutcome,
  type VocEmbedPayload,
} from './embed-voc.js';
export {
  VOC_EMBEDDING_BACKFILL_BATCH_SIZE,
  VOC_EMBEDDING_BACKFILL_CRON,
  VOC_EMBEDDING_BACKFILL_QUEUE,
  backfillVocEmbeddings,
  registerVocEmbeddingBackfill,
  type VocEmbeddingBackfillResult,
} from './embedding-backfill.js';

export {
  VOC_CLUSTER_SUGGESTIONS_QUEUE,
  VOC_CLUSTER_SUGGESTIONS_CRON,
  runVocClusterSuggestions,
  registerVocClusterSuggestions,
} from './cluster-suggestions.js';

// Full-profile compatibility job assembly (#4466 slice 1).
// Preserves the exact 7 registrar groups and 16 worker / 13 schedule / 1 boot send
// order from the original `src/index.ts`.

import type pg from 'pg';
import type { PgBoss } from 'pg-boss';

import type { Db } from '../db/client.js';
import type { JobLog } from '../lib/job-log.js';
import type { StorageBackend } from '../lib/storage/index.js';
import { registerAttachmentsPurge } from '../modules/attachments/purge-unlinked-attachments.js';
import { registerSessionsPurge } from '../modules/auth/sessions-purge.js';
import { createAuditService } from '../modules/core/audit/index.js';
import { registerCoreJobs } from '../modules/core/jobs/index.js';
import { registerDashboardJobs } from '../modules/dashboard/jobs/index.js';
import { registerSearchIndexJobs } from '../modules/log-knowledge/index.js';
import { registerExcerptPurge } from '../modules/log-lifecycle/index.js';
import {
  type NotificationChannel,
  type NotificationNotifier,
  registerNotificationJobs,
} from '../modules/notifications/index.js';
import { registerAddressStateRetention } from '../modules/platform-address-states/index.js';
import type { EmbeddingProvider } from '../modules/voc/embedding/port.js';
import { registerVocJobs } from '../modules/voc/index.js';
import { createPublicUpdateReviewCandidatesService } from '../modules/voc/public-update-review-candidates/service.js';

export interface FullJobRegistrarDeps {
  boss: PgBoss;
  db: Db;
  pool: pg.Pool;
  workspaceId: string;
  jobLog: JobLog;
  getStorage: (opts: { log: JobLog }) => StorageBackend;
  embeddingProvider: EmbeddingProvider;
  embeddingVersion: number;
  embeddingEnabled: boolean;
  notify: NotificationNotifier;
  createNotificationEmailChannel: () => Promise<NotificationChannel>;
}

/**
 * Returns the seven ordered registrar closures matching parent `src/index.ts`:
 *   1. dashboard (dashboard.recovery_reconcile)
 *   2. core + auth + attachments (core.idempotency_purge, core.rate_limits_purge, core.sessions_purge, core.attachments_purge)
 *   3. platform address-state retention (platform.address_states_purge)
 *   4. log lifecycle excerpt purge (lifecycle.excerpt_purge)
 *   5. log knowledge search index (knowledge.search.drain, knowledge.search.backfill + boot send)
 *   6. voc (6 workers, 4 schedules)
 *   7. notifications (notifications.dispatch)
 */
export function createFullJobRegistrars(
  deps: FullJobRegistrarDeps,
): ReadonlyArray<() => Promise<unknown>> {
  const { boss, db, pool, workspaceId, jobLog } = deps;
  return [
    () =>
      registerDashboardJobs(boss, {
        db,
        workspaceId,
        log: jobLog,
      }),
    async () => {
      await registerCoreJobs(boss, { db, log: jobLog });
      await registerSessionsPurge(boss, { db, log: jobLog });
      // First getStorage() call wins the cached singleton: passing the job log
      // HERE (before buildServer's bare `getStorage()`) is what puts the
      // `storage: materialized` line on the structured root logger.
      await registerAttachmentsPurge(boss, {
        pool,
        storage: deps.getStorage({ log: jobLog }),
        log: jobLog,
      });
    },
    () => registerAddressStateRetention(boss, { db, log: jobLog }),
    () => registerExcerptPurge(boss, { db, log: jobLog }),
    () => registerSearchIndexJobs(boss, { db, log: jobLog }),
    () =>
      registerVocJobs(boss, {
        db,
        provider: deps.embeddingProvider,
        embeddingVersion: deps.embeddingVersion,
        embeddingEnabled: deps.embeddingEnabled,
        publicUpdateReviewCandidatesService: createPublicUpdateReviewCandidatesService({
          db,
          auditService: createAuditService(),
          notify: deps.notify,
        }),
        log: jobLog,
      }),
    async () =>
      registerNotificationJobs(boss, {
        db,
        channel: await deps.createNotificationEmailChannel(),
        log: jobLog,
      }),
  ];
}

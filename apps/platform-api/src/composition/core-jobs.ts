// Job assembly of the server runner (#4466). It imports no product module: a product registrar declares its position
// around the platform's own jobs, which keeps the order of the 16 workers, 13 schedules and 1 boot send of the shipped
// server.

import type pg from 'pg';
import type { PgBoss } from 'pg-boss';

import type { Db } from '../db/client.js';
import type { JobLog } from '../lib/job-log.js';
import type { StorageBackend } from '../lib/storage/index.js';
import { ATTACHMENTS_PURGE_QUEUE, registerAttachmentsPurge } from '../modules/attachments/purge-unlinked-attachments.js';
import { SESSIONS_PURGE_QUEUE, registerSessionsPurge } from '../modules/auth/sessions-purge.js';
import { IDEMPOTENCY_PURGE_QUEUE, RATE_LIMITS_PURGE_QUEUE, registerCoreJobs } from '../modules/core/jobs/index.js';
import {
  NOTIFICATION_DISPATCH_QUEUE,
  type NotificationChannel,
  type NotificationNotifier,
  registerNotificationJobs,
} from '../modules/notifications/index.js';
import { ADDRESS_STATES_PURGE_QUEUE, registerAddressStateRetention } from '../modules/platform-address-states/index.js';
import { type JobRegistrarContribution, type JobRegistrarPosition, assertUniqueKeys } from './contributions.js';

/** Queues the core registrars attach a worker to; a product registrar may not take one of them. */
export const CORE_JOB_QUEUES = [
  IDEMPOTENCY_PURGE_QUEUE,
  RATE_LIMITS_PURGE_QUEUE,
  SESSIONS_PURGE_QUEUE,
  ATTACHMENTS_PURGE_QUEUE,
  ADDRESS_STATES_PURGE_QUEUE,
  NOTIFICATION_DISPATCH_QUEUE,
] as const;

/** Refuses a queue two registrars would attach a worker to. The runner calls it before it opens a connection. */
export function assertJobRegistrars(products: readonly JobRegistrarContribution[]): void {
  assertUniqueKeys('job queue', [...CORE_JOB_QUEUES, ...products.flatMap((product) => product.queues)]);
}

export interface CoreJobRegistrarDeps {
  boss: PgBoss;
  db: Db;
  pool: pg.Pool;
  workspaceId: string;
  jobLog: JobLog;
  getStorage: (opts: { log: JobLog }) => StorageBackend;
  notify: NotificationNotifier;
  createNotificationEmailChannel: () => Promise<NotificationChannel>;
}

/**
 * Returns the ordered registrar closures:
 *   1. the products' `before-core-jobs` registrars, in the given order
 *   2. core + auth + attachments (core.idempotency_purge, core.rate_limits_purge, core.sessions_purge, core.attachments_purge)
 *   3. platform address-state retention (platform.address_states_purge)
 *   4. the products' `after-core-jobs` registrars, in the given order
 *   5. notifications (notifications.dispatch)
 */
export function createCoreJobRegistrars(
  deps: CoreJobRegistrarDeps,
  products: readonly JobRegistrarContribution[],
): ReadonlyArray<() => Promise<unknown>> {
  const { boss, db, pool, workspaceId, notify, jobLog } = deps;
  const productsAt = (position: JobRegistrarPosition) =>
    products
      .filter((product) => product.position === position)
      .map((product) => () => product.register({ boss, db, workspaceId, notify, log: jobLog }));
  return [
    ...productsAt('before-core-jobs'),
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
    ...productsAt('after-core-jobs'),
    async () =>
      registerNotificationJobs(boss, {
        db,
        channel: await deps.createNotificationEmailChannel(),
        log: jobLog,
      }),
  ];
}

// The product seams of the core runner (#4466), DB-free: a duplicate key or a partly given product stops the boot before
// any resource opens, and the shipped registrars keep their job order.

import type { PgBoss } from 'pg-boss';
import { describe, expect, it, vi } from 'vitest';

import type { AppConfig } from '../../config.js';
import { type ProductAssembly, runCoreServer } from '../../entrypoints/run-core-server.js';
import { CORE_AUDIT_EVENTS } from '../../modules/core/audit/index.js';
import { createEmbeddingProvider } from '../../modules/voc/embedding/factory.js';
import { shippedServerContributions } from '../../server.js';
import { defined } from '../../test-support/defined.js';
import { type ServerContributions, PRODUCT_PORTS } from '../contributions.js';
import { CORE_JOB_QUEUES, createCoreJobRegistrars } from '../core-jobs.js';
import { logJobRegistrars } from '../log.js';
import { referenceJobRegistrars } from '../reference.js';

const log = { info: () => {}, warn: () => {}, error: () => {} };
const config = {
  WORKSPACE_ID: '00000000-0000-4000-8000-000000000025',
  DATABASE_URL: 'postgres://db.invalid/synthetic',
  EMBEDDING_PROVIDER: 'disabled',
  EMBEDDING_VERSION: 1,
} as AppConfig;
const shipped = shippedServerContributions({ config });
const twice = <T>(items: readonly T[]): T[] => [...items, defined(items[0], 'first shipped contribution')];
const subject = defined(shipped.notificationSubjects[0], 'shipped notification subject');
const provider = defined(shipped.entityLinkProviders[0], 'shipped entity link provider');
const registrar = defined(logJobRegistrars[0], 'shipped job registrar');

/** Runs the core runner with `assembly`; it must refuse with `message` before a database, worker or server exists. */
async function expectRefusedBoot(assembly: ProductAssembly, message: string) {
  const opened = { createDb: vi.fn(), createBoss: vi.fn(), buildServer: vi.fn() };
  await expect(runCoreServer({ ...opened, loadConfig: () => config }, () => assembly)).rejects.toThrow(message);
  for (const open of Object.values(opened)) expect(open).not.toHaveBeenCalled();
}

describe('refused product contributions', () => {
  it.each<[string, ProductAssembly, string]>([
    ['route plugin', { server: { routePlugins: twice(shipped.routePlugins) } }, "route plugin 'log-rules.catalog-report'"],
    ['job queue of two products', { jobRegistrars: twice(logJobRegistrars) }, "job queue 'lifecycle.excerpt_purge'"],
    ['job queue of the core', { jobRegistrars: [{ ...registrar, queues: ['core.sessions_purge'] }] }, "job queue 'core.sessions_purge'"],
    ['notification subject of two products', { server: { notificationSubjects: twice([subject]) } }, "notification subject 'improvement_item'"],
    ['notification subject of the core', { server: { notificationSubjects: [{ ...subject, subjectType: 'permission_request' }] } }, "notification subject 'permission_request'"],
    ['entity link end of two products', { server: { entityLinkProviders: twice([provider]) } }, "entity link provider 'validation_round'"],
    ['entity link end of the core', { server: { entityLinkProviders: [{ ...provider, entityType: 'survey_response' }] } }, "entity link provider 'survey_response'"],
    ['entity read provider', { server: { entityReadProviders: twice(shipped.entityReadProviders) } }, "entity read provider 'voc'"],
    ['permission source summary', { server: { permissionSourceSummaries: twice(shipped.permissionSourceSummaries) } }, "permission source summary 'task'"],
    ['audit event of two products', { server: { auditEvents: twice(shipped.auditEvents) } }, "audit event 'knowledge.catalog.created'"],
    ['audit event of the core', { server: { auditEvents: [CORE_AUDIT_EVENTS] } }, "audit event 'permission_group_created'"],
    ['attachment parent', { server: { attachmentParents: twice(shipped.attachmentParents) } }, "attachment parent kind 'validation_round'"],
  ])('refuses a repeated %s before a database, worker or server exists', async (_name, assembly, message) => {
    await expectRefusedBoot(assembly, `${message} registered twice`);
  });

  it.each(PRODUCT_PORTS)('refuses a product without its %s port', async (port) => {
    const server: ServerContributions = { ...shipped };
    delete server[port];
    await expectRefusedBoot({ server }, `product ports missing: ${port}`);
  });
});

it('registers the shipped jobs in order, on exactly the queues the duplicate check knows', async () => {
  const products = [
    ...logJobRegistrars,
    ...referenceJobRegistrars({ config, embeddingProvider: createEmbeddingProvider(config) }),
  ];
  const productQueues = products.flatMap(({ queues }) => queues);
  const worked: string[] = [];
  const boss = {
    getQueues: async (names: readonly string[] = [...CORE_JOB_QUEUES, ...productQueues]) => names.map((name) => ({ name })),
    work: async (name: string) => void worked.push(name),
    schedule: async () => {},
    send: async () => 'job-1',
  } as unknown as PgBoss;
  const registrars = createCoreJobRegistrars({
    boss,
    db: {} as never,
    pool: {} as never,
    workspaceId: '00000000-0000-4000-8000-000000000025',
    jobLog: log,
    getStorage: () => ({}) as never,
    notify: vi.fn() as never,
    createNotificationEmailChannel: async () => ({ send: async () => {} }),
  }, products);
  for (const register of registrars) await register();

  expect(worked).toEqual([
    'dashboard.recovery_reconcile',
    'core.idempotency_purge',
    'core.rate_limits_purge',
    'core.sessions_purge',
    'core.attachments_purge',
    'platform.address_states_purge',
    'lifecycle.excerpt_purge',
    'knowledge.search.drain',
    'knowledge.search.backfill',
    'voc.similarity_preview_cleanup',
    'voc.embed_voc',
    'voc.embedding_backfill',
    'voc.cluster_autogen_shadow',
    'voc.cluster_suggestions',
    'tasks.create_public_update_review_candidates',
    'notifications.dispatch',
  ]);
  expect([...worked].sort()).toEqual([...CORE_JOB_QUEUES, ...productQueues].sort());
});

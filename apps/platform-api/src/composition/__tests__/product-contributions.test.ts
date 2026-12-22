// The product seams of the core runner (#4466 slice 2a), DB-free: a duplicate key stops the boot before any resource
// opens, and the shipped registrars keep their job order.

import type { PgBoss } from 'pg-boss';
import { describe, expect, it, vi } from 'vitest';

import type { AppConfig } from '../../config.js';
import { type ProductAssembly, runCoreServer } from '../../entrypoints/run-core-server.js';
import { shippedServerContributions } from '../../server.js';
import { defined } from '../../test-support/defined.js';
import { CORE_JOB_QUEUES, createCoreJobRegistrars } from '../core-jobs.js';
import { logJobRegistrars } from '../log.js';

const log = { info: () => {}, warn: () => {}, error: () => {} };
const shipped = shippedServerContributions({});
const twice = <T>(items: readonly T[]): T[] => [...items, defined(items[0], 'first shipped contribution')];
const subject = defined(shipped.notificationSubjects[0], 'shipped notification subject');
const provider = defined(shipped.entityLinkProviders[0], 'shipped entity link provider');
const registrar = defined(logJobRegistrars[0], 'shipped job registrar');

describe('duplicate product contributions', () => {
  it.each<[string, ProductAssembly, string]>([
    ['route plugin', { server: { routePlugins: twice(shipped.routePlugins) } }, "route plugin 'log-rules.catalog-report'"],
    ['job queue of two products', { jobRegistrars: twice(logJobRegistrars) }, "job queue 'lifecycle.excerpt_purge'"],
    ['job queue of the core', { jobRegistrars: [{ ...registrar, queues: ['core.sessions_purge'] }] }, "job queue 'core.sessions_purge'"],
    ['notification subject of two products', { server: { notificationSubjects: twice([subject]) } }, "notification subject 'improvement_item'"],
    ['notification subject of the core', { server: { notificationSubjects: [{ ...subject, subjectType: 'voc' }] } }, "notification subject 'voc'"],
    ['entity link end of two products', { server: { entityLinkProviders: twice([provider]) } }, "entity link provider 'validation_round'"],
    ['entity link end of the core', { server: { entityLinkProviders: [{ ...provider, entityType: 'voc' }] } }, "entity link provider 'voc'"],
    ['attachment parent', { server: { attachmentParents: twice(shipped.attachmentParents) } }, "attachment parent kind 'validation_round'"],
  ])('refuses a repeated %s before a database, worker or server exists', async (_name, assembly, message) => {
    const opened = { createDb: vi.fn(), createBoss: vi.fn(), buildServer: vi.fn() };
    const config = { WORKSPACE_ID: '00000000-0000-4000-8000-000000000025', DATABASE_URL: 'postgres://db.invalid/synthetic' };
    await expect(
      runCoreServer({ ...opened, loadConfig: () => config as AppConfig }, () => assembly),
    ).rejects.toThrow(`${message} registered twice`);
    for (const open of Object.values(opened)) expect(open).not.toHaveBeenCalled();
  });
});

it('registers the shipped jobs in order, on exactly the queues the duplicate check knows', async () => {
  const worked: string[] = [];
  const boss = {
    getQueues: async (names: readonly string[] = CORE_JOB_QUEUES) => names.map((name) => ({ name })),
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
    embeddingProvider: { identity: () => ({}) } as never,
    embeddingVersion: 1,
    embeddingEnabled: false,
    notify: vi.fn() as never,
    createNotificationEmailChannel: async () => ({ send: async () => {} }),
  }, logJobRegistrars);
  for (const register of registrars) await register();

  const productQueues = logJobRegistrars.flatMap(({ queues }) => queues);
  expect(productQueues).toEqual(['lifecycle.excerpt_purge', 'knowledge.search.drain', 'knowledge.search.backfill']);
  // The products run after the six queues of the platform's own jobs and before the VOC and notification jobs.
  expect(worked).toEqual([...CORE_JOB_QUEUES.slice(0, 6), ...productQueues, ...CORE_JOB_QUEUES.slice(6)]);
});

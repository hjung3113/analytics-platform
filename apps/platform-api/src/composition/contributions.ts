// The product seams of the core server and runner (#4466 slice 2a). Each contribution type has one owning consumer and
// one key. A key used twice, or one the core already owns, is a wiring bug: `assertServerContributions` (here) and
// `assertJobRegistrars` (`core-jobs.ts`) refuse it before the runner opens a connection. Menu endpoint and action IDs keep
// their own check in `createMenuDispatchRegistry`, which runs while the server is built, before it listens.

import type pg from 'pg';
import type { PgBoss } from 'pg-boss';

import type { Db } from '../db/client.js';
import { buildEntityLinkProviders } from '../entity-link-providers.js';
import type { JobLog } from '../lib/job-log.js';
import type { ApiTokenService } from '../modules/api-tokens/index.js';
import type { AttachmentParentKind, AttachmentParentReader } from '../modules/attachments/parent-kinds.js';
import type { AttachmentsService } from '../modules/attachments/service.js';
import type { SessionService } from '../modules/auth/session-service.js';
import type { AuditService } from '../modules/core/audit/index.js';
import type { IdempotencyService } from '../modules/core/idempotency/idempotency-service.js';
import type { EntityLinksService } from '../modules/entity-links/index.js';
import type { EntityLinkProvider } from '../modules/entity-links/provider-types.js';
import type { MenuDispatchContribution, ScopeResolver } from '../modules/menu-dispatch/index.js';
import type { NotificationNotifier } from '../modules/notifications/index.js';
import type { CheckService } from '../modules/permissions/check-service.js';
import type { CoreFastifyInstance } from './core-transport.js';
import { CORE_NOTIFICATION_SUBJECTS, type NotificationSubjectContribution } from './notification-subjects.js';

export type { NotificationSubjectContribution } from './notification-subjects.js';

/** Throws when `keys` names one key twice. */
export function assertUniqueKeys(seam: string, keys: readonly string[]): void {
  const seen = new Set<string>();
  for (const key of keys) {
    if (seen.has(key)) throw new Error(`${seam} '${key}' registered twice`);
    seen.add(key);
  }
}

/** The attachments service is built after the plugins and menus that use it, so they may call these only on a request. */
export type RequestTimeAttachments = Pick<
  AttachmentsService,
  'previewAttachment' | 'previewRoundLogEntry' | 'readUnlinkedUpload' | 'streamWorkerRoundLog'
>;

/** Where the core builder mounts a route plugin. Within one point the array order is the mount order. */
export type RouteMountPoint = 'after-api-tokens' | 'before-menu-dispatch' | 'after-menu-dispatch';

export interface RoutePluginDeps {
  db: Db;
  pool: pg.Pool;
  auditService: AuditService;
  checkService: CheckService;
  idempotencyService: IdempotencyService;
  sessionService: SessionService;
  tokenIsActive: ApiTokenService['isActive'];
  workspaceId: string;
  rateLimitConfig: CoreFastifyInstance['rateLimitConfig'];
  attachments: RequestTimeAttachments;
}

export interface RoutePluginContribution {
  /** Unique plugin name. */
  readonly key: string;
  readonly mount: RouteMountPoint;
  register(app: CoreFastifyInstance, deps: RoutePluginDeps): Promise<void>;
}

export interface MenuContributionDeps {
  db: Db;
  pool: pg.Pool;
  auditService: AuditService;
  checkService: CheckService;
  notify: NotificationNotifier;
  scopeResolver?: ScopeResolver;
  entityLinks: EntityLinksService;
  tokenIsActive: ApiTokenService['isActive'];
  attachments: RequestTimeAttachments;
  log: JobLog;
  /** Registers the release of a resource the menus own (a pool) with the server's close hooks. */
  onClose(close: () => Promise<void>): void;
}

export type MenuContributionFactory = (deps: MenuContributionDeps) => readonly MenuDispatchContribution[];

export interface AttachmentParentContribution {
  readonly kind: Exclude<AttachmentParentKind, 'voc'>;
  create(deps: { db: Db; checkService: CheckService }): AttachmentParentReader;
}

export interface JobRegistrarContribution {
  /** Every queue `register` attaches a worker to, in that order. */
  readonly queues: readonly string[];
  register(deps: { boss: PgBoss; db: Db; log: JobLog }): Promise<unknown>;
}

/**
 * The server's product inputs. Each goes to the one consumer named here; absent = the product's routes, operations,
 * pools and readers do not exist.
 */
export interface ServerContributions {
  /** Mounted by the server builder; key = plugin `key`. */
  routePlugins?: readonly RoutePluginContribution[];
  /** Menus for the menu-dispatch registry, placed between `home.notices` and the deployment's own `menuDispatch`. */
  menuContributions?: MenuContributionFactory;
  /** Ends of the entity-links service; key = `entityType`. */
  entityLinkProviders?: readonly EntityLinkProvider[];
  /** Readers of the attachments service; key = `kind`. */
  attachmentParents?: readonly AttachmentParentContribution[];
  /** References of the notification service; key = `subjectType`. */
  notificationSubjects?: readonly NotificationSubjectContribution[];
  /** Menu permission that admits a received-log archive to the platform files port; absent = that upload route does not exist. */
  receivedLogUploadPermission?: string;
}

/** Refuses a duplicate key in the server's product seams. It builds nothing, so the runner calls it first. */
export function assertServerContributions(input: ServerContributions): void {
  assertUniqueKeys('route plugin', (input.routePlugins ?? []).map((plugin) => plugin.key));
  buildEntityLinkProviders({ providers: input.entityLinkProviders ?? [] });
  assertUniqueKeys('attachment parent kind', ['voc', ...(input.attachmentParents ?? []).map((parent) => parent.kind)]);
  assertUniqueKeys('notification subject', [
    ...CORE_NOTIFICATION_SUBJECTS,
    ...(input.notificationSubjects ?? []).map((subject) => subject.subjectType),
  ]);
}

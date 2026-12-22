// The product seams of the core server and runner (#4466). Each contribution type has one owning consumer and
// one key. A key used twice, or one the core already owns, is a wiring bug: `assertServerContributions` (here) and
// `assertJobRegistrars` (`core-jobs.ts`) refuse it before the runner opens a connection. Menu endpoint and action IDs keep
// their own check in `createMenuDispatchRegistry`, which runs while the server is built, before it listens.

import type pg from 'pg';
import type { PgBoss } from 'pg-boss';

import type { Db } from '../db/client.js';
import type { RecoveryRecorder } from '../db/recovery-recorder.js';
import { buildEntityLinkProviders } from '../entity-link-providers.js';
import type { JobLog } from '../lib/job-log.js';
import type { ApiTokenService } from '../modules/api-tokens/index.js';
import type {
  AttachmentParentKind,
  AttachmentParentReader,
  VocAttachmentReader,
  VocPublicAttachmentReader,
} from '../modules/attachments/parent-kinds.js';
import type { AttachmentsService } from '../modules/attachments/service.js';
import type { TaskAssigneesReader } from '../modules/auth/list-actors-routes.js';
import type { SessionService } from '../modules/auth/session-service.js';
import { type AuditEventTable, CORE_AUDIT_EVENTS, joinAuditEvents } from '../modules/core/audit/index.js';
import type { IdempotencyService } from '../modules/core/idempotency/idempotency-service.js';
import type { EntityLinksService, FindingExecutionReconciler, VocFollowUpReader } from '../modules/entity-links/index.js';
import type { EntityLinkProvider } from '../modules/entity-links/provider-types.js';
import type { MenuDispatchContribution, ScopeResolver } from '../modules/menu-dispatch/index.js';
import type { NotificationNotifier, NotificationSubjectType } from '../modules/notifications/index.js';
import type { NotificationActor } from '../modules/notifications/service.js';
import type { CheckService } from '../modules/permissions/check-service.js';
import type { RequestService } from '../modules/permissions/index.js';
import type { PermissionSourceSummaryProvider } from '../modules/permissions/source-summary-provider.js';
import type { PlatformEntityReadProvider } from '../modules/platform-entity-read/index.js';
import type { CoreFastifyInstance } from './core-transport.js';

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

/** What a product builds its own services from. Every seam that needs one gets the same core objects. */
export interface ProductServiceDeps {
  db: Db;
  checkService: CheckService;
  idempotencyService: IdempotencyService;
  entityLinks: EntityLinksService;
  notify: NotificationNotifier;
  boss?: PgBoss;
}

/**
 * Where the core builder mounts a route plugin, in mount order. Within one point the array order is the mount order.
 * `after-entity-links` comes before the menus are built, so a pool opened there closes after the pools the menus own.
 */
export const ROUTE_MOUNT_POINTS = [
  'after-api-tokens',
  'after-entity-links',
  'before-menu-dispatch',
  'after-menu-dispatch',
  'after-notifications',
] as const;
export type RouteMountPoint = (typeof ROUTE_MOUNT_POINTS)[number];

/** Routes a plugin mounts at points after its own, behind the plugins of that point. */
export type LaterRoutes = Partial<Record<RouteMountPoint, () => Promise<void>>>;

export interface RoutePluginDeps extends ProductServiceDeps {
  pool: pg.Pool;
  sessionService: SessionService;
  tokenIsActive: ApiTokenService['isActive'];
  /** The open permission requests a product may list; no command of the request service. */
  permissionRequests: Pick<RequestService, 'listAllActive'>;
  workspaceId: string;
  rateLimitConfig: CoreFastifyInstance['rateLimitConfig'];
  attachments: RequestTimeAttachments;
}

export interface RoutePluginContribution {
  /** Unique plugin name. */
  readonly key: string;
  readonly mount: RouteMountPoint;
  /**
   * May return `LaterRoutes`: one plugin then builds its services once and still keeps the place of its routes among the
   * core's. A point that has passed, the plugin's own, or a name that is no mount point stops the build.
   */
  register(app: CoreFastifyInstance, deps: RoutePluginDeps): Promise<LaterRoutes> | Promise<void>;
}

export interface MenuContributionDeps {
  db: Db;
  pool: pg.Pool;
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

/** The subject types the core builder resolves itself; a contribution may not take one of them. */
export const CORE_NOTIFICATION_SUBJECTS = ['permission_request', 'permission_grant'] as const satisfies readonly NotificationSubjectType[];

/** What the actor may read of a subject; `null` when the actor may not read it or it does not exist. */
export type ReadableSubject = { displayId: string; title: string } | null;

export type SubjectResolver = (actor: NotificationActor, subjectId: string) => Promise<ReadableSubject>;

export interface NotificationSubjectContribution {
  readonly subjectType: NotificationSubjectType;
  /** Called once per server. */
  create(deps: ProductServiceDeps): SubjectResolver;
}

export interface EntityReadProviderContribution {
  readonly type: string;
  create(deps: ProductServiceDeps): PlatformEntityReadProvider;
}

/** The two arms of the `voc` attachment parent. A product supplies both: a missing public arm would deny files silently. */
export interface VocAttachmentReaders {
  entitlement: VocAttachmentReader;
  publicRead: VocPublicAttachmentReader;
}

/** Where a registrar runs among the core's own. Within one position the array order is the run order. */
export type JobRegistrarPosition = 'before-core-jobs' | 'after-core-jobs';

export interface JobRegistrarContribution {
  /** Every queue `register` attaches a worker to, in that order. */
  readonly queues: readonly string[];
  readonly position: JobRegistrarPosition;
  register(deps: {
    boss: PgBoss;
    db: Db;
    workspaceId: string;
    notify: NotificationNotifier;
    log: JobLog;
  }): Promise<unknown>;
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
  /** Audit events of the product modules, shown on the audit screen beside the core's own; key = event type. */
  auditEvents?: readonly AuditEventTable[];
  /** Reads behind the platform port's `getEntity` and `entityAudit`; key = `type`. An absent type answers as unknown. */
  entityReadProviders?: readonly EntityReadProviderContribution[];
  /** Source summaries of the selected permission request; key = `sourceType`. An absent source has no summary. */
  permissionSourceSummaries?: readonly PermissionSourceSummaryProvider[];
  /** Recorder of the recovery trail, for the permission and entity-links services. One of `PRODUCT_PORTS`. */
  recoveryRecorder?: RecoveryRecorder;
  /** Finding projection the entity-links service refreshes on detach. One of `PRODUCT_PORTS`. */
  reconcileFindingExecution?: FindingExecutionReconciler;
  /** VOC follow-up trail of the entity-links service. One of `PRODUCT_PORTS`. */
  vocFollowUpReader?: VocFollowUpReader;
  /** Task assignee candidates of `GET /actors`; absent = that filter is refused. One of `PRODUCT_PORTS`. */
  taskAssigneesReader?: (db: Db, checkService: CheckService) => TaskAssigneesReader;
  /** Readers of a file linked to a VOC; absent = such a file is denied. One of `PRODUCT_PORTS`. */
  vocAttachmentReaders?: (deps: ProductServiceDeps) => VocAttachmentReaders;
  /** Menu permission that admits a received-log archive to the platform files port; absent = that upload route does not exist. */
  receivedLogUploadPermission?: string;
}

/**
 * The single-valued ports of the product that owns VOC, Findings and Tasks. An assembly gives all of them or none: one
 * left out would drop a recovery write or a reconcile without an error.
 */
export const PRODUCT_PORTS = [
  'recoveryRecorder',
  'reconcileFindingExecution',
  'vocFollowUpReader',
  'taskAssigneesReader',
  'vocAttachmentReaders',
] as const satisfies readonly (keyof ServerContributions)[];

/** The core's audit events and the contributed ones. An event type declared twice throws. */
export function serverAuditEvents(input: Pick<ServerContributions, 'auditEvents'>): AuditEventTable {
  return joinAuditEvents(CORE_AUDIT_EVENTS, ...(input.auditEvents ?? []));
}

/** Refuses a duplicate key or a partly given product. It builds nothing, so the runner calls it first. */
export function assertServerContributions(input: ServerContributions): void {
  const missing = PRODUCT_PORTS.filter((port) => !input[port]);
  if (missing.length > 0 && missing.length < PRODUCT_PORTS.length) {
    throw new Error(`product ports missing: ${missing.join(', ')}`);
  }
  assertUniqueKeys('route plugin', (input.routePlugins ?? []).map((plugin) => plugin.key));
  serverAuditEvents(input);
  buildEntityLinkProviders({ providers: input.entityLinkProviders ?? [] });
  assertUniqueKeys('entity read provider', (input.entityReadProviders ?? []).map((provider) => provider.type));
  assertUniqueKeys('permission source summary', (input.permissionSourceSummaries ?? []).map((provider) => provider.sourceType));
  assertUniqueKeys('attachment parent kind', ['voc', ...(input.attachmentParents ?? []).map((parent) => parent.kind)]);
  assertUniqueKeys('notification subject', [
    ...CORE_NOTIFICATION_SUBJECTS,
    ...(input.notificationSubjects ?? []).map((subject) => subject.subjectType),
  ]);
}

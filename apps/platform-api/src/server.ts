// The shipped server (#4466): the core builder plus the Log, equipment visualization and Reference contributions.

import type { FastifyInstance } from 'fastify';

import type { ServerContributions } from './composition/contributions.js';
import { type CoreServerOptions, buildCoreServer } from './composition/core-server.js';
import { equipmentVisualizationAuditEvents } from './composition/equipment-visualization.js';
import {
  LOG_RECEIVED_LOG_UPLOAD_PERMISSION,
  type LogServerOptions,
  logAttachmentParents,
  logAuditEvents,
  logEntityLinkProviders,
  logMenuDependencies,
  logNotificationSubjects,
  logRoutePlugins,
} from './composition/log.js';
import {
  type ReferenceServerOptions,
  reconcileFindingExecution,
  referenceAuditEvents,
  referenceEntityLinkProviders,
  referenceEntityReadProviders,
  referenceNotificationSubjects,
  referencePermissionSourceSummaries,
  referenceRecoveryRecorder,
  referenceRoutePlugins,
  referenceTaskAssigneesReader,
  referenceVocAttachmentReaders,
  vocFollowUpReader,
} from './composition/reference.js';
import { builtInMenuContributions } from './menu-contributions.js';

export interface BuildServerOptions extends CoreServerOptions, LogServerOptions, ReferenceServerOptions {}

/** Every product module's audit events; `composition/__tests__/shipped-audit-events.test.ts` finds one left out. */
export const shippedAuditEvents = [...logAuditEvents, ...equipmentVisualizationAuditEvents, ...referenceAuditEvents] as const;

/** The server inputs the shipped assembly supplies, each for its own seam of the core builder. It leaves none out. */
export function shippedServerContributions(opts: LogServerOptions & ReferenceServerOptions) {
  return {
    routePlugins: [...logRoutePlugins(opts), ...referenceRoutePlugins(opts)],
    menuContributions: (deps) => [
      ...builtInMenuContributions({ ...logMenuDependencies(opts, deps), uploads: deps.attachments }),
    ],
    entityLinkProviders: [...logEntityLinkProviders, ...referenceEntityLinkProviders],
    attachmentParents: logAttachmentParents,
    notificationSubjects: [...logNotificationSubjects, ...referenceNotificationSubjects],
    auditEvents: shippedAuditEvents,
    entityReadProviders: referenceEntityReadProviders,
    permissionSourceSummaries: referencePermissionSourceSummaries,
    recoveryRecorder: referenceRecoveryRecorder,
    reconcileFindingExecution,
    vocFollowUpReader,
    taskAssigneesReader: referenceTaskAssigneesReader,
    vocAttachmentReaders: referenceVocAttachmentReaders,
    receivedLogUploadPermission: LOG_RECEIVED_LOG_UPLOAD_PERMISSION,
  } satisfies Required<ServerContributions>;
}

/** Builds the shipped server. A seam `opts` already fills (the runner's checked assembly) is used as given. */
export async function buildServer(opts: BuildServerOptions): Promise<FastifyInstance> {
  return buildCoreServer({ ...shippedServerContributions(opts), ...opts });
}

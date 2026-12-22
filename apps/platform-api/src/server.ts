// The shipped server (#4466 slice 2a): the core builder plus the Log and equipment visualization contributions.

import type { FastifyInstance } from 'fastify';

import type { ServerContributions } from './composition/contributions.js';
import { type CoreServerOptions, buildCoreServer } from './composition/core-server.js';
import {
  LOG_RECEIVED_LOG_UPLOAD_PERMISSION,
  type LogServerOptions,
  logAttachmentParents,
  logEntityLinkProviders,
  logMenuDependencies,
  logNotificationSubjects,
  logRoutePlugins,
} from './composition/log.js';
import { builtInMenuContributions } from './menu-contributions.js';

export interface BuildServerOptions extends CoreServerOptions, LogServerOptions {}

/** The server inputs the shipped assembly supplies, each for its own seam of the core builder. */
export function shippedServerContributions(opts: LogServerOptions) {
  return {
    routePlugins: logRoutePlugins(opts),
    menuContributions: (deps) => [
      ...builtInMenuContributions({ ...logMenuDependencies(opts, deps), uploads: deps.attachments }),
    ],
    entityLinkProviders: logEntityLinkProviders,
    attachmentParents: logAttachmentParents,
    notificationSubjects: logNotificationSubjects,
    receivedLogUploadPermission: LOG_RECEIVED_LOG_UPLOAD_PERMISSION,
  } satisfies ServerContributions;
}

/** Builds the shipped server. A seam `opts` already fills (the runner's checked assembly) is used as given. */
export async function buildServer(opts: BuildServerOptions): Promise<FastifyInstance> {
  return buildCoreServer({ ...shippedServerContributions(opts), ...opts });
}

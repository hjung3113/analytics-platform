import { shareSnapshotCommandSchema } from '@ap/contract-schemas';
import type { FastifyPluginAsync } from 'fastify';

import type { Db } from '../../db/client.js';
import { sendError } from '../../lib/errors.js';
import type { SessionService } from '../auth/session-service.js';
import type { CheckService } from '../permissions/check-service.js';
import {
  createAuthenticator,
  createSessionGuard,
  installPlatformTransport,
  requireCsrf,
} from '../platform-port/index.js';
import { createShareSnapshotService, unavailable } from './service.js';

interface PlatformShareSnapshotOptions {
  sessionService: SessionService;
  checkService: CheckService;
  workspaceId: string;
  db: Db;
}

export const platformShareSnapshotRoutes: FastifyPluginAsync<PlatformShareSnapshotOptions> = async (app, opts) => {
  const service = createShareSnapshotService(opts);
  const csrf = requireCsrf(opts.sessionService);
  const touchSession = true;
  const { preHandler: authenticate, loadedOf } = createSessionGuard(createAuthenticator(opts), touchSession);
  installPlatformTransport(app, { notFound: false });

  app.post('/share-snapshots/commands', { preHandler: [csrf, authenticate] }, async (req, reply) => {
    const parsed = shareSnapshotCommandSchema.safeParse(req.body);
    if (!parsed.success) {
      const [issue, ...others] = parsed.error.issues;
      // A strict open/revoke command with only an invalid id has the same response as an unknown id.
      if (others.length === 0 && issue?.code === 'invalid_format' && issue.path[0] === 'id') {
        return reply.code(200).send(unavailable);
      }
      return sendError(reply, 'validation.malformed_request', 'invalid share snapshot command');
    }

    const { actor, session } = loadedOf(req);
    const who = { actor_id: actor.id, workspace_id: session.workspaceId, role_level: actor.roleLevel };
    const command = parsed.data;
    switch (command.op) {
      case 'issue': return reply.code(200).send(await service.issue(who, command.input));
      case 'open': return reply.code(200).send(await service.open(who, command.id));
      case 'revoke': return reply.code(200).send(await service.revoke(who, command.id));
    }
  });
};

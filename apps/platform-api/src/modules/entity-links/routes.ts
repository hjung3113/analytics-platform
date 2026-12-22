import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';

import {
  type EntityLinkRef,
  createEntityLinkRequestSchema,
  detachEntityLinkRequestSchema,
  listEntityLinksQuerySchema,
} from '@ap/feature-shared/core';

import { HttpError, fieldsFromZodIssues, sendError } from '../../lib/errors.js';
import { requireSession } from '../../middleware/require-session.js';
import { requireWorkspace } from '../../middleware/require-workspace.js';
import type { SessionService } from '../auth/session-service.js';
import type { EntityLinksService } from './service.js';

export interface EntityLinksRoutesOptions {
  sessionService: SessionService;
  entityLinksService: EntityLinksService;
  workspaceId: string;
  rateLimitConfig?: {
    mutation: Record<string, unknown>;
    read?: Record<string, unknown>;
  };
}

export const entityLinksRoutes: FastifyPluginAsync<EntityLinksRoutesOptions> = async (
  app,
  opts,
) => {
  const { sessionService, entityLinksService, workspaceId, rateLimitConfig } = opts;
  const entityLinkParamsSchema = z.object({ id: z.string().uuid() }).strict();

  app.route({
    method: 'POST',
    url: '/entity-links',
    preHandler: [requireSession(sessionService), requireWorkspace(workspaceId)],
    ...(rateLimitConfig ? { config: { rateLimit: rateLimitConfig.mutation as never } } : {}),
    handler: async (req, reply) => {
      const sess = req.session;
      if (!sess) throw new HttpError('internal.unexpected', 'session missing after middleware');

      const parsed = createEntityLinkRequestSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        return sendError(reply, 'validation.failed', 'invalid request body', {
          fields: fieldsFromZodIssues(parsed.error.issues),
        });
      }

      const createArgs = {
        actor: {
          actor_id: sess.actor_id,
          workspace_id: sess.workspace_id,
          role_level: sess.role_level,
        },
        source: parsed.data.source,
        target: parsed.data.target,
        relation_type: parsed.data.relation_type,
      };
      const result = await entityLinksService.createLink(
        parsed.data.visibility === undefined
          ? createArgs
          : { ...createArgs, visibility: parsed.data.visibility },
      );
      return reply.code(result.status).send(result.link);
    },
  });

  app.route({
    method: 'GET',
    url: '/entity-links',
    preHandler: [requireSession(sessionService), requireWorkspace(workspaceId)],
    ...(rateLimitConfig?.read ? { config: { rateLimit: rateLimitConfig.read as never } } : {}),
    handler: async (req, reply) => {
      const sess = req.session;
      if (!sess) throw new HttpError('internal.unexpected', 'session missing after middleware');

      const parsed = listEntityLinksQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        return sendError(reply, 'validation.failed', 'invalid query parameters', {
          fields: fieldsFromZodIssues(parsed.error.issues),
        });
      }

      const data = parsed.data;
      const hasSource = data.source_type !== undefined && data.source_id !== undefined;
      const hasTarget = data.target_type !== undefined && data.target_id !== undefined;
      const isInventoryMode = data.scope === 'workspace' || (!hasSource && !hasTarget);
      if (isInventoryMode) {
        const result = await entityLinksService.listInventoryLinks({
          actor: {
            actor_id: sess.actor_id,
            workspace_id: sess.workspace_id,
            role_level: sess.role_level,
          },
          limit: data.limit,
          ...(data.cursor !== undefined ? { cursor: data.cursor } : {}),
          ...(data.status !== undefined ? { statuses: data.status } : {}),
          ...(data.relation_type !== undefined ? { relationType: data.relation_type } : {}),
          ...(data.managed_system_id !== undefined
            ? { managedSystemId: data.managed_system_id }
            : {}),
          ...(data.q !== undefined ? { q: data.q } : {}),
        });
        return reply.code(200).send(result);
      }

      let endpoint: EntityLinkRef;
      let side: 'source' | 'target';
      if (data.source_type !== undefined && data.source_id !== undefined) {
        endpoint = { type: data.source_type, id: data.source_id };
        side = 'source';
      } else if (data.target_type !== undefined && data.target_id !== undefined) {
        endpoint = { type: data.target_type, id: data.target_id };
        side = 'target';
      } else {
        throw new HttpError('internal.unexpected', 'validated entity link query lost endpoint');
      }

      const result = await entityLinksService.listLinksPage({
        actor: {
          actor_id: sess.actor_id,
          workspace_id: sess.workspace_id,
          role_level: sess.role_level,
        },
        endpoint,
        side,
        limit: data.limit,
        ...(data.cursor !== undefined ? { cursor: data.cursor } : {}),
      });
      return reply.code(200).send(result);
    },
  });

  app.route({
    method: 'PATCH',
    url: '/entity-links/:id',
    preHandler: [requireSession(sessionService), requireWorkspace(workspaceId)],
    ...(rateLimitConfig ? { config: { rateLimit: rateLimitConfig.mutation as never } } : {}),
    handler: async (req, reply) => {
      const sess = req.session;
      if (!sess) throw new HttpError('internal.unexpected', 'session missing after middleware');

      const parsedParams = entityLinkParamsSchema.safeParse(req.params);
      if (!parsedParams.success) {
        return sendError(reply, 'validation.failed', 'invalid route parameters', {
          fields: fieldsFromZodIssues(parsedParams.error.issues),
        });
      }

      const parsed = detachEntityLinkRequestSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        return sendError(reply, 'validation.failed', 'invalid request body', {
          fields: fieldsFromZodIssues(parsed.error.issues),
        });
      }

      const link = await entityLinksService.detachLink({
        actor: {
          actor_id: sess.actor_id,
          workspace_id: sess.workspace_id,
          role_level: sess.role_level,
        },
        linkId: parsedParams.data.id,
        reason: parsed.data.reason,
      });
      return reply.code(200).send(link);
    },
  });
};

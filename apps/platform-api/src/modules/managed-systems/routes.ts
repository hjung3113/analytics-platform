// Managed Systems routes (Slice 2 #10). Thin controllers per AGENTS.md:65-66
// — every domain transaction happens inside managed-system-service.

import { VOC_CREATE_MODES, spaceLinksResponseSchema } from '@ap/feature-shared/core';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';

import { HttpError, fieldsFromZodIssues, sendError } from '../../lib/errors.js';
import { optionalIdempotencyKey } from '../../lib/http-headers.js';
import { requireSession } from '../../middleware/require-session.js';
import { requireWorkspace } from '../../middleware/require-workspace.js';
import type { SessionService } from '../auth/session-service.js';
import type { ActorContext } from '../permissions/check-service.js';
import type { ManagedSystemService } from './managed-system-service.js';

const createBodySchema = z.object({
  slug: z.string().min(1).max(64),
  name: z.string().min(1).max(200),
  external_key: z.string().min(1).max(200).nullable().optional(),
  default_owner_actor_id: z.string().uuid().nullable().optional(),
  default_owner_team_id: z.string().uuid().nullable().optional(),
  default_reviewer_actor_id: z.string().uuid().nullable().optional(),
  default_reviewer_team_id: z.string().uuid().nullable().optional(),
});

// PATCH body. `slug` is intentionally absent — the route preHandler rejects
// any client payload that includes it with `validation.immutable_field`
// (FO ADR-0017 slug immutability).
const updateBodySchema = z.object({
  expected_updated_at: z.string().datetime().optional(),
  name: z.string().min(1).max(200).optional(),
  external_key: z.string().min(1).max(200).nullable().optional(),
  default_owner_actor_id: z.string().uuid().nullable().optional(),
  default_owner_team_id: z.string().uuid().nullable().optional(),
  default_reviewer_actor_id: z.string().uuid().nullable().optional(),
  default_reviewer_team_id: z.string().uuid().nullable().optional(),
  voc_create_mode: z.enum(VOC_CREATE_MODES).optional(),
});

const listQuerySchema = z.object({
  include_archived: z.union([z.literal('true'), z.literal('false')]).optional(),
  slug: z.string().min(1).max(64).optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

export interface ManagedSystemsRoutesOptions {
  sessionService: SessionService;
  managedSystemService: ManagedSystemService;
  workspaceId: string;
  rateLimitConfig?: { mutation: Record<string, unknown> };
}

export const managedSystemsRoutes: FastifyPluginAsync<ManagedSystemsRoutesOptions> = async (
  app,
  opts,
) => {
  const { sessionService, managedSystemService, workspaceId, rateLimitConfig } = opts;

  // ── POST /managed-systems ─────────────────────────────────────────────
  app.route({
    method: 'POST',
    url: '/managed-systems',
    preHandler: [requireSession(sessionService), requireWorkspace(workspaceId)],
    ...(rateLimitConfig ? { config: { rateLimit: rateLimitConfig.mutation as never } } : {}),
    schema: { body: createBodySchema },
    handler: async (req, reply) => {
      const sess = req.session;
      if (!sess) throw new HttpError('internal.unexpected', 'session missing after middleware');
      const idempotencyKey = optionalIdempotencyKey(req.headers as Record<string, unknown>);
      const actor: ActorContext = {
        actor_id: sess.actor_id,
        workspace_id: sess.workspace_id,
        role_level: sess.role_level,
      };
      const body = req.body as z.infer<typeof createBodySchema>;
      const result = await managedSystemService.registerManagedSystem(
        actor,
        body,
        idempotencyKey !== undefined ? { idempotencyKey } : {},
      );
      return reply.code(result.status).send(result.body);
    },
  });

  // ── PATCH /managed-systems/:id ────────────────────────────────────────
  app.route({
    method: 'PATCH',
    url: '/managed-systems/:id',
    preHandler: [requireSession(sessionService), requireWorkspace(workspaceId)],
    ...(rateLimitConfig ? { config: { rateLimit: rateLimitConfig.mutation as never } } : {}),
    schema: {
      params: z.object({ id: z.string().uuid() }),
      // Body validation via updateBodySchema after the immutable-slug check.
    },
    handler: async (req, reply) => {
      const sess = req.session;
      if (!sess) throw new HttpError('internal.unexpected', 'session missing after middleware');
      const rawBody = (req.body ?? {}) as Record<string, unknown>;
      if ('slug' in rawBody) {
        return sendError(reply, 'validation.immutable_field', 'slug is immutable per ADR-0017', {
          fields: [{ path: ['slug'], code: 'immutable_field' }],
        });
      }
      const parsed = updateBodySchema.safeParse(rawBody);
      if (!parsed.success) {
        return sendError(reply, 'validation.failed', 'invalid update body', {
          fields: fieldsFromZodIssues(parsed.error.issues),
        });
      }
      const idempotencyKey = optionalIdempotencyKey(req.headers as Record<string, unknown>);
      const actor: ActorContext = {
        actor_id: sess.actor_id,
        workspace_id: sess.workspace_id,
        role_level: sess.role_level,
      };
      const { id } = req.params as { id: string };
      const result = await managedSystemService.updateManagedSystem(
        actor,
        id,
        parsed.data,
        idempotencyKey !== undefined ? { idempotencyKey } : {},
      );
      return reply.code(result.status).send(result.body);
    },
  });

  // ── POST /managed-systems/:id/archive ─────────────────────────────────
  app.route({
    method: 'POST',
    url: '/managed-systems/:id/archive',
    preHandler: [requireSession(sessionService), requireWorkspace(workspaceId)],
    ...(rateLimitConfig ? { config: { rateLimit: rateLimitConfig.mutation as never } } : {}),
    schema: { params: z.object({ id: z.string().uuid() }) },
    handler: async (req, reply) => {
      const sess = req.session;
      if (!sess) throw new HttpError('internal.unexpected', 'session missing after middleware');
      const idempotencyKey = optionalIdempotencyKey(req.headers as Record<string, unknown>);
      const actor: ActorContext = {
        actor_id: sess.actor_id,
        workspace_id: sess.workspace_id,
        role_level: sess.role_level,
      };
      const { id } = req.params as { id: string };
      const result = await managedSystemService.archiveManagedSystem(
        actor,
        id,
        idempotencyKey !== undefined ? { idempotencyKey } : {},
      );
      return reply.code(result.status).send(result.body);
    },
  });

  app.route({
    method: 'GET',
    url: '/managed-systems/default-diagnostics',
    preHandler: [requireSession(sessionService), requireWorkspace(workspaceId)],
    handler: async (req) => {
      const sess = req.session;
      if (!sess) throw new HttpError('internal.unexpected', 'session missing after middleware');
      return managedSystemService.getDefaultDiagnostics({
        actor_id: sess.actor_id,
        workspace_id: sess.workspace_id,
        role_level: sess.role_level,
      });
    },
  });

  app.route({
    method: 'GET',
    url: '/managed-systems/default-candidates',
    preHandler: [requireSession(sessionService), requireWorkspace(workspaceId)],
    schema: { querystring: z.object({ managed_system_id: z.string().uuid().optional() }).strict() },
    handler: async (req) => {
      const sess = req.session;
      if (!sess) throw new HttpError('internal.unexpected', 'session missing after middleware');
      const query = req.query as { managed_system_id?: string };
      return managedSystemService.getDefaultCandidates(
        {
          actor_id: sess.actor_id,
          workspace_id: sess.workspace_id,
          role_level: sess.role_level,
        },
        query.managed_system_id,
      );
    },
  });

  // ── GET /managed-systems/space-links ──────────────────────────────────
  // Navigation/default metadata (#1289 node j): readable by every signed-in user, like GET /managed-systems.
  app.route({
    method: 'GET',
    url: '/managed-systems/space-links',
    schema: { response: { 200: spaceLinksResponseSchema } },
    preHandler: [requireSession(sessionService), requireWorkspace(workspaceId)],
    handler: async (req) => {
      const sess = req.session;
      if (!sess) throw new HttpError('internal.unexpected', 'session missing after middleware');
      return managedSystemService.listSpaceLinks({
        actor_id: sess.actor_id,
        workspace_id: sess.workspace_id,
        role_level: sess.role_level,
      });
    },
  });

  // ── GET /managed-systems ──────────────────────────────────────────────
  app.route({
    method: 'GET',
    url: '/managed-systems',
    preHandler: [requireSession(sessionService), requireWorkspace(workspaceId)],
    schema: { querystring: listQuerySchema },
    handler: async (req, _reply) => {
      const sess = req.session;
      if (!sess) throw new HttpError('internal.unexpected', 'session missing after middleware');
      const actor: ActorContext = {
        actor_id: sess.actor_id,
        workspace_id: sess.workspace_id,
        role_level: sess.role_level,
      };
      const q = req.query as z.infer<typeof listQuerySchema>;
      const result = await managedSystemService.listManagedSystems(actor, {
        include_archived: q.include_archived === 'true',
        ...(q.slug !== undefined ? { slug: q.slug } : {}),
        ...(q.limit !== undefined ? { limit: q.limit } : {}),
        ...(q.offset !== undefined ? { offset: q.offset } : {}),
      });
      return result;
    },
  });
};

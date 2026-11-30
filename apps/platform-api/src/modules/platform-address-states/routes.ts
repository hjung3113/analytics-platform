import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';

import type { Db } from '../../db/client.js';
import { sendError } from '../../lib/errors.js';
import type { AddressStatePutTier } from '../../lib/rate-limit-tiers.js';
import { SESSION_COOKIE_NAME } from '../../middleware/require-session.js';
import { bearerValue } from '../api-tokens/index.js';
import type { SessionService } from '../auth/session-service.js';
import {
  createAuthenticator, createSessionGuard, installPlatformTransport, platformErrorHandler, requireCsrf,
} from '../platform-port/index.js';
import { createAddressStateService } from './service.js';

const putCommand = z.object({
  version: z.literal(1), op: z.literal('put'), href: z.string(), id: z.string().optional(),
}).strict();
const openCommand = z.object({ version: z.literal(1), op: z.literal('open'), id: z.unknown() }).strict();
const commandSchema = z.discriminatedUnion('op', [putCommand, openCommand]);

interface Options {
  sessionService: SessionService;
  workspaceId: string;
  db: Db;
  now?: (() => number) | undefined;
  putTier: AddressStatePutTier;
}

class PutLimit extends Error {}

export const platformAddressStateRoutes: FastifyPluginAsync<Options> = async (app, opts) => {
  const service = createAddressStateService(opts);
  const limitDefault = app.rateLimit().bind(app);
  const csrf = requireCsrf(opts.sessionService, limitDefault);
  const touchSession = true;
  const { preHandler: authenticate, loadedOf } = createSessionGuard(createAuthenticator(opts, limitDefault), touchSession);
  const limitPut = app.rateLimit({
    ...opts.putTier,
    keyGenerator: req => {
      const { session } = loadedOf(req);
      return `${session.workspaceId}:${session.actorId}`;
    },
    errorResponseBuilder: () => new PutLimit(),
  }).bind(app);
  installPlatformTransport(app, { notFound: false });

  app.post('/address-states/commands', {
    config: { rateLimit: false },
    // Fastify refuses an oversized body before any hook below reads the command. Charge the ordinary tier on every
    // error path; the limiter runs once per request, so a request a hook already charged is not charged again.
    errorHandler: async (error, req, reply) => {
      try {
        await limitDefault(req, reply);
      } catch (limited) {
        return platformErrorHandler(limited as Error, req, reply);
      }
      return platformErrorHandler(error, req, reply);
    },
    // The token gate is appended to this hook list and may reject before body parsing.
    onRequest: async (req, reply) => {
      if (bearerValue(req.headers.authorization) !== null || !req.cookies?.[SESSION_COOKIE_NAME]) {
        await limitDefault(req, reply);
      }
    },
    preHandler: [
      async (req, reply) => {
        const isPut = (req.body as { op?: unknown } | null | undefined)?.op === 'put';
        // Opens use the ordinary tier. For puts, the guards charge refusals and the handler charges accepted sessions.
        if (!isPut) await limitDefault(req, reply);
      },
      csrf,
      authenticate,
    ],
  }, async (req, reply) => {
    const parsed = commandSchema.safeParse(req.body);
    if (!parsed.success) {
      await limitDefault(req, reply);
      return sendError(reply, 'validation.malformed_request', 'invalid address state command');
    }

    const { session } = loadedOf(req);
    const command = parsed.data;
    if (command.op === 'open') return reply.send(await service.open(session.workspaceId, command.id));
    try {
      await limitPut(req, reply);
    } catch (error) {
      if (error instanceof PutLimit) return reply.send({ ok: false, reason: 'conflict' });
      throw error;
    }
    return reply.send(await service.put(session.workspaceId, command));
  });
};

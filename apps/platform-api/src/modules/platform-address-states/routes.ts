import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';

import type { Db } from '../../db/client.js';
import { sendError } from '../../lib/errors.js';
import type { AddressStatePutTier } from '../../lib/rate-limit-tiers.js';
import type { SessionService } from '../auth/session-service.js';
import { createAuthenticator, createSessionGuard, installPlatformTransport, requireCsrf } from '../platform-port/index.js';
import { createAddressStateService } from './service.js';

const putCommand = z.object({
  version: z.literal(1), op: z.literal('put'), href: z.string(), menuId: z.string(), id: z.string().optional(),
}).strict();
const openCommand = z.object({ version: z.literal(1), op: z.literal('open'), id: z.unknown() }).strict();
const commandSchema = z.discriminatedUnion('op', [putCommand, openCommand]);

interface Options {
  sessionService: SessionService;
  workspaceId: string;
  db: Db;
  menuSpaces?: ReadonlyMap<string, string> | undefined;
  now?: (() => number) | undefined;
  putTier: AddressStatePutTier;
}

class PutLimit extends Error {}

export const platformAddressStateRoutes: FastifyPluginAsync<Options> = async (app, opts) => {
  const service = createAddressStateService(opts);
  const csrf = requireCsrf(opts.sessionService);
  const touchSession = true;
  const { preHandler: authenticate, loadedOf } = createSessionGuard(createAuthenticator(opts), touchSession);
  const limitDefault = app.rateLimit().bind(app);
  const limitPut = app.rateLimit({ ...opts.putTier, errorResponseBuilder: () => new PutLimit() }).bind(app);
  installPlatformTransport(app, { notFound: false });

  app.post('/address-states/commands', {
    config: { rateLimit: false },
    preHandler: [
      async (req, reply) => {
        const isPut = (req.body as { op?: unknown } | null | undefined)?.op === 'put';
        // Opens and anonymous requests retain the global tier. The write bucket is applied only to authenticated puts.
        if (!isPut || await opts.putTier.keyGenerator(req) === req.ip) await limitDefault(req, reply);
      },
      csrf,
      authenticate,
    ],
  }, async (req, reply) => {
    const parsed = commandSchema.safeParse(req.body);
    if (!parsed.success) return sendError(reply, 'validation.malformed_request', 'invalid address state command');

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

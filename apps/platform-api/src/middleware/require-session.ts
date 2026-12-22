// `requireSession` — Fastify preHandler. Reads the opaque `platform_session`
// cookie, verifies the row is active (not revoked, not expired), touches
// `last_seen_at`, and populates `req.session = { session_id, actor_id,
// workspace_id }`. On any failure renders the FO ADR-0012 envelope with
// `code: 'auth.session_invalid'` (HTTP 401) — the public contract treats
// "no cookie", "revoked", and "expired" identically so the boundary doesn't
// leak whether a session ever existed.
//
// A request may name the Actor its screen belongs to (`SESSION_ACTOR_HEADER`, #4342). When that is not the Actor of the
// cookie session, the answer is the same 401. Only the server can compare the two: the browser attaches the cookie it
// holds when the request leaves. The comparison follows `loadAndTouch`, which finds the Actor and touches the session in
// one statement: asking first would add a query to every request, and the touch only records that this cookie was used,
// as it does for the other refusals after it.

import type { FastifyReply, FastifyRequest, preHandlerHookHandler } from 'fastify';
import { SESSION_ACTOR_HEADER } from '@ap/feature-shared/core';
import { sendError } from '../lib/errors.js';
import { tokenSessionOf } from '../modules/api-tokens/request-state.js';
import type { SessionService } from '../modules/auth/session-service.js';
import { markAuthGuard } from './route-auth.js';

export const SESSION_COOKIE_NAME = 'platform_session';

const ACTOR_HEADER = SESSION_ACTOR_HEADER.toLowerCase();

export function requireSession(sessionService: SessionService): preHandlerHookHandler {
  // An async preHandler that sends a reply must return it: otherwise Fastify still runs the route
  // handler, and the denial response would hide a write that already happened (#638).
  return markAuthGuard(async function requireSessionHandler(
    req: FastifyRequest,
    reply: FastifyReply,
  ): Promise<FastifyReply | undefined> {
    // The token gate has already set `req.session` for an authenticated Bearer call (and refused every route that
    // has not opted in); the cookie is not read then.
    if (tokenSessionOf(req)) return undefined;
    const cookie = req.cookies?.[SESSION_COOKIE_NAME];
    if (!cookie) {
      return sendError(reply, 'auth.session_invalid', 'session cookie missing');
    }
    const loaded = await sessionService.loadAndTouch(cookie);
    if (!loaded) {
      return sendError(reply, 'auth.session_invalid', 'session not active');
    }
    const requestedActor = req.headers[ACTOR_HEADER];
    if (requestedActor !== undefined && requestedActor !== loaded.session.actorId) {
      return sendError(reply, 'auth.session_invalid', 'session belongs to another actor');
    }
    req.session = {
      session_id: loaded.session.id,
      actor_id: loaded.session.actorId,
      workspace_id: loaded.session.workspaceId,
      role_level: loaded.session.roleLevel,
    };
  });
}

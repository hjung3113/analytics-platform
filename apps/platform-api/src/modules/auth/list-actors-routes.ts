// GET /actors?workspace=current — workspace actor list.
//
// Filed during Slice 3 #21 era: the Triage OwnerPicker FE
// (`useWorkspaceActors`) shipped against this URL without a matching BE
// route, so the assignee picker was silently empty. This handler closes the
// gap. The pre-existing AGENTS.md / apps/platform-api/docs/02-domain-module-
// boundaries.md keep actor reads under `core` ownership, but auth/ already
// owns the actor identity surface (`/me`, `/auth/mock-login`) and the
// base list is a small workspace read — colocating it here keeps
// the actor-read concept in one module.
//
// Contract:
//   - Auth: any session (intra-workspace read, low sensitivity).
//   - Workspace: resolved from session; `workspace` query param is a pinned
//     sentinel and must equal `current`. Other values → 422 validation.failed.
//   - Optional actorType=internal_member|system restricts the workspace list.
//   - Optional taskAssigneeManagedSystemId restricts the list to Task assignees
//     and requires conversion permission on the target. A server without the
//     Task product refuses it with 422 validation.failed.
//   - Response: { actors: Array<{ id, display_name, email, role_level, actor_type }> }
//     ordered by display_name ASC, id ASC for stable iteration.

import type { ActorListItem, RoleLevel } from '@ap/feature-shared';
import { ACTOR_TYPE_VALUES } from '@ap/feature-shared/enums';
import { and, eq, inArray } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';

import type { DbHandle } from '../../db/client.js';
import { actors, teams } from '../../db/schema/core.js';
import { HttpError } from '../../lib/errors.js';
import { requireSession } from '../../middleware/require-session.js';
import { requireWorkspace } from '../../middleware/require-workspace.js';
import type { SessionService } from './session-service.js';

// Pinned sentinel. Future iterations may resolve other workspace tokens, but
// today the only legal value is `current` (== caller's session workspace).
const listActorsQuerySchema = z.object({
  workspace: z.literal('current'),
  actorType: z.enum(ACTOR_TYPE_VALUES).optional(),
  taskAssigneeManagedSystemId: z.string().uuid().optional(),
});

// GET /actors/resolve — bulk id→display-name lookup for owner chips (issue #87).
// Comma-separated id lists; each id must be a UUID. Empty/absent → [].
// Workspace-scoped: ids outside the caller's workspace are silently dropped
// (no cross-workspace identity leak). Any session may read (low sensitivity,
// matching /actors).
const csvUuid = z
  .string()
  .optional()
  .transform((raw) => (raw && raw.length > 0 ? raw.split(',').map((s) => s.trim()) : []))
  .pipe(z.array(z.string().uuid()).max(200));

const resolveQuerySchema = z.object({
  actor_ids: csvUuid,
  team_ids: csvUuid,
});

/** Keeps of `readActors` those who may hold a Task of the Managed System, for a requester who may assign there. */
export type TaskAssigneesReader = (
  requester: { actor_id: string; workspace_id: string; role_level: RoleLevel },
  managedSystemId: string,
  readActors: () => Promise<ActorListItem[]>,
) => Promise<ActorListItem[]>;

export interface ListActorsRoutesOptions {
  db: DbHandle['db'];
  sessionService: SessionService;
  workspaceId: string;
  /** Absent = a request with `taskAssigneeManagedSystemId` is refused, never answered with the unfiltered list. */
  readTaskAssignees?: TaskAssigneesReader;
}

export const listActorsRoutes: FastifyPluginAsync<ListActorsRoutesOptions> = async (app, opts) => {
  const { db, sessionService, workspaceId } = opts;

  app.route({
    method: 'GET',
    url: '/actors',
    preHandler: [requireSession(sessionService), requireWorkspace(workspaceId)],
    schema: { querystring: listActorsQuerySchema },
    handler: async (req, reply) => {
      const sess = req.session;
      if (!sess) throw new HttpError('internal.unexpected', 'session missing after middleware');

      const query = req.query as z.infer<typeof listActorsQuerySchema>;
      const actorWorkspaceId = sess.workspace_id;
      async function readActors(): Promise<ActorListItem[]> {
        const rows = await db
          .select({
            id: actors.id,
            displayName: actors.displayName,
            email: actors.email,
            roleLevel: actors.roleLevel,
            actorType: actors.actorType,
          })
          .from(actors)
          .where(and(eq(actors.workspaceId, actorWorkspaceId), query.actorType ? eq(actors.actorType, query.actorType) : undefined))
          .orderBy(actors.displayName, actors.id);

        return rows.map((row) => ({
          id: row.id,
          display_name: row.displayName,
          email: row.email,
          role_level: row.roleLevel,
          actor_type: row.actorType,
        }));
      }

      if (query.taskAssigneeManagedSystemId === undefined) {
        return { actors: await readActors() };
      }
      if (!opts.readTaskAssignees) {
        throw new HttpError('validation.failed', 'taskAssigneeManagedSystemId is not supported by this server');
      }
      reply.header('cache-control', 'no-store');
      return {
        actors: await opts.readTaskAssignees(sess, query.taskAssigneeManagedSystemId, readActors),
      };
    },
  });

  app.route({
    method: 'GET',
    url: '/actors/resolve',
    preHandler: [requireSession(sessionService), requireWorkspace(workspaceId)],
    schema: { querystring: resolveQuerySchema },
    handler: async (req) => {
      const sess = req.session;
      if (!sess) throw new HttpError('internal.unexpected', 'session missing after middleware');
      const q = req.query as z.infer<typeof resolveQuerySchema>;

      const actorRows =
        q.actor_ids.length > 0
          ? await db
              .select({ id: actors.id, displayName: actors.displayName, email: actors.email })
              .from(actors)
              .where(
                and(eq(actors.workspaceId, sess.workspace_id), inArray(actors.id, q.actor_ids)),
              )
          : [];

      const teamRows =
        q.team_ids.length > 0
          ? await db
              .select({ id: teams.id, name: teams.name })
              .from(teams)
              .where(and(eq(teams.workspaceId, sess.workspace_id), inArray(teams.id, q.team_ids)))
          : [];

      return {
        actors: actorRows.map((r) => ({
          id: r.id,
          display_name: r.displayName,
          email: r.email,
        })),
        teams: teamRows.map((r) => ({ id: r.id, name: r.name })),
      };
    },
  });
};

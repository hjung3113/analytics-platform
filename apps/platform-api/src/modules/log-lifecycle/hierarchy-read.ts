import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { createSealedCursor, SEALED_CURSOR_TTL_MS } from '../../lib/cursor/sealed-cursor.js';
import type { PlatformActor } from '../platform-port/permissions.js';
import type { EndpointResult } from '../menu-dispatch/handler-results.js';
import type { LogLifecycleDeps } from './deps.js';
import type { HierarchyQuery } from './domain/hierarchy-params.js';
import { viewerOf } from '../log-knowledge/index.js';
import { hierarchyNodes, type HierarchyNode } from './repositories/hierarchy-read.js';
import { escapeLikePattern } from '../../lib/sql-like.js';

const hierarchyCursorSchema = z.object({ after: z.string(), expires: z.number() }).strict();
type DeletedPath = { failure: 'deleted' };
type HierarchyData = { nodes: HierarchyNode[]; nextCursor?: string } | HierarchyNode[] | DeletedPath;
type HierarchyReply = EndpointResult<HierarchyData, 'ok'> | EndpointResult<null, 'error'>;

/** Opaque authenticated keyset cursor, scoped to this server instance, session actor, workspace and operation. */
export function hierarchyReader(deps: LogLifecycleDeps) {
  const cursors = createSealedCursor(hierarchyCursorSchema);
  return async (actor: PlatformActor, q: HierarchyQuery): Promise<HierarchyReply> => {
    const deleted = (): EndpointResult<DeletedPath, 'ok'> => ({ outcome: 'ok', data: { failure: 'deleted' } });
    if (q.op === 'ancestors') {
      const parts = q.nodeId.split('/');
      const ids = Array.from({ length: parts.length / 2 }, (_, i) => parts.slice(0, (i + 1) * 2).join('/'));
      const nodes = await hierarchyNodes(deps.db, viewerOf(actor), sql`n.id in (${sql.join(ids.map(id => sql`${id}`), sql`, `)})`, ids.length);
      if (!nodes.some(n => n.id === q.nodeId) || nodes.length !== ids.length) return deleted();
      return { outcome: 'ok', data: nodes.filter(n => n.id !== q.nodeId) };
    }
    const binding = Buffer.from(JSON.stringify([actor.workspace_id, actor.actor_id, q.op, q.op === 'children' ? q.parentId : q.query, q.limit]));
    let after = '';
    if (q.cursor !== undefined) {
      const decoded = cursors.decode(binding, q.cursor);
      if (!decoded) return { outcome: 'error', data: null, message: 'cursor_invalid' };
      after = decoded.after;
    }
    if (q.op === 'children' && q.parentId !== null) {
      const parents = await hierarchyNodes(deps.db, viewerOf(actor), sql`n.id = ${q.parentId}`, 1);
      if (!parents.length) return deleted();
    }
    const filter = q.op === 'children'
      ? q.parentId === null ? sql`n.parent_id is null` : sql`n.parent_id = ${q.parentId}`
      : sql`n.label ilike ${`%${escapeLikePattern(q.query)}%`}`;
    const rows = await hierarchyNodes(deps.db, viewerOf(actor), sql`(${filter}) and n.id collate "C" > ${after}`, q.limit + 1);
    const nodes = rows.slice(0, q.limit);
    let nextCursor: string | undefined;
    if (rows.length > q.limit) {
      nextCursor = cursors.encode(binding, { after: nodes.at(-1)?.id ?? '', expires: Date.now() + SEALED_CURSOR_TTL_MS });
    }
    return { outcome: 'ok', data: { nodes, ...(nextCursor ? { nextCursor } : {}) } };
  };
}

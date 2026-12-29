import { and, inArray, sql } from 'drizzle-orm';
import type { Db } from '../../db/client.js';
import { permissionGrants } from '../../db/schema/permission.js';
import type { ScopeResolver } from '../menu-dispatch/index.js';
import { type CapabilityRegistry, PLATFORM_CAPABILITY_REGISTRY } from './capability-registry.js';
import { activeGrantPredicate } from './grant-predicates.js';
import type { ScopeCatalog } from './scope-catalog.js';
import { grantedRoomsBySite, readActiveSiteScopeGrants, type SiteScopeGrantRow } from './site-scope-grants.js';

export { grantedRoomsBySite, readActiveSiteScopeGrants, type SiteScopeGrantRow };

/** One uncached read per call (the API-token `scope.read` rule is judged before any resolver, `resolveRequestScopes`); DB failures propagate to the dispatch boundary's forbidden outcome. */
export function createGrantTableScopeResolver({
  db, catalog, capabilities = PLATFORM_CAPABILITY_REGISTRY,
}: { db: Db; catalog: ScopeCatalog; capabilities?: CapabilityRegistry | undefined }): ScopeResolver {
  return {
    async resolve(actor, signal) {
      signal?.throwIfAborted();
      const rows = await readActiveSiteScopeGrants(db, actor.workspace_id, [actor.actor_id], capabilities);
      signal?.throwIfAborted();
      return [...grantedRoomsBySite(catalog, rows)].flatMap(([site, rooms]) => rooms.length ? [{ site, rooms }] : []);
    },
  };
}

/** Deployment-wide count only: stale grants are not fatal and never disclose recipients or names. */
export async function countOutOfCatalogScopeGrants(db: Db, catalog: ScopeCatalog): Promise<number> {
  const rows = await db.select({ kind: permissionGrants.scopeKind, site: permissionGrants.scopeSite, room: permissionGrants.scopeRoom })
    .from(permissionGrants).where(and(
      inArray(permissionGrants.scopeKind, ['site', 'site_room']),
      activeGrantPredicate(sql`now()`),
    ));
  return rows.filter(row => row.site === null || !catalog.hasSite(row.site) ||
    (row.kind === 'site_room' && (row.room === null || !catalog.hasRoom(row.site, row.room)))).length;
}

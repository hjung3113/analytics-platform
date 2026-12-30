import type { CapabilityName } from '@ap/feature-shared/core';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { permissionGrants } from '../../db/schema/permission.js';
import type { Tx } from '../../db/tx.js';
import type { CapabilityRegistry } from './capability-registry.js';
import { isGrantEligibleForAuthorization } from './department-rule-policy.js';
import { activeGrantPredicate } from './grant-predicates.js';
import type { ScopeCatalog } from './scope-catalog.js';

export interface SiteScopeGrantRow {
  actorId: string;
  kind: string;
  site: string | null;
  room: string | null;
}

/** The given actors' eligible and active site/room grants for one capability in one read. */
export async function readActiveSiteScopeGrants(
  db: Tx,
  workspaceId: string,
  actorIds: readonly string[],
  capabilities: CapabilityRegistry,
  capability: CapabilityName = 'scope.read',
  at?: Date,
): Promise<SiteScopeGrantRow[]> {
  if (actorIds.length === 0) return [];
  const rows = await db
    .select({
      actorId: permissionGrants.actorId,
      kind: permissionGrants.scopeKind,
      site: permissionGrants.scopeSite,
      room: permissionGrants.scopeRoom,
      departmentRuleId: permissionGrants.departmentRuleId,
    })
    .from(permissionGrants)
    .where(
      and(
        eq(permissionGrants.workspaceId, workspaceId),
        inArray(permissionGrants.actorId, [...actorIds]),
        eq(permissionGrants.capability, capability),
        inArray(permissionGrants.scopeKind, ['site', 'site_room']),
        activeGrantPredicate(at ?? sql`now()`),
      ),
    );
  return rows.filter((row) => isGrantEligibleForAuthorization(row, capability, capabilities));
}

/**
 * The one room-decision rule (ADR-0154): a `site` grant opens every catalog room of the site, a `site_room` grant
 * its one room; values outside the catalog are dropped. Returns, per catalog site, its granted rooms in catalog order.
 */
export function grantedRoomsBySite(
  catalog: ScopeCatalog,
  rows: readonly Omit<SiteScopeGrantRow, 'actorId'>[],
): Map<string, string[]> {
  const granted = new Map<string, Set<string>>();
  for (const row of rows) {
    if (row.site === null || !catalog.hasSite(row.site)) continue;
    const rooms =
      row.kind === 'site'
        ? catalog.roomsOf(row.site)
        : row.kind === 'site_room' && row.room !== null && catalog.hasRoom(row.site, row.room)
          ? [row.room]
          : [];
    const selected = granted.get(row.site) ?? new Set<string>();
    for (const room of rooms) selected.add(room);
    granted.set(row.site, selected);
  }
  return new Map(
    catalog.sites.map(({ site, rooms }) => {
      const selected = granted.get(site);
      return [site, rooms.filter((room) => selected?.has(room))];
    }),
  );
}

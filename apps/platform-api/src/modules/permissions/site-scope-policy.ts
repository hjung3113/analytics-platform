import type { CapabilityName, PermissionScopeCatalogCandidate } from '@ap/feature-shared/core';
import { and, eq, or } from 'drizzle-orm';
import { permissionGrants } from '../../db/schema/permission.js';
import type { Tx } from '../../db/tx.js';
import { HttpError } from '../../lib/errors.js';
import { type CapabilityRegistry, PLATFORM_CAPABILITY_REGISTRY } from './capability-registry.js';
import { isGrantEligibleForAuthorization } from './department-rule-policy.js';
import { activeGrantPredicate } from './grant-predicates.js';
import type { ScopeCatalog } from './scope-catalog.js';

export interface GrantScope {
  kind: string;
  site: string | null;
  room: string | null;
  space?: string | null;
}
export const managedScope: GrantScope = { kind: 'managed_system', site: null, room: null };

function invalid(field: string, message: string): never {
  throw new HttpError('validation.failed', message, { fields: [{ path: [field], code: 'custom' }] });
}

export function validateSiteScope(
  capability: CapabilityName, scope: GrantScope, managedSystemId: string | null,
  objectType: string | null, objectId: string | null,
  catalog: ScopeCatalog | undefined, prefix: string,
  capabilities: CapabilityRegistry = PLATFORM_CAPABILITY_REGISTRY,
): void {
  const isSiteRoom = capabilities.meta(capability).grantScope === 'site_room';
  if (scope.kind === 'managed_system') {
    if (isSiteRoom) invalid(`${prefix}scope_kind`, `${capability} requires site or site_room`);
    if (scope.site !== null) invalid(`${prefix}scope_site`, 'managed_system cannot carry a site');
    if (scope.room !== null) invalid(`${prefix}scope_room`, 'managed_system cannot carry a room');
    return;
  }
  if (!isSiteRoom || !['site', 'site_room'].includes(scope.kind))
    invalid(`${prefix}scope_kind`, 'only site_room capabilities support site or site_room');
  if (!catalog) invalid(`${prefix}scope_kind`, 'scope catalog is not configured');
  if (managedSystemId !== null) invalid(`${prefix}managed_system_id`, 'site scope cannot carry a Managed System');
  if (objectType !== null || objectId !== null) invalid(`${prefix}object_type`, 'site scope cannot carry object authorization');
  if (!scope.site || !catalog.hasSite(scope.site)) invalid(`${prefix}scope_site`, 'site is not in the scope catalog');
  if (scope.kind === 'site' && scope.room !== null) invalid(`${prefix}scope_room`, 'site scope cannot carry a room');
  if (scope.kind === 'site_room' && (!scope.room || !catalog.hasRoom(scope.site, scope.room)))
    invalid(`${prefix}scope_room`, 'room is not in the scope catalog');
}

export function assertScopeNarrowing(requested: GrantScope, granted: GrantScope): void {
  if (requested.kind === 'managed_system' && granted.kind === 'managed_system') return;
  if (requested.site !== granted.site ||
    !(requested.kind === granted.kind || (requested.kind === 'site' && granted.kind === 'site_room')) ||
    (requested.kind === 'site_room' && requested.room !== granted.room))
    invalid('granted_scope_kind', 'approval cannot move or widen requested scope');
}

export function scopeFields(scope: GrantScope) {
  return scope.kind === 'managed_system' ? {} : {
    scope_kind: scope.kind as 'site' | 'site_room', scope_site: scope.site, scope_room: scope.room,
  };
}
export function grantScopeFields(scope: GrantScope) {
  return scope.kind === 'space'
    ? { scope_kind: 'space' as const, scope_space: scope.space }
    : scopeFields(scope);
}
export function requestedScopeFields(scope: GrantScope) {
  return scope.kind === 'managed_system' ? {} : {
    requested_scope_kind: scope.kind as 'site' | 'site_room', requested_scope_site: scope.site, requested_scope_room: scope.room,
  };
}
export function grantedScopeFields(scope: GrantScope) {
  return scope.kind === 'managed_system' ? {} : {
    granted_scope_kind: scope.kind as 'site' | 'site_room', granted_scope_site: scope.site, granted_scope_room: scope.room,
  };
}
export function requestScope(row: { requestedScopeKind: string; requestedScopeSite: string | null; requestedScopeRoom: string | null }): GrantScope {
  return { kind: row.requestedScopeKind, site: row.requestedScopeSite, room: row.requestedScopeRoom };
}
export function grantScope(row: { scopeKind: string; scopeSite: string | null; scopeRoom: string | null; scopeSpace?: string | null }): GrantScope {
  return { kind: row.scopeKind, site: row.scopeSite, room: row.scopeRoom, space: row.scopeSpace ?? null };
}
export function inScopeCatalog(scope: GrantScope, catalog?: ScopeCatalog): boolean {
  return scope.kind === 'managed_system' || Boolean(scope.site && catalog?.hasSite(scope.site) &&
    (scope.kind === 'site' || (scope.kind === 'site_room' && scope.room && catalog.hasRoom(scope.site, scope.room))));
}

/** Recipient/workspace isolation is shared by coverage checks and candidate annotations. */
export async function activeSiteGrants(
  tx: Tx,
  workspaceId: string,
  actorId: string,
  capabilities: CapabilityRegistry,
  capability: CapabilityName = 'scope.read',
) {
  const rows = await tx.select().from(permissionGrants).where(and(
    eq(permissionGrants.workspaceId, workspaceId), eq(permissionGrants.actorId, actorId),
    eq(permissionGrants.capability, capability),
    or(eq(permissionGrants.scopeKind, 'site'), eq(permissionGrants.scopeKind, 'site_room')),
    activeGrantPredicate(new Date()),
  ));
  return rows.filter((row) => isGrantEligibleForAuthorization(row, row.capability, capabilities));
}
export async function findCoveringSiteGrant(
  tx: Tx,
  workspaceId: string,
  actorId: string,
  scope: GrantScope,
  capabilities: CapabilityRegistry,
  capability: CapabilityName = 'scope.read',
) {
  const rows = await activeSiteGrants(tx, workspaceId, actorId, capabilities, capability);
  return rows.find(row => row.scopeSite === scope.site && (row.scopeKind === 'site' ||
    (scope.kind === 'site_room' && row.scopeKind === 'site_room' && row.scopeRoom === scope.room)));
}
export async function scopeCatalogCandidates(
  tx: Tx,
  workspaceId: string,
  actorId: string,
  capabilities: CapabilityRegistry,
  catalog?: ScopeCatalog,
  capability: CapabilityName = 'scope.read',
): Promise<PermissionScopeCatalogCandidate[]> {
  if (!catalog) return [];
  const grants = await activeSiteGrants(tx, workspaceId, actorId, capabilities, capability);
  return catalog.sites.map(entry => {
    const siteGranted = grants.some(row => row.scopeKind === 'site' && row.scopeSite === entry.site);
    return { site: entry.site, label: entry.label, siteGranted, rooms: entry.rooms.map(room => ({
      room, granted: siteGranted || grants.some(row => row.scopeKind === 'site_room' && row.scopeSite === entry.site && row.scopeRoom === room),
    })) };
  });
}

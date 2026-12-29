import type { PermissionGrantOptions } from '@ap/feature-shared';

import { judgeSelfTargetedPermissionAction } from './self-targeted-permission-policy';

/**
 * The prefilled direct-grant target a blocked place links to (#3764 owner decision: «운영 콘솔에서 직접 부여»). The recipient is always
 * the reader: the link exists only for an admin who may grant the target to themself, and the form keeps the self-approval envelope
 * and the `self_grant` audit of any self grant.
 */
export type GrantTarget = {
  capability: string;
  managedSystemId: string | null;
  scope: { kind: 'site' | 'site_room'; site: string; room: string } | null;
};

/** The grants page keys that carry a target; each is validated on its own by the search schema. */
export type GrantTargetSearch = { grantCapability?: string | undefined; grantSystem?: string | undefined; grantSite?: string | undefined; grantRoom?: string | undefined };

export const GRANT_TARGET_KEYS = ['grantCapability', 'grantSystem', 'grantSite', 'grantRoom'] as const;

/**
 * The target the keys name, `null` when none is present, or `invalid` when they do not combine into one target: a key without
 * `grantCapability`, a room without its site, a site or room on any capability but `scope.read`, `scope.read` without a site, or a
 * site together with a Managed System. A raw key that the schema refused counts as present, so a bad value never reads as no target.
 */
export function grantTargetOf(search: GrantTargetSearch, rawKeys: readonly string[] = []): GrantTarget | 'invalid' | null {
  const present = GRANT_TARGET_KEYS.some(key => search[key] !== undefined || rawKeys.includes(key));
  if (!present) return null;
  if (GRANT_TARGET_KEYS.some(key => rawKeys.includes(key) && search[key] === undefined)) return 'invalid';
  const { grantCapability: capability, grantSystem, grantSite: site, grantRoom: room } = search;
  if (capability === undefined) return 'invalid';
  const scoped = site !== undefined || room !== undefined;
  if (capability === 'scope.read') {
    if (site === undefined || grantSystem !== undefined) return 'invalid';
    return { capability, managedSystemId: null, scope: room === undefined ? { kind: 'site', site, room: '' } : { kind: 'site_room', site, room } };
  }
  if (scoped) return 'invalid';
  return { capability, managedSystemId: grantSystem ?? null, scope: null };
}

/**
 * Why the console cannot open the prefilled form for a target, or `null` when it can (the server's grant options decide). A candidate whose
 * preflight is not `available` (an open request to review, a deny to lift) is refused too: the form would only explain why it cannot submit.
 */
export function grantTargetRefusal(target: GrantTarget, options: PermissionGrantOptions): 'self_forbidden' | 'not_candidate' | null {
  const decision = judgeSelfTargetedPermissionAction(
    { kind: 'known', isSelf: true },
    {
      currentPolicy: {
        status: 'success',
        fetchStatus: 'idle',
        isInvalidated: false,
        data: options.self_policy,
      },
    },
  );
  if (decision.verdict !== 'allowed') return 'self_forbidden';
  const scope = target.scope;
  const candidate = scope !== null
    ? options.candidates.find(item => item.capability === target.capability && item.scope_kinds?.includes(scope.kind) && item.preflight.state === 'available')
    : options.candidates.find(item => item.capability === target.capability && item.scope_kinds === undefined && item.managed_system_id === target.managedSystemId && item.preflight.state === 'available');
  return candidate === undefined ? 'not_candidate' : null;
}

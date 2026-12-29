import type { FindingOwnerCandidates, ResponsibilityDefaultFailure } from '@ap/feature-shared';
import type { Tx } from '../../db/tx.js';
import { HttpError } from '../../lib/errors.js';
import { listWorkspaceInternalMembers, lockWorkspaceActor, type WorkspaceActor } from '../auth/index.js';
import { findResponsibilityTeam } from '../core/responsibility-read-projections.js';
import {
  type LockedManagedSystem,
  recordResponsibilityDefaultFailure,
} from '../managed-systems/index.js';
import type { CheckService } from '../permissions/check-service.js';
import { checkFindingManage } from './authorization.js';
import {
  hasConflictingFindingOwners,
  hasFindingOwnerEdit,
  isFindingOwnerActorType,
  judgeFindingOwnerTeam,
  type FindingOwnerInput,
} from './domain/owner.js';

type Category = ResponsibilityDefaultFailure['category'];

export async function validateOwner(
  tx: Tx,
  deps: { checkService: CheckService },
  workspaceId: string,
  ms: Pick<LockedManagedSystem, 'id'>,
  actorId: string | null,
  teamId: string | null,
): Promise<Category | null> {
  if (hasConflictingFindingOwners(actorId, teamId)) return 'invalid_pair';
  if (teamId) {
    const team = await findResponsibilityTeam(tx, workspaceId, teamId);
    return judgeFindingOwnerTeam(team);
  }
  if (!actorId) return null;
  const candidate = await lockWorkspaceActor(tx, { workspaceId, actorId });
  if (!candidate) return 'foreign_workspace';
  return (await canHoldFindingOwnership(deps.checkService, workspaceId, ms.id, candidate, { tx }))
    ? null
    : 'ineligible_actor';
}

async function canHoldFindingOwnership(
  checkService: Pick<CheckService, 'checkCapability'>,
  workspaceId: string,
  managedSystemId: string,
  candidate: WorkspaceActor,
  options?: Parameters<CheckService['checkCapability']>[3],
): Promise<boolean> {
  if (!isFindingOwnerActorType(candidate.actor_type)) return false;
  const decision = await checkFindingManage(
    checkService,
    {
      actor_id: candidate.id,
      workspace_id: workspaceId,
      role_level: candidate.role_level,
    },
    managedSystemId,
    { requireElevatedRole: false },
    options,
  );
  return decision.allow;
}

export async function listEligibleFindingOwnerActors(
  tx: Tx,
  checkService: CheckService,
  workspaceId: string,
  managedSystemId: string,
): Promise<FindingOwnerCandidates['actors']> {
  const members = await listWorkspaceInternalMembers(tx, workspaceId);
  const snapshot = await checkService.loadCapabilitySnapshot(
    members.map((member) => ({
      actor_id: member.id,
      workspace_id: workspaceId,
      role_level: member.role_level,
    })),
    ['finding.manage'],
    { tx },
  );
  const batchedCheck: Pick<CheckService, 'checkCapability'> = {
    async checkCapability(actor, capability) {
      return snapshot.decision(actor, capability, { managedSystemId });
    },
  };
  const decisions = await Promise.all(
    members.map((member) => canHoldFindingOwnership(batchedCheck, workspaceId, managedSystemId, {
      ...member,
      actor_type: 'internal_member',
    })),
  );
  return members
    .filter((_, index) => decisions[index])
    .sort((a, b) => a.display_name.localeCompare(b.display_name) || a.id.localeCompare(b.id))
    .map(({ id, display_name }) => ({ id, display_name }));
}

export async function resolveOwner(
  tx: Tx,
  deps: { checkService: CheckService },
  workspaceId: string,
  ms: LockedManagedSystem,
  areaTeamId: string | null,
  input: FindingOwnerInput,
) {
  if (hasFindingOwnerEdit(input)) {
    const actorId = input.owner_actor_id ?? null;
    const teamId = input.owner_team_id ?? null;
    const failure = await validateOwner(tx, deps, workspaceId, ms, actorId, teamId);
    if (failure)
      throw new HttpError('validation.failed', 'invalid owner', {
        fields: [{ path: [teamId ? 'owner_team_id' : 'owner_actor_id'], code: failure }],
      });
    return {
      owner_actor_id: actorId,
      owner_team_id: teamId,
      default_resolved: false,
      source_rule: 'explicit' as const,
      managed_system_id: ms.id,
    };
  }
  const missingFailures: ResponsibilityDefaultFailure[] = [];
  for (const candidate of [
    {
      rule: 'managed_system_owner' as const,
      actorId: ms.default_owner_actor_id,
      teamId: ms.default_owner_team_id,
    },
    { rule: 'analytics_area_owner' as const, actorId: null, teamId: areaTeamId },
  ]) {
    const failure =
      !candidate.actorId && !candidate.teamId
        ? 'missing'
        : await validateOwner(tx, deps, workspaceId, ms, candidate.actorId, candidate.teamId);
    if (!failure)
      return {
        owner_actor_id: candidate.actorId,
        owner_team_id: candidate.teamId,
        default_resolved: true,
        source_rule: candidate.rule,
        managed_system_id: ms.id,
      };
    const diagnostic: ResponsibilityDefaultFailure = {
      workspace_id: workspaceId,
      managed_system_id: ms.id,
      workflow: 'finding',
      responsibility: 'owner',
      rule: candidate.rule,
      category: failure,
    };
    if (failure === 'missing') missingFailures.push(diagnostic);
    else await recordResponsibilityDefaultFailure(tx, diagnostic);
  }
  for (const diagnostic of missingFailures)
    await recordResponsibilityDefaultFailure(tx, diagnostic);
  return {
    owner_actor_id: null,
    owner_team_id: null,
    default_resolved: false,
    source_rule: 'workspace_fallback_queue' as const,
    managed_system_id: ms.id,
  };
}

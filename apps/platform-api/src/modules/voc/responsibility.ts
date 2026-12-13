import type { ResponsibilityDefaultFailure } from '@ap/feature-shared';
import type { Tx } from '../../db/tx.js';
import { HttpError } from '../../lib/errors.js';
import { findWorkspaceActor, lockWorkspaceActor } from '../auth/index.js';
import { findResponsibilityTeam } from '../core/responsibility-read-projections.js';
import {
  type LockedManagedSystem,
  recordResponsibilityDefaultFailure,
} from '../managed-systems/index.js';
import type { CheckService } from '../permissions/check-service.js';
import { hasConflictingOwners, isEligibleOwnerActorType, judgeOwnerTeam } from './domain/owner.js';

type Category = ResponsibilityDefaultFailure['category'];
type Input = {
  owner_user_id?: string | null | undefined;
  owner_team_id?: string | null | undefined;
};

export async function validateOwner(
  tx: Tx,
  deps: { checkService: CheckService },
  workspaceId: string,
  ms: Pick<LockedManagedSystem, 'id'>,
  actorId: string | null,
  teamId: string | null,
  { lock = true }: { lock?: boolean } = {},
): Promise<Category | null> {
  if (hasConflictingOwners(actorId || null, teamId || null)) return 'invalid_pair';
  if (teamId) {
    const team = await findResponsibilityTeam(tx, workspaceId, teamId);
    return judgeOwnerTeam(team);
  }
  if (!actorId) return null;
  // Commands lock the Actor row to serialise owner assignment against concurrent Actor
  // changes; the advisory owner-candidates read passes `lock: false` and takes no row lock.
  const candidate = lock
    ? await lockWorkspaceActor(tx, { workspaceId, actorId })
    : await findWorkspaceActor(tx, { workspaceId, actorId });
  if (!candidate) return 'foreign_workspace';
  if (!isEligibleOwnerActorType(candidate.actor_type)) return 'ineligible_actor';
  const candidateActor = {
    actor_id: candidate.id,
    workspace_id: workspaceId,
    role_level: candidate.role_level,
  };
  for (const capability of ['voc.triage', 'voc.read'] as const) {
    const decision = await deps.checkService.checkCapability(
      candidateActor,
      capability,
      { workspace_id: workspaceId, managed_system_id: ms.id },
      { tx },
    );
    if (!decision.allow) return 'ineligible_actor';
  }
  return null;
}

export async function resolveOwner(
  tx: Tx,
  deps: { checkService: CheckService },
  workspaceId: string,
  ms: LockedManagedSystem,
  areaTeamId: string | null,
  input: Input,
) {
  const explicit = input.owner_user_id !== undefined || input.owner_team_id !== undefined;
  if (explicit) {
    const actorId = input.owner_user_id ?? null;
    const teamId = input.owner_team_id ?? null;
    const failure = await validateOwner(tx, deps, workspaceId, ms, actorId, teamId);
    if (failure)
      throw new HttpError('validation.failed', 'invalid owner', {
        fields: [{ path: [teamId ? 'owner_team_id' : 'owner_user_id'], code: failure }],
      });
    return {
      owner_user_id: actorId,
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
        owner_user_id: candidate.actorId,
        owner_team_id: candidate.teamId,
        default_resolved: true,
        source_rule: candidate.rule,
        managed_system_id: ms.id,
      };
    const diagnostic: ResponsibilityDefaultFailure = {
      workspace_id: workspaceId,
      managed_system_id: ms.id,
      workflow: 'voc',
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
    owner_user_id: null,
    owner_team_id: null,
    default_resolved: false,
    source_rule: 'workspace_fallback_queue' as const,
    managed_system_id: ms.id,
  };
}

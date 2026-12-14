import type { ActorType } from '@ap/feature-shared/enums';

type FindingOwner = {
  owner_actor_id: string | null;
  owner_team_id: string | null;
};

export type FindingOwnerInput = {
  owner_actor_id?: string | null | undefined;
  owner_team_id?: string | null | undefined;
};

export function decideFindingOwnerPatch(current: FindingOwner, patch: FindingOwnerInput) {
  if (!hasFindingOwnerEdit(patch)) return null;

  const actorId = patch.owner_actor_id === undefined ? current.owner_actor_id : patch.owner_actor_id;
  const teamId = patch.owner_team_id === undefined ? current.owner_team_id : patch.owner_team_id;
  return {
    actorId,
    teamId,
    changed: actorId !== current.owner_actor_id || teamId !== current.owner_team_id,
  };
}

export function hasFindingOwnerEdit(input: FindingOwnerInput): boolean {
  return input.owner_actor_id !== undefined || input.owner_team_id !== undefined;
}

export function hasConflictingFindingOwners(actorId: string | null, teamId: string | null): boolean {
  return Boolean(actorId && teamId);
}

export function judgeFindingOwnerTeam(
  team: { archived_at: Date | null } | null,
): 'foreign_workspace' | 'archived_team' | null {
  if (!team) return 'foreign_workspace';
  return team.archived_at ? 'archived_team' : null;
}

export function isFindingOwnerActorType(actorType: ActorType): boolean {
  return actorType === 'internal_member';
}

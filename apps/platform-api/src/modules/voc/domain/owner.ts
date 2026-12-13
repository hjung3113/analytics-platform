type OwnerPair = {
  ownerUserId: string | null;
  ownerTeamId: string | null;
};

type OwnerInput = {
  owner_user_id?: string | null | undefined;
  owner_team_id?: string | null | undefined;
};

export function hasConflictingOwners(
  actorId: string | null | undefined,
  teamId: string | null | undefined,
): boolean {
  return actorId != null && teamId != null;
}

export function requestedOwners(current: OwnerPair, input: OwnerInput): OwnerPair {
  return {
    ownerUserId: input.owner_user_id === undefined ? current.ownerUserId : input.owner_user_id,
    ownerTeamId: input.owner_team_id === undefined ? current.ownerTeamId : input.owner_team_id,
  };
}

export function judgeOwnerTeam(team: { archived_at: Date | null } | null) {
  if (!team) return 'foreign_workspace';
  return team.archived_at ? 'archived_team' : null;
}

export function isEligibleOwnerActorType(actorType: string): boolean {
  return actorType === 'internal_member';
}

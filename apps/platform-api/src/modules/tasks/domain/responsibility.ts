type ResponsibilityTarget =
  | { kind: 'actor'; actorId: string }
  | { kind: 'team'; teamId: string }
  | { kind: 'invalid_pair' }
  | { kind: 'missing' };

export function selectTaskResponsibilityTarget(
  actorId: string | null,
  teamId: string | null,
): ResponsibilityTarget {
  if (actorId && teamId) return { kind: 'invalid_pair' };
  if (teamId) return { kind: 'team', teamId };
  if (actorId) return { kind: 'actor', actorId };
  return { kind: 'missing' };
}

export function judgeTaskResponsibilityTeam(
  team: { archived_at: Date | null } | null,
): 'foreign_workspace' | 'archived_team' | null {
  if (!team) return 'foreign_workspace';
  return team.archived_at ? 'archived_team' : null;
}

export function isTaskResponsibilityActor(actorType: string): boolean {
  // System actors can carry the admin role.
  return actorType === 'internal_member';
}

export function eligibleTaskAnalyticsAreaOwnerTeam(
  area: { managed_system_id: string; archived_at: Date | null; owner_team_id: string | null } | null,
  managedSystemId: string,
): string | null {
  return area?.managed_system_id === managedSystemId && area.archived_at === null
    ? area.owner_team_id
    : null;
}

type Responsibility = { actorId: string | null; teamId: string | null };

export function hasTaskResponsibilityChanged(from: Responsibility, to: Responsibility): boolean {
  return from.actorId !== to.actorId || from.teamId !== to.teamId;
}

export function taskResponsibilityNotificationActor(
  from: string | null,
  to: string | null,
): string | null {
  return to && to !== from ? to : null;
}

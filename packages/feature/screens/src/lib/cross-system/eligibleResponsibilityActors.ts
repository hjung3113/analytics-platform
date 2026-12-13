import type { WorkspaceActor } from './useWorkspaceActors';

export const SYSTEM_ACTOR_EMAIL = 'system@platform.local';
export type ResponsibilityActorCandidate = Pick<WorkspaceActor, 'role_level' | 'email'> & { actor_type?: WorkspaceActor['actor_type'] };

export function isEligibleResponsibilityActor(actor: ResponsibilityActorCandidate): boolean {
  return actor.role_level !== 'user' && actor.email !== SYSTEM_ACTOR_EMAIL && (actor.actor_type === undefined || actor.actor_type === 'internal_member');
}

export function filterEligibleResponsibilityActors<T extends ResponsibilityActorCandidate>(actors: readonly T[] | undefined): T[] {
  return actors ? actors.filter(isEligibleResponsibilityActor) : [];
}

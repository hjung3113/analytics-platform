import { personFallbackLabel } from '@ap/ui';

type ActorLabelData = { id: string; display_name: string; email?: string | undefined };

export function readableActorLabel(actor: ActorLabelData): string {
  return personFallbackLabel({
    id: actor.id,
    displayName: actor.display_name,
    email: actor.email,
    unavailableText: '',
  });
}

/** The maps carry resolved names only so callers can distinguish pending from unavailable. */
export function actorLabelsById(actors: readonly ActorLabelData[] | undefined): Map<string, string> {
  const labels = new Map<string, string>();
  for (const actor of actors ?? []) {
    const label = readableActorLabel(actor);
    if (label) labels.set(actor.id, label);
  }
  return labels;
}

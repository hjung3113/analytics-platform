import type { VocClusterSuggestionState } from '@ap/feature-shared/enums';

const RESTORE_WINDOW_MS = 300_000;

export function clusterSuggestionTransition(
  action: 'confirm' | 'discard' | 'restore',
  state: VocClusterSuggestionState,
  revision: { current: number; expected: number },
) {
  if (action === 'confirm' && state === 'confirmed') return 'already_confirmed';
  if (revision.current !== revision.expected || state === 'confirmed') return 'stale_revision';
  if (action === 'discard') return state === 'pending' ? 'discard' : 'already_discarded';
  if (action === 'restore' && state === 'discarded') return 'restore';
  if (state !== 'pending') return 'invalid_state';
  return action === 'confirm' ? 'confirm' : 'already_pending';
}

export function canRestoreClusterSuggestion(actorId: string, discardActorId: string | null): boolean {
  return actorId === discardActorId;
}

export function clusterSuggestionUndoUntil(discardedAt: Date): Date {
  return new Date(discardedAt.getTime() + RESTORE_WINDOW_MS);
}

export function isClusterSuggestionRestoreOpen(discardedAt: Date, now: Date): boolean {
  return !(now.getTime() >= clusterSuggestionUndoUntil(discardedAt).getTime());
}

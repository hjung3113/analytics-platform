import { isIsoInstant } from '@ap/contracts';
import { formatText, type Lang } from '@ap/kernel';
import { issueText } from '../../messages';

export const roundLabel = (seq: number) => `R-${seq}`;

export function issueActor(id: string, actorId: string, lang: Lang) {
  return formatText(id === actorId ? issueText.self : issueText.otherActor(id), lang);
}

export function issueInstant(wire: string): string {
  // PostgreSQL can emit microseconds and a whole-hour UTC offset without minutes.
  const normalized = wire.replace(' ', 'T').replace(/([+-]\d{2})$/, '$1:00');
  return isIsoInstant(wire) ? wire : normalized;
}

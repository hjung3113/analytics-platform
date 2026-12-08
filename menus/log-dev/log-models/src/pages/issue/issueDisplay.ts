import { wireInstant } from '@ap/feature-screens/operator-screens/log-lifecycle';
import { formatText, type Lang } from '@ap/kernel';
import { issueText } from '../../messages';

export const roundLabel = (seq: number) => `R-${seq}`;

export function issueActor(id: string, actorId: string, lang: Lang) {
  return formatText(id === actorId ? issueText.self : issueText.otherActor(id), lang);
}

/** The issue reads send PostgreSQL text instants; one rewrite to ISO, shared with the Round's issue table and discussion. */
export const issueInstant = wireInstant;

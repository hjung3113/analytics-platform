import { formatText, type Lang } from '@ap/kernel';
import { issueText } from '../../messages';

export const roundLabel = (seq: number) => `R-${seq}`;

export function issueActor(id: string, actorId: string, lang: Lang) {
  return formatText(id === actorId ? issueText.self : issueText.otherActor(id), lang);
}

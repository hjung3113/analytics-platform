import type { ReactNode } from 'react';
import { useActorLabels, useI18n } from '@ap/kernel';
import { COMPONENTS_MESSAGES } from '../messages';

export interface ActorNameProps {
  /** The person's user id. `null`, `undefined` or an empty string reads «—». */
  id: string | null | undefined;
  /** A carried display name skips lookup. An empty or absent name uses the Kernel label rule. */
  name?: string | null;
  /** Classes of the name. */
  className?: string;
}

/** Plain text using the Kernel label rule. Inside PeopleNamesScope it joins the screen's one lookup. */
export function ActorName({ id, name, className }: ActorNameProps): ReactNode {
  const { t, tx } = useI18n();
  const carried = name === id ? undefined : name;
  const label = useActorLabels(id && !carried ? [id] : []);
  if (!id) return '—';
  const displayName = carried || label(id);
  const exposesId = displayName === id || displayName === t('personUnnamed', { id });
  return <span className={className}>{exposesId ? tx(COMPONENTS_MESSAGES.personNameUnavailable) : displayName}</span>;
}

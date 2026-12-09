import type { ReactNode } from 'react';
import { useActorLabels } from '@ap/kernel';
import { cn, FocusTooltip } from '@ap/ui';

/** What the name reads when there is no person (a missing or empty id). */
const NO_PERSON = '—';

export interface ActorNameProps {
  /** The person's user id. `null`, `undefined` or an empty string reads «—». */
  id: string | null | undefined;
  /**
   * `false` when the name sits inside a control (a button, a link): the name then takes no tab stop of its own, and the control
   * carries the person's id as its description (`aria-description={id}`). Default `true`: the name is its own tab stop.
   */
  tabStop?: boolean;
  /** Classes of the name; «—» is plain text. */
  className?: string;
}

/**
 * A person's readable name by the Kernel rule (`useActorLabels`: the looked-up name, else «나», else «사용자 <id 앞 8자>»), so
 * inside a `PeopleNamesScope` it joins the screen's one lookup. The full id stays reachable for every user without becoming text
 * of the page: pointer hover shows it as the native `title`, keyboard focus opens the same text as a tooltip, and it is the
 * name's accessible description (`aria-description`).
 */
export function ActorName({ id, tabStop = true, className }: ActorNameProps): ReactNode {
  const label = useActorLabels(id ? [id] : []);
  // Plain text, so it reads as part of the line around it, as a hand-written «—» did.
  if (!id) return NO_PERSON;
  const name = label(id);
  if (!tabStop) return <span className={className} title={id}>{name}</span>;
  return <FocusTooltip label={id}>
    <span tabIndex={0} aria-description={id}
      className={cn('rounded-xs focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring', className)}>{name}</span>
  </FocusTooltip>;
}

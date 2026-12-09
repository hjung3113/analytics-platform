import { useId, type ReactElement, type ReactNode } from 'react';
import { useActorLabels, useMessages } from '@ap/kernel';
import { Button, cn, FocusTooltip, Popover, PopoverContent, PopoverTrigger } from '@ap/ui';
import { COMPONENTS_MESSAGES } from '../messages';

/** What the name reads when there is no person (a missing or empty id). */
const NO_PERSON = '—';

export interface ActorNameProps {
  /** The person's user id. `null`, `undefined` or an empty string reads «—». */
  id: string | null | undefined;
  /** A display name the read already carries: shown as is, and nothing is looked up for it. Empty or absent → the Kernel rule. */
  name?: string | null;
  /**
   * `false` for a name that repeats down a list or sits inside a control: plain text with the id on pointer hover (`title`)
   * only. Keyboard users then reach the id through the control (`ActorIdTip`) or the list's one `ActorIdsButton`.
   * Default `true`: the name is its own tab stop with the id as tooltip and description.
   */
  tabStop?: boolean;
  /** Classes of the name; «—» is plain text. */
  className?: string;
}

/** The id, hidden from the page but the description of what names it (`aria-describedby`), so it is read once. */
function IdDescription({ id, describes }: { id: string; describes: string }) {
  return <span id={describes} hidden>{id}</span>;
}

/**
 * A person's readable name by the Kernel rule (`useActorLabels`: the looked-up name, else «나», else «사용자 <id 앞 8자>»), so
 * inside a `PeopleNamesScope` it joins the screen's one lookup. The full id stays reachable without becoming text of the page:
 * pointer hover shows the native `title`, keyboard focus opens the same text as a tooltip, and a hidden element holding the id
 * is the name's description (`aria-describedby`).
 */
export function ActorName({ id, name: carried, tabStop = true, className }: ActorNameProps): ReactNode {
  const label = useActorLabels(id && !carried ? [id] : []);
  const describes = useId();
  // Plain text, so it reads as part of the line around it, as a hand-written «—» did.
  if (!id) return NO_PERSON;
  const name = carried || label(id);
  if (!tabStop) return <span className={className} title={id}>{name}</span>;
  return <>
    <FocusTooltip label={id} describedBy={describes}>
      <span tabIndex={0} className={cn('rounded-xs focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring', className)}>{name}</span>
    </FocusTooltip>
    <IdDescription id={id} describes={describes} />
  </>;
}

export interface ActorIdTipProps {
  /** The person's user id; without one the control is drawn as it is. */
  id: string | null | undefined;
  /** One focusable control (a row's button or link) that already names the person, e.g. with `<ActorName tabStop={false} />`. */
  children: ReactElement;
}

/**
 * The id on a control that already names a person: keyboard focus on the control opens the id as a tooltip, the control is
 * described by it, and its own action stays. No tab stop of its own: a list row keeps one stop.
 */
export function ActorIdTip({ id, children }: ActorIdTipProps): ReactNode {
  const describes = useId();
  if (!id) return children;
  return <>
    <FocusTooltip label={id} describedBy={describes} nativeTitle={false}>{children}</FocusTooltip>
    <IdDescription id={id} describes={describes} />
  </>;
}

export interface ActorIdsButtonProps {
  /** Every person the list names, repeats and empty values included; each person is listed once by id. */
  ids: readonly (string | null | undefined)[];
  /** The button's text when the list names a role, e.g. «작성자 ID 보기». Default «사람 ID 보기». */
  label?: string;
  className?: string;
}

/**
 * One tab stop for a list whose names repeat (`<ActorName tabStop={false} />` in each row): opens each person once, name and
 * full id, in a popover. Two people with the same name stay apart by id. Escape returns focus to the button. Nothing without
 * a person.
 */
export function ActorIdsButton({ ids, label, className }: ActorIdsButtonProps): ReactNode {
  const m = useMessages(COMPONENTS_MESSAGES);
  const people = [...new Set(ids.filter((id): id is string => !!id))];
  const name = useActorLabels(people);
  if (people.length === 0) return null;
  return <Popover>
    <PopoverTrigger asChild>
      <Button type="button" variant="ghost" size="sm" className={className}>{label ?? m('actorIdsShow')}</Button>
    </PopoverTrigger>
    <PopoverContent align="start" padding="compact" className="w-auto max-w-96">
      <ul aria-label={m('actorIdsList')} className="grid gap-1 text-xs">
        {people.map(id => <li key={id} className="grid gap-0.5">
          <span className="text-text-primary">{name(id)}</span>
          <span className="t-mono break-all text-text-secondary select-all">{id}</span>
        </li>)}
      </ul>
    </PopoverContent>
  </Popover>;
}

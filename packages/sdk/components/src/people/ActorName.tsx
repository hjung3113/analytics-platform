import { useId, type ReactNode } from 'react';
import { shortId } from '@ap/contracts';
import { useActorLabels } from '@ap/kernel';
import { cn, FocusTooltip } from '@ap/ui';

/** What the name reads when there is no person (a missing or empty id). */
const NO_PERSON = '—';

/**
 * How a name reaches its person's full id.
 * - `own`: its own tab stop; keyboard focus opens the short id (`shortId`: first eight characters and «…») as a tooltip; it holds the hidden id element that describes it.
 * - `repeat`: a later name of a person already named in the same list: no tab stop, described by that earlier name's id
 *   element (`descriptionId`), so the list keeps one tab stop per person.
 * - `inControl`: inside a control (a row's button) that is the tab stop: no tab stop; it holds the id element
 *   (`descriptionId`) the control points its `aria-describedby` at.
 */
export type ActorNameMode = 'own' | 'repeat' | 'inControl';

export interface ActorNameProps {
  /** The person's user id. `null`, `undefined` or an empty string reads «—». */
  id: string | null | undefined;
  /** A display name the read already carries: shown as is, and nothing is looked up for it. Empty or absent → the Kernel rule. */
  name?: string | null;
  /** Default `own`. In a list, `useActorNameList` gives each row its mode. */
  mode?: ActorNameMode;
  /** The id of the hidden element holding the person's id: the one this name holds (`own`, `inControl`) or points at (`repeat`). */
  descriptionId?: string;
  /** Classes of the name; «—» is plain text. */
  className?: string;
}

/**
 * A person's readable name by the Kernel rule (`useActorLabels`: the looked-up name, else «나», else «사용자 <id 앞 8자>»), so
 * inside a `PeopleNamesScope` it joins the screen's one lookup. The full id stays reachable without becoming visible text:
 * every name keeps it as the native `title` for pointer hover, and a hidden element holding it is the description
 * (`aria-describedby`) of the name or of the control around it. Keyboard focus on an `own` name opens the short id as a
 * tooltip, so the full id is never visible page text.
 */
export function ActorName({ id, name: carried, mode = 'own', descriptionId, className }: ActorNameProps): ReactNode {
  const label = useActorLabels(id && !carried ? [id] : []);
  const generated = useId();
  // Plain text, so it reads as part of the line around it, as a hand-written «—» did.
  if (!id) return NO_PERSON;
  const name = carried || label(id);
  const described = descriptionId ?? generated;
  // Hidden from the page, still the description of what points at it.
  const idElement = <span id={described} hidden>{id}</span>;
  switch (mode) {
    case 'repeat': return <span className={className} title={id} aria-describedby={descriptionId}>{name}</span>;
    case 'inControl': return <><span className={className} title={id}>{name}</span>{idElement}</>;
    case 'own': return <>
      <FocusTooltip label={shortId(id)} title={id} describedBy={described}>
        <span tabIndex={0} className={cn('rounded-xs focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring', className)}>{name}</span>
      </FocusTooltip>
      {idElement}
    </>;
  }
}

/**
 * For a list that names people row by row (in the order it renders them): each person's first name is `own`, a later name
 * of the same person is a `repeat` described by that first name's id element. Rows without a person get nothing.
 */
export function useActorNameList(ids: readonly (string | null | undefined)[]): (index: number) => Pick<ActorNameProps, 'mode' | 'descriptionId'> {
  const prefix = useId();
  const first = new Map<string, number>();
  ids.forEach((id, index) => { if (id && !first.has(id)) first.set(id, index); });
  return index => {
    const id = ids[index];
    const firstIndex = id ? first.get(id) : undefined;
    if (firstIndex === undefined) return {};
    return { mode: firstIndex === index ? 'own' : 'repeat', descriptionId: `${prefix}-person-${firstIndex}` };
  };
}

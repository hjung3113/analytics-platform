import { useCallback, type ReactNode } from 'react';
import type { GroupMember, PeopleSearch } from '@ap/contracts';
import { useMessages } from '@ap/kernel';
import { COMPONENTS_MESSAGES } from '../messages';
import { NamedEntityPicker, type EntityPickerProps } from './EntityPicker';
import { readablePersonText } from './readablePersonText';

export interface PersonPickerProps {
  id?: string;
  label: string;
  value: GroupMember | null;
  onChange: (person: GroupMember | null) => void;
  search: PeopleSearch;
  /** Candidates before typing. The caller supplies a selected candidate through `value`. */
  initialOptions?: readonly GroupMember[];
  initialOptionsLabel?: string;
  required?: boolean;
  error?: ReactNode;
  hint?: ReactNode;
  disabled?: boolean;
  /** Place the clear button inside the field. Defaults to 'outside'. */
  clearPlacement?: EntityPickerProps['clearPlacement'];
}

const asEntity = (person: GroupMember) => ({
  id: person.userId,
  label: readablePersonText(person.displayName, person.userId),
  detail: readablePersonText(person.affiliation, person.userId),
  person,
});

export function PersonPicker({ value, onChange, search, initialOptions, ...props }: PersonPickerProps) {
  const message = useMessages(COMPONENTS_MESSAGES);
  const searchEntities = useCallback(async (query: string, signal: AbortSignal) =>
    (await search(query, signal)).map(asEntity), [search]);
  return <NamedEntityPicker {...props} value={value ? asEntity(value) : null}
    onChange={entity => onChange(entity?.person ?? null)} search={searchEntities}
    initialOptions={initialOptions?.map(asEntity)} placeholder={message('personPickerPlaceholder')} />;
}

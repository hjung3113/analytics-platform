import { useCallback, type ReactNode } from 'react';
import type { GroupMember, PeopleSearch } from '@ap/contracts';
import { useMessages } from '@ap/kernel';
import { COMPONENTS_MESSAGES } from '../messages';
import { NamedEntityPicker } from './EntityPicker';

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
}

const asEntity = (person: GroupMember) => ({
  id: person.userId, label: person.displayName, detail: person.affiliation, person,
});

export function PersonPicker({ value, onChange, search, initialOptions, ...props }: PersonPickerProps) {
  const message = useMessages(COMPONENTS_MESSAGES);
  const searchEntities = useCallback(async (query: string, signal: AbortSignal) =>
    (await search(query, signal)).map(asEntity), [search]);
  return <NamedEntityPicker {...props} value={value ? asEntity(value) : null}
    onChange={entity => onChange(entity?.person ?? null)} search={searchEntities}
    initialOptions={initialOptions?.map(asEntity)} placeholder={message('personPickerPlaceholder')} />;
}

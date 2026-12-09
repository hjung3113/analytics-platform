import { useId, useState, type ReactNode } from 'react';
import { CircleAlert, Search, X } from 'lucide-react';
import type { GroupMember, PeopleSearch } from '@ap/contracts';
import { useI18n, useMessages } from '@ap/kernel';
import { Button, Combobox, FormField } from '@ap/ui';
import { StateMessage } from '../StateView';
import { COMPONENTS_MESSAGES } from '../messages';
import { personLabel, usePeopleSearch } from './people';

const SEARCH_DEBOUNCE_MS = 200;

export interface PersonPickerProps {
  id?: string;
  label: string;
  value: GroupMember | null;
  onChange: (person: GroupMember | null) => void;
  search: PeopleSearch;
  /** Candidates before typing. The caller supplies a selected candidate through `value`. */
  initialOptions?: readonly GroupMember[];
  initialOptionsLabel?: string;
  presentation?: 'popover' | 'inline';
  required?: boolean;
  error?: ReactNode;
  hint?: ReactNode;
  disabled?: boolean;
}

export function PersonPicker({
  id, label, value, onChange, search, initialOptions = [], initialOptionsLabel, presentation = 'popover',
  required, error, hint, disabled,
}: PersonPickerProps) {
  const { t } = useI18n();
  const message = useMessages(COMPONENTS_MESSAGES);
  const selectionId = useId();
  const [query, setQuery] = useState('');
  const searching = !disabled && query.trim() !== '';
  const people = usePeopleSearch(search, searching ? query : '', { debounceMs: SEARCH_DEBOUNCE_MS });
  const results = searching ? people.results : initialOptions;
  const selectable = !searching || people.status === 'ready' ? results : [];
  const readableName = (person: GroupMember) =>
    person.displayName.trim() && person.displayName !== person.userId ? person.displayName : message('personNameUnavailable');
  const options = selectable.map(person => ({ value: person.userId, label: personLabel({ ...person, displayName: readableName(person) }) }));
  const selectedName = value ? readableName(value) : undefined;
  const selection = value ? <span id={selectionId} className="block min-w-0">
    <span className="block truncate">{selectedName}</span>
    {value.affiliation && <span className="block truncate text-xs text-text-secondary">{value.affiliation}</span>}
  </span> : undefined;

  let status: ReactNode = null;
  if (searching && people.status === 'error') {
    status = <StateMessage compact icon={<CircleAlert className="size-4" aria-hidden />} tone="danger" title={message('svSearchFailed')}
      action={<Button type="button" variant="secondary" size="sm" onClick={people.retry}>{t('retry')}</Button>} />;
  } else if (searching && people.status === 'ready' && selectable.length === 0) {
    status = <StateMessage compact icon={<Search className="size-4" aria-hidden />} title={message('svSearchEmpty')} />;
  } else if (searching && people.status !== 'ready') {
    status = <StateMessage compact icon={<Search className="size-4" aria-hidden />} title={message('svSearching')} />;
  }

  return <FormField id={id} label={label} required={required} requiredMark="text" requiredText={message('personPickerRequired')}
    error={error} hint={hint} describedBy={value ? selectionId : undefined}>
    {control => {
      const inline = presentation === 'inline';
      const clear = value ? <Button type="button" variant="ghost" size="icon-sm" disabled={disabled}
        aria-label={message('personPickerClear', { name: selectedName ?? '' })}
        onClick={event => {
          onChange(null);
          event.currentTarget.ownerDocument.getElementById(control.id)?.focus();
        }}><X className="size-4" aria-hidden /></Button> : null;
      const picker = <Combobox {...control} presentation={presentation} disabled={disabled} value={value?.userId ?? null}
        options={options} onChange={selected => {
          const person = selectable.find(candidate => candidate.userId === selected);
          if (person) onChange(person);
        }}
        onClear={() => onChange(null)} selectedContent={selection} searchLabel={label}
        onSearchChange={setQuery} filterOptions={false} placeholder={message('personPickerPlaceholder')}
        searchPlaceholder={message('personPickerSearch')}
        listboxLabel={searching ? message('svSearchResults') : initialOptionsLabel ?? message('svSearchResults')}
        emptyText={message('svSearchEmpty')} emptyContent={status}
        loading={searching && people.status === 'loading'} />;

      if (inline) return <div className="grid gap-1.5">
        {value && <div className="flex w-fit max-w-full items-center gap-1 rounded-md bg-surface-sunken pl-2 text-sm">{selection}{clear}</div>}
        {picker}
      </div>;
      return <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-1.5">{picker}{clear}</div>;
    }}
  </FormField>;
}

import { useId, useState, type ReactNode } from 'react';
import { CircleAlert, Search, X } from 'lucide-react';
import type { GroupMember, PeopleSearch } from '@ap/contracts';
import { useI18n, useMessages } from '@ap/kernel';
import { Button, cn, Combobox, FormField } from '@ap/ui';
import { useStateMessageBox } from '../StateView';
import { COMPONENTS_MESSAGES } from '../messages';
import { personLabel, usePeopleSearch } from './people';
import { readablePersonText } from './readablePersonText';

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
  required?: boolean;
  error?: ReactNode;
  hint?: ReactNode;
  disabled?: boolean;
}

export function PersonPicker({
  id, label, value, onChange, search, initialOptions = [], initialOptionsLabel,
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
  const readablePerson = (person: GroupMember): GroupMember => ({
    userId: person.userId,
    displayName: readablePersonText(person.displayName, person.userId) || message('personNameUnavailable'),
    affiliation: readablePersonText(person.affiliation, person.userId),
  });
  const options = selectable.map(person => ({ value: person.userId, label: personLabel(readablePerson(person)) }));
  const selected = value ? readablePerson(value) : null;
  const selectedName = selected?.displayName;
  const selection = selected ? <span id={selectionId} className="block min-w-0">
    <span className="block truncate">{selectedName}</span>
    {selected.affiliation && <span className="block truncate text-xs text-text-secondary">{selected.affiliation}</span>}
  </span> : undefined;

  const failed = searching && people.status === 'error';
  const box = useStateMessageBox({ compact: true, tone: failed ? 'danger' : 'neutral' });
  let statusText = '';
  if (searching) {
    switch (people.status) {
      case 'error': statusText = message('svSearchFailed'); break;
      case 'ready': if (selectable.length === 0) statusText = message('svSearchEmpty'); break;
      case 'idle':
      case 'loading': statusText = message('svSearching'); break;
    }
  }
  const StatusIcon = failed ? CircleAlert : Search;
  const status = <div className={statusText ? box.className : undefined}>
    <div className={cn('flex items-center gap-2 text-sm font-semibold', failed && 'text-text-danger-label')}>
      {statusText && <StatusIcon className={cn('size-4', failed && 'text-text-danger')} aria-hidden />}
      <span role="status">{statusText}</span>
    </div>
    {failed && <Button type="button" variant="secondary" size="sm" onClick={people.retry}>{t('retry')}</Button>}
  </div>;

  return <FormField id={id} label={label} required={required} requiredMark="text" requiredText={message('personPickerRequired')}
    error={error} hint={hint} describedBy={value ? selectionId : undefined}>
    {control => {
      const clear = value ? <Button type="button" variant="ghost" size="icon-sm" disabled={disabled}
        aria-label={message('personPickerClear', { name: selectedName ?? '' })}
        onClick={event => {
          onChange(null);
          event.currentTarget.ownerDocument.getElementById(control.id)?.focus();
        }}><X className="size-4" aria-hidden /></Button> : null;
      const picker = <Combobox {...control} disabled={disabled} value={value?.userId ?? null}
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

      return <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-1.5">{picker}{clear}</div>;
    }}
  </FormField>;
}

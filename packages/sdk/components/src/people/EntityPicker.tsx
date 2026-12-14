import { useId, useState, type ReactNode } from 'react';
import { CircleAlert, Search, X } from 'lucide-react';
import { useI18n, useMessages } from '@ap/kernel';
import { Button, cn, Combobox, FormField } from '@ap/ui';
import { useStateMessageBox } from '../StateView';
import { COMPONENTS_MESSAGES } from '../messages';
import { useAsyncSearch } from './useAsyncSearch';
import { readableEntityText, readablePersonText } from './readablePersonText';

const SEARCH_DEBOUNCE_MS = 200;

export interface EntityOption {
  id: string;
  label: string;
  detail?: string;
}

interface PickerProps<T extends EntityOption> {
  id?: string;
  label: string;
  value: T | null;
  onChange: (entity: T | null) => void;
  search: (query: string, signal: AbortSignal) => Promise<readonly T[]>;
  /** Maximum length of the trimmed search query accepted by the source. */
  maxSearchLength?: number;
  /** Candidates before typing. Pass any preselected candidate as `value`. */
  initialOptions?: readonly T[];
  initialOptionsLabel?: string;
  required?: boolean;
  error?: ReactNode;
  hint?: ReactNode;
  disabled?: boolean;
  /** Place the clear button inside the field. Defaults to 'outside'. */
  clearPlacement?: 'outside' | 'inside';
}

/** `placeholder`: the empty-state text of the box; the menu names what is picked («SW 버전 선택»). Default «항목 선택». */
export type EntityPickerProps = PickerProps<EntityOption> & { placeholder?: string };

export function EntityPicker(props: EntityPickerProps) {
  const message = useMessages(COMPONENTS_MESSAGES);
  return <NamedEntityPicker {...props} placeholder={props.placeholder ?? message('entityPickerPlaceholder')} />;
}

const NO_OPTIONS: readonly never[] = [];

export function NamedEntityPicker<T extends EntityOption>({
  id, label, value, onChange, search, maxSearchLength, initialOptions = NO_OPTIONS, initialOptionsLabel,
  required, error, hint, disabled, placeholder, clearPlacement = 'outside', kind = 'entity',
}: PickerProps<T> & { placeholder: string; kind?: 'entity' | 'person' }) {
  const { t } = useI18n();
  const message = useMessages(COMPONENTS_MESSAGES);
  const generatedId = useId();
  const fieldId = id ?? generatedId;
  const selectionId = useId();
  const [query, setQuery] = useState('');
  const searchQuery = disabled ? '' : query.trim();
  const searching = searchQuery !== '';
  const tooLong = maxSearchLength !== undefined && searchQuery.length > maxSearchLength;
  const lookup = useAsyncSearch(search, tooLong ? '' : searchQuery, { debounceMs: SEARCH_DEBOUNCE_MS });
  const searchResults = lookup.status === 'ready' ? lookup.results : NO_OPTIONS;
  const selectable = searching ? searchResults : initialOptions;
  const readableText = kind === 'person' ? readablePersonText : readableEntityText;
  const name = (entity: EntityOption) => readableText(entity.label, entity.id) || message('personNameUnavailable');
  const format = (entity: EntityOption) => {
    const title = name(entity);
    const detail = readableText(entity.detail ?? '', entity.id);
    return detail ? `${title} (${detail})` : title;
  };
  const options = selectable.map(entity => ({ value: entity.id, label: format(entity) }));
  const selectedName = value ? name(value) : '';
  const selection = value ? <span id={selectionId} className="block min-w-0 truncate">{format(value)}</span> : undefined;
  const insetClear = clearPlacement === 'inside';

  const failed = searching && lookup.status === 'error';
  const showError = tooLong || failed;
  const box = useStateMessageBox({ compact: true, tone: showError ? 'danger' : 'neutral' });
  let statusText = '';
  if (tooLong) {
    statusText = message('pickerSearchTooLong', { limit: String(maxSearchLength) });
  } else if (searching) {
    switch (lookup.status) {
      case 'error': statusText = message('svSearchFailed'); break;
      case 'ready': if (selectable.length === 0) statusText = message('svSearchEmpty'); break;
      case 'idle':
      case 'loading': statusText = message('svSearching'); break;
    }
  }
  const StatusIcon = showError ? CircleAlert : Search;
  const status = <div className={statusText ? box.className : undefined}>
    <div className={cn('flex items-center gap-2 text-sm font-semibold', showError && 'text-text-danger-label')}>
      {statusText && <StatusIcon className={cn('size-4', showError && 'text-text-danger')} aria-hidden />}
      <span role="status">{statusText}</span>
    </div>
    {failed && <Button type="button" variant="secondary" size="sm" onClick={lookup.retry}>{t('retry')}</Button>}
  </div>;

  const clear = value ? <Button type="button" variant="ghost" size="icon-sm" disabled={disabled}
    className={insetClear ? 'absolute inset-y-0 end-1 my-auto' : undefined}
    aria-label={message('pickerClear', { name: selectedName })}
    onClick={event => {
      if (insetClear) onChange(null);
      event.currentTarget.ownerDocument.getElementById(fieldId)?.focus();
      if (!insetClear) onChange(null);
    }}><X className="size-4" aria-hidden /></Button> : null;

  return <FormField id={fieldId} label={label} required={required} requiredMark="text" requiredText={message('pickerRequired')}
    error={error} hint={hint} describedBy={value ? selectionId : undefined} action={insetClear ? undefined : clear ?? <></>}>
    {control => {
      const picker = <Combobox {...control} disabled={disabled} value={value?.id ?? null}
        className={insetClear && clear ? 'grid grid-cols-[minmax(0,1fr)_auto_calc(var(--spacing)*8)]' : undefined}
        options={options} onChange={selected => {
          const entity = selectable.find(candidate => candidate.id === selected);
          if (entity) onChange(entity);
        }}
        onClear={() => onChange(null)} selectedContent={selection} searchLabel={label}
        onSearchChange={setQuery} filterOptions={false} truncateOptionLabels placeholder={placeholder}
        searchPlaceholder={message('pickerSearch')}
        listboxLabel={searching ? message('svSearchResults') : initialOptionsLabel ?? message('svSearchResults')}
        emptyText={message('svSearchEmpty')} emptyContent={status}
        loading={searching && lookup.status === 'loading'} />;

      return insetClear ? <div className="relative">{picker}{clear}</div> : picker;
    }}
  </FormField>;
}

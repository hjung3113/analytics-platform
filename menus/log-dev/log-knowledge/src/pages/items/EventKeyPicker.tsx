import { useState } from 'react';
import { Combobox } from '@ap/ui';
import { useI18n } from '@ap/kernel';
import { eventKeyPickerMessages as copy } from '../../messages';

/** The menu owns the key vocabulary; a typed stable key is an ordinary selectable option, even without a specification. */
export function EventKeyPicker({ id, value, options, onChange, onSearchChange, compact = false, disabled = false, invalid, describedBy }: {
  id: string; value: string; options: string[]; onChange: (key: string) => void; onSearchChange?: (text: string) => void;
  compact?: boolean; disabled?: boolean; invalid?: boolean; describedBy?: string;
}) {
  const { tx } = useI18n();
  const [search, setSearch] = useState('');
  const keys = [...new Set([...options, ...(value ? [value] : []), ...(search.trim() ? [search.trim()] : [])])];
  return <Combobox id={id} font="mono" density={compact ? 'compact' : 'default'} value={value || null}
    options={keys.map(key => ({ value: key, label: key }))} onChange={onChange} disabled={disabled}
    onSearchChange={text => { setSearch(text); onSearchChange?.(text); }} filterOptions={onSearchChange === undefined}
    searchPlaceholder={tx(copy.search)} placeholder={tx(copy.placeholder)}
    listboxLabel={tx(copy.list)} emptyText={tx(copy.empty)}
    aria-invalid={invalid} aria-describedby={describedBy} />;
}

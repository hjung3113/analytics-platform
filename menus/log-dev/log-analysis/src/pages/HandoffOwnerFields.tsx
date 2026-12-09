import { shortId } from '@ap/contracts';
import { useEffect, useState } from 'react';
import { useI18n, useMessages } from '@ap/kernel';
import { Button, Combobox, FieldLabel, Label, RadioGroup, RadioGroupItem } from '@ap/ui';
import { handoffModelsEndpoint, handoffSoftwareEndpoint, type HandoffModel } from '../endpoints';
import { EXPLORER_MESSAGES } from '../messages';
import { useSourceRead } from './useSourceRead';

export type HandoffOwner = { ownerKind: 'model' | 'software'; modelId: string; softwareId: string };
type Option = { value: string; label: string };
const modelOption = (row: HandoffModel): Option => ({ value: row.id, label: `${row.code} · ${row.name}` });
function useRequiredPicker(id: string) {
  // Combobox forwards descriptions and invalid state, but has no required prop. Keep this semantic local to the form.
  useEffect(() => { document.getElementById(id)?.setAttribute('aria-required', 'true'); }, [id]);
}

/** Menu-local domain picker: mirrors ItemFormParts without importing another menu. */
export function HandoffOwnerFields({ uid, value, onChange, disabled, errors }: { uid: string; value: HandoffOwner; onChange: (patch: Partial<HandoffOwner>) => void; disabled: boolean; errors: { model?: string; software?: string } }) {
  const t = useMessages(EXPLORER_MESSAGES);
  const { t: kt } = useI18n();
  useRequiredPicker(`${uid}-model`);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const [options, setOptions] = useState<Option[]>([]);
  const [picked, setPicked] = useState<Option | null>(null);
  const models = useSourceRead(handoffModelsEndpoint, { q: search || null, page, pageSize: 20 });
  const data = models.response?.outcome === 'ok' ? models.response.data : null;
  useEffect(() => {
    if (!data) return;
    const next = data.rows.filter(row => row.active).map(modelOption);
    setOptions(previous => page === 0 ? next : [...previous, ...next.filter(row => !previous.some(p => p.value === row.value))]);
  }, [data, page]);
  const hasMore = data !== null && (page + 1) * 20 < data.total;
  return <div className="grid gap-1.5">
    <FieldLabel htmlFor={`${uid}-model`} required>{t('ownerTargetLabel')}</FieldLabel>
    <div className="grid gap-2">
      <RadioGroup appearance="segmented" aria-label={t('ownerKindAria')} disabled={disabled} value={value.ownerKind} onValueChange={kind => onChange({ ownerKind: kind === 'software' ? 'software' : 'model', softwareId: '' })}>
        <RadioGroupItem appearance="segmented" value="model">{t('ownerModel')}</RadioGroupItem><RadioGroupItem appearance="segmented" value="software">{t('ownerSoftware')}</RadioGroupItem>
      </RadioGroup>
      <div title={value.modelId && picked?.value !== value.modelId && !options.some(option => option.value === value.modelId) ? value.modelId : undefined}>
        <Combobox id={`${uid}-model`} aria-invalid={!!errors.model} aria-describedby={`${uid}-owner-hint${errors.model ? ` ${uid}-model-error` : ''}`} options={options} getLabel={id => picked?.value === id ? picked.label : shortId(id)} value={value.modelId || null} disabled={disabled} filterOptions={false}
          onChange={modelId => { setPicked(options.find(row => row.value === modelId) ?? null); onChange({ modelId, softwareId: '' }); }}
          onSearchChange={q => { setSearch(q); setPage(0); setOptions([]); }} placeholder={t('selectModelPlaceholder')} searchPlaceholder={t('searchModelPlaceholder')} listboxLabel={t('modelListAria')} emptyText={models.loading ? kt('loading') : t('noResults')} loading={models.loading} hasMore={hasMore} onLoadMore={() => setPage(n => n + 1)} moreLabel={t('loadMoreModels')} />
      </div>
      {errors.model && <p id={`${uid}-model-error`} className="text-xs text-text-danger-label">{errors.model}</p>}
      {models.failed && <div className="flex items-center gap-2 text-xs text-text-danger-label"><span role="alert">{t('modelListLoadFailed')}</span><Button type="button" variant="ghost" size="sm" onClick={models.retry}>{kt('retry')}</Button></div>}
      {value.ownerKind === 'software' && <SoftwarePicker key={value.modelId} id={`${uid}-software`} hintId={`${uid}-owner-hint`} error={errors.software} modelId={value.modelId} value={value.softwareId} disabled={disabled} onChange={softwareId => onChange({ softwareId })} />}
    </div>
    <p id={`${uid}-owner-hint`} className="text-xs text-text-muted">{t('ownerTargetHint')}</p>
  </div>;
}

function SoftwarePicker({ id, modelId, value, disabled, onChange, hintId, error }: { id: string; modelId: string; value: string; disabled: boolean; onChange: (id: string) => void; hintId: string; error: string | undefined }) {
  const t = useMessages(EXPLORER_MESSAGES);
  const { t: kt } = useI18n();
  useRequiredPicker(id);
  const read = useSourceRead(handoffSoftwareEndpoint, { modelId }, modelId !== '');
  const [search, setSearch] = useState('');
  const [limit, setLimit] = useState(20);
  const [picked, setPicked] = useState<Option | null>(null);
  const rows = read.response?.outcome === 'ok' ? read.response.data ?? [] : [];
  const matches = rows.filter(row => row.active && `${row.versionLabel} ${row.name}`.toLocaleLowerCase().includes(search.toLocaleLowerCase()));
  const options = matches.slice(0, limit).map(row => ({ value: row.id, label: `${row.versionLabel} · ${row.name}` }));
  return <>
    <Label htmlFor={id} className="sr-only">{t('ownerSoftware')}</Label>
    <div title={value && picked?.value !== value && !options.some(option => option.value === value) ? value : undefined}>
      <Combobox id={id} aria-invalid={!!error} aria-describedby={`${hintId}${error ? ` ${id}-error` : ''}`} options={options} getLabel={id => picked?.value === id ? picked.label : shortId(id)} value={value || null} disabled={disabled || !modelId} filterOptions={false}
        onChange={next => { setPicked(options.find(row => row.value === next) ?? null); onChange(next); }} onSearchChange={q => { setSearch(q); setLimit(20); }}
        placeholder={t('selectSoftwarePlaceholder')} searchPlaceholder={t('searchVersionPlaceholder')} listboxLabel={t('softwareListAria')} emptyText={read.loading ? kt('loading') : t('noActiveSoftware')} loading={read.loading} hasMore={matches.length > limit} onLoadMore={() => setLimit(n => n + 20)} moreLabel={t('loadMoreSoftware')} />
    </div>
    {error && <p id={`${id}-error`} className="text-xs text-text-danger-label">{error}</p>}
    {read.failed && <div className="flex items-center gap-2 text-xs text-text-danger-label"><span role="alert">{t('softwareListLoadFailed')}</span><Button type="button" size="sm" variant="ghost" onClick={read.retry}>{kt('retry')}</Button></div>}
  </>;
}

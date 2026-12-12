import { useCallback, useEffect, useRef, useState } from 'react';
import { Plus, X } from 'lucide-react';
import type { ApiResponse, PageResult, Text } from '@ap/contracts';
import { MissingModelRegistration } from '../MissingModelRegistration';
import { OutcomeView } from '@ap/components';
import { useI18n, useMenuFetch, type Key } from '@ap/kernel';
import { Button, Combobox, DirtyConfirmation, FieldLabel, Input, RadioGroup, RadioGroupItem, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, Textarea } from '@ap/ui';
import { ITEM_LIMITS, EVIDENCE_SOURCE_KINDS, modelsEndpoint, softwareVersionsEndpoint, type CatalogPageParams, type EvidenceSourceKind } from '../../endpoints';
import { catalogMessages, commonMessages, itemMessages, modelsMessages } from '../../messages';
import { useOptionPicker, usePickerMemory, toOption, type Option } from '../useCatalogOptions';
import { emptyEvidence, evidenceKey, type EvidenceRow, type WriteForm } from './itemWriteModel';
import { evidenceKindLabel, rowsText } from './itemModel';
import { shortId, isAnswered } from '@ap/contracts';

export function Field({ id, label, error, hint, required, badge, children }: { id: string; label: string; error?: string | undefined; hint?: string; required?: boolean; badge?: string; children: React.ReactNode }) {
  const { t } = useI18n();
  return <div className="grid gap-1.5">
    <FieldLabel htmlFor={id} required={required} requiredMark="text" requiredText={t('requiredMark')}>{label}{badge && <span className="ml-1.5 rounded-sm border border-border-default px-1 text-tiny font-normal text-text-muted">{badge}</span>}</FieldLabel>
    {children}
    {hint && !error && <p id={`${id}-hint`} className="text-xs text-text-muted">{hint}</p>}
    {error && <p id={`${id}-error`} className="text-xs text-text-danger-label">{error}</p>}
  </div>;
}

/** The chosen option's label survives a changing list; a value given without a label (an address `owner`) is read once by id. */
function useChosenOption(endpoint: typeof modelsEndpoint | typeof softwareVersionsEndpoint, value: string, { options, labelGeneration }: ReturnType<typeof useOptionPicker>) {
  const { fetch } = useMenuFetch(endpoint as unknown as Parameters<typeof useMenuFetch<CatalogPageParams, PageResult<{ id: string; name: string; code: string; active: boolean }>>>[0]);
  const fetchRef = useRef(fetch);
  useEffect(() => { fetchRef.current = fetch; });
  const [initialGeneration] = useState(labelGeneration);
  const { remembered: picked, remember } = usePickerMemory<Option | null>(labelGeneration, null);
  // Only the original address preselection can use this fallback. A new access generation waits for its own picker rows.
  const canBackfill = initialGeneration === labelGeneration;
  const known = options.find(o => o.value === value) ?? (picked?.value === value ? picked : null);
  useEffect(() => {
    if (value === '' || known || !canBackfill) return;
    const controller = new AbortController();
    void (async () => {
      const res: ApiResponse<PageResult<{ id: string; name: string; code: string; active: boolean }>> = await fetchRef.current({ q: null, page: 0, pageSize: 1, sorting: [{ id: 'createdAt', desc: false }], filters: [{ id: 'id', op: 'in', value: [value] }] }, controller.signal);
      const row = isAnswered(res.outcome) ? res.data?.rows.find(r => r.id === value) : undefined;
      if (row && !controller.signal.aborted) remember(toOption(row));
    })().catch(() => {
      // The list still owns its outcome. An interrupted fallback leaves the raw selected ID in the form.
    });
    return () => controller.abort();
  }, [value, known, canBackfill, labelGeneration, remember]);
  return { known, remember };
}

type PickerShared = { id: string; invalid: boolean; describedBy: string | undefined };
function ModelPicker({ value, onChange, id, invalid, describedBy }: PickerShared & { value: string; onChange: (value: string) => void }) {
  const { t, tx } = useI18n();
  const picker = useOptionPicker(modelsEndpoint);
  const { known, remember } = useChosenOption(modelsEndpoint, value, picker);
  const fallbackId = value && known?.value !== value && !picker.options.some(option => option.value === value) ? value : undefined;
  return <><div title={fallbackId}><Combobox id={id} options={picker.options} getLabel={id => known?.value === id ? known.label : shortId(id)} loading={picker.loading} hasMore={picker.hasMore} onLoadMore={picker.loadMore} moreLabel={tx(commonMessages.loadMoreOf(tx(itemMessages.modelOptions)))} value={value || null} filterOptions={false}
    onChange={next => { remember(picker.options.find(o => o.value === next) ?? null); onChange(next); }} onSearchChange={picker.setSearch}
    placeholder={tx(commonMessages.select(tx(commonMessages.model)))} searchPlaceholder={tx(modelsMessages.searchPlaceholder)} listboxLabel={tx(modelsMessages.list)}
    emptyContent={picker.emptySearch ? <MissingModelRegistration emptyText={tx(catalogMessages.noResults)} /> : undefined}
    emptyText={picker.answer ? '' : picker.loading ? t('loading') : tx(catalogMessages.noResults)} aria-invalid={invalid} aria-describedby={describedBy} /></div>
    {picker.answer && !picker.emptySearch && <OutcomeView response={picker.answer} onRetry={picker.retry} compact emptyText={tx(catalogMessages.noResults)}>{() => null}</OutcomeView>}</>;
}
/** Active SW versions of one model; keyed by the model by the caller, so a model change starts a fresh list. */
function SoftwarePicker({ modelId, value, onChange, id, invalid, describedBy }: PickerShared & { modelId: string; value: string; onChange: (value: string) => void }) {
  const { t, tx } = useI18n();
  const picker = useOptionPicker(softwareVersionsEndpoint, true, [{ id: 'modelId', op: 'in', value: [modelId] }]);
  const { known, remember } = useChosenOption(softwareVersionsEndpoint, value, picker);
  const fallbackId = value && known?.value !== value && !picker.options.some(option => option.value === value) ? value : undefined;
  return <><div title={fallbackId}><Combobox id={id} options={picker.options} getLabel={id => known?.value === id ? known.label : shortId(id)} loading={picker.loading} hasMore={picker.hasMore} onLoadMore={picker.loadMore} moreLabel={tx(commonMessages.loadMoreOf(tx(itemMessages.softwareOptions)))} value={value || null} filterOptions={false}
    onChange={next => { remember(picker.options.find(o => o.value === next) ?? null); onChange(next); }} onSearchChange={picker.setSearch}
    placeholder={tx(commonMessages.select(tx(commonMessages.swVersion)))} searchPlaceholder={tx(itemMessages.searchVersions)} listboxLabel={tx(modelsMessages.swList)}
    emptyText={picker.answer ? '' : picker.loading ? t('loading') : tx(itemMessages.noActiveSoftware)} aria-invalid={invalid} aria-describedby={describedBy} /></div>
    {picker.answer && <OutcomeView response={picker.answer} onRetry={picker.retry} compact emptyText={tx(itemMessages.noActiveSoftware)}>{() => null}</OutcomeView>}</>;
}

/** 소유 종류 (모델 | SW 버전) → 모델 → (SW 버전). Changing the model clears the SW version; switching to 모델 drops it. */
export function OwnerPicker({ uid, form, onChange, error }: { uid: string; form: Pick<WriteForm, 'ownerKind' | 'modelId' | 'softwareId'>; onChange: (patch: Partial<WriteForm>) => void; error: string | undefined }) {
  const { tx } = useI18n();
  const describedBy = error ? `${uid}-owner-error` : undefined;
  return <Field id={`${uid}-owner`} label={tx(itemMessages.ownerTarget)} required error={error} hint={tx(itemMessages.oneOwner)}>
    <div className="grid gap-2">
      <RadioGroup appearance="segmented" aria-label={tx(itemMessages.ownerKind)} value={form.ownerKind} onValueChange={next => onChange({ ownerKind: next === 'software' ? 'software' : 'model', softwareId: '' })}>
        <RadioGroupItem appearance="segmented" value="model">{tx(commonMessages.model)}</RadioGroupItem>
        <RadioGroupItem appearance="segmented" value="software">{tx(commonMessages.swVersion)}</RadioGroupItem>
      </RadioGroup>
      <ModelPicker id={`${uid}-owner`} value={form.modelId} onChange={modelId => onChange({ modelId, softwareId: '' })} invalid={error !== undefined} describedBy={describedBy} />
      {form.ownerKind === 'software' && (form.modelId === '' ? <p className="text-xs text-text-muted">{tx(itemMessages.chooseModelFirst)}</p>
        : <SoftwarePicker key={form.modelId} id={`${uid}-owner-sw`} modelId={form.modelId} value={form.softwareId} onChange={softwareId => onChange({ softwareId })} invalid={error !== undefined} describedBy={describedBy} />)}
    </div>
  </Field>;
}

export function EvidenceEditor({ uid, rows, onChange, errors }: { uid: string; rows: EvidenceRow[]; onChange: (rows: EvidenceRow[]) => void; errors: Record<string, string> }) {
  const { lang, tx } = useI18n();
  const patch = (i: number, change: Partial<EvidenceRow>) => onChange(rows.map((row, at) => (at === i ? { ...row, ...change } : row)));
  const text = (i: number, field: Exclude<keyof EvidenceRow, 'file'>, label: string, required = false) => {
    const key = evidenceKey(i, field), id = `${uid}-ev-${i}-${field}`;
    return <Field key={field} id={id} label={label} required={required} error={errors[key]}>
      <Input id={id} value={rows[i]![field]} onChange={e => patch(i, { [field]: e.target.value })} aria-invalid={errors[key] !== undefined} aria-describedby={errors[key] ? `${id}-error` : undefined} />
    </Field>;
  };
  // Field, row and list errors are tied to their control or group (#2574 C2): no live role, focus on the first invalid input announces them.
  const listErrorId = `${uid}-ev-list-error`, rowErrorId = (i: number) => `${uid}-ev-${i}-error`;
  return <div role="group" aria-label={tx(itemMessages.evidencePointers)} aria-describedby={errors['evidenceList'] ? listErrorId : undefined} className="grid gap-2">
    {errors['evidenceList'] && <p id={listErrorId} className="text-xs text-text-danger-label">{errors['evidenceList']}</p>}
    {rows.map((row, i) => <fieldset key={i} aria-describedby={errors[`evidence.${i}`] ? rowErrorId(i) : undefined} className="grid gap-2 rounded-md border border-border-subtle bg-surface-card p-3">
      <legend className="flex items-center gap-2 px-1 text-xs font-semibold text-text-secondary">{tx(itemMessages.evidenceNumber(i + 1))}
        <Button type="button" variant="ghost" size="icon-sm" aria-label={tx(itemMessages.removeEvidence(i + 1))} onClick={() => onChange(rows.filter((_, at) => at !== i))}><X className="size-3.5" aria-hidden /></Button>
      </legend>
      {errors[`evidence.${i}`] && <p id={rowErrorId(i)} className="text-xs text-text-danger-label">{errors[`evidence.${i}`]}</p>}
      {row.file ? <CarriedFileField id={`${uid}-ev-${i}-file`} row={row} file={row.file} errorId={errors[`evidence.${i}`] ? rowErrorId(i) : undefined} /> : <>
      <Field id={`${uid}-ev-${i}-sourceKind`} label={tx(itemMessages.sourceKind)} error={errors[evidenceKey(i, 'sourceKind')]}>
        <Select value={row.sourceKind} onValueChange={next => patch(i, { sourceKind: next as EvidenceSourceKind })}>
          <SelectTrigger appearance="field" id={`${uid}-ev-${i}-sourceKind`} aria-invalid={errors[evidenceKey(i, 'sourceKind')] !== undefined} aria-describedby={errors[evidenceKey(i, 'sourceKind')] ? `${uid}-ev-${i}-sourceKind-error` : undefined}><SelectValue placeholder={tx(itemMessages.chooseKind)} /></SelectTrigger>
          <SelectContent>{EVIDENCE_SOURCE_KINDS.filter(kind => kind !== 'attachment' || row.sourceKind === kind).map(kind => <SelectItem key={kind} value={kind}>{evidenceKindLabel(kind, lang)}</SelectItem>)}</SelectContent>
        </Select>
      </Field>
      <div className="grid grid-cols-2 gap-2">{text(i, 'sourceOwner', tx(itemMessages.sourceOwner), true)}{text(i, 'sourceRef', tx(itemMessages.reference), true)}</div>
      <div className="grid grid-cols-3 gap-2">{text(i, 'sourceVersion', tx(modelsMessages.version))}{text(i, 'contentHash', tx(itemMessages.hash))}{text(i, 'locator', tx(itemMessages.location))}</div>
      {text(i, 'note', tx(commonMessages.note))}
      </>}
    </fieldset>)}
    <div><Button type="button" size="sm" variant="secondary" disabled={rows.length >= ITEM_LIMITS.evidence} onClick={() => onChange([...rows, emptyEvidence()])}><Plus className="size-3.5" aria-hidden />{tx(itemMessages.addEvidence)}</Button>
      <span className="ml-2 text-xs text-text-muted">{rows.length}/{ITEM_LIMITS.evidence}</span></div>
  </div>;
}

/**
 * A carried `attachment` pointer (#3808 f): the cited file (or «삭제된 파일», never its name once gone) and its rows, read-only; the row is
 * sent as read. Its row message (a file that left the Item) is tied here, so the submit focuses this control.
 */
function CarriedFileField({ id, row, file, errorId }: { id: string; row: EvidenceRow; file: NonNullable<EvidenceRow['file']>; errorId: string | undefined }) {
  const { tx } = useI18n();
  return <Field id={id} label={tx(itemMessages.attachmentEvidence)} hint={row.locator === '' ? undefined : rowsText(row.locator, tx)}>
    <Input id={id} readOnly value={file.state === 'active' ? file.name : tx(itemMessages.deletedFile)} aria-invalid={errorId !== undefined} aria-describedby={errorId} />
  </Field>;
}

/** Another way out of a drawer than closing it (a tab that unmounts the form, a view that replaces the drawer), with its own question. */
export type GuardedLeave = { run: () => void; title: string; message: string; confirmLabel: string };

/** The guard's copy in the user's language; the Item drawers and the catalog drawer pass it to `useCloseGuard`. */
export const closeGuardCopy = (t: (key: Key) => string, tx: (text: Text) => string) => ({
  title: tx(catalogMessages.closeTitle),
  message: tx(catalogMessages.closeMessage),
  confirmLabel: t('close'),
  cancelLabel: tx(catalogMessages.keepEditing),
});

/**
 * Closing a drawer with unsaved input asks first. `request` is what Escape, the close button and 취소 call; `force` closes without asking
 * (after a save); `leave` asks the same way before another exit that drops the form (#1542). The form reports whether it differs from its
 * start through `markDirty`; `dialog` is rendered once beside the drawer.
 */
export function useCloseGuard(onClose: () => void, copy: {
  title: string; message: string; confirmLabel: string; cancelLabel: string;
}) {
  const dirty = useRef(false);
  const [isDirty, setDirty] = useState(false);
  const [releasedAction, setReleasedAction] = useState<(() => void) | null>(null);
  // Drop the address guard in a commit before a confirmed close or successful save writes the address.
  const release = (run: () => void) => { dirty.current = false; setDirty(false); setReleasedAction(() => run); };
  useEffect(() => { releasedAction?.(); }, [releasedAction]);
  const discardRef = useRef<(() => void) | null>(null);
  const setDiscard = useCallback((discard: () => void) => { discardRef.current = discard; return () => { discardRef.current = null; }; }, []);
  const [asking, setAsking] = useState<GuardedLeave | 'close' | null>(null);
  const closeRef = useRef(onClose);
  useEffect(() => { closeRef.current = onClose; });
  const closing: GuardedLeave = {
    run: () => closeRef.current(),
    title: copy.title,
    message: copy.message,
    confirmLabel: copy.confirmLabel,
  };
  const leave = useCallback((next: GuardedLeave) => { if (dirty.current) setAsking(next); else next.run(); }, []);
  const request = () => { if (dirty.current) setAsking('close'); else closing.run(); };
  const prompt = asking === 'close' ? closing : asking;
  const dialog = <DirtyConfirmation open={asking !== null} title={prompt?.title ?? closing.title} message={prompt?.message ?? closing.message} confirmLabel={prompt?.confirmLabel ?? closing.confirmLabel} cancelLabel={copy.cancelLabel}
    onCancel={() => setAsking(null)} onConfirm={() => { const next = prompt; setAsking(null); release(() => { discardRef.current?.(); next?.run(); }); }} />;
  const markDirty = useCallback((value: boolean) => { dirty.current = value; setDirty(value); }, []);
  return { dirty: isDirty, released: releasedAction !== null, release, markDirty, setDiscard, request, leave, force: () => release(() => { discardRef.current?.(); closeRef.current(); }), dialog };
}

/** Whether `value` differs from what it was when the form first mounted; reports each change to `markDirty`. */
export function useDirtyReport(value: unknown, markDirty: (dirty: boolean) => void, initial: unknown = value): void {
  const [start] = useState(() => JSON.stringify(initial));
  const now = JSON.stringify(value) !== start;
  useEffect(() => { markDirty(now); }, [now, markDirty]);
}

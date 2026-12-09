import { useState, type ComponentType, type RefObject } from 'react';
import { Button, DatePicker, FormField, Input, Textarea, useImeEnterGuard, useValidatedSubmit, type ValidationErrors } from '@ap/ui';
import { randomUuidV4 } from '../../lib/api/idempotency';
import { REASON_TEXT, type Model, type Params, type ProjectOwnerInput, type ProjectSoftwarePickerProps, type ScreenProps, type SoftwareChoice, type WriteResult } from './contracts';
import { Choice, writeFailure, WriteError } from './presentation';
import { formText, sharedText, writeErrorText } from './messages';
import { useHostText } from '../../lib/host/host-text';

/** Field values keyed like the controls that show their errors; sample rows use `sampleKey`. */
type LifecycleFields = Record<string, string>;
const SHA256 = /^[a-fA-F0-9]{64}$/;
const TARGET_DATE_OFFSETS = [1, 7, 30] as const;

function targetDateAfter(days: number): string {
  const date = new Date();
  date.setDate(date.getDate() + days);
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

const REASON_FORMS = ['projectSetStage', 'projectReopen', 'requestCancel'];
const sampleKey = (part: 'fileRef' | 'sha256', rowId: string) => `${part}:${rowId}`;
/** Submit-time errors of one lifecycle form (#2574); `sampleIds` gives the sample rows in their shown order. */
function validateLifecycle(name: string, fields: LifecycleFields, sampleIds: readonly string[]): ValidationErrors<LifecycleFields> {
  const errors: ValidationErrors<LifecycleFields> = {};
  const blank = (key: string) => !(fields[key] ?? '').trim();
  if (blank('ownerActorId')) {
    if (name === 'projectCreate') errors.ownerActorId = 'ownerSelectionRequired';
    if (name === 'projectUpdate') errors.ownerActorId = 'ownerRequired';
  }
  if (REASON_FORMS.includes(name) && blank('reason')) errors.reason = 'reasonRequired';
  if (name === 'roundOpen') {
    if (blank('sourceOwner')) errors.sourceOwner = 'sourceOwnerRequired';
    for (const rowId of sampleIds) {
      if (blank(sampleKey('fileRef', rowId))) errors[sampleKey('fileRef', rowId)] = 'sampleLocationRequired';
      if (!SHA256.test(fields[sampleKey('sha256', rowId)] ?? '')) errors[sampleKey('sha256', rowId)] = 'sampleShaMalformed';
    }
  }
  return errors;
}

/** Form lifetime is keyed by subject/action by the caller; failed and conflicting writes retain the draft. */
export function LifecycleForm({ api, ui, name, title, initial, version, model, projectOwner, ProjectSoftwarePicker, returnFocusRef, onClose, onSuccess }: Pick<ScreenProps, 'api' | 'ui'> & { name: string; title: string; initial: Params; version?: string; model?: Model; projectOwner?: ProjectOwnerInput | undefined; ProjectSoftwarePicker?: ComponentType<ProjectSoftwarePickerProps> | undefined; returnFocusRef?: RefObject<HTMLElement | null>; onClose(): void; onSuccess?(result: WriteResult): void }) {
  const { lang, tx } = useHostText();
  const ime = useImeEnterGuard();
  const action = api.useAction(name);
  const [values, setValues] = useState(initial);
  const [owner, setOwner] = useState(() => projectOwner?.initialOptions.length === 1 ? projectOwner.initialOptions[0] ?? null : null);
  const [software, setSoftware] = useState<SoftwareChoice | null>(null);
  const [dateValid, setDateValid] = useState(true);
  const [dateRevision, setDateRevision] = useState(0);
  const [files, setFiles] = useState(() => [{ id: randomUuidV4(), fileRef: '', sha256: '' }]);
  const [result, setResult] = useState<WriteResult | null>(null);
  const locked = action.pending || result?.outcome === 'unknown' || result?.outcome === 'error';
  const fields: LifecycleFields = Object.fromEntries([
    ...Object.entries(values).map(([key, value]) => [key, String(value ?? '')]),
    ...(name === 'projectCreate' ? [['ownerActorId', owner?.userId ?? '']] : []),
    ...files.flatMap(f => [[sampleKey('fileRef', f.id), f.fileRef], [sampleKey('sha256', f.id), f.sha256]]),
  ]);
  const { errors, handleSubmit, clearError, setServerErrors } = useValidatedSubmit<LifecycleFields>({
    validate: current => ({
      ...validateLifecycle(name, current, files.map(f => f.id)),
      ...(name === 'projectCreate' && !dateValid ? { targetDate: tx(formText.targetDateInvalid) } : {}),
    }),
    onValid: () => { void submit(); },
  });
  const fieldError = (code: string | undefined) => {
    if (code === 'ownerRequired' || code === 'ownerSelectionRequired' || code === 'reasonRequired' || code === 'sourceOwnerRequired' || code === 'sampleLocationRequired' || code === 'sampleShaMalformed') return tx(formText[code]);
    return code;
  };
  const change = (key: string, value: string) => { setValues(v => ({ ...v, [key]: value })); clearError(key); };
  const setSample = (i: number, part: 'fileRef' | 'sha256', value: string) => { setFiles(old => old.map((x, n) => n === i ? { ...x, [part]: value } : x)); const row = files[i]; if (row) clearError(sampleKey(part, row.id)); };
  const input = (key: string, label: string, required = true, type = 'text') => <FormField key={key} id={`lifecycle-${key}`} label={label} required={required} requiredMark="text" requiredText={tx(sharedText.requiredMark)} error={fieldError(errors[key])}>{control => <Input {...control} inputSize="toolbar" type={type} value={String(values[key] ?? '')} onChange={e => change(key, e.target.value)} disabled={locked} />}</FormField>;
  function applyResult(next: WriteResult) {
    const formErrors: ValidationErrors<LifecycleFields> = {};
    const unmapped = next.fieldErrors.filter(({ path, code }) => {
      const [field] = path;
      if (name !== 'projectCreate' || path.length !== 1 || (field !== 'targetDate' && field !== 'softwareId')) return true;
      formErrors[field] = tx(REASON_TEXT[code] ?? writeErrorText.reasons[code] ?? writeErrorText.defaultReason);
      return false;
    });
    if (Object.keys(formErrors).length) setServerErrors(formErrors);
    setResult({ ...next, fieldErrors: unmapped });
    if (next.outcome === 'ok') { onSuccess?.(next); onClose(); }
  }
  async function submit() {
    let payload = values;
    if (name === 'projectCreate' || name === 'projectUpdate') payload = { ...values, ...(values.softwareId ? {} : { softwareId: null }), targetDate: values.targetDate || null };
    if (name === 'projectCreate') payload = { ...payload, ownerActorId: owner?.userId, softwareId: software?.id ?? null };
    if (name === 'roundOpen') payload = { projectId: values.projectId, sampleSet: { sourceOwner: values.sourceOwner, files: files.map((f, i) => ({ fileRef: f.fileRef, sha256: f.sha256, order: i + 1 })) }, ...(values.note ? { note: values.note } : {}) };
    try {
      const next = await action.run(payload, version ? { expectedVersion: version } : undefined);
      applyResult(next);
    } catch (cause) { const failure = writeFailure(cause); if (failure) setResult(failure); }
  }
  const ownerField = {
    id: 'lifecycle-ownerActorId', label: tx(formText.owner), value: owner, required: true, disabled: locked,
    error: fieldError(errors.ownerActorId),
    onChange: (person: typeof owner) => { setOwner(person); clearError('ownerActorId'); },
  };
  const createOwnerField = projectOwner ? <projectOwner.Picker {...ownerField} search={projectOwner.search}
    initialOptions={projectOwner.initialOptions} initialOptionsLabel={projectOwner.initialOptionsLabel} /> : <FormField id={ownerField.id} label={ownerField.label}
    required requiredMark="text" requiredText={tx(sharedText.requiredMark)} error={ownerField.error} hint={tx(formText.ownerSearchUnavailable)}>
    {control => <Input {...control} inputSize="toolbar" disabled />}
  </FormField>;
  const createSoftwareField = ProjectSoftwarePicker && model ? <ProjectSoftwarePicker
    modelId={model.id} id="lifecycle-softwareId" label={tx(formText.softwareVersion)} placeholder={tx(formText.softwareVersionPlaceholder)} value={software}
    disabled={locked} error={errors.softwareId} onChange={next => { setSoftware(next); clearError('softwareId'); }} /> : null;
  const createTargetDateField = <FormField id="lifecycle-targetDate" label={tx(formText.targetDate)} error={errors.targetDate}>
    {control => <div className="grid gap-1.5">
      <div className="flex flex-wrap gap-1.5">
        {TARGET_DATE_OFFSETS.map(days => <Button key={days} type="button" size="sm" variant="secondary"
          disabled={locked} onClick={() => {
            const value = targetDateAfter(days);
            // Reapply an unchanged date when invalid typing left a different draft in DatePicker.
            if (!dateValid && values.targetDate === value) setDateRevision(revision => revision + 1);
            change('targetDate', value);
          }}>{tx(formText.targetDateOffset(days))}</Button>)}
      </div>
      <DatePicker {...control} key={dateRevision} value={String(values.targetDate ?? '')} locale={lang}
        messages={{
          open: tx(formText.openCalendar), clear: tx(formText.clearDate),
          previous: tx(formText.previousMonth), next: tx(formText.nextMonth), invalid: tx(formText.targetDateInvalid),
        }}
        disabled={locked} showValidation={Boolean(errors.targetDate)} onValidityChange={setDateValid}
        onChange={value => change('targetDate', value ?? '')} />
    </div>}
  </FormField>;
  const body = <form noValidate={name === 'projectCreate'} onKeyDown={ime.onKeyDown} onCompositionStart={ime.onCompositionStart} onCompositionEnd={ime.onCompositionEnd} className="grid gap-4 break-keep" onSubmit={handleSubmit(fields)}>
    {name === 'projectCreate' && <>
      <p className="text-sm">{model?.code} · {model?.name}</p>
      <Choice label={tx(formText.projectKind)} value={String(values.kind)} onChange={v => change('kind', v)}
        options={[[ 'new', tx(formText.kindNew) ], ['redevelopment', tx(formText.kindRedevelopment)]]} disabled={locked} />
      {createOwnerField}
      {createSoftwareField}
      {createTargetDateField}
    </>}
    {name === 'projectUpdate' && <>
      <p className="text-sm">{model?.code} · {model?.name}</p>
      {input('ownerActorId', tx(formText.ownerActorId))}
      {input('softwareId', tx(formText.softwareId), false)}
      {input('targetDate', tx(formText.targetDate), false, 'date')}
    </>}
    {name === 'roundOpen' ? <><p className="text-xs text-text-secondary">{tx(formText.roundOpenNote)}</p>{input('sourceOwner', tx(formText.sourceOwner))}
      <fieldset disabled={locked} className="grid gap-3"><legend className="mb-2 text-sm">{tx(formText.sampleOrder)}</legend>{files.map((f, i) => <div key={f.id} className="grid gap-2 border-t border-border-subtle pt-3"><FormField id={`file-ref-${i}`} label={tx(formText.sampleLocation(i + 1))} required requiredMark="text" requiredText={tx(sharedText.requiredMark)} error={fieldError(errors[sampleKey('fileRef', f.id)])}>{control => <Input {...control} inputSize="toolbar" value={f.fileRef} onChange={e => setSample(i, 'fileRef', e.target.value)} />}</FormField><FormField id={`file-sha-${i}`} label={tx(formText.sampleSha(i + 1))} required requiredMark="text" requiredText={tx(sharedText.requiredMark)} error={fieldError(errors[sampleKey('sha256', f.id)])}>{control => <Input {...control} inputSize="toolbar" value={f.sha256} onChange={e => setSample(i, 'sha256', e.target.value)} />}</FormField><div className="flex gap-2"><Button type="button" variant="secondary" size="toolbar" disabled={i === 0} onClick={() => setFiles(old => { const next = [...old]; const current = next[i], previous = next[i - 1]; if (current && previous) { next[i - 1] = current; next[i] = previous; } return next; })}>{tx(formText.moveUp)}</Button><Button type="button" variant="secondary" size="toolbar" disabled={files.length === 1} onClick={() => setFiles(old => old.filter((_, n) => n !== i))}>{tx(formText.removeSample)}</Button></div></div>)}<Button type="button" variant="secondary" size="toolbar" onClick={() => setFiles(old => [...old, { id: randomUuidV4(), fileRef: '', sha256: '' }])}>{tx(formText.addSample)}</Button></fieldset>{input('note', tx(formText.note), false)}</> : null}
    {REASON_FORMS.includes(name) ? <FormField id="lifecycle-reason" label={tx(formText.reason)} required requiredMark="text" requiredText={tx(sharedText.requiredMark)} error={fieldError(errors.reason)}>{control => <Textarea {...control} maxLength={2000} value={String(values.reason ?? '')} disabled={locked} onChange={e => change('reason', e.target.value)} />}</FormField> : null}
    {name === 'roundClose' ? <p className="text-sm">{tx(formText.roundCloseNote)}</p> : null}
    <WriteError result={result} onRetry={() => { void result?.retry?.().then(applyResult).catch(cause => { const failure = writeFailure(cause); if (failure) setResult(failure); }); }} />
    <div className="flex justify-end gap-2"><Button type="button" variant="secondary" size="toolbar" disabled={action.pending} onClick={onClose}>{tx(formText.close)}</Button><Button type="submit" variant="primary" size="toolbar" disabled={locked}>{action.pending ? tx(formText.saving) : title}</Button></div>
  </form>;
  return ui.drawer({ title, body, ...(returnFocusRef ? { returnFocusRef } : {}), requestClose: () => { if (!action.pending) onClose(); } });
}

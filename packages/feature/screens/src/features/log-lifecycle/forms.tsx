import { useState, type ReactNode, type RefObject } from 'react';
import { Button, FormField, Input, Textarea, useFormSurface, type ValidationErrors } from '@ap/ui';
import { randomUuidV4 } from '../../lib/api/idempotency';
import { type Model, type Params, type ScreenProps, type WriteResult } from './contracts';
import { formatModelLabel, writeFailure, WriteError } from './presentation';
import { formText, sharedText } from './messages';
import { useHostText } from '../../lib/host/host-text';

/** Field values keyed like the controls that show their errors; sample rows use `sampleKey`. */
type LifecycleFields = Record<string, string>;
const SHA256 = /^[a-fA-F0-9]{64}$/;
const REASON_FORMS = ['projectSetStage', 'projectReopen', 'requestCancel'];
const sampleKey = (part: 'fileRef' | 'sha256', rowId: string) => `${part}:${rowId}`;
/** Submit-time errors of one lifecycle form (#2574); `sampleIds` gives the sample rows in their shown order. */
function validateLifecycle(name: string, fields: LifecycleFields, sampleIds: readonly string[]): ValidationErrors<LifecycleFields> {
  const errors: ValidationErrors<LifecycleFields> = {};
  const blank = (key: string) => !(fields[key] ?? '').trim();
  if (blank('ownerActorId')) {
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
export function LifecycleForm({ api, ui, name, title, initial, version, model, returnFocusRef, onClose, onSuccess, suspended = false, canDispatch, isCurrent, readNotice, leaves }: Pick<ScreenProps, 'api' | 'ui'> & { name: string; title: string; initial: Params; version?: string | undefined; model?: Model; returnFocusRef?: RefObject<HTMLElement | null>; onClose(): void; onSuccess?(result: WriteResult): void; suspended?: boolean; canDispatch?(): boolean; isCurrent?(): boolean; readNotice?: ReactNode; /** `'path'` for a form that stays open while the page's own keys change. */ leaves?: 'path' }) {
  const { tx } = useHostText();
  const action = api.useAction(name);
  const [values, setValues] = useState(initial);
  const [opened] = useState(initial);
  const [edited, setEdited] = useState<ReadonlySet<string>>(() => new Set());
  const [files, setFiles] = useState(() => [{ id: randomUuidV4(), fileRef: '', sha256: '' }]);
  const [result, setResult] = useState<WriteResult | null>(null);
  const inactive = suspended || action.pending;
  const locked = inactive || result?.outcome === 'unknown' || result?.outcome === 'error';
  const fields: LifecycleFields = Object.fromEntries([
    ...Object.entries(values).map(([key, value]) => [key, String(value ?? '')]),
    ...files.flatMap(f => [[sampleKey('fileRef', f.id), f.fileRef], [sampleKey('sha256', f.id), f.sha256]]),
  ]);
  const surface = useFormSurface<LifecycleFields>({
    values: fields,
    dirty: Object.entries(values).some(([key, value]) => String(value ?? '').trim() !== String(opened[key] ?? '').trim())
      || files.some(f => f.fileRef.trim() !== '' || f.sha256.trim() !== ''),
    validate: current => validateLifecycle(name, current, files.map(f => f.id)),
    onSubmit: () => submit(),
    onClose,
    leaves,
    modal: true,
  });
  const { errors, clearError } = surface;
  const fieldError = (code: string | undefined) => {
    if (code === 'ownerRequired' || code === 'ownerSelectionRequired' || code === 'reasonRequired' || code === 'sourceOwnerRequired' || code === 'sampleLocationRequired' || code === 'sampleShaMalformed') return tx(formText[code]);
    return code;
  };
  const change = (key: string, value: string) => {
    setEdited(old => old.has(key) ? old : new Set([...old, key]));
    setValues(v => ({ ...v, [key]: value }));
    clearError(key);
  };
  const setSample = (i: number, part: 'fileRef' | 'sha256', value: string) => { setFiles(old => old.map((x, n) => n === i ? { ...x, [part]: value } : x)); const row = files[i]; if (row) clearError(sampleKey(part, row.id)); };
  const input = (key: string, label: string, required = true, type = 'text') => <FormField key={key} id={`lifecycle-${key}`} label={label} required={required} requiredMark="text" requiredText={tx(sharedText.requiredMark)} error={fieldError(errors[key])}>{control => <Input {...control} inputSize="toolbar" type={type} value={suspended && name === 'projectUpdate' && !edited.has(key) ? '' : String(values[key] ?? '')} onChange={e => change(key, e.target.value)} disabled={locked} />}</FormField>;
  function applyResult(next: WriteResult) {
    if (isCurrent?.() === false) return;
    setResult(next);
    if (next.outcome === 'ok') { surface.markSaved(); onSuccess?.(next); onClose(); }
  }
  async function submit() {
    if (locked || canDispatch?.() === false) return;
    let payload = values;
    if (name === 'projectUpdate') payload = { ...values, ...(values.softwareId ? {} : { softwareId: null }), targetDate: values.targetDate || null };
    if (name === 'roundOpen') payload = { projectId: values.projectId, sampleSet: { sourceOwner: values.sourceOwner, files: files.map((f, i) => ({ fileRef: f.fileRef, sha256: f.sha256, order: i + 1 })) }, ...(values.note ? { note: values.note } : {}) };
    try {
      const next = await action.run(payload, version ? { expectedVersion: version } : undefined);
      applyResult(next);
    } catch (cause) { const failure = writeFailure(cause); if (failure && isCurrent?.() !== false) setResult(failure); }
  }
  const body = <><form {...surface.formProps} className="grid gap-4 break-keep">
    {name === 'projectUpdate' && <>
      <p className="text-sm">{formatModelLabel(model?.code, model?.name)}</p>

      {input('ownerActorId', tx(formText.ownerActorId))}
      {input('softwareId', tx(formText.softwareId), false)}
      {input('targetDate', tx(formText.targetDate), false, 'date')}
    </>}
    {name === 'roundOpen' ? <><p className="text-xs text-text-secondary">{tx(formText.roundOpenNote)}</p>{input('sourceOwner', tx(formText.sourceOwner))}
      <fieldset disabled={locked} className="grid gap-3"><legend className="mb-2 text-sm">{tx(formText.sampleOrder)}</legend>{files.map((f, i) => <div key={f.id} className="grid gap-2 border-t border-border-subtle pt-3"><FormField id={`file-ref-${i}`} label={tx(formText.sampleLocation(i + 1))} required requiredMark="text" requiredText={tx(sharedText.requiredMark)} error={fieldError(errors[sampleKey('fileRef', f.id)])}>{control => <Input {...control} inputSize="toolbar" value={f.fileRef} onChange={e => setSample(i, 'fileRef', e.target.value)} />}</FormField><FormField id={`file-sha-${i}`} label={tx(formText.sampleSha(i + 1))} required requiredMark="text" requiredText={tx(sharedText.requiredMark)} error={fieldError(errors[sampleKey('sha256', f.id)])}>{control => <Input {...control} inputSize="toolbar" value={f.sha256} onChange={e => setSample(i, 'sha256', e.target.value)} />}</FormField><div className="flex gap-2"><Button type="button" variant="secondary" size="toolbar" disabled={i === 0} onClick={() => setFiles(old => { const next = [...old]; const current = next[i], previous = next[i - 1]; if (current && previous) { next[i - 1] = current; next[i] = previous; } return next; })}>{tx(formText.moveUp)}</Button><Button type="button" variant="secondary" size="toolbar" disabled={files.length === 1} onClick={() => setFiles(old => old.filter((_, n) => n !== i))}>{tx(formText.removeSample)}</Button></div></div>)}<Button type="button" variant="secondary" size="toolbar" onClick={() => setFiles(old => [...old, { id: randomUuidV4(), fileRef: '', sha256: '' }])}>{tx(formText.addSample)}</Button></fieldset>{input('note', tx(formText.note), false)}</> : null}
    {REASON_FORMS.includes(name) ? <FormField id="lifecycle-reason" label={tx(formText.reason)} required requiredMark="text" requiredText={tx(sharedText.requiredMark)} error={fieldError(errors.reason)}>{control => <Textarea {...control} maxLength={2000} value={String(values.reason ?? '')} disabled={locked} onChange={e => change('reason', e.target.value)} />}</FormField> : null}
    {name === 'roundClose' ? <p className="text-sm">{tx(formText.roundCloseNote)}</p> : null}
    {readNotice}
    <WriteError result={result} retryDisabled={inactive} onRetry={() => { if (!inactive && canDispatch?.() !== false) void result?.retry?.().then(applyResult).catch(cause => { const failure = writeFailure(cause); if (failure && isCurrent?.() !== false) setResult(failure); }); }} />
    <div className="flex justify-end gap-2"><Button type="button" variant="secondary" size="toolbar" disabled={action.pending} onClick={() => surface.requestExit()}>{tx(formText.close)}</Button><Button type="submit" variant="primary" size="toolbar" disabled={locked}>{action.pending ? tx(formText.saving) : title}</Button></div>
  </form>{surface.confirmation}</>;
  return ui.drawer({ draft: true, title, body, ...(returnFocusRef ? { returnFocusRef } : {}), requestClose: () => { if (!action.pending) surface.requestExit(); } });
}

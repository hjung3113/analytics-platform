import { useState, type RefObject } from 'react';
import { Button, FormField, Input, Textarea, useImeEnterGuard, useValidatedSubmit, type ValidationErrors } from '@ap/ui';
import { randomUuidV4 } from '../../lib/api/idempotency';
import type { Model, Params, ScreenProps, WriteResult } from './contracts';
import { Choice, writeFailure, WriteError } from './presentation';
import { formText, sharedText } from './messages';
import { useHostText } from '../../lib/host/host-text';
import { readWriteLookVariant } from '../../lib/host/write-look-variant';

/** Field values keyed like the controls that show their errors; sample rows use `sampleKey`. */
type LifecycleFields = Record<string, string>;
const SHA256 = /^[a-fA-F0-9]{64}$/;
const REASON_FORMS = ['projectSetStage', 'projectReopen', 'requestCancel'];
const sampleKey = (part: 'fileRef' | 'sha256', rowId: string) => `${part}:${rowId}`;
/** Submit-time errors of one lifecycle form (#2574); `sampleIds` gives the sample rows in their shown order. */
function validateLifecycle(name: string, fields: LifecycleFields, sampleIds: readonly string[]): ValidationErrors<LifecycleFields> {
  const errors: ValidationErrors<LifecycleFields> = {};
  const blank = (key: string) => !(fields[key] ?? '').trim();
  if ((name === 'projectCreate' || name === 'projectUpdate') && blank('ownerActorId')) errors.ownerActorId = 'ownerRequired';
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
export function LifecycleForm({ api, ui, name, title, initial, version, model, returnFocusRef, onClose, onSuccess }: Pick<ScreenProps, 'api' | 'ui'> & { name: string; title: string; initial: Params; version?: string; model?: Model; returnFocusRef?: RefObject<HTMLElement | null>; onClose(): void; onSuccess?(result: WriteResult): void }) {
  const { tx } = useHostText();
  const ime = useImeEnterGuard();
  const action = api.useAction(name);
  const [values, setValues] = useState(initial);
  const [files, setFiles] = useState(() => [{ id: randomUuidV4(), fileRef: '', sha256: '' }]);
  const [look] = useState(readWriteLookVariant);
  const [orderDraft, setOrderDraft] = useState<{ numbers: number[]; hasErrors: boolean }>({ numbers: [], hasErrors: false });
  const explicitOrder = orderDraft.numbers.length > 0;
  const completeOrder = orderDraft.numbers.length === files.length
    && new Set(orderDraft.numbers).size === files.length
    && orderDraft.numbers.every(number => number <= files.length);
  const orderInvalid = orderDraft.hasErrors || (explicitOrder && !completeOrder);
  const [result, setResult] = useState<WriteResult | null>(null);
  const locked = action.pending || result?.outcome === 'unknown' || result?.outcome === 'error';
  const fields: LifecycleFields = Object.fromEntries([
    ...Object.entries(values).map(([key, value]) => [key, String(value ?? '')]),
    ...files.flatMap(f => [[sampleKey('fileRef', f.id), f.fileRef], [sampleKey('sha256', f.id), f.sha256]]),
  ]);
  const { errors, handleSubmit, clearError } = useValidatedSubmit<LifecycleFields>({ validate: current => {
    const issues = validateLifecycle(name, current, files.map(f => f.id));
    if (name === 'roundOpen' && orderInvalid) issues.sampleOrder = tx(formText.sampleOrderInvalid);
    return issues;
  }, onValid: () => { void submit(); } });
  const fieldError = (code: string | undefined) => {
    if (code === 'ownerRequired' || code === 'reasonRequired' || code === 'sourceOwnerRequired' || code === 'sampleLocationRequired' || code === 'sampleShaMalformed') return tx(formText[code]);
    return code;
  };
  const change = (key: string, value: string) => { setValues(v => ({ ...v, [key]: value })); clearError(key); };
  const setSample = (i: number, part: 'fileRef' | 'sha256', value: string) => { setFiles(old => old.map((x, n) => n === i ? { ...x, [part]: value } : x)); const row = files[i]; if (row) clearError(sampleKey(part, row.id)); };
  const input = (key: string, label: string, required = true, type = 'text') => <FormField key={key} id={`lifecycle-${key}`} label={label} required={required} requiredMark="text" requiredText={tx(sharedText.requiredMark)} error={fieldError(errors[key])}>{control => <Input {...control} inputSize="toolbar" type={type} value={String(values[key] ?? '')} onChange={e => change(key, e.target.value)} disabled={locked} />}</FormField>;
  async function submit() {
    let payload = values;
    if (name === 'projectCreate' || name === 'projectUpdate') payload = { ...values, ...(values.softwareId ? {} : { softwareId: null }), targetDate: values.targetDate || null };
    if (name === 'roundOpen') {
      const sampleFiles = files.map((file, index) => ({
        fileRef: file.fileRef,
        sha256: file.sha256,
        order: explicitOrder ? orderDraft.numbers.indexOf(index + 1) + 1 : index + 1,
      })).sort((a, b) => a.order - b.order);
      payload = { projectId: values.projectId, sampleSet: { sourceOwner: values.sourceOwner, files: sampleFiles }, ...(values.note ? { note: values.note } : {}) };
    }
    try {
      const next = await action.run(payload, version ? { expectedVersion: version } : undefined);
      setResult(next); if (next.outcome === 'ok') { onSuccess?.(next); onClose(); }
    } catch (cause) { const failure = writeFailure(cause); if (failure) setResult(failure); }
  }
  const body = <form onKeyDown={ime.onKeyDown} onCompositionStart={ime.onCompositionStart} onCompositionEnd={ime.onCompositionEnd} className="grid gap-4 break-keep" onSubmit={handleSubmit(fields)}>
    {name === 'projectCreate' || name === 'projectUpdate' ? <><p className="text-sm">{model?.code} · {model?.name}</p>{name === 'projectCreate' ? <Choice label={tx(formText.projectKind)} value={String(values.kind)} onChange={v => change('kind', v)} options={[[ 'new', tx(formText.kindNew) ], ['redevelopment', tx(formText.kindRedevelopment)]]} disabled={locked} /> : null}{input('ownerActorId', tx(formText.ownerActorId))}{input('softwareId', tx(formText.softwareId), false)}{input('targetDate', tx(formText.targetDate), false, 'date')}</> : null}
    {name === 'roundOpen' ? <><p className="text-xs text-text-secondary">{tx(formText.roundOpenNote)}</p>{input('sourceOwner', tx(formText.sourceOwner))}
      {look && ui.roundSampleOrder && <section className="grid gap-2" aria-label={tx(formText.sampleOrderGrid)}>
        <p className="text-sm font-medium">{tx(formText.sampleOrderGrid)}</p>
        <p className="text-xs text-text-secondary">{tx(formText.sampleOrderHint)}</p>
        {ui.roundSampleOrder({
          pasteFirst: look === 'b', disabled: locked, label: tx(formText.sampleOrder),
          invalidNumber: tx(formText.sampleOrderNumber),
          onChange: (numbers, { hasErrors }) => {
            setOrderDraft({ numbers, hasErrors });
            clearError('sampleOrder');
          },
        })}
        {orderInvalid && !orderDraft.hasErrors && <p role="status" className="text-sm text-accent-danger">{tx(formText.sampleOrderInvalid)}</p>}
      </section>}
      <fieldset disabled={locked} className="grid gap-3"><legend className="mb-2 text-sm">{tx(formText.sampleOrder)}</legend>{files.map((f, i) => <div key={f.id} className="grid gap-2 border-t border-border-subtle pt-3"><FormField id={`file-ref-${i}`} label={tx(formText.sampleLocation(i + 1))} required requiredMark="text" requiredText={tx(sharedText.requiredMark)} error={fieldError(errors[sampleKey('fileRef', f.id)])}>{control => <Input {...control} inputSize="toolbar" value={f.fileRef} onChange={e => setSample(i, 'fileRef', e.target.value)} />}</FormField><FormField id={`file-sha-${i}`} label={tx(formText.sampleSha(i + 1))} required requiredMark="text" requiredText={tx(sharedText.requiredMark)} error={fieldError(errors[sampleKey('sha256', f.id)])}>{control => <Input {...control} inputSize="toolbar" value={f.sha256} onChange={e => setSample(i, 'sha256', e.target.value)} />}</FormField><div className="flex gap-2"><Button type="button" variant="secondary" size="toolbar" disabled={i === 0} onClick={() => setFiles(old => { const next = [...old]; const current = next[i], previous = next[i - 1]; if (current && previous) { next[i - 1] = current; next[i] = previous; } return next; })}>{tx(formText.moveUp)}</Button><Button type="button" variant="secondary" size="toolbar" disabled={files.length === 1} onClick={() => setFiles(old => old.filter((_, n) => n !== i))}>{tx(formText.removeSample)}</Button></div></div>)}<Button type="button" variant="secondary" size="toolbar" onClick={() => setFiles(old => [...old, { id: randomUuidV4(), fileRef: '', sha256: '' }])}>{tx(formText.addSample)}</Button></fieldset>{input('note', tx(formText.note), false)}</> : null}
    {REASON_FORMS.includes(name) ? <FormField id="lifecycle-reason" label={tx(formText.reason)} required requiredMark="text" requiredText={tx(sharedText.requiredMark)} error={fieldError(errors.reason)}>{control => <Textarea {...control} maxLength={2000} value={String(values.reason ?? '')} disabled={locked} onChange={e => change('reason', e.target.value)} />}</FormField> : null}
    {name === 'roundClose' ? <p className="text-sm">{tx(formText.roundCloseNote)}</p> : null}
    <WriteError result={result} onRetry={() => { void result?.retry?.().then(next => { setResult(next); if (next.outcome === 'ok') { onSuccess?.(next); onClose(); } }).catch(cause => { const failure = writeFailure(cause); if (failure) setResult(failure); }); }} />
    <div className="flex justify-end gap-2"><Button type="button" variant="secondary" size="toolbar" disabled={action.pending} onClick={onClose}>{tx(formText.close)}</Button><Button type="submit" variant="primary" size="toolbar" disabled={locked}>{action.pending ? tx(formText.saving) : title}</Button></div>
  </form>;
  return ui.drawer({ title, body, ...(returnFocusRef ? { returnFocusRef } : {}), requestClose: () => { if (!action.pending) onClose(); } });
}

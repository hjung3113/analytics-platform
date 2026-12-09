import { useEffect, useId, useState } from 'react';
import type { ActionResult, ApiResponse, FieldError, Text } from '@ap/contracts';
import { useI18n, useMenuAction, useMenuFetch } from '@ap/kernel';
import { DetailDrawer, OutcomeView } from '@ap/components';
import { Button, Callout, Checkbox, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, useImeEnterGuard, useValidatedSubmit } from '@ap/ui';
import { modelSpecEndpoint, specChangeAdd, specChangeConfirm, specChangeRetire, specChangesEndpoint, SPEC_CHANGE_LIMITS, type SoftwareRow, type SpecChangeAddInput, type SpecChangeKind, type SpecChangeRow, type SpecTargetKind } from '../../endpoints';
import { commonMessages, modelsMessages, specMessages } from '../../messages';
import { ChangeComparison } from './ChangeComparison';
import { targetOf } from './specModel';
import { SpecField, SpecSelect, specFieldErrors, type FieldRoute } from './SpecControls';
/** Change wire errors (a replacement repeats the same shape under `replacement`) land on the editor that owns them. */
const CHANGE_ROUTE: FieldRoute = raw => {
  const path = raw[0] === 'replacement' ? raw.slice(1) : raw, head = path[0] ?? '';
  if (head === 'target' || head === 'targetKind' || head === 'targetKey') return { control: 'target', path: path.slice(1) };
  if (head === 'change' && (path[1] === 'before' || path[1] === 'after')) return { control: path[1], path: path.slice(2) };
  if (head === 'before' || head === 'after' || head === 'note' || head === 'evidenceRef') return { control: head, path: path.slice(1) };
  return null;
};
const JSON_EXAMPLES = {
  module: { target: { module: 'Arm' }, before: { name: 'Arm', parentModule: 'Robot' }, after: { name: 'Arm', parentModule: null } },
  event: { target: { module: 'Arm', event: 'Move' }, before: { name: 'Move', triggerRule: 'on move', detailDocRef: '§1' }, after: { name: 'Move', triggerRule: 'after ready', detailDocRef: '§1' } },
  field: { target: { module: 'Arm', event: 'Move', field: 'pressure' }, before: { name: 'pressure', type: 'float', unit: 'Pa', description: 'Chamber pressure' }, after: { name: 'pressure', type: 'float', unit: 'mbar', description: 'Chamber pressure' } },
  relation: { target: { sourceModule: 'Arm', sourceEvent: 'Move', predicate: 'precedes', targetModule: 'Arm', targetEvent: 'Stop' }, before: { ruleRef: '§1' }, after: { ruleRef: '§2' } },
};
const CHANGE_VALIDATION = {
  invalidJsonObject: specMessages.invalidJsonObject,
  behaviorNoteRequired: specMessages.behaviorNoteRequired,
  noteTooLong: specMessages.noteTooLong,
  evidenceReferenceTooLong: specMessages.evidenceReferenceTooLong,
} satisfies Record<string, Text>;
type ChangeValidationCode = keyof typeof CHANGE_VALIDATION;
type ChangeInput = { softwareId: string; end: string; targetKind: SpecTargetKind; changeKind: SpecChangeKind; target: string; before: string; after: string; note: string; evidenceRef: string };
export function ChangeDrawer({ modelId, software, row, mode, selectedSoftware, onClose, onDirtyChange }: { modelId: string; software: SoftwareRow[]; row?: SpecChangeRow; mode: 'add' | 'retire' | 'confirm'; selectedSoftware: string | null; onClose: () => void; onDirtyChange?: (dirty: boolean) => void }) {
  const { t, tx, lang } = useI18n(), uid = useId(), ime = useImeEnterGuard();
  const add = useMenuAction(specChangeAdd), retire = useMenuAction(specChangeRetire), confirm = useMenuAction(specChangeConfirm);
  const latest = useMenuFetch(modelSpecEndpoint), changes = useMenuFetch(specChangesEndpoint);
  const initial: ChangeInput = { softwareId: row?.softwareId ?? selectedSoftware ?? software[0]?.id ?? '', end: row?.endsBeforeSoftwareId ?? 'none', targetKind: row?.targetKind ?? 'event' as SpecTargetKind, changeKind: row?.changeKind ?? 'behavior' as SpecChangeKind,
    target: JSON.stringify(row ? targetOf(row) : { module: '', event: '' }, null, 2), before: JSON.stringify(row?.change.before ?? {}, null, 2), after: JSON.stringify(row?.change.after ?? {}, null, 2), note: row?.note ?? '', evidenceRef: row?.evidenceRef ?? '' };
  const [recheck, setRecheck] = useState<{ response: ApiResponse<unknown>; source: 'spec' | 'change' } | null>(null);
  const [currentRow, setCurrentRow] = useState(row);
  const changeReadRefused = recheck?.source === 'change' && (recheck.response.outcome === 'forbidden' || recheck.response.outcome === 'too_large');
  const shownRow = changeReadRefused ? undefined : currentRow ?? row;
  const [input, setInput] = useState(initial), [replace, setReplace] = useState(false), [version, setVersion] = useState(String(row?.version ?? ''));
  const [problem, setProblem] = useState<Text | 'invalid' | null>(null), [conflict, setConflict] = useState(false), [recovering, setRecovering] = useState(false), [discard, setDiscard] = useState(false);
  const [rejectedFields, setRejectedFields] = useState<readonly FieldError[]>([]);
  const dirty = JSON.stringify(input) !== JSON.stringify(initial) || replace;
  useEffect(() => { onDirtyChange?.(dirty); return () => onDirtyChange?.(false); }, [dirty, onDirtyChange]);
  const pending = add.pending || retire.pending || confirm.pending || recovering;
  const disabled = pending || conflict || !!shownRow?.retiredAt;
  const noSoftware = mode === 'add' && !input.softwareId;
  const change = <K extends keyof ChangeInput>(key: K, value: ChangeInput[K]) => { setInput({ ...input, [key]: value }); check.clearError(key); };
  function settle(result: ActionResult<unknown>) {
    if (result.outcome === 'ok' && result.data) { onClose(); return; }
    if (result.outcome === 'conflict') setConflict(true);
    const errors = result.outcome === 'invalid' ? result.fieldErrors : [];
    setRejectedFields(errors);
    // Rejected fields show on their editors and the first one takes focus (#2574 variant d).
    const fields = specFieldErrors(errors, CHANGE_ROUTE).fields;
    check.setServerErrors(Object.fromEntries(Object.keys(fields).map(key => [key, 'server'])));
    setProblem(result.outcome === 'invalid' ? 'invalid'
      : result.outcome === 'conflict' ? specMessages.changeWriteConflict
      : result.outcome === 'forbidden' ? specMessages.specWriteDenied : specMessages.conceptResultUnknown);
  }
  /** Client-side mirror of the server's envelope checks: per-field messages on the field that failed, and the parsed JSON. */
  function parsed(input: ChangeInput) {
    const errs: Record<string, ChangeValidationCode> = {};
    const parse = (key: string, text: string): Record<string, unknown> | null => {
      try { const value = JSON.parse(text); if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('shape'); return value as Record<string, unknown>; }
      catch { errs[key] = 'invalidJsonObject'; return null; }
    };
    const target = parse('target', input.target);
    const needsBefore = ['removed', 'changed'].includes(input.changeKind), needsAfter = ['added', 'changed'].includes(input.changeKind);
    const before = needsBefore ? parse('before', input.before) : {}, after = needsAfter ? parse('after', input.after) : {};
    if (input.changeKind === 'behavior' && !input.note.trim()) errs['note'] = 'behaviorNoteRequired';
    if ([...input.note].length > SPEC_CHANGE_LIMITS.note) errs['note'] = 'noteTooLong';
    if ([...input.evidenceRef].length > SPEC_CHANGE_LIMITS.evidenceRef) errs['evidenceRef'] = 'evidenceReferenceTooLong';
    return { errs, target, before, after };
  }
  // #2574: the field checks run on submit through the SDK piece, which focuses the first invalid editor.
  const check = useValidatedSubmit<ChangeInput>({ validate: v => parsed(v).errs, onValid: () => submit() });
  const feedback = specFieldErrors(rejectedFields, CHANGE_ROUTE, lang);
  const problemText = problem === 'invalid'
    ? [tx(Object.keys(feedback.fields).length ? specMessages.checkTheHighlightedFields : specMessages.checkYourInput), ...feedback.rest].join('\n')
    : problem && tx(problem);
  // The submit hook tracks which controls still have errors. Resolve their copy in the current language.
  const fieldError = (key: keyof ChangeInput) => {
    const code = check.errors[key] as ChangeValidationCode | 'server' | undefined;
    if (code === 'server') return feedback.fields[key];
    return code ? tx(CHANGE_VALIDATION[code]) : undefined;
  };
  const formId = `${uid}-change`;
  function payload(): SpecChangeAddInput | null {
    const { target, before, after } = parsed(input);
    const body = input.changeKind === 'behavior' ? {} : input.changeKind === 'added' ? { after: after! } : input.changeKind === 'removed' ? { before: before! } : { before: before!, after: after! };
    if (new TextEncoder().encode(JSON.stringify(body)).length > SPEC_CHANGE_LIMITS.changeJsonBytes) { setProblem(specMessages.changeContentTooLarge); return null; }
    return { modelId, softwareId: input.softwareId, ...(input.end === 'none' ? {} : { endsBeforeSoftwareId: input.end }), targetKind: input.targetKind, target: target as SpecChangeAddInput['target'], changeKind: input.changeKind, change: body, note: input.note || null, evidenceRef: input.evidenceRef || null };
  }
  function submit() {
    if (disabled) return;
    const body = payload();
    if (!body) return;
    if (mode === 'add') void add.run(body).then(settle).catch(() => undefined);
    else if (row && mode === 'confirm') void confirm.run({ changeId: row.id }, { expectedVersion: version }).then(settle).catch(() => undefined);
    else if (row) void retire.run({ changeId: row.id, ...(replace ? { replacement: body } : {}) }, { expectedVersion: version }).then(settle).catch(() => undefined);
  }
  async function recover() {
    setRecovering(true);
    try {
      const basis = await latest.fetch({ modelId });
      if (basis.outcome !== 'ok') { setRecheck({ response: basis, source: 'spec' }); return; }
      setRecheck(null);
      if (!basis.data) { setProblem(specMessages.couldNotCheckTheLatestSpecification); return; }
      if (row) {
        let page = 0, found: SpecChangeRow | undefined;
        do { const result = await changes.fetch({ modelId, status: 'all', page, pageSize: 200 });
          if (result.outcome !== 'ok') {
            setRecheck({ response: result, source: 'change' });
            setCurrentRow(undefined);
            return;
          }
          if (!result.data) { setProblem(specMessages.couldNotCheckTheLatestChange); return; }
          found = result.data.rows.find(c => c.id === row.id);
          if (found || (page + 1) * 200 >= result.data.total) break; page++;
        } while (page < 100);
        if (!found || found.retiredAt) { setProblem(specMessages.retiredDuringEdit); return; }
        setVersion(String(found.version));
        setCurrentRow(found);
      }
      setConflict(false); setProblem(specMessages.changeRecovered);
    } catch { setProblem(specMessages.couldNotCheckTheLatestChange); } finally { setRecovering(false); }
  }
  const example = (side: 'target' | 'before' | 'after') => `${tx(specMessages.example)}: ${JSON.stringify(JSON_EXAMPLES[input.targetKind][side])}`;
  const close = () => { if (dirty) setDiscard(true); else onClose(); };
  return <>
    <DetailDrawer title={mode === 'add' ? tx(specMessages.addChange) : mode === 'retire' ? tx(specMessages.retireOrReplaceChange) : tx(specMessages.confirmRevalidation)} copyPage={null} onClose={close}
      footer={<div className="flex justify-end gap-2"><Button variant="secondary" disabled={pending} onClick={close}>{t('cancel')}</Button><Button type="submit" form={formId} aria-busy={pending || undefined} disabled={disabled || noSoftware} {...(noSoftware ? { disabledReason: tx(specMessages.noStartSoftware) } : {})}>{pending ? tx(specMessages.working) : mode === 'add' ? tx(commonMessages.add) : tx(specMessages.confirm)}</Button></div>}
      tabs={[{ id: 'change', label: tx(commonMessages.content), content: <form id={formId} noValidate onKeyDown={ime.onKeyDown} onCompositionStart={ime.onCompositionStart} onCompositionEnd={ime.onCompositionEnd} className="grid gap-4" aria-busy={pending || undefined} onSubmit={event => {
        if (disabled || noSoftware) { event.preventDefault(); return; }
        // The hook checks again; the problem line needs the same verdict before it runs.
        if (Object.keys(parsed(input).errs).length > 0) setProblem(specMessages.checkTheHighlightedFields);
        check.handleSubmit(input)(event);
      }}>
        {problemText && <Callout tone="amber" title={tx(specMessages.reviewRequired)}><p role="alert" className="whitespace-pre-wrap text-sm">{problemText}</p></Callout>}
        {conflict && !recheck && <Button type="button" disabled={pending} variant="secondary" onClick={() => { void recover().catch(() => setRecovering(false)); }}>{tx(specMessages.recoverChange)}</Button>}
        {recheck && <OutcomeView compact response={recheck.response} onRetry={() => { if (!pending) void recover().catch(() => setRecovering(false)); }}>{() => null}</OutcomeView>}
        {shownRow && <><p className="text-sm">{shownRow.softwareLabel}{tx(specMessages.onward)} · r{shownRow.basedOnRevNo} · {shownRow.needsRevalidation ? tx(specMessages.needsRevalidation) : tx(specMessages.reviewed)}</p><ChangeComparison row={shownRow} /></>}
        {mode === 'confirm' ? <p className="text-sm">{tx(specMessages.revalidationExplanation)}</p> : <>
          {mode === 'retire' && <label className="flex items-center gap-2 text-sm"><Checkbox checked={replace} onCheckedChange={value => setReplace(value === true)} disabled={disabled} />{tx(specMessages.replaceWithNewChange)}</label>}
          {(mode === 'add' || replace) && <>
            <SpecSelect label={tx(modelsMessages.startSw)} value={input.softwareId} options={software.map(s => ({ value: s.id, label: s.versionLabel }))} onChange={value => change('softwareId', value)} disabled={disabled} />
            <SpecSelect label={tx(specMessages.endsBeforeSoftware)} value={input.end} options={[{ value: 'none', label: tx(specMessages.noEnd) }, ...software.map(s => ({ value: s.id, label: s.versionLabel }))]} onChange={value => change('end', value)} disabled={disabled} />
            <SpecSelect label={tx(specMessages.targetKind)} value={input.targetKind} options={['module', 'event', 'field', 'relation'].map(value => ({ value, label: value }))} onChange={value => change('targetKind', value as SpecTargetKind)} disabled={disabled || mode === 'retire'} />
            <SpecField id={`${uid}-target`} label={tx(specMessages.targetJson)} value={input.target} onChange={value => change('target', value)} multiline disabled={disabled || mode === 'retire'} error={fieldError('target')} hint={example('target')} />
            <SpecSelect label={tx(specMessages.changeKind)} value={input.changeKind} options={[['added', tx(specMessages.added)], ['changed', tx(specMessages.changed)], ['removed', tx(specMessages.removed)], ['behavior', tx(specMessages.behaviorNote)]].map(([value, label]) => ({ value: value!, label: label! }))} onChange={value => change('changeKind', value as SpecChangeKind)} disabled={disabled} />
            {['removed', 'changed'].includes(input.changeKind) && <SpecField id={`${uid}-before`} label={tx(specMessages.beforeJson)} value={input.before} onChange={value => change('before', value)} multiline disabled={disabled} error={fieldError('before')} hint={example('before')} />}
            {['added', 'changed'].includes(input.changeKind) && <SpecField id={`${uid}-after`} label={tx(specMessages.afterJson)} value={input.after} onChange={value => change('after', value)} multiline disabled={disabled} error={fieldError('after')} hint={example('after')} />}
            <SpecField id={`${uid}-note`} label={tx(commonMessages.note)} value={input.note} onChange={value => change('note', value)} multiline disabled={disabled} error={fieldError('note')} />
            <SpecField id={`${uid}-evidence`} label={tx(specMessages.evidenceReference)} value={input.evidenceRef} onChange={value => change('evidenceRef', value)} disabled={disabled} error={fieldError('evidenceRef')} />
          </>}
        </>}
      </form> }]} />
    <Dialog open={discard} onOpenChange={setDiscard}><DialogContent closeLabel={t('close')}><DialogHeader><DialogTitle>{tx(specMessages.discardUnsavedInput)}</DialogTitle><DialogDescription>{tx(specMessages.changeUnsaved)}</DialogDescription></DialogHeader><DialogFooter><Button variant="secondary" onClick={() => setDiscard(false)}>{tx(specMessages.keepEditing)}</Button><Button onClick={onClose}>{tx(specMessages.discardAndClose)}</Button></DialogFooter></DialogContent></Dialog>
  </>;
}

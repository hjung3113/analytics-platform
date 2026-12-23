import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { isAnswered, type ActionResult, type ApiResponse, type FieldError, type Text } from '@ap/contracts';
import { useI18n, useMenuAction, useMenuFetch, type QueryState } from '@ap/kernel';
import { DetailDrawer, OutcomeView } from '@ap/components';
import { Button, Callout, Checkbox, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, useImeEnterGuard, useValidatedSubmit } from '@ap/ui';
import { modelSpecEndpoint, specChangeAdd, specChangeConfirm, specChangeRetire, specChangesEndpoint, SPEC_CHANGE_LIMITS, type SoftwareRow, type SpecChangeAddInput, type SpecChangeKind, type SpecChangeRow, type SpecTargetKind } from '../../endpoints';
import { commonMessages, modelsMessages, specMessages } from '../../messages';
import { ChangeComparison } from './ChangeComparison';
import { targetOf } from './specModel';
import { SpecField, SpecSelect, specFieldErrors, type FieldRoute } from './SpecControls';
import { isLostRead } from '../lostRead';
import { useFocusKeeper } from '../useFocusKeeper';
import { heldAnswer, isNextAnswer, isRunning, isSameAnswer, useStopEnded, type HeldAnswer } from './nextAnswer';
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
type ChangeField = keyof ChangeInput;
/** The input as the row's current content gives it. */
const inputOf = (row: SpecChangeRow): ChangeInput => ({ softwareId: row.softwareId, end: row.endsBeforeSoftwareId ?? 'none', targetKind: row.targetKind, changeKind: row.changeKind,
  target: JSON.stringify(targetOf(row), null, 2), before: JSON.stringify(row.change.before ?? {}, null, 2), after: JSON.stringify(row.change.after ?? {}, null, 2), note: row.note ?? '', evidenceRef: row.evidenceRef ?? '' });
/** What a withheld field holds: never shown, and nothing is sent while a field is withheld. */
const EMPTY_INPUT: ChangeInput = { softwareId: '', end: 'none', targetKind: 'event', changeKind: 'behavior', target: '', before: '', after: '', note: '', evidenceRef: '' };
const pickFields = (from: ChangeInput, fields: readonly ChangeField[]): Partial<ChangeInput> => Object.fromEntries(fields.map(field => [field, from[field]]));
/**
 * A running check of what is current; its reads stop when it ends. In Add it first waits for the page's read if that is running, so its answer was
 * asked for after the press; `held` is the page's answer from when it asked.
 */
type Check = { stop: AbortController; held?: HeldAnswer };
/**
 * `basis` = the screen's read of the specification a new change is written for: nothing is added while it is lost or not confirmed again.
 * `onFailureShown` gets the failed answer this drawer shows with its Retry (`null` = none), so the screen does not announce the same one too.
 */
export function ChangeDrawer({ modelId, software, row, mode, selectedSoftware, basis, onClose, onDirtyChange, onFailureShown }: { modelId: string; software: SoftwareRow[]; row?: SpecChangeRow; mode: 'add' | 'retire' | 'confirm'; selectedSoftware: string | null; basis?: HeldAnswer & Pick<QueryState<unknown>, 'status' | 'refetch' | 'cancel'>; onClose: () => void; onDirtyChange?: (dirty: boolean) => void; onFailureShown?: (response: ApiResponse<unknown> | null) => void }) {
  const { t, tx, lang } = useI18n(), uid = useId(), ime = useImeEnterGuard();
  const add = useMenuAction(specChangeAdd), retire = useMenuAction(specChangeRetire), confirm = useMenuAction(specChangeConfirm);
  const latest = useMenuFetch(modelSpecEndpoint), changes = useMenuFetch(specChangesEndpoint);
  const initial: ChangeInput = row ? inputOf(row) : { ...EMPTY_INPUT, softwareId: selectedSoftware ?? software[0]?.id ?? '', target: JSON.stringify({ module: '', event: '' }, null, 2), before: '{}', after: '{}' };
  const [currentRow, setCurrentRow] = useState(row);
  // The failed answer of the last re-check, and the fields that held what a refused one had answered (#3930): emptied and not shown, with the
  // comparison, until the change can be read again. `null` = nothing is withheld.
  const [recheckFailure, setRecheckFailure] = useState<ApiResponse<unknown> | null>(null), [withheld, setWithheld] = useState<readonly ChangeField[] | null>(null);
  const shownRow = withheld ? undefined : currentRow ?? row;
  const [input, setInput] = useState(initial), [replace, setReplace] = useState(false), [version, setVersion] = useState(String(row?.version ?? ''));
  const [problem, setProblem] = useState<Text | 'invalid' | null>(null), [conflict, setConflict] = useState(false), [checking, setChecking] = useState<Check | null>(null), [discard, setDiscard] = useState(false);
  const [rejectedFields, setRejectedFields] = useState<readonly FieldError[]>([]);
  const [edited, setEdited] = useState<readonly ChangeField[]>([]);
  const dirty = replace || edited.some(field => input[field] !== initial[field]);
  useEffect(() => { onDirtyChange?.(dirty); return () => onDirtyChange?.(false); }, [dirty, onDirtyChange]);
  const writing = add.pending || retire.pending || confirm.pending, pending = writing || checking !== null;
  const basisLost = basis?.response && isLostRead(basis.response) ? basis.response : null;
  // Answered without a specification: what the server says for a model or software this person cannot see.
  const basisMissing = !!basis?.response && isAnswered(basis.response.outcome) && !basis.response.data;
  // Closed from the moment the basis was refused, held no specification, or a write came back unknown: it is the answer held then, and only a
  // newer settled one that holds a specification opens Add again; while a check runs, only the one the check asked for.
  const [closedBasis, setClosedBasis] = useState<HeldAnswer | null>(null);
  if (basis && checking?.held && (basis.status === 'idle' || isNextAnswer(checking.held, basis))) {
    setChecking(null);
    if (basis.response && !isAnswered(basis.response.outcome)) showFailure(basis.response);
    else if (basis.response?.data) { setClosedBasis(null); recovered(); }
  } else if (basis && (basisLost || basisMissing)) { if (!closedBasis || !isSameAnswer(closedBasis, basis)) setClosedBasis(heldAnswer(basis)); }
  else if (closedBasis && !checking && basis?.response?.outcome === 'ok' && isNextAnswer(closedBasis, basis)) { setClosedBasis(null); setRecheckFailure(null); }
  useStopEnded(checking?.stop);
  const askDue = !!basis && checking !== null && !checking.held && !isRunning(basis);
  useEffect(() => { if (askDue) { setChecking({ ...checking, held: heldAnswer(basis) }); basis.refetch(); } }, [askDue, basis, checking]);
  // The answer on screen when a write settles, which may be newer than the one it was sent over.
  const basisNow = useRef<HeldAnswer>({ response: null });
  useLayoutEffect(() => { basisNow.current = heldAnswer(basis ?? { response: null }); });
  const locked = conflict || closedBasis !== null;
  const disabled = pending || locked || withheld !== null || !!shownRow?.retiredAt;
  const noSoftware = mode === 'add' && !input.softwareId;
  const change = <K extends keyof ChangeInput>(key: K, value: ChangeInput[K]) => { setInput({ ...input, [key]: value }); if (!edited.includes(key)) setEdited([...edited, key]); check.clearError(key); };
  const isShown = (field: ChangeField) => !withheld?.includes(field);
  // Which value editors the change kind needs; while the kind itself is withheld, the ones the user wrote in.
  const showsValue = (field: 'before' | 'after') => withheld ? isShown(field) && edited.includes(field) : (field === 'before' ? ['removed', 'changed'] : ['added', 'changed']).includes(input.changeKind);
  function settle(result: ActionResult<unknown>) {
    if (result.outcome === 'ok' && result.data) { onClose(); return; }
    if (result.outcome === 'conflict') setConflict(true);
    if (result.outcome === 'unknown' && basis) setClosedBasis(basisNow.current);
    const errors = result.outcome === 'invalid' ? result.fieldErrors : [];
    setRejectedFields(errors);
    // Rejected fields show on their editors and the first one takes focus (#2574 variant d).
    const fields = specFieldErrors(errors, CHANGE_ROUTE).fields;
    check.setServerErrors(Object.fromEntries(Object.keys(fields).map(key => [key, 'server'])));
    switch (result.outcome) {
      case 'invalid': setProblem('invalid'); break;
      case 'conflict': setProblem(specMessages.changeWriteConflict); break;
      case 'forbidden': setProblem(specMessages.specWriteDenied); break;
      case 'not_found': setProblem(mode === 'add' ? specMessages.notFound : specMessages.changeNotFound); break;
      case 'ok':
      case 'error':
      case 'unknown':
        setProblem(specMessages.conceptResultUnknown); break;
    }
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
    : [problem, basisMissing ? specMessages.recoveryReleaseMissing : null].flatMap(text => text ? [tx(text)] : []).join('\n');
  // The submit hook tracks which controls still have errors. Resolve their copy in the current language.
  const fieldError = (key: keyof ChangeInput) => {
    const code = check.errors[key] as ChangeValidationCode | 'server' | undefined;
    if (code === 'server') return feedback.fields[key];
    return code ? tx(CHANGE_VALIDATION[code]) : undefined;
  };
  const formId = `${uid}-change`;
  function payload(): SpecChangeAddInput | null {
    const { target, before, after } = parsed(input);
    if (!target || !before || !after) return null;
    let body: SpecChangeAddInput['change'];
    switch (input.changeKind) {
      case 'added': body = { after }; break;
      case 'removed': body = { before }; break;
      case 'changed': body = { before, after }; break;
      case 'behavior': body = {}; break;
    }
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
  function showFailure(response: ApiResponse<unknown>) {
    if (conflict) setProblem(specMessages.changeWriteConflict);
    setRecheckFailure(response);
    // A new change holds only the person's own input: its lock is the specification it is written for.
    if (!row || !isLostRead(response) || withheld) return;
    const fields = (Object.keys(EMPTY_INPUT) as ChangeField[]).filter(field => !edited.includes(field));
    setWithheld(fields); setInput({ ...input, ...pickFields(EMPTY_INPUT, fields) }); setCurrentRow(undefined); setVersion('');
  }
  function recovered() { setWithheld(null); setConflict(false); setProblem(specMessages.changeRecovered); }
  /** Add asks through the page's own read of the specification; the other modes read the release and their row. */
  function recover() {
    const started: Check = { stop: new AbortController() };
    setRecheckFailure(null); setChecking(started);
    if (!basis) void checkRow(started);
  }
  async function checkRow(started: Check) {
    const { signal } = started.stop;
    try {
      const read = await latest.fetch({ modelId }, signal);
      if (!isAnswered(read.outcome)) { showFailure(read); return; }
      if (!read.data) { setProblem(specMessages.recoveryReleaseMissing); return; }
      if (row) {
        let page = 0, found: SpecChangeRow | undefined;
        do { const result = await changes.fetch({ modelId, status: 'all', page, pageSize: 200 }, signal);
          if (!isAnswered(result.outcome)) { showFailure(result); return; }
          found = result.data?.rows.find(c => c.id === row.id);
          if (found || (page + 1) * 200 >= (result.data?.total ?? 0)) break; page++;
        } while (page < 100);
        if (!found || found.retiredAt) { setProblem(specMessages.retiredDuringEdit); return; }
        setVersion(String(found.version));
        setCurrentRow(found);
        // Withheld fields were never the user's input: they follow the row that can be read now.
        if (withheld) setInput({ ...input, ...pickFields(inputOf(found), withheld) });
      }
      recovered();
    } catch { if (!signal.aborted) setProblem(specMessages.couldNotCheckTheLatestChange); } finally { setChecking(current => current === started ? null : current); }
  }
  const failure = basisLost ?? recheckFailure;
  // Before paint, so the screen and the drawer never both show it as theirs.
  useLayoutEffect(() => { onFailureShown?.(failure); return () => onFailureShown?.(null); }, [failure, onFailureShown]);
  // A pressed check or Retry can leave with its answer: focus goes to the control that asks again, or to the drawer.
  const keepFocus = useFocusKeeper(pending, area => pending ? null
    : area.querySelector<HTMLElement>('[data-outcome-retry]') ?? area.querySelector<HTMLElement>('[data-recheck]') ?? area.closest<HTMLElement>('[role="dialog"]'));
  const example = (side: 'target' | 'before' | 'after') => `${tx(specMessages.example)}: ${JSON.stringify(JSON_EXAMPLES[input.targetKind][side])}`;
  /** Cancel ends a running check first, with the input kept; the drawer closes on the next press. */
  const cancel = () => { if (checking) setChecking(null); else close(); };
  const close = () => { if (dirty) setDiscard(true); else onClose(); };
  return <>
    <DetailDrawer title={mode === 'add' ? tx(specMessages.addChange) : mode === 'retire' ? tx(specMessages.retireOrReplaceChange) : tx(specMessages.confirmRevalidation)} copyPage={null} onClose={close}
      footer={<div className="button-reason-end flex justify-end gap-2"><Button variant="secondary" disabled={writing} onClick={cancel}>{t('cancel')}</Button><Button type="submit" form={formId} aria-busy={pending || undefined} disabled={disabled || noSoftware} {...(noSoftware ? { disabledReason: tx(specMessages.noStartSoftware) } : {})}>{pending ? tx(specMessages.working) : mode === 'add' ? tx(commonMessages.add) : tx(specMessages.confirm)}</Button></div>}
      tabs={[{ id: 'change', label: tx(commonMessages.content), content: <form {...keepFocus} id={formId} noValidate onKeyDown={ime.onKeyDown} onCompositionStart={ime.onCompositionStart} onCompositionEnd={ime.onCompositionEnd} className="grid gap-4" aria-busy={pending || undefined} onSubmit={event => {
        if (disabled || noSoftware) { event.preventDefault(); return; }
        // The hook checks again; the problem line needs the same verdict before it runs.
        if (Object.keys(parsed(input).errs).length > 0) setProblem(specMessages.checkTheHighlightedFields);
        check.handleSubmit(input)(event);
      }}>
        {problemText && <Callout tone="amber" title={tx(specMessages.reviewRequired)}><p role="alert" className="whitespace-pre-wrap text-sm">{problemText}</p></Callout>}
        {failure && <OutcomeView response={failure} onRetry={recover} compact>{() => null}</OutcomeView>}
        {locked && <Button data-recheck type="button" disabled={pending} variant="secondary" onClick={recover}>{tx(specMessages.recoverChange)}</Button>}
        {shownRow && <><p className="text-sm">{shownRow.softwareLabel}{tx(specMessages.onward)} · r{shownRow.basedOnRevNo} · {shownRow.needsRevalidation ? tx(specMessages.needsRevalidation) : tx(specMessages.reviewed)}</p><ChangeComparison row={shownRow} /></>}
        {mode === 'confirm' ? <p className="text-sm">{tx(specMessages.revalidationExplanation)}</p> : <>
          {mode === 'retire' && <label className="flex items-center gap-2 text-sm"><Checkbox checked={replace} onCheckedChange={value => setReplace(value === true)} disabled={disabled} />{tx(specMessages.replaceWithNewChange)}</label>}
          {(mode === 'add' || replace) && <>
            {isShown('softwareId') && <SpecSelect label={tx(modelsMessages.startSw)} value={input.softwareId} options={software.map(s => ({ value: s.id, label: s.versionLabel }))} onChange={value => change('softwareId', value)} disabled={disabled} />}
            {isShown('end') && <SpecSelect label={tx(specMessages.endsBeforeSoftware)} value={input.end} options={[{ value: 'none', label: tx(specMessages.noEnd) }, ...software.map(s => ({ value: s.id, label: s.versionLabel }))]} onChange={value => change('end', value)} disabled={disabled} />}
            {isShown('targetKind') && <SpecSelect label={tx(specMessages.targetKind)} value={input.targetKind} options={['module', 'event', 'field', 'relation'].map(value => ({ value, label: value }))} onChange={value => change('targetKind', value as SpecTargetKind)} disabled={disabled || mode === 'retire'} />}
            {isShown('target') && <SpecField id={`${uid}-target`} label={tx(specMessages.targetJson)} value={input.target} onChange={value => change('target', value)} multiline disabled={disabled || mode === 'retire'} error={fieldError('target')} hint={example('target')} />}
            {isShown('changeKind') && <SpecSelect label={tx(specMessages.changeKind)} value={input.changeKind} options={[
              { value: 'added', label: tx(specMessages.added) },
              { value: 'changed', label: tx(specMessages.changed) },
              { value: 'removed', label: tx(specMessages.removed) },
              { value: 'behavior', label: tx(specMessages.behaviorNote) },
            ]} onChange={value => change('changeKind', value as SpecChangeKind)} disabled={disabled} />}
            {showsValue('before') && <SpecField id={`${uid}-before`} label={tx(specMessages.beforeJson)} value={input.before} onChange={value => change('before', value)} multiline disabled={disabled} error={fieldError('before')} hint={isShown('targetKind') ? example('before') : undefined} />}
            {showsValue('after') && <SpecField id={`${uid}-after`} label={tx(specMessages.afterJson)} value={input.after} onChange={value => change('after', value)} multiline disabled={disabled} error={fieldError('after')} hint={isShown('targetKind') ? example('after') : undefined} />}
            {isShown('note') && <SpecField id={`${uid}-note`} label={tx(commonMessages.note)} value={input.note} onChange={value => change('note', value)} multiline disabled={disabled} error={fieldError('note')} />}
            {isShown('evidenceRef') && <SpecField id={`${uid}-evidence`} label={tx(specMessages.evidenceReference)} value={input.evidenceRef} onChange={value => change('evidenceRef', value)} disabled={disabled} error={fieldError('evidenceRef')} />}
          </>}
        </>}
      </form> }]} />
    <Dialog open={discard} onOpenChange={setDiscard}><DialogContent closeLabel={t('close')}><DialogHeader><DialogTitle>{tx(specMessages.discardUnsavedInput)}</DialogTitle><DialogDescription>{tx(specMessages.changeUnsaved)}</DialogDescription></DialogHeader><DialogFooter><Button variant="secondary" onClick={() => setDiscard(false)}>{tx(specMessages.keepEditing)}</Button><Button onClick={onClose}>{tx(specMessages.discardAndClose)}</Button></DialogFooter></DialogContent></Dialog>
  </>;
}

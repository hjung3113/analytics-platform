import { useEffect, useEffectEvent, useId, useRef, useState, type MouseEvent } from 'react';
import { useMenuAction, useMenuFetch, usePlatform, useUnsavedGuard } from '@ap/kernel';
import { Button, Checkbox, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, FormField, Input, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, Textarea } from '@ap/ui';
import { FORWARD, REOPEN, detailEndpoint, itemReopen, itemSetStatus, type Effect, type ItemRow, type Status } from '../endpoints';
import { mapMoveFieldErrors, moveErrors, type MoveFieldKey } from '../model';
import { useCopy } from '../messages';
import { ItemStatus } from './parts';
import { SaveFailureNotice, useKnownSaveFailure, useSaveFailure } from './save-failure';
import { useSaveRequest } from './use-save-request';
type MoveResult = Awaited<ReturnType<ReturnType<typeof useMenuAction<unknown, { version: string }>>['run']>>;
const MOVE_FIELD_ORDER: readonly MoveFieldKey[] = ['action', 'actionDate', 'effect', 'note', 'compareLink', 'reason'];
export function MoveDialog({ item, move, compareLink, sourceRestricted = null, onClose }: { item: ItemRow; compareLink: string | null; move: Status | 'reopen'; sourceRestricted?: boolean | null; onClose: (unconfirmed: boolean) => void }) {
  const c = useCopy(), uid = useId(), knownFailure = useKnownSaveFailure();
  const statusAction = useMenuAction(itemSetStatus), reopenAction = useMenuAction(itemReopen), latest = useMenuFetch(detailEndpoint);
  const { toast } = usePlatform();
  const [action, setAction] = useState(item.action ?? ''), [actionDate, setDate] = useState(item.actionDate ?? ''), [effect, setEffect] = useState<Effect | ''>(''), [note, setNote] = useState(''), [reason, setReason] = useState('');
  const [base, setBase] = useState(item), [conflict, setConflict] = useState(false), [reviewing, setReviewing] = useState(false), [reviewed, setReviewed] = useState(false);
  const { failure, attempt, fail, clear } = useSaveFailure();
  const unread = { title: c.moveTitle, body: c.conflictUnread };
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<MoveFieldKey, string>>>({});
  const [focusTarget, setFocusTarget] = useState<{ id: string; token: number } | null>(null);
  const [saveComparison, setSaveComparison] = useState(!!compareLink);
  const [effectOpen, setEffectOpen] = useState(false);
  const clearFieldError = (field: MoveFieldKey) => {
    if (!fieldErrors[field]) return;
    const next = { ...fieldErrors, [field]: undefined };
    setFieldErrors(next);
    if (failure?.fieldsOnly && !Object.values(next).some(Boolean)) clear();
  };
  const fieldIdOf = (field: MoveFieldKey) => field === 'actionDate' ? `${uid}-date` : field === 'compareLink' ? `${uid}-compare` : `${uid}-${field}`;
  const focusFirstInvalid = (fields: Partial<Record<MoveFieldKey, string>>) => {
    const first = MOVE_FIELD_ORDER.find(key => Boolean(fields[key]));
    if (first) setFocusTarget(prev => ({ id: fieldIdOf(first), token: (prev?.token ?? 0) + 1 }));
  };
  useEffect(() => {
    if (!focusTarget) return;
    const el = document.getElementById(focusTarget.id);
    el?.focus();
    el?.scrollIntoView({ block: 'center' });
  }, [focusTarget]);
  // The last answered read decides whether the source may still be linked; a failed or pending read (null) changes nothing.
  const [restricted, setRestricted] = useState(false);
  if (sourceRestricted !== null && sourceRestricted !== restricted) setRestricted(sourceRestricted);
  const [sentComparison, setSentComparison] = useState<string | null>(null);
  const baseComparison = base.actionDate === item.actionDate && JSON.stringify(base.origin) === JSON.stringify(item.origin) && !base.restricted ? compareLink : null;
  const sendableComparison = restricted ? null : baseComparison;
  const reopenInput = { itemId: base.id, reason: reason.trim() };
  const moveInput = move === 'reopen' ? null : {
    itemId: base.id,
    status: move,
    ...(['in_progress', 'done'].includes(move) ? { action: action.trim() } : {}),
    ...(move === 'done' ? { actionDate } : {}),
    ...(move === 'verified' && effect ? { effect: { result: effect, note: note.trim() || null, ...(saveComparison && sendableComparison ? { compareLink: sendableComparison } : {}) } } : {}),
    ...(move === 'dropped' ? { reason: reason.trim() } : {}),
  };
  const draftKey = JSON.stringify({ move, expectedVersion: base.version, input: moveInput ?? reopenInput });
  const pending = statusAction.pending || reopenAction.pending;
  const saveRequest = useSaveRequest<MoveResult>({
    draftKey,
    pending,
    onSuccess: () => { toast(c.changed); onClose(false); },
    onUnknown: result => {
      if (!result) { fail({ title: c.unknownTitle, body: c.moveUnknownExpired }); return; }
      const cause = result.outcome === 'forbidden' ? c.denied : knownFailure(result);
      fail({ title: c.unknownTitle, body: <>{c.moveUnknownBody}{cause && <> {cause}</>}</> });
    },
    onRejected: (result, canMoveFocus) => {
      if (result.outcome === 'conflict') { setConflict(true); setFieldErrors({}); fail({ title: c.moveTitle, body: c.conflict }); return; }
      if (result.outcome === 'invalid' && result.fieldErrors.length > 0) {
        const mapped = mapMoveFieldErrors(move, Boolean(sendableComparison), result.fieldErrors, c);
        const hasFieldErrors = Object.values(mapped.fields).some(Boolean);
        setFieldErrors(mapped.fields);
        if (hasFieldErrors && canMoveFocus) focusFirstInvalid(mapped.fields);
        fail({
          title: c.failedTitle,
          body: mapped.illegalTransition ? c.illegalTransition : mapped.hasGeneral ? c.failedBody : c.checkFields,
          fieldsOnly: !mapped.illegalTransition && !mapped.hasGeneral && hasFieldErrors,
        });
        return;
      }
      setFieldErrors({});
      fail({ title: c.failedTitle, body: result.outcome === 'forbidden' ? c.denied : result.outcome === 'not_found' ? c.notFound : knownFailure(result) ?? c.failedBody });
    },
  });
  const busy = pending || reviewing;
  const locked = saveRequest.locked || reviewing;
  const { unconfirmed } = saveRequest;
  const legal = move === 'reopen' ? !!REOPEN[base.status] : FORWARD[base.status].includes(move);
  const shownComparison = saveRequest.locked ? sentComparison : sendableComparison;
  // Unsaved-edit guard (#1388): any field changed from what the dialog opened with (including comparison choice), or an unconfirmed save.
  const dirty = action !== (item.action ?? '') || actionDate !== (item.actionDate ?? '') || effect !== '' || note !== '' || reason !== '' || (move === 'verified' && Boolean(sendableComparison) && saveComparison !== Boolean(compareLink));
  const [discard, setDiscard] = useState(false);
  const [discarded, setDiscarded] = useState(false);
  const unconfirmedClose = useRef(false);
  useUnsavedGuard((dirty || unconfirmed) && !discarded, unconfirmed ? { message: c.moveUnknownClose } : undefined);
  const closeAfterDiscard = useEffectEvent(() => onClose(unconfirmedClose.current));
  useEffect(() => { if (discarded) closeAfterDiscard(); }, [discarded]);
  // Esc, the X and Cancel ask before dropping typed input or leaving an unconfirmed save (UX-4, #4889).
  const requestClose = () => { if (busy) return; if (dirty || unconfirmed) setDiscard(true); else onClose(false); };
  const confirmButton = useRef<HTMLButtonElement>(null);
  const holdsFocus = (event: MouseEvent<HTMLButtonElement>) => event.currentTarget === document.activeElement;
  function confirm() {
    saveRequest.clear();
    const errors = moveErrors(move, { action, actionDate, ...(effect ? { effect } : {}), reason });
    const nextFields: Partial<Record<MoveFieldKey, string>> = {
      ...(errors.includes('action') ? { action: c.actionRequired } : {}),
      ...(errors.includes('actionDate') ? { actionDate: c.actionDateRequired } : {}),
      ...(errors.includes('effect') ? { effect: c.effectRequired } : {}),
      ...(errors.includes('reason') ? { reason: c.reasonRequired } : {}),
    };
    setFieldErrors(nextFields);
    if (errors.length || conflict || !legal) {
      if (errors.length) {
        focusFirstInvalid(nextFields);
        fail({ title: c.failedTitle, body: `${c.inputError}${errors.map(k => labels[k]).join(' · ')}` });
      }
      return;
    }
    clear();
    setSentComparison(sendableComparison);
    const guard = { expectedVersion: base.version };
    const run = () => (moveInput ? statusAction.run(moveInput, guard) : reopenAction.run(reopenInput, guard)) as Promise<MoveResult>;
    saveRequest.send(run, draftKey);
  }
  const labels: Record<string, string> = { action: c.action, actionDate: c.actionDate, effect: c.effect, reason: c.reason };
  return <><Dialog open onOpenChange={open => { if (!open) requestClose(); }}><DialogContent closeLabel={c.cancel} className="flex max-h-11/12 flex-col"><DialogHeader className="shrink-0"><DialogTitle>{c.moveTitle}</DialogTitle><DialogDescription>IM-{item.itemNo} · {move === 'reopen' ? c.reopen : c.statuses[move]}</DialogDescription></DialogHeader>
    <form className="flex min-h-0 flex-1 flex-col gap-3" noValidate onSubmit={e => { e.preventDefault(); if (!locked && !conflict && legal) confirm(); }}>
      <div className="-mx-1 min-h-0 flex-1 space-y-4 overflow-y-auto px-1 py-1">
        <div className="flex flex-wrap items-center gap-2"><ItemStatus status={base.status} /><span>→ {move === 'reopen' ? c.statuses[REOPEN[base.status] ?? base.status] : c.statuses[move]}</span></div>
        {reviewed && <div role="status" className="space-y-2 rounded-md border border-border-subtle bg-surface-sunken p-3 text-sm text-text-secondary"><p>{c.recheck}</p><p>{base.problem}</p><p>{c.action}: {base.action ?? c.unset}</p><p>{c.actionDate}: {base.actionDate ?? c.unset}</p></div>}
        {!legal && <p role="alert">{c.illegalTransition}</p>}
        {['in_progress', 'done'].includes(move) && <FormField id={`${uid}-action`} label={c.requiredAction} error={fieldErrors.action}>{control => <Textarea {...control} readOnly={locked} className="read-only:cursor-not-allowed" maxLength={2000} value={action} onChange={e => { setAction(e.target.value); clearFieldError('action'); }} />}</FormField>}
        {move === 'done' && <FormField id={`${uid}-date`} label={c.requiredDate} error={fieldErrors.actionDate}>{control => <Input {...control} readOnly={locked} className="read-only:cursor-not-allowed" type="date" value={actionDate} onChange={e => { setDate(e.target.value); clearFieldError('actionDate'); }} />}</FormField>}
        {move === 'verified' && <><FormField id={`${uid}-effect`} label={c.result} error={fieldErrors.effect}>{control => <Select value={effect} open={effectOpen && !locked} onOpenChange={open => setEffectOpen(open && !locked)} onValueChange={v => { if (!locked) { setEffect(v as Effect); clearFieldError('effect'); } }}><SelectTrigger {...control} aria-disabled={locked || undefined} className="aria-disabled:cursor-not-allowed"><SelectValue placeholder={c.resultPlaceholder} /></SelectTrigger><SelectContent>{Object.entries(c.effects).map(([v, label]) => <SelectItem key={v} value={v}>{label}</SelectItem>)}</SelectContent></Select>}</FormField><FormField id={`${uid}-note`} label={c.note} error={fieldErrors.note}>{control => <Textarea {...control} readOnly={locked} className="read-only:cursor-not-allowed" value={note} maxLength={2000} onChange={e => { setNote(e.target.value); clearFieldError('note'); }} />}</FormField>{shownComparison && <FormField id={`${uid}-compare`} label={c.comparisonSave} error={fieldErrors.compareLink}>{control => <Checkbox {...control} aria-disabled={locked || undefined} className="aria-disabled:cursor-not-allowed" checked={saveComparison} onCheckedChange={v => { if (!locked) { setSaveComparison(v === true); clearFieldError('compareLink'); } }} />}</FormField>}</>}
        {(move === 'dropped' || move === 'reopen') && <FormField id={`${uid}-reason`} label={c.reason} error={fieldErrors.reason}>{control => <Textarea {...control} readOnly={locked} className="read-only:cursor-not-allowed" value={reason} maxLength={2000} onChange={e => { setReason(e.target.value); clearFieldError('reason'); }} />}</FormField>}
      </div>
      {/* Outside the scrolling fields, right above the buttons, so a failed save stays in view on a low window (#4889). */}
      {failure && <div className="max-h-1/2 min-h-0 shrink-0 overflow-y-auto"><SaveFailureNotice key={attempt} tone={unconfirmed || conflict ? 'amber' : 'red'} title={failure.title}><p>{failure.body}</p>{conflict && <Button type="button" variant="secondary" disabled={busy} onClick={event => {
        if (holdsFocus(event)) confirmButton.current?.focus();
        setReviewing(true);
        void latest.fetch({ itemId: base.id }).then(r => { if (r.outcome === 'ok' && r.data) { setBase(r.data); setConflict(false); setReviewed(true); saveRequest.clear(); setFieldErrors({}); clear(); } else fail(unread); }).catch(() => fail(unread)).finally(() => setReviewing(false));
      }}>{c.reload}</Button>}{saveRequest.canRetry && <Button type="button" variant="secondary" disabled={busy} onClick={event => { if (holdsFocus(event)) confirmButton.current?.focus(); saveRequest.retry(); }}>{c.retry}</Button>}</SaveFailureNotice></div>}
      <DialogFooter className="shrink-0"><Button type="button" variant="secondary" disabled={busy} onClick={requestClose}>{c.cancel}</Button><Button ref={confirmButton} type="submit" disabled={!(move === 'reopen' ? reopenAction.ready : statusAction.ready)} aria-disabled={locked || conflict || !legal || undefined} aria-busy={busy || undefined} className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50">{busy ? c.saving : c.confirm}</Button></DialogFooter>
    </form>
  </DialogContent></Dialog>
  <Dialog open={discard} onOpenChange={setDiscard}><DialogContent closeLabel={c.cancel}><DialogHeader><DialogTitle>{c.discard}</DialogTitle><DialogDescription>{unconfirmed ? c.moveUnknownClose : c.discardMoveDescription}</DialogDescription></DialogHeader><DialogFooter><Button variant="secondary" onClick={() => setDiscard(false)}>{c.continueEditing}</Button><Button variant="destructive" onClick={() => { unconfirmedClose.current = unconfirmed; setDiscarded(true); }}>{c.discardConfirm}</Button></DialogFooter></DialogContent></Dialog></>;
}
export function StatusMoves({ status, onSelect }: { status: Status; onSelect: (move: Status | 'reopen') => void }) {
  const c = useCopy();
  return <div className="flex flex-wrap gap-2">{FORWARD[status].map((s, i) => <Button key={s} variant={i === 0 && s !== 'dropped' ? 'primary' : 'secondary'} size="sm" onClick={() => onSelect(s)}>{c.statuses[s]}</Button>)}{REOPEN[status] && <Button variant="secondary" size="sm" onClick={() => onSelect('reopen')}>{c.reopen}</Button>}</div>;
}

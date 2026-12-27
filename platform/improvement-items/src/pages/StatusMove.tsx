import { useId, useState } from 'react';
import { useMenuAction, useMenuFetch, usePlatform, useUnsavedGuard } from '@ap/kernel';
import { Button, Checkbox, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, FormField, Input, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, Textarea } from '@ap/ui';
import { FORWARD, REOPEN, detailEndpoint, itemReopen, itemSetStatus, type Effect, type ItemRow, type Status } from '../endpoints';
import { moveErrors } from '../model';
import { useCopy } from '../messages';
import { ItemStatus } from './parts';
import { SaveFailureNotice, useKnownSaveFailure, useSaveFailure } from './save-failure';
function MoveDialog({ item, move, compareLink, onClose }: { item: ItemRow; compareLink: string | null; move: Status | 'reopen'; onClose: () => void }) {
  const c = useCopy(), uid = useId(), knownFailure = useKnownSaveFailure();
  const statusAction = useMenuAction(itemSetStatus), reopenAction = useMenuAction(itemReopen), latest = useMenuFetch(detailEndpoint);
  const { toast } = usePlatform();
  const [action, setAction] = useState(item.action ?? ''), [actionDate, setDate] = useState(item.actionDate ?? ''), [effect, setEffect] = useState<Effect | ''>(''), [note, setNote] = useState(''), [reason, setReason] = useState('');
  const [base, setBase] = useState(item), [conflict, setConflict] = useState(false), [reviewing, setReviewing] = useState(false), [reviewed, setReviewed] = useState(false);
  const { failure, attempt, fail, clear } = useSaveFailure();
  const general = { title: c.failedTitle, body: c.failedBody }, unread = { title: c.moveTitle, body: c.failed };
  const [missing, setMissing] = useState<string[]>([]), [retry, setRetry] = useState<(() => void) | null>(null);
  const [saveComparison, setSaveComparison] = useState(!!compareLink);
  // Unsaved-edit guard (#1388): any field changed from what the dialog opened with.
  const dirty = action !== (item.action ?? '') || actionDate !== (item.actionDate ?? '') || effect !== '' || note !== '' || reason !== '';
  const [discard, setDiscard] = useState(false);
  useUnsavedGuard(dirty);
  // Esc, the X and Cancel ask before dropping typed input, like the create and spec drawers (UX-4).
  const requestClose = () => { if (busy) return; if (dirty) setDiscard(true); else onClose(); };
  const currentComparison = base.actionDate === item.actionDate && JSON.stringify(base.origin) === JSON.stringify(item.origin) ? compareLink : null;
  const busy = statusAction.pending || reopenAction.pending || reviewing;
  const legal = move === 'reopen' ? !!REOPEN[base.status] : FORWARD[base.status].includes(move);
  function settle(r: Awaited<ReturnType<typeof statusAction.run>>) {
    if (r.outcome === 'ok') { toast(c.changed); onClose(); return; }
    if (r.outcome === 'conflict') { setConflict(true); fail({ title: c.moveTitle, body: c.conflict }); return; }
    fail(r.outcome === 'unknown' ? { title: c.unknownTitle, body: c.unknownBody } : { title: c.failedTitle, body: r.outcome === 'forbidden' ? c.denied : r.outcome === 'not_found' ? c.notFound : knownFailure(r) ?? c.failedBody });
    const retry = r.retry;
    setRetry(retry ? () => () => { void retry().then(settle).catch(() => fail(general)); } : null);
  }
  function confirm() {
    setRetry(null);
    const errors = moveErrors(move, { action, actionDate, ...(effect ? { effect } : {}), reason }); setMissing(errors);
    if (errors.length || conflict || !legal) return;
    clear();
    const promise = move === 'reopen' ? reopenAction.run({ itemId: base.id, reason: reason.trim() }, { expectedVersion: base.version }) : statusAction.run({ itemId: base.id, status: move, ...(['in_progress', 'done'].includes(move) ? { action: action.trim() } : {}), ...(move === 'done' ? { actionDate } : {}), ...(move === 'verified' && effect ? { effect: { result: effect, note: note.trim() || null, ...(saveComparison && currentComparison ? { compareLink: currentComparison } : {}) } } : {}), ...(move === 'dropped' ? { reason: reason.trim() } : {}) }, { expectedVersion: base.version });
    void promise.then(settle).catch(() => fail(general));
  }
  const labels: Record<string, string> = { action: c.action, actionDate: c.actionDate, effect: c.effect, reason: c.reason };
  return <><Dialog open onOpenChange={open => { if (!open) requestClose(); }}><DialogContent closeLabel={c.cancel}><DialogHeader><DialogTitle>{c.moveTitle}</DialogTitle><DialogDescription>IM-{item.itemNo} · {move === 'reopen' ? c.reopen : c.statuses[move]}</DialogDescription></DialogHeader>
    <form className="space-y-4" noValidate onSubmit={e => { e.preventDefault(); if (!busy) confirm(); }}>
      <div className="flex flex-wrap items-center gap-2"><ItemStatus status={base.status} /><span>→ {move === 'reopen' ? c.statuses[REOPEN[base.status] ?? base.status] : c.statuses[move]}</span></div>
      {failure && <SaveFailureNotice key={attempt} tone="amber" title={failure.title}><p>{failure.body}</p>{conflict && <Button type="button" variant="secondary" disabled={busy} onClick={() => {
        setReviewing(true);
        void latest.fetch({ itemId: base.id }).then(r => { if (r.outcome === 'ok' && r.data) { setBase(r.data); setConflict(false); setReviewed(true); clear(); } else fail(unread); }).catch(() => fail(unread)).finally(() => setReviewing(false));
      }}>{c.reload}</Button>}{retry && <Button type="button" variant="secondary" disabled={busy} onClick={retry}>{c.retry}</Button>}</SaveFailureNotice>}
      {reviewed && <div role="status" className="space-y-2 rounded-md border border-border-subtle bg-surface-sunken p-3 text-sm text-text-secondary"><p>{c.recheck}</p><p>{base.problem}</p><p>{c.action}: {base.action ?? c.unset}</p><p>{c.actionDate}: {base.actionDate ?? c.unset}</p></div>}
      {!legal && <p role="alert">{c.failed}</p>}
      {missing.length > 0 && <p role="alert" className="text-sm text-text-danger-label">{c.inputError}{missing.map(k => labels[k]).join(' · ')}</p>}
      {['in_progress', 'done'].includes(move) && <FormField id={`${uid}-action`} label={c.requiredAction}>{control => <Textarea {...control} maxLength={2000} value={action} aria-invalid={missing.includes('action') || undefined} onChange={e => setAction(e.target.value)} />}</FormField>}
      {move === 'done' && <FormField id={`${uid}-date`} label={c.requiredDate}>{control => <Input {...control} type="date" value={actionDate} aria-invalid={missing.includes('actionDate') || undefined} onChange={e => setDate(e.target.value)} />}</FormField>}
      {move === 'verified' && <><FormField id={`${uid}-effect`} label={c.result}>{control => <Select value={effect} onValueChange={v => setEffect(v as Effect)}><SelectTrigger {...control} aria-invalid={missing.includes('effect') || undefined}><SelectValue placeholder={c.resultPlaceholder} /></SelectTrigger><SelectContent>{Object.entries(c.effects).map(([v, label]) => <SelectItem key={v} value={v}>{label}</SelectItem>)}</SelectContent></Select>}</FormField><FormField id={`${uid}-note`} label={c.note}>{control => <Textarea {...control} value={note} maxLength={2000} onChange={e => setNote(e.target.value)} />}</FormField>{currentComparison && <FormField id={`${uid}-compare`} label={c.comparisonSave}>{control => <Checkbox {...control} checked={saveComparison} onCheckedChange={v => setSaveComparison(v === true)} />}</FormField>}</>}
      {(move === 'dropped' || move === 'reopen') && <FormField id={`${uid}-reason`} label={c.reason}>{control => <Textarea {...control} value={reason} maxLength={2000} aria-invalid={missing.includes('reason') || undefined} onChange={e => setReason(e.target.value)} />}</FormField>}
      <DialogFooter><Button type="button" variant="secondary" disabled={busy} onClick={requestClose}>{c.cancel}</Button><Button type="submit" disabled={busy || conflict || !legal || !(move === 'reopen' ? reopenAction.ready : statusAction.ready)}>{busy ? c.saving : c.confirm}</Button></DialogFooter>
    </form>
  </DialogContent></Dialog>
  <Dialog open={discard} onOpenChange={setDiscard}><DialogContent closeLabel={c.cancel}><DialogHeader><DialogTitle>{c.discard}</DialogTitle><DialogDescription>{c.discardMoveDescription}</DialogDescription></DialogHeader><DialogFooter><Button variant="secondary" onClick={() => setDiscard(false)}>{c.continueEditing}</Button><Button variant="destructive" onClick={onClose}>{c.discardConfirm}</Button></DialogFooter></DialogContent></Dialog></>;
}
export function StatusMoves({ item, compareLink = null }: { item: ItemRow; compareLink?: string | null }) {
  const c = useCopy();
  const [move, setMove] = useState<Status | 'reopen' | null>(null);
  return <><div className="flex flex-wrap gap-2">{FORWARD[item.status].map((s, i) => <Button key={s} variant={i === 0 && s !== 'dropped' ? 'primary' : 'secondary'} size="sm" onClick={() => setMove(s)}>{c.statuses[s]}</Button>)}{REOPEN[item.status] && <Button variant="secondary" size="sm" onClick={() => setMove('reopen')}>{c.reopen}</Button>}</div>{move && <MoveDialog key={`${item.id}:${move}`} item={item} move={move} compareLink={compareLink} onClose={() => setMove(null)} />}</>;
}

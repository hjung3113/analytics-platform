import { useEffect, useEffectEvent, useId, useRef, useState, type MouseEvent } from 'react';
import { ChevronDown } from 'lucide-react';
import { useMenuAction, usePlatform, useUnsavedGuard } from '@ap/kernel';
import { Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, FormField, Input, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, Textarea } from '@ap/ui';
import { itemCreate, type CreateInput, type Origin, type Target } from '../endpoints';
import { createErrors, formatTarget } from '../model';
import { originContextTooLarge, originSubjectKeys, suggestedTargets } from '../origin';
import { OriginSummary } from './OriginSummary';
import { useCopy } from '../messages';
import { DraftButton } from './parts';
import { QuestPicker, type PickedQuest } from './QuestReference';
import { SaveFailureNotice, useKnownSaveFailure, useSaveFailure } from './save-failure';
type CreateResult = Awaited<ReturnType<ReturnType<typeof useMenuAction<CreateInput, { itemId: string }>>['run']>>;
type SentRequest = { sent: string; resend: (() => Promise<CreateResult>) | null; unconfirmed: boolean };
export function CreateDrawer({ origin: initialOrigin, onClose, onUnconfirmed }: { origin: Origin | null; onClose: () => void; /** Whether a request is out that may have been stored. The list says so after the drawer is gone, however it went. */ onUnconfirmed?: (unconfirmed: boolean) => void }) {
  const c = useCopy(), uid = useId(), knownFailure = useKnownSaveFailure();
  const { navigate, linkTo, toast, registry } = usePlatform();
  const create = useMenuAction(itemCreate);
  const [origin, setOrigin] = useState(() => initialOrigin ? structuredClone(initialOrigin) : null);
  const [suggestions] = useState(() => suggestedTargets(origin, originSubjectKeys(registry, origin)));
  // Match the existing API/editor limit; keep the full Selection in the origin snapshot.
  const [initialTargets] = useState(() => suggestions.slice(0, 50));
  const [targetOpen, setTargetOpen] = useState(!origin);
  const [problem, setProblem] = useState(''), [action, setAction] = useState('');
  const [targets, setTargets] = useState<Target[]>(initialTargets), [kind, setKind] = useState<Target['kind']>('equipment'), [key, setKey] = useState(''), [name, setName] = useState('');
  const [quest, setQuest] = useState<PickedQuest | null>(null), [targetError, setTargetError] = useState(false), [discard, setDiscard] = useState(false);
  const { failure, attempt, fail, clear } = useSaveFailure();
  const [serverOriginTooLarge, setServerOriginTooLarge] = useState(false);
  const originTooLarge = originContextTooLarge(origin) || serverOriginTooLarge;
  const [fields, setFields] = useState<string[]>([]);
  useEffect(() => {
    if (fields.length === 0) return;
    // Focus after the commit so a collapsed target editor is visible first.
    const first = document.getElementById(fields.includes('problem') ? `${uid}-problem` : `${uid}-key`);
    first?.focus();
    first?.scrollIntoView({ block: 'center' });
  }, [fields, uid]);
  const draft: CreateInput = { problem: problem.trim(), action: action.trim() || null, origin, targets, ...(quest ? { questId: quest.id, questTitle: quest.title } : {}) };
  /** The request that did not end in a saved item. `unconfirmed`: it may still have been stored. */
  const [request, setRequest] = useState<SentRequest | null>(null);
  const unconfirmed = request?.unconfirmed === true;
  // The rule of the other create screens (RegistrationPage, KnowledgeHandoffDialog): a draft on its way or not known to be unsaved is not edited, and only its own request is sent again.
  const locked = create.pending || unconfirmed;
  // A refused request belongs to the draft it sent: once that draft is edited, «저장» is the only way on.
  if (request && !locked && JSON.stringify(draft) !== request.sent) setRequest(null);
  // «분석 출처 제외» and «다시 시도» end with their press, so each hands on the focus it holds (#4784); focus anywhere else is left alone.
  const saveButton = useRef<HTMLButtonElement>(null), excludedByFocus = useRef(false);
  const holdsFocus = (event: MouseEvent<HTMLButtonElement>) => event.currentTarget === document.activeElement;
  useEffect(() => {
    if (origin !== null || !excludedByFocus.current) return;
    excludedByFocus.current = false;
    // After the commit: the target editor is open by now.
    (targets.length > 0 ? saveButton.current : document.getElementById(`${uid}-key`))?.focus();
  }, [origin, targets, uid]);
  const [createdId, setCreatedId] = useState<string | null>(null);
  const dirty = (initialOrigin !== null && origin === null) || !!problem || !!action || !!quest || JSON.stringify(targets) !== JSON.stringify(initialTargets) || !!key || !!name;
  // Unsaved-edit guard (#1388): off once the item is saved, so the post-save move to the detail is not held.
  // A confirmed in-drawer discard turns the guard off first and closes after that commit, so the shell never asks a second time (UX-1).
  const [discarded, setDiscarded] = useState(false);
  useUnsavedGuard(dirty && createdId === null && !discarded, { leaves: 'address', ...(unconfirmed ? { message: c.createUnknownClose } : {}) });
  const closeAfterDiscard = useEffectEvent(onClose);
  useEffect(() => { if (discarded) closeAfterDiscard(); }, [discarded]);
  const openCreated = useEffectEvent((itemId: string) => navigate(linkTo('improvement-item', { params: { itemId } })));
  useEffect(() => { if (createdId) openCreated(createdId); }, [createdId]);
  const reportUnconfirmed = useEffectEvent((unsettled: boolean) => onUnconfirmed?.(unsettled));
  useEffect(() => { reportUnconfirmed(locked && createdId === null); }, [locked, createdId]);
  const [kindOpen, setKindOpen] = useState(false);
  const requestClose = () => { if (!create.pending) { if (dirty) setDiscard(true); else onClose(); } };
  /** `held`: the request whose outcome was unknown when this answer to its resend came. */
  function settle(result: CreateResult, sent: string, held: SentRequest | null) {
    if (result.outcome === 'ok' && result.data) { toast(c.created); setCreatedId(result.data.itemId); return; }
    // Only an answer given after the server looked for the first request (invalid, conflict) proves that nothing was stored. An error can come from anywhere, and permission is judged before that look.
    if (result.outcome === 'unknown' || (held && (result.outcome === 'error' || result.outcome === 'forbidden'))) {
      const cause = result.outcome === 'forbidden' ? c.denied : knownFailure(result);
      setRequest({ sent, resend: result.retry ?? held?.resend ?? null, unconfirmed: true });
      fail({ title: c.unknownTitle, body: <>{c.createUnknownBody}{cause && <> {cause}</>}</> });
      return;
    }
    setRequest(result.retry ? { sent, resend: result.retry, unconfirmed: false } : null);
    if (result.fieldErrors.some(field => field.code === 'too_long' && field.path.length === 2 && field.path[0] === 'origin' && field.path[1] === 'context')) { setServerOriginTooLarge(true); fail(null); return; }
    fail({ title: c.failedTitle, body: result.outcome === 'forbidden' ? c.denied : knownFailure(result) ?? c.failedBody });
  }
  /** Rejected delivery: the session changed while the request was on its way. It is not cancelled, so it may be stored, and the Kernel never sends it again. */
  function expire(sent: string) {
    setRequest({ sent, resend: null, unconfirmed: true });
    fail({ title: c.unknownTitle, body: c.createUnknownExpired });
  }
  function resend({ sent, resend: send, unconfirmed: held }: SentRequest) {
    if (!send) return;
    void send().then(result => settle(result, sent, held ? { sent, resend: send, unconfirmed: held } : null)).catch(() => expire(sent));
  }
  function save() {
    setRequest(null);
    if (originTooLarge) { fail(null); return; }
    const missing = createErrors({ problem, origin, targets });
    setFields(missing);
    if (missing.includes('origin')) setTargetOpen(true);
    if (missing.length > 0) {
      fail({ title: c.failedTitle, body: c.createError });
      return;
    }
    setFields([]);
    clear();
    const sent = JSON.stringify(draft);
    void create.run(draft).then(result => settle(result, sent, null)).catch(() => expire(sent));
  }
  return <><Sheet open onOpenChange={open => { if (!open) requestClose(); }}><SheetContent closeLabel={c.cancel} className="flex w-full flex-col sm:max-w-xl"><SheetHeader><SheetTitle>{c.create}</SheetTitle><SheetDescription>{c.createDescription}</SheetDescription></SheetHeader>
    <form className="flex min-h-0 flex-1 flex-col" noValidate onSubmit={e => { e.preventDefault(); if (!locked) save(); }}>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-1 py-3">
        <section aria-label={c.inherited} className="space-y-2 rounded-md border border-border-subtle bg-surface-sunken p-3"><h3 className="text-sm font-semibold">{c.inherited}</h3>{origin ? <OriginSummary origin={origin} /> : <p className="text-sm text-text-secondary">{c.sourceMissing}</p>}</section>
        {/* Locked text is read-only, not disabled: a disabled field drops the focus it holds (#4784). */}
        <FormField id={`${uid}-problem`} label={c.requiredProblem} hint={`${[...problem].length}/500`} error={fields.includes('problem') ? c.problemInvalid : undefined}>{control => <Textarea {...control} readOnly={locked} className="read-only:cursor-not-allowed" autoFocus rows={2} maxLength={500} placeholder={c.problemHint} value={problem} onChange={e => setProblem(e.target.value)} />}</FormField>
        <FormField id={`${uid}-action`} label={c.action}>{control => <Textarea {...control} readOnly={locked} className="read-only:cursor-not-allowed" rows={2} maxLength={2000} value={action} onChange={e => setAction(e.target.value)} />}</FormField>
        <section aria-label={c.savedTargets} className="space-y-2"><h3 className="text-sm font-semibold">{c.savedTargets}</h3>
          {suggestions.length > 50 && <p className="text-xs text-text-secondary">{c.targetSuggestionLimit}</p>}
          <ul className="max-h-40 overflow-y-auto">{targets.map((t, i) => <li key={`${t.kind}:${t.externalKey}`} className="flex items-center justify-between gap-2 text-sm"><span className="min-w-0 flex-1 break-all">{formatTarget(t, c)}</span><DraftButton locked={locked} variant="ghost" size="sm" aria-label={`${formatTarget(t, c)} ${c.remove}`} onClick={() => setTargets(ts => ts.filter((_, n) => n !== i))}>{c.remove}</DraftButton></li>)}</ul>
          {targets.length === 0 && <p className="text-sm text-text-secondary">{c.noTarget}</p>}
          <Button type="button" variant="ghost" size="sm" aria-expanded={targetOpen} aria-controls={`${uid}-targets`} onClick={() => setTargetOpen(!targetOpen)}>{c.target} · {targets.length || c.noTarget}<ChevronDown className={targetOpen ? 'size-4 rotate-180' : 'size-4'} aria-hidden /></Button>
          <div id={`${uid}-targets`} hidden={!targetOpen} className="space-y-3">
          <FormField id={`${uid}-kind`} label={c.targetKind}>{control => <Select value={kind} open={kindOpen && !locked} onOpenChange={open => setKindOpen(open && !locked)} onValueChange={v => { if (!locked) setKind(v as Target['kind']); }}><SelectTrigger {...control} aria-disabled={locked || undefined} className="aria-disabled:cursor-not-allowed"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="equipment">{c.equipment}</SelectItem><SelectItem value="process">{c.process}</SelectItem></SelectContent></Select>}</FormField>
          <div className="grid grid-cols-2 gap-3"><FormField id={`${uid}-key`} label={c.targetKey} hint={kind === 'equipment' ? c.equipmentKeyHelp : c.processKeyHelp} error={fields.includes('origin') ? c.targetRequired : undefined}>{control => <Input {...control} readOnly={locked} className="read-only:cursor-not-allowed" maxLength={200} value={key} onChange={e => setKey(e.target.value)} />}</FormField><FormField id={`${uid}-name`} label={c.targetName}>{control => <Input {...control} readOnly={locked} className="read-only:cursor-not-allowed" maxLength={200} value={name} onChange={e => setName(e.target.value)} />}</FormField></div>
          <DraftButton locked={locked} variant="secondary" disabled={targets.length >= 50} onClick={() => { if (!key.trim() || !name.trim()) { setTargetError(true); return; } setTargets(ts => [...ts.filter(t => t.kind !== kind || t.externalKey !== key.trim()), { kind, externalKey: key.trim(), displayName: name.trim() }]); setKey(''); setName(''); setTargetError(false); }}>{c.addTarget}</DraftButton>
          {targetError && <p role="alert">{c.invalidTarget}</p>}
          </div>
        </section>
        <QuestPicker selected={quest} onSelect={setQuest} locked={locked} />
      </div>
      {/* Outside the scrolling fields, so a failed save and its way forward show from any scroll position (#4784). On a low window this area scrolls before the buttons give way. */}
      {(originTooLarge || failure) && <div className="max-h-1/2 min-h-0 space-y-3 overflow-y-auto px-1 py-3">
        {originTooLarge && <SaveFailureNotice key={`origin:${attempt}`} tone="red" title={c.origin}><p>{c.originTooLarge}</p><Button type="button" variant="secondary" disabled={create.pending} onClick={event => { excludedByFocus.current = holdsFocus(event); setOrigin(null); setServerOriginTooLarge(false); setTargetOpen(true); clear(); setRequest(null); }}>{c.excludeOrigin}</Button></SaveFailureNotice>}
        {failure && <SaveFailureNotice key={`save:${attempt}`} tone="red" title={failure.title}><p>{failure.body}</p>{request?.resend && <Button type="button" variant="secondary" disabled={create.pending} onClick={event => { if (holdsFocus(event)) saveButton.current?.focus(); resend(request); }}>{c.retry}</Button>}</SaveFailureNotice>}
      </div>}
      {/* While a save is on its way or not confirmed the button is marked, not natively disabled, so it keeps the focus; the form refuses a second submit. */}
      <div className="flex shrink-0 justify-end gap-2 border-t border-border-subtle pt-3"><Button type="button" variant="secondary" disabled={create.pending} onClick={requestClose}>{c.cancel}</Button><Button ref={saveButton} type="submit" disabled={!create.ready} aria-disabled={locked || undefined} aria-busy={create.pending || undefined} className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50">{create.pending ? c.saving : c.save}</Button></div>
    </form>
  </SheetContent></Sheet>
  <Dialog open={discard} onOpenChange={setDiscard}><DialogContent closeLabel={c.cancel}><DialogHeader><DialogTitle>{c.discard}</DialogTitle><DialogDescription>{unconfirmed ? c.createUnknownClose : c.createDescription}</DialogDescription></DialogHeader><DialogFooter><Button variant="secondary" onClick={() => setDiscard(false)}>{c.continueEditing}</Button><Button variant="destructive" onClick={() => setDiscarded(true)}>{c.discardConfirm}</Button></DialogFooter></DialogContent></Dialog></>;
}

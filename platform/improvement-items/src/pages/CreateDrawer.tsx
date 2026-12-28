import { useEffect, useEffectEvent, useId, useRef, useState, type MouseEvent } from 'react';
import { ChevronDown } from 'lucide-react';
import { useMenuAction, usePlatform, useUnsavedGuard } from '@ap/kernel';
import { Button, Callout, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, FormField, Input, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, Textarea } from '@ap/ui';
import { itemCreate, type CreateInput, type Origin, type Target } from '../endpoints';
import { createErrors, formatTarget, mapCreateFieldErrors, targetKey, type CreateFieldKey } from '../model';
import { originContextTooLarge, originSubjectKeys, suggestedTargets } from '../origin';
import { OriginSummary } from './OriginSummary';
import { useCopy } from '../messages';
import { DraftButton } from './parts';
import { QuestPicker, type PickedQuest } from './QuestReference';
import { useKnownSaveFailure, useSaveFailure } from './save-failure';
import { useSaveRequest } from './use-save-request';
type CreateResult = Awaited<ReturnType<ReturnType<typeof useMenuAction<CreateInput, { itemId: string }>>['run']>>;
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
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<CreateFieldKey, string>>>({});
  const [targetErrors, setTargetErrors] = useState<Record<string, string>>({});
  const [focusTarget, setFocusTarget] = useState<{ id: string; token: number } | null>(null);
  const sentTargetKeys = useRef<string[]>([]);
  const clearNoticeIfResolved = (nextFields: Partial<Record<CreateFieldKey, string>>, nextTargets: Record<string, string>) => {
    if (failure?.fieldsOnly && !Object.values(nextFields).some(Boolean) && !Object.values(nextTargets).some(Boolean)) clear();
  };
  const clearFieldError = (field: CreateFieldKey) => {
    if (!fieldErrors[field]) return;
    const nextFields = { ...fieldErrors, [field]: undefined };
    setFieldErrors(nextFields);
    clearNoticeIfResolved(nextFields, targetErrors);
  };
  /** A target that is replaced or removed takes its own refusal with it, and the refusal of the list. */
  const clearTargetError = (target: Pick<Target, 'kind' | 'externalKey'>) => {
    const nextFields = { ...fieldErrors, origin: undefined };
    const nextTargets = Object.fromEntries(Object.entries(targetErrors).filter(([k]) => k !== targetKey(target)));
    setFieldErrors(nextFields);
    setTargetErrors(nextTargets);
    clearNoticeIfResolved(nextFields, nextTargets);
  };
  const focusById = (id: string) => setFocusTarget(prev => ({ id, token: (prev?.token ?? 0) + 1 }));
  const focusFirstInvalid = (fields: Partial<Record<CreateFieldKey, string>>, perTarget: Record<string, string>, list: readonly Target[] = targets) => {
    const firstTargetIndex = list.findIndex(t => Boolean(perTarget[targetKey(t)]));
    const id = fields.problem ? `${uid}-problem`
      : fields.action ? `${uid}-action`
      : firstTargetIndex >= 0 ? `${uid}-target-${firstTargetIndex}`
      : fields.origin ? `${uid}-key`
      : fields.quest ? `${uid}-quest`
      : null;
    if (id) focusById(id);
  };
  useEffect(() => {
    if (!focusTarget) return;
    // Focus after the commit so a collapsed target editor is visible first.
    const first = document.getElementById(focusTarget.id);
    first?.focus();
    first?.scrollIntoView({ block: 'center' });
  }, [focusTarget]);
  const draft: CreateInput = { problem: problem.trim(), action: action.trim() || null, origin, targets, ...(quest ? { questId: quest.id, questTitle: quest.title } : {}) };
  const draftKey = JSON.stringify(draft);
  const [createdId, setCreatedId] = useState<string | null>(null);
  const saveRequest = useSaveRequest<CreateResult>({
    draftKey,
    pending: create.pending,
    isSuccess: result => result.outcome === 'ok' && Boolean(result.data),
    onSuccess: result => { if (result.data) { toast(c.created); setCreatedId(result.data.itemId); } },
    onUnknown: result => {
      if (!result) { fail({ title: c.unknownTitle, body: c.createUnknownExpired }); return; }
      const cause = result.outcome === 'forbidden' ? c.denied : knownFailure(result);
      fail({ title: c.unknownTitle, body: <>{c.createUnknownBody}{cause && <> {cause}</>}</> });
    },
    onRejected: (result, canMoveFocus) => {
      if (result.outcome === 'invalid' && result.fieldErrors.length > 0) {
        const mapped = mapCreateFieldErrors(result.fieldErrors, sentTargetKeys.current, c);
        if (mapped.originTooLarge) setServerOriginTooLarge(true);
        const hasFieldErrors = Object.values(mapped.fields).some(Boolean) || Object.values(mapped.targets).some(Boolean);
        setFieldErrors(mapped.fields);
        setTargetErrors(mapped.targets);
        if (mapped.fields.origin) setTargetOpen(true);
        if (hasFieldErrors && canMoveFocus) focusFirstInvalid(mapped.fields, mapped.targets);
        if (mapped.originTooLarge && !hasFieldErrors && !mapped.hasGeneral) { fail(null); return; }
        fail({ title: c.failedTitle, body: mapped.hasGeneral ? c.failedBody : c.checkFields, fieldsOnly: !mapped.hasGeneral && hasFieldErrors });
        return;
      }
      setFieldErrors({});
      setTargetErrors({});
      fail({ title: c.failedTitle, body: result.outcome === 'forbidden' ? c.denied : knownFailure(result) ?? c.failedBody });
    },
  });
  const { unconfirmed, locked } = saveRequest;
  // «분석 출처 제외» and «다시 시도» end with their press, so each hands on the focus it holds (#4784); focus anywhere else is left alone.
  const saveButton = useRef<HTMLButtonElement>(null), excludedByFocus = useRef(false);
  const holdsFocus = (event: MouseEvent<HTMLButtonElement>) => event.currentTarget === document.activeElement;
  useEffect(() => {
    if (origin !== null || !excludedByFocus.current) return;
    excludedByFocus.current = false;
    // After the commit: the target editor is open by now.
    (targets.length > 0 ? saveButton.current : document.getElementById(`${uid}-key`))?.focus();
  }, [origin, targets, uid]);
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
  function save() {
    saveRequest.clear();
    if (originTooLarge) { fail(null); return; }
    const missing = createErrors({ problem, origin, targets });
    const nextFields: Partial<Record<CreateFieldKey, string>> = {
      ...(missing.includes('problem') ? { problem: c.problemInvalid } : {}),
      ...(missing.includes('origin') ? { origin: c.targetRequired } : {}),
    };
    setFieldErrors(nextFields);
    setTargetErrors({});
    if (missing.includes('origin')) setTargetOpen(true);
    if (missing.length > 0) {
      focusFirstInvalid(nextFields, {});
      fail({ title: c.failedTitle, body: c.createError });
      return;
    }
    clear();
    sentTargetKeys.current = targets.map(targetKey);
    saveRequest.send(() => create.run(draft), draftKey);
  }
  const addTarget = () => {
    if (!key.trim() || !name.trim()) { setTargetError(true); return; }
    const added: Target = { kind, externalKey: key.trim(), displayName: name.trim() };
    const existing = targets.find(t => targetKey(t) === targetKey(added));
    const unchanged = existing !== undefined && existing.displayName === added.displayName;
    setKey('');
    setName('');
    setTargetError(false);
    if (unchanged) return;
    setTargets(ts => [...ts.filter(t => targetKey(t) !== targetKey(added)), added]);
    clearTargetError(added);
  };
  const removeTarget = (index: number, event: MouseEvent<HTMLButtonElement>) => {
    const removed = targets[index];
    if (!removed) return;
    const held = holdsFocus(event);
    setTargets(ts => ts.filter((_, n) => n !== index));
    clearTargetError(removed);
    if (held) {
      if (index < targets.length - 1) focusById(`${uid}-target-${index}`);
      else { setTargetOpen(true); focusById(`${uid}-key`); }
    }
  };
  return <><Sheet open onOpenChange={open => { if (!open) requestClose(); }}><SheetContent closeLabel={c.cancel} className="flex w-full flex-col sm:max-w-xl"><SheetHeader><SheetTitle>{c.create}</SheetTitle><SheetDescription>{c.createDescription}</SheetDescription></SheetHeader>
    <form className="flex min-h-0 flex-1 flex-col" noValidate onSubmit={e => { e.preventDefault(); if (!locked) save(); }}>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-1 py-3">
        <section aria-label={c.inherited} className="space-y-2 rounded-md border border-border-subtle bg-surface-sunken p-3"><h3 className="text-sm font-semibold">{c.inherited}</h3>{origin ? <OriginSummary origin={origin} /> : <p className="text-sm text-text-secondary">{c.sourceMissing}</p>}</section>
        {/* Locked text is read-only, not disabled: a disabled field drops the focus it holds (#4784). */}
        <FormField id={`${uid}-problem`} label={c.requiredProblem} hint={`${[...problem].length}/500`} error={fieldErrors.problem}>{control => <Textarea {...control} readOnly={locked} className="read-only:cursor-not-allowed" autoFocus rows={2} maxLength={500} placeholder={c.problemHint} value={problem} onChange={e => { setProblem(e.target.value); clearFieldError('problem'); }} />}</FormField>
        <FormField id={`${uid}-action`} label={c.action} error={fieldErrors.action}>{control => <Textarea {...control} readOnly={locked} className="read-only:cursor-not-allowed" rows={2} maxLength={2000} value={action} onChange={e => { setAction(e.target.value); clearFieldError('action'); }} />}</FormField>
        <section aria-label={c.savedTargets} className="space-y-2"><h3 className="text-sm font-semibold">{c.savedTargets}</h3>
          {suggestions.length > 50 && <p className="text-xs text-text-secondary">{c.targetSuggestionLimit}</p>}
          <ul className="max-h-40 space-y-1 overflow-y-auto">{targets.map((t, i) => { const k = targetKey(t); const err = targetErrors[k]; return <li key={k} className="space-y-1 text-sm"><div className="flex items-center justify-between gap-2"><span className="min-w-0 flex-1 break-all">{formatTarget(t, c)}</span><DraftButton id={`${uid}-target-${i}`} locked={locked} variant="ghost" size="sm" aria-label={`${formatTarget(t, c)} ${c.remove}`} aria-invalid={err ? true : undefined} aria-describedby={err ? `${uid}-target-${i}-error` : undefined} onClick={event => removeTarget(i, event)}>{c.remove}</DraftButton></div>{err && <p id={`${uid}-target-${i}-error`} className="text-xs text-text-danger-label break-keep">{err}</p>}</li>; })}</ul>
          {targets.length === 0 && <p className="text-sm text-text-secondary">{c.noTarget}</p>}
          <Button type="button" variant="ghost" size="sm" aria-expanded={targetOpen} aria-controls={`${uid}-targets`} onClick={() => setTargetOpen(!targetOpen)}>{c.target} · {targets.length || c.noTarget}<ChevronDown className={targetOpen ? 'size-4 rotate-180' : 'size-4'} aria-hidden /></Button>
          <div id={`${uid}-targets`} hidden={!targetOpen} className="space-y-3">
          <FormField id={`${uid}-kind`} label={c.targetKind}>{control => <Select value={kind} open={kindOpen && !locked} onOpenChange={open => setKindOpen(open && !locked)} onValueChange={v => { if (!locked) setKind(v as Target['kind']); }}><SelectTrigger {...control} aria-disabled={locked || undefined} className="aria-disabled:cursor-not-allowed"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="equipment">{c.equipment}</SelectItem><SelectItem value="process">{c.process}</SelectItem></SelectContent></Select>}</FormField>
          <div className="grid grid-cols-2 gap-3"><FormField id={`${uid}-key`} label={c.targetKey} hint={kind === 'equipment' ? c.equipmentKeyHelp : c.processKeyHelp} error={fieldErrors.origin}>{control => <Input {...control} readOnly={locked} className="read-only:cursor-not-allowed" maxLength={200} value={key} onChange={e => { setKey(e.target.value); clearFieldError('origin'); }} />}</FormField><FormField id={`${uid}-name`} label={c.targetName}>{control => <Input {...control} readOnly={locked} className="read-only:cursor-not-allowed" maxLength={200} value={name} onChange={e => setName(e.target.value)} />}</FormField></div>
          <DraftButton locked={locked} variant="secondary" disabled={targets.length >= 50} onClick={addTarget}>{c.addTarget}</DraftButton>
          {targetError && <p role="alert">{c.invalidTarget}</p>}
          </div>
        </section>
        <QuestPicker selected={quest} onSelect={next => { setQuest(next); clearFieldError('quest'); }} locked={locked} error={fieldErrors.quest} focusId={`${uid}-quest`} />
      </div>
      {/* Outside the scrolling fields, so a failed save and its way forward show from any scroll position (#4784). On a low window this area scrolls before the buttons give way. One alert region speaks per attempt even when originTooLarge and failure coincide. */}
      {(originTooLarge || failure) && <div className="max-h-1/2 min-h-0 overflow-y-auto px-1 py-3">
        <div key={attempt} role="alert" className="space-y-3">
          {originTooLarge && <Callout tone="red" title={c.origin}><p>{c.originTooLarge}</p><Button type="button" variant="secondary" disabled={create.pending} onClick={event => { excludedByFocus.current = holdsFocus(event); setOrigin(null); setServerOriginTooLarge(false); setTargetOpen(true); clear(); saveRequest.clear(); }}>{c.excludeOrigin}</Button></Callout>}
          {failure && <Callout tone={unconfirmed ? 'amber' : 'red'} title={failure.title}><p>{failure.body}</p>{saveRequest.canRetry && <Button type="button" variant="secondary" disabled={create.pending} onClick={event => { if (holdsFocus(event)) saveButton.current?.focus(); saveRequest.retry(); }}>{c.retry}</Button>}</Callout>}
        </div>
      </div>}
      {/* While a save is on its way or not confirmed the button is marked, not natively disabled, so it keeps the focus; the form refuses a second submit. */}
      <div className="flex shrink-0 justify-end gap-2 border-t border-border-subtle pt-3"><Button type="button" variant="secondary" disabled={create.pending} onClick={requestClose}>{c.cancel}</Button><Button ref={saveButton} type="submit" disabled={!create.ready} aria-disabled={locked || undefined} aria-busy={create.pending || undefined} className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50">{create.pending ? c.saving : c.save}</Button></div>
    </form>
  </SheetContent></Sheet>
  <Dialog open={discard} onOpenChange={setDiscard}><DialogContent closeLabel={c.cancel}><DialogHeader><DialogTitle>{c.discard}</DialogTitle><DialogDescription>{unconfirmed ? c.createUnknownClose : c.createDescription}</DialogDescription></DialogHeader><DialogFooter><Button variant="secondary" onClick={() => setDiscard(false)}>{c.continueEditing}</Button><Button variant="destructive" onClick={() => setDiscarded(true)}>{c.discardConfirm}</Button></DialogFooter></DialogContent></Dialog></>;
}

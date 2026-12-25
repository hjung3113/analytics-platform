import { isUuid } from '@ap/contracts';
import { useDetailReading } from '@ap/components';
import { useI18n, usePlatform, useUnsavedGuard } from '@ap/kernel';
import { Button, FormField, Input, useImeEnterGuard } from '@ap/ui';
import { createContext, useCallback, useContext, useId, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { vfText, type LifecycleApi, type useSubject, type WriteResult } from '@ap/feature-screens/operator-screens/log-lifecycle';
import { actionNamed, VF_ITEM_UNLINKED, type VfDetail, type VfReview } from '../../endpoints';
import { stateChangeErrorText, vfItemText } from '../../messages';
import { useIssueNoLookup } from '../issue/issueNoLookup';

type Text = { readonly ko: string; readonly en: string };
/** Which of the two writes a permission holder is offered; each needs its own right (`lifecycle:issue-contribute`, `-link`). */
export type VfIssueRights = { create: boolean; link: boolean };
type Command = 'create' | 'link';
const ACTION = { create: 'vfItemCreateIssue', link: 'vfItemLinkIssue' } as const;
type Field = 'title' | 'issue';
type Answer = { message: Text; field?: Field } | null;
type Prepared = { fields: Record<string, unknown> } | { failure: WriteResult };

const refused = (outcome: string, fieldErrors: WriteResult['fieldErrors'] = []): WriteResult => ({ outcome, data: null, version: null, fieldErrors });
/** A VI-n that does not resolve answers as the link write would, so one table below says why. */
const LOOKUP_FAILURE = {
  malformed: refused('invalid', [{ path: ['issueId'], code: 'malformed' }]),
  not_found: refused('not_found'),
  error: refused('error'),
} as const;

const own = <T,>(table: Readonly<Record<string, T>>, key: string): T | undefined => (Object.hasOwn(table, key) ? table[key] : undefined);

function answerOf(which: Command, result: WriteResult): Answer {
  switch (result.outcome) {
    case 'ok': return null;
    case 'conflict': return { message: vfItemText.linkConflict };
    case 'forbidden': return { message: vfItemText.linkForbidden };
    case 'not_found': return { message: vfItemText.linkNotFound, ...(which === 'link' ? { field: 'issue' } : {}) };
    case 'unknown': return { message: vfItemText.linkUnknown };
    case 'invalid': {
      const [first] = result.fieldErrors;
      const field = first?.path[0];
      if (field === 'title') return { message: own(vfItemText.titleErrors, first?.code ?? '') ?? vfItemText.linkError, field: 'title' };
      if (field === 'issueId') return { message: stateChangeErrorText.duplicateOfIssueId.malformed, field: 'issue' };
      if (field === 'expectedVersion') return { message: vfItemText.alreadyLinked };
      return { message: vfItemText.linkError };
    }
    default: return { message: vfItemText.linkError };
  }
}

/** The item has a link now, this write's or another person's. */
const isLinked = (result: WriteResult | null) => result?.outcome === 'ok' || result?.outcome === 'conflict';

function rereads(which: Command, result: WriteResult): boolean {
  const { outcome, fieldErrors } = result;
  const refusals = actionNamed(ACTION[which]).invalidatesOnRefusal;
  if (outcome === 'ok' || outcome === 'conflict' || outcome === 'unknown') return true;
  if (outcome === 'not_found' || outcome === 'forbidden') return refusals?.outcomes?.includes(outcome) ?? false;
  return outcome === 'invalid' && fieldErrors.some(error => refusals?.codes?.includes(error.code));
}

type Fields = { title: string; issueNo: string };
/** `sent` marks text whose write has no certain answer yet: in flight, or answered `unknown`. `answer` is what the last write said. */
type KeptDraft = Fields & { sent: boolean; answer: Answer };
const emptyFields: Fields = { title: '', issueNo: '' };
const hasText = ({ title, issueNo }: Fields) => title.trim() !== '' || issueNo.trim() !== '';

function useDraftStore() {
  const [drafts, setDrafts] = useState<ReadonlyMap<string, KeptDraft>>(() => new Map());
  const writes = useMemo(() => {
    function put(owner: string, next: (kept: KeptDraft | undefined) => KeptDraft | undefined) {
      setDrafts(current => {
        const kept = current.get(owner);
        const draft = next(kept);
        if (draft === kept) return current;
        const updated = new Map(current);
        if (draft) updated.set(owner, draft);
        else updated.delete(owner);
        return updated;
      });
    }
    return {
      edit: (owner: string, change: Partial<Fields>) => put(owner, kept => {
        const draft = { ...(kept ?? emptyFields), ...change, sent: false, answer: null };
        return draft.title || draft.issueNo ? draft : undefined;
      }),
      markSent: (owner: string, fields: Fields) => put(owner, () => ({ ...fields, sent: true, answer: null })),
      /** After a certain refusal the text counts as unsent again. */
      refuse: (owner: string, answer: Answer, certain: boolean) => put(owner, kept => kept && { ...kept, sent: !certain, answer }),
      drop: (owner: string) => put(owner, () => undefined),
      dropUnsent: (owner: string) => put(owner, kept => (kept?.sent ? kept : undefined)),
    };
  }, []);
  return { drafts, ...writes };
}

/** `result` is null when the delivery was rejected, which leaves open whether the write was made. */
type Delivery = { command: Command; result: WriteResult | null; answer: Answer };
type OpenForm = { owner: string; deliver(delivery: Delivery): void };
type Sending = { owner: string; command: Command };
type Write = Sending & { fields: Record<string, unknown>; text: Fields; onChanged: (() => void) | undefined };

/**
 * The create and link writes of every item, above the drawer, so an answer settles the text it was sent with also when that drawer has
 * closed or shows another item. One write is in flight at a time: `useMenuAction` would ignore the input of a second.
 */
function useIssueWrites(api: Pick<LifecycleApi, 'useAction'>) {
  const actions = { create: api.useAction(ACTION.create), link: api.useAction(ACTION.link) };
  const { drafts, edit, markSent, refuse, drop, dropUnsent } = useDraftStore();
  const [inFlight, setInFlight] = useState<Sending | null>(null);
  const occupied = useRef(false);
  const openForm = useRef<OpenForm | null>(null);

  async function run({ owner, command, fields, text, onChanged }: Write) {
    markSent(owner, text);
    setInFlight({ owner, command });
    let result: WriteResult | null = null;
    try {
      result = await actions[command].run(fields, { expectedVersion: VF_ITEM_UNLINKED });
    } catch {
      // An already-sent write may still finish, so the text stays marked as sent.
    }
    occupied.current = false;
    setInFlight(null);
    const answer = result ? answerOf(command, result) : { message: vfItemText.linkError };
    if (isLinked(result)) drop(owner);
    else refuse(owner, answer, !!result && result.outcome !== 'unknown');
    if (result && rereads(command, result)) onChanged?.();
    if (openForm.current?.owner === owner) openForm.current.deliver({ command, result, answer });
  }
  return {
    drafts, edit, drop, dropUnsent, inFlight,
    /** False when another write is in flight; nothing is sent then. */
    send(write: Write): boolean {
      if (occupied.current) return false;
      occupied.current = true;
      void run(write);
      return true;
    },
    /** The open drawer's form, which shows the answer to its item's write whichever drawer sent it. */
    attach(form: OpenForm) {
      openForm.current = form;
      return () => { if (openForm.current === form) openForm.current = null; };
    },
  };
}
const IssueWriteHost = createContext<ReturnType<typeof useIssueWrites> | null>(null);

/**
 * Keeps the typed text of every item's form, by Scope, user and item, and its writes above the drawer that closes and the Scope that
 * changes. The host mounts it per session. It asks before the reader leaves with any of the text, whichever Scope it belongs to.
 */
export function VfIssueDraftScope({ api, children }: { api: Pick<LifecycleApi, 'useAction'>; children: ReactNode }) {
  const host = useIssueWrites(api);
  useUnsavedGuard([...host.drafts.values()].some(hasText));
  return <IssueWriteHost.Provider value={host}>{children}</IssueWriteHost.Provider>;
}

/**
 * What the row does once, the next time it draws after an answer. A field answer focuses its field. An answer
 * that re-reads the item: the drawer keeps the row behind the re-read's loading, hidden (`regions.reading`), and after an `ok`
 * the link the new answer draws takes focus. The `reread` mark is set at submit so either row can handle the landing
 * when the re-read and the write answer arrive in either order.
 */
type Landing = { kind: 'field'; field: Field } | { kind: 'reread'; focusLink: boolean };

type IssueGate = Record<Command, Pick<ReturnType<typeof useSubject<VfReview>>, 'send' | 'isCurrent'>> & { isVisible(): boolean };

/**
 * One item's form over the host's text and writes. It stays above the drawer's protected regions, so the success landing passes
 * from the offer to the linked issue.
 */
export function useVfIssueOffer(binding: string, onChanged: (() => void) | undefined, gate: IssueGate) {
  const { user, global } = usePlatform();
  const findIssueNo = useIssueNoLookup();
  const host = useContext(IssueWriteHost);
  if (!host) throw new Error('Missing VF issue draft host');
  const { drafts, edit: editDraft, drop, dropUnsent, inFlight, attach } = host;
  const owner = JSON.stringify([global.scopeId, user.id, binding]);
  const kept = drafts.get(owner);
  const { title, issueNo } = kept ?? emptyFields;
  // Text kept from before comes back with the form open, so the reader sees it.
  const initial = { owner, open: !!kept && (hasText(kept) || !!kept.answer), answer: kept?.answer ?? null };
  const [held, setView] = useState(initial);
  if (held.owner !== owner) setView(initial);
  const view = held.owner === owner ? held : initial;
  /** The link command whose VI-n is being looked up. The lookup ends with this drawer; nothing was sent yet. */
  const [preparing, setPreparing] = useState<Sending | null>(null);
  const ownPreparing = preparing?.owner === owner ? preparing : null;
  const landing = useRef<Landing | null>(null);
  const update = (change: { open?: boolean; answer?: Answer }) => setView(old => old.owner === owner ? { ...old, ...change } : old);
  const edit = (change: Partial<Fields>) => editDraft(owner, change);
  /** The item was refused: text without a write of unknown result goes. */
  const withdraw = useCallback(() => dropUnsent(owner), [dropUnsent, owner]);
  /** The item has its link, so no form is left to send or clear the text in. */
  const retire = useCallback(() => drop(owner), [drop, owner]);
  const answer = (next: Answer) => {
    if (next?.field) landing.current = { kind: 'field', field: next.field };
    update({ answer: next });
  };
  /** The command the reader waits for: this item's, or another item's write that has to be answered first. */
  const sending = (inFlight ?? ownPreparing)?.command ?? null;
  const busy = sending !== null;
  /** This item's own text is on its way. */
  const locked = inFlight?.owner === owner || ownPreparing !== null;

  // Attached anew after every render, so the answer meets the gate of the drawer as it stands.
  useLayoutEffect(() => attach({
    owner,
    deliver({ command, result, answer: next }) {
      const mark = landing.current;
      if (!result) {
        // A rejected delivery clears the landing. An already-sent write may still finish and invalidate reads.
        if (mark?.kind === 'reread') landing.current = null;
        if (gate[command].isCurrent()) answer(next);
        return;
      }
      if (!gate[command].isCurrent()) return;
      if (mark?.kind === 'reread' && result.outcome !== 'ok') landing.current = rereads(command, result) ? { ...mark, focusLink: false } : null;
      if (isLinked(result)) update({ open: false });
      answer(next);
    },
  }));

  function canSend(which: Command, item: VfDetail) {
    if (!gate.isVisible()) return false;
    let unlinked = false;
    gate[which].send(current => {
      const live = current.selected;
      unlinked = live?.issueLink === 'none' && live.itemId === item.itemId && live.requestId === item.requestId;
    });
    return unlinked;
  }

  /** Dispatches ready fields in the submit turn, before opening another item can replace the drawer. */
  function dispatch(which: Command, item: VfDetail, prepared: Prepared) {
    if (!canSend(which, item)) return;
    if ('failure' in prepared) {
      answer(answerOf(which, prepared.failure));
      return;
    }
    if (!host?.send({ owner, command: which, fields: prepared.fields, text: { title, issueNo }, onChanged })) return;
    // The re-read may complete before the answer is delivered, so mark the landing now.
    landing.current = { kind: 'reread', focusLink: true };
    update({ answer: null });
  }

  async function lookUpAndLink(item: VfDetail, target: Record<string, unknown>, text: string) {
    if (!canSend('link', item)) return;
    const attempt: Sending = { owner, command: 'link' };
    setPreparing(attempt);
    update({ answer: null });
    try {
      const found = await findIssueNo(item.projectId, text);
      dispatch('link', item, found.kind === 'found' ? { fields: { ...target, issueId: found.id } } : { failure: LOOKUP_FAILURE[found.kind] });
    } catch {
      if (gate.link.isCurrent()) answer({ message: vfItemText.linkError });
    } finally {
      setPreparing(current => current === attempt ? null : current);
    }
  }

  function create(item: VfDetail) {
    if (busy || !canSend('create', item)) return;
    const trimmed = title.trim();
    if (!trimmed) { answer({ message: vfItemText.titleErrors.required, field: 'title' }); return; }
    dispatch('create', item, { fields: { requestId: item.requestId, itemId: item.itemId, title: trimmed } });
  }

  function link(item: VfDetail) {
    if (busy) return;
    const text = issueNo.trim();
    const target = { requestId: item.requestId, itemId: item.itemId };
    if (isUuid(text)) dispatch('link', item, { fields: { ...target, issueId: text } });
    else void lookUpAndLink(item, target, text);
  }

  return { state: { open: view.open, answer: view.answer, title, issueNo, sending }, busy, locked, landing, update, edit, create, link, withdraw, retire };
}
export type VfIssueOffer = ReturnType<typeof useVfIssueOffer>;

/** The answer line shared by the offer and the link that replaced it. */
function AnswerLine({ answer }: { answer: Answer }) {
  const { tx } = useI18n();
  return answer ? <p role="alert" className="break-keep text-xs text-text-danger-label">{tx(answer.message)}</p> : null;
}

/** «사람 등록 항목으로 토론»: create a new item with a title in the request's Round, or link an existing one by VI-n. */
function VfIssueOfferForm({ item, rights, offer }: { item: VfDetail; rights: VfIssueRights; offer: VfIssueOffer }) {
  const { tx } = useI18n();
  const id = useId();
  const ime = useImeEnterGuard();
  const { state, busy, locked, landing, update, edit } = offer;
  const { open, title, issueNo, answer, sending } = state;
  const titleInput = useRef<HTMLInputElement>(null);
  const issueInput = useRef<HTMLInputElement>(null);
  const reading = useDetailReading();
  // The offer shown again after an `unknown` answer's re-read consumes the mark, so a later unrelated re-read does not land on it.
  useLayoutEffect(() => {
    if (!reading && landing.current?.kind === 'reread') landing.current = null;
  }, [landing, reading]);
  useLayoutEffect(() => {
    const mark = landing.current;
    if (reading || locked || mark?.kind !== 'field') return;
    const input = (mark.field === 'title' ? titleInput : issueInput).current;
    if (!input || input.closest('[hidden]')) return;
    input.focus();
    if (input.ownerDocument.activeElement === input) landing.current = null;
  }, [landing, answer, locked, reading]);

  function submit(event: FormEvent<HTMLFormElement>, run: (item: VfDetail) => void) {
    event.preventDefault();
    run(item);
  }

  const message = answer ? tx(answer.message) : undefined;
  return <div className="grid min-w-0 gap-2">
    <Button type="button" size="sm" variant="outline" className="justify-self-start" aria-expanded={open} aria-controls={`${id}-forms`}
      onClick={() => update({ open: !open })}>{tx(vfItemText.discuss)}</Button>
    {open ? <div id={`${id}-forms`} className="grid min-w-0 gap-3">
      {rights.create ? <form noValidate className="grid gap-2" onSubmit={event => submit(event, offer.create)} onKeyDown={ime.onKeyDown} onCompositionStart={ime.onCompositionStart} onCompositionEnd={ime.onCompositionEnd}>
        <FormField label={tx(vfItemText.createTitle)} required error={answer?.field === 'title' ? message : undefined}>
          {control => <Input {...control} ref={titleInput} value={title} disabled={locked} onChange={event => edit({ title: event.target.value })} />}
        </FormField>
        <Button type="submit" size="sm" variant="secondary" className="justify-self-start" disabled={busy}>{sending === 'create' ? tx(vfItemText.creating) : tx(vfItemText.create)}</Button>
      </form> : null}
      {rights.link ? <form noValidate className="grid gap-2" onSubmit={event => submit(event, offer.link)} onKeyDown={ime.onKeyDown} onCompositionStart={ime.onCompositionStart} onCompositionEnd={ime.onCompositionEnd}>
        <FormField label={tx(vfItemText.linkNo)} required hint={tx(vfItemText.linkHint)} error={answer?.field === 'issue' ? message : undefined}>
          {control => <Input {...control} ref={issueInput} value={issueNo} disabled={locked} onChange={event => edit({ issueNo: event.target.value })} />}
        </FormField>
        <Button type="submit" size="sm" variant="secondary" className="justify-self-start" disabled={busy || !issueNo.trim()}>{sending === 'link' ? tx(vfItemText.linking) : tx(vfItemText.link)}</Button>
      </form> : null}
      {!answer?.field ? <AnswerLine answer={answer} /> : null}
    </div> : null}
  </div>;
}

/** The linked issue's opener. Drawn by the re-read after the person's own create or link, it takes focus. */
function LinkedIssue({ issueId, label, offer, onOpenIssue }: { issueId: string; label: string; offer: VfIssueOffer; onOpenIssue(issueId: string): void }) {
  const button = useRef<HTMLButtonElement>(null);
  const { locked, landing, state: { answer } } = offer;
  const reading = useDetailReading();
  useLayoutEffect(() => {
    // A reread can draw a link before the action settles. Its result decides whether the link takes focus.
    if (reading || locked) return;
    const mark = landing.current;
    landing.current = null;
    // The drawer has put the reader's place back before this runs, so focus scrolls only as far as the link needs.
    if (mark?.kind === 'reread' && mark.focusLink) button.current?.focus();
  }, [answer, locked, landing, reading]);
  const opener = <Button ref={button} type="button" variant="link" size="toolbar" className="h-auto justify-start whitespace-normal text-left"
    onClick={() => onOpenIssue(issueId)}>{label}</Button>;
  return answer ? <div className="grid min-w-0 justify-items-start gap-1">{opener}<AnswerLine answer={answer} /></div> : opener;
}

/**
 * The 사람 등록 항목 value of a VF item (#3809, API doc «VF item discussion issue»): a visible link opens the issue; `none`
 * offers create or link to a holder of either right and reads «없음» to everyone else. `hidden` draws no row (the caller).
 */
export function VfIssueLink({ item, rights, offer, label, onOpenIssue }: {
  item: VfDetail; rights: VfIssueRights; offer: VfIssueOffer;
  /** `VI-n 제목` when the Round's loaded issue page has the linked issue; otherwise «연결된 항목 열기». */
  label: string | undefined;
  onOpenIssue(issueId: string): void;
}) {
  const { tx } = useI18n();
  const issueId = item.issueLink === 'visible' ? item.validationIssueId : null;
  if (issueId) return <LinkedIssue issueId={issueId} label={label ?? tx(vfItemText.openIssue)} offer={offer} onOpenIssue={onOpenIssue} />;
  if (!rights.create && !rights.link) return <span>{tx(vfText.none)}</span>;
  return <VfIssueOfferForm item={item} rights={rights} offer={offer} />;
}

/** `hidden` (a link to an item the viewer cannot see) and a `visible` link without its id draw no row at all. */
export function showsIssueRow(item: VfDetail): boolean {
  return item.issueLink === 'none' || (item.issueLink === 'visible' && !!item.validationIssueId);
}

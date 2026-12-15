import { isUuid } from '@ap/contracts';
import { useDetailReading } from '@ap/components';
import { useI18n, usePlatform } from '@ap/kernel';
import { Button, FormField, Input, useImeEnterGuard } from '@ap/ui';
import { createContext, useContext, useId, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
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

function rereads(which: Command, result: WriteResult): boolean {
  const { outcome, fieldErrors } = result;
  const refusals = actionNamed(ACTION[which]).invalidatesOnRefusal;
  if (outcome === 'ok' || outcome === 'conflict' || outcome === 'unknown') return true;
  if (outcome === 'not_found' || outcome === 'forbidden') return refusals?.outcomes?.includes(outcome) ?? false;
  return outcome === 'invalid' && fieldErrors.some(error => refusals?.codes?.includes(error.code));
}

type Draft = { open: boolean; title: string; issueNo: string; answer: Answer };
const emptyDraft: Draft = { open: false, title: '', issueNo: '', answer: null };
type Submission = { binding: string; draft: Draft };
const DraftHost = createContext<{
  held: Submission | null;
  remember(binding: string, draft: Draft): Submission;
  settle(submission: Submission, draft: Draft | null): void;
} | null>(null);

/** A denied read can close the drawer. Keep the last submitted draft above it, within its session and Scope. */
export function VfIssueDraftScope({ children }: { children: ReactNode }) {
  const [held, setHeld] = useState<Submission | null>(null);
  function remember(binding: string, draft: Draft) {
    const submission = { binding, draft };
    setHeld(submission);
    return submission;
  }
  function settle(submission: Submission, draft: Draft | null) {
    setHeld(current => {
      if (current !== submission) return current;
      return draft ? { ...submission, draft } : null;
    });
  }
  return <DraftHost.Provider value={{ held, remember, settle }}>{children}</DraftHost.Provider>;
}

/**
 * What the row does once, the next time it draws after an answer. A field answer focuses its field. An answer
 * that re-reads the item: the drawer keeps the row behind the re-read's loading, hidden (`regions.reading`), and after an `ok`
 * the link the new answer draws takes focus. The `reread` mark is set at submit so either row can handle the landing
 * when the re-read and the write answer arrive in either order.
 */
type Landing = { kind: 'field'; field: Field } | { kind: 'reread'; focusLink: boolean };
type Reread = Extract<Landing, { kind: 'reread' }>;

type IssueGate = Record<Command, Pick<ReturnType<typeof useSubject<VfReview>>, 'send' | 'isCurrent'>> & { isVisible(): boolean };

/**
 * Own the write above the drawer's protected regions. The scoped host retains submitted text if a denied re-read closes
 * the drawer, and the success landing passes from the offer to the linked issue.
 */
export function useVfIssueOffer(api: Pick<LifecycleApi, 'useAction'>, binding: string, onChanged: (() => void) | undefined, gate: IssueGate) {
  const { user } = usePlatform();
  const actions = { create: api.useAction(ACTION.create), link: api.useAction(ACTION.link) };
  const findIssueNo = useIssueNoLookup();
  const host = useContext(DraftHost);
  const owner = JSON.stringify([user.id, binding]);
  const initial = host?.held?.binding === owner ? host.held.draft : emptyDraft;
  const [held, setHeld] = useState(() => ({ owner, draft: initial }));
  if (held.owner !== owner) setHeld({ owner, draft: initial });
  const draft = held.owner === owner ? held.draft : initial;
  const [inFlight, setInFlight] = useState<{ owner: string; command: Command } | null>(null);
  const sending = inFlight?.owner === owner ? inFlight.command : null;
  const landing = useRef<Landing | null>(null);
  const update = (change: Partial<Draft>) => setHeld(old => old.owner === owner ? { owner, draft: { ...old.draft, ...change } } : old);
  const answer = (next: Answer) => {
    if (next?.field) landing.current = { kind: 'field', field: next.field };
    update({ answer: next });
  };
  const busy = sending !== null || actions.create.pending || actions.link.pending;

  function canSend(which: Command, item: VfDetail) {
    if (!gate.isVisible()) return false;
    let unlinked = false;
    gate[which].send(current => {
      const live = current.selected;
      unlinked = live?.issueLink === 'none' && live.itemId === item.itemId && live.requestId === item.requestId;
    });
    return unlinked;
  }

  async function send(which: Command, item: VfDetail, preparation: Prepared | (() => Promise<Prepared>)) {
    if (!canSend(which, item)) return;
    const attempt = { owner, command: which };
    setInFlight(attempt);
    update({ answer: null });
    let mark: Reread | undefined;
    try {
      // Dispatch ready fields in the submit turn, before opening another item can replace the drawer.
      const prepared = typeof preparation === 'function' ? await preparation() : preparation;
      if (!canSend(which, item)) return;
      if ('failure' in prepared) {
        answer(answerOf(which, prepared.failure));
        return;
      }
      const submission = host?.remember(owner, { ...draft, answer: null });
      // The re-read may complete before run delivers its answer, so mark the landing before dispatch.
      mark = { kind: 'reread', focusLink: true };
      landing.current = mark;
      const result = await actions[which].run(prepared.fields, { expectedVersion: VF_ITEM_UNLINKED });
      if (!gate[which].isCurrent()) return;
      const refresh = rereads(which, result);
      if (landing.current === mark && result.outcome !== 'ok') landing.current = refresh ? { ...mark, focusLink: false } : null;
      if (refresh) onChanged?.();
      const next = answerOf(which, result);
      if (result.outcome === 'ok' || result.outcome === 'conflict') {
        update(emptyDraft);
        if (submission) host?.settle(submission, null);
      } else if (submission) {
        host?.settle(submission, { ...draft, answer: next });
      }
      answer(next);
    } catch {
      // A rejected delivery clears the landing. An already-sent write may still finish and invalidate reads.
      if (landing.current === mark) landing.current = null;
      if (gate[which].isCurrent()) answer({ message: vfItemText.linkError });
    } finally {
      setInFlight(current => current === attempt ? null : current);
    }
  }

  function create(item: VfDetail) {
    if (busy || !canSend('create', item)) return;
    const title = draft.title.trim();
    if (!title) { answer({ message: vfItemText.titleErrors.required, field: 'title' }); return; }
    void send('create', item, { fields: { requestId: item.requestId, itemId: item.itemId, title } });
  }

  function link(item: VfDetail) {
    if (busy) return;
    const text = draft.issueNo.trim();
    const target = { requestId: item.requestId, itemId: item.itemId };
    if (isUuid(text)) {
      void send('link', item, { fields: { ...target, issueId: text } });
      return;
    }
    void send('link', item, async () => {
      const found = await findIssueNo(item.projectId, text);
      if (found.kind !== 'found') return { failure: LOOKUP_FAILURE[found.kind] };
      return { fields: { ...target, issueId: found.id } };
    });
  }

  return { state: { ...draft, sending }, busy, landing, update, create, link };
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
  const { state, busy, landing, update } = offer;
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
    if (reading || busy || mark?.kind !== 'field') return;
    const input = (mark.field === 'title' ? titleInput : issueInput).current;
    if (!input || input.closest('[hidden]')) return;
    input.focus();
    if (input.ownerDocument.activeElement === input) landing.current = null;
  }, [landing, answer, busy, reading]);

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
          {control => <Input {...control} ref={titleInput} value={title} disabled={busy} onChange={event => update({ title: event.target.value })} />}
        </FormField>
        <Button type="submit" size="sm" variant="secondary" className="justify-self-start" disabled={busy}>{sending === 'create' ? tx(vfItemText.creating) : tx(vfItemText.create)}</Button>
      </form> : null}
      {rights.link ? <form noValidate className="grid gap-2" onSubmit={event => submit(event, offer.link)} onKeyDown={ime.onKeyDown} onCompositionStart={ime.onCompositionStart} onCompositionEnd={ime.onCompositionEnd}>
        <FormField label={tx(vfItemText.linkNo)} required hint={tx(vfItemText.linkHint)} error={answer?.field === 'issue' ? message : undefined}>
          {control => <Input {...control} ref={issueInput} value={issueNo} disabled={busy} onChange={event => update({ issueNo: event.target.value })} />}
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
  const { busy, landing, state: { answer } } = offer;
  const reading = useDetailReading();
  useLayoutEffect(() => {
    // A reread can draw a link before the action settles. Its result decides whether the link takes focus.
    if (reading || busy) return;
    const mark = landing.current;
    landing.current = null;
    // The drawer has put the reader's place back before this runs, so focus scrolls only as far as the link needs.
    if (mark?.kind === 'reread' && mark.focusLink) button.current?.focus();
  }, [answer, busy, landing, reading]);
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

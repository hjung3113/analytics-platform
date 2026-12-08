import { isUuid } from '@ap/contracts';
import { useI18n, usePlatform } from '@ap/kernel';
import { Button, FormField, Input, useImeEnterGuard } from '@ap/ui';
import { useId, useLayoutEffect, useRef, useState, type FormEvent, type RefObject } from 'react';
import { vfText, type LifecycleApi, type WriteResult } from '@ap/feature-screens/operator-screens/log-lifecycle';
import { VF_ITEM_UNLINKED, type VfDetail } from '../../endpoints';
import { stateChangeErrorText, vfItemText } from '../../messages';
import { useIssueNoLookup } from '../issue/issueNoLookup';

type Text = { readonly ko: string; readonly en: string };
/** Which of the two writes a permission holder is offered; each needs its own right (`lifecycle:issue-contribute`, `-link`). */
export type VfIssueRights = { create: boolean; link: boolean };
type Field = 'title' | 'issue';
type Answer = { message: Text; field?: Field } | null;

const refused = (outcome: string, fieldErrors: WriteResult['fieldErrors'] = []): WriteResult => ({ outcome, data: null, version: null, fieldErrors });
/** A VI-n that does not resolve answers as the link write would, so one table below says why. */
const LOOKUP_FAILURE = {
  malformed: refused('invalid', [{ path: ['issueId'], code: 'malformed' }]),
  not_found: refused('not_found'),
  error: refused('error'),
} as const;

const own = <T,>(table: Readonly<Record<string, T>>, key: string): T | undefined => (Object.hasOwn(table, key) ? table[key] : undefined);

/**
 * What one create or link answer leaves on screen. `ok`, `conflict` and `unknown` re-read the item (the Kernel invalidates
 * `vfReviewItems`), whose link state then speaks for itself; `conflict` and `unknown` also say why. Every other answer keeps
 * the input and says why.
 */
function answerOf(result: WriteResult): Answer {
  switch (result.outcome) {
    case 'ok': return null;
    case 'conflict': return { message: vfItemText.linkConflict };
    case 'forbidden': return { message: vfItemText.linkForbidden };
    case 'not_found': return { message: vfItemText.linkNotFound, field: 'issue' };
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

/** The answers on which the Kernel re-reads `vfReviewItems` (`actionRequest`): the write may have linked the item. */
const rereads = (outcome: string) => outcome === 'ok' || outcome === 'conflict' || outcome === 'unknown';

/** The offer's own state: open, the typed inputs, the last answer and the write in flight. Owned by the session user who typed it. */
type OfferState = { owner: string; open: boolean; title: string; issueNo: string; answer: Answer; sending: 'create' | 'link' | null };
const freshOffer = (owner: string): OfferState => ({ owner, open: false, title: '', issueNo: '', answer: null, sending: null });

/**
 * What the row does once, the next time it draws after an answer. A field answer focuses its field (LOG-03 analog). An answer
 * that re-reads the item hides the detail's regions while the re-read loads, which unmounts the row and lets its scroll areas
 * fall back to the top: the row drawn by the new answer restores the offsets taken at submit, and after an `ok` the new link
 * takes focus. The `reread` mark is set at submit, because the row the re-read draws may come before or after the write's
 * answer reaches `send` (see `settled`).
 */
type Landing = { kind: 'field'; field: Field } | { kind: 'reread'; tops: readonly number[]; focusLink: boolean };
type Reread = Extract<Landing, { kind: 'reread' }>;

/**
 * What the submit's `reread` mark becomes once the answer is known, if the row the re-read drew has not consumed it yet: an
 * `ok` keeps it, so the new link takes focus; `conflict` and `unknown` still re-read but focus nothing; any other answer
 * re-reads nothing, so the mark goes, or a later, unrelated re-read would land on it.
 */
function settled(mark: Reread, outcome: string): Reread | null {
  if (outcome === 'ok') return mark;
  if (rereads(outcome)) return { ...mark, focusLink: false };
  return null;
}

/** The areas around a node that scroll by their style, innermost first, whether or not they overflow right now. */
function scrollAreas(node: Element): HTMLElement[] {
  const areas: HTMLElement[] = [];
  for (let element = node.parentElement; element; element = element.parentElement) {
    const { overflowY } = getComputedStyle(element);
    if (overflowY === 'auto' || overflowY === 'scroll') areas.push(element);
  }
  return areas;
}

/** Consumes a `reread` landing: the same areas around the newly drawn row get the offsets back, innermost first. */
function land(landing: RefObject<Landing | null>, node: Element | null): Reread | null {
  const mark = landing.current;
  if (mark?.kind !== 'reread' || !node) return null;
  landing.current = null;
  scrollAreas(node).forEach((area, index) => {
    const top = mark.tops[index];
    if (top !== undefined) area.scrollTop = top;
  });
  return mark;
}

/**
 * The create and link writes and the offer's state, for the detail to hold above its protected regions (#3809). A create or
 * link answered `ok`, `conflict` or `unknown` makes the Kernel re-read `vfReviewItems`, and that re-read unmounts the row while
 * it loads, before the write's promise settles (the invalidation renders first). A write owned inside the row would be
 * dropped there (the Kernel never delivers to an unmounted owner), and so would the answer, the typed input and the focus.
 */
export function useVfIssueOffer(api: Pick<LifecycleApi, 'useAction'>, onChanged: () => void) {
  const { user } = usePlatform();
  const actions = { create: api.useAction('vfItemCreateIssue'), link: api.useAction('vfItemLinkIssue') };
  const findIssueNo = useIssueNoLookup();
  const [held, setHeld] = useState(() => freshOffer(user.id));
  // Typed input and answers belong to the person who typed them: another session user starts from a closed, empty offer.
  if (held.owner !== user.id) setHeld(freshOffer(user.id));
  const state = held.owner === user.id ? held : freshOffer(user.id);
  const landing = useRef<Landing | null>(null);
  const owner = user.id;
  const update = (change: Partial<Omit<OfferState, 'owner'>>) => setHeld(old => (old.owner === owner ? { ...old, ...change } : old));
  const answer = (next: Answer) => {
    if (next?.field) landing.current = { kind: 'field', field: next.field };
    update({ answer: next });
  };
  const busy = state.sending !== null || actions.create.pending || actions.link.pending;

  async function send(which: 'create' | 'link', origin: Element, run: () => Promise<WriteResult>) {
    // Set before the write: a re-read can draw the row before this call resumes after its `await`, and must find the mark.
    const mark: Reread = { kind: 'reread', tops: scrollAreas(origin).map(area => area.scrollTop), focusLink: true };
    landing.current = mark;
    update({ sending: which, answer: null });
    try {
      const result = await run();
      if (landing.current === mark) landing.current = settled(mark, result.outcome);
      if (rereads(result.outcome)) onChanged();
      // A link (`ok`, `conflict`) ends the offer; `unknown` keeps it open with the input, in case the item is still unlinked.
      if (result.outcome === 'ok' || result.outcome === 'conflict') update({ open: false, title: '', issueNo: '' });
      answer(answerOf(result));
    } catch {
      // A delivery the Kernel rejects (session or host replaced) writes nothing and re-reads nothing; say the link did not happen.
      if (landing.current === mark) landing.current = null;
      answer({ message: vfItemText.linkError });
    } finally {
      update({ sending: null });
    }
  }

  function create(item: VfDetail, origin: Element) {
    if (busy) return;
    const text = state.title.trim();
    if (!text) { answer({ message: vfItemText.titleErrors.required, field: 'title' }); return; }
    void send('create', origin, () => actions.create.run({ requestId: item.requestId, itemId: item.itemId, title: text }, { expectedVersion: VF_ITEM_UNLINKED }));
  }

  function link(item: VfDetail, origin: Element) {
    if (busy) return;
    const text = state.issueNo.trim();
    void send('link', origin, async () => {
      let issueId = text;
      if (!isUuid(text)) {
        const found = await findIssueNo(item.projectId, text);
        if (found.kind !== 'found') return LOOKUP_FAILURE[found.kind];
        issueId = found.id;
      }
      return actions.link.run({ requestId: item.requestId, itemId: item.itemId, issueId }, { expectedVersion: VF_ITEM_UNLINKED });
    });
  }

  return { state, busy, landing, update, create, link };
}
export type VfIssueOffer = ReturnType<typeof useVfIssueOffer>;

/** A non-field answer, under the offer or the link that replaced it. */
function AnswerLine({ answer }: { answer: Answer }) {
  const { tx } = useI18n();
  return answer && !answer.field ? <p role="alert" className="break-keep text-xs text-text-danger-label">{tx(answer.message)}</p> : null;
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
  const root = useRef<HTMLDivElement>(null);
  // The offer drawn again after an `unknown` answer's re-read keeps the reader's place.
  useLayoutEffect(() => { land(landing, root.current); }, [landing]);
  useLayoutEffect(() => {
    const mark = landing.current;
    if (mark?.kind !== 'field') return;
    landing.current = null;
    (mark.field === 'title' ? titleInput : issueInput).current?.focus();
  }, [landing, answer]);

  function submit(event: FormEvent<HTMLFormElement>, run: (item: VfDetail, origin: Element) => void) {
    event.preventDefault();
    run(item, event.currentTarget);
  }

  const message = answer ? tx(answer.message) : undefined;
  return <div ref={root} className="grid min-w-0 gap-2">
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
      <AnswerLine answer={answer} />
    </div> : null}
  </div>;
}

/** The linked issue's opener. Drawn by the re-read after the person's own create or link, it keeps their place and takes focus. */
function LinkedIssue({ issueId, label, offer, onOpenIssue }: { issueId: string; label: string; offer: VfIssueOffer; onOpenIssue(issueId: string): void }) {
  const button = useRef<HTMLButtonElement>(null);
  const { landing, state } = offer;
  useLayoutEffect(() => {
    // Focus scrolls only as far as the link needs, from the restored offsets.
    if (land(landing, button.current)?.focusLink) button.current?.focus();
  }, [landing]);
  const opener = <Button ref={button} type="button" variant="link" size="toolbar" className="h-auto justify-start whitespace-normal text-left"
    onClick={() => onOpenIssue(issueId)}>{label}</Button>;
  // A `conflict` (linked elsewhere first) or `unknown` answer says so under the link the re-read found.
  return state.answer ? <div className="grid min-w-0 justify-items-start gap-1">{opener}<AnswerLine answer={state.answer} /></div> : opener;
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

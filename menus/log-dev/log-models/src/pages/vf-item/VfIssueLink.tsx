import { isUuid } from '@ap/contracts';
import { useI18n } from '@ap/kernel';
import { Button, FormField, Input, useImeEnterGuard } from '@ap/ui';
import { useId, useState, type FormEvent } from 'react';
import { vfText, type Action, type WriteResult } from '@ap/feature-screens/operator-screens/log-lifecycle';
import { VF_ITEM_UNLINKED, type VfDetail } from '../../endpoints';
import { vfItemText } from '../../messages';
import { useIssueNoLookup } from '../issue/issueNoLookup';

type Text = { readonly ko: string; readonly en: string };
type IssueActions = { create: Action; link: Action };
/** Which of the two writes a permission holder is offered; each needs its own right (`lifecycle:issue-contribute`, `-link`). */
export type VfIssueRights = { create: boolean; link: boolean };
type Answer = { message: Text; field?: 'title' | 'issue' } | null;

const refused = (outcome: string, fieldErrors: WriteResult['fieldErrors'] = []): WriteResult => ({ outcome, data: null, version: null, fieldErrors });
/** A VI-n that does not resolve answers as the link write would, so one table below says why. */
const LOOKUP_FAILURE = {
  malformed: refused('invalid', [{ path: ['issueId'], code: 'malformed' }]),
  not_found: refused('not_found'),
  error: refused('error'),
} as const;

const own = <T,>(table: Readonly<Record<string, T>>, key: string): T | undefined => (Object.hasOwn(table, key) ? table[key] : undefined);

/**
 * What one create or link answer leaves on screen. `ok` and `conflict` re-read the item (the Kernel invalidates
 * `vfReviewItems`), whose link state then speaks for itself; every other answer keeps the input and says why.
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
      if (field === 'issueId') return { message: vfItemText.issueNoMalformed, field: 'issue' };
      if (field === 'expectedVersion') return { message: vfItemText.alreadyLinked };
      return { message: vfItemText.linkError };
    }
    default: return { message: vfItemText.linkError };
  }
}

/** «사람 등록 항목으로 토론»: create a new item with a title in the request's Round, or link an existing one by VI-n. */
function VfIssueOffer({ item, rights, actions }: { item: VfDetail; rights: VfIssueRights; actions: IssueActions }) {
  const { tx } = useI18n();
  const id = useId();
  const ime = useImeEnterGuard();
  const findIssueNo = useIssueNoLookup();
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [issueNo, setIssueNo] = useState('');
  const [answer, setAnswer] = useState<Answer>(null);
  const [sending, setSending] = useState<'create' | 'link' | null>(null);
  const busy = sending !== null || actions.create.pending || actions.link.pending;
  const target = { requestId: item.requestId, itemId: item.itemId };

  async function send(which: 'create' | 'link', run: () => Promise<WriteResult>) {
    setSending(which);
    setAnswer(null);
    try {
      setAnswer(answerOf(await run()));
    } catch {
      // A delivery the Kernel rejects (session or host replaced) writes nothing; say the link did not happen.
      setAnswer({ message: vfItemText.linkError });
    } finally {
      setSending(null);
    }
  }

  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const text = title.trim();
    if (!text) { setAnswer({ message: vfItemText.titleErrors.required ?? vfItemText.linkError, field: 'title' }); return; }
    void send('create', () => actions.create.run({ ...target, title: text }, { expectedVersion: VF_ITEM_UNLINKED }));
  }

  function link(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const text = issueNo.trim();
    void send('link', async () => {
      let issueId = text;
      if (!isUuid(text)) {
        const found = await findIssueNo(item.projectId, text);
        if (found.kind !== 'found') return LOOKUP_FAILURE[found.kind];
        issueId = found.id;
      }
      return actions.link.run({ ...target, issueId }, { expectedVersion: VF_ITEM_UNLINKED });
    });
  }

  const message = answer ? tx(answer.message) : undefined;
  return <div className="grid min-w-0 gap-2">
    <Button type="button" size="sm" variant="outline" className="justify-self-start" aria-expanded={open} aria-controls={`${id}-forms`}
      onClick={() => setOpen(value => !value)}>{tx(vfItemText.discuss)}</Button>
    {open ? <div id={`${id}-forms`} className="grid min-w-0 gap-3">
      {rights.create ? <form noValidate className="grid gap-2" onSubmit={create} onKeyDown={ime.onKeyDown} onCompositionStart={ime.onCompositionStart} onCompositionEnd={ime.onCompositionEnd}>
        <FormField label={tx(vfItemText.createTitle)} required error={answer?.field === 'title' ? message : undefined}>
          {control => <Input {...control} value={title} disabled={busy} onChange={event => setTitle(event.target.value)} />}
        </FormField>
        <Button type="submit" size="sm" variant="secondary" className="justify-self-start" disabled={busy}>{sending === 'create' ? tx(vfItemText.creating) : tx(vfItemText.create)}</Button>
      </form> : null}
      {rights.link ? <form noValidate className="grid gap-2" onSubmit={link} onKeyDown={ime.onKeyDown} onCompositionStart={ime.onCompositionStart} onCompositionEnd={ime.onCompositionEnd}>
        <FormField label={tx(vfItemText.linkNo)} required hint={tx(vfItemText.linkHint)} error={answer?.field === 'issue' ? message : undefined}>
          {control => <Input {...control} value={issueNo} disabled={busy} onChange={event => setIssueNo(event.target.value)} />}
        </FormField>
        <Button type="submit" size="sm" variant="secondary" className="justify-self-start" disabled={busy || !issueNo.trim()}>{sending === 'link' ? tx(vfItemText.linking) : tx(vfItemText.link)}</Button>
      </form> : null}
      {answer && !answer.field ? <p role="alert" className="break-keep text-xs text-text-danger-label">{message}</p> : null}
    </div> : null}
  </div>;
}

function VfIssueOfferHost({ item, rights, useAction }: { item: VfDetail; rights: VfIssueRights; useAction(name: string): Action }) {
  const actions = { create: useAction('vfItemCreateIssue'), link: useAction('vfItemLinkIssue') };
  return <VfIssueOffer item={item} rights={rights} actions={actions} />;
}

/**
 * The 사람 등록 항목 value of a VF item (#3809, API doc «VF item discussion issue»): a visible link opens the issue; `none`
 * offers create or link to a holder of either right and reads «없음» to everyone else. `hidden` draws no row (the caller).
 */
export function VfIssueLink({ item, rights, useAction, onOpenIssue }: {
  item: VfDetail; rights: VfIssueRights; useAction(name: string): Action; onOpenIssue(issueId: string): void;
}) {
  const { tx } = useI18n();
  const issueId = item.issueLink === 'visible' ? item.validationIssueId : null;
  if (issueId) return <Button type="button" variant="link" size="toolbar" className="h-auto justify-start whitespace-normal text-left"
    onClick={() => onOpenIssue(issueId)}>{tx(vfItemText.openIssue)}</Button>;
  if (!rights.create && !rights.link) return <span>{tx(vfText.none)}</span>;
  return <VfIssueOfferHost item={item} rights={rights} useAction={useAction} />;
}

/** `hidden` (a link to an item the viewer cannot see) and a `visible` link without its id draw no row at all. */
export function showsIssueRow(item: VfDetail): boolean {
  return item.issueLink === 'none' || (item.issueLink === 'visible' && !!item.validationIssueId);
}

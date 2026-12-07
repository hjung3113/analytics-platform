import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { FeatureTimestamp } from '../../components/FeatureTimestamp';
import { Button, Card, Checkbox, FormField, Input, Textarea, useImeEnterGuard, useValidatedSubmit, type ValidationErrors } from '@ap/ui';
import { VALIDATION_ISSUE_LIMITS as ISSUE_LIMITS } from '@ap/feature-shared';
import { type Action, type CursorPage, type DiscussionComment, type IssueHistoryEvent, type IssueOccurrence, type LifecycleApi, type LifecycleText, type Params, type RoundDetail, type RuleResult, type ScreenProps, type ValidationIssueDetail, type ValidationIssueRow, type WriteResult } from './contracts';
import { ReadView, Section, writeFailure, WriteError } from './presentation';
import { formText, sharedText, useLifecycleI18n } from './messages';
import { discussionText } from './Discussion.messages';
import { roundText } from './Round.messages';

/**
 * Human validation records (#1808 N3). Issues, their threads and the Round discussion are separate targets with
 * separate reads; nothing here reads or writes a verdict, opinion, Gate or rule result. Prose is plain text and
 * evidence is shown as locations only: Source text stays behind the audited excerpt read.
 */
const length = (value: string) => [...value].length;
export const actorLabel = (id: string, me: string, lang: 'ko' | 'en' = 'ko') => id === me ? discussionText.actorSelf[lang] : discussionText.actorOther(id.slice(0, 8))[lang];

type Draft = Record<string, string>;
type EvidencePointer = { fileRef: string; line: number; fileSha256: string };
/** The finished rule-result link, kept with the Round so a retry or a drawer swap still reports it. */
export type LinkDone = { issueId: string; added: boolean; count: number | null };
type Slot = { draft: Draft; result: WriteResult | null; action?: string; linked?: LinkDone | null };
const EMPTY: Slot = { draft: {}, result: null };
/**
 * Drafts, results, write ownership and multi-step continuations live with the Round, so tab visits, drawer swaps and
 * in-flight answers keep them. Kernel joins a second call on one action hook to the request already in flight, so the
 * controller records which slot owns each action's request: another slot can neither submit nor retry into it (C3).
 */
export function useDiscussionController(api: LifecycleApi) {
  const actions: Record<string, Action> = {
    validationIssueRegister: api.useAction('validationIssueRegister'), validationIssueComment: api.useAction('validationIssueComment'), roundDiscussionComment: api.useAction('roundDiscussionComment'),
    validationIssueLinkOccurrence: api.useAction('validationIssueLinkOccurrence'), validationIssueLinkEvidence: api.useAction('validationIssueLinkEvidence'),
  };
  const actionsRef = useRef(actions);
  useLayoutEffect(() => { actionsRef.current = actions; });
  const [slots, setSlots] = useState<Record<string, Slot>>({});
  /** Action name → slot key whose request is in flight. */
  const owners = useRef<Record<string, string>>({});
  /** Slot key → what a saved answer continues with; a same-request retry reuses it (C4). */
  const continuations = useRef<Record<string, ((result: WriteResult) => void) | undefined>>({});
  const slot = (key: string): Slot => slots[key] ?? EMPTY;
  const patch = (key: string, next: Partial<Slot>) => setSlots(all => ({ ...all, [key]: { ...(all[key] ?? EMPTY), ...next } }));
  const settle = (key: string, next: WriteResult) => {
    // A saved write clears its draft; any other answer keeps it for correction or the same-request retry.
    patch(key, next.outcome === 'ok' ? { draft: {}, result: next } : { result: next });
    if (next.outcome === 'ok') continuations.current[key]?.(next);
  };
  const fail = (key: string, cause: unknown) => { const failure = writeFailure(cause); if (failure) patch(key, { result: failure }); };
  const owned = (name: string, key: string) => { const owner = owners.current[name]; return owner === undefined || owner === key; };
  function launch(key: string, name: string, start: (action: Action) => Promise<WriteResult>): Promise<void> {
    const action = actionsRef.current[name];
    // Another slot's request of this action is in flight: joining it would hand this slot that request's answer.
    if (!action || !owned(name, key)) return Promise.resolve();
    owners.current[name] = key;
    const release = () => { if (owners.current[name] === key) delete owners.current[name]; };
    return start(action).then(next => { release(); settle(key, next); }, (cause: unknown) => { release(); fail(key, cause); });
  }
  /** One fresh idempotency key per submit (Kernel); a second submit of the same slot while one is unsettled joins it, never a new write. */
  function submit(key: string, name: string, input: Params, onOk?: (result: WriteResult) => void): Promise<void> {
    if (!owned(name, key)) return Promise.resolve();
    continuations.current[key] = onOk;
    patch(key, { action: name });
    return launch(key, name, action => action.run(input));
  }
  return {
    slot,
    edit: (key: string, field: string, value: string) => setSlots(all => { const current = all[key] ?? EMPTY; return { ...all, [key]: { ...current, draft: { ...current.draft, [field]: value }, result: current.result?.outcome === 'ok' ? null : current.result } }; }),
    pending: (name: string) => actions[name]?.pending === true,
    /** True while a request of the slot's action is in flight (this slot's or another's); its retry waits. */
    busy: (key: string) => { const name = slots[key]?.action; return !!name && actions[name]?.pending === true; },
    submit,
    /** Resends the same request (same key) after an unknown or failed answer, then continues as the first submit would have. */
    retry(key: string) {
      const current = slots[key];
      const retry = current?.result?.retry;
      if (retry && current.action) void launch(key, current.action, () => retry());
    },
    /** After a definite server error nothing was saved: the person may edit and send a new request. */
    unlock: (key: string) => patch(key, { result: null }),
    /** Links a rule result, then (by choice) its evidence locations to the saved occurrence; each step keeps its own retry. */
    link(key: string, input: { issueId: string; roundId: string; attemptId: string; ruleResultId: string }, refs: EvidencePointer[] | null): Promise<void> {
      const evidenceKey = `${key}:evidence`;
      patch(key, { linked: null });
      patch(evidenceKey, { result: null });
      return submit(key, 'validationIssueLinkOccurrence', input, next => {
        const occurrenceId = next.data?.id;
        const added = next.data?.added !== false;
        if (!refs || typeof occurrenceId !== 'string') { patch(key, { linked: { issueId: input.issueId, added, count: null } }); return; }
        void submit(evidenceKey, 'validationIssueLinkEvidence', { occurrenceId, refs }, evidence => patch(key, { linked: { issueId: input.issueId, added, count: Number(evidence.data?.count ?? 0) } }));
      });
    },
  };
}
export type DiscussionController = ReturnType<typeof useDiscussionController>;

/**
 * `validationIssues` carries no visible total (N2 contract). Page lengths are never presented as one: until the server
 * supplies an ACL-filtered count the header says the total is unavailable (C7, blocker for N2).
 */
export const ISSUE_TOTAL_UNAVAILABLE = sharedText.issueTotalUnavailable.ko;
export function IssueCount() { const { tx } = useLifecycleI18n(); return <span>{tx(sharedText.issueTotalUnavailable)}</span>; }

/**
 * Plain-text composer: the count stays visible and marks oversize input at once; the form refuses blank or oversize input on
 * submit (#2574), with the error tied to the control and focus on the first one. Input is never truncated.
 */
function TextField({ id, label, value, limit, multiline = true, required = false, disabled, error, onChange, footerAction }: { id: string; label: string; value: string; limit: number; multiline?: boolean; required?: boolean; disabled: boolean; error?: string | undefined; onChange(value: string): void; footerAction?: ReactNode }) {
  const { tx } = useLifecycleI18n();
  const n = length(value);
  const over = n > limit;
  const countId = footerAction ? `${id}-hint` : undefined;
  const count = <span id={countId} className={over ? 'text-text-danger-label' : 'text-text-secondary'}>{tx(discussionText.charCount(n, limit, over))}</span>;
  const resolvedError = error === 'tooLong' ? tx(formText.tooLong(limit)) : error === 'commentRequired' || error === 'issueTitleRequired' || error === 'issueBodyRequired' ? tx(formText[error]) : error;
  return <FormField id={id} label={label} required={required} requiredMark="text" requiredText={tx(sharedText.requiredMark)} hint={footerAction ? undefined : count} error={resolvedError}>{control => {
    const describedBy = [countId, control['aria-describedby']].filter(Boolean).join(' ') || undefined;
    const props = { ...control, 'aria-describedby': describedBy, 'aria-invalid': control['aria-invalid'] ?? (over || undefined), value, disabled, onChange: (e: { target: { value: string } }) => onChange(e.target.value) };
    return <>
      {multiline ? <Textarea {...props} /> : <Input inputSize="toolbar" {...props} />}
      {footerAction && <div className="flex flex-wrap items-center gap-2 break-keep text-xs">{count}{footerAction}</div>}
    </>;
  }}</FormField>;
}
/** The submit-time error of one text field: blank when required, or over its limit. */
const textError = (value: string | undefined, limit: number, required: string | null) => required !== null && !(value ?? '').trim() ? required : length(value ?? '') > limit ? 'tooLong' : undefined;
/** A pending send or an answer awaiting the same-request retry locks the draft so a new key cannot duplicate it. */
const lockedBy = (result: WriteResult | null, pending: boolean) => pending || !!result?.retry;
function WriteFeedback({ controller, slotKey }: { controller: DiscussionController; slotKey: string }) {
  const { tx } = useLifecycleI18n();
  const { result } = controller.slot(slotKey);
  if (!result || result.outcome === 'ok') return null;
  const busy = controller.busy(slotKey);
  return <div className="grid gap-2"><WriteError result={result} retryDisabled={busy} onRetry={() => controller.retry(slotKey)} />{result.outcome === 'error' && result.retry ? <Button type="button" variant="ghost" size="toolbar" className="justify-self-start" disabled={busy} onClick={() => controller.unlock(slotKey)}>{tx(discussionText.editAndResend)}</Button> : null}</div>;
}

export function CommentComposer({ controller, slotKey, action, input, label, disabled = false }: { controller: DiscussionController; slotKey: string; action: 'validationIssueComment' | 'roundDiscussionComment'; input: Params; label: string; disabled?: boolean }) {
  const { tx } = useLifecycleI18n();
  const ime = useImeEnterGuard();
  const { draft, result } = controller.slot(slotKey);
  const pending = controller.pending(action);
  const locked = lockedBy(result, pending) || disabled;
  const body = draft.body ?? '';
  const id = `comment-${slotKey.replace(/[^a-z0-9]/gi, '-')}`;
  const { errors, handleSubmit, clearError } = useValidatedSubmit<{ body: string }>({
    validate: values => { const error = textError(values.body, ISSUE_LIMITS.comment, 'commentRequired'); return error ? { body: error } : {}; },
    onValid: values => { void controller.submit(slotKey, action, { ...input, body: values.body }); },
  });
  const submit = handleSubmit({ body });
  return <form onKeyDown={ime.onKeyDown} onCompositionStart={ime.onCompositionStart} onCompositionEnd={ime.onCompositionEnd} className="grid gap-2" aria-label={label} onSubmit={e => { if (locked) e.preventDefault(); else submit(e); }}>
    <TextField id={id} label={label} value={body} limit={ISSUE_LIMITS.comment} required disabled={locked} error={errors.body} onChange={value => { controller.edit(slotKey, 'body', value); clearError('body'); }}
      footerAction={<Button type="submit" variant="primary" size="toolbar" className="ml-auto" disabled={locked}>{pending ? tx(formText.saving) : tx(discussionText.postComment)}</Button>} />
    <WriteFeedback controller={controller} slotKey={slotKey} />
    {result?.outcome === 'ok' ? <p role="status" className="text-xs text-text-secondary">{tx(discussionText.commentPosted)}</p> : null}
  </form>;
}

/** Calls `onRefresh` when this read instance receives a second answer: a re-read (write refresh, retry) is a new server snapshot. */
function useRefreshed(completedAt: number | null | undefined, onRefresh: () => void) {
  const seen = useRef<number | null>(null);
  useEffect(() => {
    if (completedAt === null || completedAt === undefined) return;
    if (seen.current !== null && seen.current !== completedAt) onRefresh();
    seen.current = completedAt;
  }, [completedAt, onRefresh]);
}
/**
 * One cursor page. Server cursors carry the first page's timestamp cutoff, so a page that is answered again (a write
 * invalidated it) belongs to a new snapshot: the feed drops every later cursor and pages again from the fresh first page
 * (C2). A failed later page (expired or refused cursor) offers a restart from the first page instead of the same cursor.
 */
function FeedPage<T extends { id: string }, D>({ api, name, params, cursor, last, select, render, empty, onMore, onRestart }: { api: LifecycleApi; name: string; params: Params; cursor: string | undefined; last: boolean; select(data: D): CursorPage<T>; render(row: T): ReactNode; empty: string; onMore(cursor: string): void; onRestart(): void }) {
  const { tx } = useLifecycleI18n();
  const query = api.useRead<D>(name, { ...params, ...(cursor ? { cursor } : {}), limit: ISSUE_LIMITS.pageDefault });
  useRefreshed(query.completedAt, onRestart);
  if (cursor && query.status === 'error') return <li className="grid gap-2"><p role="alert" className="text-xs text-text-danger-label">{tx(discussionText.nextPageError)}</p><Button variant="secondary" size="toolbar" className="justify-self-start" onClick={onRestart}>{tx(discussionText.restartFirstPage)}</Button></li>;
  return <ReadView query={query} empty={tx(sharedText.notFound)}>{data => { const page = select(data); return <>{page.rows.length === 0 && !cursor ? <li><p role="status" className="text-xs text-text-secondary">{empty}</p></li> : page.rows.map(row => <li key={row.id}>{render(row)}</li>)}{last && page.nextCursor ? <li><Button variant="secondary" size="toolbar" onClick={() => { if (page.nextCursor) onMore(page.nextCursor); }}>{tx(discussionText.loadMore)}</Button></li> : null}</>; }}</ReadView>;
}
export function CursorFeed<T extends { id: string }, D = CursorPage<T>>({ api, name, params, label, empty, render, select = data => data as unknown as CursorPage<T> }: { api: LifecycleApi; name: string; params: Params; label: string; empty: string; render(row: T): ReactNode; select?: (data: D) => CursorPage<T> }) {
  const [cursors, setCursors] = useState<string[]>([]);
  const restart = useCallback(() => setCursors(old => old.length ? [] : old), []);
  const pages: (string | undefined)[] = [undefined, ...cursors];
  return <ol aria-label={label} className="grid gap-3">{pages.map((cursor, i) => <FeedPage<T, D> key={cursor ?? 'first'} api={api} name={name} params={params} cursor={cursor} last={i === pages.length - 1} select={select} render={render} empty={empty} onMore={next => setCursors(old => old.includes(next) ? old : [...old, next])} onRestart={restart} />)}</ol>;
}
/** One page of the Round's issue table; a page answered again is a new snapshot, so the table returns to its first page (C2). */
export function IssueTablePage({ api, roundId, cursor, onRefresh, pageControls, description, children }: Pick<ScreenProps, 'api'> & { roundId: string; cursor: string | undefined; onRefresh(): void; pageControls: ReactNode; description: ReactNode; children(page: CursorPage<ValidationIssueRow>): ReactNode }) {
  const { tx } = useLifecycleI18n();
  const query = api.useRead<CursorPage<ValidationIssueRow>>('validationIssues', { roundId, limit: ISSUE_LIMITS.pageDefault, ...(cursor ? { cursor } : {}) });
  useRefreshed(query.completedAt, onRefresh);
  const data = query.data;
  if (query.status === 'done' && data && (data.rows.length > 0 || cursor || data.nextCursor)) return children(data);
  const readOutcome = <ReadView query={query}>{() => <p role="status" className="text-xs text-text-secondary">{tx(roundText.noIssues)}</p>}</ReadView>;
  const outcome = cursor && query.status !== 'done' ? <div className="grid gap-2">
    {query.status === 'error' ? <p role="alert" className="text-xs text-text-danger-label">{tx(discussionText.nextPageError)}</p> : readOutcome}
    <Button variant="secondary" size="toolbar" className="justify-self-start" onClick={onRefresh}>{tx(discussionText.restartFirstPage)}</Button>
  </div> : readOutcome;
  return <Card className="min-w-0">
    <div className="flex min-h-10 flex-wrap items-center justify-between gap-2 px-2 py-1.5">
      <h2 className="text-sm font-semibold">{tx(roundText.issuesTitle)}</h2>
      {pageControls}
    </div>
    <div className="min-w-0 px-2 pb-2 whitespace-normal wrap-anywhere">{description}</div>
    <div className="border-t border-border-subtle p-3">{outcome}</div>
  </Card>;
}
function CommentItem({ comment, actorId }: { comment: DiscussionComment; actorId: string }) {
  const { lang, tx } = useLifecycleI18n();
  return <article className="grid gap-1 border-b border-border-subtle pb-2 text-sm"><p className="text-xs text-text-secondary">{actorLabel(comment.authorActorId, actorId, lang)} · <FeatureTimestamp at={comment.createdAt} notation="feed" />{comment.correctsCommentId ? tx(discussionText.correctsComment) : ''}</p><p className="whitespace-pre-wrap break-words">{comment.body}</p></article>;
}

/** Round-wide conversation: its own target and list, never issue comments and never their counts. */
export function RoundDiscussion({ api, round, actorId, canContribute, controller }: { api: LifecycleApi; round: RoundDetail; actorId: string; canContribute: boolean; controller: DiscussionController }) {
  const { tx } = useLifecycleI18n();
  return <Section title={tx(discussionText.roundDiscussionTitle)}><p className="text-xs text-text-secondary">{tx(discussionText.roundDiscussionDesc(round.seq))}</p>
    <CursorFeed<DiscussionComment> api={api} name="roundDiscussion" params={{ roundId: round.id }} label={tx(discussionText.roundCommentsLabel)} empty={tx(discussionText.noRoundComments)} render={c => <CommentItem comment={c} actorId={actorId} />} />
    {canContribute ? <CommentComposer controller={controller} slotKey={`round:${round.id}`} action="roundDiscussionComment" input={{ roundId: round.id }} label={tx(discussionText.roundCommentsLabel)} /> : null}
  </Section>;
}

function EvidenceLocations({ occurrence, round, onOpenSource }: { occurrence: IssueOccurrence; round: RoundDetail; onOpenSource?: ((order: number, line: number) => void) | undefined }) {
  const { tx } = useLifecycleI18n();
  if (occurrence.evidence.length === 0) return <p className="text-xs text-text-secondary">{tx(discussionText.noLinkedEvidence)}</p>;
  return <ul className="grid gap-1 text-xs">{occurrence.evidence.map(e => {
    const file = occurrence.roundId === round.id ? round.sampleSet.files.find(f => f.fileRef === e.fileRef) : undefined;
    const mismatch = !!file && file.sha256 !== e.fileSha256;
    return <li key={`${e.fileRef}:${e.line}:${e.fileSha256}`} className="flex flex-wrap items-center gap-2"><span className="break-all font-mono">{e.fileRef}:{e.line}</span>{mismatch ? <span className="text-text-warning-label">{tx(discussionText.hashMismatch)}</span> : null}{onOpenSource && file && !mismatch ? <Button variant="link" size="toolbar" onClick={() => onOpenSource(file.order, e.line)}>{tx(sharedText.openSource)}</Button> : <span className="text-text-muted">{occurrence.roundId === round.id ? tx(sharedText.sourceUnavailable) : tx(discussionText.otherRoundEvidence)}</span>}</li>;
  })}</ul>;
}
const FIELD_TEXT: Record<string, LifecycleText> = { title: sharedText.title, body: sharedText.description, expected: sharedText.expected, actual: sharedText.actual, repro: sharedText.repro };
/** The issue drawer body: description, reference-only occurrences, its own thread and correction history. */
export function IssueDetailBody({ api, round, issue, actorId, canContribute, controller, onOpenSource }: { api: LifecycleApi; round: RoundDetail; issue: ValidationIssueDetail; actorId: string; canContribute: boolean; controller: DiscussionController; onOpenSource?: ((order: number, line: number) => void) | undefined }) {
  const { lang, tx } = useLifecycleI18n();
  return <div className="grid min-w-0 gap-4 break-keep">
    <p className="text-xs text-text-secondary">{tx(discussionText.reportedBy(actorLabel(issue.reporterActorId, actorId, lang)))}<FeatureTimestamp at={issue.createdAt} notation="feed" />{tx(issue.firstRoundId === round.id ? discussionText.reportedThisRound : discussionText.reportedOtherRound)}</p>
    <dl className="grid gap-2 text-sm"><dt className="font-semibold">{tx(sharedText.description)}</dt><dd className="whitespace-pre-wrap break-words">{issue.body}</dd>{(['expected', 'actual', 'repro'] as const).map(key => issue[key] ? <div key={key} className="contents"><dt className="font-semibold">{FIELD_TEXT[key] ? tx(FIELD_TEXT[key]) : key}</dt><dd className="whitespace-pre-wrap break-words">{issue[key]}</dd></div> : null)}</dl>
    <Section title={tx(discussionText.occurrencesTitle)}><p className="text-xs text-text-secondary">{tx(discussionText.occurrencesDesc)}</p>
      <CursorFeed<IssueOccurrence, ValidationIssueDetail> api={api} name="validationIssueDetail" params={{ issueId: issue.id }} label={tx(discussionText.occurrencesTitle)} empty={tx(discussionText.noOccurrences)} select={data => data.occurrences} render={o => <div className="grid gap-1 text-xs"><p>{o.roundId === round.id ? `Round ${round.seq}` : tx(discussionText.otherRound)} · {tx(o.ruleResultId ? discussionText.ruleLinked : discussionText.noRule)} · {actorLabel(o.linkerActorId, actorId, lang)} · <FeatureTimestamp at={o.createdAt} notation="feed" /></p><EvidenceLocations occurrence={o} round={round} onOpenSource={onOpenSource} /></div>} />
    </Section>
    <Section title={tx(discussionText.itemDiscussionTitle)}><CursorFeed<DiscussionComment> api={api} name="validationIssueThread" params={{ issueId: issue.id }} label={tx(discussionText.itemCommentsLabel)} empty={tx(discussionText.noItemComments)} render={c => <CommentItem comment={c} actorId={actorId} />} />
      {canContribute ? <CommentComposer controller={controller} slotKey={`issue:${issue.id}`} action="validationIssueComment" input={{ issueId: issue.id }} label={tx(discussionText.itemCommentsLabel)} /> : null}</Section>
    <Section title={tx(discussionText.correctionHistoryTitle)}><CursorFeed<IssueHistoryEvent> api={api} name="validationIssueHistory" params={{ issueId: issue.id }} label={tx(discussionText.correctionHistoryTitle)} empty={tx(discussionText.noCorrectionHistory)} render={e => { const fieldLabel = FIELD_TEXT[e.field]; return <div className="grid gap-1 text-xs"><p className="text-text-secondary">{tx(discussionText.fieldCorrected(fieldLabel ? tx(fieldLabel) : e.field))}{actorLabel(e.actorId, actorId, lang)} · <FeatureTimestamp at={e.createdAt} notation="feed" /></p><p className="whitespace-pre-wrap break-words text-sm">{e.body}</p></div>; }} /></Section>
  </div>;
}
export function IssueDrawer({ api, ui, round, issueId, actorId, canContribute, controller, returnFocusRef, onClose, onOpenSource }: Pick<ScreenProps, 'api' | 'ui'> & { round: RoundDetail; issueId: string; actorId: string; canContribute: boolean; controller: DiscussionController; returnFocusRef: RefObject<HTMLElement | null>; onClose(): void; onOpenSource?: ((order: number, line: number) => void) | undefined }) {
  const { tx } = useLifecycleI18n();
  const detail = api.useRead<ValidationIssueDetail>('validationIssueDetail', { issueId, limit: ISSUE_LIMITS.pageDefault });
  const title = detail.status === 'done' && detail.data?.projectId === round.projectId ? detail.data.title : tx(discussionText.issueDetailFallback);
  return ui.drawer({ title, subtitle: tx(discussionText.issueSubtitle(round.seq)), returnFocusRef, requestClose: onClose, body: <ReadView query={detail} empty={tx(discussionText.issueEmpty)}>{issue => issue.projectId !== round.projectId ? <p role="alert" className="text-sm">{tx(discussionText.wrongProjectIssue)}</p> : <IssueDetailBody api={api} round={round} issue={issue} actorId={actorId} canContribute={canContribute} controller={controller} onOpenSource={onOpenSource} />}</ReadView> });
}

/** Registration without a rule: title and free description (optional expected/actual/repro). Saved → its thread opens. */
export function IssueRegister({ ui, round, controller, returnFocusRef, onClose, onSaved }: Pick<ScreenProps, 'ui'> & { round: RoundDetail; controller: DiscussionController; returnFocusRef: RefObject<HTMLElement | null>; onClose(): void; onSaved(issueId: string): void }) {
  const { tx } = useLifecycleI18n();
  const ime = useImeEnterGuard();
  const key = `register:${round.id}`;
  const { draft, result } = controller.slot(key);
  const pending = controller.pending('validationIssueRegister');
  const locked = lockedBy(result, pending);
  const saved = (next: WriteResult) => { const id = next.data?.id; if (typeof id === 'string') onSaved(id); };
  const { errors, handleSubmit, clearError } = useValidatedSubmit<Draft>({
    validate: values => {
      const errors: ValidationErrors<Draft> = {};
      for (const [name, limit, required] of [['title', ISSUE_LIMITS.title, 'issueTitleRequired'], ['body', ISSUE_LIMITS.body, 'issueBodyRequired'], ['expected', ISSUE_LIMITS.body, null], ['actual', ISSUE_LIMITS.body, null], ['repro', ISSUE_LIMITS.body, null]] as const) {
        const error = textError(values[name], limit, required);
        if (error) errors[name] = error;
      }
      return errors;
    },
    onValid: values => {
      const optional = Object.fromEntries((['expected', 'actual', 'repro'] as const).flatMap(f => values[f]?.trim() ? [[f, values[f]]] : []));
      void controller.submit(key, 'validationIssueRegister', { projectId: round.projectId, firstRoundId: round.id, title: values.title ?? '', body: values.body ?? '', ...optional }, saved);
    },
  });
  const submit = handleSubmit(draft);
  const field = (name: string, label: string, limit: number, required = false, multiline = true) => <TextField key={name} id={`issue-${name}`} label={label} value={draft[name] ?? ''} limit={limit} required={required} multiline={multiline} disabled={locked} error={errors[name]} onChange={value => { controller.edit(key, name, value); clearError(name); }} />;
  const body = <form onKeyDown={ime.onKeyDown} onCompositionStart={ime.onCompositionStart} onCompositionEnd={ime.onCompositionEnd} className="grid gap-4 break-keep" onSubmit={e => { if (locked) e.preventDefault(); else submit(e); }}>
    <p className="text-xs text-text-secondary">{tx(discussionText.issueRegisterNote)}</p>
    {field('title', tx(sharedText.title), ISSUE_LIMITS.title, true, false)}{field('body', tx(sharedText.description), ISSUE_LIMITS.body, true)}{field('expected', tx(sharedText.expected), ISSUE_LIMITS.body)}{field('actual', tx(sharedText.actual), ISSUE_LIMITS.body)}{field('repro', tx(sharedText.repro), ISSUE_LIMITS.body)}
    <WriteFeedback controller={controller} slotKey={key} />
    <div className="flex justify-end gap-2"><Button type="button" variant="secondary" size="toolbar" onClick={onClose}>{tx(formText.close)}</Button><Button type="submit" variant="primary" size="toolbar" disabled={locked}>{pending ? tx(formText.saving) : tx(roundText.registerItem)}</Button></div>
  </form>;
  return ui.drawer({ title: tx(roundText.registerItem), subtitle: `Round ${round.seq}`, body, requestClose: onClose, returnFocusRef });
}

/**
 * Links the selected rule result (and, by choice, its evidence locations) to an existing issue: references only, no text
 * copy. Candidates are every readable issue of the development project, paged by cursor, so an issue first registered in
 * an earlier Round can recur here (C5); the table and header stay Round-scoped.
 */
export function IssueLink({ api, round, attemptId, rule, controller, onOpenIssue }: { api: LifecycleApi; round: RoundDetail; attemptId: string; rule: RuleResult; controller: DiscussionController; onOpenIssue(issueId: string): void }) {
  const { tx } = useLifecycleI18n();
  const ime = useImeEnterGuard();
  const key = `link:${rule.id}`;
  const evidenceKey = `${key}:evidence`;
  const { draft, result, linked } = controller.slot(key);
  const pending = controller.pending('validationIssueLinkOccurrence') || controller.pending('validationIssueLinkEvidence');
  const locked = lockedBy(result, pending) || lockedBy(controller.slot(evidenceKey).result, false);
  const refs = rule.evidence.slice(0, ISSUE_LIMITS.evidencePerOccurrence).map(({ fileRef, line, fileSha256 }) => ({ fileRef, line, fileSha256 }));
  const withEvidence = draft.evidence !== 'false' && refs.length > 0;
  const issueId = draft.issueId ?? '';
  const link = () => { if (!locked && issueId) void controller.link(key, { issueId, roundId: round.id, attemptId, ruleResultId: rule.id }, withEvidence ? refs : null); };
  // The candidate list stays outside the form: its «더 보기» and retry buttons must never submit a link.
  return <Section title={tx(discussionText.linkSectionTitle)}><CursorFeed<ValidationIssueRow> api={api} name="validationIssues" params={{ projectId: round.projectId }} label={tx(discussionText.linkListLabel)} empty={tx(discussionText.noLinkCandidates)} render={row => <Button type="button" variant={row.id === issueId ? 'secondary' : 'ghost'} size="toolbar" className="h-auto max-w-full justify-start whitespace-normal text-left" aria-pressed={row.id === issueId} disabled={locked} onClick={() => controller.edit(key, 'issueId', row.id)}><span className="grid gap-0.5"><span className="text-sm">{row.title}</span><span className="text-xs text-text-secondary">{tx(discussionText.candidateMeta(row.firstRoundId === round.id, row.occurrenceCount, row.roundCount))}</span></span></Button>} />
    <form onKeyDown={ime.onKeyDown} onCompositionStart={ime.onCompositionStart} onCompositionEnd={ime.onCompositionEnd} className="grid gap-3" onSubmit={e => { e.preventDefault(); link(); }}>
    <div className="flex flex-wrap items-center gap-2">
      {refs.length ? <label htmlFor={`link-evidence-${rule.id}`} className="flex items-center gap-2 text-xs"><Checkbox id={`link-evidence-${rule.id}`} checked={withEvidence} disabled={locked} onCheckedChange={value => controller.edit(key, 'evidence', String(value === true))} />{tx(discussionText.linkWithEvidence(refs.length))}</label> : <p className="text-xs text-text-secondary">{tx(discussionText.linkWithoutEvidence)}</p>}
      <Button type="submit" variant="secondary" size="toolbar" className="ml-auto" disabled={locked || !issueId}>{pending ? tx(discussionText.linking) : tx(discussionText.linkRuleResult)}</Button>
    </div>
    <WriteFeedback controller={controller} slotKey={key} />
    <WriteFeedback controller={controller} slotKey={evidenceKey} />
    {linked ? <div role="status" className="flex flex-wrap items-center gap-2 text-xs"><span>{tx(linked.added ? discussionText.linkedAdded : discussionText.linkedExisting)}{linked.count !== null ? tx(discussionText.linkedEvidenceCount(linked.count)) : ''}</span><Button type="button" variant="link" size="toolbar" onClick={() => onOpenIssue(linked.issueId)}>{tx(discussionText.openItem)}</Button></div> : null}
  </form></Section>;
}

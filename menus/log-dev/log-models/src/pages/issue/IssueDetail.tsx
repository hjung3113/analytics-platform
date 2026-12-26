import { LifecycleDetailDrawer } from '../LifecycleDetailDrawer';
import { FileAttachmentRegion, LoadingBlock, OutcomeView, RowReferenceChip, StateMessage, useCursorWalk, useDetailPartLoading, useDetailReading, useFileAttachmentPreview, type DetailDrawerRegions } from '@ap/components';
import { PeopleNamesScope, PlatformLink, formatSummaryTime, useActorLabels, useI18n, useMenuAction, useMenuFetch, usePlatform } from '@ap/kernel';
import { Button, FieldList, FieldRow, StatusBadge, TransientOverlayScope } from '@ap/ui';
import { useCallback, useContext, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { CircleAlert } from 'lucide-react';
import { ISSUE_STATE_TEXT, evaluateSubject, hasReadAnswer, isReadBlocked, isReadLost, proveRead, requireRight, useSubject, type Action, type Presentation } from '@ap/feature-screens/operator-screens/log-lifecycle';
import { isUuid, issueAttachmentPreviewEndpoint, validationIssueDeleteFile, type IssueActivityPage, type Round, type ValidationIssueDetail } from '../../endpoints';
import { fileMessages, issueText } from '../../messages';
import { projectRoundAddress } from '../../round-address';
import { IssueAttachmentContext, IssueAttachmentOwner, type IssueLinkAdmission } from './IssueAttachmentOwner';
import { IssueActivity, type IssueFilter } from './IssueActivity';
import { IssueComposer, type IssueCitations, type IssueComments } from './IssueComposer';
import { IssueOccurrences } from './IssueOccurrences';
import { IssueStateControl } from './IssueState';
import { roundLabel } from './issueDisplay';
import { readRefused } from '../readRefused';
import type { IssueApi } from './issueApi';

type IssueDetailParts = Parameters<NonNullable<Presentation['issueDetail']>>[0];
type Props = IssueDetailParts & {
  api: IssueApi; actorId: string; canContribute: boolean; comments: IssueComments; epoch: number;
  /** The Round host retains citations, and whether their files are withdrawn, with the comment body while this drawer is closed. */
  citations?: IssueCitations;
  /** The issue itself was refused or is gone, so its host drops the unsent comment. */
  onRefused?(): void;
  /** `validationIssueChangeState`, given only to a holder of `lifecycle:issue-triage`; absent, the state is read-only. */
  triage?: Action | undefined;
};

/**
 * One people lookup per detail: every name in the drawer (reporter, assignee, activity, comments, occurrence linkers and the
 * state form) comes from the same scope, so one person reads the same everywhere. Inside a page that has a scope already,
 * the detail joins it.
 */
export function IssueDetail(props: Props) {
  const owner = useContext(IssueAttachmentContext);
  const detail = <PeopleNamesScope><IssueDetailBody {...props} /></PeopleNamesScope>;
  return owner !== undefined && props.hostRoundId ? detail : <IssueAttachmentOwner key={props.issueId} issueId={props.issueId}>{detail}</IssueAttachmentOwner>;
}

function IssueDetailLoading({ loading }: { loading: boolean }) {
  useDetailPartLoading(loading);
  return null;
}

function IssueDetailBody({ api, issueId, expectedProjectId, actorId, canContribute, comments, citations, onRefused, epoch, triage, source, hostRoundId, linkedRequest, returnFocusRef, onClose }: Props) {
  const { lang, t, tx } = useI18n();
  const { can, linkTo, pageParam, route } = usePlatform();
  const params = { issueId };
  const outerReading = useDetailReading();
  const [filter, setFilter] = useState<IssueFilter>({ category: 'all', change: 0 });
  const requestProof = linkedRequest?.proof ?? requireRight(true);
  const [requestAdmitted, setRequestAdmitted] = useState(linkedRequest === undefined);
  if (!requestAdmitted && hasReadAnswer(requestProof)) setRequestAdmitted(true);
  const detail = api.useRead<ValidationIssueDetail>('validationIssueDetail', params, requestAdmitted);
  const loaded = detail.status === 'done' && !detail.denied && detail.data?.id === issueId ? detail.data : null;
  const mismatch = loaded !== null && expectedProjectId !== undefined && loaded.projectId !== expectedProjectId;
  const exactIssue = hasReadAnswer(requestProof) ? proveRead(detail, data =>
    data?.id === issueId && (!expectedProjectId || data.projectId === expectedProjectId) ? data : null) : requestProof;
  const identity = JSON.stringify([expectedProjectId, issueId]);
  const issue = evaluateSubject(identity, exactIssue).value;
  const binding = String(epoch);
  const pages = useCursorWalk({
    binding, first: { ...detail, data: issue },
    useNext: cursor => api.useRead<ValidationIssueDetail>('validationIssueDetail', { ...params, cursor }, cursor !== undefined && !!issue, binding),
    select: data => ({ rows: data.occurrences.rows, cursor: data.occurrences.nextCursor }),
    accept: data => data.id === issueId && data.projectId === issue?.projectId,
  });
  const subject = evaluateSubject(identity, exactIssue, requireRight(!pages.blocked));
  const readable = subject.value;
  const refused = hasReadAnswer(requestProof) && (readRefused(detail, isReadLost(exactIssue)) || !!pages.blocked);
  useLayoutEffect(() => { if (refused) onRefused?.(); }, [refused, onRefused]);
  const { send: sendState } = useSubject(evaluateSubject(identity, exactIssue, requireRight(!pages.blocked && !!triage)));
  const parentReading = useRef(true);
  useLayoutEffect(() => { parentReading.current = outerReading; }, [outerReading]);
  const admitState = useCallback(() => {
    const decision = sendState();
    return decision === 'send' && parentReading.current ? 'wait' : decision;
  }, [sendState]);
  const previewVisible = readable !== null && !outerReading;
  const livePreview = useRef(false);
  useLayoutEffect(() => {
    livePreview.current = previewVisible;
    return () => { livePreview.current = false; };
  }, [previewVisible]);
  // This ref also guards a handler captured before the outer Round concealed the drawer.
  const canDispatch = () => livePreview.current;
  function dispatch<T>(run: () => Promise<T>) {
    if (!canDispatch()) return Promise.reject<T>(new DOMException('Issue output is withheld', 'AbortError'));
    return run();
  }
  const filesParams = { issueId, categories: ['attachment'] };
  const firstFiles = api.useRead<IssueActivityPage>('validationIssueActivity', filesParams, !!readable, binding);
  const fileProof = proveRead(firstFiles, page => page);
  const loadingFiles = firstFiles.status === 'loading';
  const filePages = useCursorWalk({
    binding, first: firstFiles, newestFirst: true,
    useNext: cursor => {
      const next = api.useRead<IssueActivityPage>('validationIssueActivity', { ...filesParams, cursor }, cursor !== undefined && !!readable, binding);
      // The cursor walk understands a denied or answered hidden page as terminal.
      // Classify the active page like the first read, while leaving cursor expiry to the walk.
      return cursor !== undefined && next.code !== 'cursor_invalid' && isReadLost(proveRead(next, page => page))
        ? { ...next, status: 'done', data: null } : next;
    },
    select: page => ({ rows: page.rows, cursor: page.olderCursor }),
  });
  const bindingOwner = useContext(IssueAttachmentContext);
  const attachmentOwner = bindingOwner?.issueId === issueId ? bindingOwner : null;
  const publish = attachmentOwner?.publish;
  const fileListLost = isReadLost(fileProof) || fileProof.gateClosed || !!filePages.blocked;
  const linkSubject = evaluateSubject(identity, exactIssue, fileProof,
    requireRight(!pages.blocked && !filePages.blocked && canContribute));
  let linkAdmission: IssueLinkAdmission = 'wait';
  if (linkSubject.isLost || linkSubject.gateClosed) linkAdmission = 'discard';
  else if (linkSubject.isHeld && !outerReading) linkAdmission = 'send';
  useLayoutEffect(() => () => publish?.('wait'), [publish]);
  useLayoutEffect(() => { publish?.(linkAdmission); }, [linkAdmission, publish]);
  const showFileRows = hasReadAnswer(fileProof) && !filePages.blocked;
  // A lost list stays withdrawn until a readable one answers: a re-read in flight or a transient failure proves nothing.
  const recordedWithdrawal = citations?.filesWithdrawal ?? null;
  const filesWithdrawn = fileListLost || (recordedWithdrawal !== null && !showFileRows);
  // The author of a draft that cited the lost list keeps the composer until the list is readable again, not until the last
  // citation is removed: removing it must not take the text away.
  const keepComposer = filesWithdrawn && (recordedWithdrawal === 'cited' || !!citations?.draft?.citations.length);
  const withdrawal = filesWithdrawn ? keepComposer ? 'cited' : 'uncited' : null;
  useLayoutEffect(() => {
    if (withdrawal !== recordedWithdrawal) citations?.withdrawFiles(withdrawal);
  }, [citations, withdrawal, recordedWithdrawal]);
  const files = filePages.rows.flatMap(entry => entry.kind === 'attachment' && entry.action === 'attached' && entry.fileName !== null
    ? [{ id: entry.attachmentId, fileName: entry.fileName, sizeBytes: entry.sizeBytes, uploadedBy: entry.actorId, uploadedAt: entry.at }] : []);
  const archivedAttachmentIds = new Set(filePages.rows.flatMap(entry => entry.kind === 'attachment' && entry.fileName === null
    ? [entry.attachmentId] : []));
  const send = comments.state(issueId);
  const commentLocked = comments.busy || send?.status === 'unconfirmed';
  const remove = useMenuAction(validationIssueDeleteFile);
  const { fetch } = useMenuFetch(issueAttachmentPreviewEndpoint);
  const preview = useFileAttachmentPreview({
    files: showFileRows ? files : [], canCite: !!citations && canContribute && !commentLocked,
    archivedAttachmentIds, citationCheckPending: loadingFiles, fileListRefused: filesWithdrawn,
    draft: citations?.draft ?? null, updateDraft: update => citations?.updateDraft(update),
    fetchPreview: (request, signal) => {
      if (!livePreview.current) return Promise.reject(new DOMException('Issue preview retired', 'AbortError'));
      return fetch({ ...request, issueId }, signal);
    },
  });
  const openFile: typeof preview.openFile = file => { if (livePreview.current) preview.openFile(file); };
  const readChip: typeof preview.readChip = (ref, index) => <RowReferenceChip key={`${ref.attachmentId}:${index}`} {...ref}
    onOpen={() => {
      if (livePreview.current && !ref.deleted && ref.fileName !== null) preview.openReference(ref.attachmentId, ref.fileName, ref);
    }} />;
  const canDelete = can(validationIssueDeleteFile.permission);
  const canAttach = canContribute && !!attachmentOwner;
  const failedFirst = isReadBlocked(fileProof);
  let pickerReason: string | undefined;
  let fileStatus: ReactNode;
  if (fileListLost) {
    pickerReason = tx(fileMessages.listUnavailable);
    if (!canAttach) fileStatus = <p className="t-caption">{pickerReason}</p>;
  } else if (failedFirst || filePages.error) {
    const message = tx(fileMessages.listFailed);
    if (failedFirst) pickerReason = message;
    const failure = failedFirst ? firstFiles.response : filePages.failureResponse;
    const notice = (!failedFirst || !canAttach) && <p role="alert" className="t-caption">{message}</p>;
    // Only an answer that says so can be read again (Components §19.2).
    const retry = failure?.recovery?.retryable === true
      && <Button type="button" size="sm" variant="outline" onClick={failedFirst ? firstFiles.retry : filePages.retry}>{t('retry')}</Button>;
    if (notice || retry) fileStatus = <div className="flex flex-wrap items-center gap-2">{notice}{retry}</div>;
  } else if (canAttach && loadingFiles) {
    pickerReason = tx(fileMessages.listReading);
    fileStatus = <LoadingBlock rows={1} height={32} />;
  } else if (filePages.cursor) {
    fileStatus = <Button type="button" size="sm" variant="outline" disabled={filePages.loading} onClick={filePages.load}>{tx(fileMessages.more)}</Button>;
  }
  const label = useActorLabels(readable ? [readable.reporterActorId, ...(readable.assigneeActorId ? [readable.assigneeActorId] : []), ...pages.rows.map(row => row.linkerActorId)] : []);
  const firstRound = api.useRead<Round>('roundDetail', { roundId: readable?.firstRoundId }, !!readable && isUuid(readable.firstRoundId), String(epoch));
  const rounds = api.useRead<{ rows: Round[] }>('rounds', { projectId: readable?.projectId }, !!readable && isUuid(readable.projectId), String(epoch));
  const checkedRound = firstRound.status === 'done' && !firstRound.denied && firstRound.data && readable
    && Number.isSafeInteger(firstRound.data.seq) && firstRound.data.seq > 0 && firstRound.data.id === readable.firstRoundId && firstRound.data.projectId === readable.projectId ? firstRound.data : null;
  const otherRounds = rounds.status === 'done' && !rounds.denied && readable ? rounds.data?.rows ?? [] : [];
  const labels = new Map(otherRounds.filter(round => round.projectId === readable?.projectId && round.id !== readable?.firstRoundId && Number.isSafeInteger(round.seq) && round.seq > 0)
    .map(round => [round.id, roundLabel(round.seq)]));
  if (checkedRound) labels.set(checkedRound.id, roundLabel(checkedRound.seq));

  // The Round names in the occurrences answer later than the item and its activity and make a line taller: a part the reader's place waits for.
  // A read that is not enabled reports `loading` too, so each is counted only when the item names the id it reads.
  const roundNamesLoading = !!readable && (isUuid(readable.firstRoundId) && firstRound.status === 'loading' || isUuid(readable.projectId) && rounds.status === 'loading');

  const occurrenceChoices = {
    rows: pages.rows, roundLabels: labels, loading: pages.loading,
    more: pages.cursor && !pages.error ? pages.load : undefined,
  };

  const link = attachmentOwner?.link ?? { attach: () => {}, pending: false, failures: [] };
  const uploader = useActorLabels(showFileRows ? files.map(file => file.uploadedBy) : []);
  let regions: DetailDrawerRegions;
  if (readable) {
    const count = new Set(pages.rows.filter(row => row.roundId !== readable.firstRoundId).map(row => row.roundId)).size;
    // Without the triage right or a move the server allows, the state is read-only text.
    const stateCell = triage && readable.allowedTransitions.length > 0
      ? <IssueStateControl api={api} issue={readable} action={triage} admit={admitState} actorId={actorId} binding={String(epoch)} occurrences={occurrenceChoices} />
      : <StatusBadge tone="neutral" dot>{tx(ISSUE_STATE_TEXT[readable.state])}</StatusBadge>;
    regions = {
      body: <div className="grid min-w-0 gap-4">
        <section className="grid gap-2">
          <h3 className="t-section-title">{tx(issueText.body)}</h3>
          <p className="user-text">{readable.body}</p>
          <FieldList>
            {(['expected', 'actual', 'repro'] as const).map(field => readable[field] ? <FieldRow key={field} layout="detail" label={tx(issueText[field])}
              className="[&>dd]:min-w-0 [&>dd]:user-text">{readable[field]}</FieldRow> : null)}
          </FieldList>
        </section>
        <IssueOccurrences issue={readable} rows={pages.rows} roundLabels={labels} source={source} hostRoundId={hostRoundId} label={label} />
        {pages.error && pages.failureResponse
          ? <OutcomeView compact response={pages.failureResponse} onRetry={pages.retry}>{() => null}</OutcomeView>
          : null}
        {pages.cursor && !pages.error ? <Button className="justify-self-start" size="sm" variant="outline" disabled={pages.loading} onClick={pages.load}>{tx(issueText.moreOccurrences)}</Button> : null}
        <IssueDetailLoading loading={loadingFiles || roundNamesLoading} />
        <FileAttachmentRegion generation={JSON.stringify([issueId, attachmentOwner?.generation])}
          files={showFileRows ? files : []} canAttach={canAttach} canDelete={canDelete}
          {...(attachmentOwner && { picker: { canPickFile: attachmentOwner.canPickFile, disabledReason: pickerReason } })}
          onPreview={openFile} link={link} attachmentQueryPending={loadingFiles} status={fileStatus}
          linkFailed={fileMessages.linkFailed} deleteHint={outerReading ? fileMessages.reading : fileMessages.removeHint} deletePending={remove.pending}
          disabledReason={fileListLost ? pickerReason : outerReading ? tx(fileMessages.reading) : undefined}
          deleteFile={(attachmentId, reason) => dispatch(() => remove.run({ issueId, attachmentId, reason }))}
          renderMetadata={file => <>{formatSummaryTime(file.uploadedAt, lang)} · {uploader(file.uploadedBy)}</>} />
      </div>,
      // The SDK label–value list (owner 2026-12-08); `property` keeps a 120px label so the value, and the state form in it, keeps
      // the 18rem track's width.
      properties: <section className="grid gap-2">
        <h3 className="t-section-title">{tx(issueText.properties)}</h3>
        <FieldList>
          <FieldRow layout="property" label={tx(issueText.state)}>{stateCell}</FieldRow>
          <FieldRow layout="property" label={tx(issueText.assignee)}>
            <StatusBadge tone="neutral">{readable.assigneeActorId ? label(readable.assigneeActorId) : tx(issueText.unassigned)}</StatusBadge>
          </FieldRow>
          <FieldRow layout="property" label={tx(issueText.round)}>{checkedRound ? <PlatformLink className="text-accent-primary hover:underline" href={linkTo('log-model-project', { params: { projectId: readable.projectId }, page: projectRoundAddress(checkedRound.id), returnTo: true })}>{roundLabel(checkedRound.seq)}</PlatformLink>
            : <span className="t-caption">{tx(issueText.roundUnavailable)}</span>}</FieldRow>
          <FieldRow layout="property" label={tx(issueText.reporter)}>{label(readable.reporterActorId)}</FieldRow>
          {!pages.cursor && count > 0 ? <FieldRow layout="property" label={tx(issueText.recurrence)}>{tx(issueText.recurrenceCount(count))}</FieldRow> : null}
        </FieldList>
      </section>,
      activity: <IssueActivity api={api} issue={readable} roundLabels={labels} epoch={epoch} filter={filter} setFilter={setFilter} keepComposer={keepComposer}
        // A withdrawn list opens no file, so the activity offers no opener and no quoted name meanwhile.
        {...(!filesWithdrawn && { preview: { openFile, readChip } })}
        composer={canContribute ? <IssueComposer key={issueId} issueId={issueId} comments={comments} withheld={outerReading} canDispatch={canDispatch}
          references={preview.references} referenceChips={preview.composer(commentLocked)} submitBlockedReason={preview.submitBlockedReason} />
          // Without the comment right the composer's place says why, instead of leaving a silent gap.
          : <p className="t-caption">{tx(issueText.sendDenied)}</p>} />,
    };
  } else {
    const response = pages.blocked ? pages.failureResponse : detail.response;
    let body;
    if (detail.status === 'loading') body = <LoadingBlock rows={2} height={56} />;
    else if (response && response.outcome !== 'ok') {
      body = <OutcomeView compact response={response} onRetry={pages.blocked ? pages.restart : detail.retry}
        emptyText={tx(issueText.issueEmpty)}>{() => null}</OutcomeView>;
    } else {
      body = <StateMessage compact icon={<CircleAlert aria-hidden />} title={tx(mismatch ? issueText.wrongProjectIssue : issueText.issueEmpty)} />;
    }
    regions = { body };
  }

  return <><LifecycleDetailDrawer subject={subject} fallbackTitle={tx(issueText.detail)}
    title={readable ? <><span className="font-mono">VI-{readable.displayNo}</span> {readable.title}</> : tx(issueText.detail)}
    titleLines={2} subtitle={tx(issueText.subtitle)} onClose={onClose} returnFocusRef={returnFocusRef}
    copyPage={route?.menu.id === 'log-model-round' || (route?.menu.id === 'log-model-project' && pageParam('issue')?.toLowerCase() === issueId) ? {} : null} tabs={[{ id: 'detail', label: tx(issueText.detail), regions }]} />
    <TransientOverlayScope active={previewVisible}>{preview.dialog}</TransientOverlayScope></>;

}

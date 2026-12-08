import { DetailDrawer, LoadingBlock, StateMessage, useCursorWalk } from '@ap/components';
import { PeopleNamesScope, PlatformLink, useActorLabels, useI18n, usePlatform } from '@ap/kernel';
import { Button, FieldList, FieldRow, StatusBadge } from '@ap/ui';
import { useRef, useState, type ReactNode } from 'react';
import { CircleAlert } from 'lucide-react';
import { ISSUE_STATE_TEXT, type Action, type Presentation } from '@ap/feature-screens/operator-screens/log-lifecycle';
import { isUuid, type Round, type ValidationIssueDetail } from '../../endpoints';
import { issueText } from '../../messages';
import { IssueActivity, type IssueFilter } from './IssueActivity';
import { IssueComposer, type IssueComments } from './IssueComposer';
import { IssueOccurrences } from './IssueOccurrences';
import { IssueStateControl, type IssueStateIssue } from './IssueState';
import { roundLabel } from './issueDisplay';
import type { IssueApi } from './issueApi';

type IssueDetailParts = Parameters<NonNullable<Presentation['issueDetail']>>[0];
type Props = IssueDetailParts & {
  api: IssueApi; actorId: string; canContribute: boolean; comments: IssueComments; epoch: number;
  /** `validationIssueChangeState`, given only to a holder of `lifecycle:issue-triage`; absent, the state is read-only. */
  triage?: Action | undefined;
};

/**
 * One people lookup per detail: every name in the drawer (reporter, assignee, activity, comments, occurrence linkers and the
 * state form) comes from the same scope, so one person reads the same everywhere. Inside a page that has a scope already,
 * the detail joins it.
 */
export function IssueDetail(props: Props) {
  return <PeopleNamesScope><IssueDetailBody {...props} /></PeopleNamesScope>;
}

function IssueDetailBody({ api, issueId, expectedProjectId, actorId, canContribute, comments, epoch, triage, source, hostRoundId, returnFocusRef, onClose }: Props) {
  const { tx } = useI18n();
  const { linkTo, route } = usePlatform();
  const commentFocus = useRef<HTMLElement | null>(null);
  const params = { issueId };
  const [filter, setFilter] = useState<IssueFilter>({ category: 'all', change: 0 });
  const detail = api.useRead<ValidationIssueDetail>('validationIssueDetail', params);
  const loaded = detail.status === 'done' && !detail.denied && detail.data?.id === issueId ? detail.data : null;
  const mismatch = loaded !== null && expectedProjectId !== undefined && loaded.projectId !== expectedProjectId;
  const issue = mismatch ? null : loaded;
  const binding = String(epoch);
  const pages = useCursorWalk({
    binding, first: { ...detail, data: issue },
    useNext: cursor => api.useRead<ValidationIssueDetail>('validationIssueDetail', { ...params, cursor }, cursor !== undefined, binding),
    select: data => ({ rows: data.occurrences.rows, cursor: data.occurrences.nextCursor }),
    accept: data => data.id === issueId && data.projectId === issue?.projectId,
  });
  const readable = issue && !pages.blocked ? issue : null;
  const label = useActorLabels(readable ? [readable.reporterActorId, ...(readable.assigneeActorId ? [readable.assigneeActorId] : []), ...pages.rows.map(row => row.linkerActorId)] : []);
  // The state control outlives the re-read a write causes (a protected read shows nothing while it loads): the last readable
  // state keeps it mounted, hidden, until the new answer arrives (LOG-09). Only a mounted control is held; a viewer without
  // one sees the normal loading. Any other outcome (denied, hidden, failed) drops it.
  const [held, setHeld] = useState<IssueStateIssue | null>(null);
  const holdable = readable && triage && readable.allowedTransitions.length > 0 ? readable : null;
  const reloading = !readable && detail.status === 'loading' && held?.id === issueId;
  if (holdable && held !== holdable) setHeld(holdable);
  else if (!holdable && !reloading && held !== null) setHeld(null);
  const stateIssue = readable ?? (reloading ? held : null);
  const firstRound = api.useRead<Round>('roundDetail', { roundId: readable?.firstRoundId }, !!readable && isUuid(readable.firstRoundId), String(epoch));
  const rounds = api.useRead<{ rows: Round[] }>('rounds', { projectId: readable?.projectId }, !!readable && isUuid(readable.projectId), String(epoch));
  const checkedRound = firstRound.status === 'done' && !firstRound.denied && firstRound.data && readable
    && Number.isSafeInteger(firstRound.data.seq) && firstRound.data.seq > 0 && firstRound.data.id === readable.firstRoundId && firstRound.data.projectId === readable.projectId ? firstRound.data : null;
  const otherRounds = rounds.status === 'done' && !rounds.denied && readable ? rounds.data?.rows ?? [] : [];
  const labels = new Map(otherRounds.filter(round => round.projectId === readable?.projectId && round.id !== readable?.firstRoundId && Number.isSafeInteger(round.seq) && round.seq > 0)
    .map(round => [round.id, roundLabel(round.seq)]));
  if (checkedRound) labels.set(checkedRound.id, roundLabel(checkedRound.seq));

  const occurrenceChoices = {
    rows: pages.rows, roundLabels: labels, loading: pages.loading,
    more: pages.cursor && !pages.error ? pages.load : undefined,
  };
  // Without the triage right or a move the server allows, the state is read-only text.
  let stateCell: ReactNode = null;
  if (stateIssue && triage && stateIssue.allowedTransitions.length > 0) {
    stateCell = <IssueStateControl api={api} issue={stateIssue} action={triage} actorId={actorId} binding={String(epoch)} occurrences={occurrenceChoices} hidden={!readable} />;
  } else if (readable) {
    stateCell = <StatusBadge tone="neutral" dot>{tx(ISSUE_STATE_TEXT[readable.state])}</StatusBadge>;
  }
  // One element tree in both branches, so a reload keeps the state cell (and its control) at the same place. The SDK label–value
  // list (owner 2026-12-08); `property` keeps a 120px label so the value, and the state form in it, keeps the 18rem track's width.
  const properties = (rest: ReactNode) => <section className="grid gap-2" hidden={!readable}>
    <h3 className="t-section-title">{tx(issueText.properties)}</h3>
    <FieldList>
      <FieldRow layout="property" label={tx(issueText.state)}>{stateCell}</FieldRow>
      {rest}
    </FieldList>
  </section>;

  let regions;
  if (readable) {
    const count = new Set(pages.rows.filter(row => row.roundId !== readable.firstRoundId).map(row => row.roundId)).size;
    regions = {
      body: <div className="grid min-w-0 gap-4">
        <section className="grid gap-2">
          <h3 className="t-section-title">{tx(issueText.body)}</h3>
          <p className="whitespace-pre-wrap break-words">{readable.body}</p>
          <FieldList>
            {(['expected', 'actual', 'repro'] as const).map(field => readable[field] ? <FieldRow key={field} layout="detail" label={tx(issueText[field])}
              className="[&>dd]:min-w-0 [&>dd]:whitespace-pre-wrap [&>dd]:break-words">{readable[field]}</FieldRow> : null)}
          </FieldList>
        </section>
        <IssueOccurrences issue={readable} rows={pages.rows} roundLabels={labels} source={source} hostRoundId={hostRoundId} label={label} />
        {pages.error ? <div className="flex items-center gap-2">
          <p role="alert" className="t-caption">{tx(issueText.occurrencesError)}</p>
          <Button size="sm" variant="outline" onClick={pages.retry}>{tx(issueText.retry)}</Button>
        </div> : null}
        {pages.cursor && !pages.error ? <Button className="justify-self-start" size="sm" variant="outline" disabled={pages.loading} onClick={pages.load}>{tx(issueText.moreOccurrences)}</Button> : null}
      </div>,
      properties: properties(<>
          <FieldRow layout="property" label={tx(issueText.assignee)}>
            <StatusBadge tone="neutral">{readable.assigneeActorId ? label(readable.assigneeActorId) : tx(issueText.unassigned)}</StatusBadge>
          </FieldRow>
          <FieldRow layout="property" label="Round">{checkedRound ? <PlatformLink className="text-accent-primary hover:underline" href={linkTo('log-model-round', { params: { projectId: readable.projectId, roundId: checkedRound.id }, returnTo: true })}>{roundLabel(checkedRound.seq)}</PlatformLink>
            : <span className="t-caption">{tx(issueText.roundUnavailable)}</span>}</FieldRow>
          <FieldRow layout="property" label={tx(issueText.reporter)}>{label(readable.reporterActorId)}</FieldRow>
          {!pages.cursor && count > 0 ? <FieldRow layout="property" label={tx(issueText.recurrence)}>{tx(issueText.recurrenceCount(count))}</FieldRow> : null}
        </>),
      activity: <IssueActivity api={api} issue={readable} roundLabels={labels} epoch={epoch} filter={filter} setFilter={setFilter}
        composer={canContribute ? <IssueComposer key={issueId} issueId={issueId} comments={comments} refreshFocus={commentFocus} />
          // Without the comment right the composer's place says why, instead of leaving a silent gap.
          : <p className="t-caption">{tx(issueText.sendDenied)}</p>} />,
    };
  } else {
    const denied = detail.denied || pages.blocked === 'denied';
    const failed = detail.status === 'error' && !denied;
    const message = denied ? issueText.issueDenied : failed ? issueText.issueError : mismatch ? issueText.wrongProjectIssue : issueText.issueEmpty;
    regions = { body: detail.status === 'loading' ? <LoadingBlock rows={2} height={56} />
      : <StateMessage compact tone={denied || failed ? 'danger' : 'neutral'} icon={<CircleAlert aria-hidden />}
        title={tx(message)} action={failed ? <Button size="sm" variant="outline" onClick={detail.retry}>{tx(issueText.retry)}</Button> : undefined} />,
      ...(stateIssue ? { properties: properties(null) } : {}),
      // A re-read after a write shows loading in place of the item: the drawer keeps the reader's place and puts it back after.
      reading: detail.status === 'loading' };
  }

  return <DetailDrawer identity={issueId} title={readable ? <><span className="font-mono">VI-{readable.displayNo}</span> {readable.title}</> : tx(issueText.detail)}
    titleLines={2} subtitle={tx(issueText.subtitle)} onClose={onClose} returnFocusRef={returnFocusRef}
    copyPage={route?.menu.id === 'log-model-round' ? {} : null} tabs={[{ id: 'detail', label: tx(issueText.detail), regions }]} />;
}

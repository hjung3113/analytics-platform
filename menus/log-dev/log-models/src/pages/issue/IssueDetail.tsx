import { DetailDrawer, LoadingBlock, StateMessage } from '@ap/components';
import { PlatformLink, useI18n, usePlatform } from '@ap/kernel';
import { Button, StatusBadge } from '@ap/ui';
import { useRef, useState } from 'react';
import { CircleAlert } from 'lucide-react';
import type { Presentation } from '@ap/feature-screens/operator-screens/log-lifecycle';
import { isUuid, type Round, type ValidationIssueDetail } from '../../endpoints';
import { issueStateText, issueText } from '../../messages';
import { IssueActivity, type IssueFilter } from './IssueActivity';
import { IssueComposer, type IssueComments } from './IssueComposer';
import { IssueOccurrences } from './IssueOccurrences';
import { issueActor, roundLabel } from './issueDisplay';
import { useIssuePages, type IssueApi } from './useIssuePages';

type IssueDetailParts = Parameters<NonNullable<Presentation['issueDetail']>>[0];
type Props = IssueDetailParts & {
  api: IssueApi; actorId: string; canContribute: boolean; comments: IssueComments; epoch: number;
};

export function IssueDetail({ api, issueId, expectedProjectId, actorId, canContribute, comments, epoch, source, hostRoundId, returnFocusRef, onClose }: Props) {
  const { lang, tx } = useI18n();
  const { linkTo, route } = usePlatform();
  const commentFocus = useRef<HTMLElement | null>(null);
  const params = { issueId };
  const [filter, setFilter] = useState<IssueFilter>({ category: 'all', change: 0 });
  const detail = api.useRead<ValidationIssueDetail>('validationIssueDetail', params);
  const loaded = detail.status === 'done' && !detail.denied && detail.data?.id === issueId ? detail.data : null;
  const mismatch = loaded !== null && expectedProjectId !== undefined && loaded.projectId !== expectedProjectId;
  const issue = mismatch ? null : loaded;
  const pages = useIssuePages({
    api, name: 'validationIssueDetail', params, binding: String(epoch), first: { ...detail, data: issue },
    select: data => ({ rows: data.occurrences.rows, cursor: data.occurrences.nextCursor }),
    accept: data => data.id === issueId && data.projectId === issue?.projectId,
  });
  const readable = issue && !pages.blocked ? issue : null;
  const firstRound = api.useRead<Round>('roundDetail', { roundId: readable?.firstRoundId }, !!readable && isUuid(readable.firstRoundId), String(epoch));
  const rounds = api.useRead<{ rows: Round[] }>('rounds', { projectId: readable?.projectId }, !!readable && isUuid(readable.projectId), String(epoch));
  const checkedRound = firstRound.status === 'done' && !firstRound.denied && firstRound.data && readable
    && Number.isSafeInteger(firstRound.data.seq) && firstRound.data.seq > 0 && firstRound.data.id === readable.firstRoundId && firstRound.data.projectId === readable.projectId ? firstRound.data : null;
  const otherRounds = rounds.status === 'done' && !rounds.denied && readable ? rounds.data?.rows ?? [] : [];
  const labels = new Map(otherRounds.filter(round => round.projectId === readable?.projectId && round.id !== readable?.firstRoundId && Number.isSafeInteger(round.seq) && round.seq > 0)
    .map(round => [round.id, roundLabel(round.seq)]));
  if (checkedRound) labels.set(checkedRound.id, roundLabel(checkedRound.seq));

  let regions;
  if (readable) {
    const count = new Set(pages.rows.filter(row => row.roundId !== readable.firstRoundId).map(row => row.roundId)).size;
    regions = {
      body: <div className="grid min-w-0 gap-4">
        <section className="grid gap-2">
          <h3 className="t-section-title">{tx(issueText.body)}</h3>
          <p className="whitespace-pre-wrap break-words">{readable.body}</p>
          <dl className="grid gap-2">
            {(['expected', 'actual', 'repro'] as const).map(field => readable[field] ? <div key={field} className="grid grid-cols-3 gap-2">
              <dt className="t-caption">{tx(issueText[field])}</dt>
              <dd className="col-span-2 whitespace-pre-wrap break-words">{readable[field]}</dd>
            </div> : null)}
          </dl>
        </section>
        <IssueOccurrences issue={readable} rows={pages.rows} roundLabels={labels} source={source} hostRoundId={hostRoundId} actorId={actorId} />
        {pages.error ? <div className="flex items-center gap-2">
          <p role="alert" className="t-caption">{tx(issueText.occurrencesError)}</p>
          <Button size="sm" variant="outline" onClick={pages.retry}>{tx(issueText.retry)}</Button>
        </div> : null}
        {pages.cursor && !pages.error ? <Button className="justify-self-start" size="sm" variant="outline" disabled={pages.loading} onClick={pages.load}>{tx(issueText.moreOccurrences)}</Button> : null}
      </div>,
      properties: <section className="grid gap-2">
        <h3 className="t-section-title">{tx(issueText.properties)}</h3>
        <dl className="grid grid-cols-2 items-baseline gap-2 text-sm">
          <dt className="t-caption">{tx(issueText.state)}</dt>
          <dd><StatusBadge tone="neutral" dot>{tx(issueStateText[readable.state])}</StatusBadge></dd>
          <dt className="t-caption">{tx(issueText.assignee)}</dt>
          <dd><StatusBadge tone="neutral">{readable.assigneeActorId ? issueActor(readable.assigneeActorId, actorId, lang) : tx(issueText.unassigned)}</StatusBadge></dd>
          <dt className="t-caption">Round</dt>
          <dd>{checkedRound ? <PlatformLink className="text-accent-primary hover:underline" href={linkTo('log-model-round', { params: { projectId: readable.projectId, roundId: checkedRound.id }, returnTo: true })}>{roundLabel(checkedRound.seq)}</PlatformLink>
            : <span className="t-caption">{tx(issueText.roundUnavailable)}</span>}</dd>
          <dt className="t-caption">{tx(issueText.reporter)}</dt>
          <dd>{issueActor(readable.reporterActorId, actorId, lang)}</dd>
          {!pages.cursor && count > 0 ? <><dt className="t-caption">{tx(issueText.recurrence)}</dt><dd>{tx(issueText.recurrenceCount(count))}</dd></> : null}
        </dl>
      </section>,
      activity: <IssueActivity api={api} issue={readable} actorId={actorId} roundLabels={labels} epoch={epoch} filter={filter} setFilter={setFilter}
        composer={canContribute ? <IssueComposer key={issueId} issueId={issueId} comments={comments} refreshFocus={commentFocus} /> : null} />,
    };
  } else {
    const denied = detail.denied || pages.blocked === 'denied';
    const failed = detail.status === 'error' && !denied;
    const message = denied ? issueText.issueDenied : failed ? issueText.issueError : mismatch ? issueText.wrongProjectIssue : issueText.issueEmpty;
    regions = { body: detail.status === 'loading' ? <LoadingBlock rows={2} height={56} />
      : <StateMessage compact tone={denied || failed ? 'danger' : 'neutral'} icon={<CircleAlert aria-hidden />}
        title={tx(message)} action={failed ? <Button size="sm" variant="outline" onClick={detail.retry}>{tx(issueText.retry)}</Button> : undefined} /> };
  }

  return <DetailDrawer identity={issueId} title={readable ? <><span className="font-mono">VI-{readable.displayNo}</span> {readable.title}</> : tx(issueText.detail)}
    titleLines={2} subtitle={tx(issueText.subtitle)} onClose={onClose} returnFocusRef={returnFocusRef}
    copyPage={route?.menu.id === 'log-model-round' ? {} : null} tabs={[{ id: 'detail', label: tx(issueText.detail), regions }]} />;
}

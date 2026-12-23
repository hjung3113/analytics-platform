import { ActivityStream, FileAttachmentEntry, useCursorWalk, type ActivityStreamEntry, type useFileAttachments } from '@ap/components';
import { useActorLabels, useI18n } from '@ap/kernel';
import { RichContentRenderer } from '@ap/ui';
import { ClipboardList, File, GitBranch, History, MessageSquare, Pencil } from 'lucide-react';
import { type ReactNode } from 'react';
import { ACTIVITY_CATEGORIES, type ActivityCategory, type IssueActivityEntry, type IssueActivityPage, type ValidationIssueDetail } from '../../endpoints';
import { ISSUE_STATE_TEXT } from '@ap/feature-screens/operator-screens/log-lifecycle';
import { fileMessages, issueText } from '../../messages';
import type { IssueApi } from './issueApi';

const CATEGORIES = ['all', ...ACTIVITY_CATEGORIES] as const;
export type IssueFilter = { category: 'all' | ActivityCategory; change: number };
const icon = { comment: MessageSquare, transition: History, correction: Pencil, occurrence: GitBranch, attachment: File };
const proseFields = ['title', 'body', 'expected', 'actual', 'repro'] as const;

/** An attachment entry names its action: the file name alone cannot say whether it was attached or deleted. */
const entryTitle = (entry: IssueActivityEntry) => {
  if (entry.kind !== 'attachment') return issueText[entry.kind];
  return entry.action === 'deleted' ? fileMessages.historyDeleted : fileMessages.historyAttached;
};

function PlainText({ text }: { text: string }) {
  return <p className="user-text">{text}</p>;
}

function ActivityContent({ entry, roundLabels, onPreview }: {
  entry: IssueActivityEntry; roundLabels: ReadonlyMap<string, string>; onPreview?: ReturnType<typeof useFileAttachments>['openFile'] | undefined;
}) {
  const { tx } = useI18n();
  switch (entry.kind) {
    case 'comment': return entry.bodyRichContent
      ? <RichContentRenderer doc={entry.bodyRichContent} mode="internal" surface="comment" />
      : <PlainText text={entry.body} />;
    case 'transition': return <>
      <p>{tx(ISSUE_STATE_TEXT[entry.from])} → {tx(ISSUE_STATE_TEXT[entry.to])}</p>
      {entry.reason ? <PlainText text={entry.reason} /> : null}
    </>;
    case 'correction': {
      const field = proseFields.find(key => key === entry.field);
      return <><p className="t-caption">{field ? tx(issueText[field]) : entry.field}</p><PlainText text={entry.body} /></>;
    }
    case 'occurrence': return <p>{roundLabels.get(entry.roundId) ?? tx(issueText.roundUnavailable)}</p>;
    case 'attachment': return <FileAttachmentEntry entry={entry} onPreview={onPreview} />;
  }
}

export function IssueActivity({ api, issue, roundLabels, epoch, composer, filter, setFilter, preview }: {
  preview?: Pick<ReturnType<typeof useFileAttachments>, 'openFile' | 'readChip'>;
  api: IssueApi; issue: ValidationIssueDetail; roundLabels: ReadonlyMap<string, string>;
  epoch: number; composer: ReactNode; filter: IssueFilter; setFilter(filter: IssueFilter): void;
}) {
  const { tx } = useI18n();
  const { category, change } = filter;
  const params = { issueId: issue.id, ...(category === 'all' ? {} : { categories: [category] }) };
  const binding = `${epoch}:${category}:${change}`;
  const first = api.useRead<IssueActivityPage>('validationIssueActivity', params, true, binding);
  const pages = useCursorWalk({ binding, first, newestFirst: true,
    useNext: cursor => api.useRead<IssueActivityPage>('validationIssueActivity', { ...params, cursor }, cursor !== undefined, binding),
    select: page => ({ rows: page.rows, cursor: page.olderCursor }) });
  const denied = first.denied || pages.blocked === 'denied';
  const hidden = (first.status === 'done' && first.data === null) || pages.blocked === 'hidden';
  const readable = first.status === 'done' && !denied && !hidden;
  // The attachment category is the same read as the detail's attachment list. Losing it withdraws the cited names, and the
  // author still needs the composer to remove those citations. The issue read and the comment right govern the composer.
  const showComposer = category === 'attachment' || (!denied && !hidden);
  const label = useActorLabels([issue.reporterActorId, ...pages.rows.map(entry => entry.actorId)]);
  const entries: ActivityStreamEntry[] = pages.rows.map(entry => {
    const Icon = icon[entry.kind];
    return {
      id: `${entry.kind}:${entry.id}`, at: entry.at, icon: <Icon aria-hidden />,
      actor: label(entry.actorId), title: tx(entryTitle(entry)),
      content: <ActivityContent entry={entry} roundLabels={roundLabels} onPreview={preview?.openFile} />,
      references: entry.kind === 'comment' && preview ? entry.references?.map(preview.readChip) : undefined,
    };
  });
  if (readable && !pages.cursor && (category === 'all' || category === 'history')) {
    entries.unshift({
      id: `registered:${issue.id}`, at: issue.createdAt, icon: <ClipboardList aria-hidden />,
      actor: label(issue.reporterActorId), title: tx(issueText.registered), content: null,
    });
  }

  const firstFailure = first.response?.outcome !== 'ok' ? first.response : undefined;
  const failure = pages.failureResponse;
  // Older lifecycle transports can omit recovery on transient failures. Keep their existing paging control.
  const olderFailure = failure?.outcome === 'forbidden' || failure?.outcome === 'too_large' || failure?.recovery ? failure : undefined;
  const activityStatus = denied || hidden || readable ? 'ready' : first.status === 'error' ? 'error' : 'loading';
  const emptyMessage = denied ? issueText.activityDenied : hidden ? issueText.activityHidden : issueText.activityEmpty;
  return <ActivityStream entries={entries} categories={CATEGORIES.map(id => ({ id, label: tx(issueText[id]) }))}
    category={category} onCategoryChange={id => {
      const next = CATEGORIES.find(candidate => candidate === id);
      if (next && next !== category) setFilter({ category: next, change: change + 1 });
    }}
    hasOlder={!!pages.cursor} loadingOlder={pages.loading}
    olderFailure={olderFailure} olderError={pages.error ? tx(issueText.activityOlderError) : undefined}
    onLoadOlder={pages.error ? pages.retry : pages.load}
    status={activityStatus} firstFailure={firstFailure} onRetry={pages.restart} emptyText={tx(emptyMessage)}
    composer={showComposer ? composer : null} />
}

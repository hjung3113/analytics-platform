import { ActivityStream, type ActivityStreamEntry } from '@ap/components';
import { useActorLabels, useI18n } from '@ap/kernel';
import { History } from 'lucide-react';
import { vfText } from '@ap/feature-screens/operator-screens/log-lifecycle';
import type { VfDetail } from '../../endpoints';
import { vfItemText } from '../../messages';

/** The server's decision history page of one item (`HISTORY_LIMIT`, `vf-review-read.ts`): newest first, with `hasMoreDecisions`. */
export const VF_DECISION_HISTORY_LIMIT = 50;
/** VF has one activity source, its decisions (plan Decision 7), so the stream has one category and draws no filter. */
const CATEGORY = 'history';
const noop = () => undefined;

/**
 * The item's decisions as activity, oldest first as the stream reads them. The detail read carries the newest
 * `VF_DECISION_HISTORY_LIMIT`; older ones cannot be read, so a note says so instead of «이전 활동». VF has no comments.
 */
export function VfActivity({ item }: { item: VfDetail }) {
  const { tx } = useI18n();
  const actorLabel = useActorLabels(item.decisions.flatMap(({ actor }) => actor.displayName ? [] : [actor.id]));
  const entries: ActivityStreamEntry[] = [...item.decisions].sort((a, b) => a.version - b.version).map(entry => ({
    id: entry.decisionId, at: entry.recordedAt, icon: <History aria-hidden />,
    title: tx(vfText.choice[entry.choice]), actor: entry.actor.displayName || actorLabel(entry.actor.id),
    content: entry.reason ? <p className="whitespace-pre-wrap break-words">{entry.reason}</p> : null,
  }));
  return <div className="grid gap-2">
    <ActivityStream entries={entries} categories={[{ id: CATEGORY, label: tx(vfItemText.historyCategory) }]} category={CATEGORY}
      onCategoryChange={noop} hasOlder={false} loadingOlder={false} onLoadOlder={noop} status="ready" onRetry={noop}
      emptyText={tx(vfItemText.activityEmpty)} />
    {item.hasMoreDecisions ? <p className="t-caption">{tx(vfItemText.recentOnly(VF_DECISION_HISTORY_LIMIT))}</p> : null}
  </div>;
}

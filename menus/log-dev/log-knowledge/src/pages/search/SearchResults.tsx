import { useState, type ReactNode } from 'react';
import { ServerCrash } from 'lucide-react';
import type { ApiResponse } from '@ap/contracts';
import { errorGuidance, PlatformLink, useI18n, useMenuQuery, usePlatform } from '@ap/kernel';
import { OutcomeView, StateMessage } from '@ap/components';
import { Button, ObjectRow, StatusBadge } from '@ap/ui';
import { searchEndpoint, type KnowledgeSearchData, type KnowledgeSearchItem, type KnowledgeSearchParams } from '../../endpoints';
import { OwnerChip, StateBadges, TypeBadge } from '../items/ItemBadges';
import { commonMessages as k, searchMessages as s } from '../../messages';

const REASON = s.reasons;
export function SearchRows({ items, lag }: { items: KnowledgeSearchItem[]; lag: boolean }) {
  const { tx } = useI18n(), { linkTo } = usePlatform();
  return <>{items.map(item => {
    const href = linkTo('log-knowledge-item', { params: { itemId: item.itemId }, returnTo: true });
    const owner = { kind: item.owner.softwareId ? 'software' as const : 'model' as const, modelId: item.owner.modelId, modelName: item.owner.modelName, ...(item.owner.softwareId ? { softwareId: item.owner.softwareId, versionLabel: item.owner.softwareLabel ?? '' } : {}) };
    return <ObjectRow key={item.itemId} density="default" leadingCell="auto"
      title={<span className="inline-flex max-w-full items-center gap-2"><PlatformLink href={href} className="truncate hover:underline">{item.title}</PlatformLink><OwnerChip owner={owner} /></span>}
      badges={<><PlatformLink href={href} className="t-mono text-accent-primary hover:underline">KI-{item.itemNo}</PlatformLink><TypeBadge code={item.typeCode} /><StateBadges item={item} /></>}>
      <div className="flex flex-wrap items-center gap-2 text-xs text-text-secondary">{(item.reasons.length > 0 || item.expectedOnly) && <span>{tx(s.matchReasons)}</span>}
        {item.reasons.map(reason => <StatusBadge key={reason} tone={reason === 'expected_same_direction' ? 'warning' : 'neutral'}>{tx(REASON[reason])}</StatusBadge>)}
        {item.expectedOnly && !item.reasons.includes('expected_same_direction') && <StatusBadge tone="warning">{tx(s.expected)}</StatusBadge>}
        {lag && <StatusBadge tone="warning">{tx(s.indexLag)}</StatusBadge>}
        {item.relatedCount > 0 && <PlatformLink href={href} className="text-accent-primary hover:underline">{tx(s.relatedItems(item.relatedCount))}</PlatformLink>}
      </div>
      <p className="user-text text-sm text-text-secondary">{item.excerpt}</p>
    </ObjectRow>;
  })}</>;
}

export function SearchOutcome({ response, onRetry, emptyText, restartFromFirstPage, children }: {
  response: ApiResponse<KnowledgeSearchData>; onRetry: () => void; emptyText: string; restartFromFirstPage?: boolean; children: (data: KnowledgeSearchData) => ReactNode;
}) {
  const { t, tx } = useI18n();
  // The search service can reject a continuation cursor. Keep the established search recovery
  // for legacy errors without recovery metadata, including restarting without that cursor.
  // This card always offers another try, so a first page gets it only for a failure whose words ask for one.
  const guide = errorGuidance(response.message, { retryable: true });
  if (response.outcome === 'error' && response.recovery === undefined && (restartFromFirstPage ? !guide.blocked : guide.action === 'stateErrorAction')) {
    return <StateMessage compact tone="danger" icon={<ServerCrash className="size-4" aria-hidden />} title={t('stateError')}
      body={restartFromFirstPage ? tx(s.restartNote) : `${t(guide.cause)} ${t(guide.action)}`}
      correlationId={response.correlationId} detail={response.message}
      action={<Button type="button" size="sm" variant="secondary" onClick={onRetry}>{restartFromFirstPage ? tx(s.restartSearch) : t('retry')}</Button>} />;
  }
  return <OutcomeView response={response} onRetry={onRetry} emptyText={emptyText} compact>{children}</OutcomeView>;
}

/** Each continuation uses the Kernel lifecycle, so a permission/session change also hides previously loaded pages. */
function Continuation({ params, cursor, restart }: { params: KnowledgeSearchParams; cursor: string; restart: () => void }) {
  const { tx } = useI18n(), query = useMenuQuery(searchEndpoint, { ...params, cursor });
  const response = query.response;
  if (!response) return <p role="status" className="p-4 text-sm text-text-secondary">{tx(s.searching)}</p>;
  return <SearchOutcome response={response} onRetry={restart} emptyText={tx(s.noMoreMatches)} restartFromFirstPage>{data => data
    && <><SearchRows items={data.items} lag={data.indexLag.lagSeconds !== null} /><SearchMore key={cursor} params={params} data={data} restart={restart} /></>}
  </SearchOutcome>;
}
export function SearchMore({ params, data, restart }: { params: KnowledgeSearchParams; data: KnowledgeSearchData; restart: () => void }) {
  const { tx } = useI18n(), [expanded, setExpanded] = useState(false);
  if (!data.hasMore || !data.nextCursor) return null;
  return expanded ? <Continuation params={params} cursor={data.nextCursor} restart={restart} /> : <div className="flex justify-center p-3"><Button type="button" size="toolbar" variant="secondary" onClick={() => setExpanded(true)}>{tx(s.loadMore)}</Button></div>;
}

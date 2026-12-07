import { useState } from 'react';
import { PlatformLink, useI18n, useMenuQuery, usePlatform } from '@ap/kernel';
import { Button, Callout, ObjectRow, StatusBadge } from '@ap/ui';
import { searchEndpoint, type KnowledgeSearchData, type KnowledgeSearchItem, type KnowledgeSearchParams } from '../../endpoints';
import { OwnerChip, StateBadges, TypeBadge } from '../items/ItemBadges';
import { commonMessages as k, searchMessages as s } from '../../messages';
import { isAnswered } from '@ap/contracts';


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
        {item.reasons.map(reason => <StatusBadge key={reason} tone={reason === 'expected_same_direction' ? 'warning' : 'neutral'}>{tx(REASON[reason] ?? { ko: reason, en: reason })}</StatusBadge>)}
        {item.expectedOnly && !item.reasons.includes('expected_same_direction') && <StatusBadge tone="warning">{tx(s.expected)}</StatusBadge>}
        {lag && <StatusBadge tone="warning">{tx(s.indexLag)}</StatusBadge>}
        {item.relatedCount > 0 && <PlatformLink href={href} className="text-accent-primary hover:underline">{tx(s.relatedItems(item.relatedCount))}</PlatformLink>}
      </div>
      <p className="break-words text-sm text-text-secondary">{item.excerpt}</p>
    </ObjectRow>;
  })}</>;
}

export function SearchFailure({ retry, fromFirstPage = false }: { retry: () => void; fromFirstPage?: boolean }) {
  const { tx } = useI18n();
  return <div className="p-3"><Callout tone="red" title={tx(s.searchFailed)}
    action={<Button type="button" size="sm" variant="secondary" onClick={retry}>{fromFirstPage ? tx(s.restartSearch) : tx(k.retry)}</Button>}>
    {fromFirstPage ? tx(s.restartNote) : tx(s.retryNote)}
  </Callout></div>;
}

/** Each continuation uses the Kernel lifecycle, so a permission/session change also hides previously loaded pages. */
function Continuation({ params, cursor, restart }: { params: KnowledgeSearchParams; cursor: string; restart: () => void }) {
  const { tx } = useI18n(), query = useMenuQuery(searchEndpoint, { ...params, cursor });
  const response = query.response;
  if (!response) return <p role="status" className="p-4 text-sm text-text-secondary">{tx(s.searching)}</p>;
  if (!isAnswered(response.outcome) || !response.data) return <SearchFailure retry={restart} fromFirstPage />;
  return <><SearchRows items={response.data.items} lag={response.data.indexLag.lagSeconds !== null} /><SearchMore key={cursor} params={params} data={response.data} restart={restart} /></>;
}
export function SearchMore({ params, data, restart }: { params: KnowledgeSearchParams; data: KnowledgeSearchData; restart: () => void }) {
  const { tx } = useI18n(), [expanded, setExpanded] = useState(false);
  if (!data.hasMore || !data.nextCursor) return null;
  return expanded ? <Continuation params={params} cursor={data.nextCursor} restart={restart} /> : <div className="flex justify-center p-3"><Button type="button" size="toolbar" variant="secondary" onClick={() => setExpanded(true)}>{tx(s.loadMore)}</Button></div>;
}

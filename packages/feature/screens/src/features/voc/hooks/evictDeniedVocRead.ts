import type { Query, QueryClient } from '@tanstack/react-query';
import { resetNavCounts } from '../../../lib/query/navCounts';
import { dropAnswer } from '../../../lib/query/refused-read';

const DETAIL_PREFIXES = [
  ['voc'],
  ['voc-conversation'],
  ['voc-public'],
  ['voc-public-update-candidates'],
  ['voc-recommendations'],
] as const;

// `readVocList` owns `['vocs', 'inbox', ...]` withdrawal and replacement; leave them untouched here.
const isNonInboxList = (query: Query) => query.queryKey[1] !== 'inbox';

export function evictDeniedVocRead(client: QueryClient, deniedListKeyHash: string): void {
  const lists = { queryKey: ['vocs'], predicate: isNonInboxList };
  for (const query of client.getQueryCache().findAll(lists)) dropAnswer(query);
  client.removeQueries({ queryKey: ['vocs'], predicate: (query) => isNonInboxList(query) && query.queryHash !== deniedListKeyHash });
  for (const queryKey of DETAIL_PREFIXES) client.removeQueries({ queryKey });
  resetNavCounts(client);
}

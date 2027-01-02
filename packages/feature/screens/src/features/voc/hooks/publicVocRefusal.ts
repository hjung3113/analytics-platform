import type { QueryClient } from '@tanstack/react-query';
import { PUBLIC_VOC_PAGES_KEY, removeVocFromLists, stripVocFromCachedLists } from '../../../lib/cross-system/vocListRemoval';

export { PUBLIC_VOC_PAGES_KEY, removeVocFromLists };

/**
 * Removes one VOC's row from every cached page of every public VOC list query while preserving sibling rows, page cursors,
 * and query metadata (public-detail refusal retains its own freshness and in-flight load-more policy).
 */
export function removePublicVocFromPages(client: QueryClient, vocId: string): void {
  stripVocFromCachedLists(client, vocId, [PUBLIC_VOC_PAGES_KEY]);
}

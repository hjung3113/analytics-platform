import type { ConversationEntry, ConversationPage, VocDetailEnvelope } from '@ap/feature-shared';
import { type Query, type QueryClient } from '@tanstack/react-query';
import { ME_QUERY_KEY, type MeResponse } from '../api/me';
import { clearAnswer } from '../query/refused-read';
import type { VocDetailResult } from './vocDetailSchema';
import { vocConversationPrefixKey } from './vocQueryKeys';

interface ConversationPagesData {
  pages: readonly ConversationPage[];
  pageParams?: readonly unknown[];
}

export interface VocConversationPermissionOptions {
  canTriage: boolean;
  vocReporterId: string | null;
  meActorId: string | null;
}

/** Returns the readable projection of an entry, or null when none is available. */
export function alignVocConversationEntry(
  entry: ConversationEntry,
  { canTriage, vocReporterId, meActorId }: VocConversationPermissionOptions,
): ConversationEntry | null {
  if (canTriage) return entry;
  if (entry.kind === 'public_update') {
    return entry.skip_reason == null ? entry : { ...entry, skip_reason: null };
  }
  if (entry.kind === 'reporter_reply') {
    return meActorId !== null && vocReporterId === meActorId && entry.actor_id === meActorId ? entry : null;
  }
  return null;
}

/** Returns the readable entries in their original order. */
export function alignVocConversationEntries(
  entries: readonly ConversationEntry[],
  options: VocConversationPermissionOptions,
): ConversationEntry[] {
  if (options.canTriage) return [...entries];
  const aligned: ConversationEntry[] = [];
  for (const entry of entries) {
    const next = alignVocConversationEntry(entry, options);
    if (next !== null) aligned.push(next);
  }
  return aligned;
}

/** Returns the detail fields available to the supplied reader. */
export function alignVocDetailWithoutTriage(
  detail: VocDetailEnvelope,
  meActorId: string | null,
): VocDetailEnvelope {
  const { review_postponed_at: _omitted, ...rest } = detail;
  const conversation_timeline = alignVocConversationEntries(detail.conversation_timeline, {
    canTriage: false,
    vocReporterId: detail.reporter_id,
    meActorId,
  });
  return {
    ...rest,
    ...(rest.follow_up
      ? {
          follow_up: {
            ...rest.follow_up,
            can_record: false,
            can_withdraw: false,
          },
        }
      : {}),
    conversation_timeline,
    conversation_page: { has_more: false },
  };
}

export function projectVocPermissionAnswer(
  client: QueryClient,
  query: Query,
  detailAnswer: unknown,
  readLost: boolean,
): void {
  const detail = detailAnswer as VocDetailResult | undefined;
  const me = client.getQueryData<MeResponse>(ME_QUERY_KEY)?.actor.id ?? null;
  const fullDetail = detail && 'title' in detail ? detail : undefined;

  const reporterProjection = me !== null && fullDetail?.reporter_id === me && fullDetail.similar_count === undefined;
  if ((readLost && !reporterProjection) || query.queryKey[2] === 'internal_comment' || query.state.data === undefined) {
    clearAnswer(client, query);
    return;
  }
  void query.cancel({ silent: true });
  query.setState({ fetchStatus: 'idle' });
  if (query.queryKey[0] === 'voc') {
    if (fullDetail) query.setData(alignVocDetailWithoutTriage(fullDetail, me));
  } else {
    const items = alignVocConversationEntries(pagesOf(query.state.data).flatMap((page) => page.items), {
      canTriage: false,
      vocReporterId: fullDetail?.reporter_id ?? null,
      meActorId: me,
    });
    query.setData({ pages: [{ items, page: { has_more: false } }], pageParams: [''] });
  }
  query.invalidate();
}

function pagesOf(data: unknown): readonly ConversationPage[] {
  if (typeof data !== 'object' || data === null || !('pages' in data)) return [];
  const pages = (data as ConversationPagesData).pages;
  return Array.isArray(pages) ? pages : [];
}

/**
 * Clears every cached conversation kind of one VOC record and ends any running or paused read.
 */
export function clearVocConversations(client: QueryClient, vocId: string): void {
  for (const query of client.getQueryCache().findAll({ queryKey: vocConversationPrefixKey(vocId) })) {
    clearAnswer(client, query);
  }
}

/**
 * Captures the conversation page objects cached for a VOC record before a detail request starts.
 */
export function snapshotVocConversationPages(
  client: QueryClient,
  vocId: string,
): ReadonlySet<ConversationPage> {
  const pages = new Set<ConversationPage>();
  for (const query of client.getQueryCache().findAll({ queryKey: vocConversationPrefixKey(vocId) })) {
    for (const page of pagesOf(query.state.data)) {
      pages.add(page);
    }
  }
  return pages;
}

/**
 * When a full detail answer omits an entry still held by a conversation page captured before that
 * detail read started, within the range the answer covers, resets every cached conversation kind of
 * the record and re-asks observed queries once.
 */
export function resetNarrowedVocConversations(
  client: QueryClient,
  vocId: string,
  answer: VocDetailEnvelope,
  pagesBeforeFetch: ReadonlySet<ConversationPage>,
): void {
  if (pagesBeforeFetch.size === 0) return;

  const inlineIds = new Set(answer.conversation_timeline.map((entry) => entry.id));
  const hasMore = answer.conversation_page.has_more;
  let oldestInlineTime = Infinity;
  if (hasMore) {
    for (const entry of answer.conversation_timeline) {
      const time = Date.parse(entry.created_at);
      if (Number.isFinite(time) && time < oldestInlineTime) {
        oldestInlineTime = time;
      }
    }
  }

  for (const query of client.getQueryCache().findAll({ queryKey: vocConversationPrefixKey(vocId) })) {
    for (const page of pagesOf(query.state.data)) {
      if (!pagesBeforeFetch.has(page)) continue;
      for (const entry of page.items) {
        if (inlineIds.has(entry.id)) continue;
        if (!hasMore) {
          void client.resetQueries({ queryKey: vocConversationPrefixKey(vocId) });
          return;
        }
        const entryTime = Date.parse(entry.created_at);
        if (Number.isFinite(entryTime) && entryTime > oldestInlineTime) {
          void client.resetQueries({ queryKey: vocConversationPrefixKey(vocId) });
          return;
        }
      }
    }
  }
}

// PublicTimeline — public_update + reporter_reply entries with cursor pagination.
//
// KIND DECISION: conversation-query.ts declares `kind` as optional on the BE
// endpoint. `useVocConversation` accepts `kind?: 'public_update' | 'reporter_reply' |
// 'internal_comment'`. For the Public tab we pass `kind` as `undefined` so the
// server returns ALL kinds; we then filter client-side to public_update +
// reporter_reply. This is correct for Slice 3 because the endpoint does NOT
// expose a multi-kind filter (only a single optional kind), and the Reporter Reply
// kind is not separately paginatable via its own cursor — it co-exists with
// public_update in the same stream. Passing `kind: undefined` gives us the full
// stream from the cursor, and the inline entries already arrive pre-filtered to the
// right visibility surface by the BE.

import type * as React from 'react';
import { alignVocConversationEntries } from '../../../../lib/cross-system/clearVocConversations';
import { useVocConversation } from '../../hooks/useVocConversation';
import { ConversationEntries, type TimelineProps } from './ConversationEntries';

export interface PublicTimelineProps extends TimelineProps {
  triageDenied?: boolean;
  vocReporterId?: string;
}

export function PublicTimeline({
  vocId,
  triageDenied = false,
  vocReporterId,
  ...props
}: PublicTimelineProps): React.ReactElement {
  const query = useVocConversation({ vocId });
  const pageEntries = alignVocConversationEntries(
    query.data?.pages
      .flatMap((p) => p.items)
      .filter((e) => e.kind === 'public_update' || e.kind === 'reporter_reply') ?? [],
    { canTriage: !triageDenied, vocReporterId: vocReporterId ?? null, meActorId: props.meActor?.id ?? null },
  );
  return <ConversationEntries {...props} query={query} pageEntries={pageEntries} />;
}

// InternalTimeline — internal_comment entries with cursor pagination.
//
// KIND DECISION: passes `kind: 'internal_comment'` to useVocConversation so the
// BE-side cursor only returns internal entries. This avoids mixing public entries
// into the paginated tail. The server already enforces visibility per actor role,
// so an empty array here for Reporter-only viewers is expected.

import type * as React from 'react';
import { useVocConversationRefusal } from '../../../../lib/cross-system/vocConversationRefusal';
import { useVocConversation } from '../../hooks/useVocConversation';
import { ConversationEntries, type TimelineProps } from './ConversationEntries';

export function InternalTimeline({ vocId, ...props }: TimelineProps): React.ReactElement {
  const query = useVocConversation({ vocId, kind: 'internal_comment' });
  const refusal = useVocConversationRefusal(vocId);
  const pageEntries = query.data?.pages.flatMap((p) => p.items) ?? [];
  return <ConversationEntries {...props} query={query} refusal={refusal} pageEntries={pageEntries} />;
}

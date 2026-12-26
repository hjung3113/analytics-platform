// InternalTimeline — internal_comment entries with cursor pagination.
//
// KIND DECISION: passes `kind: 'internal_comment'` to useVocConversation so the
// BE-side cursor only returns internal entries. This avoids mixing public entries
// into the paginated tail. The server already enforces visibility per actor role,
// so an empty array here for Reporter-only viewers is expected.

import type * as React from 'react';
import { withdrawsRecord } from '../../../../lib/query/refused-read';
import { useVocConversation } from '../../hooks/useVocConversation';
import { ConversationEntries, type TimelineProps } from './ConversationEntries';

export function InternalTimeline({ vocId, ...props }: TimelineProps): React.ReactElement {
  const query = useVocConversation({ vocId, kind: 'internal_comment' });
  const refused = query.isError && withdrawsRecord(query.error);
  const pageEntries = refused ? [] : (query.data?.pages.flatMap((p) => p.items) ?? []);
  return <ConversationEntries {...props} subjectKey={vocId} query={query} pageEntries={pageEntries} />;
}

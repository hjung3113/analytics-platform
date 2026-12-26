// What the Survey screens (builder, results, follow-up) show in place of a read that left nothing to show. A read that failed over an
// answer is no case for these: the screen stays, and the gate tells it (`failure` of `SurveyPermissionGate`).

import { ListStateMessage } from '../../../components/ListStateMessage';
import { isPermissionDenied } from '../../../lib/api/types';
import { SURVEY_READ_COPY } from '../../../lib/copy/survey-read';
import { withdrawsRecord } from '../../../lib/query/refused-read';
import type { useSurvey } from '../hooks/useSurveys';
import { EmptyState } from '@ap/ui';
import type { ReactElement } from 'react';

/** Nobody answered yet: it says nothing about the record or the permission, and offers to read again. */
export function ReadFailed({ title, onRetry }: { title: string; onRetry: () => void }): ReactElement {
  return (
    <div role="alert" className="flex min-h-0 flex-1 items-center justify-center p-6">
      <ListStateMessage
        variant="error"
        title={title}
        body={SURVEY_READ_COPY.retryLater}
        action={{ label: SURVEY_READ_COPY.retry, onClick: onRetry }}
      />
    </div>
  );
}

/** A Survey read that settled without data: it failed in passing before the first answer, or it was refused. */
export function SurveyUnread({
  query,
  denied,
}: {
  query: Pick<ReturnType<typeof useSurvey>, 'isError' | 'error' | 'refetch'>;
  /** Shown for a missing permission; absent = the same words as for a Survey that is gone. */
  denied?: ReactElement;
}): ReactElement {
  if (query.isError && !withdrawsRecord(query.error)) {
    return <ReadFailed title={SURVEY_READ_COPY.loadFailed} onRetry={() => void query.refetch()} />;
  }
  if (denied && isPermissionDenied(query.error)) return denied;
  return <EmptyState title="설문을 찾을 수 없습니다." body="삭제되었거나 접근 권한이 없습니다." />;
}

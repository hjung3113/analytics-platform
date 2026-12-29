// What the Survey screens (builder, results, follow-up) show in place of a read that left nothing to show. A read that failed over an
// answer is no case for these: the screen stays, and the gate tells it (`failure` of `SurveyPermissionGate`).

import type { RereadFailure } from '../../../components/RereadFailedNotice';
import { ListStateMessage } from '../../../components/ListStateMessage';
import { isPermissionDenied } from '../../../lib/api/types';
import { SURVEY_READ_COPY } from '../../../lib/copy/survey-read';
import { withdrawsRecord } from '../../../lib/query/refused-read';
import { useReadOutcome } from '../../../lib/query/useReadOutcome';
import { Button, EmptyState } from '@ap/ui';
import type { UseQueryResult } from '@tanstack/react-query';
import type { ReactElement } from 'react';

type SurveyRead = Pick<
  UseQueryResult<unknown>,
  'data' | 'isError' | 'isFetching' | 'isFetchedAfterMount' | 'error' | 'errorUpdateCount' | 'refetch'
>;

/**
 * Whether `SurveyUnread` stands in place of the screen. It stays while a read that failed in passing runs again: TanStack Query then
 * reports a first read, and a loading text would take the button away under the focus. After a change of the Survey `isFetchedAfterMount`
 * is false until the new one settles, so the failure of the former Survey is not told about it.
 */
export function useSurveyUnread(
  query: SurveyRead,
  options?: { target?: string; admitted?: boolean },
): boolean {
  const admitted = options?.admitted ?? query.data !== undefined;
  const target = options?.target ?? '';
  const failed =
    useReadOutcome(
      {
        data: admitted ? (query.data ?? true) : undefined,
        isError: query.isFetchedAfterMount && query.isError,
        error: query.error,
      },
      target,
    ) === 'failed';
  if (!admitted && query.data === undefined && query.isError) return true;
  return !admitted && failed;
}

/** Nobody answered yet: it says nothing about the record or the permission, and offers to read again. The button stays through every retry. */
export function ReadFailed({ title, failure: { count, retrying, onRetry } }: { title: string; failure: RereadFailure }): ReactElement {
  return (
    <div role="alert" className="flex min-h-0 flex-1 items-center justify-center p-6">
      <ListStateMessage
        variant="error"
        title={title}
        actionContent={
          // The body stands here, with the gap `EmptyState` gives it, so that the count can key it: a further failure is announced, and
          // the button beside it is not remounted.
          <div className="flex flex-col items-center gap-3">
            <p key={count} className="text-text-muted">{SURVEY_READ_COPY.retryLater}</p>
            <Button
              type="button"
              variant="primary"
              size="sm"
              aria-busy={retrying || undefined}
              aria-disabled={retrying || undefined}
              className="aria-disabled:opacity-50"
              onClick={() => {
                if (!retrying) onRetry();
              }}
            >
              {SURVEY_READ_COPY.retry}
            </Button>
          </div>
        }
      />
    </div>
  );
}

/** A Survey read without data (`useSurveyUnread`): it failed in passing before the first answer, or it was refused. */
export function SurveyUnread({
  query,
  denied,
}: {
  query: SurveyRead;
  /** Shown for a missing permission; absent = the same words as for a Survey that is gone. */
  denied?: ReactElement;
}): ReactElement {
  if (!withdrawsRecord(query.error)) {
    return (
      <ReadFailed
        title={SURVEY_READ_COPY.loadFailed}
        failure={{ count: query.errorUpdateCount, retrying: query.isFetching, onRetry: () => void query.refetch() }}
      />
    );
  }
  if (denied && isPermissionDenied(query.error)) return denied;
  return <EmptyState title="설문을 찾을 수 없습니다." body="삭제되었거나 접근 권한이 없습니다." />;
}

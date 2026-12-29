import type { UseQueryResult } from '@tanstack/react-query';
import { ReadContent } from '../../../../lib/query/ReadContent';
import { TASK_REQUEST_STATUS_LABELS } from '../../../../lib/copy/enum-labels';
import { HostLink, useHostSeam } from '../../../../lib/host/host-seam';
import { searchHref } from '../../../../lib/host/search';
import { useCheckQuery } from '../../../../lib/query/use-read';
import type {
  EntityLinkTargetSummary,
  FindingDto,
  ListEntityLinksResponse,
  TaskRequestStatus,
} from '@ap/feature-shared';
import { taskRequestStatusSchema } from '@ap/feature-shared';
import { Button, FieldRow, isFocusUnclaimed } from '@ap/ui';
import * as React from 'react';
import { findingRequestedTaskLinksOptions } from '../../hooks/findingRequestedTaskLinksOptions';
import { FindingRequestTaskDraftHost } from './FindingRequestTaskDraftHost';

export type RequestedTaskRequestSummary = Extract<
  EntityLinkTargetSummary,
  { type: 'task_request' }
> & { status: TaskRequestStatus };

export function requestedTaskRequestsFromEntityLinks(
  findingId: string,
  response: ListEntityLinksResponse,
): RequestedTaskRequestSummary[] {
  const requests: RequestedTaskRequestSummary[] = [];
  for (const link of response.items) {
    if (
      link.visibility_state !== 'allowed' ||
      link.status !== 'active' ||
      link.source_type !== 'finding' ||
      link.source_id !== findingId ||
      link.target_type !== 'task_request' ||
      link.relation_type !== 'requested_task' ||
      link.target_summary?.type !== 'task_request' ||
      link.target_summary.id !== link.target_id
    ) {
      continue;
    }
    const status = taskRequestStatusSchema.safeParse(link.target_summary.status);
    if (status.success) requests.push({ ...link.target_summary, status: status.data });
  }
  return requests;
}

export interface FindingExecutionSectionController {
  requestTaskOpen: boolean;
  setRequestTaskOpen: (open: boolean) => void;
  taskRequestRegionRef: React.RefObject<HTMLDivElement | null>;
  requestedTaskRequestQuery: UseQueryResult<RequestedTaskRequestSummary[]>;
  retryInProgress: boolean;
  pendingTaskRequest: RequestedTaskRequestSummary | undefined;
  handleRetryRequestedTaskRequests: (event: React.MouseEvent<HTMLButtonElement>) => void;
}

export function useFindingExecutionSection(findingId: string): FindingExecutionSectionController {
  const [requestTaskOpen, setRequestTaskOpen] = React.useState(false);
  const taskRequestRegionRef = React.useRef<HTMLDivElement>(null);
  const requestedTaskRequestQuery = useCheckQuery({
    ...findingRequestedTaskLinksOptions(findingId),
    select: (response) => requestedTaskRequestsFromEntityLinks(findingId, response),
  });
  const [retryInProgress, setRetryInProgress] = React.useState(false);
  const retryInProgressRef = React.useRef(false);
  const retryObservedFetchingRef = React.useRef(false);
  const retryHadFocusRef = React.useRef(false);
  const retryButtonAtActivationRef = React.useRef<HTMLButtonElement | null>(null);
  React.useEffect(() => {
    if (retryInProgress) {
      if (requestedTaskRequestQuery.isFetching) {
        retryObservedFetchingRef.current = true;
        return;
      }
      if (!retryObservedFetchingRef.current) return;

      retryInProgressRef.current = false;
      setRetryInProgress(false);
      retryObservedFetchingRef.current = false;
      return;
    }

    if (!retryHadFocusRef.current) return;
    const focusStillBelongsToRetry =
      document.activeElement === retryButtonAtActivationRef.current ||
      isFocusUnclaimed();
    if (requestedTaskRequestQuery.isSuccess && focusStillBelongsToRetry) {
      const region = taskRequestRegionRef.current;
      const requestLink = region?.querySelector<HTMLAnchorElement>('a');
      (requestLink ?? region)?.focus();
    }
    retryHadFocusRef.current = false;
    retryButtonAtActivationRef.current = null;
  }, [retryInProgress, requestedTaskRequestQuery.isFetching, requestedTaskRequestQuery.isSuccess]);

  function handleRetryRequestedTaskRequests(event: React.MouseEvent<HTMLButtonElement>): void {
    if (retryInProgressRef.current) return;
    retryInProgressRef.current = true;
    retryObservedFetchingRef.current = false;
    retryHadFocusRef.current = document.activeElement === event.currentTarget;
    retryButtonAtActivationRef.current = retryHadFocusRef.current ? event.currentTarget : null;
    setRetryInProgress(true);
    void requestedTaskRequestQuery.refetch();
  }

  const confirmed = requestedTaskRequestQuery.isSuccess ? requestedTaskRequestQuery.data : undefined;

  return {
    requestTaskOpen,
    setRequestTaskOpen,
    taskRequestRegionRef,
    requestedTaskRequestQuery,
    retryInProgress,
    pendingTaskRequest: confirmed?.find(
      (request) => request.status === 'pending_review' || request.status === 'needs_more_evidence',
    ),
    handleRetryRequestedTaskRequests,
  };
}

export function FindingExecutionRequestRow({
  controller,
}: {
  controller: FindingExecutionSectionController;
}): React.ReactElement {
  const { canLink } = useHostSeam();
  const {
    requestedTaskRequestQuery,
    retryInProgress,
    taskRequestRegionRef,
    handleRetryRequestedTaskRequests,
  } = controller;

  const retryRow = (
    <div className="flex flex-wrap items-center gap-2">
      <span
        className={retryInProgress ? 'text-text-muted' : 'text-text-danger'}
        {...(retryInProgress ? { 'aria-live': 'polite' as const } : { role: 'alert' as const })}
      >
        {retryInProgress ? '확인 중…' : 'Task 요청을 확인하지 못했습니다.'}
      </span>
      <Button
        type="button"
        variant="subtle"
        size="sm"
        aria-disabled={retryInProgress}
        aria-busy={retryInProgress}
        onClick={handleRetryRequestedTaskRequests}
      >
        다시 시도
      </Button>
    </div>
  );
  const pending = <span className="text-text-muted" aria-live="polite">확인 중…</span>;

  return (
    <FieldRow label="Task 요청" inset="none">
      <div ref={taskRequestRegionRef} tabIndex={-1} className="min-w-0">
        <ReadContent
          read={requestedTaskRequestQuery}
          pending={retryInProgress ? retryRow : pending}
          failed={retryRow}
        >
          {({ shown }) => {
            if (retryInProgress) return retryRow;
            if (shown.length === 0) return <span className="text-text-muted">—</span>;

            return (
              <div className="flex flex-wrap gap-2">
                {shown.map((request) => {
                  const to = searchHref('/tasks', { view: 'requests', param: request.id });
                  const className =
                    'inline-flex items-center gap-2 rounded-sm border border-border-subtle bg-surface-card px-2.5 py-1.5 text-sm text-accent-primary hover:bg-surface-row-hover';
                  const children = (
                    <>
                      <span key="display-id" className="font-mono">
                        {request.display_id}
                      </span>
                      <span key="status" className="text-xs text-text-muted">
                        {TASK_REQUEST_STATUS_LABELS[request.status]}
                      </span>
                    </>
                  );
                  return canLink(to) ? (
                    <HostLink key={request.id} to={to} className={className}>
                      {children}
                    </HostLink>
                  ) : (
                    <span key={request.id} className={className}>
                      {children}
                    </span>
                  );
                })}
              </div>
            );
          }}
        </ReadContent>
      </div>
    </FieldRow>
  );
}

export function FindingExecutionRequestDraftSlot({
  finding,
  controller,
  canSubmit,
}: {
  finding: FindingDto;
  controller: FindingExecutionSectionController;
  canSubmit: boolean;
}): React.ReactElement {
  return (
    <FindingRequestTaskDraftHost
      findingId={finding.id}
      finding={finding}
      open={controller.requestTaskOpen}
      canSubmit={canSubmit}
      onClose={() => controller.setRequestTaskOpen(false)}
    />
  );
}

export function FindingExecutionRequestActions({
  controller,
  canManage,
  recordReading = false,
  linkedTaskId,
}: {
  controller: FindingExecutionSectionController;
  canManage: boolean;
  recordReading?: boolean;
  linkedTaskId: string | null;
}): React.ReactElement | null {
  const { canLink } = useHostSeam();
  const { requestedTaskRequestQuery, pendingTaskRequest, setRequestTaskOpen } = controller;
  if (!requestedTaskRequestQuery.isSuccess) return null;

  if (linkedTaskId !== null) {
    const to = searchHref('/tasks', { view: 'backlog', param: linkedTaskId });
    if (!canLink(to)) return null;
    return (
      <fieldset className="m-0 min-w-0 border-0 p-0">
        <legend className="sr-only">주요 실행</legend>
        <Button asChild variant="primary" size="sm">
          <HostLink to={to}>Task 열기</HostLink>
        </Button>
      </fieldset>
    );
  }

  if (pendingTaskRequest) {
    const to = searchHref('/tasks', { view: 'requests', param: pendingTaskRequest.id });
    if (!canLink(to)) return null;
    return (
      <fieldset className="m-0 min-w-0 border-0 p-0">
        <legend className="sr-only">주요 실행</legend>
        <Button asChild variant="primary" size="sm">
          <HostLink to={to}>Task 요청 보기</HostLink>
        </Button>
      </fieldset>
    );
  }

  return (
    <fieldset className="m-0 min-w-0 border-0 p-0">
      <legend className="sr-only">주요 실행</legend>
      <Button
        variant="primary"
        size="sm"
        onClick={() => setRequestTaskOpen(true)}
        disabled={!canManage || recordReading}
        aria-busy={recordReading}
        data-testid="request-task-btn"
      >
        Task 요청
      </Button>
    </fieldset>
  );
}

// The /surveys/:id/results screen body, free of the router so the standalone route and the platform bridge mount one definition
// (platform ADR-0071; #764 q). The route hands `surveyId` in; every link goes through the host seam.

import { ListStateMessage } from '../../../components/ListStateMessage';
import { SurveyPermissionDeniedState } from '../components/results/SurveyPermissionDeniedState';
import { SurveyResultHeader } from '../components/results/SurveyResultHeader';
import { SurveyResultsSummary } from '../components/results/SurveyResultsSummary';
import { RereadFailedNotice, type RereadFailure } from '../../voc/components/detail/RereadFailedNotice';
import { useSurveyWritePending } from '../hooks/useSurveyWritePending';
import { useSurveyResultsController } from '../hooks/useSurveyResultsController';
import { mapUnknownError } from '../../../lib/api/errorMapper';
import { ApiError, isPermissionDenied } from '../../../lib/api/types';
import { SURVEY_RESULTS_COPY } from '../../../lib/copy/survey-results';
import { Button, EmptyState, WorkbenchShell } from '@ap/ui';
import { type ReactNode, useRef } from 'react';

export function SurveyResultsScreen({ surveyId }: { surveyId: string }) {
  const {
    survey,
    gate,
    content,
    followUp,
    resultsAreSuccessful,
    canRetryDeniedReads,
    securityEpoch,
    findingRead,
    refetchResults,
  } = useSurveyResultsController(surveyId);

  const reviewKey = JSON.stringify([surveyId, survey.data?.type, gate.actorId, securityEpoch]);
  const { startWrite, writePending } = useSurveyWritePending(
    reviewKey,
    !gate.canRead || survey.isError || findingRead === 'unavailable',
  );

  if (isPermissionDenied(survey.error)) {
    return (
      <ResultsWorkbench>
        <SurveyPermissionDeniedState />
      </ResultsWorkbench>
    );
  }
  if (survey.isError) {
    if (survey.error instanceof ApiError && survey.error.status === 404) {
      return (
        <ResultsWorkbench>
          <EmptyState
            body="삭제되었거나 접근 권한이 없습니다."
            title="설문을 찾을 수 없습니다."
          />
        </ResultsWorkbench>
      );
    }
    return (
      <ResultsWorkbench>
        <div className="flex min-h-0 flex-1 items-center justify-center p-6">
          <ListStateMessage
            variant="error"
            title="설문을 불러오지 못했습니다."
            body={mapUnknownError(survey.error).message}
            action={{
              label: '다시 시도',
              onClick: () => {
                void survey.refetch();
              },
            }}
          />
        </div>
      </ResultsWorkbench>
    );
  }
  if (survey.isLoading || gate.gateState === 'loading') {
    return (
      <ResultsWorkbench>
        <div className="p-6 text-sm text-text-muted">불러오는 중…</div>
      </ResultsWorkbench>
    );
  }
  if (!survey.data) {
    return (
      <ResultsWorkbench>
        <EmptyState body="삭제되었거나 접근 권한이 없습니다." title="설문을 찾을 수 없습니다." />
      </ResultsWorkbench>
    );
  }
  if (!gate.canRead && gate.failure) {
    return (
      <ResultsWorkbench>
        <div className="flex min-h-0 flex-1 items-center justify-center p-6">
          <ListStateMessage
            variant="error"
            title={SURVEY_RESULTS_COPY.permissionCheckFailed}
            body={SURVEY_RESULTS_COPY.retryLater}
            action={{ label: SURVEY_RESULTS_COPY.retry, onClick: gate.failure.onRetry }}
          />
        </div>
      </ResultsWorkbench>
    );
  }
  if (!gate.canRead) {
    return (
      <ResultsWorkbench>
        <SurveyPermissionDeniedState />
      </ResultsWorkbench>
    );
  }

  const retryAction = canRetryDeniedReads ? (
    <Button onClick={refetchResults} type="button" variant="secondary">
      {SURVEY_RESULTS_COPY.retry}
    </Button>
  ) : undefined;
  let notice: ReactNode;
  switch (content.kind) {
    case 'permission-denied':
      notice = <SurveyPermissionDeniedState retryAction={retryAction} />;
      break;
    case 'not-found':
      notice = (
        <EmptyState
          action={retryAction}
          body="결과를 불러올 수 없습니다."
          title="설문 결과를 찾을 수 없습니다."
        />
      );
      break;
    case 'loading':
      notice = <div className="p-6 text-sm text-text-muted">결과를 불러오는 중…</div>;
      break;
    case 'error':
      notice = (
        <div className="flex min-h-0 flex-1 items-center justify-center p-6">
          <ListStateMessage
            variant="error"
            title="결과를 불러오지 못했습니다."
            body={mapUnknownError(content.error).message}
            action={{
              label: SURVEY_RESULTS_COPY.retry,
              onClick: refetchResults,
            }}
          />
        </div>
      );
      break;
    case 'unconfirmed': {
      const body =
        content.reason === 'disagreed'
          ? SURVEY_RESULTS_COPY.personalAccessUnconfirmedBody
          : SURVEY_RESULTS_COPY.personalAccessUnknownBody;
      notice = content.results ? (
        <ResultsNoticeBanner
          body={body}
          onRetry={refetchResults}
          role="alert"
          testId="survey-personal-access-unconfirmed"
          title={SURVEY_RESULTS_COPY.personalAccessUnconfirmedTitle}
        />
      ) : (
        <div className="flex min-h-0 flex-1 items-center justify-center p-6">
          <ListStateMessage
            variant="error"
            title={SURVEY_RESULTS_COPY.personalAccessUnconfirmedTitle}
            body={body}
            action={{ label: SURVEY_RESULTS_COPY.retry, onClick: refetchResults }}
          />
        </div>
      );
      break;
    }
    case 'follow-up-error':
      notice = (
        <ResultsNoticeBanner
          body={SURVEY_RESULTS_COPY.followUpStatusUnavailableNotice}
          onRetry={refetchResults}
          role="status"
          testId="survey-follow-up-unavailable-notice"
        />
      );
      break;
    case 'ready':
      break;
  }

  const results = 'results' in content ? content.results : null;
  return (
    <ResultsWorkbench ariaLive={resultsAreSuccessful ? 'off' : 'polite'} failure={gate.failure}>
      <SurveyResultHeader activeTab="results" followUpRead={followUp} survey={survey.data} />
      {notice}
      {(results || findingRead === 'withheld') && (
        <SurveyResultsSummary
          findingRead={findingRead}
          followUpRead={followUp}
          startWrite={startWrite}
          key={reviewKey}
          results={results}
          survey={survey.data}
          writePending={writePending}
        />
      )}
    </ResultsWorkbench>
  );
}

function ResultsNoticeBanner({
  title,
  body,
  onRetry,
  role,
  testId,
}: {
  title?: string;
  body: string;
  onRetry: () => void;
  role: 'alert' | 'status';
  testId: string;
}) {
  return (
    <div className="border-b border-border-subtle bg-surface-card px-6 py-3" data-testid={testId} role={role}>
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 text-sm">
        <div>
          {title && <p className="font-medium text-text-primary">{title}</p>}
          <p className={title ? 'text-text-muted' : 'text-text-secondary'}>{body}</p>
        </div>
        <Button onClick={onRetry} type="button" variant="secondary">
          {SURVEY_RESULTS_COPY.retry}
        </Button>
      </div>
    </div>
  );
}

function ResultsWorkbench({
  children,
  ariaLive = 'polite',
  failure,
}: {
  children: ReactNode;
  ariaLive?: 'off' | 'polite';
  /** A read of the gate that failed in passing over the shown results. */
  failure?: RereadFailure | undefined;
}) {
  const resultsRef = useRef<HTMLDivElement>(null);
  return (
    <WorkbenchShell>
      <div ref={resultsRef} tabIndex={-1} aria-live={ariaLive} className="flex h-full min-h-0 flex-col outline-hidden">
        {failure && (
          <div className="shrink-0 border-b border-border-subtle bg-surface-card px-5 py-2">
            <RereadFailedNotice failure={failure} detailRef={resultsRef} framed />
          </div>
        )}
        {children}
      </div>
    </WorkbenchShell>
  );
}

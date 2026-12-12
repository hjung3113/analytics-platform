// The /surveys/:id/results screen body, free of the router so the standalone route and the platform bridge mount one definition
// (platform ADR-0071; #764 q). The route hands `surveyId` in; every link goes through the host seam.

import { ListStateMessage } from '../../../components/ListStateMessage';
import { SurveyResultHeader } from '../components/results/SurveyResultHeader';
import { SurveyResultsSummary } from '../components/results/SurveyResultsSummary';
import { useSurveyResultsController } from '../hooks/useSurveyResultsController';
import { mapUnknownError } from '../../../lib/api/errorMapper';
import { ApiError, isPermissionDenied } from '../../../lib/api/types';
import { PERMISSION_BLOCKED_REASONS } from '../../../lib/copy/permission-reasons';
import { SURVEY_RESULTS_COPY } from '../../../lib/copy/survey-results';
import { Button, EmptyState, PermissionBlockedPanel, WorkbenchShell } from '@ap/ui';
import type { ReactNode } from 'react';

export function SurveyResultsScreen({ surveyId }: { surveyId: string }) {
  const { survey, gate, content, followUp, resultsAreSuccessful, canRetryDeniedReads, refetchResults } =
    useSurveyResultsController(surveyId);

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
  let resultsContent: ReactNode;
  switch (content.kind) {
    case 'permission-denied':
      resultsContent = <SurveyPermissionDeniedState retryAction={retryAction} />;
      break;
    case 'not-found':
      resultsContent = (
        <EmptyState
          action={retryAction}
          body="결과를 불러올 수 없습니다."
          title="설문 결과를 찾을 수 없습니다."
        />
      );
      break;
    case 'loading':
      resultsContent = <div className="p-6 text-sm text-text-muted">결과를 불러오는 중…</div>;
      break;
    case 'error':
      resultsContent = (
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
    case 'ready':
      resultsContent = (
        <SurveyResultsSummary
          followUpRead={followUp}
          results={content.results}
          survey={survey.data}
        />
      );
      break;
  }

  return (
    <ResultsWorkbench ariaLive={resultsAreSuccessful ? 'off' : 'polite'}>
      <SurveyResultHeader activeTab="results" followUpRead={followUp} survey={survey.data} />
      {resultsContent}
    </ResultsWorkbench>
  );
}

function SurveyPermissionDeniedState({ retryAction }: { retryAction?: ReactNode }) {
  return (
    <div className="p-6">
      <PermissionBlockedPanel
        layout="card"
        category="설문 결과"
        className={retryAction ? 'mb-3' : ''}
        reason={PERMISSION_BLOCKED_REASONS.surveyResult}
        state="denied"
      />
      {retryAction && <div className="mx-auto max-w-lg">{retryAction}</div>}
    </div>
  );
}

function ResultsWorkbench({
  children,
  ariaLive = 'polite',
}: {
  children: ReactNode;
  ariaLive?: 'off' | 'polite';
}) {
  return (
    <WorkbenchShell>
      <div aria-live={ariaLive} className="flex h-full min-h-0 flex-col">
        {children}
      </div>
    </WorkbenchShell>
  );
}

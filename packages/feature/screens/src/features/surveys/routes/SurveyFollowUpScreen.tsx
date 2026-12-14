// The /surveys/:id/follow-up screen body, free of the router so the standalone route and the platform bridge mount one definition
// (platform ADR-0071; #764 q). `selection` is the host's (the platform page key): present = controlled, nothing auto-selects;
// absent = the review keeps the selection itself and opens on the first open item. `renderDetail` places the detail parts: the bridge
// in its drawer, the standalone (absent) in the aside it always had.

import {
  type FollowUpDecisionDraft,
  type FollowUpFindingDraft,
  OutcomeFollowUpReview,
  type OutcomeFollowUpSelection,
  SurveyFollowUpUnavailable,
} from '../components/results/OutcomeFollowUpReview';
import { SurveyPermissionDeniedState } from '../components/results/SurveyPermissionDeniedState';
import { SurveyResultHeader } from '../components/results/SurveyResultHeader';
import {
  classifyOutcomeRead,
  useScopedSurveyDraft,
  useSurveyOutcomeRead,
} from '../hooks/useOutcomeFollowUp';
import { useSurvey } from '../hooks/useSurveys';
import { surveyReadSecurityEpoch, useSurveyReadDenial } from '../policy/resultsReadDenial';
import { isPermissionDenied } from '../../../lib/api/types';
import { SURVEY_RESULTS_COPY } from '../../../lib/copy/survey-results';
import type { ClosableDetailParts } from '../../../lib/host/detail-parts';
import { formatRecordDocumentTitle } from '../../../lib/host/document-title-format';
import { useHostTitle } from '../../../lib/host/host-seam';
import { Button, EmptyState } from '@ap/ui';
import type { ReactNode } from 'react';
import { useSurveyReadGate } from './SurveyPermissionGate';

export type SurveyFollowUpSelection = OutcomeFollowUpSelection;

export type SurveyFollowUpScreenProps = {
  surveyId: string;
  selection?: SurveyFollowUpSelection | undefined;
  renderDetail?: ((parts: ClosableDetailParts) => ReactNode) | undefined;
};

export function SurveyFollowUpScreen({
  surveyId,
  selection,
  renderDetail,
}: SurveyFollowUpScreenProps) {
  const surveyQuery = useSurvey(surveyId);
  const gate = useSurveyReadGate(surveyQuery.data?.primary_managed_system_id);
  const canReadOutcome =
    gate.canRead && surveyQuery.data?.type === 'outcome' && surveyQuery.data.status !== 'draft';
  const outcomeRead = useSurveyOutcomeRead(surveyId, canReadOutcome);
  const denial = useSurveyReadDenial(surveyId, canReadOutcome ? outcomeRead : undefined);
  const state = classifyOutcomeRead(outcomeRead, denial);
  const discardDrafts =
    !gate.canRead ||
    state.kind === 'permission-denied' ||
    state.kind === 'not-found' ||
    state.kind === 'unconfirmed' ||
    (state.kind === 'agreed' && (state.access === 'non-holder' || !state.followUp.classifiable));
  const draftScope = {
    surveyId,
    actorId: gate.actorId,
    epoch: surveyReadSecurityEpoch(denial),
    discard: discardDrafts,
  };
  const [findingDraft, setFindingDraft, findingWrite] = useScopedSurveyDraft<FollowUpFindingDraft>(draftScope);
  const [decisionDraft, setDecisionDraft, decisionWrite] = useScopedSurveyDraft<FollowUpDecisionDraft>(draftScope);

  useHostTitle(
    surveyQuery.isSuccess && !surveyQuery.isFetching && gate.canRead
      ? formatRecordDocumentTitle({
          displayId: surveyQuery.data.display_id,
          title: surveyQuery.data.title,
        })
      : null,
  );

  if (surveyQuery.isLoading || gate.gateState === 'loading') {
    return <div className="p-6 text-sm text-text-muted">불러오는 중…</div>;
  }
  if (isPermissionDenied(surveyQuery.error)) return <SurveyPermissionDeniedState />;
  if (surveyQuery.isError || !surveyQuery.data) {
    return (
      <EmptyState body="삭제되었거나 접근 권한이 없습니다." title="설문을 찾을 수 없습니다." />
    );
  }
  if (!gate.canRead) return <SurveyPermissionDeniedState />;
  if (surveyQuery.data.type !== 'outcome' || surveyQuery.data.status === 'draft') {
    return <SurveyFollowUpUnavailable survey={surveyQuery.data} />;
  }

  const retryAction = (
    <Button onClick={outcomeRead.retry} type="button" variant="secondary">
      {SURVEY_RESULTS_COPY.retry}
    </Button>
  );
  const shell = (body: ReactNode) => (
    <div className="flex min-h-0 flex-1 flex-col">
      <SurveyResultHeader activeTab="follow-up" followUpRead={null} survey={surveyQuery.data} />
      {body}
    </div>
  );

  switch (state.kind) {
    case 'permission-denied':
      return shell(<SurveyPermissionDeniedState retryAction={retryAction} />);
    case 'not-found':
      return shell(
        <EmptyState
          action={retryAction}
          body="결과를 불러올 수 없습니다."
          title="설문 결과를 찾을 수 없습니다."
        />,
      );
    case 'loading':
      return shell(<div className="p-6 text-sm text-text-muted">후속 검토를 불러오는 중…</div>);
    case 'unconfirmed':
      return shell(
        <EmptyState
          action={retryAction}
          body={
            state.reason === 'unknown-access'
              ? SURVEY_RESULTS_COPY.personalAccessUnknownBody
              : SURVEY_RESULTS_COPY.personalAccessUnconfirmedBody
          }
          title={SURVEY_RESULTS_COPY.personalAccessUnconfirmedTitle}
        />,
      );
    case 'error':
    case 'follow-up-error':
      return shell(
        <EmptyState
          action={retryAction}
          body="잠시 후 다시 시도해 주세요."
          title="후속 검토를 불러오지 못했습니다."
        />,
      );
    case 'agreed':
      return (
        <OutcomeFollowUpReview
          drafts={{
            finding: findingDraft,
            findingWrite,
            setFinding: setFindingDraft,
            decision: decisionDraft,
            decisionWrite,
            setDecision: setDecisionDraft,
          }}
          followUpRead={state.followUp}
          results={state.results}
          survey={surveyQuery.data}
          {...(selection !== undefined ? { selection } : {})}
          {...(renderDetail !== undefined ? { renderDetail } : {})}
        />
      );
  }
}

// The /surveys/:id/follow-up screen body, free of the router so the standalone route and the platform bridge mount one definition
// (platform ADR-0071; #764 q). `selection` is the host's (the platform page key): present = controlled, nothing auto-selects;
// absent = the review keeps the selection itself and opens on the first open item. `renderDetail` places the detail parts: the bridge
// in its drawer, the standalone (absent) in the aside it always had.

import {
  OutcomeFollowUpReview,
  type OutcomeFollowUpSelection,
  SurveyFollowUpUnavailable,
} from '../components/results/OutcomeFollowUpReview';
import { ReadFailed, SurveyUnread, useSurveyUnread } from '../components/SurveyUnread';
import { SurveyPermissionDeniedState } from '../components/results/SurveyPermissionDeniedState';
import { SurveyResultHeader } from '../components/results/SurveyResultHeader';
import {
  classifyOutcomeRead,
  useSurveyOutcomeRead,
} from '../hooks/useOutcomeFollowUp';
import { useSurveyHostTitle } from '../hooks/useSurveyHostTitle';
import { useSurvey } from '../hooks/useSurveys';
import { surveyReadSecurityEpoch, useSurveyReadDenial } from '../policy/resultsReadDenial';
import { SURVEY_RESULTS_COPY } from '../../../lib/copy/survey-results';
import type { ClosableDetailParts } from '../../../lib/host/detail-parts';
import { RereadFailedNotice } from '../../../components/RereadFailedNotice';
import { Button, EmptyState } from '@ap/ui';
import { type ReactNode, useRef } from 'react';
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
  const screenRef = useRef<HTMLDivElement>(null);
  const surveyQuery = useSurvey(surveyId);
  const gate = useSurveyReadGate(surveyQuery.data?.primary_managed_system_id, surveyQuery);
  const canReadOutcome =
    gate.canRead && surveyQuery.data?.type === 'outcome' && surveyQuery.data.status !== 'draft';
  const outcomeRead = useSurveyOutcomeRead(surveyId, canReadOutcome);
  const denial = useSurveyReadDenial(surveyId, canReadOutcome ? outcomeRead : undefined);
  const state = classifyOutcomeRead(outcomeRead, denial);
  useSurveyHostTitle(surveyQuery, gate.canRead);
  const unread = useSurveyUnread(surveyQuery);

  // A survey that settled without data is told first: its refusal moves the gate to a check that has no answer yet.
  if (unread) {
    return <SurveyUnread query={surveyQuery} denied={<SurveyPermissionDeniedState />} />;
  }
  if (!surveyQuery.data || gate.gateState === 'loading') {
    return <div className="p-6 text-sm text-text-muted">불러오는 중…</div>;
  }
  if (!gate.canRead && gate.failure) {
    return <ReadFailed title={SURVEY_RESULTS_COPY.permissionCheckFailed} failure={gate.failure} />;
  }
  if (!gate.canRead) return <SurveyPermissionDeniedState />;
  // One frame for every state below, so the notice comes and goes without moving the review and its unsaved reason.
  const framed = (body: ReactNode) => (
    <div ref={screenRef} tabIndex={-1} className="flex min-h-0 flex-1 flex-col outline-hidden">
      {gate.failure && (
        <div className="shrink-0 border-b border-border-subtle bg-surface-card px-5 py-2">
          <RereadFailedNotice failure={gate.failure} detailRef={screenRef} framed />
        </div>
      )}
      {body}
    </div>
  );
  if (surveyQuery.data.type !== 'outcome' || surveyQuery.data.status === 'draft') {
    return framed(<SurveyFollowUpUnavailable survey={surveyQuery.data} />);
  }

  const retryAction = (
    <Button onClick={outcomeRead.retry} type="button" variant="secondary">
      {SURVEY_RESULTS_COPY.retry}
    </Button>
  );
  const shell = (body: ReactNode) => framed(
    <div className="flex min-h-0 flex-1 flex-col">
      <SurveyResultHeader activeTab="follow-up" followUpRead={null} survey={surveyQuery.data} />
      {body}
    </div>,
  );

  const readFailure = (
    <EmptyState
      action={retryAction}
      body="잠시 후 다시 시도해 주세요."
      title="후속 검토를 불러오지 못했습니다."
    />
  );
  const survey = surveyQuery.data;
  const reviewKey = JSON.stringify([surveyId, gate.actorId, surveyReadSecurityEpoch(denial)]);
  const review = (data: Extract<typeof state, { kind: 'agreed' }> | null) => framed(
    <OutcomeFollowUpReview
      key={reviewKey}
      actorId={gate.actorId}
      followUpRead={data?.followUp ?? null}
      readFailure={data ? null : readFailure}
      results={data?.results ?? null}
      survey={survey}
      selection={selection}
      renderDetail={renderDetail}
    />,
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
      return review(null);
    case 'follow-up-error':
      return state.editorAccessConfirmed ? review(null) : shell(readFailure);
    case 'agreed':
      return review(state);
  }
}

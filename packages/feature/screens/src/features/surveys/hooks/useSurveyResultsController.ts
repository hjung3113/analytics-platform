import { classifyOutcomeRead, useSurveyOutcomeRead } from './useOutcomeFollowUp';
import { useSurvey, useSurveyResults } from './useSurveys';
import {
  type SurveyReadQuery,
  type SurveyResultsReadContent,
  projectSurveyResultsRead,
  retrySurveyReads,
  surveyReadSecurityEpoch,
  useSurveyReadDenial,
} from '../policy/resultsReadDenial';
import { useSurveyReadGate } from '../routes/SurveyPermissionGate';
import { formatRecordDocumentTitle } from '../../../lib/host/document-title-format';
import { useHostTitle } from '../../../lib/host/host-seam';
import type { OutcomeFollowUpReadDto, SurveyResultDto } from '@ap/feature-shared';

export type SurveyResultsScreenContent =
  | SurveyResultsReadContent<SurveyResultDto>
  | { kind: 'follow-up-error'; results: SurveyResultDto }
  | { kind: 'unconfirmed'; reason: 'disagreed' | 'unknown-access'; results: SurveyResultDto | null };

const IDLE_FOLLOW_UP: SurveyReadQuery<OutcomeFollowUpReadDto> = {
  data: undefined,
  readStartedAt: undefined,
  error: null,
  errorUpdatedAt: 0,
  isError: false,
  isLoading: false,
  isSuccess: false,
};

export function useSurveyResultsController(surveyId: string) {
  const survey = useSurvey(surveyId);
  const gate = useSurveyReadGate(survey.data?.primary_managed_system_id);
  const isOutcome = survey.data?.type === 'outcome';
  const discoveryResults = useSurveyResults(surveyId, gate.canRead && Boolean(survey.data) && !isOutcome);
  const outcomeRead = useSurveyOutcomeRead(surveyId, gate.canRead && isOutcome);
  useHostTitle(
    survey.isSuccess && !survey.isFetching && gate.canRead
      ? formatRecordDocumentTitle({ displayId: survey.data.display_id, title: survey.data.title })
      : null,
  );

  const denial = useSurveyReadDenial(surveyId, isOutcome ? outcomeRead : discoveryResults);
  const securityEpoch = surveyReadSecurityEpoch(denial);

  if (!isOutcome) {
    const projection = projectSurveyResultsRead({
      surveyType: survey.data?.type,
      denial,
      results: discoveryResults,
      followUpRead: IDLE_FOLLOW_UP,
    });
    return {
      survey,
      gate,
      content: projection.content as SurveyResultsScreenContent,
      followUp: projection.followUp,
      resultsAreSuccessful: discoveryResults.isSuccess,
      canRetryDeniedReads: denial?.at !== undefined,
      securityEpoch,
      discardDrafts: projection.content.kind === 'permission-denied' || projection.content.kind === 'not-found',
      refetchResults: () => {
        if (gate.canRead) retrySurveyReads(denial, discoveryResults);
      },
    };
  }

  const state = classifyOutcomeRead(outcomeRead, denial);
  const content: SurveyResultsScreenContent =
    state.kind === 'agreed' ? { kind: 'ready', results: state.results } : state;
  const followUp = state.kind === 'agreed' ? state.followUp : null;
  const discardDrafts =
    state.kind === 'permission-denied' ||
    state.kind === 'not-found' ||
    state.kind === 'unconfirmed' ||
    (state.kind === 'agreed' && state.access === 'non-holder');

  return {
    survey,
    gate,
    content,
    followUp,
    resultsAreSuccessful:
      content.kind === 'ready' ||
      content.kind === 'follow-up-error' ||
      (content.kind === 'unconfirmed' && content.results !== null),
    canRetryDeniedReads:
      denial?.at !== undefined || state.kind === 'permission-denied' || state.kind === 'not-found',
    securityEpoch,
    discardDrafts,
    refetchResults: () => {
      if (gate.canRead) void outcomeRead.refetch();
    },
  };
}

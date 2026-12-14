import { classifyOutcomeRead, getResultsPersonalAccess, useSurveyOutcomeRead } from './useOutcomeFollowUp';
import { useSurvey, useSurveyResults } from './useSurveys';
import {
  type SurveyResultsReadContent,
  hasCurrentSurveyReadDenial,
  projectDiscoveryResultsRead,
  surveyReadSecurityEpoch,
  useSurveyReadDenial,
} from '../policy/resultsReadDenial';
import { useSurveyReadGate } from '../routes/SurveyPermissionGate';
import { formatRecordDocumentTitle } from '../../../lib/host/document-title-format';
import { useHostTitle } from '../../../lib/host/host-seam';
import type { SurveyResultDto } from '@ap/feature-shared';

export type SurveyResultsScreenContent =
  | SurveyResultsReadContent<SurveyResultDto>
  | { kind: 'follow-up-error'; results: SurveyResultDto; editorAccessConfirmed: boolean }
  | { kind: 'unconfirmed'; reason: 'disagreed' | 'unknown-access'; results: SurveyResultDto | null };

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
    const content = projectDiscoveryResultsRead({ denial, results: discoveryResults });
    return {
      survey,
      gate,
      content,
      followUp: null,
      resultsAreSuccessful: discoveryResults.isSuccess,
      canRetryDeniedReads: denial?.at !== undefined,
      securityEpoch,
      findingRead: content.kind === 'error' ? 'withheld' as const
        : content.kind === 'ready' && getResultsPersonalAccess(content.results) === 'holder'
          ? 'confirmed' as const : 'unavailable' as const,
      refetchResults: () => {
        if (
          gate.canRead &&
          (!discoveryResults.data ||
            discoveryResults.isError ||
            hasCurrentSurveyReadDenial(denial, discoveryResults.readStartedAt))
        ) {
          void discoveryResults.refetch({ cancelRefetch: false });
        }
      },
    };
  }

  const state = classifyOutcomeRead(outcomeRead, denial);
  const content: SurveyResultsScreenContent =
    state.kind === 'agreed' ? { kind: 'ready', results: state.results } : state;
  const followUp = state.kind === 'agreed' ? state.followUp : null;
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
    findingRead: state.kind === 'error' || (state.kind === 'follow-up-error' && state.editorAccessConfirmed)
      ? 'withheld' as const
      : state.kind === 'agreed' && state.access === 'holder'
        ? 'confirmed' as const : 'unavailable' as const,
    refetchResults: () => {
      if (gate.canRead) outcomeRead.retry();
    },
  };
}

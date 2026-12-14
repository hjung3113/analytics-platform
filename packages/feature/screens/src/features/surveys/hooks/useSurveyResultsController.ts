import { useOutcomeFollowUp } from './useOutcomeFollowUp';
import { useSurvey, useSurveyResults } from './useSurveys';
import { projectSurveyResultsRead, retrySurveyReads, useSurveyReadDenial } from '../policy/resultsReadDenial';
import { useSurveyReadGate } from '../routes/SurveyPermissionGate';
import { formatRecordDocumentTitle } from '../../../lib/host/document-title-format';
import { useHostTitle } from '../../../lib/host/host-seam';

export function useSurveyResultsController(surveyId: string) {
  const survey = useSurvey(surveyId);
  const gate = useSurveyReadGate(survey.data?.primary_managed_system_id);
  const results = useSurveyResults(surveyId, gate.canRead);
  const canReadFollowUp = gate.canRead && survey.data?.type === 'outcome';
  const followUpRead = useOutcomeFollowUp(surveyId, canReadFollowUp);
  useHostTitle(
    survey.isSuccess && !survey.isFetching && gate.canRead
      ? formatRecordDocumentTitle({
          displayId: survey.data.display_id,
          title: survey.data.title,
        })
      : null,
  );

  const denial = useSurveyReadDenial(
    surveyId,
    results,
    survey.data?.type === 'outcome' ? followUpRead : undefined,
  );

  const projection = projectSurveyResultsRead({
    surveyType: survey.data?.type,
    denial,
    results,
    followUpRead,
  });

  return {
    survey,
    gate,
    content: projection.content,
    followUp: projection.followUp,
    resultsAreSuccessful: results.isSuccess,
    canRetryDeniedReads: denial?.at !== undefined,
    refetchResults: () => {
      if (gate.canRead) retrySurveyReads(denial, results, canReadFollowUp ? followUpRead : undefined);
    },
  };
}

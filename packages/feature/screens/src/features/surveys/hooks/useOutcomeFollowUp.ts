import { apiPath } from '../../../lib/api/path';
import { apiRequest } from '../../../lib/api/client';
import type { ApiError } from '../../../lib/api/types';
import { invalidateRecovery } from '../../../lib/query/recovery';
import {
  type OutcomeFollowUpMarkedResult,
  type OutcomeFollowUpReopenedResult,
  outcomeFollowUpMarkedResultSchema,
  outcomeFollowUpReadDtoSchema,
  outcomeFollowUpReopenedResultSchema,
} from '@ap/feature-shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { surveyKeys } from './useSurveys';
import { unwrapSurveyRead, useTrackedSurveyRead } from '../policy/resultsReadDenial';

interface OutcomeFollowUpDecisionVariables {
  responseId: string;
  reason: string;
  idempotencyKey: string;
}

function invalidateOutcomeFollowUp(
  queryClient: ReturnType<typeof useQueryClient>,
  surveyId: string,
) {
  return Promise.all([
    invalidateRecovery(queryClient),
    queryClient.invalidateQueries({ queryKey: surveyKeys.outcomeFollowUp(surveyId) }),
    queryClient.invalidateQueries({ queryKey: surveyKeys.results(surveyId) }),
  ]);
}

export function useOutcomeFollowUp(surveyId: string, enabled = true) {
  return unwrapSurveyRead(useTrackedSurveyRead(surveyId, {
    queryKey: surveyKeys.outcomeFollowUp(surveyId),
    queryFn: async ({ signal }) =>
      (
        await apiRequest(
          'GET',
          apiPath`/surveys/${surveyId}/outcome-follow-up`,
          outcomeFollowUpReadDtoSchema,
          { signal },
        )
      ).data,
    enabled: Boolean(surveyId) && enabled,
    retry: false,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  }));
}

export function useMarkOutcomeFollowUpNoAction(surveyId: string) {
  const queryClient = useQueryClient();
  return useMutation<OutcomeFollowUpMarkedResult, ApiError, OutcomeFollowUpDecisionVariables>({
    mutationFn: async ({ responseId, reason, idempotencyKey }) =>
      (
        await apiRequest(
          'POST',
          apiPath`/survey-responses/${responseId}/mark-no-follow-up`,
          outcomeFollowUpMarkedResultSchema,
          { body: { reason }, idempotencyKey },
        )
      ).data,
    onSuccess: () => invalidateOutcomeFollowUp(queryClient, surveyId),
  });
}

export function useReopenOutcomeFollowUp(surveyId: string) {
  const queryClient = useQueryClient();
  return useMutation<OutcomeFollowUpReopenedResult, ApiError, OutcomeFollowUpDecisionVariables>({
    mutationFn: async ({ responseId, reason, idempotencyKey }) =>
      (
        await apiRequest(
          'POST',
          apiPath`/survey-responses/${responseId}/reopen-follow-up`,
          outcomeFollowUpReopenedResultSchema,
          { body: { reason }, idempotencyKey },
        )
      ).data,
    onSuccess: () => invalidateOutcomeFollowUp(queryClient, surveyId),
  });
}

export function invalidateOutcomeFollowUpAfterConflict(
  queryClient: ReturnType<typeof useQueryClient>,
  surveyId: string,
) {
  return invalidateOutcomeFollowUp(queryClient, surveyId);
}

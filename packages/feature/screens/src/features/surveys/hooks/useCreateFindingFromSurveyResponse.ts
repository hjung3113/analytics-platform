import { apiPath } from '../../../lib/api/path';
import { apiClient } from '../../../lib/api/client';
import type { ApiError } from '../../../lib/api/types';
import { invalidateNavCounts } from '../../../lib/query/navCounts';
import { invalidateRecovery } from '../../../lib/query/recovery';
import type { CreateFindingFromSurveyResponseRequest, FindingDto } from '@ap/feature-shared';
import { type UseMutationResult, useMutation, useQueryClient } from '@tanstack/react-query';
import { invalidateSurveyOutcomeRead } from './useOutcomeFollowUp';
import { surveyKeys } from './useSurveys';

export interface CreateFindingFromSurveyResponseVariables {
  responseId: string;
  body: CreateFindingFromSurveyResponseRequest;
  idempotencyKey?: string;
  onCreated?: (finding: FindingDto) => void;
  onFailure?: (error: ApiError) => void;
}

export function useCreateFindingFromSurveyResponse(
  surveyId: string,
): UseMutationResult<FindingDto, ApiError, CreateFindingFromSurveyResponseVariables> {
  const queryClient = useQueryClient();

  return useMutation<FindingDto, ApiError, CreateFindingFromSurveyResponseVariables>({
    mutationFn: async ({ responseId, body, idempotencyKey }) =>
      (
        await apiClient<FindingDto>('POST', apiPath`/survey-responses/${responseId}/create-finding`, {
          body,
          ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
        })
      ).data,
    onError: (error, variables) => variables.onFailure?.(error),
    onSuccess: (finding, variables) => {
      void invalidateRecovery(queryClient);
      invalidateNavCounts(queryClient);
      variables.onCreated?.(finding);
      return Promise.all([
        queryClient.invalidateQueries({ queryKey: ['findings'] }),
        queryClient.invalidateQueries({ queryKey: surveyKeys.results(surveyId) }),
        invalidateSurveyOutcomeRead(queryClient, surveyId),
      ]);
    },
  });
}

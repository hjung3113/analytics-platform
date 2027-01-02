import { apiPath } from '../../../lib/api/path';
import { apiRequest } from '../../../lib/api/client';
import { ApiError, ApiParseError } from '../../../lib/api/types';
import { invalidateNavCounts } from '../../../lib/query/navCounts';
import { invalidateRecovery } from '../../../lib/query/recovery';
import { type CreateFindingFromSurveyResponseRequest, type FindingDto, findingDtoSchema } from '@ap/feature-shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { invalidateSurveyOutcomeRead } from './useOutcomeFollowUp';
import { surveyKeys } from './useSurveys';

export interface CreateFindingFromSurveyResponseVariables {
  responseId: string;
  body: CreateFindingFromSurveyResponseRequest;
  idempotencyKey?: string;
  isSessionCurrent?: () => boolean;
  onCreated?: (finding: FindingDto) => void;
  onFailure?: (error: Error) => void;
}

export const followUpFindingMutationKey = (surveyId: string, responseId: string, actorId?: string) =>
  ['surveys', surveyId, 'follow-up-create-finding', responseId, actorId] as const;

export function useCreateFindingFromSurveyResponse(
  surveyId: string,
  mutationKey?: ReturnType<typeof followUpFindingMutationKey>,
) {
  const queryClient = useQueryClient();

  const mutation = useMutation<FindingDto, Error, CreateFindingFromSurveyResponseVariables>({
    ...(mutationKey === undefined ? {} : { mutationKey }),
    // A guarded press is sent now or fails now: a closed draft must not be sent when the connection returns.
    ...(mutationKey === undefined ? {} : { networkMode: 'always' as const }),
    mutationFn: async ({ responseId, body, idempotencyKey, isSessionCurrent }) => {
      if (isSessionCurrent && !isSessionCurrent()) {
        throw new ApiError(401, { code: 'auth.session_invalid', message: 'The session of this page is over' });
      }
      const path = apiPath`/survey-responses/${responseId}/create-finding`;
      const result = await apiRequest('POST', path, findingDtoSchema, {
        body,
        ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
      });
      if (!result.data || (body.only_if_open && result.status !== 201)) {
        throw new ApiParseError(result.status, 'POST /survey-responses/:id/create-finding', [], result.requestId);
      }
      return result.data;
    },
    onError: (error, variables) => {
      if (!variables.body.only_if_open) variables.onFailure?.(error);
    },
    onSuccess: (finding, variables) => {
      if (variables.body.only_if_open) return;
      void invalidateRecovery(queryClient);
      invalidateNavCounts(queryClient);
      variables.onCreated?.(finding);
      return Promise.all([
        queryClient.invalidateQueries({ queryKey: ['findings'] }),
        queryClient.invalidateQueries({ queryKey: surveyKeys.results(surveyId) }),
        invalidateSurveyOutcomeRead(queryClient, surveyId),
      ]);
    },
    onSettled: async (finding, error, variables) => {
      if (!variables.body.only_if_open) return;
      const { isSessionCurrent } = variables;
      if (isSessionCurrent && !isSessionCurrent()) return;
      if (finding) variables.onCreated?.(finding);
      const results = { queryKey: surveyKeys.results(surveyId), exact: true };
      const outcome = { queryKey: surveyKeys.outcomeRead(surveyId), exact: true };
      // Replace reads that may have seen the response before this command settled.
      void queryClient.cancelQueries(results);
      void queryClient.cancelQueries(outcome);
      await Promise.all([
        queryClient.invalidateQueries({ ...results, refetchType: 'all' }),
        invalidateSurveyOutcomeRead(queryClient, surveyId, 'all'),
        queryClient.invalidateQueries({ queryKey: ['findings'] }),
        invalidateRecovery(queryClient),
      ]);
      if (isSessionCurrent && !isSessionCurrent()) return;
      invalidateNavCounts(queryClient);
      if (error) variables.onFailure?.(error);
    },
  });
  return {
    ...mutation,
    isResponsePending: () => mutationKey !== undefined &&
      queryClient.isMutating({ mutationKey, exact: true }) > 0,
  };
}

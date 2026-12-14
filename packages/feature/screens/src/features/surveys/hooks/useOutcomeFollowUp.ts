import { apiPath } from '../../../lib/api/path';
import { apiClient, apiRequest } from '../../../lib/api/client';
import { ApiError, isPermissionDenied } from '../../../lib/api/types';
import { invalidateRecovery } from '../../../lib/query/recovery';
import {
  type OutcomeFollowUpMarkedResult,
  type OutcomeFollowUpReadDto,
  type OutcomeFollowUpReopenedResult,
  type SurveyResultDto,
  outcomeFollowUpMarkedResultSchema,
  outcomeFollowUpReadDtoSchema,
  outcomeFollowUpReopenedResultSchema,
  surveyResultDtoSchema,
} from '@ap/feature-shared';
import { type QueryClient, type UseQueryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useState } from 'react';
import { surveyKeys } from './useSurveys';
import {
  type SurveyRead,
  type SurveyReadDenial,
  type SurveyReadQuery,
  hasCurrentSurveyReadDenial,
  hasCurrentSurveyReadDisagreement,
  nextSurveyReadOrder,
  projectSurveyReadDenial,
  publishSurveyReadDisagreement,
  quarantinedSurveyStaleTime,
  recordSurveyReadDenialError,
  unwrapSurveyRead,
} from '../policy/resultsReadDenial';

export type PersonalAccessDecision = 'holder' | 'non-holder' | 'unknown';

export type OutcomeSurveyReadPayload =
  | { kind: 'agreed'; access: 'holder' | 'non-holder'; results: SurveyResultDto; followUp: OutcomeFollowUpReadDto }
  | { kind: 'disagreed'; results: SurveyResultDto; resultsAccess: 'holder' | 'non-holder'; followUp: OutcomeFollowUpReadDto }
  | { kind: 'unknown-access'; results: SurveyResultDto; followUp: OutcomeFollowUpReadDto }
  | { kind: 'follow-up-error'; results: SurveyResultDto; followUpError: unknown };

export type OutcomeReadProjection =
  | { kind: 'permission-denied' }
  | { kind: 'not-found' }
  | { kind: 'loading' }
  | { kind: 'error'; error: unknown }
  | { kind: 'follow-up-error'; results: SurveyResultDto }
  | { kind: 'unconfirmed'; reason: 'disagreed' | 'unknown-access'; results: SurveyResultDto | null }
  | { kind: 'agreed'; access: 'holder' | 'non-holder'; results: SurveyResultDto; followUp: OutcomeFollowUpReadDto };

export function getResultsPersonalAccess(results: SurveyResultDto): PersonalAccessDecision {
  if (results.personal_response_access === 'allowed') return 'holder';
  if (results.personal_response_access === 'requestable' || results.personal_response_access === 'blocked') {
    return 'non-holder';
  }
  return 'unknown';
}

export function projectAggregateOnlyResults(
  results: SurveyResultDto,
  options?: { preserveEligibleNonHolderTaskActions?: boolean },
): SurveyResultDto {
  const keepNonHolderTasks =
    options?.preserveEligibleNonHolderTaskActions === true && getResultsPersonalAccess(results) === 'non-holder';
  return {
    ...results,
    personal_response_access: undefined,
    questions: results.questions.map((question) =>
      question.visibility === 'visible' && question.kind === 'text'
        ? { ...question, excerpts: [], excerpts_suppressed: true }
        : question,
    ),
    next_actions: keepNonHolderTasks
      ? results.next_actions.filter((action) => action.id === 'request_task' && action.availability === 'allowed')
      : [],
  };
}

export function classifyOutcomeRead(
  read: SurveyReadQuery<OutcomeSurveyReadPayload> & { isFetching?: boolean },
  denial: SurveyReadDenial | null,
): OutcomeReadProjection {
  const blockedByDenial = hasCurrentSurveyReadDenial(denial, read.readStartedAt);
  const blockedByDisagreement = hasCurrentSurveyReadDisagreement(denial, read.readStartedAt);
  const observedDenial = projectSurveyReadDenial(read.error, read.errorUpdatedAt ?? 0);
  if ((blockedByDenial && denial?.blocked === true) || isPermissionDenied(read.error)) {
    return { kind: 'permission-denied' };
  }
  if (
    (blockedByDenial && denial?.blocked !== true) ||
    (read.error instanceof ApiError && read.error.status === 404) ||
    observedDenial !== undefined
  ) {
    return { kind: 'not-found' };
  }
  if (blockedByDisagreement) {
    return read.isFetching ? { kind: 'loading' } : { kind: 'unconfirmed', reason: 'disagreed', results: null };
  }
  if (read.isLoading) return { kind: 'loading' };
  if (read.isError || !read.data) return { kind: 'error', error: read.error };
  switch (read.data.kind) {
    case 'agreed':
      return read.data;
    case 'follow-up-error':
      return { kind: 'follow-up-error', results: projectAggregateOnlyResults(read.data.results) };
    case 'disagreed':
      return {
        kind: 'unconfirmed',
        reason: 'disagreed',
        results:
          read.data.resultsAccess === 'non-holder'
            ? projectAggregateOnlyResults(read.data.results, { preserveEligibleNonHolderTaskActions: true })
            : null,
      };
    case 'unknown-access':
      return { kind: 'unconfirmed', reason: 'unknown-access', results: null };
  }
}

export function useScopedSurveyDraft<T>(scope: {
  surveyId: string;
  actorId: string | undefined;
  epoch: number;
  discard: boolean;
}) {
  type Entry = { surveyId: string; actorId: string | undefined; epoch: number; value: T };
  const [entry, setEntry] = useState<Entry | null>(null);
  const valid =
    entry !== null &&
    !scope.discard &&
    entry.surveyId === scope.surveyId &&
    entry.actorId === scope.actorId &&
    entry.epoch === scope.epoch;

  useEffect(() => {
    if (entry !== null && !valid) setEntry(null);
  }, [entry, valid]);

  const setDraft = useCallback(
    (value: T | null) => {
      setEntry(
        value === null
          ? null
          : { surveyId: scope.surveyId, actorId: scope.actorId, epoch: scope.epoch, value },
      );
    },
    [scope.actorId, scope.epoch, scope.surveyId],
  );
  return [valid ? entry.value : null, setDraft] as const;
}

function throwIfAborted(signal: AbortSignal): void {
  if (!signal.aborted) return;
  throw signal.reason instanceof Error ? signal.reason : new DOMException('Aborted', 'AbortError');
}

async function fetchOutcomeAttempt(
  queryClient: QueryClient,
  surveyId: string,
  signal: AbortSignal,
): Promise<SurveyRead<OutcomeSurveyReadPayload>> {
  const readStartedAt = nextSurveyReadOrder();
  const trackError = (error: unknown): never => {
    if (!signal.aborted) recordSurveyReadDenialError(queryClient, surveyId, error);
    throw error;
  };
  const [resultsSettled, followUpSettled] = await Promise.allSettled([
    apiClient<unknown>('GET', apiPath`/surveys/${surveyId}/results`, { signal })
      .then((res) => surveyResultDtoSchema.parse(res.data))
      .catch(trackError),
    apiRequest('GET', apiPath`/surveys/${surveyId}/outcome-follow-up`, outcomeFollowUpReadDtoSchema, { signal })
      .then((res) => res.data)
      .catch(trackError),
  ]);
  throwIfAborted(signal);

  const rDenial = resultsSettled.status === 'rejected' ? projectSurveyReadDenial(resultsSettled.reason, 0) : undefined;
  const fDenial = followUpSettled.status === 'rejected' ? projectSurveyReadDenial(followUpSettled.reason, 0) : undefined;
  if (rDenial?.blocked && resultsSettled.status === 'rejected') throw resultsSettled.reason;
  if (fDenial?.blocked && followUpSettled.status === 'rejected') throw followUpSettled.reason;
  if (rDenial && resultsSettled.status === 'rejected') throw resultsSettled.reason;
  if (fDenial && followUpSettled.status === 'rejected') throw followUpSettled.reason;

  if (resultsSettled.status === 'rejected') throw resultsSettled.reason;
  if (followUpSettled.status === 'rejected') {
    return { readStartedAt, data: { kind: 'follow-up-error', results: resultsSettled.value, followUpError: followUpSettled.reason } };
  }

  const results = resultsSettled.value;
  const followUp = followUpSettled.value;
  const resultsAccess = getResultsPersonalAccess(results);
  if (resultsAccess === 'unknown') return { readStartedAt, data: { kind: 'unknown-access', results, followUp } };
  const followUpAccess = followUp.personal_access ? 'holder' : 'non-holder';
  if (resultsAccess === followUpAccess) {
    return { readStartedAt, data: { kind: 'agreed', access: followUpAccess, results, followUp } };
  }
  return { readStartedAt, data: { kind: 'disagreed', results, resultsAccess, followUp } };
}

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
    queryClient.invalidateQueries({ queryKey: surveyKeys.outcomeRead(surveyId) }),
  ]);
}

export function useSurveyOutcomeRead(surveyId: string, enabled = true) {
  const queryClient = useQueryClient();
  const options: UseQueryOptions<SurveyRead<OutcomeSurveyReadPayload>, Error> = {
    queryKey: surveyKeys.outcomeRead(surveyId),
    enabled: Boolean(surveyId) && enabled,
    retry: false,
  };
  const { staleTime } = queryClient.defaultQueryOptions(options);
  return unwrapSurveyRead(
    useQuery({
      ...options,
      staleTime: quarantinedSurveyStaleTime(queryClient, surveyId, staleTime),
      queryFn: async ({ signal }) => {
        const first = await fetchOutcomeAttempt(queryClient, surveyId, signal);
        if (first.data.kind !== 'disagreed') return first;
        publishSurveyReadDisagreement(queryClient, surveyId);
        throwIfAborted(signal);
        return fetchOutcomeAttempt(queryClient, surveyId, signal);
      },
    }),
  );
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

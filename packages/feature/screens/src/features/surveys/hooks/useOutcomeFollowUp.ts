import { apiPath } from '../../../lib/api/path';
import { apiClient, apiRequest } from '../../../lib/api/client';
import type { ApiError } from '../../../lib/api/types';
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
import { useCallback, useLayoutEffect, useState } from 'react';
import { surveyKeys } from './useSurveys';
import { type SurveyDraftWrite, useSurveyDraftWrite } from './useSurveyDraftWrite';
import {
  type SurveyRead,
  type SurveyReadDenial,
  type SurveyReadQuery,
  classifySurveyReadDenial,
  hasCurrentSurveyReadDenial,
  hasNewerSurveyPersonalLoss,
  hasCurrentSurveyReadDisagreement,
  nextSurveyReadOrder,
  projectSurveyReadDenial,
  publishSurveyReadDisagreement,
  publishSurveyPersonalLoss,
  quarantinedSurveyStaleTime,
  recordSurveyReadDenialError,
  surveyResultsReadDenialKeys,
  unwrapSurveyRead,
} from '../policy/resultsReadDenial';

export type PersonalAccessDecision = 'holder' | 'non-holder' | 'unknown';

type AgreedOutcomeRead = {
  kind: 'agreed';
  access: 'holder' | 'non-holder';
  results: SurveyResultDto;
  followUp: OutcomeFollowUpReadDto;
  followUpStartedAt: number;
  followUpStartedOn: number;
};

export type OutcomeSurveyReadPayload =
  | AgreedOutcomeRead
  | { kind: 'disagreed'; results: SurveyResultDto; resultsAccess: 'holder' | 'non-holder' }
  | { kind: 'unknown-access' }
  | { kind: 'follow-up-error'; results: SurveyResultDto };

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
  const denied = classifySurveyReadDenial(read, denial);
  if (denied) return denied;
  if (hasCurrentSurveyReadDisagreement(denial, read.readStartedAt)) {
    return read.isFetching ? { kind: 'loading' } : { kind: 'unconfirmed', reason: 'disagreed', results: null };
  }
  if (read.isLoading) return { kind: 'loading' };
  if (read.isError) return { kind: 'error', error: read.error };
  if (hasNewerSurveyPersonalLoss(denial, read.readStartedAt)) {
    return read.isFetching ? { kind: 'loading' } : { kind: 'unconfirmed', reason: 'disagreed', results: null };
  }
  if (!read.data) return { kind: 'error', error: read.error };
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

  const { pending, start, edit, discard } = useSurveyDraftWrite();
  useLayoutEffect(() => {
    if (entry !== null && !valid) {
      discard();
      setEntry(null);
    }
  }, [discard, entry, valid]);

  const setDraft = useCallback(
    (value: T | null) => {
      if (value === null) discard();
      else edit();
      setEntry(
        value === null
          ? null
          : { surveyId: scope.surveyId, actorId: scope.actorId, epoch: scope.epoch, value },
      );
    },
    [discard, edit, scope.actorId, scope.epoch, scope.surveyId],
  );
  const startWrite = useCallback<SurveyDraftWrite['start']>((responseId, operation, body) => {
    const write = start(responseId, operation, body);
    if (!write) return;
    return {
      key: write.key,
      finish: (outcome) => {
        const current = write.finish(outcome);
        if (current && outcome === 'success') setEntry(null);
        return current;
      },
    };
  }, [start]);
  return [valid ? entry.value : null, setDraft, { pending, start: startWrite }] as const;
}

function throwIfAborted(signal: AbortSignal): void {
  if (!signal.aborted) return;
  throw signal.reason instanceof Error ? signal.reason : new DOMException('Aborted', 'AbortError');
}

const FOLLOW_UP_ENTRY_MAX_AGE_MS = 60_000;

function readResults(surveyId: string, signal: AbortSignal) {
  return apiClient<unknown>('GET', apiPath`/surveys/${surveyId}/results`, { signal })
    .then((res) => surveyResultDtoSchema.parse(res.data));
}

function reusableOutcomeRead(queryClient: QueryClient, surveyId: string): AgreedOutcomeRead | undefined {
  const state = queryClient.getQueryState<SurveyRead<OutcomeSurveyReadPayload>>(surveyKeys.outcomeRead(surveyId));
  const held = state?.data?.data;
  if (state?.status !== 'success' || state.isInvalidated || held?.kind !== 'agreed') return;
  const denial = queryClient.getQueryData<SurveyReadDenial>(surveyResultsReadDenialKeys.bySurvey(surveyId));
  if (
    hasCurrentSurveyReadDenial(denial, held.followUpStartedAt) ||
    hasCurrentSurveyReadDisagreement(denial, held.followUpStartedAt) ||
    hasNewerSurveyPersonalLoss(denial, held.followUpStartedAt)
  ) return;
  return held;
}

async function fetchOutcomeAttempt(
  queryClient: QueryClient,
  surveyId: string,
  signal: AbortSignal,
  trackError: (error: unknown) => never,
): Promise<SurveyRead<OutcomeSurveyReadPayload>> {
  const readStartedAt = nextSurveyReadOrder();
  const followUpStartedAt = nextSurveyReadOrder();
  const followUpStartedOn = Date.now();
  // Use the pair's start order so this loss only withholds older reads.
  const observePersonalAccess = (access: PersonalAccessDecision) => {
    throwIfAborted(signal);
    if (access === 'non-holder') publishSurveyPersonalLoss(queryClient, surveyId, readStartedAt);
  };
  const [resultsSettled, followUpSettled] = await Promise.allSettled([
    readResults(surveyId, signal).then((results) => {
      observePersonalAccess(getResultsPersonalAccess(results));
      return results;
    }).catch(trackError),
    apiRequest('GET', apiPath`/surveys/${surveyId}/outcome-follow-up`, outcomeFollowUpReadDtoSchema, { signal })
      .then(({ data }) => {
        observePersonalAccess(data.personal_access ? 'holder' : 'non-holder');
        return data;
      })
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
    return { readStartedAt, data: { kind: 'follow-up-error', results: resultsSettled.value } };
  }

  const results = resultsSettled.value;
  const followUp = followUpSettled.value;
  const resultsAccess = getResultsPersonalAccess(results);
  if (resultsAccess === 'unknown') return { readStartedAt, data: { kind: 'unknown-access' } };
  const followUpAccess = followUp.personal_access ? 'holder' : 'non-holder';
  if (resultsAccess === followUpAccess) {
    return {
      readStartedAt,
      data: { kind: 'agreed', access: followUpAccess, results, followUp, followUpStartedAt, followUpStartedOn },
    };
  }
  return { readStartedAt, data: { kind: 'disagreed', results, resultsAccess } };
}

async function fetchOutcomeRead(queryClient: QueryClient, surveyId: string, signal: AbortSignal) {
  // A StrictMode subscription can be abandoned before its transport starts.
  await Promise.resolve();
  throwIfAborted(signal);

  const trackError = (error: unknown): never => {
    if (!signal.aborted) recordSurveyReadDenialError(queryClient, surveyId, error);
    throw error;
  };
  const held = reusableOutcomeRead(queryClient, surveyId);
  if (held) {
    const results = await readResults(surveyId, signal).catch(trackError);
    throwIfAborted(signal);
    if (getResultsPersonalAccess(results) === held.access) {
      // The older endpoint still governs whether the combined payload may be shown.
      return { readStartedAt: held.followUpStartedAt, data: { ...held, results } };
    }
    publishSurveyReadDisagreement(queryClient, surveyId);
  }

  const first = await fetchOutcomeAttempt(queryClient, surveyId, signal, trackError);
  if (first.data.kind !== 'disagreed') return first;
  publishSurveyReadDisagreement(queryClient, surveyId);
  throwIfAborted(signal);
  return fetchOutcomeAttempt(queryClient, surveyId, signal, trackError);
}

interface OutcomeFollowUpDecisionVariables {
  responseId: string;
  reason: string;
  idempotencyKey: string;
}

export function invalidateSurveyOutcomeRead(queryClient: QueryClient, surveyId: string) {
  const filters = { queryKey: surveyKeys.outcomeRead(surveyId), exact: true };
  const state = queryClient.getQueryState(filters.queryKey);
  if (state && state.fetchStatus !== 'idle' && state.data === undefined) {
    // With no cached data, TanStack otherwise joins the pre-write or pre-Retry read.
    void queryClient.cancelQueries(filters);
  }
  return queryClient.invalidateQueries(filters);
}

function invalidateOutcomeFollowUp(
  queryClient: ReturnType<typeof useQueryClient>,
  surveyId: string,
) {
  return Promise.all([
    invalidateRecovery(queryClient),
    invalidateSurveyOutcomeRead(queryClient, surveyId),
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
  useLayoutEffect(() => {
    if (!enabled || !surveyId) return;
    const held = reusableOutcomeRead(queryClient, surveyId);
    if (!held || Date.now() - held.followUpStartedOn <= FOLLOW_UP_ENTRY_MAX_AGE_MS) return;
    // Mark the cached pair before the new observer subscribes. If another
    // observer has started a Results check, replace it with the required pair.
    void queryClient.invalidateQueries({
      queryKey: surveyKeys.outcomeRead(surveyId),
      exact: true,
      refetchType: queryClient.getQueryState(surveyKeys.outcomeRead(surveyId))?.fetchStatus === 'idle'
        ? 'none'
        : 'active',
    });
  }, [enabled, queryClient, surveyId]);
  const read = unwrapSurveyRead(useQuery({
    ...options,
    staleTime: quarantinedSurveyStaleTime(queryClient, surveyId, staleTime, { includePersonalLoss: true }),
    queryFn: ({ signal }) => fetchOutcomeRead(queryClient, surveyId, signal),
  }));
  return {
    ...read,
    retry: () => {
      const state = queryClient.getQueryState(options.queryKey);
      if (state?.isInvalidated && state.fetchStatus !== 'idle') return;
      void invalidateSurveyOutcomeRead(queryClient, surveyId);
    },
  };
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
    onSuccess: () => { void invalidateOutcomeFollowUp(queryClient, surveyId); },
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
    onSuccess: () => { void invalidateOutcomeFollowUp(queryClient, surveyId); },
  });
}

export function invalidateOutcomeFollowUpAfterConflict(
  queryClient: ReturnType<typeof useQueryClient>,
  surveyId: string,
) {
  return invalidateOutcomeFollowUp(queryClient, surveyId);
}

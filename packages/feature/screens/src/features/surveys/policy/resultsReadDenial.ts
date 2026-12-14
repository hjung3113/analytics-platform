import { ApiError, isPermissionDenied } from '../../../lib/api/types';
import type { OutcomeFollowUpReadDto, SurveyResultDto } from '@ap/feature-shared';
import {
  matchQuery,
  useQuery,
  useQueryClient,
  type QueryClient,
  type QueryFunctionContext,
  type UseQueryOptions,
  type UseQueryResult,
} from '@tanstack/react-query';
import { useCallback, useEffect, useSyncExternalStore } from 'react';

// Order starts and denials even when TanStack records them in the same millisecond.
let readOrder = 0;
const denialOrder = new WeakMap<ApiError, number>();

export interface SurveyRead<T> {
  data: T;
  readStartedAt: number;
}

async function trackSurveyRead<T>(read: () => Promise<T>): Promise<SurveyRead<T>> {
  const readStartedAt = ++readOrder;
  try {
    return { data: await read(), readStartedAt };
  } catch (error) {
    if (error instanceof ApiError) denialOrder.set(error, ++readOrder);
    throw error;
  }
}

export function useTrackedSurveyRead<T, TSelected = SurveyRead<T>>(surveyId: string, {
  queryFn,
  ...options
}: Omit<UseQueryOptions<SurveyRead<T>, Error, TSelected>, 'queryFn'> & {
  queryFn: (context: QueryFunctionContext) => Promise<T>;
}) {
  const queryClient = useQueryClient();
  const { staleTime } = queryClient.defaultQueryOptions(options);
  return useQuery({
    ...options,
    // Let enabled observers recheck quarantined data on mount or when their gate opens.
    staleTime: (query) => {
      const denial = queryClient.getQueryData<SurveyReadDenial>(
        surveyResultsReadDenialKeys.bySurvey(surveyId),
      );
      if (hasCurrentSurveyReadDenial(denial, query.state.data?.readStartedAt)) return 0;
      return typeof staleTime === 'function' ? staleTime(query) : (staleTime ?? 0);
    },
    queryFn: (context) => trackSurveyRead(() => queryFn(context)),
  });
}

export function unwrapSurveyRead<T>(query: UseQueryResult<SurveyRead<T>>) {
  // Keep the start with its own cached success through refetches and cancellations.
  if (query.isSuccess || query.isRefetchError) {
    return { ...query, data: query.data.data, readStartedAt: query.data.readStartedAt };
  }
  return { ...query, data: undefined, readStartedAt: undefined };
}

type SurveyWideDenial = { at: number; blocked: boolean };
type SurveyReadDenial = (SurveyWideDenial | { at?: never; blocked?: never }) & {
  personalAt?: number;
};

export function hasCurrentSurveyReadDenial(
  denial: SurveyReadDenial | null | undefined,
  readStartedAt: number | undefined,
): boolean {
  return denial?.at !== undefined && (readStartedAt === undefined || readStartedAt <= denial.at);
}

function predatesPersonalDenial(
  denial: SurveyReadDenial | null | undefined,
  readStartedAt: number | undefined,
): boolean {
  return denial?.personalAt !== undefined &&
    (readStartedAt === undefined || readStartedAt < denial.personalAt);
}

/** Per-Survey marker keys; the marker carries no response data. */
export const surveyResultsReadDenialKeys = {
  prefix: ['surveys', 'results-read-denial'] as const,
  bySurvey: (surveyId: string) => ['surveys', 'results-read-denial', surveyId] as const,
};

export function registerSurveyQueryDefaults(queryClient: QueryClient): void {
  queryClient.setQueryDefaults(surveyResultsReadDenialKeys.prefix, {
    gcTime: Number.POSITIVE_INFINITY,
  });
}

export function useSurveyReadDenial(
  id: string,
  results?: SurveyReadQuery<SurveyResultDto>,
  followUp?: SurveyReadQuery<OutcomeFollowUpReadDto>,
  { includeResultsErrors = true } = {},
) {
  const queryClient = useQueryClient();
  const key = surveyResultsReadDenialKeys.bySurvey(id);
  const subscribe = useCallback((onChange: () => void) => {
    const queryKey = surveyResultsReadDenialKeys.bySurvey(id);
    // Subscribing directly keeps empty markers out of the sticky cache.
    return queryClient.getQueryCache().subscribe((event) => {
      if (
        (event.type === 'updated' || event.type === 'removed') &&
        matchQuery({ queryKey, exact: true }, event.query)
      ) onChange();
    });
  }, [id, queryClient]);
  const readDenial = () => queryClient.getQueryData<SurveyReadDenial>(key) ?? null;
  const stored = useSyncExternalStore(subscribe, readDenial, readDenial);
  // Project synchronously for the first denial frame. Persist only after render.
  const observed = [includeResultsErrors ? results : undefined, followUp].flatMap((read) => {
    const denial = projectSurveyReadDenial(read?.error, read?.errorUpdatedAt ?? 0);
    return denial ? [denial] : [];
  });
  const personalAccess = results?.data?.personal_response_access;
  const personalAt = Math.max(
    personalAccess === 'requestable' || personalAccess === 'blocked' ? results?.readStartedAt ?? 0 : 0,
    followUp?.data?.personal_access === false ? followUp.readStartedAt ?? 0 : 0,
  );
  useEffect(() => {
    const latest = readDenial();
    const merged = mergeSurveyReadDenials(latest, observed, personalAt);
    if (merged !== latest) queryClient.setQueryData(key, merged);
  });
  return mergeSurveyReadDenials(stored, observed, personalAt);
}

/** Only authoritative denials enter the sticky barrier; ordinary errors do not. */
export function projectSurveyReadDenial(
  error: unknown,
  errorUpdatedAt: number,
): SurveyWideDenial | undefined {
  // The query timestamp is a fallback for observers without transport provenance.
  if (isPermissionDenied(error)) {
    return { at: denialOrder.get(error) ?? errorUpdatedAt, blocked: true };
  }
  if (error instanceof ApiError && error.status === 404 && error.code === 'not_found.record') {
    return { at: denialOrder.get(error) ?? errorUpdatedAt, blocked: false };
  }
  return undefined;
}

/** Keeps denial order monotonic and preserves stronger 403 copy over a later 404. */
function mergeSurveyReadDenials(
  stored: SurveyReadDenial | null,
  observed: SurveyWideDenial[],
  personalAt: number,
): SurveyReadDenial | null {
  let denial = stored;
  for (const next of observed) {
    if (denial?.at === undefined || next.at > denial.at || (next.blocked && !denial.blocked)) {
      denial = {
        ...denial,
        at: Math.max(denial?.at ?? next.at, next.at),
        blocked: (denial?.blocked ?? false) || next.blocked,
      };
    }
  }
  if (personalAt > (denial?.personalAt ?? 0)) return { ...denial, personalAt };
  return denial;
}

export function projectSurveyFollowUp(
  read: SurveyReadQuery<OutcomeFollowUpReadDto>,
  denial: SurveyReadDenial | null,
): OutcomeFollowUpReadDto | undefined {
  const data = read.data;
  if (data?.personal_access && predatesPersonalDenial(denial, read.readStartedAt)) {
    return { ...data, personal_access: false, items: null };
  }
  return data;
}

function projectResultPersonalAccess(
  data: SurveyResultDto,
  readStartedAt: number | undefined,
  denial: SurveyReadDenial | null,
  followUp: OutcomeFollowUpReadDto | null,
): SurveyResultDto {
  if (!denial?.personalAt ||
      data.personal_response_access === 'blocked' ||
      data.personal_response_access === 'requestable' ||
      (data.personal_response_access === 'allowed' && !predatesPersonalDenial(denial, readStartedAt))) {
    return data;
  }

  const { personal_response_access: _access, anonymity_threshold: threshold, ...result } = data;
  const cohortMeetsThreshold = followUp?.classifiable === true ||
    (data.response_count ?? 0) >= threshold ||
    data.questions.some((question) => question.visibility === 'visible' && question.answer_count >= threshold);
  const isSmallCount = (count: number) => count > 0 && count < threshold;
  return {
    ...result,
    anonymity_threshold: threshold,
    questions: data.questions.map((question) => {
      if (question.visibility === 'suppressed') return question;
      const counts = question.kind === 'text'
        ? [question.answer_count]
        : question.kind === 'rating'
          ? Object.values(question.distribution)
          : question.option_buckets.map(({ count }) => count);
      if (data.identity_protected &&
          ((!cohortMeetsThreshold && data.response_state !== 'none') || counts.some(isSmallCount))) {
        return {
          question_id: question.question_id,
          visibility: 'suppressed',
          response_count: null,
          suppression: { code: 'anonymity_threshold' },
        };
      }
      if (question.kind !== 'text') return question;
      if (!cohortMeetsThreshold || isSmallCount(question.answer_count)) {
        return { ...question, excerpts: [], excerpts_suppressed: true };
      }
      return { ...question, excerpts: question.excerpts.map(({ id, text }) => ({ id, text })) };
    }),
  };
}

export interface SurveyReadQuery<T> {
  data: T | undefined;
  readStartedAt: number | undefined;
  error: unknown;
  errorUpdatedAt: number;
  isError: boolean;
  isLoading: boolean;
  isSuccess: boolean;
}

type RetryableRead = Pick<SurveyReadQuery<unknown>, 'data' | 'isError' | 'readStartedAt'> &
  Pick<UseQueryResult, 'refetch'>;

export function retrySurveyReads(denial: SurveyReadDenial | null, ...reads: (RetryableRead | undefined)[]) {
  for (const read of reads) {
    if (read && (!read.data || read.isError || hasCurrentSurveyReadDenial(denial, read.readStartedAt))) {
      void read.refetch({ cancelRefetch: false });
    }
  }
}

export type SurveyResultsReadContent<T> =
  | { kind: 'permission-denied' }
  | { kind: 'not-found' }
  | { kind: 'loading' }
  | { kind: 'error'; error: unknown }
  | { kind: 'ready'; results: T };

/** Hides retained results until both newer required reads recover after a denial. */
export function projectSurveyResultsRead({
  surveyType,
  denial,
  results,
  followUpRead,
}: {
  surveyType: string | undefined;
  denial: SurveyReadDenial | null;
  results: SurveyReadQuery<SurveyResultDto>;
  followUpRead: SurveyReadQuery<OutcomeFollowUpReadDto>;
}): { content: SurveyResultsReadContent<SurveyResultDto>; followUp: OutcomeFollowUpReadDto | null } {
  const activeDenial =
    hasCurrentSurveyReadDenial(denial, results.readStartedAt) ||
    (surveyType === 'outcome' && hasCurrentSurveyReadDenial(denial, followUpRead.readStartedAt))
      ? denial
      : null;
  const observedFollowUpDenial = projectSurveyReadDenial(
    followUpRead.error,
    followUpRead.errorUpdatedAt ?? 0,
  );
  const followUpReadDenied = surveyType === 'outcome' && observedFollowUpDenial !== undefined;
  const followUpReadNotFound =
    followUpReadDenied &&
    followUpRead.error instanceof ApiError &&
    followUpRead.error.status === 404;
  const resultsPermissionDenied =
    activeDenial?.blocked === true ||
    isPermissionDenied(results.error) ||
    (followUpReadDenied && isPermissionDenied(followUpRead.error));
  const resultsNotFound =
    (activeDenial !== null && !activeDenial.blocked) ||
    (results.error instanceof ApiError && results.error.status === 404) ||
    followUpReadNotFound;
  const resultsReadUnavailable = resultsPermissionDenied || resultsNotFound;
  const followUp =
    surveyType === 'outcome' && followUpRead.isSuccess && !resultsReadUnavailable
      ? (projectSurveyFollowUp(followUpRead, denial) ?? null)
      : null;

  if (resultsPermissionDenied) return { content: { kind: 'permission-denied' }, followUp };
  if (resultsNotFound) return { content: { kind: 'not-found' }, followUp };
  if (results.isLoading) return { content: { kind: 'loading' }, followUp };
  if (results.isError || !results.data) {
    return { content: { kind: 'error', error: results.error }, followUp };
  }
  const projectedResults = projectResultPersonalAccess(results.data, results.readStartedAt, denial, followUp);
  return { content: { kind: 'ready', results: projectedResults }, followUp };
}

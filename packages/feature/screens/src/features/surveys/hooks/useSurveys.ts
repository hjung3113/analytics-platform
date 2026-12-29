import { apiPath, segment, withRequestedId } from '../../../lib/api/path';
import { apiClient, apiRequest, captureApiSession } from '../../../lib/api/client';
import { mintIdempotencyKey } from '../../../lib/api/idempotency';
import { type ApiError, ApiParseError } from '../../../lib/api/types';
import { invalidateNavCounts } from '../../../lib/query/navCounts';
import { withdrawOnRefusal } from '../../../lib/query/refused-read';
import type { ListSurveysQuery, SurveyRespondentFormDto } from '@ap/feature-shared';
import {
  type AnswerableSurveysResponse,
  type MySurveyResponsesResponse,
  type SurveyDetailDto,
  type SurveyResponseSubmission,
  type SurveyResultDto,
  answerableSurveysResponseSchema,
  listSurveysResponseSchema,
  mySurveyResponsesResponseSchema,
  surveyCopySourceResponseSchema,
  surveyCopySourcesResponseSchema,
  surveyDetailDtoSchema,
  surveyDtoSchema,
  surveyRespondentFormDtoSchema,
  surveyResponseSubmittedDtoSchema,
  surveyResultDtoSchema,
  surveyTemplatesResponseSchema,
} from '@ap/feature-shared';
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { useCallback, useRef } from 'react';
import {
  type SurveyRead,
  hasCurrentSurveyReadDenial,
  surveyResultsReadDenialKeys,
  unwrapSurveyRead,
  useSurveyReadDenial,
  useTrackedSurveyRead,
} from '../policy/resultsReadDenial';
import type { PendingDraftWrite, SendDraftWrite } from '../components/builder/lib/saveSurveyDraft';
import type { CreateSurveyInput, Survey } from '../types';

export const surveyKeys = {
  list: ['surveys'] as const,
  listScoped: (managedSystemId: string) => ['surveys', { managedSystemId }] as const,
  detail: (id: string) => ['surveys', id] as const,
  results: (id: string) => ['surveys', id, 'results'] as const,
  answerable: ['surveys', 'participation', 'answerable'] as const,
  myResponses: ['surveys', 'participation', 'history'] as const,
  respondentForm: (id: string) => ['surveys', 'participation', id, 'form'] as const,
  resultsReadDenialPrefix: surveyResultsReadDenialKeys.prefix,
  resultsReadDenial: surveyResultsReadDenialKeys.bySurvey,
  outcomeRead: (id: string) => ['surveys', id, 'outcome-read'] as const,
  save: (id: string) => ['surveys', id, 'save'] as const,
};

async function fetchAnswerableSurveys(
  cursor: string | undefined,
  signal: AbortSignal,
): Promise<AnswerableSurveysResponse> {
  return (
    await apiRequest(
      'GET',
      '/me/answerable-surveys' + (cursor ? '?' + new URLSearchParams({ cursor }) : ''),
      answerableSurveysResponseSchema,
      { signal },
    )
  ).data;
}

export function useAnswerableSurveys() {
  return useInfiniteQuery({
    queryKey: surveyKeys.answerable,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => fetchAnswerableSurveys(pageParam, signal),
    getNextPageParam: (lastPage) => (lastPage.page.has_more ? lastPage.page.cursor : undefined),
    retry: false,
  });
}

// The home reads the first page only. A separate key under `surveyKeys.answerable` keeps it off the surveys page's
// infinite cache (a refetch there walks every cached page) while the existing prefix invalidations still reach it.
export function useAnswerableSurveysFirstPage() {
  return useQuery({
    queryKey: [...surveyKeys.answerable, 'first-page'] as const,
    queryFn: ({ signal }) => fetchAnswerableSurveys(undefined, signal),
    retry: false,
  });
}

export function useMySurveyResponses() {
  return useInfiniteQuery({
    queryKey: surveyKeys.myResponses,
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }): Promise<MySurveyResponsesResponse> =>
      (
        await apiRequest(
          'GET',
          '/me/survey-responses' + (pageParam ? '?' + new URLSearchParams({ cursor: pageParam }) : ''),
          mySurveyResponsesResponseSchema,
          { signal },
        )
      ).data,
    getNextPageParam: (lastPage) => (lastPage.page.has_more ? lastPage.page.cursor : undefined),
    retry: false,
  });
}

export function useSurveyRespondentForm(surveyId: string) {
  return useQuery({
    queryKey: surveyKeys.respondentForm(surveyId),
    queryFn: async ({ signal }) =>
      (
        await apiRequest('GET', apiPath`/surveys/${surveyId}/form`, surveyRespondentFormDtoSchema, {
          signal,
        })
      ).data,
    enabled: Boolean(surveyId),
    retry: false,
    behavior: withdrawOnRefusal<SurveyRespondentFormDto>(),
  });
}

export function useSubmitSurveyResponse(surveyId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({
      body,
      idempotencyKey,
    }: {
      body: SurveyResponseSubmission;
      idempotencyKey: string;
    }) =>
      (
        await apiRequest(
          'POST',
          apiPath`/surveys/${surveyId}/responses`,
          surveyResponseSubmittedDtoSchema,
          {
            body,
            idempotencyKey,
          },
        )
      ).data,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: surveyKeys.answerable });
      void queryClient.invalidateQueries({ queryKey: surveyKeys.myResponses });
    },
  });
}

// Optional managed_system_id filter mirrors the backend GET /surveys query
// param (uuid | 'all' on the wire; 'all' resolves to no filter = the caller's
// effective scope union). The scoped key extends surveyKeys.list, so the
// existing `['surveys']` invalidations still cover it.
export function useSurveys(
  managedSystemId?: string,
  filters: Omit<ListSurveysQuery, 'managed_system_id'> = {},
) {
  const query = new URLSearchParams();
  if (managedSystemId) query.set('managed_system_id', managedSystemId);
  if (filters.analytics_area_id !== undefined)
    query.set('analytics_area_id', filters.analytics_area_id);
  if (filters.status !== undefined) query.set('status', filters.status);
  if (filters.follow_up !== undefined) query.set('follow_up', filters.follow_up);
  const baseKey = managedSystemId ? surveyKeys.listScoped(managedSystemId) : surveyKeys.list;
  const hasFilters =
    filters.analytics_area_id !== undefined ||
    filters.status !== undefined ||
    filters.follow_up !== undefined;
  return useQuery({
    queryKey: hasFilters ? [...baseKey, filters] : baseKey,
    queryFn: async ({ signal }) =>
      (
        await apiRequest(
          'GET',
          query.size > 0 ? '/surveys?' + query.toString() : '/surveys',
          listSurveysResponseSchema,
          { signal },
        )
      ).data,
    // A parse failure is deterministic: retrying it only delays the error.
    retry: (failureCount, error) => !(error instanceof ApiParseError) && failureCount < 1,
  });
}

export function useSurveyResults(id: string, enabled = true) {
  return unwrapSurveyRead(useTrackedSurveyRead(id, {
    queryKey: surveyKeys.results(id),
    queryFn: async ({ signal }): Promise<SurveyResultDto> =>
      surveyResultDtoSchema.parse(
        (await apiClient<unknown>('GET', apiPath`/surveys/${id}/results`, { signal })).data,
      ),
    enabled: Boolean(id) && enabled,
    retry: false,
  }));
}

export function useSurvey(id: string) {
  const denial = useSurveyReadDenial(id);
  const select = useCallback(({ data, readStartedAt }: SurveyRead<SurveyDetailDto>) => {
    if (
      data.result_availability !== undefined &&
      hasCurrentSurveyReadDenial(denial, readStartedAt)
    ) {
      return { ...data, result_availability: undefined };
    }
    return data;
  }, [denial]);
  return useTrackedSurveyRead(id, {
    queryKey: surveyKeys.detail(id),
    queryFn: async ({ signal }) =>
      (await apiRequest<SurveyDetailDto>(
        'GET',
        apiPath`/surveys/${id}`,
        withRequestedId(surveyDetailDtoSchema, id),
        { signal },
      )).data,
    enabled: Boolean(id),
    retry: false,
    behavior: withdrawOnRefusal<SurveyRead<SurveyDetailDto>>(),
    select,
  });
}

export function useCreateSurvey() {
  const queryClient = useQueryClient();
  const key = useRef<string | null>(null);
  const mutation = useMutation<Survey, ApiError, CreateSurveyInput>({
    networkMode: 'always',
    mutationFn: async (body) => {
      key.current ??= mintIdempotencyKey();
      return (
        await apiRequest('POST', '/surveys', surveyDtoSchema, {
          body,
          idempotencyKey: key.current,
        })
      ).data;
    },
    onSuccess: () => {
      key.current = null;
      invalidateNavCounts(queryClient);
      void queryClient.invalidateQueries({ queryKey: surveyKeys.list });
      void queryClient.invalidateQueries({ queryKey: ['entity-links'] });
    },
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: surveyKeys.list });
    },
  });
  const resetMutation = mutation.reset;
  const clearError = useCallback(() => {
    resetMutation();
  }, [resetMutation]);
  const reset = useCallback(() => {
    key.current = null;
    resetMutation();
  }, [resetMutation]);
  return { ...mutation, clearError, reset };
}
type SurveyQuestionResponse = { id: string };

function useSurveyStatusMutation(surveyId: string, target: 'open' | 'close') {
  const queryClient = useQueryClient();
  // eslint-disable-next-line @typescript-eslint/no-invalid-void-type -- react-query's `void` variables type makes mutate() take no argument; `undefined` would force mutate(undefined) at every call site (the former Biome rule allowed void call-site type arguments)
  return useMutation<Survey, ApiError, void, { isSessionCurrent: () => boolean }>({
    networkMode: 'always',
    onMutate: () => ({ isSessionCurrent: captureApiSession() }),
    mutationFn: async () =>
      (await apiClient<Survey>('POST', apiPath`/surveys/${surveyId}/${segment(target)}`)).data,
    onSettled: async (_data, _error, _variables, context) => {
      if (context && !context.isSessionCurrent()) return;
      await queryClient.cancelQueries({ queryKey: surveyKeys.detail(surveyId), exact: true });
      void queryClient.invalidateQueries({ queryKey: surveyKeys.detail(surveyId) });
      void queryClient.invalidateQueries({ queryKey: surveyKeys.list });
    },
  });
}

export const useOpenSurvey = (surveyId: string) => useSurveyStatusMutation(surveyId, 'open');
export const useCloseSurvey = (surveyId: string) => useSurveyStatusMutation(surveyId, 'close');

async function sendSurveyDraftWrite(
  surveyId: string,
  write: PendingDraftWrite,
  idempotencyKey: string,
): Promise<unknown> {
  switch (write.kind) {
    case 'updateSurvey':
      return (
        await apiClient<Survey>('PATCH', apiPath`/surveys/${surveyId}`, {
          body: write.body,
          idempotencyKey,
        })
      ).data;
    case 'create':
      return (
        await apiClient<SurveyQuestionResponse>('POST', apiPath`/surveys/${surveyId}/questions`, {
          body: write.body,
          idempotencyKey,
        })
      ).data;
    case 'update':
      return (
        await apiClient<SurveyQuestionResponse>(
          'PATCH',
          apiPath`/surveys/${surveyId}/questions/${write.question.id}`,
          { body: write.body, idempotencyKey },
        )
      ).data;
    case 'remove':
      return (
        await apiClient<SurveyQuestionResponse>(
          'DELETE',
          apiPath`/surveys/${surveyId}/questions/${write.id}`,
          { idempotencyKey },
        )
      ).data;
    case 'reorder':
      return (
        await apiClient<Survey>('PATCH', apiPath`/surveys/${surveyId}/questions/reorder`, {
          body: { question_ids: write.questionIds },
          idempotencyKey,
        })
      ).data;
  }
}

export function useSaveSurveyDraft(surveyId: string) {
  const queryClient = useQueryClient();
  const inFlightRef = useRef(false);
  const mutation = useMutation<
    Date,
    unknown,
    (sendWrite: SendDraftWrite) => Promise<Date>,
    { isSessionCurrent: () => boolean }
  >({
    mutationKey: surveyKeys.save(surveyId),
    networkMode: 'always',
    onMutate: () => ({ isSessionCurrent: captureApiSession() }),
    mutationFn: (run) =>
      run((write, idempotencyKey) => sendSurveyDraftWrite(surveyId, write, idempotencyKey)),
    onSettled: async (_data, _error, _variables, context) => {
      if (context && !context.isSessionCurrent()) return;
      await queryClient.cancelQueries({ queryKey: surveyKeys.detail(surveyId), exact: true });
      void queryClient.invalidateQueries({ queryKey: surveyKeys.detail(surveyId), exact: true });
      void queryClient.invalidateQueries({ queryKey: ['entity-links'] });
    },
  });

  const save = useCallback(
    async (run: (sendWrite: SendDraftWrite) => Promise<Date>): Promise<Date | null> => {
      if (
        inFlightRef.current ||
        queryClient.isMutating({ mutationKey: surveyKeys.save(surveyId), exact: true }) > 0
      ) {
        return null;
      }
      inFlightRef.current = true;
      try {
        return await mutation.mutateAsync(run);
      } finally {
        inFlightRef.current = false;
      }
    },
    [mutation, queryClient, surveyId],
  );

  return { save, isPending: mutation.isPending };
}

export function useSurveyTemplates(system: string, enabled: boolean) {
  return useQuery({
    queryKey: ['survey-templates', system],
    queryFn: async ({ signal }) =>
      (
        await apiRequest(
          'GET',
          '/surveys/templates?' + new URLSearchParams({ managed_system_id: system }),
          surveyTemplatesResponseSchema,
          { signal },
        )
      ).data,
    enabled: enabled && Boolean(system),
    retry: false,
    gcTime: 0,
    staleTime: 0,
  });
}

export function useSurveyCopySources(system: string, search: string, enabled: boolean) {
  return useInfiniteQuery({
    queryKey: ['survey-copy-sources', system, search],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) => {
      const query = new URLSearchParams({ managed_system_id: system, q: search.trim() });
      if (pageParam) query.set('cursor', pageParam);
      return (
        await apiRequest('GET', '/surveys/copy-sources?' + query, surveyCopySourcesResponseSchema, {
          signal,
        })
      ).data;
    },
    getNextPageParam: (last) => (last.page.has_more ? last.page.cursor : undefined),
    enabled: enabled && Boolean(system),
    retry: false,
    gcTime: 0,
    staleTime: 0,
  });
}

export function useSurveyCopySource(id: string, enabled: boolean) {
  return useQuery({
    queryKey: ['survey-copy-source', id],
    queryFn: async ({ signal }) =>
      (
        await apiRequest('GET', apiPath`/surveys/${id}/copy-source`, surveyCopySourceResponseSchema, {
          signal,
        })
      ).data,
    enabled: enabled && Boolean(id),
    retry: false,
    gcTime: 0,
    staleTime: 0,
  });
}

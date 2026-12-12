import { ApiPathError } from '../../../../lib/api/path';
// useSurveys.test.ts — #398: survey list/detail payloads are validated at the
// network seam through the shared DTO schemas. The valid twins run before the
// malformed cases so the error assertions cannot pass vacuously.

import { ApiParseError } from '../../../../lib/api/types';
import { listSurveysQuerySchema } from '@ap/feature-shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Survey } from '../../types';
import {
  surveyKeys,
  useCreateSurvey,
  useSurvey,
  useSurveyQuestionMutations,
  useSurveyResults,
  useSurveys,
} from '../useSurveys';

const originalFetch = global.fetch;

afterEach(() => {
  global.fetch = originalFetch;
});

type MockFetchArgs = {
  status: number;
  headers?: Record<string, string>;
  jsonBody?: unknown;
};

function mockFetch(response: MockFetchArgs): typeof fetch {
  const headers = new Headers(response.headers);
  return vi.fn(
    async () =>
      ({
        ok: response.status >= 200 && response.status < 300,
        status: response.status,
        headers,
        text: async () =>
          response.jsonBody !== undefined ? JSON.stringify(response.jsonBody) : '',
      }) as Response,
  ) as unknown as typeof fetch;
}

const SURVEY: Survey = {
  id: 'a1b2c3d4-0000-4111-8222-333344445555',
  workspace_id: '9a1b2c3d-0000-4111-8222-333344445555',
  display_id: 'SUR-12',
  type: 'discovery',
  status: 'open',
  title: '온보딩 탐구 설문',
  description: null,
  primary_managed_system_id: '3a1b2c3d-0000-4111-8222-333344445555',
  analytics_area_id: null,
  operator_actor_id: null,
  responses_identity_protected: true,
  created_by: '4a1b2c3d-0000-4111-8222-333344445555',
  opened_at: '2026-07-01T00:00:00.000Z',
  closed_at: null,
  created_at: '2026-06-30T00:00:00.000Z',
  updated_at: '2026-07-02T00:00:00.000Z',
  questions: [
    {
      id: '6f1c2b3a-1111-4222-8333-444455556666',
      survey_id: 'a1b2c3d4-0000-4111-8222-333344445555',
      kind: 'single_choice',
      prompt: '가장 불편한 점은?',
      is_required: true,
      options: [
        { key: 'slow', label: '느림' },
        { key: 'complex', label: '복잡함' },
      ],
      rating_min: null,
      rating_max: null,
      rating_low_label: null,
      rating_high_label: null,
      sort_order: 0,
      branch_depth: 0,
      branch_parent_question_id: null,
      branch_trigger_option_key: null,
    },
  ],
};

function renderHookWithClient<T>(callback: () => T) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return renderHook(callback, {
    wrapper: ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
}

function linkCacheKeys() {
  return [
    ['entity-links', 'source', 'survey', SURVEY.primary_managed_system_id, SURVEY.id],
    ['entity-links', 'target', 'task', SURVEY.primary_managed_system_id, 'task-id'],
  ] as const;
}

function renderHookWithQueryClient<T>(callback: () => T, client: QueryClient) {
  return renderHook(callback, {
    wrapper: ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
}

describe('useSurveys (list)', () => {
  it('resolves a valid array body to the parsed surveys (positive twin)', async () => {
    global.fetch = mockFetch({ status: 200, jsonBody: [SURVEY] });
    const { result } = renderHookWithClient(() => useSurveys());
    await waitFor(() => expect(result.current.data).toEqual([SURVEY]), { timeout: 5000 });
    expect(result.current.isError).toBe(false);
  });

  it('rejects a malformed list body with ApiParseError', async () => {
    global.fetch = mockFetch({ status: 200, jsonBody: [{ ...SURVEY, type: 'bogus' }] });
    const { result } = renderHookWithClient(() => useSurveys());

    await waitFor(() => expect(result.current.isError).toBe(true), { timeout: 5000 });
    expect(result.current.data).toBeUndefined();
    expect(result.current.error).toBeInstanceOf(ApiParseError);
  });
});

describe('useSurvey (detail)', () => {
  it('resolves a valid detail body including questions (positive twin)', async () => {
    global.fetch = mockFetch({ status: 200, jsonBody: SURVEY });
    const { result } = renderHookWithClient(() => useSurvey(SURVEY.id));
    await waitFor(() => expect(result.current.data).toEqual(SURVEY), { timeout: 5000 });
    expect(result.current.data?.questions).toHaveLength(1);
  });

  it('rejects a detail body with a malformed question field via ApiParseError', async () => {
    global.fetch = mockFetch({
      status: 200,
      jsonBody: { ...SURVEY, questions: [{ ...SURVEY.questions?.[0], sort_order: 'first' }] },
    });
    const { result } = renderHookWithClient(() => useSurvey(SURVEY.id));

    await waitFor(() => expect(result.current.isError).toBe(true), { timeout: 5000 });
    expect(result.current.error).toBeInstanceOf(ApiParseError);
  });
});

describe('useSurveyResults', () => {
  const validResults = {
    survey_id: SURVEY.id, status: 'open', identity_protected: true, response_state: 'none',
    anonymity_threshold: 5, questions: [], next_actions: [],
  } as const;

  it('resolves valid results and refetches on surveyKeys.results invalidation (positive twin)', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const fetchMock = mockFetch({ status: 200, jsonBody: validResults });
    global.fetch = fetchMock;
    const { result } = renderHookWithQueryClient(() => useSurveyResults(SURVEY.id), client);
    await waitFor(() => expect(result.current.data).toEqual(validResults));
    await client.invalidateQueries({ queryKey: surveyKeys.results(SURVEY.id) });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  });

  it('rejects a malformed results body with ApiParseError', async () => {
    global.fetch = mockFetch({ status: 200, jsonBody: { ...validResults, response_state: 'bogus' } });
    const { result } = renderHookWithClient(() => useSurveyResults(SURVEY.id));
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.data).toBeUndefined();
    expect(result.current.error).toBeInstanceOf(ApiParseError);
  });
});

it('sends intersecting Survey report filters and refetches when they change', async () => {
  const queries: Array<ReturnType<typeof listSurveysQuerySchema.parse>> = [];
  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    queries.push(
      listSurveysQuerySchema.parse(
        Object.fromEntries(new URL(String(input), 'http://localhost').searchParams),
      ),
    );
    return new Response(JSON.stringify([SURVEY]), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  });
  let filters: { analytics_area_id?: string; status?: 'open'; follow_up?: 'needed' } = {
    analytics_area_id: 'unset',
    status: 'open',
    follow_up: 'needed',
  };
  const { result, rerender } = renderHookWithClient(() =>
    useSurveys(SURVEY.primary_managed_system_id, filters),
  );
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(queries[0]).toEqual({
    managed_system_id: SURVEY.primary_managed_system_id,
    analytics_area_id: 'unset',
    status: 'open',
    follow_up: 'needed',
  });
  filters = { analytics_area_id: SURVEY.id };
  rerender();
  await waitFor(() => expect(queries).toHaveLength(2));
  expect(queries[1]).toEqual({
    managed_system_id: SURVEY.primary_managed_system_id,
    analytics_area_id: SURVEY.id,
  });
});

it.each([undefined, SURVEY.primary_managed_system_id])(
  'reuses the existing unfiltered Survey cache for scope %s',
  async (managedSystemId) => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } },
    });
    client.setQueryData(
      managedSystemId ? surveyKeys.listScoped(managedSystemId) : surveyKeys.list,
      [SURVEY],
    );
    global.fetch = vi.fn(async () => {
      throw new Error('Unfiltered cache should serve this request');
    });
    const { result } = renderHook(() => useSurveys(managedSystemId), {
      wrapper: ({ children }: { children: React.ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    });
    await waitFor(() => expect(result.current.data).toEqual([SURVEY]));
    expect(global.fetch).not.toHaveBeenCalled();
  },
);

it('invalidates Entity Links after creating a Survey', async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  for (const key of linkCacheKeys()) client.setQueryData(key, { items: [] });
  global.fetch = mockFetch({ status: 201, jsonBody: SURVEY });
  const { result } = renderHookWithQueryClient(() => useCreateSurvey(), client);

  await result.current.mutateAsync({
    type: 'outcome',
    title: 'Outcome survey',
    primary_managed_system_id: SURVEY.primary_managed_system_id,
    responses_identity_protected: true,
  });

  await waitFor(() =>
    expect(linkCacheKeys().every((key) => client.getQueryState(key)?.isInvalidated)).toBe(true),
  );
});

it('invalidates Entity Links after updating a Survey draft', async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  for (const key of linkCacheKeys()) client.setQueryData(key, { items: [] });
  global.fetch = mockFetch({ status: 200, jsonBody: SURVEY });
  const { result } = renderHookWithQueryClient(
    () => useSurveyQuestionMutations(SURVEY.id),
    client,
  );

  await result.current.updateSurvey.mutateAsync({ title: 'Updated outcome survey' });

  await waitFor(() =>
    expect(linkCacheKeys().every((key) => client.getQueryState(key)?.isInvalidated)).toBe(true),
  );
});

it('path values are validated', async () => {
  const fetchMock = vi.fn();
  global.fetch = fetchMock;
  const { result } = renderHookWithClient(() => useSurvey('invalid-id'));
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(result.current.error).toBeInstanceOf(ApiPathError);
  expect(fetchMock).not.toHaveBeenCalled();
});

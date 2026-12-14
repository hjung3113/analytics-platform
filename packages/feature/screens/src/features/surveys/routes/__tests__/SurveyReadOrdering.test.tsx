import { S1, S1_ID, installSurveysFetch } from '../../__tests__/surveys-seam-fixtures';
import { useSurveyResultsController } from '../../hooks/useSurveyResultsController';
import { surveyKeys } from '../../hooks/useSurveys';
import { HostSeamProvider, type HostSeam } from '../../../../lib/host/host-seam';
import { QueryClient, QueryClientProvider, useIsFetching } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { SurveyFollowUpScreen } from '../SurveyFollowUpScreen';
import { SurveyResultsScreen } from '../SurveyResultsScreen';
import { registerSurveyQueryDefaults } from '../../policy/resultsReadDenial';

const seam: HostSeam = {
  canLink: () => true,
  Link: ({ to, children }) => <a href={to}>{children}</a>,
  notifyError: () => {},
  notifySuccess: () => {},
  useNavigate: () => () => {},
  useSearch: () => ({}),
  useTitle: () => {},
};

function Results() {
  const { content, followUp } = useSurveyResultsController(S1_ID);
  const fetching = useIsFetching();
  return (
    <div data-testid="projection" data-fetching={fetching}>
      {content.kind}
      {followUp?.follow_up_needed ? ' with follow-up' : ''}
    </div>
  );
}

const reads = {
  results: {
    key: surveyKeys.results(S1_ID),
    body: {
      survey_id: S1_ID,
      status: 'closed',
      identity_protected: true,
      response_state: 'visible',
      anonymity_threshold: 5,
      questions: [],
      next_actions: [],
    },
  },
  'outcome-follow-up': {
    key: surveyKeys.outcomeFollowUp(S1_ID),
    body: {
      survey_id: S1_ID,
      classifiable: true,
      follow_up_needed: true,
      personal_access: true,
      items: [],
    },
  },
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

beforeEach(installSurveysFetch);

it.each([
  ['results', 'earlier first'],
  ['results', 'newer first'],
  ['outcome-follow-up', 'earlier first'],
  ['outcome-follow-up', 'newer first'],
] as const)('shows only the aggregate results after a newer %s read (%s)', async (limited, order) => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  registerSurveyQueryDefaults(queryClient);
  const responseId = '00000000-0000-4000-8000-000000000021';
  const questionId = '00000000-0000-4000-8000-000000000022';
  const excerpt = { id: '00000000-0000-4000-8000-000000000023', text: 'Approved excerpt' };
  const smallQuestionId = '00000000-0000-4000-8000-000000000024';
  const resultBody = (allowed: boolean) => ({
    ...reads.results.body,
    personal_response_access: allowed ? 'allowed' : 'requestable',
    next_actions: [{ id: 'create_finding', availability: 'allowed', intent: 'open_finding_draft' }],
    questions: [{
      question_id: questionId,
      visibility: 'visible',
      kind: 'text',
      answer_count: 5,
      distribution: null,
      excerpts: [allowed ? { ...excerpt, response_id: responseId } : excerpt],
    }, allowed ? {
      question_id: smallQuestionId,
      visibility: 'visible',
      kind: 'text',
      answer_count: 1,
      distribution: null,
      excerpts: [],
    } : {
      question_id: smallQuestionId,
      visibility: 'suppressed',
      response_count: null,
      suppression: { code: 'anonymity_threshold' },
    }],
  });
  const followUpBody = (allowed: boolean) => ({
    ...reads['outcome-follow-up'].body,
    personal_access: allowed,
    items: allowed ? [{
      response_id: responseId,
      response_number: 8,
      submitted_at: '2026-07-10T00:00:00.000Z',
      low_answers: [],
      resolution: 'open',
      finding: null,
      decision: null,
      next_actions: [],
    }] : null,
  });
  const earlier = limited === 'results' ? 'outcome-follow-up' : 'results';
  const bodies = { results: resultBody, 'outcome-follow-up': followUpBody };
  let finishEarlier!: (response: Response) => void;
  const earlierResponse = new Promise<Response>((resolve) => { finishEarlier = resolve; });
  let finishNewer!: (response: Response) => void;
  const newerResponse = new Promise<Response>((resolve) => { finishNewer = resolve; });
  const earlierFetch = vi.fn(async () => json(bodies[earlier](true)))
    .mockImplementationOnce(() => earlierResponse);
  const newerFetch = vi.fn(async () => json(bodies[limited](false)))
    .mockResolvedValueOnce(json(bodies[limited](true)))
    .mockImplementationOnce(() => newerResponse);
  const fetch = globalThis.fetch;
  globalThis.fetch = vi.fn(async (input, init) => {
    const path = new URL(String(input), 'http://localhost').pathname;
    if (path === `/surveys/${S1_ID}`) return json({
      ...S1,
      type: 'outcome',
      status: 'closed',
    });
    if (path === `/surveys/${S1_ID}/${earlier}`) return earlierFetch();
    if (path === `/surveys/${S1_ID}/${limited}`) return newerFetch();
    return fetch(input, init);
  });
  const show = (child: ReactNode) => render(
    <QueryClientProvider client={queryClient}>
      <HostSeamProvider value={{ ...seam, notify: () => '', dismiss: () => {}, useHere: () => '/' }}>
        {child}
      </HostSeamProvider>
    </QueryClientProvider>,
  );
  show(<SurveyResultsScreen surveyId={S1_ID} />);
  await waitFor(() => expect(earlierFetch).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(queryClient.getQueryState(reads[limited].key)?.status).toBe('success'));
  void queryClient.refetchQueries({ queryKey: reads[limited].key, exact: true });
  await waitFor(() => expect(newerFetch).toHaveBeenCalledTimes(2));
  const resolveEarlier = () => act(async () => { finishEarlier(json(bodies[earlier](true))); });
  const resolveNewer = () => act(async () => { finishNewer(json(bodies[limited](false))); });
  if (order === 'earlier first') {
    await resolveEarlier();
    expect(await screen.findByRole('link', { name: '후속 조치 · 1' })).toBeInTheDocument();
    await resolveNewer();
  } else {
    await resolveNewer();
    await resolveEarlier();
  }

  expect(await screen.findByText('Approved excerpt')).toBeInTheDocument();
  expect(screen.getByText('응답 5건')).toBeInTheDocument();
  expect(screen.getByTestId(`survey-result-suppressed-${smallQuestionId}`)).toBeInTheDocument();
  expect(screen.queryByRole('link', { name: '후속 조치 · 1' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Finding 생성' })).toBeDisabled();
  show(<SurveyFollowUpScreen surveyId={S1_ID} />);
  expect(await screen.findByText('개인 응답 열람 권한이 필요합니다.')).toBeInTheDocument();
  expect(screen.queryByTestId('follow-up-row-8')).not.toBeInTheDocument();
});

it.each(['reopen', 'retry'] as const)('recovers Outcome Results on %s', async (recovery) => {
  const queryClient = new QueryClient();
  let authorized = false;
  let finishFollowUp!: (response: Response) => void;
  const pendingFollowUp = new Promise<Response>((resolve) => { finishFollowUp = resolve; });
  const followUpFetch = vi.fn(async () => json(reads['outcome-follow-up'].body))
    .mockImplementationOnce(() => pendingFollowUp);
  const resultsFetch = vi.fn(async () => authorized
    ? json(reads.results.body)
    : json({ code: 'not_found.record' }, 404));
  const fetch = globalThis.fetch;
  globalThis.fetch = vi.fn(async (input, init) => {
    const path = new URL(String(input), 'http://localhost').pathname;
    if (path === `/surveys/${S1_ID}`) return json({ ...S1, type: 'outcome', status: 'closed' });
    if (path === `/surveys/${S1_ID}/outcome-follow-up`) return followUpFetch();
    if (path === `/surveys/${S1_ID}/results`) return resultsFetch();
    return fetch(input, init);
  });
  const show = () => render(
    <QueryClientProvider client={queryClient}>
      <HostSeamProvider value={{ ...seam, notify: () => '', dismiss: () => {}, useHere: () => '/' }}>
        <SurveyResultsScreen surveyId={S1_ID} />
      </HostSeamProvider>
    </QueryClientProvider>,
  );
  const view = show();
  const denied = '설문 결과를 찾을 수 없습니다.';
  const ready = '질문 요약과 응답 분포입니다.';
  expect(await screen.findByText(denied)).toBeInTheDocument();
  await act(async () => { finishFollowUp(json(reads['outcome-follow-up'].body)); });
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));
  expect(screen.getByText(denied)).toBeInTheDocument();
  expect(screen.queryByText(ready)).not.toBeInTheDocument();
  expect(resultsFetch).toHaveBeenCalledTimes(1);
  expect(followUpFetch).toHaveBeenCalledTimes(1);

  authorized = true;
  if (recovery === 'reopen') {
    view.unmount();
    show();
  } else {
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
  }
  expect(await screen.findByText(ready)).toBeInTheDocument();
  expect(resultsFetch).toHaveBeenCalledTimes(2);
  expect(followUpFetch).toHaveBeenCalledTimes(2);
});

it.each([
  ['results', 'outcome-follow-up'],
  ['outcome-follow-up', 'results'],
] as const)('holds back an earlier %s success across a %s denial', async (earlier, denied) => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  let finishEarlier!: (response: Response) => void;
  const earlierResponse = new Promise<Response>((resolve) => {
    finishEarlier = resolve;
  });
  const earlierFetch = vi.fn()
    .mockImplementationOnce(() => earlierResponse)
    .mockImplementation(async () => json(reads[earlier].body));
  const deniedFetch = vi.fn()
    .mockImplementationOnce(async () => json({ code: 'permission.denied' }, 403))
    .mockImplementation(async () => json(reads[denied].body));
  const fetch = globalThis.fetch;
  globalThis.fetch = vi.fn(async (input, init) => {
    const path = new URL(String(input), 'http://localhost').pathname;
    if (path === `/surveys/${S1_ID}`) return json({ ...S1, type: 'outcome', status: 'closed' });
    if (path === `/surveys/${S1_ID}/${earlier}`) return earlierFetch();
    if (path === `/surveys/${S1_ID}/${denied}`) return deniedFetch();
    return fetch(input, init);
  });
  const refetch = (queryKey: readonly unknown[]) =>
    act(async () => {
      await queryClient.refetchQueries({ queryKey, exact: true });
    });

  const show = (child: ReactNode) => render(
    <QueryClientProvider client={queryClient}>
      <HostSeamProvider value={seam}>{child}</HostSeamProvider>
    </QueryClientProvider>,
  );
  show(<Results />);

  expect(await screen.findByText('permission-denied')).toBeInTheDocument();
  expect(earlierFetch).toHaveBeenCalledTimes(1);
  await waitFor(() => {
    expect(queryClient.getQueryData(surveyKeys.resultsReadDenial(S1_ID))).toMatchObject({
      blocked: true,
    });
  });
  const deniedAt = queryClient.getQueryState(reads[denied].key)?.errorUpdatedAt ?? 0;
  await waitFor(() => expect(Date.now()).toBeGreaterThan(deniedAt));
  await refetch(reads[denied].key);
  await act(async () => {
    finishEarlier(json(reads[earlier].body));
  });
  await waitFor(() => expect(screen.getByTestId('projection')).toHaveAttribute('data-fetching', '0'));
  expect(queryClient.getQueryState(reads[earlier].key)?.status).toBe('success');
  expect(screen.getByText('permission-denied')).toBeInTheDocument();

  show(<SurveyFollowUpScreen surveyId={S1_ID} />);
  const unavailable = earlier === 'results'
    ? '승인된 발췌를 불러오지 못했습니다. Finding 생성을 사용할 수 없습니다.'
    : '후속 검토를 불러오지 못했습니다.';
  expect(screen.getByText(unavailable)).toBeInTheDocument();

  await refetch(reads[earlier].key);
  expect(await screen.findByText('ready with follow-up')).toBeInTheDocument();
  expect(screen.queryByText(unavailable)).not.toBeInTheDocument();
  expect(screen.getByTestId('survey-follow-up-review')).toBeInTheDocument();
});

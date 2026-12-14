import { S1, S1_ID, installSurveysFetch } from '../../__tests__/surveys-seam-fixtures';
import { useSurveyResultsController } from '../../hooks/useSurveyResultsController';
import { surveyKeys } from '../../hooks/useSurveys';
import { ApiParseError } from '../../../../lib/api/types';
import { HostSeamProvider, type HostSeam } from '../../../../lib/host/host-seam';
import { QueryClient, QueryClientProvider, useIsFetching } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { SurveyFollowUpScreen } from '../SurveyFollowUpScreen';
import { SurveyResultsScreen } from '../SurveyResultsScreen';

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
    body: {
      survey_id: S1_ID,
      status: 'closed',
      identity_protected: true,
      personal_response_access: 'allowed',
      response_state: 'visible',
      anonymity_threshold: 5,
      questions: [],
      next_actions: [],
    },
  },
  'outcome-follow-up': {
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

it('offers Retry when the Outcome Results payload fails API validation', async () => {
  const queryClient = new QueryClient();
  const fetchResults = vi.fn(async () => json(reads.results.body))
    .mockImplementationOnce(async () => json({ ...reads.results.body, questions: null }));
  const fetch = globalThis.fetch;
  globalThis.fetch = vi.fn(async (input, init) => {
    const path = new URL(String(input), 'http://localhost').pathname;
    if (path === `/surveys/${S1_ID}`) return json({ ...S1, type: 'outcome', status: 'closed' });
    if (path === `/surveys/${S1_ID}/outcome-follow-up`) return json(reads['outcome-follow-up'].body);
    if (path === `/surveys/${S1_ID}/results`) return fetchResults();
    return fetch(input, init);
  });
  render(
    <QueryClientProvider client={queryClient}>
      <HostSeamProvider value={{ ...seam, notify: () => '', dismiss: () => {}, useHere: () => '/' }}>
        <SurveyResultsScreen surveyId={S1_ID} />
      </HostSeamProvider>
    </QueryClientProvider>,
  );
  const retry = await screen.findByRole('button', { name: '다시 시도' });
  expect(screen.getByText('결과를 불러오지 못했습니다.')).toBeInTheDocument();
  expect(queryClient.getQueryState(surveyKeys.outcomeRead(S1_ID))?.error).toBeInstanceOf(ApiParseError);

  fireEvent.click(retry);
  expect(await screen.findByText('질문 요약과 응답 분포입니다.')).toBeInTheDocument();
  expect(fetchResults).toHaveBeenCalledTimes(2);
});

it.each(['reopen', 'retry', 'retry-pending'] as const)('recovers Outcome Results on %s', async (recovery) => {
  const queryClient = new QueryClient();
  let authorized = false;
  let finishFollowUp!: (response: Response) => void;
  const pendingFollowUp = new Promise<Response>((resolve) => { finishFollowUp = resolve; });
  const followUpFetch = vi.fn(async (_init?: RequestInit) => json(reads['outcome-follow-up'].body))
    .mockImplementationOnce(() => pendingFollowUp);
  const resultsFetch = vi.fn(async () => authorized
    ? json(reads.results.body)
    : json({ code: 'not_found.record' }, 404));
  const fetch = globalThis.fetch;
  globalThis.fetch = vi.fn(async (input, init) => {
    const path = new URL(String(input), 'http://localhost').pathname;
    if (path === `/surveys/${S1_ID}`) return json({ ...S1, type: 'outcome', status: 'closed' });
    if (path === `/surveys/${S1_ID}/outcome-follow-up`) return followUpFetch(init);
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
  const firstSignal = followUpFetch.mock.calls[0]?.[0]?.signal;
  if (recovery !== 'retry-pending') {
    await act(async () => { finishFollowUp(json(reads['outcome-follow-up'].body)); });
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
  }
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
  if (recovery === 'retry-pending') {
    expect(firstSignal?.aborted).toBe(true);
    await act(async () => { finishFollowUp(json({ code: 'permission.denied' }, 403)); });
    expect(screen.getByText(ready)).toBeInTheDocument();
  }
  expect(resultsFetch).toHaveBeenCalledTimes(2);
  expect(followUpFetch).toHaveBeenCalledTimes(2);
});

it.each([
  ['results', 'outcome-follow-up'],
  ['outcome-follow-up', 'results'],
] as const)('holds back an earlier %s success across a %s denial and recovers from a fresh pair', async (earlier, denied) => {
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

  const show = (child: ReactNode) => render(
    <QueryClientProvider client={queryClient}>
      <HostSeamProvider value={seam}>{child}</HostSeamProvider>
    </QueryClientProvider>,
  );
  show(<Results />);

  // Immediate 403 before the deferred counterpart settles.
  expect(await screen.findByText('permission-denied')).toBeInTheDocument();
  expect(earlierFetch).toHaveBeenCalledTimes(1);
  expect(deniedFetch).toHaveBeenCalledTimes(1);
  await waitFor(() => {
    expect(queryClient.getQueryData(surveyKeys.resultsReadDenial(S1_ID))).toMatchObject({
      blocked: true,
    });
  });

  await act(async () => {
    finishEarlier(json(reads[earlier].body));
  });
  await waitFor(() => expect(screen.getByTestId('projection')).toHaveAttribute('data-fetching', '0'));
  expect(screen.getByText('permission-denied')).toBeInTheDocument();

  // Older-success barrier: a stale success with readStartedAt <= denial.at cannot clear the denial.
  const recordedDenial = queryClient.getQueryData<{ at?: number }>(surveyKeys.resultsReadDenial(S1_ID));
  act(() => {
    queryClient.setQueryData(surveyKeys.outcomeRead(S1_ID), {
      readStartedAt: recordedDenial?.at ?? 1,
      data: {
        kind: 'agreed',
        access: 'holder',
        results: reads.results.body,
        followUp: reads['outcome-follow-up'].body,
      },
    });
  });
  expect(screen.getByText('permission-denied')).toBeInTheDocument();

  show(<SurveyFollowUpScreen surveyId={S1_ID} />);
  expect(screen.getByText('설문 결과를 볼 권한이 없습니다.')).toBeInTheDocument();
  expect(screen.queryByTestId('survey-follow-up-review')).not.toBeInTheDocument();

  // Fresh pair started after denial.at clears the barrier on both screens.
  await act(async () => {
    await queryClient.refetchQueries({ queryKey: surveyKeys.outcomeRead(S1_ID), exact: true });
  });
  expect(await screen.findByText('ready with follow-up')).toBeInTheDocument();
  expect(screen.queryByText('설문 결과를 볼 권한이 없습니다.')).not.toBeInTheDocument();
  expect(screen.getByTestId('survey-follow-up-review')).toBeInTheDocument();
});

import { MS_1, S1, S1_ID, S2, S2_ID, installSurveysFetch } from '../../__tests__/surveys-seam-fixtures';
import { ME_QUERY_KEY } from '../../../../lib/api/me';
import { permissionCheckQueryKey } from '../../../../lib/cross-system/usePermissionCheckBridge';
import { HostSeamProvider, type HostSeam } from '../../../../lib/host/host-seam';
import { SURVEY_RESULTS_COPY } from '../../../../lib/copy/survey-results';
import { createFeatureQueryClient } from '../../../../lib/query/query-client';
import { surveyKeys } from '../../hooks/useSurveys';
import { recordSurveyReadDenialError } from '../../policy/resultsReadDenial';
import { ApiError } from '../../../../lib/api/types';
import { StrictMode, useLayoutEffect, useState } from 'react';
import { findingDtoSchema, type OutcomeFollowUpReadDto, type SurveyResultDto } from '@ap/feature-shared';
import { DetailPanelSlotProvider, useDetailPanelSlotHost } from '@ap/ui';
import { QueryClientProvider, focusManager, onlineManager, useIsFetching } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { SurveyFollowUpScreen } from '../SurveyFollowUpScreen';
import { SurveyResultsScreen } from '../SurveyResultsScreen';

const QUESTION_CHOICE_ID = '22222222-2222-4222-8222-222222222222';
const QUESTION_TEXT_ID = '33333333-3333-4333-8333-333333333333';
const RESPONSE_A = '55555555-5555-4555-8555-555555555555';
const RESPONSE_B = '55555555-5555-4555-8555-555555555556';
const EXCERPT_A1 = '66666666-6666-4666-8666-666666666661';
const EXCERPT_A2 = '66666666-6666-4666-8666-666666666662';
const EXCERPT_B1 = '66666666-6666-4666-8666-666666666663';
const FINDING_ID = '77777777-7777-4777-8777-777777777777';

const outcomeSurvey = {
  ...S1,
  type: 'outcome' as const,
  status: 'closed' as const,
  questions: [],
};

const secondOutcomeSurvey = {
  ...S2,
  type: 'outcome' as const,
  status: 'closed' as const,
  questions: [],
};

const discoverySurvey = {
  ...S1,
  type: 'discovery' as const,
  status: 'closed' as const,
  questions: [],
};

const holderResults = {
  survey_id: S1_ID,
  status: 'closed' as const,
  identity_protected: true,
  personal_response_access: 'allowed' as const,
  response_count: 6,
  response_state: 'visible' as const,
  anonymity_threshold: 5,
  questions: [
    {
      question_id: QUESTION_CHOICE_ID,
      visibility: 'visible' as const,
      kind: 'choice' as const,
      answer_count: 6,
      option_buckets: [
        { key: 'often', label: '자주 사용', count: 4 },
        { key: 'rarely', label: '가끔 사용', count: 2 },
      ],
    },
    {
      question_id: QUESTION_TEXT_ID,
      visibility: 'visible' as const,
      kind: 'text' as const,
      answer_count: 6,
      distribution: null,
      excerpts: [
        { id: EXCERPT_A1, text: '비밀 개인 발췌 A1', response_id: RESPONSE_A },
        { id: EXCERPT_A2, text: '비밀 개인 발췌 A2', response_id: RESPONSE_A },
        { id: EXCERPT_B1, text: '비밀 개인 발췌 B1', response_id: RESPONSE_B },
      ],
    },
  ],
  next_actions: [
    { id: 'create_finding' as const, availability: 'allowed' as const, intent: 'open_finding_draft' as const },
    {
      id: 'request_task' as const,
      availability: 'allowed' as const,
      intent: 'open_task_request_draft' as const,
      source_finding_id: FINDING_ID,
    },
  ],
};

const nonHolderResults = {
  survey_id: S1_ID,
  status: 'closed' as const,
  identity_protected: true,
  personal_response_access: 'requestable' as const,
  response_state: 'visible' as const,
  anonymity_threshold: 5,
  questions: [
    {
      question_id: QUESTION_CHOICE_ID,
      visibility: 'suppressed' as const,
      response_count: null,
      suppression: { code: 'anonymity_threshold' as const },
    },
    {
      question_id: QUESTION_TEXT_ID,
      visibility: 'visible' as const,
      kind: 'text' as const,
      answer_count: 6,
      distribution: null,
      excerpts: [],
      excerpts_suppressed: true as const,
    },
  ],
  next_actions: [
    {
      id: 'request_task' as const,
      availability: 'allowed' as const,
      intent: 'open_task_request_draft' as const,
      source_finding_id: FINDING_ID,
    },
  ],
};

const holderFollowUp = {
  survey_id: S1_ID,
  classifiable: true,
  follow_up_needed: true,
  personal_access: true as const,
  items: [
    {
      response_id: RESPONSE_A,
      response_number: 4,
      submitted_at: '2026-09-21T00:00:00.000Z',
      low_answers: [
        { question_id: QUESTION_CHOICE_ID, question_label: '만족도', value: 2, rating_min: 1, rating_max: 5 },
      ],
      resolution: 'open' as const,
      finding: null,
      decision: null,
      next_actions: [
        { id: 'create_finding' as const, availability: 'allowed' as const },
        { id: 'mark_no_follow_up' as const, availability: 'allowed' as const },
      ],
    },
    {
      response_id: RESPONSE_B,
      response_number: 7,
      submitted_at: '2026-09-22T00:00:00.000Z',
      low_answers: [
        { question_id: QUESTION_CHOICE_ID, question_label: '만족도', value: 1, rating_min: 1, rating_max: 5 },
      ],
      resolution: 'no_follow_up' as const,
      finding: null,
      decision: {
        state: 'no_follow_up' as const,
        reason: '기존 보류 사유',
        updated_at: '2026-09-22T01:00:00.000Z',
      },
      next_actions: [
        { id: 'create_finding' as const, availability: 'allowed' as const },
        { id: 'reopen_follow_up' as const, availability: 'allowed' as const },
      ],
    },
  ],
};

const nonHolderFollowUp = {
  survey_id: S1_ID,
  classifiable: true,
  follow_up_needed: true,
  personal_access: false as const,
  items: null,
};

const findingDetail = findingDtoSchema.parse({
  id: FINDING_ID,
  workspace_id: S1.workspace_id,
  display_id: 'FND-77',
  primary_managed_system_id: MS_1,
  title: '연결된 Finding',
  summary: '요약',
  owner_actor_id: null,
  owner_team_id: null,
  evidence_count: 1,
  severity: 'high',
  confidence: null,
  status: 'active',
  analytics_area_id: null,
  linked_task_id: null,
  linked_milestone_id: null,
  created_by: S1.created_by,
  created_at: S1.created_at,
  updated_at: S1.updated_at,
  source_type: 'survey_response',
});

const seam: HostSeam = {
  canLink: () => true,
  Link: ({ to, children }) => <a href={to}>{children}</a>,
  notifyError: () => {},
  notifySuccess: () => {},
  notify: () => '',
  dismiss: () => {},
  useHere: () => `/surveys/${S1_ID}/results`,
  useNavigate: () => () => {},
  useSearch: () => ({}),
  useTitle: () => {},
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function installOutcomeTransport(
  results: (init?: RequestInit) => Promise<Response>,
  followUp: () => Promise<Response>,
  write?: () => Promise<Response>,
) {
  const baseFetch = globalThis.fetch;
  globalThis.fetch = vi.fn(async (input, init) => {
    const path = new URL(String(input), 'http://localhost').pathname;
    if (path === `/surveys/${S1_ID}`) return json(outcomeSurvey);
    if (path === `/surveys/${S1_ID}/results`) return results(init);
    if (path === `/surveys/${S1_ID}/outcome-follow-up`) return followUp();
    if (write && path === `/survey-responses/${RESPONSE_A}/mark-no-follow-up`) return write();
    return baseFetch(input, init);
  });
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function seedWarmSession(
  queryClient: ReturnType<typeof createFeatureQueryClient>,
  surveyData: typeof outcomeSurvey | typeof discoverySurvey = outcomeSurvey,
  actorId = '22222222-2222-4222-8222-222222222222',
) {
  queryClient.setQueryData(ME_QUERY_KEY, {
    actor: {
      id: actorId,
      external_id: `user-${actorId}`,
      email: 'user@example.com',
      display_name: '사용자',
      role_level: 'user',
    },
    workspace_id: 'ws',
  });
  queryClient.setQueryData(
    permissionCheckQueryKey({ capability: 'survey.read', managedSystemId: MS_1 }),
    { state: 'approved', decision: { allow: true, via: 'role', requestable: null } },
  );
  queryClient.setQueryData(surveyKeys.detail(surveyData.id), { data: surveyData, readStartedAt: 1 });
}

function triggerTabReturn() {
  act(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    window.dispatchEvent(new Event('visibilitychange'));
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    window.dispatchEvent(new Event('visibilitychange'));
  });
}

function DetailPanelHost() {
  const { ref } = useDetailPanelSlotHost();
  return <div ref={ref} />;
}

function mountScreen(
  queryClient: ReturnType<typeof createFeatureQueryClient>,
  node: React.ReactNode,
  strict = false,
) {
  const tree = (
    <QueryClientProvider client={queryClient}>
      <HostSeamProvider value={seam}>
        <DetailPanelSlotProvider>
          {node}
          <DetailPanelHost />
        </DetailPanelSlotProvider>
      </HostSeamProvider>
    </QueryClientProvider>
  );
  return render(strict ? <StrictMode>{tree}</StrictMode> : tree);
}

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.hasPointerCapture = vi.fn(() => false);
  Element.prototype.setPointerCapture = vi.fn();
  Element.prototype.releasePointerCapture = vi.fn();
});

beforeEach(() => {
  installSurveysFetch();
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
  focusManager.setFocused(undefined);
});

afterEach(() => {
  cleanup();
  focusManager.setFocused(undefined);
  vi.restoreAllMocks();
});

const forcedPairCases = (['Results', 'Follow-up'] as const).flatMap(first =>
  (['aged route entry', 'explicit Retry', 'post-write invalidation'] as const).flatMap(trigger =>
    (['pending', 'agree', 'reconcile', 'generic error', 403, 404, 'cancel'] as const).map(sibling =>
      ({ first, trigger, sibling }),
    ),
  ),
);

describe('Forced Outcome pair first-settlement access loss', () => {
  it.each(forcedPairCases)('$trigger · $first first · sibling $sibling', async ({ first, trigger, sibling }) => {
    const queryClient = createFeatureQueryClient();
    seedWarmSession(queryClient);
    const key = surveyKeys.outcomeRead(S1_ID);
    const resultsResponse = createDeferred<Response>();
    const followUpResponse = createDeferred<Response>();
    const writeResponse = createDeferred<Response>();
    const now = vi.spyOn(Date, 'now');
    const startedOn = now();
    now.mockReturnValue(startedOn);
    let readMode: 'holder' | 'fail-results' | 'forced' = 'holder';
    const results = vi.fn(async () => {
      if (readMode === 'forced') return resultsResponse.promise;
      if (readMode === 'fail-results') return json({ code: 'internal.unexpected', message: '500' }, 500);
      return json(holderResults);
    });
    const followUp = vi.fn(async () => readMode === 'forced' ? followUpResponse.promise : json(holderFollowUp));
    const write = vi.fn(() => writeResponse.promise);
    const baseFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input, init) => {
      const path = new URL(String(input), 'http://localhost').pathname;
      if (path === `/surveys/${S1_ID}`) return json(outcomeSurvey);
      if (path === `/surveys/${S1_ID}/results`) return results();
      if (path === `/surveys/${S1_ID}/outcome-follow-up`) return followUp();
      if (path === `/survey-responses/${RESPONSE_A}/create-finding`) return write();
      return baseFetch(input, init);
    });
    const expectCalls = (resultsCount: number, followUpCount: number) => {
      expect(results).toHaveBeenCalledTimes(resultsCount);
      expect(followUp).toHaveBeenCalledTimes(followUpCount);
    };
    const onSelect = vi.fn();
    function Routes() {
      const [showResults, setShowResults] = useState(trigger !== 'aged route entry');
      return (
        <>
          <button type="button" onClick={() => setShowResults(true)}>Enter Results</button>
          <section aria-label="Results route">
            {showResults && <SurveyResultsScreen surveyId={S1_ID} />}
          </section>
          <section aria-label="Follow-up route">
            <SurveyFollowUpScreen selection={{ selectedId: RESPONSE_A, onSelect }} surveyId={S1_ID} />
          </section>
        </>
      );
    }
    const user = userEvent.setup();
    mountScreen(queryClient, <Routes />);
    const resultsRoute = within(screen.getByRole('region', { name: 'Results route' }));
    const followUpRoute = within(screen.getByRole('region', { name: 'Follow-up route' }));
    await followUpRoute.findByTestId('follow-up-row-4');
    expectCalls(1, 1);
    if (trigger === 'post-write invalidation') {
      await user.click(resultsRoute.getByRole('button', { name: 'Finding 생성' }));
      await user.click(resultsRoute.getByTestId('survey-finding-response-0'));
      await user.click(resultsRoute.getByTestId(`survey-finding-excerpt-${EXCERPT_A1}`));
      await user.click(resultsRoute.getByTestId('survey-create-finding-submit'));
      await waitFor(() => expect(write).toHaveBeenCalledOnce());
    }
    await user.click(screen.getByRole('button', { name: '후속 조치 없음…' }));
    const reason = await screen.findByTestId('follow-up-decision-reason');
    await user.type(reason, '이전 접근 권한에서 작성한 사유');
    expect(reason).toHaveFocus();

    if (trigger === 'explicit Retry') {
      readMode = 'fail-results';
      triggerTabReturn();
      const dialog = screen.getByRole('dialog');
      await within(dialog).findByText('후속 검토를 불러오지 못했습니다.');
      expect(within(dialog).getByTestId('follow-up-decision-reason')).toBe(reason);
      expectCalls(2, 1);
    }

    readMode = 'forced';
    switch (trigger) {
      case 'aged route entry':
        now.mockReturnValue(startedOn + 61_000);
        fireEvent.click(screen.getByText('Enter Results'));
        break;
      case 'explicit Retry':
        await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '다시 시도' }));
        break;
      case 'post-write invalidation':
        await act(async () => writeResponse.resolve(json(findingDetail)));
        break;
    }
    const pairResultsCount = trigger === 'explicit Retry' ? 3 : 2;
    await waitFor(() => expectCalls(pairResultsCount, 2));
    if (trigger !== 'explicit Retry') {
      expect(reason).toBeInTheDocument();
      expect(followUpRoute.getByTestId('follow-up-row-4')).toBeInTheDocument();
      expect(resultsRoute.getByText('비밀 개인 발췌 A1')).toBeInTheDocument();
    }

    const firstResponse = first === 'Results' ? resultsResponse : followUpResponse;
    const secondResponse = first === 'Results' ? followUpResponse : resultsResponse;
    const holderSibling = first === 'Results' ? holderFollowUp : holderResults;
    const nonHolderSibling = first === 'Results' ? nonHolderFollowUp : nonHolderResults;
    await act(async () => firstResponse.resolve(json(first === 'Results' ? nonHolderResults : nonHolderFollowUp)));
    const expectWithheld = () => {
      expect(reason).not.toBeInTheDocument();
      expect(reason).not.toHaveFocus();
      expect(screen.queryByTestId('follow-up-row-4')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Finding 생성' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: '후속 조치 없음…' })).not.toBeInTheDocument();
      expect(resultsRoute.queryByText('비밀 개인 발췌 A1')).not.toBeInTheDocument();
      expect(onSelect).not.toHaveBeenCalled();
    };
    await waitFor(expectWithheld);
    expectCalls(pairResultsCount, 2);

    readMode = 'holder';
    switch (sibling) {
      case 'pending':
        await act(async () => {
          void queryClient.invalidateQueries({ queryKey: key, exact: true });
        });
        break;
      case 'cancel':
        await act(() => queryClient.cancelQueries({ queryKey: key, exact: true }));
        await followUpRoute.findByText(
          trigger === 'explicit Retry' ? '후속 검토를 불러오지 못했습니다.' : SURVEY_RESULTS_COPY.personalAccessUnconfirmedTitle,
        );
        expectWithheld();
        expectCalls(pairResultsCount, 2);
        await act(async () => secondResponse.resolve(json(holderSibling)));
        expectWithheld();
        expectCalls(pairResultsCount, 2);
        await user.click(followUpRoute.getByRole('button', { name: '다시 시도' }));
        break;
      case 'reconcile':
        await act(async () => secondResponse.resolve(json(holderSibling)));
        break;
      case 'agree':
        await act(async () => secondResponse.resolve(json(nonHolderSibling)));
        await followUpRoute.findByText('개인 응답 열람 권한이 필요합니다.');
        expect(resultsRoute.getByTestId(`survey-result-suppressed-${QUESTION_CHOICE_ID}`)).toBeInTheDocument();
        expect(resultsRoute.getByRole('button', { name: 'Task 요청' })).toBeInTheDocument();
        expectWithheld();
        expectCalls(pairResultsCount, 2);
        await act(() => queryClient.invalidateQueries({ queryKey: key, exact: true }));
        break;
      case 'generic error':
        await act(async () => secondResponse.resolve(json({ code: 'internal.unexpected', message: '500' }, 500)));
        await followUpRoute.findByText('후속 검토를 불러오지 못했습니다.');
        if (first === 'Results') {
          expect(resultsRoute.getByTestId('survey-follow-up-unavailable-notice')).toBeInTheDocument();
          expect(resultsRoute.getByTestId(`survey-result-suppressed-${QUESTION_CHOICE_ID}`)).toBeInTheDocument();
          expect(resultsRoute.queryByRole('button', { name: 'Task 요청' })).not.toBeInTheDocument();
        } else {
          expect(resultsRoute.getByText('결과를 불러오지 못했습니다.')).toBeInTheDocument();
        }
        expectWithheld();
        expectCalls(pairResultsCount, 2);
        await user.click(followUpRoute.getByRole('button', { name: '다시 시도' }));
        break;
      case 403:
      case 404:
        await act(async () => secondResponse.resolve(json({
          code: sibling === 403 ? 'permission.denied' : 'not_found.record',
          message: 'denied',
        }, sibling)));
        await followUpRoute.findByText(sibling === 403 ? '설문 결과를 볼 권한이 없습니다.' : '설문 결과를 찾을 수 없습니다.');
        expectWithheld();
        expectCalls(pairResultsCount, 2);
        await user.click(followUpRoute.getByRole('button', { name: '다시 시도' }));
        break;
    }

    await followUpRoute.findByTestId('follow-up-row-4');
    expectCalls(pairResultsCount + 1, 3);
    expect(screen.getByTestId('follow-up-detail-panel')).toHaveTextContent('응답 #04');
    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.queryByTestId('follow-up-decision-reason')).not.toBeInTheDocument();
    if (sibling === 'pending') {
      await act(async () => secondResponse.resolve(json(nonHolderSibling)));
      expect(followUpRoute.getByTestId('follow-up-row-4')).toBeInTheDocument();
      expectCalls(pairResultsCount + 1, 3);
    }
    await user.click(screen.getByRole('button', { name: '후속 조치 없음…' }));
    expect(screen.getByTestId('follow-up-decision-reason')).toHaveValue('');
  });
});

describe('Shared Outcome survey read — projection, deduplication, reconciliation and drafts', () => {
  it.each(['Results', 'Discovery'] as const)('reuses the Finding request key on %s after a lost POST and an ordinary read failure', async (route) => {
    const queryClient = createFeatureQueryClient();
    const surveyData = route === 'Discovery' ? discoverySurvey : outcomeSurvey;
    seedWarmSession(queryClient, surveyData);
    let failRead = false;
    const requests: { body: RequestInit['body']; key: string | null }[] = [];
    const readFollowUp = vi.fn(() => json(holderFollowUp));
    const baseFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input, init) => {
      const path = new URL(String(input), 'http://localhost').pathname;
      if (path === `/surveys/${S1_ID}`) return json(surveyData);
      if (path === `/surveys/${S1_ID}/results`) {
        return failRead ? json({ code: 'internal.unexpected', message: '500' }, 500) : json(holderResults);
      }
      if (path === `/surveys/${S1_ID}/outcome-follow-up`) return readFollowUp();
      if (path === `/survey-responses/${RESPONSE_A}/create-finding`) {
        requests.push({ body: init?.body, key: new Headers(init?.headers).get('Idempotency-Key') });
        if (requests.length === 3) return json(findingDetail);
        throw new TypeError('POST response lost');
      }
      return baseFetch(input, init);
    });
    const user = userEvent.setup();
    mountScreen(queryClient, <SurveyResultsScreen surveyId={S1_ID} />);
    const selectFinding = async () => {
      await user.click(await screen.findByRole('button', { name: 'Finding 생성' }));
      await user.click(screen.getByTestId('survey-finding-response-0'));
      await user.click(screen.getByTestId(`survey-finding-excerpt-${EXCERPT_A1}`));
    };
    const chooseHigh = async () => {
      await user.click(screen.getByTestId('survey-finding-severity'));
      await user.click(await screen.findByRole('option', { name: '높음' }));
    };
    const submit = () => user.click(screen.getByTestId('survey-create-finding-submit'));
    await selectFinding();
    await submit();
    await within(screen.getByTestId('survey-create-finding-draft')).findByRole('alert');
    expect(requests).toHaveLength(1);

    failRead = true;
    triggerTabReturn();
    await screen.findByText('결과를 불러오지 못했습니다.');
    expect(screen.getByTestId('survey-create-finding-draft')).toBeInTheDocument();
    expect(screen.getByTestId('survey-create-finding-submit')).toBeDisabled();
    expect(screen.queryByTestId(`survey-finding-excerpt-${EXCERPT_A1}`)).not.toBeInTheDocument();

    failRead = false;
    await user.click(screen.getByRole('button', { name: '다시 시도' }));
    await screen.findByTestId('survey-create-finding-draft');
    expect(screen.getByTestId(`survey-finding-excerpt-${EXCERPT_A1}`)).toBeChecked();
    await submit();
    await within(screen.getByTestId('survey-create-finding-draft')).findByRole('alert');
    expect(requests).toHaveLength(2);
    expect(requests[0]?.key).toBeTruthy();
    expect(requests[1]).toEqual(requests[0]);

    await chooseHigh();
    await submit();
    await waitFor(() => expect(screen.queryByTestId('survey-create-finding-draft')).toBeNull());
    expect(requests).toHaveLength(3);
    expect(requests[2]?.key).toBeTruthy();
    expect(requests[2]?.key).not.toBe(requests[1]?.key);
    expect(requests[2]?.body).not.toBe(requests[1]?.body);

    await selectFinding();
    await chooseHigh();
    await submit();
    await waitFor(() => expect(requests).toHaveLength(4));
    expect(requests[3]?.body).toBe(requests[2]?.body);
    expect(requests[3]?.key).not.toBe(requests[2]?.key);
    if (route === 'Discovery') expect(readFollowUp).not.toHaveBeenCalled();
  });

  it.each([
    { action: 'mark-no-follow-up', responseId: RESPONSE_A, open: '후속 조치 없음…', submit: '후속 조치 없음' },
    { action: 'reopen-follow-up', responseId: RESPONSE_B, open: '다시 열기…', submit: '다시 열기' },
  ])('reuses the $action key across a hidden pending request and an ordinary failure', async (decision) => {
    const queryClient = createFeatureQueryClient();
    seedWarmSession(queryClient);
    let failRead = false;
    let followUp = holderFollowUp;
    const onSelect = vi.fn();
    const pendingPost = createDeferred<Response>();
    const requests: { body: RequestInit['body']; key: string | null }[] = [];
    const baseFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input, init) => {
      const path = new URL(String(input), 'http://localhost').pathname;
      if (path === `/surveys/${S1_ID}`) return json(outcomeSurvey);
      if (path === `/surveys/${S1_ID}/results`) {
        return failRead ? json({ code: 'internal.unexpected', message: '500' }, 500) : json(holderResults);
      }
      if (path === `/surveys/${S1_ID}/outcome-follow-up`) return json(followUp);
      if (path === `/survey-responses/${decision.responseId}/${decision.action}`) {
        requests.push({ body: init?.body, key: new Headers(init?.headers).get('Idempotency-Key') });
        if (requests.length === 1) return pendingPost.promise;
        return json({ code: 'internal.unexpected', message: '500' }, 500);
      }
      if (path === `/survey-responses/${RESPONSE_A}/reopen-follow-up`) {
        requests.push({ body: init?.body, key: new Headers(init?.headers).get('Idempotency-Key') });
        return json({ response_id: RESPONSE_A, resolution: 'open', updated_at: '2026-09-23T00:00:00.000Z' });
      }
      return baseFetch(input, init);
    });
    const user = userEvent.setup();
    mountScreen(queryClient, (
      <SurveyFollowUpScreen selection={{ selectedId: decision.responseId, onSelect }} surveyId={S1_ID} />
    ));
    await user.click(await screen.findByRole('button', { name: decision.open }));
    await user.type(await screen.findByTestId('follow-up-decision-reason'), '재시도 사유');
    const submit = () => within(screen.getByRole('dialog')).getByRole('button', { name: decision.submit });
    await user.click(submit());
    await waitFor(() => expect(requests).toHaveLength(1));

    failRead = true;
    triggerTabReturn();
    await screen.findByText('후속 검토를 불러오지 못했습니다.');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(submit()).toBeDisabled();
    failRead = false;
    await user.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(await screen.findByTestId('follow-up-decision-reason')).toHaveValue('재시도 사유');
    expect(submit()).toBeDisabled();
    await user.click(submit());
    expect(requests).toHaveLength(1);

    await act(async () => pendingPost.resolve(json({ code: 'internal.unexpected', message: '500' }, 500)));
    await waitFor(() => expect(submit()).toBeEnabled());
    await user.type(screen.getByTestId('follow-up-decision-reason'), '  ');
    await user.click(submit());
    await waitFor(() => expect(submit()).toBeEnabled());
    expect(requests).toHaveLength(2);
    expect(requests[0]?.key).toBeTruthy();
    expect(requests[1]).toEqual(requests[0]);

    await user.type(screen.getByTestId('follow-up-decision-reason'), '변경');
    await user.click(submit());
    await waitFor(() => expect(submit()).toBeEnabled());
    expect(requests).toHaveLength(3);
    expect(requests[2]?.key).not.toBe(requests[1]?.key);

    await user.click(screen.getByRole('button', { name: '취소' }));
    // The typed reason is asked about first (#4801).
    await user.click(await screen.findByRole('button', { name: '버리기' }));
    await user.click(screen.getByRole('button', { name: decision.open }));
    await user.type(screen.getByTestId('follow-up-decision-reason'), '재시도 사유  변경');
    await user.click(submit());
    await waitFor(() => expect(requests).toHaveLength(4));
    expect(requests[3]?.body).toBe(requests[2]?.body);
    expect(requests[3]?.key).not.toBe(requests[2]?.key);
    if (decision.action === 'mark-no-follow-up') {
      await waitFor(() => expect(submit()).toBeEnabled());
      const resolved = holderFollowUp.items.find(item => item.resolution === 'no_follow_up');
      if (!resolved) throw new Error('Reopen fixture requires a resolved item');
      followUp = { ...holderFollowUp, items: [{ ...resolved, response_id: RESPONSE_A, response_number: 4 }] };
      await act(() => queryClient.invalidateQueries({ queryKey: surveyKeys.outcomeRead(S1_ID) }));
      // A written reason stays visible with submit blocked when the action disappears (C15); discard it to open reopen.
      await waitFor(() => expect(submit()).toBeDisabled());
      await user.click(screen.getByRole('button', { name: '취소' }));
      await user.click(await screen.findByRole('button', { name: '버리기' }));
      await user.click(await screen.findByRole('button', { name: '다시 열기…' }));
      await user.type(screen.getByTestId('follow-up-decision-reason'), '재시도 사유  변경');
      await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '다시 열기' }));
      await waitFor(() => expect(onSelect).toHaveBeenCalledWith(null));
      expect(requests).toHaveLength(5);
      expect(requests[4]?.body).toBe(requests[3]?.body);
      expect(requests[4]?.key).not.toBe(requests[3]?.key);
    }
  });

  it('keeps a newer Finding draft and attempt when a discarded POST completes late', async () => {
    const queryClient = createFeatureQueryClient();
    seedWarmSession(queryClient);
    let failRead = false;
    const olderPost = createDeferred<Response>();
    const newerPost = createDeferred<Response>();
    const requests: { body: RequestInit['body']; key: string | null }[] = [];
    const baseFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input, init) => {
      const path = new URL(String(input), 'http://localhost').pathname;
      if (path === `/surveys/${S1_ID}`) return json(outcomeSurvey);
      if (path === `/surveys/${S1_ID}/results`) {
        return failRead ? json({ code: 'internal.unexpected', message: '500' }, 500) : json(holderResults);
      }
      if (path === `/surveys/${S1_ID}/outcome-follow-up`) return json(holderFollowUp);
      if (path === `/survey-responses/${RESPONSE_A}/create-finding`) {
        requests.push({ body: init?.body, key: new Headers(init?.headers).get('Idempotency-Key') });
        if (requests.length === 1) return olderPost.promise;
        if (requests.length === 2) return newerPost.promise;
        throw new TypeError('POST response lost');
      }
      return baseFetch(input, init);
    });

    const user = userEvent.setup();
    mountScreen(queryClient, <SurveyResultsScreen surveyId={S1_ID} />);
    const fill = async () => {
      await user.click(await screen.findByRole('button', { name: 'Finding 생성' }));
      await user.click(screen.getByTestId('survey-finding-response-0'));
      await user.click(screen.getByTestId(`survey-finding-excerpt-${EXCERPT_A1}`));
    };
    await fill();
    await user.click(screen.getByTestId('survey-create-finding-submit'));
    await waitFor(() => expect(requests).toHaveLength(1));
    failRead = true;
    triggerTabReturn();
    await screen.findByText('결과를 불러오지 못했습니다.');
    expect(screen.getByTestId('survey-create-finding-draft')).toBeInTheDocument();
    expect(screen.getByTestId('survey-create-finding-submit')).toBeDisabled();
    failRead = false;
    await user.click(screen.getByRole('button', { name: '다시 시도' }));
    const restoredSubmit = await screen.findByTestId('survey-create-finding-submit');
    expect(restoredSubmit).toBeDisabled();
    await user.click(restoredSubmit);
    expect(requests).toHaveLength(1);

    await user.click(screen.getByRole('button', { name: '취소' }));
    await fill();
    await user.click(screen.getByTestId('survey-create-finding-submit'));
    await waitFor(() => expect(requests).toHaveLength(2));
    expect(requests[1]?.body).toBe(requests[0]?.body);
    expect(requests[1]?.key).not.toBe(requests[0]?.key);

    await act(async () => olderPost.resolve(json(findingDetail)));
    expect(screen.getByTestId(`survey-finding-excerpt-${EXCERPT_A1}`)).toBeChecked();
    expect(screen.getByTestId('survey-create-finding-submit')).toBeDisabled();

    await act(async () => newerPost.reject(new TypeError('POST response lost')));
    await within(screen.getByTestId('survey-create-finding-draft')).findByRole('alert');
    await user.click(screen.getByTestId('survey-create-finding-submit'));
    await waitFor(() => expect(requests).toHaveLength(3));
    expect(requests[2]).toEqual(requests[1]);
  });

  it.each(['actor', 'Survey', 'response', 'personal access'] as const)('isolates the Finding request key across a change in %s', async boundary => {
    const queryClient = createFeatureQueryClient();
    seedWarmSession(queryClient, secondOutcomeSurvey);
    seedWarmSession(queryClient);
    let holder = true;
    const requests: { path: string; body: RequestInit['body']; key: string | null }[] = [];
    const baseFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input, init) => {
      const path = new URL(String(input), 'http://localhost').pathname;
      if (path === `/surveys/${S1_ID}`) return json(outcomeSurvey);
      if (path === `/surveys/${S2_ID}`) return json(secondOutcomeSurvey);
      if (path === `/surveys/${S1_ID}/results`) return json(holder ? holderResults : nonHolderResults);
      if (path === `/surveys/${S1_ID}/outcome-follow-up`) return json(holder ? holderFollowUp : nonHolderFollowUp);
      if (path === `/surveys/${S2_ID}/results`) return json({ ...holderResults, survey_id: S2_ID });
      if (path === `/surveys/${S2_ID}/outcome-follow-up`) return json({ ...holderFollowUp, survey_id: S2_ID });
      if (path.endsWith('/create-finding')) {
        requests.push({ path, body: init?.body, key: new Headers(init?.headers).get('Idempotency-Key') });
        throw new TypeError('POST response lost');
      }
      return baseFetch(input, init);
    });
    function Route() {
      const [id, setId] = useState(S1_ID);
      return (
        <>
          <button type="button" onClick={() => setId(S2_ID)}>Other Survey</button>
          <SurveyResultsScreen surveyId={id} />
        </>
      );
    }
    const user = userEvent.setup();
    mountScreen(queryClient, <Route />);
    const outcomeKey = surveyKeys.outcomeRead(S1_ID);
    const submit = async (response: number, excerptId: string) => {
      const panel = await screen.findByTestId('survey-create-finding-draft');
      await user.click(within(panel).getByTestId(`survey-finding-response-${response}`));
      await user.click(within(panel).getByTestId(`survey-finding-excerpt-${excerptId}`));
      await user.click(within(panel).getByTestId('survey-create-finding-submit'));
      await within(panel).findByRole('alert');
    };
    await user.click(await screen.findByRole('button', { name: 'Finding 생성' }));
    await submit(0, EXCERPT_A1);
    expect(requests).toHaveLength(1);

    if (boundary === 'actor') {
      act(() => seedWarmSession(queryClient, outcomeSurvey, '33333333-3333-4333-8333-333333333333'));
    } else if (boundary === 'Survey') {
      await user.click(screen.getByRole('button', { name: 'Other Survey' }));
    } else if (boundary === 'personal access') {
      holder = false;
      await act(() => queryClient.invalidateQueries({ queryKey: outcomeKey }));
      expect(screen.queryByRole('button', { name: 'Finding 생성' })).toBeNull();
      holder = true;
      await act(() => queryClient.invalidateQueries({ queryKey: outcomeKey }));
    }
    if (boundary !== 'response') {
      await waitFor(() => expect(screen.queryByTestId('survey-create-finding-draft')).toBeNull());
      await user.click(await screen.findByRole('button', { name: 'Finding 생성' }));
    }
    await submit(boundary === 'response' ? 1 : 0, boundary === 'response' ? EXCERPT_B1 : EXCERPT_A1);
    expect(requests).toHaveLength(2);
    expect(requests[0]?.key).toBeTruthy();
    expect(requests[1]?.key).toBeTruthy();
    expect(requests[1]?.key).not.toBe(requests[0]?.key);
    if (boundary === 'response') {
      expect(requests[0]?.path).toContain(RESPONSE_A);
      expect(requests[1]?.path).toContain(RESPONSE_B);
    } else {
      expect(requests[1]?.path).toBe(requests[0]?.path);
      expect(requests[1]?.body).toBe(requests[0]?.body);
    }
  });

  it('deduplicates concurrent Outcome screens on one query, keeps content and draft visible during stable refocus, and handles overlapping observers and zero-observer abort/remount', async () => {
    const queryClient = createFeatureQueryClient();
    seedWarmSession(queryClient);

    let resultsDeferred: ReturnType<typeof createDeferred<Response>> | null = null;
    const aborts = { results: 0, followUp: 0 };

    const resultsFetch = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      init?.signal?.addEventListener('abort', () => {
        aborts.results += 1;
      });
      return resultsDeferred ? resultsDeferred.promise : Promise.resolve(json(holderResults));
    });
    const followUpFetch = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      init?.signal?.addEventListener('abort', () => {
        aborts.followUp += 1;
      });
      return Promise.resolve(json(holderFollowUp));
    });
    const baseFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input, init) => {
      const path = new URL(String(input), 'http://localhost').pathname;
      if (path === `/surveys/${S1_ID}`) return json(outcomeSurvey);
      if (path === `/surveys/${S1_ID}/results`) return resultsFetch(input, init);
      if (path === `/surveys/${S1_ID}/outcome-follow-up`) return followUpFetch(input, init);
      return baseFetch(input, init);
    });

    const user = userEvent.setup();
    const resultsView = mountScreen(queryClient, <SurveyResultsScreen surveyId={S1_ID} />);
    const followUpView = mountScreen(queryClient, <SurveyFollowUpScreen surveyId={S1_ID} />);

    expect(await screen.findByText('자주 사용')).toBeInTheDocument();
    expect(await screen.findByTestId('follow-up-row-4')).toBeInTheDocument();
    // Same-query deduplication across both Outcome screens.
    expect(resultsFetch).toHaveBeenCalledTimes(1);
    expect(followUpFetch).toHaveBeenCalledTimes(1);

    // Open and edit a decision reason draft while stable.
    await user.click(screen.getByRole('button', { name: '후속 조치 없음…' }));
    await user.type(await screen.findByTestId('follow-up-decision-reason'), '안정 복귀 중 입력');

    // Trigger stable tab return with deferred responses: content AND draft stay visible without flicker.
    resultsDeferred = createDeferred<Response>();
    triggerTabReturn();
    await waitFor(() => {
      expect(resultsFetch).toHaveBeenCalledTimes(2);
      expect(followUpFetch).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByText('자주 사용')).toBeInTheDocument();
    expect(screen.getByTestId('follow-up-row-4')).toBeInTheDocument();
    expect(screen.getByTestId('follow-up-decision-reason')).toHaveValue('안정 복귀 중 입력');

    // Continue editing draft while background refetch is still in flight.
    await user.type(screen.getByTestId('follow-up-decision-reason'), ' 계속');
    expect(screen.getByTestId('follow-up-decision-reason')).toHaveValue('안정 복귀 중 입력 계속');

    // Overlapping observer handoff: unmount Results while Follow-up stays mounted -> 0 aborts, 0 extra calls.
    resultsView.unmount();
    expect(aborts).toEqual({ results: 0, followUp: 0 });
    expect(resultsFetch).toHaveBeenCalledTimes(2);
    expect(followUpFetch).toHaveBeenCalledTimes(1);

    await act(async () => {
      resultsDeferred?.resolve(json(holderResults));
    });
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(screen.getByTestId('follow-up-decision-reason')).toHaveValue('안정 복귀 중 입력 계속');

    // Zero-observer abort & remount: start a pending refetch, unmount the last observer -> TanStack aborts the Results check.
    resultsDeferred = createDeferred<Response>();
    triggerTabReturn();
    await waitFor(() => {
      expect(resultsFetch).toHaveBeenCalledTimes(3);
      expect(followUpFetch).toHaveBeenCalledTimes(1);
    });
    followUpView.unmount();
    expect(aborts).toEqual({ results: 1, followUp: 0 });

    // Warm remount starts a clean Results check and renders agreed holder state.
    resultsDeferred = null;
    mountScreen(queryClient, <SurveyResultsScreen surveyId={S1_ID} />);
    expect(await screen.findByText('자주 사용')).toBeInTheDocument();
    expect(resultsFetch).toHaveBeenCalledTimes(4);
    expect(followUpFetch).toHaveBeenCalledTimes(1);
  });

  it('checks Results on either side of 60 seconds but pairs on an aged StrictMode route entry', async () => {
    const queryClient = createFeatureQueryClient();
    seedWarmSession(queryClient);
    const started = Date.now();
    let elapsed = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => started + elapsed);
    const resultsFetch = vi.fn(async () => json(holderResults));
    const followUpFetch = vi.fn(async () => json(holderFollowUp));
    installOutcomeTransport(resultsFetch, followUpFetch);

    const initial = mountScreen(queryClient, <SurveyResultsScreen surveyId={S1_ID} />, true);
    await screen.findByText('비밀 개인 발췌 A1');
    expect(resultsFetch).toHaveBeenCalledTimes(1);
    expect(followUpFetch).toHaveBeenCalledTimes(1);

    const finishRead = async (resultsCount: number, followUpCount: number) => {
      await waitFor(() => {
        expect(resultsFetch).toHaveBeenCalledTimes(resultsCount);
        expect(queryClient.isFetching({ queryKey: surveyKeys.outcomeRead(S1_ID) })).toBe(0);
      });
      expect(followUpFetch).toHaveBeenCalledTimes(followUpCount);
    };

    elapsed = 10_000;
    triggerTabReturn();
    await finishRead(2, 1);
    elapsed = 59_999;
    initial.unmount();
    const warm = mountScreen(queryClient, <SurveyFollowUpScreen surveyId={S1_ID} />, true);
    await finishRead(3, 1);
    expect(screen.getByTestId('follow-up-row-4')).toBeInTheDocument();

    elapsed = 60_001;
    triggerTabReturn();
    await finishRead(4, 1);
    warm.unmount();
    mountScreen(queryClient, <SurveyResultsScreen surveyId={S1_ID} />, true);
    await finishRead(5, 2);
    expect(screen.getByText('비밀 개인 발췌 A1')).toBeInTheDocument();
  });

  it('withholds a changed access immediately, runs a fresh pair, and supersedes a pending probe after a write', async () => {
    const queryClient = createFeatureQueryClient();
    seedWarmSession(queryClient);

    const probe = createDeferred<Response>();
    const pair = createDeferred<Response>();
    const postWrite = createDeferred<Response>();
    const resultsFetch = vi.fn<(_init?: RequestInit) => Promise<Response>>()
      .mockResolvedValueOnce(json(holderResults))
      .mockResolvedValueOnce(json(nonHolderResults))
      .mockImplementationOnce(() => pair.promise)
      .mockResolvedValueOnce(json(holderResults))
      .mockResolvedValueOnce(json(holderResults))
      .mockImplementationOnce(() => probe.promise)
      .mockImplementationOnce(() => postWrite.promise);
    const followUpFetch = vi.fn()
      .mockResolvedValueOnce(json(holderFollowUp))
      .mockResolvedValueOnce(json(nonHolderFollowUp))
      .mockResolvedValueOnce(json(holderFollowUp))
      .mockResolvedValueOnce(json(holderFollowUp));
    const write = vi.fn(async () => json({
      response_id: RESPONSE_A,
      resolution: 'no_follow_up',
      updated_at: '2026-09-22T00:00:00.000Z',
    }));
    installOutcomeTransport(resultsFetch, followUpFetch, write);
    mountScreen(queryClient, <SurveyFollowUpScreen surveyId={S1_ID} />);
    await screen.findByTestId('follow-up-row-4');
    expect(resultsFetch).toHaveBeenCalledTimes(1);
    expect(followUpFetch).toHaveBeenCalledTimes(1);

    triggerTabReturn();
    await waitFor(() => expect(resultsFetch).toHaveBeenCalledTimes(3));
    expect(followUpFetch).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(screen.queryByTestId('follow-up-row-4')).not.toBeInTheDocument());
    await act(async () => pair.resolve(json(nonHolderResults)));
    await screen.findByText('개인 응답 열람 권한이 필요합니다.');

    // Probe at regrant disagrees with the held non-holder payload.
    triggerTabReturn();
    await screen.findByTestId('follow-up-row-4');
    expect(resultsFetch).toHaveBeenCalledTimes(5);
    expect(followUpFetch).toHaveBeenCalledTimes(3);

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: '후속 조치 없음…' }));
    await user.type(screen.getByTestId('follow-up-decision-reason'), '검토를 마쳤습니다.');
    triggerTabReturn();
    await waitFor(() => expect(resultsFetch).toHaveBeenCalledTimes(6));
    expect(followUpFetch).toHaveBeenCalledTimes(3);
    const pendingSignal = resultsFetch.mock.calls[5]?.[0]?.signal;
    expect(pendingSignal?.aborted).toBe(false);

    await user.click(screen.getByRole('button', { name: '후속 조치 없음' }));
    await waitFor(() => expect(resultsFetch).toHaveBeenCalledTimes(7));
    expect(followUpFetch).toHaveBeenCalledTimes(4);
    expect(write).toHaveBeenCalledOnce();
    expect(pendingSignal?.aborted).toBe(true);
    await act(async () => {
      probe.resolve(json(nonHolderResults));
      postWrite.resolve(json(holderResults));
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByTestId('follow-up-row-4')).toBeInTheDocument();
    expect(resultsFetch).toHaveBeenCalledTimes(7);
    expect(followUpFetch).toHaveBeenCalledTimes(4);
  });

  it('keeps a newer denial across a pending Results-only success and coalesces repeated Retry into one fresh pair', async () => {
    const queryClient = createFeatureQueryClient();
    seedWarmSession(queryClient);
    const probe = createDeferred<Response>();
    const retry = createDeferred<Response>();
    const resultsFetch = vi.fn()
      .mockResolvedValueOnce(json(holderResults))
      .mockImplementationOnce(() => probe.promise)
      .mockImplementationOnce(() => retry.promise);
    const followUpFetch = vi.fn()
      .mockResolvedValueOnce(json(holderFollowUp))
      .mockResolvedValueOnce(json(holderFollowUp));
    installOutcomeTransport(resultsFetch, followUpFetch);
    function FetchStatus() {
      const fetching = useIsFetching({ queryKey: surveyKeys.outcomeRead(S1_ID) });
      return <span data-testid="outcome-transport">{fetching ? 'fetching' : 'idle'}</span>;
    }
    mountScreen(queryClient, <><SurveyResultsScreen surveyId={S1_ID} /><FetchStatus /></>);
    await screen.findByText('비밀 개인 발췌 A1');
    triggerTabReturn();
    await waitFor(() => expect(resultsFetch).toHaveBeenCalledTimes(2));
    expect(followUpFetch).toHaveBeenCalledTimes(1);

    act(() => recordSurveyReadDenialError(
      queryClient, S1_ID, new ApiError(403, { code: 'permission.denied', message: 'denied' }),
    ));
    await waitFor(() => expect(screen.getByTestId('outcome-transport')).toHaveTextContent('fetching'));
    const button = await screen.findByRole('button', { name: '다시 시도' });
    await act(async () => probe.resolve(json(holderResults)));
    await waitFor(() => expect(screen.getByTestId('outcome-transport')).toHaveTextContent('idle'));
    expect(screen.queryByText('비밀 개인 발췌 A1')).not.toBeInTheDocument();
    expect(followUpFetch).toHaveBeenCalledTimes(1);

    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(resultsFetch).toHaveBeenCalledTimes(3));
    expect(followUpFetch).toHaveBeenCalledTimes(2);
    await act(async () => retry.resolve(json(holderResults)));
    await screen.findByText('비밀 개인 발췌 A1');
    expect(resultsFetch).toHaveBeenCalledTimes(3);
    expect(followUpFetch).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['results', 'results-holder'],
    ['results', 'follow-up-holder'],
    ['follow-up', 'results-holder'],
    ['follow-up', 'follow-up-holder'],
  ] as const)(
    'hides retained holder content and draft immediately on %s route when first attempt disagrees (%s) before second pair settles, then renders agreed non-holder verbatim',
    async (route, mismatchDirection) => {
      const queryClient = createFeatureQueryClient();
      seedWarmSession(queryClient);

      let phase: 'initial-holder' | 'refetch-mismatch' = 'initial-holder';
      let attemptInRefetch = 0;
      const deferredSecondResults = createDeferred<Response>();
      const deferredSecondFollowUp = createDeferred<Response>();

      const resultsFetch = vi.fn(() => {
        if (phase === 'initial-holder') return Promise.resolve(json(holderResults));
        attemptInRefetch += 1;
        if (attemptInRefetch <= 2) {
          return Promise.resolve(
            json(mismatchDirection === 'results-holder' ? holderResults : nonHolderResults),
          );
        }
        return deferredSecondResults.promise;
      });
      const followUpFetch = vi.fn(() => {
        if (phase === 'initial-holder') return Promise.resolve(json(holderFollowUp));
        attemptInRefetch += 1;
        if (attemptInRefetch <= 2) {
          return Promise.resolve(
            json(mismatchDirection === 'results-holder' ? nonHolderFollowUp : holderFollowUp),
          );
        }
        return deferredSecondFollowUp.promise;
      });

      const baseFetch = globalThis.fetch;
      globalThis.fetch = vi.fn(async (input, init) => {
        const path = new URL(String(input), 'http://localhost').pathname;
        if (path === `/surveys/${S1_ID}`) return json(outcomeSurvey);
        if (path === `/surveys/${S1_ID}/results`) return resultsFetch();
        if (path === `/surveys/${S1_ID}/outcome-follow-up`) return followUpFetch();
        return baseFetch(input, init);
      });

      const user = userEvent.setup();
      mountScreen(
        queryClient,
        route === 'results' ? (
          <SurveyResultsScreen surveyId={S1_ID} />
        ) : (
          <SurveyFollowUpScreen surveyId={S1_ID} />
        ),
      );

      if (route === 'results') {
        expect(await screen.findByText('자주 사용')).toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'Finding 생성' }));
        await user.click(screen.getByTestId('survey-finding-response-0'));
        await user.click(screen.getByTestId(`survey-finding-excerpt-${EXCERPT_A1}`));
      } else {
        expect(await screen.findByTestId('follow-up-row-4')).toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: '후속 조치 없음…' }));
        await user.type(await screen.findByTestId('follow-up-decision-reason'), '어긋남 전 사유');
      }

      // A forced pair disagrees while the reconciliation pair is still pending.
      phase = 'refetch-mismatch';
      act(() => { void queryClient.invalidateQueries({ queryKey: surveyKeys.outcomeRead(S1_ID) }); });

      await waitFor(() => {
        expect(resultsFetch).toHaveBeenCalledTimes(3);
        expect(followUpFetch).toHaveBeenCalledTimes(3);
      });

      // Must be hidden BEFORE the second pair settles!
      expect(screen.queryByText('자주 사용')).not.toBeInTheDocument();
      expect(screen.queryByText('비밀 개인 발췌 A1')).not.toBeInTheDocument();
      expect(screen.queryByTestId('follow-up-row-4')).not.toBeInTheDocument();
      expect(screen.queryByTestId('survey-create-finding-draft')).not.toBeInTheDocument();
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(within(screen.getByTestId('survey-result-header')).queryByRole('link', { name: /후속 조치/ })).not.toBeInTheDocument();

      // Settle second pair as agreed non-holder.
      await act(async () => {
        deferredSecondResults.resolve(json(nonHolderResults));
        deferredSecondFollowUp.resolve(json(nonHolderFollowUp));
      });

      if (route === 'results') {
        expect(await screen.findByTestId(`survey-result-suppressed-${QUESTION_CHOICE_ID}`)).toBeInTheDocument();
        expect(screen.getByText('개인정보 보호 기준에 따라 발췌를 표시하지 않습니다.')).toBeInTheDocument();
        // Explicitly eligible non-holder Task action is preserved.
        expect(screen.getByRole('button', { name: 'Task 요청' })).toBeInTheDocument();
        expect(screen.queryByText('자주 사용')).not.toBeInTheDocument();
        expect(screen.queryByRole('link', { name: /후속 조치/ })).not.toBeInTheDocument();
      } else {
        expect(await screen.findByText('개인 응답 열람 권한이 필요합니다.')).toBeInTheDocument();
        expect(screen.queryByTestId('follow-up-row-4')).not.toBeInTheDocument();
      }
      expect(resultsFetch).toHaveBeenCalledTimes(3);
      expect(followUpFetch).toHaveBeenCalledTimes(3);
    },
  );

  it('bounds persistent disagreement to two calls per endpoint, projects unconfirmed state with non-holder aggregate rule, and recovers on retry or tab return', async () => {
    const queryClient = createFeatureQueryClient();
    seedWarmSession(queryClient);

    let resultsMode: 'holder' | 'non-holder' = 'holder';
    let followUpMode: 'holder' | 'non-holder' = 'non-holder';
    const resultsFetch = vi.fn(async () => json(resultsMode === 'holder' ? holderResults : nonHolderResults));
    const followUpFetch = vi.fn(async () => json(followUpMode === 'holder' ? holderFollowUp : nonHolderFollowUp));
    const baseFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input, init) => {
      const path = new URL(String(input), 'http://localhost').pathname;
      if (path === `/surveys/${S1_ID}`) return json(outcomeSurvey);
      if (path === `/surveys/${S1_ID}/results`) return resultsFetch();
      if (path === `/surveys/${S1_ID}/outcome-follow-up`) return followUpFetch();
      return baseFetch(input, init);
    });

    // Direction A: Results=holder, Follow-up=non-holder -> no aggregates, unconfirmed + one Retry.
    const viewA = mountScreen(
      queryClient,
      <>
        <SurveyResultsScreen surveyId={S1_ID} />
        <SurveyFollowUpScreen surveyId={S1_ID} />
      </>,
    );
    await waitFor(() => {
      expect(screen.getAllByText(SURVEY_RESULTS_COPY.personalAccessUnconfirmedTitle)).toHaveLength(2);
    });
    expect(resultsFetch).toHaveBeenCalledTimes(2);
    expect(followUpFetch).toHaveBeenCalledTimes(2);
    expect(screen.queryByText('자주 사용')).not.toBeInTheDocument();
    expect(screen.queryByText('비밀 개인 발췌 A1')).not.toBeInTheDocument();
    expect(screen.queryByTestId('follow-up-row-4')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Task 요청' })).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: '다시 시도' })).toHaveLength(2);

    // Direction B: Results=non-holder, Follow-up=holder -> non-holder Results supplies aggregates & eligible non-holder Task action alongside unconfirmed notice + one Retry.
    resultsMode = 'non-holder';
    followUpMode = 'holder';
    const [retryButton] = screen.getAllByRole('button', { name: '다시 시도' });
    if (!retryButton) throw new Error('Expected retry button');
    fireEvent.click(retryButton);
    await waitFor(() => {
      expect(resultsFetch).toHaveBeenCalledTimes(4);
      expect(followUpFetch).toHaveBeenCalledTimes(4);
    });
    expect(await screen.findByTestId(`survey-result-suppressed-${QUESTION_CHOICE_ID}`)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Task 요청' })).toBeInTheDocument();
    expect(screen.queryByText('비밀 개인 발췌 A1')).not.toBeInTheDocument();
    expect(screen.queryByTestId('follow-up-row-4')).not.toBeInTheDocument();
    expect(screen.getAllByText(SURVEY_RESULTS_COPY.personalAccessUnconfirmedTitle)).toHaveLength(2);

    // Recovery on FIRST tab return when re-granted.
    resultsMode = 'holder';
    followUpMode = 'holder';
    triggerTabReturn();
    expect(await screen.findByText('자주 사용')).toBeInTheDocument();
    expect(await screen.findByTestId('follow-up-row-4')).toBeInTheDocument();
    expect(resultsFetch).toHaveBeenCalledTimes(5);
    expect(followUpFetch).toHaveBeenCalledTimes(5);
    viewA.unmount();
  });

  it('keeps server aggregates on generic Follow-up 500 without excerpts, personal entry points, or actions, and treats unknown access as insufficient without retrying', async () => {
    const queryClient = createFeatureQueryClient();
    seedWarmSession(queryClient);

    let mode: 'follow-up-500' | 'unknown-access' | 'holder' = 'follow-up-500';
    const resultsFetch = vi.fn(async () => {
      if (mode === 'unknown-access') {
        const { personal_response_access: _omitted, ...unknown } = holderResults;
        return json(unknown);
      }
      return json(holderResults);
    });
    const followUpFetch = vi.fn(async () => {
      if (mode === 'follow-up-500') return json({ code: 'internal.unexpected', message: 'boom' }, 500);
      return json(holderFollowUp);
    });
    const baseFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input, init) => {
      const path = new URL(String(input), 'http://localhost').pathname;
      if (path === `/surveys/${S1_ID}`) return json(outcomeSurvey);
      if (path === `/surveys/${S1_ID}/results`) return resultsFetch();
      if (path === `/surveys/${S1_ID}/outcome-follow-up`) return followUpFetch();
      if (path === `/findings/${FINDING_ID}`) return json(findingDetail);
      return baseFetch(input, init);
    });

    const user = userEvent.setup();
    mountScreen(queryClient, <SurveyResultsScreen surveyId={S1_ID} />);

    // Generic Follow-up 500: server aggregates visible (including holder aggregates), no excerpts, no personal entry points, no actions.
    expect(await screen.findByText('자주 사용')).toBeInTheDocument();
    expect(screen.queryByText('비밀 개인 발췌 A1')).not.toBeInTheDocument();
    expect(screen.queryByTestId('survey-result-next-actions')).not.toBeInTheDocument();
    expect(screen.queryByTestId('outcome-follow-up-callout')).not.toBeInTheDocument();
    expect(screen.queryByTestId('survey-personal-access-callout')).not.toBeInTheDocument();
    expect(within(screen.getByTestId('survey-result-header')).queryByRole('link', { name: /후속 조치/ })).not.toBeInTheDocument();
    expect(resultsFetch).toHaveBeenCalledTimes(1);
    expect(followUpFetch).toHaveBeenCalledTimes(1);

    // Recover to holder, open Request Task host, then return unknown access -> hides everything including portaled host, no Attempt 2.
    mode = 'holder';
    await user.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(await screen.findByText('비밀 개인 발췌 A1')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Task 요청' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Task 요청' })).toBeDisabled());

    mode = 'unknown-access';
    triggerTabReturn();
    expect(await screen.findByText(SURVEY_RESULTS_COPY.personalAccessUnconfirmedTitle)).toBeInTheDocument();
    expect(screen.queryByText('자주 사용')).not.toBeInTheDocument();
    expect(screen.queryByText('비밀 개인 발췌 A1')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Task 요청' })).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    // Unknown access triggers a fresh pair after the probe, with no reconciliation.
    expect(resultsFetch).toHaveBeenCalledTimes(4);
    expect(followUpFetch).toHaveBeenCalledTimes(3);
  });

  it('preserves user-only Finding draft across Results/Follow-up 500 and discards on denial, first-attempt disagreement even if second recovers, survey switch, and actor change', async () => {
    const queryClient = createFeatureQueryClient();
    seedWarmSession(queryClient, outcomeSurvey);
    seedWarmSession(queryClient, secondOutcomeSurvey);

    let mode:
      | 'holder'
      | 'results-500'
      | 'follow-up-500'
      | 'holder-partial'
      | 'denied-403'
      | 'transient-mismatch-recovers'
      | 'non-holder' = 'holder';
    let mismatchCalls = 0;

    const baseFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input, init) => {
      const path = new URL(String(input), 'http://localhost').pathname;
      if (path === `/surveys/${S1_ID}`) return json(outcomeSurvey);
      if (path === `/surveys/${S2_ID}`) return json(secondOutcomeSurvey);
      if (path === `/surveys/${S2_ID}/results`) return json({ ...holderResults, survey_id: S2_ID });
      if (path === `/surveys/${S2_ID}/outcome-follow-up`) return json({ ...holderFollowUp, survey_id: S2_ID });
      if (path === `/surveys/${S1_ID}/results`) {
        if (mode === 'results-500') return json({ code: 'internal.unexpected', message: '500' }, 500);
        if (mode === 'denied-403') return json({ code: 'permission.denied', message: 'denied' }, 403);
        if (mode === 'non-holder') return json(nonHolderResults);
        if (mode === 'holder-partial') {
          return json({
            ...holderResults,
            questions: holderResults.questions.map((question) =>
              question.kind === 'text'
                ? {
                    ...question,
                    excerpts: [
                      { id: EXCERPT_A1, text: '비밀 개인 발췌 A1', response_id: RESPONSE_A },
                      { id: EXCERPT_B1, text: '비밀 개인 발췌 B1', response_id: RESPONSE_B },
                    ],
                  }
                : question,
            ),
          });
        }
        return json(holderResults);
      }
      if (path === `/surveys/${S1_ID}/outcome-follow-up`) {
        if (mode === 'follow-up-500') return json({ code: 'internal.unexpected', message: '500' }, 500);
        if (mode === 'non-holder') return json(nonHolderFollowUp);
        if (mode === 'transient-mismatch-recovers') {
          mismatchCalls += 1;
          return json(mismatchCalls === 1 ? nonHolderFollowUp : holderFollowUp);
        }
        return json(holderFollowUp);
      }
      return baseFetch(input, init);
    });

    const user = userEvent.setup();
    const view = mountScreen(queryClient, <SurveyResultsScreen surveyId={S1_ID} />);
    expect(await screen.findByText('자주 사용')).toBeInTheDocument();

    // Open Finding draft and make user selections.
    await user.click(screen.getByRole('button', { name: 'Finding 생성' }));
    await user.click(screen.getByTestId('survey-finding-response-0'));
    await user.click(screen.getByTestId(`survey-finding-excerpt-${EXCERPT_A1}`));
    await user.click(screen.getByTestId(`survey-finding-excerpt-${EXCERPT_A2}`));
    await user.click(screen.getByTestId('survey-finding-severity'));
    await user.click(await screen.findByRole('option', { name: '높음' }));

    // 1. Generic Results 500 withholds source controls; recovery filters removed EXCERPT_A2.
    mode = 'results-500';
    triggerTabReturn();
    expect(await screen.findByText('결과를 불러오지 못했습니다.')).toBeInTheDocument();
    expect(screen.getByTestId('survey-create-finding-draft')).toBeInTheDocument();
    expect(screen.getByTestId('survey-create-finding-submit')).toBeDisabled();

    mode = 'holder-partial';
    await user.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(await screen.findByTestId('survey-create-finding-draft')).toBeInTheDocument();
    expect(screen.getByTestId(`survey-finding-excerpt-${EXCERPT_A1}`)).toBeChecked();
    expect(screen.queryByTestId(`survey-finding-excerpt-${EXCERPT_A2}`)).not.toBeInTheDocument();
    expect(screen.getByTestId('survey-finding-severity')).toHaveTextContent('높음');

    // 2. Generic Follow-up 500 withholds source controls while keeping aggregates; recovery restores draft.
    mode = 'follow-up-500';
    act(() => { void queryClient.invalidateQueries({ queryKey: surveyKeys.outcomeRead(S1_ID) }); });
    expect(await screen.findByTestId('survey-follow-up-unavailable-notice')).toBeInTheDocument();
    expect(screen.getByText('자주 사용')).toBeInTheDocument();
    expect(screen.getByTestId('survey-create-finding-draft')).toBeInTheDocument();
    expect(screen.getByTestId('survey-create-finding-submit')).toBeDisabled();

    mode = 'holder';
    await user.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(await screen.findByTestId('survey-create-finding-draft')).toBeInTheDocument();
    expect(screen.getByTestId(`survey-finding-excerpt-${EXCERPT_A1}`)).toBeChecked();
    expect(screen.getByTestId('survey-finding-severity')).toHaveTextContent('높음');

    // 3. First-attempt disagreement discards draft EVEN WHEN the second attempt recovers immediately!
    mode = 'transient-mismatch-recovers';
    mismatchCalls = 0;
    act(() => { void queryClient.invalidateQueries({ queryKey: surveyKeys.outcomeRead(S1_ID) }); });
    await waitFor(() => expect(mismatchCalls).toBe(2));
    expect(await screen.findByText('자주 사용')).toBeInTheDocument();
    expect(screen.queryByTestId('survey-create-finding-draft')).not.toBeInTheDocument();

    // 4. Explicit 403 denial discards draft even after recovery.
    mode = 'holder';
    await user.click(screen.getByRole('button', { name: 'Finding 생성' }));
    await user.click(screen.getByTestId('survey-finding-response-0'));
    await user.click(screen.getByTestId(`survey-finding-excerpt-${EXCERPT_A1}`));
    mode = 'denied-403';
    triggerTabReturn();
    expect(await screen.findByText('설문 결과')).toBeInTheDocument();
    mode = 'holder';
    await user.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(await screen.findByText('자주 사용')).toBeInTheDocument();
    expect(screen.queryByTestId('survey-create-finding-draft')).not.toBeInTheDocument();

    // 5. Explicit access loss (non-holder) discards draft even after re-grant.
    await user.click(screen.getByRole('button', { name: 'Finding 생성' }));
    await user.click(screen.getByTestId('survey-finding-response-0'));
    mode = 'non-holder';
    triggerTabReturn();
    expect(await screen.findByTestId(`survey-result-suppressed-${QUESTION_CHOICE_ID}`)).toBeInTheDocument();
    mode = 'holder';
    triggerTabReturn();
    expect(await screen.findByText('자주 사용')).toBeInTheDocument();
    expect(screen.queryByTestId('survey-create-finding-draft')).not.toBeInTheDocument();

    // 6. Actor identity change discards draft.
    await user.click(screen.getByRole('button', { name: 'Finding 생성' }));
    await user.click(screen.getByTestId('survey-finding-response-0'));
    act(() => {
      seedWarmSession(queryClient, outcomeSurvey, '33333333-3333-4333-8333-333333333333');
    });
    await waitFor(() => expect(screen.queryByTestId('survey-create-finding-draft')).not.toBeInTheDocument());

    // 7. Survey ID switch discards draft.
    await user.click(screen.getByRole('button', { name: 'Finding 생성' }));
    await user.click(screen.getByTestId('survey-finding-response-0'));
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <HostSeamProvider value={seam}>
          <SurveyResultsScreen surveyId={S2_ID} />
        </HostSeamProvider>
      </QueryClientProvider>,
    );
    expect(await screen.findByText('자주 사용')).toBeInTheDocument();
    expect(screen.queryByTestId('survey-create-finding-draft')).not.toBeInTheDocument();
  });

  it('preserves Follow-up Finding draft and mark/reopen decision reasons through network failure and discards on cancel, close, denial, and disagreement', async () => {
    const queryClient = createFeatureQueryClient();
    seedWarmSession(queryClient, outcomeSurvey);

    let mode: 'holder' | 'network-error' | 'holder-partial' | 'mismatch' | 'denied-403' = 'holder';
    const baseFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input, init) => {
      const path = new URL(String(input), 'http://localhost').pathname;
      if (path === `/surveys/${S1_ID}`) return json(outcomeSurvey);
      if (path === `/surveys/${S1_ID}/results`) {
        if (mode === 'network-error') throw new TypeError('Failed to fetch');
        if (mode === 'denied-403') return json({ code: 'permission.denied', message: 'denied' }, 403);
        if (mode === 'mismatch') return json(nonHolderResults);
        if (mode === 'holder-partial') {
          return json({
            ...holderResults,
            questions: holderResults.questions.map((question) =>
              question.kind === 'text'
                ? {
                    ...question,
                    excerpts: [{ id: EXCERPT_A1, text: '비밀 개인 발췌 A1', response_id: RESPONSE_A }],
                  }
                : question,
            ),
          });
        }
        return json(holderResults);
      }
      if (path === `/surveys/${S1_ID}/outcome-follow-up`) return json(holderFollowUp);
      return baseFetch(input, init);
    });

    const user = userEvent.setup();
    mountScreen(queryClient, <SurveyFollowUpScreen surveyId={S1_ID} />);
    await screen.findByTestId('follow-up-row-4');

    // Follow-up Finding draft survives network error and filters removed excerpts.
    await user.click(screen.getByRole('button', { name: 'Finding 생성' }));
    await user.click(screen.getByTestId(`survey-finding-excerpt-${EXCERPT_A1}`));
    await user.click(screen.getByTestId(`survey-finding-excerpt-${EXCERPT_A2}`));
    await user.click(screen.getByTestId('survey-finding-severity'));
    await user.click(await screen.findByRole('option', { name: '높음' }));

    mode = 'network-error';
    triggerTabReturn();
    expect(await screen.findByText('후속 검토를 불러오지 못했습니다.')).toBeInTheDocument();
    expect(screen.getByTestId('survey-create-finding-draft')).toBeInTheDocument();
    expect(screen.getByTestId('survey-create-finding-submit')).toBeDisabled();

    mode = 'holder-partial';
    await user.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(await screen.findByTestId('survey-create-finding-draft')).toBeInTheDocument();
    expect(screen.getByTestId(`survey-finding-excerpt-${EXCERPT_A1}`)).toBeChecked();
    expect(screen.queryByTestId(`survey-finding-excerpt-${EXCERPT_A2}`)).not.toBeInTheDocument();
    expect(screen.getByTestId('survey-finding-severity')).toHaveTextContent('높음');

    // Mark decision reason survives network error and clears on cancel.
    await user.click(screen.getByRole('button', { name: '후속 조치 없음…' }));
    await user.type(await screen.findByTestId('follow-up-decision-reason'), '네트워크 오류 전 사유');
    mode = 'network-error';
    triggerTabReturn();
    expect(await screen.findByText('후속 검토를 불러오지 못했습니다.')).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByTestId('follow-up-decision-reason')).toHaveValue('네트워크 오류 전 사유');

    mode = 'holder';
    await user.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(await screen.findByTestId('follow-up-mark-dialog')).toBeInTheDocument();
    expect(screen.getByTestId('follow-up-decision-reason')).toHaveValue('네트워크 오류 전 사유');
    await user.click(screen.getByRole('button', { name: '취소' }));
    // The typed reason is asked about first (#4801).
    await user.click(await screen.findByRole('button', { name: '버리기' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    // Reopen reason on response #7 survives network error and clears on disagreement.
    await user.click(screen.getByRole('button', { name: '후속 없음 1' }));
    await screen.findByTestId('follow-up-row-7');
    await user.click(screen.getByRole('button', { name: '다시 열기…' }));
    await user.type(await screen.findByTestId('follow-up-decision-reason'), '다시 열기 사유 유지');

    mode = 'network-error';
    triggerTabReturn();
    expect(await screen.findByText('후속 검토를 불러오지 못했습니다.')).toBeInTheDocument();
    mode = 'holder';
    await user.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(await screen.findByTestId('follow-up-reopen-dialog')).toBeInTheDocument();
    expect(screen.getByTestId('follow-up-decision-reason')).toHaveValue('다시 열기 사유 유지');

    mode = 'mismatch';
    act(() => { void queryClient.invalidateQueries({ queryKey: surveyKeys.outcomeRead(S1_ID) }); });
    expect(await screen.findByText(SURVEY_RESULTS_COPY.personalAccessUnconfirmedTitle)).toBeInTheDocument();
    mode = 'holder';
    await user.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(await screen.findByTestId('follow-up-row-4')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    // 403 denial clears decision reason.
    await user.click(screen.getByRole('button', { name: '후속 조치 없음…' }));
    await user.type(await screen.findByTestId('follow-up-decision-reason'), '403 전 사유');
    mode = 'denied-403';
    triggerTabReturn();
    expect(await screen.findByText('설문 결과를 볼 권한이 없습니다.')).toBeInTheDocument();
    mode = 'holder';
    await user.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(await screen.findByTestId('follow-up-row-4')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    // Closing detail panel clears inline Finding draft.
    await user.click(screen.getByRole('button', { name: 'Finding 생성' }));
    await user.click(screen.getByTestId(`survey-finding-excerpt-${EXCERPT_A1}`));
    await user.click(screen.getByRole('button', { name: '패널 닫기' }));
    expect(screen.queryByTestId('survey-create-finding-draft')).not.toBeInTheDocument();
    await user.click(screen.getByTestId('follow-up-row-4'));
    expect(screen.queryByTestId('survey-create-finding-draft')).not.toBeInTheDocument();
  });

  it('keeps Discovery surveys isolated on their single Results-only query without calling outcome-follow-up', async () => {
    const queryClient = createFeatureQueryClient();
    seedWarmSession(queryClient, discoverySurvey);

    const resultsFetch = vi.fn(async () => json(holderResults));
    const followUpFetch = vi.fn(async () => json(holderFollowUp));
    const baseFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input, init) => {
      const path = new URL(String(input), 'http://localhost').pathname;
      if (path === `/surveys/${S1_ID}`) return json(discoverySurvey);
      if (path === `/surveys/${S1_ID}/results`) return resultsFetch();
      if (path === `/surveys/${S1_ID}/outcome-follow-up`) return followUpFetch();
      return baseFetch(input, init);
    });

    mountScreen(queryClient, <SurveyResultsScreen surveyId={S1_ID} />);
    expect(await screen.findByText('자주 사용')).toBeInTheDocument();
    expect(screen.getByText('비밀 개인 발췌 A1')).toBeInTheDocument();
    expect(resultsFetch).toHaveBeenCalledTimes(1);
    expect(followUpFetch).toHaveBeenCalledTimes(0);

    triggerTabReturn();
    await waitFor(() => expect(resultsFetch).toHaveBeenCalledTimes(2));
    expect(followUpFetch).toHaveBeenCalledTimes(0);
    expect(queryClient.getQueryState(surveyKeys.results(S1_ID))?.status).toBe('success');
  });
});

const editorCases = [
  { editor: 'mark', route: 'Follow-up', operation: 'mark-no-follow-up', open: '후속 조치 없음…', submit: '후속 조치 없음', id: RESPONSE_A },
  { editor: 'reopen', route: 'Follow-up', operation: 'reopen-follow-up', open: '다시 열기…', submit: '다시 열기', id: RESPONSE_B },
  ...(['Results', 'Discovery', 'Follow-up'] as const).map((route) => ({
    editor: `Finding in ${route}`, route, operation: 'create-finding', open: 'Finding 생성',
    submit: '선택한 응답으로 Finding 생성', id: RESPONSE_A,
  })),
] as const;

const outcomeResultsFinding = editorCases.find((spec) => spec.editor === 'Finding in Results');
if (!outcomeResultsFinding) throw new Error('Missing Outcome Results Finding fixture');

type LatestRead = 'offers action' | 'removes action' | 'omits response';

function filterApprovedExcerpts(results: SurveyResultDto, isActive: (id: string) => boolean): SurveyResultDto {
  return {
    ...results,
    questions: results.questions.map((question) => question.visibility === 'visible' && question.kind === 'text' ? {
      ...question,
      excerpts: question.excerpts.filter((excerpt) => isActive(excerpt.id)),
    } : question),
  };
}

function mountWriteCase(
  spec: typeof editorCases[number],
  failure: 'Results 500' | 'Follow-up 500' | 'network' = 'Results 500',
  selectionMode: 'controlled' | 'standalone' | 'editor' = 'controlled',
  { inlineDetail = false, approvedExcerptIds }: { inlineDetail?: boolean; approvedExcerptIds?: string[] } = {},
) {
  const client = createFeatureQueryClient();
  const survey = spec.route === 'Discovery' ? discoverySurvey : outcomeSurvey;
  seedWarmSession(client, survey);
  let read: 'holder' | 'failed' | 'non-holder' = 'holder';
  const post = createDeferred<Response>();
  let replacementPost: ReturnType<typeof createDeferred<Response>> | undefined;
  const requests: { path: string; body: RequestInit['body']; key: string | null }[] = [];
  let responseId: string = spec.id;
  let changeSelection: ((id: string | null) => void) | undefined;
  let changeSurvey: ((id: string) => void) | undefined;
  let followUp: OutcomeFollowUpReadDto = holderFollowUp;
  let results: SurveyResultDto = approvedExcerptIds
    ? filterApprovedExcerpts(holderResults, (id) => approvedExcerptIds.includes(id))
    : holderResults;
  const reads = { results: 0, followUp: 0 };
  const queryKey = spec.route === 'Discovery' ? surveyKeys.results(S1_ID) : surveyKeys.outcomeRead(S1_ID);
  const onSelect = vi.fn();
  const notify = vi.spyOn(seam, 'notify');
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  const baseFetch = globalThis.fetch;
  globalThis.fetch = vi.fn(async (input, init) => {
    const path = new URL(String(input), 'http://localhost').pathname;
    if (path === `/surveys/${S1_ID}`) return json(survey);
    if (path === `/surveys/${S2_ID}`) return json(secondOutcomeSurvey);
    if (path === `/surveys/${S2_ID}/results`) return json({ ...holderResults, survey_id: S2_ID });
    if (path === `/surveys/${S2_ID}/outcome-follow-up`) return json({ ...holderFollowUp, survey_id: S2_ID });
    if (path === `/surveys/${S1_ID}/results`) {
      reads.results++;
      if (read === 'failed' && failure !== 'Follow-up 500') {
        if (failure === 'network') throw new TypeError('GET response lost');
        return json({ code: 'internal.unexpected', message: '500' }, 500);
      }
      return json(read === 'non-holder' ? nonHolderResults : results);
    }
    if (path === `/surveys/${S1_ID}/outcome-follow-up`) {
      reads.followUp++;
      if (read === 'failed' && failure === 'Follow-up 500') {
        return json({ code: 'internal.unexpected', message: '500' }, 500);
      }
      return json(read === 'non-holder' ? nonHolderFollowUp : followUp);
    }
    if (path === `/survey-responses/${responseId}/${spec.operation}`) {
      requests.push({ path, body: init?.body, key: new Headers(init?.headers).get('Idempotency-Key') });
      if (requests.length === 1) return post.promise;
      if (requests.length === 2 && replacementPost) return replacementPost.promise;
      throw new TypeError('POST response lost');
    }
    return baseFetch(input, init);
  });
  const finding = spec.operation === 'create-finding';
  const reason = () => screen.getByTestId('follow-up-decision-reason');
  const excerpt = () => screen.getByTestId(`survey-finding-excerpt-${responseId === RESPONSE_A ? EXCERPT_A1 : EXCERPT_B1}`);
  const editorTestId = finding ? 'survey-create-finding-draft' : 'follow-up-decision-reason';
  const editor = () => screen.queryByTestId(editorTestId);
  const currentEditor = () => screen.getByTestId(editorTestId);
  const submit = () => finding
    ? screen.getByTestId('survey-create-finding-submit')
    : within(screen.getByRole('dialog')).getByRole('button', { name: spec.submit });
  const user = userEvent.setup();
  function ControlledFollowUp() {
    const [selectedId, setSelectedId] = useState<string | null>(spec.id);
    useLayoutEffect(() => { changeSelection = setSelectedId; }, []);
    return (
      <SurveyFollowUpScreen
        selection={{ selectedId, onSelect: (id) => { onSelect(id); setSelectedId(id); } }}
        renderDetail={inlineDetail ? (parts) => <aside>{parts.body}</aside> : undefined}
        surveyId={S1_ID}
      />
    );
  }
  function ResultsRoute() {
    const [surveyId, setSurveyId] = useState(S1_ID);
    useLayoutEffect(() => { changeSurvey = setSurveyId; }, []);
    return <SurveyResultsScreen surveyId={surveyId} />;
  }
  mountScreen(client, spec.route !== 'Follow-up' ? <ResultsRoute />
    : selectionMode === 'controlled' ? <ControlledFollowUp /> : <SurveyFollowUpScreen surveyId={S1_ID} />);
  async function open(input = '재시도 사유') {
    if (selectionMode === 'standalone') {
      await user.click(await screen.findByRole('button', { name: spec.editor === 'reopen' ? '후속 없음 1' : '미해소 1' }));
    }
    await user.click(await screen.findByRole('button', { name: spec.open }));
    if (finding) {
      if (spec.route !== 'Follow-up') await user.click(screen.getByTestId(`survey-finding-response-${responseId === RESPONSE_A ? 0 : 1}`));
      await user.click(excerpt());
    } else {
      await user.type(reason(), input);
    }
  }
  function changeScope(scope: 'actor' | 'response' | 'draft') {
    act(() => {
      if (scope === 'actor') {
        seedWarmSession(client, survey, '22222222-2222-4222-8222-222222222223');
      }
      if (scope === 'response') {
        responseId = spec.id === RESPONSE_A ? RESPONSE_B : RESPONSE_A;
        const source = holderFollowUp.items.find((item) => item.response_id === spec.id);
        if (!source) throw new Error('Missing response fixture');
        followUp = { ...holderFollowUp, items: [{ ...source, response_id: responseId }] };
        changeSelection?.(responseId);
      }
    });
  }
  async function submitFirst() {
    await open();
    await user.click(submit());
    await waitFor(() => expect(requests).toHaveLength(1));
  }
  async function changeRead(next: typeof read) {
    read = next;
    if (next === 'holder' && screen.queryByRole('button', { name: '다시 시도' })) {
      await user.click(screen.getByRole('button', { name: '다시 시도' }));
    } else if (next === 'failed' && failure === 'Follow-up 500') {
      await act(() => client.invalidateQueries({ queryKey: surveyKeys.outcomeRead(S1_ID) }));
    } else {
      triggerTabReturn();
    }
    if (next === 'failed') {
      let message = '결과를 불러오지 못했습니다.';
      if (spec.route === 'Follow-up') message = '후속 검토를 불러오지 못했습니다.';
      else if (failure === 'Follow-up 500') message = SURVEY_RESULTS_COPY.followUpStatusUnavailableNotice;
      await screen.findByText(message);
    } else if (next === 'holder') {
      if (spec.route === 'Follow-up') {
        await screen.findByTestId(spec.editor === 'reopen' ? 'follow-up-row-7' : 'follow-up-row-4');
      } else {
        await screen.findByText('자주 사용');
      }
    } else {
      await waitFor(() => expect(editor()).toBeNull());
      await waitFor(() => expect(client.isFetching()).toBe(0));
      expect(onSelect).not.toHaveBeenCalled();
    }
  }
  async function settle(outcome: 'success' | '409' | 'lost response') {
    await act(async () => {
      if (outcome === 'lost response') post.reject(new TypeError('POST response lost'));
      else if (outcome === '409') {
        post.resolve(json({ code: 'conflict.idempotency_key_reuse', message: 'wrong key' }, 409));
      } else {
        post.resolve(json(finding ? findingDetail : {
          response_id: spec.id,
          resolution: spec.editor === 'mark' ? 'no_follow_up' : 'open',
          updated_at: '2026-09-23T00:00:00.000Z',
        }, finding ? 201 : 200));
      }
    });
    await waitFor(() => expect(client.getMutationCache().getAll()[0]?.state.status)
      .toBe(outcome === 'success' ? 'success' : 'error'));
  }
  async function feedback(outcome: Parameters<typeof settle>[0]) {
    if (outcome === 'success') {
      let message = 'Finding 생성 완료: FND-77';
      if (spec.editor === 'mark') message = '후속 조치 없음으로 기록했습니다.';
      if (spec.editor === 'reopen') message = '후속 조치를 다시 열었습니다.';
      await waitFor(() => expect(notify).toHaveBeenCalledWith({ tone: 'success', message }));
      if (spec.route === 'Follow-up' && selectionMode === 'controlled') {
        await waitFor(() => expect(onSelect).toHaveBeenCalledExactlyOnceWith(null));
      }
      await waitFor(() => expect(editor()).toBeNull());
    } else if (finding) {
      expect(await within(currentEditor()).findByRole('alert')).toHaveTextContent(outcome === '409'
        ? '요청 키가 만료되었습니다. 다시 시도해 주세요.'
        : spec.route === 'Follow-up' ? SURVEY_RESULTS_COPY.followUpFindingUnknown.ko : '일시적 오류가 발생했습니다.');
    } else {
      await screen.findByText(outcome === '409'
        ? '요청 키가 만료되었습니다. 다시 시도해 주세요.' : '요청을 처리하지 못했습니다.');
    }
  }
  function publish(projection: LatestRead) {
    const items = holderFollowUp.items.flatMap((item): NonNullable<OutcomeFollowUpReadDto['items']> => {
      if (item.response_id !== spec.id) {
        return [item.resolution === 'no_follow_up' ? {
          ...item, next_actions: [{ id: 'reopen_follow_up', availability: 'allowed' }],
        } : item];
      }
      if (projection === 'omits response') return [];
      const updated = { ...item, low_answers: item.low_answers.map((answer) => ({ ...answer, question_label: '최신 평점' })) };
      if (projection === 'offers action') return [updated];
      const decision = { reason: '재시도 사유', updated_at: '2026-09-23T00:00:00.000Z' };
      if (spec.editor === 'mark') return [{
        ...updated, resolution: 'no_follow_up', decision: { ...decision, state: 'no_follow_up' },
        next_actions: [{ id: 'reopen_follow_up', availability: 'allowed' }],
      }];
      if (spec.editor === 'reopen') return [{
        ...updated, resolution: 'open', decision: { ...decision, state: 'reopened' },
        next_actions: [{ id: 'create_finding', availability: 'allowed' }, { id: 'mark_no_follow_up', availability: 'allowed' }],
      }];
      return [{
        ...updated, resolution: 'finding', finding: { id: FINDING_ID, display_id: 'FND-77', status: 'active' },
        next_actions: [],
      }];
    });
    followUp = { ...holderFollowUp, items, follow_up_needed: items.some((item) => item.resolution === 'open') };
    results = {
      ...holderResults,
      next_actions: holderResults.next_actions.map((action) =>
        projection === 'removes action' && action.id === 'create_finding'
          ? { ...action, availability: 'blocked_requestable', requestable_permission: { permission: 'finding.manage', managed_system_id: MS_1 } }
          : action),
      questions: holderResults.questions.map((question) => question.kind === 'choice'
        ? { ...question, option_buckets: question.option_buckets.map((bucket) =>
            bucket.key === 'often' ? { ...bucket, label: '최신 집계' } : bucket) }
        : { ...question, excerpts: question.excerpts.filter((excerpt) =>
            projection !== 'omits response' || excerpt.response_id !== spec.id) }),
    };
  }
  async function refresh(viaRetry = false) {
    read = 'holder';
    if (viaRetry) {
      const before = reads.results;
      await user.click(screen.getByRole('button', { name: '다시 시도' }));
      await waitFor(() => expect(reads.results).toBeGreaterThan(before));
      await waitFor(() => expect(client.getQueryState(queryKey)?.status).toBe('success'));
    } else {
      await act(() => client.invalidateQueries({ queryKey, exact: true }));
    }
    await waitFor(() => expect(client.isFetching({ queryKey })).toBe(0));
  }

  function deferReplacement() {
    const replacement = createDeferred<Response>();
    replacementPost = replacement;
    return () => act(async () => replacement.reject(new TypeError('POST response lost')));
  }

  return {
    deferReplacement,
    withdrawClassification: () => {
      followUp = { ...holderFollowUp, classifiable: false, follow_up_needed: false, items: [] };
      return refresh();
    },
    omitFollowUpResponses: () => {
      followUp = { ...holderFollowUp, follow_up_needed: false, items: [] };
      return refresh();
    },
    withdrawApproval: () => {
      results = filterApprovedExcerpts(results, (id) => id !== EXCERPT_A1);
      return refresh();
    },
    postStatus: () => client.getMutationCache().getAll()[0]?.state.status,
    user, submit, open, submitFirst, changeScope, changeRead, settle, feedback, excerpt,
    reason, editor, currentEditor, requests, onSelect, notify, invalidate, publish, refresh, reads,
    switchSurvey: () => act(() => changeSurvey?.(S2_ID)),
  };
}

describe('Guarded Follow-up Finding creation', () => {
  async function openDraft(post: () => Promise<Response>) {
    const client = createFeatureQueryClient();
    seedWarmSession(client);
    const baseFetch = globalThis.fetch;
    const posts = vi.fn(post);
    globalThis.fetch = vi.fn(async (input, init) => {
      const path = new URL(String(input), 'http://localhost').pathname;
      if (path === `/surveys/${S1_ID}`) return json(outcomeSurvey);
      if (path === `/surveys/${S1_ID}/results`) return json(holderResults);
      if (path === `/surveys/${S1_ID}/outcome-follow-up`) return json(holderFollowUp);
      if (path === `/survey-responses/${RESPONSE_A}/create-finding`) return posts();
      return baseFetch(input, init);
    });
    const user = userEvent.setup();
    mountScreen(client, <SurveyFollowUpScreen surveyId={S1_ID} />);
    await user.click(await screen.findByRole('button', { name: 'Finding 생성' }));
    await user.click(screen.getByTestId(`survey-finding-excerpt-${EXCERPT_A1}`));
    return { client, posts, user };
  }

  it('does not send a draft that was cancelled without a connection once the connection returns', async () => {
    const { client, posts, user } = await openDraft(async () => {
      if (!onlineManager.isOnline()) throw new TypeError('offline');
      return json(findingDetail, 201);
    });
    try {
      act(() => onlineManager.setOnline(false));
      await user.click(screen.getByTestId('survey-create-finding-submit'));
      await user.click(screen.getByRole('button', { name: '취소' }));
      await waitFor(() => expect(client.isMutating()).toBe(0));
      const sent = posts.mock.calls.length;
      await act(async () => { onlineManager.setOnline(true); await Promise.resolve(); });
      await waitFor(() => expect(client.isFetching()).toBe(0));
      expect(posts).toHaveBeenCalledTimes(sent);
    } finally { act(() => onlineManager.setOnline(true)); }
  });

  it('says that a response no longer needs follow-up instead of calling it handled', async () => {
    const { user } = await openDraft(async () => json({
      code: 'conflict.stale_write', message: 'stale', detail: { failure_code: 'action_no_longer_available' },
    }, 409));
    await user.click(screen.getByTestId('survey-create-finding-submit'));
    expect(await screen.findByText('이 응답은 더 이상 후속 조치 대상이 아닙니다.')).toBeInTheDocument();
  });

  it.each(['committed', 'uncommitted', '409', '429', 'unreadable'] as const)(
    'refreshes both reads after a %s answer and follows the refreshed resolution',
    async (outcome) => {
      const client = createFeatureQueryClient();
      seedWarmSession(client);
      const firstPost = createDeferred<Response>();
      const refreshedFollowUp = createDeferred<Response>();
      const requests: { body: unknown; key: string | null }[] = [];
      const reads = { results: 0, followUp: 0 };
      const baseFetch = globalThis.fetch;
      globalThis.fetch = vi.fn(async (input, init) => {
        const path = new URL(String(input), 'http://localhost').pathname;
        if (path === `/surveys/${S1_ID}`) return json(outcomeSurvey);
        if (path === `/surveys/${S1_ID}/results`) {
          reads.results++;
          return json(holderResults);
        }
        if (path === `/surveys/${S1_ID}/outcome-follow-up`) {
          return ++reads.followUp === 2 ? refreshedFollowUp.promise : json(holderFollowUp);
        }
        if (path === `/survey-responses/${RESPONSE_A}/create-finding`) {
          requests.push({
            body: JSON.parse(String(init?.body)),
            key: new Headers(init?.headers).get('Idempotency-Key'),
          });
          return requests.length === 1 ? firstPost.promise : json(findingDetail, 201);
        }
        return baseFetch(input, init);
      });
      const user = userEvent.setup();
      const notify = vi.spyOn(seam, 'notify');
      mountScreen(client, <SurveyFollowUpScreen surveyId={S1_ID} />);
      await user.click(await screen.findByRole('button', { name: 'Finding 생성' }));
      await user.click(screen.getByTestId(`survey-finding-excerpt-${EXCERPT_A1}`));
      const submit = () => screen.getByTestId('survey-create-finding-submit');
      await act(async () => {
        fireEvent.click(submit());
        fireEvent.click(submit());
      });
      await waitFor(() => expect(requests).toHaveLength(1));
      expect(requests[0]?.body).toEqual({
        severity: 'medium', approved_excerpt_ids: [EXCERPT_A1], only_if_open: true,
      });

      await act(async () => {
        if (outcome === '409') firstPost.resolve(json({
          code: 'conflict.stale_write', message: 'resolved', detail: { failure_code: 'recovery_item_resolved' },
        }, 409));
        else if (outcome === '429') firstPost.resolve(json({ code: 'rate_limited.actor', message: 'wait' }, 429));
        else if (outcome === 'unreadable') firstPost.resolve(json({ display_id: 'FND-77' }, 201));
        else firstPost.reject(new TypeError('POST response lost'));
      });
      await waitFor(() => expect(reads).toEqual({ results: 2, followUp: 2 }));
      expect(submit()).toBeDisabled();
      const resolved = outcome === 'committed' || outcome === '409';
      await act(async () => refreshedFollowUp.resolve(json(resolved ? {
        ...holderFollowUp,
        items: holderFollowUp.items.map((entry) => entry.response_id === RESPONSE_A
          ? { ...entry, resolution: 'finding', finding: null, next_actions: [] }
          : entry),
      } : holderFollowUp)));
      await waitFor(() => expect(client.isMutating()).toBe(0));
      expect(notify).not.toHaveBeenCalledWith(expect.objectContaining({ tone: 'success' }));
      if (outcome === '429') {
        expect(await screen.findByRole('alert')).toHaveTextContent('요청이 너무 많습니다.');
      } else {
        await screen.findByText(outcome === '409'
          ? '이미 처리된 응답입니다.'
          : 'Finding이 생성되었는지 확인하지 못했습니다. 목록의 처리 상태를 확인해 주세요.');
      }
      if (resolved) {
        expect(screen.queryByRole('button', { name: 'Finding 생성' })).not.toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: '해소됨 1' }));
        expect(await screen.findByTestId('follow-up-row-4')).toHaveTextContent('Finding');
      } else {
        await user.click(submit());
        await waitFor(() => expect(requests).toHaveLength(2));
        expect(requests[1]?.body).toEqual(requests[0]?.body);
        expect(requests[1]?.key).not.toBe(requests[0]?.key);
        await waitFor(() => expect(notify).toHaveBeenCalledWith(expect.objectContaining({ tone: 'success' })));
      }
    },
  );

  it('keeps the pending response blocked across Back and remount while another response can send', async () => {
    const client = createFeatureQueryClient();
    seedWarmSession(client);
    const first = createDeferred<Response>();
    const second = createDeferred<Response>();
    const requests: string[] = [];
    const interruptedRead = createDeferred<Response>();
    const finalRead = createDeferred<Response>();
    let followUpReads = 0;
    const followUp = {
      ...holderFollowUp,
      items: holderFollowUp.items.map((entry) => entry.response_id === RESPONSE_B
        ? { ...entry, resolution: 'open', decision: null, next_actions: [{ id: 'create_finding', availability: 'allowed' }] }
        : entry),
    };
    const baseFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input, init) => {
      const path = new URL(String(input), 'http://localhost').pathname;
      if (path === `/surveys/${S1_ID}`) return json(outcomeSurvey);
      if (path === `/surveys/${S1_ID}/results`) return json(holderResults);
      if (path === `/surveys/${S1_ID}/outcome-follow-up`) {
        followUpReads++;
        if (followUpReads === 2) return interruptedRead.promise;
        if (followUpReads === 3) return finalRead.promise;
        return json(followUp);
      }
      if (path.endsWith('/create-finding')) {
        requests.push(path);
        return path.includes(RESPONSE_A) ? first.promise : second.promise;
      }
      return baseFetch(input, init);
    });
    const user = userEvent.setup();
    const route = <SurveyFollowUpScreen surveyId={S1_ID} />;
    const view = mountScreen(client, route);
    const create = () => screen.findByRole('button', { name: 'Finding 생성' });
    const selectAndSubmit = async (excerpt: string) => {
      await user.click(await create());
      await user.click(screen.getByTestId(`survey-finding-excerpt-${excerpt}`));
      const submit = screen.getByTestId('survey-create-finding-submit');
      await act(async () => {
        fireEvent.click(submit);
        fireEvent.click(submit);
      });
    };
    await selectAndSubmit(EXCERPT_A1);
    await waitFor(() => expect(requests).toHaveLength(1));
    await user.click(screen.getByRole('button', { name: '취소' }));
    expect(await create()).toBeDisabled();
    await user.click(screen.getByTestId('follow-up-row-7'));
    await user.click(screen.getByTestId('follow-up-row-4'));
    expect(await create()).toBeDisabled();
    view.unmount();
    mountScreen(client, route);
    expect(await create()).toBeDisabled();
    await user.click(screen.getByTestId('follow-up-row-7'));
    expect(await create()).toBeEnabled();
    await selectAndSubmit(EXCERPT_B1);
    await waitFor(() => expect(requests).toEqual([
      `/survey-responses/${RESPONSE_A}/create-finding`,
      `/survey-responses/${RESPONSE_B}/create-finding`,
    ]));
    await act(async () => first.reject(new TypeError('POST response lost')));
    await waitFor(() => expect(followUpReads).toBe(2));
    await act(async () => second.reject(new TypeError('POST response lost')));
    await waitFor(() => expect(followUpReads).toBe(3));
    // The read of the second answer replaces the first one; neither may leave a command pending for good.
    await act(async () => {
      interruptedRead.resolve(json(followUp));
      finalRead.resolve(json(followUp));
    });
    await waitFor(() => expect(client.isMutating()).toBe(0));
    await user.click(screen.getByTestId('follow-up-row-4'));
    expect(await create()).toBeEnabled();
  });
});

describe('Editor completion regressions', () => {
  it.each(editorCases.slice(0, 2).flatMap((spec) =>
    (['409', 'success'] as const).map((outcome) => ({ ...spec, outcome })),
  ))('$editor late $outcome after ordinary read recovery', async (spec) => {
    const draft = mountWriteCase(spec);
    await draft.submitFirst();
    await draft.changeRead('failed');
    await draft.refresh(true);
    await draft.settle(spec.outcome);
    await draft.feedback(spec.outcome);
  });

  it('Finding late lost response after ordinary read recovery', async () => {
    const draft = mountWriteCase(outcomeResultsFinding);
    await draft.submitFirst();
    await draft.changeRead('failed');
    await draft.refresh(true);
    await draft.settle('lost response');
    await draft.feedback('lost response');
  });

  it('Finding identical-body edit-back still completes', async () => {
    const draft = mountWriteCase(outcomeResultsFinding);
    await draft.submitFirst();
    await draft.user.click(draft.excerpt());
    expect(draft.excerpt()).toBeChecked();
    await draft.user.click(draft.excerpt());
    expect(draft.excerpt()).toBeChecked();
    expect(draft.excerpt()).toBeDisabled();
    await draft.settle('success');
    await draft.feedback('success');
  });
});

const completionCases = editorCases.flatMap((spec) =>
  (['success', '409', 'lost response'] as const).map((outcome) => ({ ...spec, outcome })),
);

const resultsWithdrawalCases = completionCases
  .filter((spec) => spec.route !== 'Follow-up')
  .flatMap((spec) => (['one', 'last'] as const).map((withdrawal) => ({
    ...spec,
    host: spec.route === 'Results' ? 'Outcome Results Finding' : 'Discovery Finding',
    name: spec.outcome === 'lost response' ? 'lost' : spec.outcome,
    withdrawal,
  })));

it.each(resultsWithdrawalCases)('C7 $host · $withdrawal · $name', async (spec) => {
  const draft = mountWriteCase(spec, 'Results 500', 'editor', spec.withdrawal === 'last'
    ? { approvedExcerptIds: [EXCERPT_A1] }
    : {});
  await draft.submitFirst();
  const original = draft.currentEditor();
  const responseOption = `survey-finding-response-${RESPONSE_A}`;
  const paired = spec.route === 'Results';
  expect(draft.reads).toEqual({ results: 1, followUp: paired ? 1 : 0 });
  expect(screen.getAllByText('비밀 개인 발췌 A1')).toHaveLength(2);
  expect(document.getElementById(responseOption)).toBeInTheDocument();
  expect(JSON.parse(String(draft.requests[0]?.body))).toEqual({
    severity: 'medium', approved_excerpt_ids: [EXCERPT_A1],
  });

  await draft.withdrawApproval();
  expect(draft.reads).toEqual({ results: 2, followUp: paired ? 2 : 0 });
  await waitFor(() => expect(document.body.textContent).not.toContain('비밀 개인 발췌 A1'), { timeout: 1000 });
  expect(document.body.innerHTML).not.toContain(EXCERPT_A1);
  expect(document.getElementById(responseOption) !== null).toBe(spec.withdrawal === 'one');
  expect(screen.queryAllByText('비밀 개인 발췌 A2')).toHaveLength(spec.withdrawal === 'one' ? 2 : 0);
  expect(screen.queryByText('비밀 개인 발췌 B1') !== null).toBe(spec.withdrawal === 'one');
  if (spec.withdrawal === 'last') expect(document.body.innerHTML).not.toContain(RESPONSE_A);
  expect(draft.postStatus()).toBe('pending');
  expect(draft.editor()).toBe(original);
  expect(draft.submit()).toBeDisabled();
  await draft.user.click(draft.submit());
  expect(draft.requests).toHaveLength(1);

  await draft.settle(spec.outcome);
  if (spec.outcome === 'success') {
    await draft.feedback('success');
    expect(draft.notify).toHaveBeenCalledTimes(1);
  } else {
    const copy = spec.outcome === '409' ? '요청 키가 만료되었습니다. 다시 시도해 주세요.' : '일시적 오류가 발생했습니다.';
    expect(await screen.findAllByText(copy, { exact: spec.outcome === '409' })).toHaveLength(1);
    expect(draft.notify).not.toHaveBeenCalled();
    if (spec.withdrawal === 'last') {
      expect(draft.editor()).toBeNull();
      expect(screen.queryByTestId('survey-create-finding-submit')).toBeNull();
    } else {
      expect(draft.editor()).toBe(original);
      expect(draft.submit()).toBeDisabled();
      await draft.user.click(draft.submit());
      expect(screen.getByText(copy, { exact: spec.outcome === '409' })).toBeInTheDocument();
    }
  }
  expect(document.body).not.toHaveTextContent('비밀 개인 발췌 A1');
  expect(document.body.innerHTML).not.toContain(EXCERPT_A1);
  expect(draft.requests).toHaveLength(1);
});

it('C7 Outcome Results Finding · last on selected response · lost', async () => {
  const draft = mountWriteCase(outcomeResultsFinding, 'Results 500', 'editor', { approvedExcerptIds: [EXCERPT_A1, EXCERPT_B1] });
  await draft.submitFirst();
  const original = draft.currentEditor();

  await draft.withdrawApproval();
  await waitFor(() => expect(document.body.textContent).not.toContain('비밀 개인 발췌 A1'), { timeout: 1000 });
  expect(document.body.innerHTML).not.toContain(EXCERPT_A1);
  expect(document.getElementById(`survey-finding-response-${RESPONSE_A}`)).toBeNull();
  expect(document.getElementById(`survey-finding-response-${RESPONSE_B}`)).toBeInTheDocument();
  expect(draft.editor()).toBe(original);
  expect(draft.postStatus()).toBe('pending');
  expect(draft.submit()).toBeDisabled();
  expect(draft.requests).toHaveLength(1);

  await draft.settle('lost response');
  expect(await screen.findAllByText('일시적 오류가 발생했습니다.', { exact: false })).toHaveLength(1);
  expect(original).not.toBeInTheDocument();
  expect(screen.queryByTestId('survey-create-finding-submit')).toBeNull();
  expect(screen.getByRole('button', { name: 'Finding 생성' })).toBeEnabled();
  expect(draft.notify).not.toHaveBeenCalled();
  expect(draft.requests).toHaveLength(1);
});

it.each(['surviving selection', 'mixed selection'] as const)(
  'C7 Outcome Results Finding · one · lost · %s',
  async (selection) => {
    const draft = mountWriteCase(outcomeResultsFinding);
    await draft.open();
    if (selection === 'surviving selection') await draft.user.click(draft.excerpt());
    await draft.user.click(screen.getByTestId(`survey-finding-excerpt-${EXCERPT_A2}`));
    await draft.user.click(draft.submit());
    await waitFor(() => expect(draft.requests).toHaveLength(1));
    await draft.withdrawApproval();
    await waitFor(() => expect(document.body.textContent).not.toContain('비밀 개인 발췌 A1'), { timeout: 1000 });
    expect(document.body.innerHTML).not.toContain(EXCERPT_A1);
    expect(draft.postStatus()).toBe('pending');
    expect(draft.submit()).toBeDisabled();
    expect(draft.requests).toHaveLength(1);

    await draft.settle('lost response');
    await draft.feedback('lost response');
    if (selection === 'mixed selection') {
      expect(draft.submit()).toBeDisabled();
      await draft.user.click(draft.submit());
      expect(screen.getByText('일시적 오류가 발생했습니다.', { exact: false })).toBeInTheDocument();
      expect(draft.requests).toHaveLength(1);
    } else {
      expect(draft.submit()).toBeEnabled();
      await draft.user.click(draft.submit());
      await waitFor(() => expect(draft.requests).toHaveLength(2));
      expect(draft.requests[1]).toEqual(draft.requests[0]);
    }
  },
);

describe('Survey write completion matrix', () => {
  const readTimings = [
    'mounted',
    'settlement while read failed',
    'settlement immediately after recovery',
  ] as const;

  it.each(completionCases.flatMap((spec) => readTimings.map((timing) => ({ ...spec, timing }))))(
    '$editor · $outcome · $timing',
    async (spec) => {
      let failure: 'Results 500' | 'Follow-up 500' | 'network' = 'Results 500';
      if (spec.route === 'Discovery') failure = 'network';
      else if (spec.timing === 'settlement while read failed') failure = 'Follow-up 500';
      const draft = mountWriteCase(spec, failure);
      const finding = spec.operation === 'create-finding';
      const guarded = finding && spec.route === 'Follow-up';
      await draft.submitFirst();
      const instance = draft.editor();
      const submit = draft.submit();
      const input = finding ? screen.getByTestId('survey-finding-severity') : draft.reason();

      expect(input).toBeDisabled();
      if (finding) {
        expect(draft.excerpt()).toBeDisabled();
        if (spec.route !== 'Follow-up') expect(screen.getByTestId('survey-finding-response-0')).toBeDisabled();
      }
      const assertBlocked = async () => {
        expect(draft.editor()).toBe(instance);
        expect(draft.submit()).toBe(submit);
        expect(submit).toBeDisabled();
        await draft.user.click(submit);
        expect(draft.requests).toHaveLength(1);
      };
      const assertWithheld = () => {
        expect(screen.queryByText('비밀 개인 발췌 A1', { exact: false })).not.toBeInTheDocument();
        expect(screen.queryByTestId('follow-up-row-4')).not.toBeInTheDocument();
        expect(screen.queryByTestId('survey-finding-response-0')).not.toBeInTheDocument();
        expect(screen.queryByTestId(`survey-finding-excerpt-${EXCERPT_A1}`)).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: spec.open })).not.toBeInTheDocument();
        expect(document.body.innerHTML).not.toContain(spec.id);
      };
      const assertInput = () => {
        expect(draft.editor()).toBe(instance);
        expect(finding ? screen.getByTestId('survey-finding-severity') : draft.reason()).toBe(input);
        if (finding) expect(draft.excerpt()).toBeChecked();
        else expect(input).toHaveValue('재시도 사유');
      };

      await assertBlocked();
      if (spec.timing !== 'mounted') {
        await draft.changeRead('failed');
        assertWithheld();
        await assertBlocked();
        if (spec.timing === 'settlement immediately after recovery') {
          await draft.refresh(true);
          await waitFor(() => expect(screen.queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument());
          assertInput();
          await assertBlocked();
        }
      }

      await draft.settle(spec.outcome);
      await draft.feedback(spec.outcome);
      if (spec.outcome !== 'success') expect(draft.onSelect).not.toHaveBeenCalled();

      if (spec.timing === 'settlement while read failed') {
        assertWithheld();
        if (spec.outcome !== 'success') await assertBlocked();
        await draft.changeRead('holder');
      }

      expect(draft.requests[0]?.path).toBe(`/survey-responses/${spec.id}/${spec.operation}`);
      expect(JSON.parse(String(draft.requests[0]?.body))).toEqual(finding
        ? { severity: 'medium', approved_excerpt_ids: [EXCERPT_A1], ...(guarded ? { only_if_open: true } : {}) }
        : { reason: '재시도 사유' });
      expect(draft.requests[0]?.key).toMatch(/^[a-f\d-]{36}$/);
      if (spec.outcome === 'success') {
        expect(draft.editor()).toBeNull();
        expect(draft.requests).toHaveLength(1);
        expect(draft.notify).toHaveBeenCalledTimes(1);
      } else {
        assertInput();
        await waitFor(() => expect(submit).toBeEnabled());
        await draft.user.click(submit);
        await waitFor(() => expect(draft.requests).toHaveLength(2));
        expect(draft.requests[1]?.body).toBe(draft.requests[0]?.body);
        if (spec.outcome === '409' || guarded) expect(draft.requests[1]?.key).not.toBe(draft.requests[0]?.key);
        else expect(draft.requests[1]).toEqual(draft.requests[0]);
      }
    },
  );

  it.each(completionCases)('$editor · $outcome · personal access loss', async (spec) => {
    const draft = mountWriteCase(spec);
    const finding = spec.operation === 'create-finding';
    await draft.submitFirst();
    const disposed = draft.editor();
    const oldKey = draft.requests[0]?.key;
    await draft.changeRead('non-holder');
    expect(disposed).not.toBeInTheDocument();

    // Exercise a different response, actor, or replacement draft before the old transport settles.
    draft.changeScope(spec.outcome === 'success' ? 'response' : spec.outcome === '409' ? 'actor' : 'draft');
    await draft.changeRead('holder');
    const guarded = finding && spec.route === 'Follow-up';
    const samePendingResponse = guarded && spec.outcome === 'lost response';
    draft.invalidate.mockClear();
    if (samePendingResponse) {
      expect(await screen.findByRole('button', { name: spec.open })).toBeDisabled();
      await draft.settle(spec.outcome);
    }
    await draft.open('새 사유');
    const current = draft.currentEditor();
    expect(current).not.toBe(disposed);
    if (!samePendingResponse) await draft.settle(spec.outcome);
    expect(draft.editor()).toBe(current);
    expect(draft.submit()).toBeEnabled();
    expect(draft.onSelect).not.toHaveBeenCalled();
    expect(draft.notify).not.toHaveBeenCalled();
    expect(screen.queryByTestId('follow-up-decision-notice')).not.toBeInTheDocument();
    if (finding) expect(within(current).queryByRole('alert')).not.toBeInTheDocument();
    else expect(draft.reason()).toHaveValue('새 사유');

    if (guarded || spec.outcome === 'success' || (spec.outcome === '409' && !finding)) {
      const key = spec.route === 'Discovery' ? surveyKeys.results(S1_ID) : surveyKeys.outcomeRead(S1_ID);
      expect(draft.invalidate).toHaveBeenCalledWith(expect.objectContaining({ queryKey: key }));
    } else {
      expect(draft.invalidate).not.toHaveBeenCalled();
    }
    await draft.user.click(draft.submit());
    await waitFor(() => expect(draft.requests).toHaveLength(2));
    expect(draft.requests[1]?.key).not.toBe(oldKey);
  });
});

it('invalidates the submitted Survey when a Finding succeeds after navigating to another Survey', async () => {
  const draft = mountWriteCase(outcomeResultsFinding);
  await draft.submitFirst();
  const disposed = draft.currentEditor();
  draft.switchSurvey();
  await draft.open();
  const current = draft.currentEditor();
  expect(disposed).not.toBeInTheDocument();
  draft.invalidate.mockClear();

  await draft.settle('success');
  expect(draft.editor()).toBe(current);
  expect(draft.notify).not.toHaveBeenCalled();
  expect(draft.invalidate).toHaveBeenCalledWith(expect.objectContaining({ queryKey: surveyKeys.outcomeRead(S1_ID) }));
  expect(draft.invalidate).not.toHaveBeenCalledWith(expect.objectContaining({ queryKey: surveyKeys.outcomeRead(S2_ID) }));
});

const directScopeCases = editorCases.flatMap((spec) =>
  (spec.route === 'Follow-up' ? ['actor', 'response'] as const : ['actor'] as const)
    .map((scope) => ({ ...spec, scope })),
);

it.each(directScopeCases)('$editor discards the pending editor on a direct $scope change', async (spec) => {
  const draft = mountWriteCase(spec, 'Results 500', 'controlled', { inlineDetail: true });
  await draft.submitFirst();
  const disposed = draft.currentEditor();
  draft.changeScope(spec.scope);
  if (spec.scope === 'response') await draft.refresh();
  await waitFor(() => expect(disposed).not.toBeInTheDocument());
  await draft.open('새 사유');
  const replacement = draft.currentEditor();
  const finishReplacement = spec.scope === 'response' ? draft.deferReplacement() : null;
  if (finishReplacement) {
    await draft.user.click(draft.submit());
    await waitFor(() => expect(draft.requests).toHaveLength(2));
    await draft.omitFollowUpResponses();
  }

  await draft.settle('success');
  expect(draft.editor()).toBe(replacement);
  expect(draft.onSelect).not.toHaveBeenCalled();
  expect(draft.notify).not.toHaveBeenCalled();
  expect(within(replacement).queryByRole('alert')).not.toBeInTheDocument();
  if (finishReplacement) {
    expect(draft.submit()).toBeDisabled();
    await draft.user.click(draft.submit());
    expect(draft.requests).toHaveLength(2);
    expect(draft.requests[1]?.key).not.toBe(draft.requests[0]?.key);
    await finishReplacement();
    if (spec.operation === 'create-finding') {
      await waitFor(() => expect(draft.editor()).toBeNull());
      expect(draft.onSelect).toHaveBeenCalledExactlyOnceWith(null);
    } else {
      await waitFor(() => expect(within(screen.getByRole('dialog')).getByRole('alert')).toBeInTheDocument());
      expect(draft.editor()).toBe(replacement);
      expect(draft.reason()).toHaveValue('새 사유');
      expect(draft.submit()).toBeDisabled();
    }
  } else {
    expect(draft.submit()).toBeEnabled();
    expect(draft.requests).toHaveLength(1);
  }
});

describe('C6 exact regressions', () => {
  it.each(editorCases.filter((spec) => spec.route === 'Follow-up'))(
    '$editor completes after Retry reads its committed write',
    async (spec) => {
      const draft = mountWriteCase(spec);
      await draft.submitFirst();
      await draft.changeRead('failed');
      draft.publish('removes action');
      await draft.refresh(true);
      await draft.settle('success');
      const message = spec.editor === 'mark' ? '후속 조치 없음으로 기록했습니다.'
        : spec.editor === 'reopen' ? '후속 조치를 다시 열었습니다.' : 'Finding 생성 완료: FND-77';
      expect({
        notices: draft.notify.mock.calls,
        closes: draft.onSelect.mock.calls,
      }).toEqual({ notices: [[{ tone: 'success', message }]], closes: [[null]] });
    },
  );
});

const pendingReadCases = [
  { timing: 'none', latest: null },
  { timing: 'ordinary failure', latest: null },
  ...(['Retry', 'refetch'] as const).flatMap((timing) =>
    (['offers action', 'removes action', 'omits response'] as const).map((latest) => ({ timing, latest }))),
] as const;

const selectionCases = editorCases.flatMap((spec) =>
  (spec.route === 'Follow-up' ? ['controlled', 'standalone'] as const : ['editor'] as const)
    .map((selectionMode) => ({ ...spec, selectionMode })),
);

describe('Pending Survey write presentation', () => {
  it.each(selectionCases.flatMap((spec) =>
    pendingReadCases.flatMap((read) => (['success', '409', 'lost response'] as const)
      .map((outcome) => ({ ...spec, ...read, outcome }))),
  ))('$editor · $selectionMode · $timing · $latest · $outcome', async (spec) => {
    const draft = mountWriteCase(spec, 'Results 500', spec.selectionMode);
    const followUp = spec.route === 'Follow-up';
    const paired = spec.route !== 'Discovery';
    const finding = spec.operation === 'create-finding';
    const guarded = followUp && finding;
    await draft.submitFirst();
    const originalEditor = draft.currentEditor();
    const before = { ...draft.reads };
    expect(before).toEqual({ results: 1, followUp: paired ? 1 : 0 });

    const failed = spec.timing === 'Retry' || spec.timing === 'ordinary failure';
    if (failed) await draft.changeRead('failed');
    if (spec.latest) {
      draft.publish(spec.latest);
      await draft.refresh(spec.timing === 'Retry');
    }
    expect(draft.editor()).toBe(originalEditor);
    expect(draft.submit()).toBeDisabled();
    await draft.user.click(draft.submit());
    const launch = screen.queryByRole('button', { name: spec.open });
    if (launch) {
      await draft.user.click(launch);
      expect(draft.editor()).toBe(originalEditor);
    }
    expect(draft.requests).toHaveLength(1);
    if (spec.latest && !followUp) {
      expect(await screen.findByText('최신 집계')).toBeInTheDocument();
    } else if (spec.latest && spec.latest !== 'omits response') {
      const detail = screen.getByTestId('follow-up-detail-panel');
      expect(await within(detail).findByText(/최신 평점/)).toBeInTheDocument();
    } else {
      expect(screen.queryByText(/최신 평점|최신 집계/)).not.toBeInTheDocument();
    }
    if (spec.timing === 'ordinary failure') {
      expect(screen.getByRole('button', { name: '다시 시도' })).toBeInTheDocument();
      expect(screen.queryByText('비밀 개인 발췌 A1', { exact: false })).not.toBeInTheDocument();
      expect(screen.queryByTestId('follow-up-row-4')).not.toBeInTheDocument();
    }
    const beforeSettlement = {
      results: 1 + Number(failed) + Number(Boolean(spec.latest)),
      followUp: paired ? 1 + Number(Boolean(spec.latest)) : 0,
    };
    expect(draft.reads).toEqual(beforeSettlement);

    await draft.settle(spec.outcome);
    const keepsEditor = spec.outcome !== 'success' && (!finding || !spec.latest || spec.latest === 'offers action');
    const canRetry = keepsEditor && (!spec.latest || spec.latest === 'offers action');
    if (spec.outcome === 'success') {
      await draft.feedback('success');
      expect(draft.notify).toHaveBeenCalledTimes(1);
    } else {
      const copy = spec.outcome === '409' ? '요청 키가 만료되었습니다. 다시 시도해 주세요.'
        : guarded ? SURVEY_RESULTS_COPY.followUpFindingUnknown.ko
        : finding ? '일시적 오류가 발생했습니다.' : '요청을 처리하지 못했습니다.';
      const feedback = finding && keepsEditor ? within(draft.currentEditor()) : screen;
      const options = { exact: !finding || spec.outcome === '409' };
      expect(await feedback.findAllByText(copy, options)).toHaveLength(1);
      expect(draft.notify).not.toHaveBeenCalled();
      if (followUp && spec.selectionMode === 'controlled') {
        expect(draft.onSelect.mock.calls).toEqual(finding && spec.latest === 'omits response' ? [[null]] : []);
      }
    }
    if (keepsEditor) expect(draft.editor()).toBe(originalEditor);
    else expect(draft.editor()).toBeNull();
    if (followUp) {
      const keepsDrawer = spec.outcome !== 'success' && (!finding || (
        spec.latest !== 'omits response' && (spec.selectionMode === 'controlled' || spec.latest !== 'removes action')
      ));
      expect(screen.queryByTestId('follow-up-detail-panel') !== null).toBe(keepsDrawer);
      if (spec.outcome === 'success' && spec.selectionMode === 'controlled') {
        expect(draft.notify).toHaveBeenCalledBefore(draft.onSelect);
      }
    }
    const writeRefresh = Number(guarded || spec.outcome === 'success' || (spec.outcome === '409' && !finding));
    await waitFor(() => expect(draft.reads).toEqual({
      results: beforeSettlement.results + writeRefresh,
      followUp: beforeSettlement.followUp + (paired ? writeRefresh : 0),
    }));
    if (spec.latest && followUp) {
      const baseOpen = spec.editor !== 'reopen';
      const openCount = spec.latest === 'offers action' ? 1
        : spec.latest === 'omits response' ? Number(!baseOpen)
          : spec.editor === 'reopen' ? 2 : 0;
      const resolvedCount = spec.latest === 'removes action' && finding ? 1 : 0;
      const noFollowUpCount = (spec.latest === 'omits response' ? 1 : 2) - openCount - resolvedCount;
      for (const name of [`미해소 ${openCount}`, `해소됨 ${resolvedCount}`, `후속 없음 ${noFollowUpCount}`]) {
        expect(await screen.findByText(name)).toBeInTheDocument();
      }
      if (keepsEditor && spec.latest !== 'omits response') {
        expect(screen.getAllByText(/최신 평점/).length).toBeGreaterThan(0);
      }
    }
    if (spec.latest && !followUp) {
      expect(await screen.findByText('최신 집계')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: spec.open }) !== null).toBe(spec.latest !== 'removes action');
      expect(screen.queryAllByText('비밀 개인 발췌 A1').length > 0).toBe(spec.latest !== 'omits response');
    }
    expect(draft.requests).toHaveLength(1);
    if (spec.timing === 'ordinary failure') {
      expect(screen.getByRole('button', { name: '다시 시도' })).toBeInTheDocument();
      await draft.refresh(true);
      await waitFor(() => expect(screen.queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument());
      expect(draft.reads).toEqual({
        results: beforeSettlement.results + writeRefresh + 1,
        followUp: beforeSettlement.followUp + (paired ? writeRefresh + 1 : 0),
      });
    }
    if (canRetry) {
      await waitFor(() => expect(draft.submit()).toBeEnabled());
      await draft.user.click(draft.submit());
      await waitFor(() => expect(draft.requests).toHaveLength(2));
      if (spec.outcome === 'lost response' && !guarded) expect(draft.requests[1]).toEqual(draft.requests[0]);
      else {
        expect(draft.requests[1]?.key).not.toBe(draft.requests[0]?.key);
        expect(draft.requests[1]?.body).toBe(draft.requests[0]?.body);
        expect(draft.requests[1]?.path).toBe(draft.requests[0]?.path);
      }
    } else if (keepsEditor) {
      expect(draft.submit()).toBeDisabled();
    }
  });

  it.each(selectionCases.flatMap((spec) =>
    (['success', '409', 'lost response'] as const).map((outcome) => ({ ...spec, outcome })),
  ))('$editor · $selectionMode · access loss interrupts hold · $outcome', async (spec) => {
    const draft = mountWriteCase(spec, 'Results 500', spec.selectionMode);
    await draft.submitFirst();
    const disposed = draft.currentEditor();
    draft.publish('offers action');
    await draft.refresh();
    await draft.changeRead('non-holder');
    expect(disposed).not.toBeInTheDocument();
    expect(screen.queryByText(/비밀 개인 발췌|최신 평점|최신 집계/)).not.toBeInTheDocument();
    await draft.refresh();
    if (spec.operation === 'create-finding' && spec.route === 'Follow-up') {
      if (spec.selectionMode === 'standalone') await draft.user.click(screen.getByTestId('follow-up-row-4'));
      expect(await screen.findByRole('button', { name: spec.open })).toBeDisabled();
      await draft.settle(spec.outcome);
      expect(draft.onSelect).not.toHaveBeenCalled();
      expect(draft.notify).not.toHaveBeenCalled();
      expect(screen.queryByTestId('follow-up-decision-notice')).not.toBeInTheDocument();
      await draft.open();
      expect(within(draft.currentEditor()).queryByRole('alert')).not.toBeInTheDocument();
      const finishReplacement = draft.deferReplacement();
      await draft.user.click(draft.submit());
      await waitFor(() => expect(draft.requests).toHaveLength(2));
      expect(draft.requests[1]?.key).not.toBe(draft.requests[0]?.key);
      draft.publish('removes action');
      await finishReplacement();
      await waitFor(() => expect(draft.editor()).toBeNull());
      return;
    }
    await draft.open('새 사유');
    const recovered = draft.currentEditor();
    const finishReplacement = draft.deferReplacement();
    await draft.user.click(draft.submit());
    await waitFor(() => expect(draft.requests).toHaveLength(2));
    draft.publish('removes action');
    await draft.refresh();
    await draft.settle(spec.outcome);
    expect(draft.editor()).toBe(recovered);
    expect(draft.submit()).toBeDisabled();
    await draft.user.click(draft.submit());
    expect(draft.requests).toHaveLength(2);
    expect(draft.onSelect).not.toHaveBeenCalled();
    expect(draft.notify).not.toHaveBeenCalled();
    expect(screen.queryByTestId('follow-up-decision-notice')).not.toBeInTheDocument();
    expect(within(recovered).queryByRole('alert')).not.toBeInTheDocument();
    expect(draft.requests[1]?.key).not.toBe(draft.requests[0]?.key);
    await finishReplacement();
    if (spec.operation === 'create-finding') {
      await waitFor(() => expect(draft.editor()).toBeNull());
    } else {
      await waitFor(() => expect(within(screen.getByRole('dialog')).getByRole('alert')).toBeInTheDocument());
      expect(draft.editor()).toBe(recovered);
      expect(draft.reason()).toHaveValue('새 사유');
      expect(draft.submit()).toBeDisabled();
    }
  });
});

it('applies the last of two completed reads when a withheld Finding write fails', async () => {
  const draft = mountWriteCase(outcomeResultsFinding);
  await draft.submitFirst();
  const original = draft.currentEditor();
  await draft.changeRead('failed');
  draft.publish('offers action');
  await draft.refresh(true);
  draft.publish('omits response');
  await draft.refresh();
  expect(draft.editor()).toBe(original);
  expect(await screen.findByText('최신 집계')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument();
  expect(screen.queryByText('비밀 개인 발췌 A1')).not.toBeInTheDocument();
  await draft.settle('lost response');
  expect(await screen.findByText('최신 집계')).toBeInTheDocument();
  expect(screen.getByText('일시적 오류가 발생했습니다.', { exact: false })).toBeInTheDocument();
  expect(screen.queryByText('비밀 개인 발췌 A1')).not.toBeInTheDocument();
  expect(draft.editor()).toBeNull();
  expect(draft.requests).toHaveLength(1);
  expect(draft.reads).toEqual({ results: 4, followUp: 3 });
});

it('withdraws a held Follow-up response when the cohort is no longer classifiable', async () => {
  const draft = mountWriteCase(editorCases[0]);
  await draft.submitFirst();
  const disposed = draft.currentEditor();
  await draft.withdrawClassification();
  expect(await screen.findByText('후속 검토를 사용할 수 없습니다.')).toBeInTheDocument();
  expect(disposed).not.toBeInTheDocument();
  expect(screen.queryByTestId('follow-up-row-4')).not.toBeInTheDocument();
  await draft.settle('success');
  expect(draft.notify).not.toHaveBeenCalled();
  expect(draft.onSelect).not.toHaveBeenCalled();
});

it('hides excerpt, rating, and decision state when a follow-up row drops out of the list after a refused write', async () => {
  const reopenSpec = editorCases.find((spec) => spec.editor === 'reopen');
  if (!reopenSpec) throw new Error('Missing reopen fixture');
  const draft = mountWriteCase(reopenSpec, 'Results 500', 'controlled');
  const detail = await screen.findByTestId('follow-up-detail-panel');

  // Before the row drops out, the excerpt, rating, and prior decision state are all visible.
  expect(await within(detail).findByText('비밀 개인 발췌 B1', { exact: false })).toBeInTheDocument();
  expect(within(detail).getByText(/만족도 1 \/ 5/)).toBeInTheDocument();
  expect(within(detail).getByText('후속 없음')).toBeInTheDocument();
  expect(within(detail).getByText(/기존 보류 사유/)).toBeInTheDocument();

  await draft.open('보류 해제 사유');
  await draft.user.click(draft.submit());
  await waitFor(() => expect(draft.requests).toHaveLength(1));

  draft.publish('omits response');
  await draft.refresh();
  await draft.settle('409');

  // Afterwards, sensitive item details are gone; only the generic title, written reason, notice, and disabled submit remain.
  const detailAfter = screen.getByTestId('follow-up-detail-panel');
  expect(within(detailAfter).getByText('후속 검토')).toBeInTheDocument();
  expect(within(detailAfter).queryByText('비밀 개인 발췌 B1', { exact: false })).not.toBeInTheDocument();
  expect(within(detailAfter).queryByText(/만족도 1 \/ 5|최신 평점/)).not.toBeInTheDocument();
  expect(within(detailAfter).queryByText('후속 없음')).not.toBeInTheDocument();
  expect(within(detailAfter).queryByText(/기존 보류 사유/)).not.toBeInTheDocument();

  const dialog = screen.getByRole('dialog');
  expect(draft.reason()).toHaveValue('보류 해제 사유');
  expect(within(dialog).getByRole('alert')).toBeInTheDocument();
  expect(draft.submit()).toBeDisabled();
});

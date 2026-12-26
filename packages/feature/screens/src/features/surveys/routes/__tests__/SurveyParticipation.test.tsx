import {
  type AnswerableSurveysResponse,
  type MySurveyResponsesResponse,
  type SurveyRespondentFormDto,
  answerableSurveysResponseSchema,
  mySurveyResponsesResponseSchema,
  surveyRespondentFormDtoSchema,
  surveyResponseSubmissionSchema,
} from '@ap/feature-shared';
import { QueryClient, QueryClientProvider, focusManager, onlineManager } from '@tanstack/react-query';
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const surveyId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const parentId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const childId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const openedAt = '2026-07-20T00:00:00.000Z';

vi.mock('@tanstack/react-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-router')>();
  return {
    ...actual,
    Link: ({
      to,
      params,
      children,
      className,
    }: {
      to: string;
      params?: { surveyId?: string };
      children: ReactNode;
      className?: string;
    }) => (
      <a className={className} href={to.replace('$surveyId', params?.surveyId ?? '')}>
        {children}
      </a>
    ),
  };
});

import {
  RespondSurveyScreen,
  SurveyParticipationScreen,
} from '../../components/participation/SurveyParticipationScreens';
import { type HostLinkProps, HostSeamProvider } from '../../../../lib/host/host-seam';
import { AnswerableSurveysPanel } from '../../../../test/host-adapters/features/home/AnswerableSurveysPanel';
import {
  RespondSurveyPage,
  SurveyParticipationPage,
} from '../../../../test/host-adapters/features/surveys/routes/SurveyParticipationPage';
import { jsonResponse } from '../../../../test/json-response';

const answerableSurveysFixture = answerableSurveysResponseSchema.parse({
  items: [
    {
      survey_id: surveyId,
      display_id: 'SRV-21',
      title: 'Q3 사용성 진단',
      type: 'discovery',
      question_count: 2,
      opened_at: openedAt,
    },
  ],
  page: { has_more: false },
});
const answerableSurvey = answerableSurveysFixture.items[0];
if (answerableSurvey === undefined) throw new Error('answerable 설문 fixture is missing');

const formDto = surveyRespondentFormDtoSchema.parse({
  survey: {
    id: surveyId,
    title: 'Q3 사용성 진단',
    type: 'discovery',
    identity_protected: true,
    description: null,
  },
  questions: [
    {
      id: parentId,
      kind: 'single_choice',
      prompt: '사용하기 쉬웠나요?',
      is_required: true,
      sort_order: 0,
      options: [
        { key: 'yes', label: '예' },
        { key: 'no', label: '아니오' },
      ],
      rating_min: null,
      rating_max: null,
      rating_low_label: null,
      rating_high_label: null,
      branch_parent_question_id: null,
      branch_trigger_option_key: null,
    },
    {
      id: childId,
      kind: 'text',
      prompt: '어떤 점이 좋았나요?',
      is_required: true,
      sort_order: 1,
      options: null,
      rating_min: null,
      rating_max: null,
      rating_low_label: null,
      rating_high_label: null,
      branch_parent_question_id: parentId,
      branch_trigger_option_key: 'yes',
    },
  ],
});
const firstQuestion = formDto.questions.find((question) => question.id === parentId);
if (firstQuestion === undefined) throw new Error('respondent question fixture is missing');

const completedHistory = mySurveyResponsesResponseSchema.parse({
  items: [
    {
      survey_id: surveyId,
      survey_title: 'Q3 사용성 진단',
      submitted_at: '2026-07-21T00:00:00.000Z',
      identity_protected: true,
    },
  ],
  page: { has_more: false },
});

const emptyHistory = mySurveyResponsesResponseSchema.parse({
  items: [],
  page: { has_more: false },
});

function textForm(isRequired: boolean): SurveyRespondentFormDto {
  return surveyRespondentFormDtoSchema.parse({
    survey: formDto.survey,
    questions: [
      {
        ...firstQuestion,
        kind: 'text',
        prompt: '사용 경험을 적어주세요.',
        is_required: isRequired,
        options: null,
        branch_parent_question_id: null,
        branch_trigger_option_key: null,
      },
    ],
  });
}

function ratingForm(): SurveyRespondentFormDto {
  return surveyRespondentFormDtoSchema.parse({
    survey: formDto.survey,
    questions: [
      {
        ...firstQuestion,
        kind: 'rating',
        prompt: '사용 빈도는 어떠했나요?',
        is_required: true,
        options: null,
        rating_min: 1,
        rating_max: 5,
        rating_low_label: '훨씬 자주',
        rating_high_label: '거의 없음',
        branch_parent_question_id: null,
        branch_trigger_option_key: null,
      },
    ],
  });
}

interface RequestRecord {
  method: string;
  pathname: string;
  cursor: string | null;
  body: unknown;
  idempotencyKey: string | null;
}

function installFetch(
  options: {
    answerable?: AnswerableSurveysResponse;
    answerableErrorOnce?: boolean;
    answerableNextPage?: AnswerableSurveysResponse;
    answerableNextPageErrorOnce?: boolean;
    pendingAnswerableNextPage?: boolean;
    pendingAnswerable?: boolean;
    history?: MySurveyResponsesResponse;
    historyErrorOnce?: boolean;
    historyNextPage?: MySurveyResponsesResponse;
    historyNextPageErrorOnce?: boolean;
    pendingHistoryNextPage?: boolean;
    pendingHistory?: boolean;
    form?: SurveyRespondentFormDto;
    formStatus?: number;
    formCode?: string;
    formConflictAfterSubmit?: boolean;
    postNetworkErrorOnce?: boolean;
    postStatuses?: Array<{ status: number; code?: string }>;
  } = {},
) {
  const requests: RequestRecord[] = [];
  let answerableRequests = 0;
  let answerableNextPageRequests = 0;
  let historyRequests = 0;
  let historyNextPageRequests = 0;
  let successfulSubmission = false;
  let postIndex = 0;
  const answerable = options.answerable ?? {
    items: [answerableSurvey],
    page: { has_more: false },
  };
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    const method = init?.method ?? 'GET';
    const request: RequestRecord = {
      method,
      pathname: url.pathname,
      cursor: url.searchParams.get('cursor'),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
      idempotencyKey: new Headers(init?.headers).get('Idempotency-Key'),
    };
    requests.push(request);

    if (url.pathname === '/me/answerable-surveys') {
      answerableRequests += 1;
      if (url.searchParams.has('cursor')) {
        answerableNextPageRequests += 1;
        if (options.pendingAnswerableNextPage) return new Promise<Response>(() => {});
        if (options.answerableNextPageErrorOnce && answerableNextPageRequests === 1) {
          return jsonResponse({ code: 'internal.unexpected', message: 'temporary failure' }, 500);
        }
        return jsonResponse(options.answerableNextPage ?? { items: [], page: { has_more: false } });
      }
      if (options.pendingAnswerable) return new Promise<Response>(() => {});
      if (options.answerableErrorOnce && answerableRequests === 1) {
        return jsonResponse({ code: 'internal.unexpected', message: 'temporary failure' }, 500);
      }
      return jsonResponse(
        successfulSubmission ? { items: [], page: { has_more: false } } : answerable,
      );
    }
    if (url.pathname === '/me/survey-responses') {
      historyRequests += 1;
      if (url.searchParams.has('cursor')) {
        historyNextPageRequests += 1;
        if (options.pendingHistoryNextPage) return new Promise<Response>(() => {});
        if (options.historyNextPageErrorOnce && historyNextPageRequests === 1) {
          return jsonResponse({ code: 'internal.unexpected', message: 'temporary failure' }, 500);
        }
        return jsonResponse(options.historyNextPage ?? { items: [], page: { has_more: false } });
      }
      if (options.pendingHistory) return new Promise<Response>(() => {});
      if (options.historyErrorOnce && historyRequests === 1) {
        return jsonResponse({ code: 'internal.unexpected', message: 'temporary failure' }, 500);
      }
      return jsonResponse(
        successfulSubmission ? completedHistory : (options.history ?? emptyHistory),
      );
    }
    if (url.pathname === `/surveys/${surveyId}/form`) {
      if (options.formConflictAfterSubmit && successfulSubmission) {
        return jsonResponse(
          {
            code: 'conflict.survey_response_already_submitted',
            message: 'survey response already submitted',
          },
          409,
        );
      }
      if (options.formStatus !== undefined) {
        const error =
          options.formCode !== undefined
            ? {
                code: options.formCode,
                message:
                  options.formCode === 'conflict.survey_response_already_submitted'
                    ? 'survey response already submitted'
                    : 'survey is not open',
              }
            : options.formStatus === 409
              ? { code: 'conflict.survey_not_open', message: 'survey is not open' }
              : { code: 'not_found.record', message: 'survey not found' };
        return jsonResponse(error, options.formStatus);
      }
      return jsonResponse(options.form ?? formDto);
    }
    if (url.pathname === `/surveys/${surveyId}/responses` && method === 'POST') {
      const result = options.postStatuses?.[postIndex] ?? { status: 201 };
      const rejectForNetwork = options.postNetworkErrorOnce && postIndex === 0;
      postIndex += 1;
      if (rejectForNetwork) throw new TypeError('Failed to fetch');
      if (result.status === 201) successfulSubmission = true;
      if (result.status >= 400) {
        return jsonResponse(
          { code: result.code ?? 'internal.unexpected', message: 'submission failed' },
          result.status,
        );
      }
      return jsonResponse(
        {
          id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
          survey_id: surveyId,
          submitted_at: '2026-07-21T00:00:00.000Z',
          identity_protected: true,
        },
        201,
      );
    }
    return jsonResponse({ code: 'internal.unexpected', message: 'not mocked' }, 500);
  });
  vi.stubGlobal('fetch', fetchMock);
  return { requests, fetchMock };
}

function renderWithQuery(
  node: ReactNode,
  client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  }),
) {
  return {
    client,
    ...render(<QueryClientProvider client={client}>{node}</QueryClientProvider>),
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('설문 participation page', () => {
  it('shows answerable 설문 and the signed-in Actor response history', async () => {
    installFetch({ history: completedHistory });
    renderWithQuery(<SurveyParticipationPage />);

    expect(await screen.findByRole('link', { name: /Q3 사용성 진단/ })).toHaveAttribute(
      'href',
      `/surveys/${surveyId}/respond`,
    );
    expect(screen.getByRole('link', { name: '응답하기' })).toHaveAttribute(
      'href',
      `/surveys/${surveyId}/respond`,
    );
    expect(
      screen.getByText('응답할 설문에 참여하고 내가 제출한 응답을 확인합니다.'),
    ).toBeInTheDocument();
    expect(screen.getByText('내 응답 이력')).toBeInTheDocument();
    const submittedAt = '2026-07-21T00:00:00.000Z';
    const stamp = await screen.findByText(`feed:${submittedAt}`, { selector: 'time' });
    expect(stamp).toHaveAttribute('title', `title:${submittedAt}`);
    expect(stamp).toHaveAttribute('datetime', submittedAt);
    expect(stamp.parentElement).toHaveTextContent(`제출 feed:${submittedAt}`);
  });

  it('shows loading states for both participation regions', async () => {
    const { fetchMock } = installFetch({ pendingAnswerable: true, pendingHistory: true });
    renderWithQuery(<SurveyParticipationPage />);
    await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(2));

    expect(screen.getByTestId('participation-answerable-loading')).toBeInTheDocument();
    expect(screen.getByTestId('participation-history-loading')).toBeInTheDocument();
  });

  it('loads another answerable 설문 with the cursor returned by the first page', async () => {
    const cursor = 'answerable-next-page';
    const nextSurvey = {
      ...answerableSurvey,
      survey_id: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
      display_id: 'SRV-22',
      title: '분기 업무 흐름 설문',
    };
    const { requests } = installFetch({
      answerable: answerableSurveysResponseSchema.parse({
        items: [answerableSurvey],
        page: { has_more: true, cursor },
      }),
      answerableNextPage: answerableSurveysResponseSchema.parse({
        items: [nextSurvey],
        page: { has_more: false },
      }),
    });
    renderWithQuery(<SurveyParticipationPage />);

    await userEvent.setup().click(await screen.findByRole('button', { name: '더 보기' }));

    expect(await screen.findByRole('link', { name: /분기 업무 흐름 설문/ })).toBeInTheDocument();
    expect(
      requests.some(
        (request) => request.pathname === '/me/answerable-surveys' && request.cursor === cursor,
      ),
    ).toBe(true);
  });

  it('loads another response history row with the cursor returned by the first page', async () => {
    const cursor = 'history-next-page';
    const nextHistory = mySurveyResponsesResponseSchema.parse({
      items: [
        {
          survey_id: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
          survey_title: '지난 분기 업무 흐름',
          submitted_at: '2026-07-22T00:00:00.000Z',
          identity_protected: true,
        },
      ],
      page: { has_more: false },
    });
    const { requests } = installFetch({
      history: mySurveyResponsesResponseSchema.parse({
        items: completedHistory.items,
        page: { has_more: true, cursor },
      }),
      historyNextPage: nextHistory,
    });
    renderWithQuery(<SurveyParticipationPage />);

    const section = screen.getByRole('heading', { name: '내 응답 이력' }).closest('section');
    if (section === null) throw new Error('response history section is missing');
    await userEvent.setup().click(await within(section).findByRole('button', { name: '더 보기' }));

    expect(await within(section).findByText('지난 분기 업무 흐름')).toBeInTheDocument();
    expect(
      requests.some(
        (request) => request.pathname === '/me/survey-responses' && request.cursor === cursor,
      ),
    ).toBe(true);
  });

  it('shows continuation loading and keeps loaded rows when a continuation can be retried', async () => {
    const nextSurvey = {
      ...answerableSurvey,
      survey_id: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
      display_id: 'SRV-22',
      title: '분기 업무 흐름 설문',
    };
    installFetch({
      answerable: answerableSurveysResponseSchema.parse({
        items: [answerableSurvey],
        page: { has_more: true, cursor: 'answerable-next-page' },
      }),
      answerableNextPage: answerableSurveysResponseSchema.parse({
        items: [nextSurvey],
        page: { has_more: false },
      }),
      answerableNextPageErrorOnce: true,
    });
    renderWithQuery(<SurveyParticipationPage />);

    await userEvent.setup().click(await screen.findByRole('button', { name: '더 보기' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      '추가 설문을 불러오지 못했습니다.',
    );
    expect(screen.getByRole('link', { name: /Q3 사용성 진단/ })).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: '다시 시도' }));
    expect(await screen.findByRole('link', { name: /분기 업무 흐름 설문/ })).toBeInTheDocument();
  });

  it('marks a 설문 continuation as loading while the next page is pending', async () => {
    installFetch({
      answerable: answerableSurveysResponseSchema.parse({
        items: [answerableSurvey],
        page: { has_more: true, cursor: 'answerable-next-page' },
      }),
      pendingAnswerableNextPage: true,
    });
    renderWithQuery(<SurveyParticipationPage />);

    await userEvent.setup().click(await screen.findByRole('button', { name: '더 보기' }));

    expect(await screen.findByRole('button', { name: '불러오는 중…' })).toBeDisabled();
  });

  it('shows both empty regions when there is no answerable or submitted 설문', async () => {
    installFetch({ answerable: { items: [], page: { has_more: false } } });
    renderWithQuery(<SurveyParticipationPage />);

    expect(await screen.findByText('응답할 설문이 없습니다.')).toBeInTheDocument();
    expect(screen.getByText('응답한 설문이 없습니다.')).toBeInTheDocument();
  });

  it('shows a retry action for a failed list region', async () => {
    const { fetchMock } = installFetch({ answerableErrorOnce: true });
    renderWithQuery(<SurveyParticipationPage />);

    const retry = await screen.findByRole('button', { name: '다시 시도' });
    await userEvent.setup().click(retry);

    expect(await screen.findByRole('link', { name: /Q3 사용성 진단/ })).toBeInTheDocument();
    expect(fetchMock.mock.calls.length).toBeGreaterThan(2);
  });

  it('retries a failed response history region', async () => {
    installFetch({
      answerable: answerableSurveysResponseSchema.parse({ items: [], page: { has_more: false } }),
      history: completedHistory,
      historyErrorOnce: true,
    });
    renderWithQuery(<SurveyParticipationPage />);

    const section = screen.getByRole('heading', { name: '내 응답 이력' }).closest('section');
    if (section === null) throw new Error('response history section is missing');
    const historyRegion = within(section);
    expect(await historyRegion.findByText('응답 이력을 불러오지 못했습니다.')).toBeInTheDocument();
    await userEvent.setup().click(historyRegion.getByRole('button', { name: '다시 시도' }));

    expect(await historyRegion.findByText('Q3 사용성 진단')).toBeInTheDocument();
  });
});

describe('respondent form', () => {
  it('shows directional rating labels and submits the selected numeric value', async () => {
    const { requests } = installFetch({ form: ratingForm() });
    renderWithQuery(<RespondSurveyPage surveyId={surveyId} />);

    const ratingGroup = await screen.findByRole('group', { name: /사용 빈도는 어떠했나요/ });
    expect(within(ratingGroup).getAllByRole('radio')).toHaveLength(5);
    expect(within(ratingGroup).getByText('훨씬 자주')).toBeInTheDocument();
    expect(within(ratingGroup).getByText('거의 없음')).toBeInTheDocument();
    await userEvent.setup().click(within(ratingGroup).getByRole('radio', { name: '5' }));
    await userEvent.setup().click(screen.getByRole('button', { name: '제출' }));

    expect(await screen.findByText('응답이 제출되었습니다')).toBeInTheDocument();
    const submission = requests.find((request) => request.method === 'POST');
    expect(surveyResponseSubmissionSchema.parse(submission?.body)).toEqual({
      answers: [{ question_id: firstQuestion.id, value: 5 }],
    });
  });

  it('exposes the focus-visible ring contract on every rating chip', async () => {
    installFetch({ form: ratingForm() });
    renderWithQuery(<RespondSurveyPage surveyId={surveyId} />);

    const group = await screen.findByRole('group', { name: /사용 빈도는 어떠했나요/ });
    for (const radio of within(group).getAllByRole('radio')) {
      expect(radio.closest('label')).toHaveClass(
        'has-[:focus-visible]:ring-2',
        'has-[:focus-visible]:ring-focus-ring',
        'has-[:focus-visible]:ring-offset-2',
      );
    }
  });

  it('moves the rating with an arrow key and submits that score', async () => {
    const user = userEvent.setup();
    const { requests } = installFetch({ form: ratingForm() });
    renderWithQuery(<RespondSurveyPage surveyId={surveyId} />);

    const ratingGroup = await screen.findByRole('group', { name: /사용 빈도는 어떠했나요/ });
    const radios = within(ratingGroup).getAllByRole('radio');
    expect(radios).toHaveLength(5);
    radios[0]?.focus();
    await user.keyboard('{ArrowRight}');

    const checked = within(ratingGroup).getByRole('radio', { checked: true });
    const score = Number((checked as HTMLInputElement).value);
    expect(score).toBe(2);
    await user.click(screen.getByRole('button', { name: '제출' }));

    expect(await screen.findByText('응답이 제출되었습니다')).toBeInTheDocument();
    const submission = requests.find((request) => request.method === 'POST');
    expect(surveyResponseSubmissionSchema.parse(submission?.body)).toEqual({
      answers: [{ question_id: firstQuestion.id, value: score }],
    });
  });

  it('shows a saved description under the title and omits it when empty', async () => {
    installFetch({
      form: surveyRespondentFormDtoSchema.parse({
        ...formDto,
        survey: { ...formDto.survey, description: '배포 맥락' },
      }),
    });
    const described = renderWithQuery(<RespondSurveyPage surveyId={surveyId} />);
    expect(await screen.findByText('배포 맥락')).toBeInTheDocument();
    expect(screen.queryByText('아직 설명이 추가되지 않았습니다.')).not.toBeInTheDocument();
    described.unmount();

    installFetch();
    renderWithQuery(<RespondSurveyPage surveyId={surveyId} />);
    expect(await screen.findByText('사용하기 쉬웠나요?')).toBeInTheDocument();
    expect(screen.queryByText('배포 맥락')).not.toBeInTheDocument();
    expect(screen.queryByText('아직 설명이 추가되지 않았습니다.')).not.toBeInTheDocument();
  });

  it('shows the already-submitted message and back link when the form load conflicts', async () => {
    installFetch({
      formStatus: 409,
      formCode: 'conflict.survey_response_already_submitted',
    });
    renderWithQuery(<RespondSurveyPage surveyId={surveyId} />);

    expect(await screen.findByText('이 설문에는 이미 응답을 제출했습니다.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '설문 참여로 돌아가기' })).toHaveAttribute(
      'href',
      '/surveys/participate',
    );
    expect(screen.queryByTestId('survey-respondent-form')).not.toBeInTheDocument();
  });

  it('keeps a branch hidden until its single-choice trigger is selected', async () => {
    installFetch();
    renderWithQuery(<RespondSurveyPage surveyId={surveyId} />);

    expect(await screen.findByText('사용하기 쉬웠나요?')).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: '어떤 점이 좋았나요?' })).not.toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('radio', { name: '예' }));
    expect(await screen.findByRole('textbox', { name: '어떤 점이 좋았나요?' })).toBeInTheDocument();
  });

  it('drops the completion notice when the route switches to another 설문', async () => {
    const otherId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    const otherForm = surveyRespondentFormDtoSchema.parse({
      survey: { ...formDto.survey, id: otherId, title: '다른 설문' },
      questions: [{ ...firstQuestion, kind: 'text', prompt: '다른 설문 질문', options: null }],
    });
    const { fetchMock } = installFetch({ form: textForm(true) });
    const delegate = fetchMock.getMockImplementation();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
        new URL(String(input), 'http://localhost').pathname === `/surveys/${otherId}/form`
          ? jsonResponse(otherForm)
          : delegate?.(input, init),
      ),
    );
    const view = renderWithQuery(<RespondSurveyPage surveyId={surveyId} />);

    fireEvent.change(await screen.findByRole('textbox', { name: /사용 경험을 적어주세요/ }), {
      target: { value: '좋아요' },
    });
    await userEvent.setup().click(screen.getByRole('button', { name: '제출' }));
    expect(await screen.findByText('응답이 제출되었습니다')).toBeInTheDocument();

    view.rerender(
      <QueryClientProvider client={view.client}>
        <RespondSurveyPage surveyId={otherId} />
      </QueryClientProvider>,
    );

    expect(await screen.findByRole('textbox', { name: '다른 설문 질문' })).toBeInTheDocument();
    expect(screen.queryByText('응답이 제출되었습니다')).not.toBeInTheDocument();
  });

  it('counts visible questions and non-empty visible answers in respondent progress', async () => {
    const optionalBranchForm = surveyRespondentFormDtoSchema.parse({
      ...formDto,
      questions: formDto.questions.map((question) =>
        question.id === childId ? { ...question, is_required: false } : question,
      ),
    });
    installFetch({ form: optionalBranchForm });
    renderWithQuery(<RespondSurveyPage surveyId={surveyId} />);

    expect(await screen.findByText('1개 질문 · 0개 응답')).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('radio', { name: '예' }));
    expect(screen.getByText('2개 질문 · 1개 응답')).toBeInTheDocument();
    const optionalAnswer = screen.getByRole('textbox', { name: '어떤 점이 좋았나요?' });
    fireEvent.change(optionalAnswer, { target: { value: '좋았어요.' } });
    expect(screen.getByText('2개 질문 · 2개 응답')).toBeInTheDocument();
    fireEvent.change(optionalAnswer, { target: { value: '' } });
    expect(screen.getByText('2개 질문 · 1개 응답')).toBeInTheDocument();

    await userEvent.setup().click(screen.getByRole('radio', { name: '아니오' }));
    expect(screen.getByText('1개 질문 · 1개 응답')).toBeInTheDocument();
  });

  it('blocks missing required answers inline without sending a request', async () => {
    const { requests } = installFetch();
    renderWithQuery(<RespondSurveyPage surveyId={surveyId} />);

    await screen.findByText('사용하기 쉬웠나요?');
    await userEvent.setup().click(screen.getByRole('button', { name: '제출' }));

    expect(await screen.findByText('한 개 이상 응답해 주세요.')).toBeInTheDocument();
    expect(screen.getByText('응답을 입력해 주세요.')).toBeInTheDocument();
    expect(requests.filter((request) => request.method === 'POST')).toHaveLength(0);
  });

  it('blocks text over 4000 code points without sending a request', async () => {
    const { requests } = installFetch({ form: textForm(true) });
    renderWithQuery(<RespondSurveyPage surveyId={surveyId} />);

    const textArea = await screen.findByRole('textbox', { name: '사용 경험을 적어주세요.' });
    fireEvent.change(textArea, { target: { value: '🙂'.repeat(4001) } });
    await userEvent.setup().click(screen.getByRole('button', { name: '제출' }));

    expect(await screen.findByText('응답은 4000자 이내로 입력해 주세요.')).toBeInTheDocument();
    expect(requests.filter((request) => request.method === 'POST')).toHaveLength(0);
  });

  it('omits an empty optional answer and requires at least one answer', async () => {
    const { requests } = installFetch({ form: textForm(false) });
    renderWithQuery(<RespondSurveyPage surveyId={surveyId} />);

    await screen.findByRole('textbox', { name: '사용 경험을 적어주세요.' });
    await userEvent.setup().click(screen.getByRole('button', { name: '제출' }));

    expect(await screen.findByText('한 개 이상 응답해 주세요.')).toBeInTheDocument();
    expect(screen.queryByText('응답을 입력해 주세요.')).not.toBeInTheDocument();
    expect(requests.filter((request) => request.method === 'POST')).toHaveLength(0);
  });

  it('submits only visible answers with the shared body schema and an idempotency key', async () => {
    const { requests } = installFetch();
    renderWithQuery(<RespondSurveyPage surveyId={surveyId} />);
    await screen.findByText('사용하기 쉬웠나요?');
    await userEvent.setup().click(screen.getByRole('radio', { name: '예' }));
    fireEvent.change(screen.getByRole('textbox', { name: '어떤 점이 좋았나요?' }), {
      target: { value: '숨겨질 응답' },
    });
    await userEvent.setup().click(screen.getByRole('radio', { name: '아니오' }));
    await userEvent.setup().click(screen.getByRole('button', { name: '제출' }));

    const submittedText = await screen.findByText('응답이 제출되었습니다');
    expect(submittedText).toBeInTheDocument();
    expect(document.activeElement).toBe(submittedText);
    expect(submittedText.closest('output')).not.toBeNull();
    expect(screen.getByRole('link', { name: '설문 참여로 돌아가기' })).toHaveAttribute(
      'href',
      '/surveys/participate',
    );
    const request = requests.find((item) => item.method === 'POST');
    expect(request?.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/i);
    expect(surveyResponseSubmissionSchema.parse(request?.body)).toEqual({
      answers: [{ question_id: parentId, value: 'no' }],
    });
  });

  it('trims text answers before submission', async () => {
    const { requests } = installFetch();
    renderWithQuery(<RespondSurveyPage surveyId={surveyId} />);
    await screen.findByText('사용하기 쉬웠나요?');
    await userEvent.setup().click(screen.getByRole('radio', { name: '예' }));
    fireEvent.change(screen.getByRole('textbox', { name: '어떤 점이 좋았나요?' }), {
      target: { value: '  좋았어요.  ' },
    });
    await userEvent.setup().click(screen.getByRole('button', { name: '제출' }));

    expect(await screen.findByText('응답이 제출되었습니다')).toBeInTheDocument();
    const request = requests.find((item) => item.method === 'POST');
    expect(surveyResponseSubmissionSchema.parse(request?.body)).toEqual({
      answers: [
        { question_id: parentId, value: 'yes' },
        { question_id: childId, value: '좋았어요.' },
      ],
    });
  });

  it('shows a 422 validation summary without leaving the form', async () => {
    installFetch({ postStatuses: [{ status: 422, code: 'validation.failed' }] });
    renderWithQuery(<RespondSurveyPage surveyId={surveyId} />);
    await screen.findByText('사용하기 쉬웠나요?');
    await userEvent.setup().click(screen.getByRole('radio', { name: '아니오' }));
    await userEvent.setup().click(screen.getByRole('button', { name: '제출' }));

    expect(await screen.findByText('입력값이 올바르지 않습니다.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '제출' })).toBeInTheDocument();
  });

  it.each([
    ['conflict.survey_not_open', '이 설문은 현재 응답을 받을 수 없습니다.'],
    ['conflict.survey_response_already_submitted', '이 설문에는 이미 응답을 제출했습니다.'],
  ])('keeps answers visible and blocks submit on %s', async (code, message) => {
    installFetch({ postStatuses: [{ status: 409, code }] });
    renderWithQuery(<RespondSurveyPage surveyId={surveyId} />);
    await screen.findByText('사용하기 쉬웠나요?');
    await userEvent.setup().click(screen.getByRole('radio', { name: '아니오' }));
    await userEvent.setup().click(screen.getByRole('button', { name: '제출' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(screen.getByRole('radio', { name: '아니오' })).toBeChecked();
    expect(screen.getByRole('button', { name: '제출' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('button', { name: '제출' })).not.toBeDisabled();
    expect(screen.getByRole('link', { name: '설문 참여로 돌아가기' })).toHaveAttribute(
      'href',
      '/surveys/participate',
    );
  });

  it('keeps submit aria-disabled on 409, focuses RespondentPageMessage when refused re-read replaces the form, and does not focus on direct closed open (#4819)', async () => {
    // 1. Direct open of a closed survey: message takes no focus.
    installFetch({ formStatus: 409, formCode: 'conflict.survey_not_open' });
    const direct = renderWithQuery(<RespondSurveyPage surveyId={surveyId} />);
    const directAlert = await screen.findByRole('alert');
    expect(directAlert).toHaveTextContent('이 설문은 현재 응답을 받을 수 없습니다.');
    expect(document.activeElement).not.toBe(directAlert);
    direct.unmount();

    // 2. Submit answered with 409: submit button stays aria-disabled (not native disabled) while form is shown,
    //    then when the refused re-read replaces the form with RespondentPageMessage, focus moves to the message.
    let form409 = false;
    let postCount = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input), 'http://localhost');
        const method = (init?.method ?? 'GET').toUpperCase();
        if (url.pathname === `/surveys/${surveyId}/form` && method === 'GET') {
          if (form409) {
            return jsonResponse({ code: 'conflict.survey_not_open', message: 'survey is not open' }, 409);
          }
          return jsonResponse(formDto);
        }
        if (url.pathname === `/surveys/${surveyId}/responses` && method === 'POST') {
          postCount += 1;
          return jsonResponse({ code: 'conflict.survey_not_open', message: 'survey is not open' }, 409);
        }
        return jsonResponse({ items: [], page: { has_more: false } });
      }),
    );

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    renderWithQuery(<RespondSurveyPage surveyId={surveyId} />, client);
    await screen.findByText('사용하기 쉬웠나요?');
    const user = userEvent.setup();
    await user.click(screen.getByRole('radio', { name: '아니오' }));
    const submitButton = screen.getByRole('button', { name: '제출' });
    submitButton.focus();
    await user.keyboard('{Enter}');

    await screen.findByRole('alert');
    expect(submitButton).toHaveAttribute('aria-disabled', 'true');
    expect(submitButton).not.toBeDisabled();
    expect(document.activeElement).toBe(submitButton);
    await user.click(submitButton);
    expect(postCount).toBe(1);

    // Refused re-read replaces the form with RespondentPageMessage -> focus goes to the survey page region.
    form409 = true;
    await act(async () => {
      await client.invalidateQueries();
    });
    await waitFor(() => expect(screen.queryByRole('button', { name: '제출' })).toBeNull());
    expect(screen.getByRole('alert')).toBeVisible();
    expect(document.activeElement).toBe(screen.getByRole('region', { name: '설문 참여' }));
  });

  it('does not steal focus on 409 replacement when focus left the form via deliberate blur or moved elsewhere (#4819-R)', async () => {
    let form409 = false;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(typeof input === 'string' ? input : input.toString(), 'http://localhost');
        if (url.pathname === `/surveys/${surveyId}/form`) {
          if (form409) {
            return jsonResponse({ code: 'conflict.survey_not_open', message: 'survey is not open' }, 409);
          }
          return jsonResponse(formDto);
        }
        return jsonResponse({ items: [], page: { has_more: false } });
      }),
    );

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    renderWithQuery(<RespondSurveyPage surveyId={surveyId} />, client);
    await screen.findByText('사용하기 쉬웠나요?');

    // Deliberately blur out of the form before 409 replaces it -> focus stays on body.
    const submitButton = screen.getByRole('button', { name: '제출' });
    submitButton.focus();
    submitButton.blur();
    expect(document.activeElement).toBe(document.body);

    form409 = true;
    await act(async () => {
      await client.invalidateQueries();
    });
    await waitFor(() => expect(screen.queryByRole('button', { name: '제출' })).toBeNull());
    expect(screen.getByRole('alert')).toBeVisible();
    expect(document.activeElement).toBe(document.body);
  });

  it('reuses the idempotency key when retrying an unchanged payload', async () => {
    const { requests } = installFetch({ postStatuses: [{ status: 500 }, { status: 201 }] });
    renderWithQuery(<RespondSurveyPage surveyId={surveyId} />);
    await screen.findByText('사용하기 쉬웠나요?');
    await userEvent.setup().click(screen.getByRole('radio', { name: '아니오' }));
    await userEvent.setup().click(screen.getByRole('button', { name: '제출' }));
    await screen.findByText('일시적 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.');
    await userEvent.setup().click(screen.getByRole('button', { name: '제출' }));

    expect(await screen.findByText('응답이 제출되었습니다')).toBeInTheDocument();
    const keys = requests
      .filter((request) => request.method === 'POST')
      .map((request) => request.idempotencyKey);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
  });

  it('shows a rejected fetch and retries the unchanged payload with the same idempotency key', async () => {
    const { requests } = installFetch({ postNetworkErrorOnce: true });
    renderWithQuery(<RespondSurveyPage surveyId={surveyId} />);
    await screen.findByText('사용하기 쉬웠나요?');
    await userEvent.setup().click(screen.getByRole('radio', { name: '아니오' }));
    await userEvent.setup().click(screen.getByRole('button', { name: '제출' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      '일시적 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.',
    );
    expect(screen.getByRole('button', { name: '제출' })).toBeEnabled();
    await userEvent.setup().click(screen.getByRole('button', { name: '제출' }));

    expect(await screen.findByText('응답이 제출되었습니다')).toBeInTheDocument();
    const submissions = requests.filter((request) => request.method === 'POST');
    expect(submissions).toHaveLength(2);
    expect(submissions[0]?.body).toEqual(submissions[1]?.body);
    expect(submissions[0]?.idempotencyKey).toBe(submissions[1]?.idempotencyKey);
  });

  it('mints a new idempotency key when the payload changes after a failure', async () => {
    const { requests } = installFetch({ postStatuses: [{ status: 500 }, { status: 201 }] });
    renderWithQuery(<RespondSurveyPage surveyId={surveyId} />);
    await screen.findByText('사용하기 쉬웠나요?');
    await userEvent.setup().click(screen.getByRole('radio', { name: '아니오' }));
    await userEvent.setup().click(screen.getByRole('button', { name: '제출' }));
    await screen.findByText('일시적 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.');

    await userEvent.setup().click(screen.getByRole('radio', { name: '예' }));
    fireEvent.change(screen.getByRole('textbox', { name: '어떤 점이 좋았나요?' }), {
      target: { value: '좋았어요.' },
    });
    await userEvent.setup().click(screen.getByRole('button', { name: '제출' }));

    expect(await screen.findByText('응답이 제출되었습니다')).toBeInTheDocument();
    const keys = requests
      .filter((request) => request.method === 'POST')
      .map((request) => request.idempotencyKey);
    expect(keys).toHaveLength(2);
    expect(keys[0]).not.toBe(keys[1]);
  });

  it('renders the existing not-found state for a missing 설문', async () => {
    installFetch({ formStatus: 404 });
    renderWithQuery(<RespondSurveyPage surveyId={surveyId} />);

    expect(await screen.findByText('설문을 찾을 수 없습니다.')).toBeInTheDocument();
  });

  it('keeps the completion notice when a focus refetch of the form answers already-submitted', async () => {
    const { requests } = installFetch({ formConflictAfterSubmit: true });
    renderWithQuery(<RespondSurveyPage surveyId={surveyId} />);
    await screen.findByText('사용하기 쉬웠나요?');
    await userEvent.setup().click(screen.getByRole('radio', { name: '아니오' }));
    await userEvent.setup().click(screen.getByRole('button', { name: '제출' }));
    expect(await screen.findByText('응답이 제출되었습니다')).toBeInTheDocument();
    const formGets = () =>
      requests.filter((r) => r.pathname === `/surveys/${surveyId}/form`).length;
    const before = formGets();

    await act(async () => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });

    await waitFor(() => expect(formGets()).toBeGreaterThan(before));
    await act(async () => {});
    expect(screen.queryByText('이 설문에는 이미 응답을 제출했습니다.')).not.toBeInTheDocument();
    expect(screen.getByText('응답이 제출되었습니다')).toBeInTheDocument();
  });

  it('invalidates answerable 설문 and response history after submission', async () => {
    installFetch();
    renderWithQuery(
      <>
        <SurveyParticipationPage />
        <AnswerableSurveysPanel />
        <RespondSurveyPage surveyId={surveyId} />
      </>,
    );
    await screen.findAllByRole('link', { name: /Q3 사용성 진단/ });
    await userEvent.setup().click(screen.getByRole('radio', { name: '아니오' }));
    await userEvent.setup().click(screen.getByRole('button', { name: '제출' }));

    expect(await screen.findByText('응답이 제출되었습니다')).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.queryAllByRole('link', { name: /Q3 사용성 진단/ })).toHaveLength(0);
    });
    expect(await screen.findByText('Q3 사용성 진단')).toBeInTheDocument();
  });
});

describe('respond route', () => {
  it('renders the routed 설문 form once it loads', async () => {
    installFetch({ form: formDto });
    const rootRoute = createRootRoute({
      component: () => <Outlet />,
    });
    const respondRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: '/surveys/$surveyId/respond',
      component: () => <RespondSurveyPage surveyId={surveyId} />,
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([respondRoute]),
      history: createMemoryHistory({ initialEntries: [`/surveys/${surveyId}/respond`] }),
    });
    await router.load();

    renderWithQuery(<RouterProvider router={router} />);

    expect(await screen.findByTestId('survey-respondent-form')).toBeInTheDocument();
  });
});

describe('Home answerable 설문 panel', () => {
  it('limits the populated list to five answerable 설문 with response actions', async () => {
    const items = Array.from({ length: 6 }, (_, index) => ({
      ...answerableSurvey,
      survey_id: `${String(index + 1).padStart(8, '0')}-aaaa-4aaa-8aaa-aaaaaaaaaaaa`,
      display_id: `SRV-${index + 1}`,
      title: `설문 ${index + 1}`,
    }));
    installFetch({ answerable: { items, page: { has_more: true, cursor: 'next' } } });
    renderWithQuery(<AnswerableSurveysPanel />);

    const list = await screen.findByTestId('home-answerable-surveys-list');
    const responseActions = within(list).getAllByRole('link', { name: '응답하기' });
    expect(responseActions).toHaveLength(5);
    expect(responseActions[0]).toHaveAttribute('href', `/surveys/${items[0]?.survey_id}/respond`);
    expect(screen.getByRole('link', { name: '설문 참여에서 모두 보기' })).toHaveAttribute(
      'href',
      '/surveys/participate',
    );
  });

  it('shows an empty state when the actor has no answerable 설문', async () => {
    installFetch({ answerable: { items: [], page: { has_more: false } } });
    renderWithQuery(<AnswerableSurveysPanel />);

    const emptyRow = await screen.findByText('응답할 설문이 없습니다.');
    expect(emptyRow.tagName).toBe('P');
  });

  it('shows a loading state while the answerable list is pending', async () => {
    const { fetchMock } = installFetch({ pendingAnswerable: true });
    renderWithQuery(<AnswerableSurveysPanel />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());

    expect(screen.getByTestId('home-answerable-surveys-loading')).toBeInTheDocument();
  });

  it('retries an error state and then renders the 설문 row', async () => {
    installFetch({ answerableErrorOnce: true });
    renderWithQuery(<AnswerableSurveysPanel />);
    await userEvent.setup().click(await screen.findByRole('button', { name: '다시 시도' }));

    expect(await screen.findByRole('link', { name: /Q3 사용성 진단/ })).toBeInTheDocument();
  });
});

describe('platform bridge screens (embedded)', () => {
  function HostLinkProbe({ to, children }: HostLinkProps) {
    return (
      <a href="#host" data-host-to={to}>
        {children}
      </a>
    );
  }
  function inHost(node: ReactNode) {
    return (
      <HostSeamProvider
        value={{
          canLink: () => true,
          Link: HostLinkProbe,
          notifyError: () => undefined,
          notifySuccess: () => undefined,
        }}
      >
        {node}
      </HostSeamProvider>
    );
  }

  it('hides management before approval and during paused, in-flight, and failed scope refreshes', async () => {
    const scopeKey = ['permission-scope', 'survey.manage'];
    const scope = { scope: { kind: 'scoped', managed_system_ids: [surveyId] } };
    const empty = { items: [], page: { has_more: false } };
    const failure = () => jsonResponse({ message: 'Scope unavailable' }, 503);
    let resolveInitial!: (response: Response) => void;
    let resolveRefresh!: (response: Response) => void;
    const initial = new Promise<Response>(resolve => { resolveInitial = resolve; });
    const refresh = new Promise<Response>(resolve => { resolveRefresh = resolve; });
    const readScope = vi.fn(async () => jsonResponse(scope))
      .mockReturnValueOnce(initial)
      .mockReturnValueOnce(refresh);
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://localhost');
      if (url.pathname === '/me/permissions/scope' && url.searchParams.get('capability') === 'survey.manage') return readScope();
      return Promise.resolve(jsonResponse(empty));
    }));

    const target = document.createElement('div');
    document.body.append(target);
    const wasOnline = onlineManager.isOnline();
    const action = () => screen.queryByRole('link', { name: '설문 관리' });
    const expectHidden = () => waitFor(() => { expect(action()).not.toBeInTheDocument(); }, { timeout: 1_000 });
    onlineManager.setOnline(true);
    const { client, unmount } = renderWithQuery(
      <HostSeamProvider value={{
        canLink: () => true,
        Link: HostLinkProbe,
        notifyError: () => undefined,
        notifySuccess: () => undefined,
        usePrimaryActionTarget: () => target,
      }}>
        <SurveyParticipationScreen variant="embedded" />
      </HostSeamProvider>,
    );
    const refetchScope = () => client.refetchQueries({ queryKey: scopeKey, exact: true });
    try {
      expect(await screen.findByText('응답할 설문이 없습니다.')).toBeVisible();
      expect(client.getQueryState(scopeKey)?.status).toBe('pending');
      expect(action()).not.toBeInTheDocument();
      await act(async () => resolveInitial(jsonResponse(scope)));
      expect(await within(target).findByRole('link', { name: '설문 관리' })).toBeVisible();

      await act(async () => {
        onlineManager.setOnline(false);
        await refetchScope();
      });
      expect(client.getQueryState(scopeKey)).toMatchObject({ data: scope, fetchStatus: 'paused' });
      await expect.soft(expectHidden(), 'paused refresh').resolves.toBeUndefined();

      act(() => onlineManager.setOnline(true));
      await waitFor(() => expect(client.getQueryState(scopeKey)?.fetchStatus).toBe('fetching'));
      await expect.soft(expectHidden(), 'in-flight refresh').resolves.toBeUndefined();

      await act(async () => resolveRefresh(failure()));
      await waitFor(() => expect(client.getQueryState(scopeKey)).toMatchObject({ data: scope, fetchStatus: 'idle', status: 'error' }));
      await expect.soft(expectHidden(), 'failed refresh with cached approval').resolves.toBeUndefined();

      await act(refetchScope);
      expect(await within(target).findByRole('link', { name: '설문 관리' })).toBeVisible();
    } finally {
      unmount();
      resolveInitial(failure());
      resolveRefresh(failure());
      target.remove();
      onlineManager.setOnline(wasOnline);
    }
  });

  it('lists 설문 without a main landmark or page heading and links through the host', async () => {
    installFetch({ history: completedHistory });
    renderWithQuery(inHost(<SurveyParticipationScreen variant="embedded" />));

    const respond = await screen.findByText('응답하기');
    expect(respond.closest('a')).toHaveAttribute('data-host-to', `/surveys/${surveyId}/respond`);
    expect(screen.queryByRole('main')).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: '설문 참여' })).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '응답할 설문' })).toBeInTheDocument();
  });

  it('shows the 설문 title as a level-2 heading and the success state after a valid submit', async () => {
    installFetch({ form: textForm(true) });
    renderWithQuery(inHost(<RespondSurveyScreen surveyId={surveyId} variant="embedded" />));

    expect(
      await screen.findByRole('heading', { level: 2, name: formDto.survey.title }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('main')).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 1 })).not.toBeInTheDocument();

    fireEvent.change(screen.getByRole('textbox', { name: '사용 경험을 적어주세요.' }), {
      target: { value: '좋았습니다' },
    });
    await userEvent.setup().click(screen.getByRole('button', { name: '제출' }));

    const success = await screen.findByTestId('survey-response-success');
    const successHeading = within(success).getByRole('heading', { level: 2 });
    expect(successHeading).toHaveTextContent('응답이 제출되었습니다');
    expect(document.activeElement).toBe(successHeading);
    expect(successHeading.closest('output')).not.toBeNull();
    expect(within(success).getByText('설문 참여로 돌아가기').closest('a')).toHaveAttribute(
      'data-host-to',
      '/surveys/participate',
    );
  });
});

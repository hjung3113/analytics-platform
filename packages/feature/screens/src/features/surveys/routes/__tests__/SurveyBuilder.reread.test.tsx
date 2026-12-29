// A read behind the Survey editor that fails in passing must not take the unsaved questions away (#4791). Every case runs on the real
// query client over a mocked HTTP: TanStack Query reports `isError` with `data` still present in that state.
import { S1, installSurveysFetch } from '../../__tests__/surveys-seam-fixtures';
import { type HostSeam, HostSeamProvider } from '../../../../lib/host/host-seam';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { type ReactElement, useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SurveyBuilderScreen } from '../SurveyBuilderScreen';
import { SurveyFollowUpScreen } from '../SurveyFollowUpScreen';
import { SurveyResultsScreen } from '../SurveyResultsScreen';

const DRAFT_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const OTHER_ID = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const OTHER_MS = '99999999-9999-9999-9999-999999999902';
const TYPED = '저장하지 않은 질문';
const REREAD_ERROR = '최신 내용을 불러오지 못했습니다. 지금 보이는 내용은 그대로입니다.';
const NO_PERMISSION = '설문 관리 권한이 없습니다.';
const UNCHECKED = '설문 관리 권한을 확인하지 못했습니다.';
const NOT_FOUND = '설문을 찾을 수 없습니다.';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
type Answer = () => Response;
const failWith = (status: number, code = 'internal.unexpected'): Answer => () => json({ code, message: 'boom' }, status);
const networkError: Answer = () => {
  throw new TypeError('Failed to fetch');
};
const approved: Answer = () => json({ state: 'approved', decision: { allow: true, via: 'role', requestable: null } });
const notApproved: Answer = () => json({ state: 'blocked_non_requestable', decision: { allow: false } });
const draft: Answer = () => json({ ...S1, id: DRAFT_ID, status: 'draft', outcome_task_link: null });

const PASSING: [string, Answer][] = [
  ['503', failWith(503)],
  ['408', failWith(408)],
  ['429', failWith(429, 'rate_limited.actor')],
  ['a network error', networkError],
  ['401', failWith(401, 'auth.session_invalid')],
];

/** `/me` asks again by itself after a 429 and waits seconds for it: that rule is not the subject here. */
const passingFor = (read: Read) => PASSING.filter(([name]) => read !== 'me' || name !== '429');

type Read = 'check' | 'me' | 'survey';
const KEYS: Record<Read, readonly unknown[]> = {
  check: ['permission-check', 'survey.manage', S1.primary_managed_system_id],
  me: ['me'],
  survey: ['surveys', DRAFT_ID],
};
let answers: Record<Read, Answer>;
let meAnswer: Answer | null;
let client: QueryClient;
let registered = 0;
let title: string | null = null;
const onBack = vi.fn();

const seam: HostSeam = {
  canLink: () => true,
  Link: ({ to, children }) => <a href={to}>{children}</a>,
  notifyError: () => {},
  notifySuccess: () => {},
  useNavigate: () => () => {},
  useSearch: () => ({}),
  useTitle: (next) => {
    title = next;
  },
  useUnsavedGuard: (dirty) => {
    useEffect(() => {
      if (!dirty) return;
      registered += 1;
      return () => {
        registered -= 1;
      };
    }, [dirty]);
  },
};
const tree = (element: ReactElement) => (
  <QueryClientProvider client={client}>
    <HostSeamProvider value={seam}>{element}</HostSeamProvider>
  </QueryClientProvider>
);
const builder = (surveyId = DRAFT_ID) => <SurveyBuilderScreen surveyId={surveyId} onBack={onBack} />;

beforeEach(() => {
  onBack.mockReset();
  registered = 0;
  title = null;
  meAnswer = null;
  client = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 1 } } });
  installSurveysFetch();
  const base = globalThis.fetch;
  answers = { check: approved, survey: draft, me: networkError };
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    if (url.pathname === '/me/permissions/check') {
      return url.searchParams.get('managed_system_id') === OTHER_MS ? failWith(503)() : answers.check();
    }
    if (url.pathname === '/me' && meAnswer !== null) return meAnswer();
    if (url.pathname === `/surveys/${DRAFT_ID}`) return answers.survey();
    if (url.pathname === `/surveys/${OTHER_ID}`) {
      return json({
        ...S1,
        id: OTHER_ID,
        status: 'draft',
        title: '다른 설문',
        primary_managed_system_id: OTHER_MS,
        outcome_task_link: null,
      });
    }
    return base(input, init);
  }));
});
afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
  client.clear();
  vi.unstubAllGlobals();
});

function answerWith(read: Read, answer: Answer | null) {
  if (read === 'me') meAnswer = answer;
  else answers[read] = answer ?? (read === 'check' ? approved : draft);
}
async function reread(read: Read, answer: Answer | null) {
  answerWith(read, answer);
  await act(async () => {
    await client.refetchQueries({ queryKey: KEYS[read], exact: true });
    // The query client tells its observers in a later task: without this the assertions would read the screen before the answer.
    await new Promise((resolve) => setTimeout(resolve, 5));
  });
}
const notice = () => screen.queryAllByRole('alert').find((alert) => alert.textContent?.includes(REREAD_ERROR));

/** Opens the editor and leaves one unsaved question in it, with the focus in its prompt. */
async function openWithDraft() {
  render(tree(builder()));
  fireEvent.click(await screen.findByTestId('survey-question-kind-text'));
  const prompt = await screen.findByPlaceholderText('질문을 입력하세요');
  fireEvent.change(prompt, { target: { value: TYPED } });
  prompt.focus();
  await waitFor(() => expect(registered).toBe(1));
  return {
    expectKept: () => {
      expect(screen.getByPlaceholderText('질문을 입력하세요')).toBe(prompt);
      expect(prompt).toHaveValue(TYPED);
      expect(prompt).toHaveFocus();
      expect(screen.getByText('저장되지 않은 변경 사항')).toBeInTheDocument();
      expect(registered).toBe(1);
      expect(title).toBe('SRV-1 · 온보딩 설문');
    },
  };
}
const expectWithdrawn = () => {
  expect(screen.queryByTestId('survey-builder')).toBeNull();
  expect(document.body.textContent).not.toContain(TYPED);
  expect(registered).toBe(0);
};

describe('a read that fails in passing while the editor is open', () => {
  const cases = (['check', 'me', 'survey'] as const).flatMap((read) => passingFor(read).map(([name, answer]) => ({ read, name, answer })));
  it.each(cases)('$read: $name keeps the question, focus and leave question, says so, and reads again', async ({ read, answer }) => {
    const { expectKept } = await openWithDraft();
    await reread(read, answer);
    expectKept();
    await waitFor(() => expect(notice()).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: '뒤로' }));
    expect(await screen.findByText('변경사항이 저장되지 않았습니다')).toBeInTheDocument();
    expect(onBack).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '계속 작성' }));

    answerWith(read, null);
    const retry = within(notice() as HTMLElement).getByRole('button', { name: '다시 시도' });
    retry.focus();
    fireEvent.click(retry);
    await waitFor(() => expect(notice()).toBeUndefined());
    // The focus of the button that left goes to the editor, not to the page.
    expect(screen.getByTestId('survey-builder')).toHaveFocus();
    screen.getByPlaceholderText('질문을 입력하세요').focus();
    expectKept();
  });
});

describe('a read that is refused', () => {
  const refusals: [string, Read, Answer][] = [
    ['403 on the check', 'check', failWith(403, 'permission.denied')],
    ['a check that is not approved', 'check', notApproved],
    ['403 on /me', 'me', failWith(403, 'permission.denied')],
    ['404 on /me', 'me', failWith(404, 'not_found.record')],
    ['403 on the survey', 'survey', failWith(403, 'permission.denied')],
    ['404 on the survey', 'survey', failWith(404, 'not_found.record')],
  ];
  it.each(refusals)('%s withdraws the editor, and a later 503 does not bring it back', async (_name, read, answer) => {
    await openWithDraft();
    await reread(read, answer);
    await waitFor(expectWithdrawn);
    expect(document.body.textContent).toContain(read === 'survey' ? NOT_FOUND : NO_PERMISSION);
    await reread(read, failWith(503));
    expectWithdrawn();
    await reread(read, null);
    expect(await screen.findByTestId('survey-builder')).toBeInTheDocument();
    expect(document.body.textContent).not.toContain(TYPED);
  });

  // Every screen shares the session read: the gate closes on its refusal, and the others keep the identity.
  it.each([403, 404])('%s on /me leaves the identity in the cache', async (status) => {
    await openWithDraft();
    const session = client.getQueryData(KEYS.me);
    expect(session).toBeDefined();
    await reread('me', failWith(status));
    await waitFor(expectWithdrawn);
    expect(client.getQueryData(KEYS.me)).toBe(session);
    await reread('me', failWith(503));
    expectWithdrawn();
    expect(client.getQueryData(KEYS.me)).toBe(session);
  });

  it('a first /me that is refused shows the missing permission through a later 503, and an answer opens the editor', async () => {
    answerWith('me', failWith(403, 'permission.denied'));
    render(tree(builder()));
    await waitFor(() => expect(document.body.textContent).toContain(NO_PERMISSION));
    await reread('me', failWith(503));
    expect(document.body.textContent).toContain(NO_PERMISSION);
    await reread('me', null);
    expect(await screen.findByTestId('survey-builder')).toBeInTheDocument();
  });
});

describe('a first read without an answer', () => {
  it.each((['check', 'me'] as const).flatMap((read) => passingFor(read).map(([name, answer]) => ({ read, name, answer }))))(
    '$read: $name opens no editor and claims no missing permission, and the retry opens it',
    async ({ read, answer }) => {
      answerWith(read, answer);
      render(tree(builder()));
      expect(await screen.findByText(UNCHECKED)).toBeInTheDocument();
      expect(screen.queryByTestId('survey-builder')).toBeNull();
      expect(document.body.textContent).not.toContain(NO_PERMISSION);
      answerWith(read, null);
      fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
      expect(await screen.findByTestId('survey-builder')).toBeInTheDocument();
    },
  );

  it('survey: 503 does not say that the survey is missing, and the retry opens it', async () => {
    answers.survey = failWith(503);
    render(tree(builder()));
    expect(await screen.findByText('설문을 불러오지 못했습니다.')).toBeInTheDocument();
    expect(document.body.textContent).not.toContain(NOT_FOUND);
    answers.survey = draft;
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(await screen.findByTestId('survey-builder')).toBeInTheDocument();
  });
});

describe('a first read that waits for the network', () => {
  it('says that it loads, not that the survey is missing, and opens the editor once online', async () => {
    onlineManager.setOnline(false);
    render(tree(builder()));
    await waitFor(() => expect(client.getQueryState(KEYS.survey)?.fetchStatus).toBe('paused'));
    expect(document.body.textContent).not.toContain(NOT_FOUND);
    expect(screen.getByText('불러오는 중…')).toBeInTheDocument();
    act(() => onlineManager.setOnline(true));
    expect(await screen.findByTestId('survey-builder')).toBeInTheDocument();
  });
});

describe('another survey, Managed System or reader', () => {
  it('does not get the answer of the former Managed System', async () => {
    const view = render(tree(builder()));
    await screen.findByTestId('survey-builder');
    view.rerender(tree(builder(OTHER_ID)));
    expect(await screen.findByText(UNCHECKED)).toBeInTheDocument();
    expect(screen.queryByTestId('survey-builder')).toBeNull();
  });

  it('does not get the draft of the former survey, also when both are already read', async () => {
    client.setQueryData(['permission-check', 'survey.manage', OTHER_MS], { state: 'approved', decision: { allow: true } });
    const view = render(tree(builder(OTHER_ID)));
    await screen.findByTestId('survey-builder');
    view.rerender(tree(builder()));
    fireEvent.change(await screen.findByDisplayValue('온보딩 설문'), { target: { value: TYPED } });
    view.rerender(tree(builder(OTHER_ID)));
    expect(await screen.findByDisplayValue('다른 설문')).toBeInTheDocument();
    expect(registered).toBe(0);
  });

  it('starts from no answer once the host cleared the cache for another reader', async () => {
    const view = render(tree(builder()));
    await screen.findByTestId('survey-builder');
    view.unmount();
    client.clear();
    answers.check = failWith(503);
    render(tree(builder()));
    expect(await screen.findByText(UNCHECKED)).toBeInTheDocument();
    expect(screen.queryByTestId('survey-builder')).toBeNull();
  });
});

describe('the results and follow-up screens on the same gate', () => {
  const RESULTS_UNCHECKED = '설문 결과 권한을 확인하지 못했습니다.';
  const READ_CHECK = ['permission-check', 'survey.read', S1.primary_managed_system_id];
  const screens: [string, ReactElement, () => HTMLElement | null][] = [
    ['results', <SurveyResultsScreen key="r" surveyId={DRAFT_ID} />, () => screen.queryByTestId('survey-result-header')],
    ['follow-up', <SurveyFollowUpScreen key="f" surveyId={DRAFT_ID} />, () => screen.queryByText('후속 검토를 사용할 수 없습니다.')],
  ];
  it.each(screens)('%s: stays through a 503 of the check and says so', async (_name, element, shown) => {
    render(tree(element));
    await waitFor(() => expect(shown()).not.toBeNull());
    const before = shown();
    answers.check = failWith(503);
    await act(async () => {
      await client.refetchQueries({ queryKey: READ_CHECK, exact: true });
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    expect(shown()).toBe(before);
    expect(notice()).toBeTruthy();
    answers.check = approved;
    fireEvent.click(within(notice() as HTMLElement).getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(notice()).toBeUndefined());
    expect(shown()).toBe(before);
  });

  it.each(screens)('%s: a first check that fails claims no missing permission, and the retry opens it', async (_name, element, shown) => {
    answers.check = failWith(503);
    render(tree(element));
    expect(await screen.findByText(RESULTS_UNCHECKED)).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('설문 결과를 볼 권한이 없습니다.');
    answers.check = approved;
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(shown()).not.toBeNull());
  });
});

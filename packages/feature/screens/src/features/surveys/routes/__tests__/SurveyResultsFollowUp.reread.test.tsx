// A read behind the results or the follow-up screen that fails in passing must not take what the reader typed there (#4791). The builder
// has its own file; the rule is the same. Every case runs on the real query client over a mocked HTTP.
import { MS_1, S1, S1_ID, installSurveysFetch } from '../../__tests__/surveys-seam-fixtures';
import { type HostSeam, HostSeamProvider } from '../../../../lib/host/host-seam';
import { DetailPanelSlotProvider, useDetailPanelSlotHost } from '@ap/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { retireRefusedAnswers } from '../../../../lib/query/refused-read';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { surveyKeys } from '../../hooks/useSurveys';
import { SurveyFollowUpScreen } from '../SurveyFollowUpScreen';
import { SurveyResultsScreen } from '../SurveyResultsScreen';

const QUESTION = '33333333-3333-4333-8333-333333333333';
const RESPONSE = '55555555-5555-4555-8555-555555555555';
const EXCERPT = '66666666-6666-4666-8666-666666666661';
const FINDING = '77777777-7777-4777-8777-777777777777';
const TYPED = '보내지 않은 글';
const REREAD_ERROR = '최신 내용을 불러오지 못했습니다. 지금 보이는 내용은 그대로입니다.';
const NOT_FOUND = '설문을 찾을 수 없습니다.';
const LOAD_FAILED = '설문을 불러오지 못했습니다.';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
type Answer = () => Response;
const failWith = (status: number, code = 'internal.unexpected'): Answer => () => json({ code, message: 'boom' }, status);
const networkError: Answer = () => {
  throw new TypeError('Failed to fetch');
};

const holderResults: Answer = () => json({
  survey_id: S1_ID,
  status: 'closed',
  identity_protected: true,
  personal_response_access: 'allowed',
  response_count: 6,
  response_state: 'visible',
  anonymity_threshold: 5,
  questions: [{
    question_id: QUESTION,
    visibility: 'visible',
    kind: 'text',
    answer_count: 6,
    distribution: null,
    excerpts: [{ id: EXCERPT, text: '승인된 발췌 A', response_id: RESPONSE }],
  }],
  next_actions: [
    { id: 'create_finding', availability: 'allowed', intent: 'open_finding_draft' },
    { id: 'request_task', availability: 'allowed', intent: 'open_task_request_draft', source_finding_id: FINDING },
  ],
});
const holderFollowUp: Answer = () => json({
  survey_id: S1_ID,
  classifiable: true,
  follow_up_needed: true,
  personal_access: true,
  items: [{
    response_id: RESPONSE,
    response_number: 4,
    submitted_at: '2026-09-21T00:00:00.000Z',
    low_answers: [{ question_id: QUESTION, question_label: '만족도', value: 2, rating_min: 1, rating_max: 5 }],
    resolution: 'open',
    finding: null,
    decision: null,
    next_actions: [
      { id: 'create_finding', availability: 'allowed' },
      { id: 'mark_no_follow_up', availability: 'allowed' },
    ],
  }],
});
const finding: Answer = () => json({
  id: FINDING,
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

type GateRead = 'survey' | 'check' | 'me';
type Read = GateRead | 'results' | 'followUp' | 'finding';
const PATHS: Record<Read, string> = {
  survey: `/surveys/${S1_ID}`,
  check: '/me/permissions/check',
  me: '/me',
  results: `/surveys/${S1_ID}/results`,
  followUp: `/surveys/${S1_ID}/outcome-follow-up`,
  finding: `/findings/${FINDING}`,
};
const KEYS: Record<GateRead, readonly unknown[]> = {
  survey: surveyKeys.detail(S1_ID),
  check: ['permission-check', 'survey.read', MS_1],
  me: ['me'],
};
let answers: Partial<Record<Read, Answer | undefined>>;
let client: QueryClient;
let title: string | null = null;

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
  useTitle: (next) => {
    title = next;
  },
};
function DetailPanelHost() {
  const { ref } = useDetailPanelSlotHost();
  return <div ref={ref} />;
}
const open = (element: ReactElement) =>
  render(
    <QueryClientProvider client={client}>
      <HostSeamProvider value={seam}>
        <DetailPanelSlotProvider>
          {element}
          <DetailPanelHost />
        </DetailPanelSlotProvider>
      </HostSeamProvider>
    </QueryClientProvider>,
  );

const defaults = (type: 'outcome' | 'discovery'): Partial<Record<Read, Answer | undefined>> => ({
  survey: () => json({ ...S1, type, status: 'closed' }),
  results: holderResults,
  followUp: holderFollowUp,
  finding,
});
beforeEach(() => {
  title = null;
  client = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 1 } } });
  retireRefusedAnswers(client);
  installSurveysFetch();
  const base = globalThis.fetch;
  answers = defaults('outcome');
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), 'http://localhost').pathname;
    const read = (Object.keys(PATHS) as Read[]).find((name) => PATHS[name] === path);
    const answer = read && answers[read];
    return answer ? answer() : base(input, init);
  }));
});
afterEach(() => {
  cleanup();
  client.clear();
  vi.unstubAllGlobals();
});

async function refetch(queryKey: readonly unknown[]) {
  await act(async () => {
    await client.refetchQueries({ queryKey, exact: true });
    // The query client tells its observers in a later task: without this the assertions would read the screen before the answer.
    await new Promise((resolve) => setTimeout(resolve, 5));
  });
}
async function reread(read: GateRead, answer: Answer | undefined) {
  answers[read] = answer;
  await refetch(KEYS[read]);
}
/** Also behind the modal reason dialog, which hides the rest of the page from the accessibility tree. */
const notice = () => screen.queryAllByRole('alert', { hidden: true }).find((alert) => alert.textContent?.includes(REREAD_ERROR));

interface Draft {
  name: string;
  element: ReactElement;
  /** Opens the form, fills it in and gives the check that the same form still holds it. */
  type: () => Promise<() => void>;
  form: string;
}
async function typeFinding() {
  fireEvent.click(await screen.findByRole('button', { name: 'Finding 생성' }));
  const response = screen.queryByTestId('survey-finding-response-0');
  if (response) fireEvent.click(response);
  const excerpt = await screen.findByTestId(`survey-finding-excerpt-${EXCERPT}`);
  fireEvent.click(excerpt);
  fireEvent.keyDown(screen.getByTestId('survey-finding-severity'), { key: 'Enter' });
  fireEvent.click(await screen.findByRole('option', { name: '높음' }));
  return () => {
    expect(screen.getByTestId(`survey-finding-excerpt-${EXCERPT}`)).toBe(excerpt);
    expect(excerpt).toBeChecked();
    expect(screen.getByTestId('survey-finding-severity')).toHaveTextContent('높음');
  };
}
async function typeReason() {
  fireEvent.click(await screen.findByRole('button', { name: '후속 조치 없음…' }));
  const reason = await screen.findByTestId('follow-up-decision-reason');
  fireEvent.change(reason, { target: { value: TYPED } });
  return () => {
    expect(screen.getByTestId('follow-up-decision-reason')).toBe(reason);
    expect(reason).toHaveValue(TYPED);
  };
}
async function typeTaskRequest() {
  fireEvent.click(await screen.findByRole('button', { name: 'Task 요청' }));
  const summary = await screen.findByLabelText(/근거 요약/);
  fireEvent.change(summary, { target: { value: TYPED } });
  return () => {
    expect(screen.getByLabelText(/근거 요약/)).toBe(summary);
    expect(summary).toHaveValue(TYPED);
  };
}
const results = <SurveyResultsScreen surveyId={S1_ID} />;
const followUp = <SurveyFollowUpScreen surveyId={S1_ID} />;
const drafts: Draft[] = [
  { name: 'results, Finding draft', element: results, type: typeFinding, form: 'survey-create-finding-draft' },
  { name: 'results, Task request', element: results, type: typeTaskRequest, form: 'request-task-draft' },
  { name: 'follow-up, Finding draft', element: followUp, type: typeFinding, form: 'survey-create-finding-draft' },
  { name: 'follow-up, decision reason', element: followUp, type: typeReason, form: 'follow-up-mark-dialog' },
];
const GATE_READS: GateRead[] = ['survey', 'check', 'me'];

describe('a read that fails in passing over typed input', () => {
  const failures: [string, Answer][] = [
    ['503', failWith(503)],
    ['a network error', networkError],
    ['401', failWith(401, 'auth.session_invalid')],
  ];
  const cases = drafts.flatMap((draft) =>
    GATE_READS.flatMap((read) => failures.map(([failure, answer]) => ({ ...draft, read, failure, answer }))));
  it.each(cases)('$name · $read · $failure: the text and the notice are there, and the next answer ends the notice', async ({ element, type, read, answer }) => {
    open(element);
    const expectKept = await type();
    await reread(read, answer);
    expectKept();
    await waitFor(() => expect(notice()).toBeTruthy());
    expect(title).toBe('SRV-1 · 온보딩 설문');
    answers[read] = defaults('outcome')[read];
    fireEvent.click(within(notice() as HTMLElement).getByRole('button', { name: '다시 시도', hidden: true }));
    await waitFor(() => expect(notice()).toBeUndefined());
    expectKept();
  });
});

describe('a refused read', () => {
  const cases = drafts.flatMap((draft) => GATE_READS.map((read) => ({ ...draft, read })));
  it.each(cases)('$name · $read: 403 takes the text away, a later 503 and the next answer do not bring it back', async ({ element, type, form, read }) => {
    const view = open(element);
    await type();
    const expectGone = () => {
      expect(screen.queryByTestId(form)).toBeNull();
      expect(view.baseElement.textContent).not.toContain('승인된 발췌 A');
    };
    await reread(read, failWith(403, 'permission.denied'));
    await waitFor(expectGone);
    expect(document.body.textContent).toContain('설문 결과를 볼 권한이 없습니다.');
    await reread(read, failWith(503));
    expectGone();
    await reread(read, defaults('outcome')[read]);
    await waitFor(() => expect(screen.queryByTestId('survey-result-header')).not.toBeNull());
    expect(screen.queryByTestId(form)).toBeNull();
  });
});

// Every screen shares the session read and its cache withdrawal.
describe('a session read that answers 404', () => {
  it.each(drafts)('$name: withdraws the text and cached identity through a later 503, then opens on a new answer', async ({ element, type, form }) => {
    open(element);
    await type();
    const session = client.getQueryData(KEYS.me);
    expect(session).toBeDefined();
    await reread('me', failWith(404, 'not_found.record'));
    await waitFor(() => expect(screen.queryByTestId(form)).toBeNull());
    expect(document.body.textContent).toContain('설문 결과를 볼 권한이 없습니다.');
    await reread('me', failWith(503));
    expect(document.body.textContent).toContain('설문 결과를 볼 권한이 없습니다.');
    expect(client.getQueryData(KEYS.me)).toBeUndefined();
    await reread('me', undefined);
    expect(await screen.findByTestId('survey-result-header')).toBeInTheDocument();
    expect(screen.queryByTestId(form)).toBeNull();
  });
});

describe('while the permission check has no answer', () => {
  const LOADING = '불러오는 중…';
  // Without the survey the gate asks about no Managed System: another key, whose answer the screen has not had yet.
  const holdChecks = () => vi.stubGlobal('fetch', vi.fn(((inner) => (input: RequestInfo | URL, init?: RequestInit) =>
    new URL(String(input), 'http://localhost').pathname === PATHS.check ? new Promise<Response>(() => {}) : inner(input, init))(globalThis.fetch)));

  it.each([['results', results], ['follow-up', followUp]])('%s: a refused survey shows the refusal at once', async (_name, element) => {
    open(element);
    await screen.findByTestId('survey-result-header');
    client.removeQueries({ queryKey: ['permission-check', 'survey.read', null] });
    holdChecks();
    await reread('survey', failWith(403, 'permission.denied'));
    expect(document.body.textContent).toContain('설문 결과를 볼 권한이 없습니다.');
    expect(document.body.textContent).not.toContain(LOADING);
  });

  it.each([['results', results], ['follow-up', followUp]])('%s: a first load says that it loads, before and after the survey answers', async (_name, element) => {
    let answerSurvey!: (response: Response) => void;
    const survey = new Promise<Response>((resolve) => { answerSurvey = resolve; });
    const inner = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
      new URL(String(input), 'http://localhost').pathname === PATHS.survey ? survey : inner(input, init)));
    holdChecks();
    open(element);
    expect(screen.getByText(LOADING)).toBeInTheDocument();
    expect(document.body.textContent).not.toContain(NOT_FOUND);
    await act(async () => {
      answerSurvey((defaults('outcome').survey as Answer)());
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    expect(client.getQueryData(KEYS.survey)).toBeDefined();
    expect(screen.getByText(LOADING)).toBeInTheDocument();
    expect(document.body.textContent).not.toContain(NOT_FOUND);
  });
});

describe('a first survey read without an answer', () => {
  it.each([['results', results], ['follow-up', followUp]])('%s: 503 does not say that the survey is missing, and the retry opens it', async (_name, element) => {
    answers.survey = failWith(503);
    open(element);
    expect(await screen.findByText(LOAD_FAILED)).toBeInTheDocument();
    expect(document.body.textContent).not.toContain(NOT_FOUND);
    answers.survey = defaults('outcome').survey;
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(await screen.findByTestId('survey-result-header')).toBeInTheDocument();
  });

  it.each([['results', results], ['follow-up', followUp]])('%s: 404 says that it is missing', async (_name, element) => {
    answers.survey = failWith(404, 'not_found.record');
    open(element);
    expect(await screen.findByText(NOT_FOUND)).toBeInTheDocument();
  });
});

// The results are withheld while their own re-read fails, but the request is about a Finding that has its own read.
describe('the Task request on the results screen', () => {
  it.each([
    { name: 'outcome results', type: 'outcome', read: 'results' },
    { name: 'outcome follow-up', type: 'outcome', read: 'followUp' },
    { name: 'discovery results', type: 'discovery', read: 'results' },
  ] as const)('$name: keeps the text through a 503, and loses it with a 403', async ({ type, read }) => {
    answers = defaults(type);
    const key = type === 'outcome' ? surveyKeys.outcomeRead(S1_ID) : surveyKeys.results(S1_ID);
    open(results);
    const expectKept = await typeTaskRequest();
    answers[read] = failWith(503);
    // A pair younger than a minute re-reads the results alone; an invalidated one reads both.
    act(() => { void client.invalidateQueries({ queryKey: key, exact: true, refetchType: 'none' }); });
    await refetch(key);
    expect(screen.getByRole('button', { name: '다시 시도' })).toBeInTheDocument();
    expectKept();
    answers[read] = defaults(type)[read];
    await refetch(key);
    expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
    expectKept();
    answers.results = failWith(403, 'permission.denied');
    await refetch(key);
    await waitFor(() => expect(screen.queryByTestId('request-task-draft')).toBeNull());
    expect(document.body.textContent).toContain('설문 결과를 볼 권한이 없습니다.');
  });
});

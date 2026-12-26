import { MS_1, S1, S1_ID } from '../../__tests__/surveys-seam-fixtures';
import { type HostSeam, HostSeamProvider } from '../../../../lib/host/host-seam';
import { type OutcomeSurveyReadPayload } from '../../hooks/useOutcomeFollowUp';
import { OutcomeFollowUpReview } from '../../components/results/OutcomeFollowUpReview';
import { surveyKeys } from '../../hooks/useSurveys';
import { type SurveyRead } from '../../policy/resultsReadDenial';
import { SurveyFollowUpScreen } from '../SurveyFollowUpScreen';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import type * as React from 'react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

const RESPONSE_A = '55555555-5555-4555-8555-555555555555';
const RESPONSE_B = '55555555-5555-4555-8555-555555555556';
const QUESTION_ID = '22222222-2222-4222-8222-222222222222';
const ACTOR_ID = '66666666-6666-4666-8666-666666666666';

const seam: HostSeam = {
  canLink: () => true,
  Link: ({ to, children }) => <a href={to}>{children}</a>,
  notifyError: vi.fn(),
  notifySuccess: vi.fn(),
  notify: () => 'notice',
  dismiss: vi.fn(),
  useHere: () => `/surveys/${S1_ID}/follow-up`,
  useTitle: () => {},
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function makeFollowUpPayload(action: 'mark' | 'reopen') {
  const resolution = action === 'mark' ? 'open' : 'no_follow_up';
  const actionId = action === 'mark' ? 'mark_no_follow_up' : 'reopen_follow_up';
  return {
    survey_id: S1_ID,
    classifiable: true,
    personal_access: true,
    follow_up_needed: true,
    items: [
      {
        response_id: RESPONSE_A,
        response_number: 4,
        submitted_at: '2026-09-21T00:00:00.000Z',
        low_answers: [{ question_id: QUESTION_ID, question_label: '만족도', value: 1, rating_min: 1, rating_max: 5 }],
        resolution,
        finding: null,
        decision: null,
        next_actions: [{ id: actionId, availability: 'allowed' }],
      },
      {
        response_id: RESPONSE_B,
        response_number: 5,
        submitted_at: '2026-09-21T01:00:00.000Z',
        low_answers: [{ question_id: QUESTION_ID, question_label: '만족도', value: 2, rating_min: 1, rating_max: 5 }],
        resolution,
        finding: null,
        decision: null,
        next_actions: [{ id: actionId, availability: 'allowed' }],
      },
    ],
  };
}

function makeResultsPayload() {
  return {
    survey_id: S1_ID,
    status: 'closed',
    identity_protected: true,
    personal_response_access: 'allowed',
    response_count: 6,
    response_state: 'visible',
    anonymity_threshold: 5,
    questions: [],
    next_actions: [],
  };
}

let activeRelease: (() => void) | null = null;

function mountScreen(options: {
  action: 'mark' | 'reopen';
  postResponse: () => Response | Promise<Response>;
  followUpPayload?: (getCount: number) => ReturnType<typeof makeFollowUpPayload>;
}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  let followUpGets = 0;
  let postCalls = 0;
  let heldFollowUpGets: Array<ReturnType<typeof deferred<Response>>> = [];
  let holdNextFollowUpGet = false;

  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://localhost');
      const method = (init?.method ?? 'GET').toUpperCase();
      if (url.pathname === '/me') {
        return json({
          actor: { id: ACTOR_ID, external_id: 'u1', email: 'u1@example.com', display_name: '검토자', role_level: 'admin' },
          workspace_id: MS_1,
        });
      }
      if (url.pathname === '/me/permissions/check') {
        return json({ state: 'approved', decision: { allow: true, via: 'role', requestable: null } });
      }
      if (url.pathname === `/surveys/${S1_ID}`) {
        return json({ ...S1, type: 'outcome', status: 'closed', questions: [] });
      }
      if (url.pathname === `/surveys/${S1_ID}/results`) {
        return json(makeResultsPayload());
      }
      if (url.pathname === `/surveys/${S1_ID}/outcome-follow-up`) {
        followUpGets += 1;
        if (holdNextFollowUpGet) {
          const pending = deferred<Response>();
          heldFollowUpGets.push(pending);
          return pending.promise;
        }
        return json(options.followUpPayload ? options.followUpPayload(followUpGets) : makeFollowUpPayload(options.action));
      }
      if (method === 'POST' && url.pathname.startsWith('/survey-responses/')) {
        postCalls += 1;
        return options.postResponse();
      }
      return json({});
    }),
  );

  render(
    <QueryClientProvider client={queryClient}>
      <HostSeamProvider value={seam}>
        <SurveyFollowUpScreen
          surveyId={S1_ID}
          renderDetail={(parts) => <aside data-testid="follow-up-detail-panel">{parts.body}</aside>}
        />
      </HostSeamProvider>
    </QueryClientProvider>,
  );

  const releaseFollowUpGet = (payload = makeFollowUpPayload(options.action)) => {
    holdNextFollowUpGet = false;
    const pending = heldFollowUpGets;
    heldFollowUpGets = [];
    for (const entry of pending) entry.resolve(json(payload));
  };
  activeRelease = () => releaseFollowUpGet();

  return {
    queryClient,
    get followUpGets() {
      return followUpGets;
    },
    get postCalls() {
      return postCalls;
    },
    holdNextFollowUpGet() {
      holdNextFollowUpGet = true;
    },
    releaseFollowUpGet,
  };
}

afterEach(() => {
  activeRelease?.();
  activeRelease = null;
  cleanup();
  vi.unstubAllGlobals();
});

describe('OutcomeFollowUpReview terminal refusal blocking (C22)', () => {
  it.each([
    ['mark', 409, { code: 'conflict.stale_write', message: 'stale', detail: { failure_code: 'recovery_item_resolved' } }, '이미 처리된 응답입니다.'],
    ['mark', 409, { code: 'conflict.stale_write', message: 'stale', detail: { failure_code: 'action_no_longer_available' } }, '이 응답은 더 이상 후속 조치 대상이 아닙니다.'],
    ['reopen', 409, { code: 'conflict.stale_write', message: 'stale', detail: { failure_code: 'recovery_item_resolved' } }, '이미 처리된 응답입니다.'],
    ['reopen', 409, { code: 'conflict.stale_write', message: 'stale', detail: { failure_code: 'action_no_longer_available' } }, '이 응답은 더 이상 후속 조치 대상이 아닙니다.'],
    ['mark', 403, { code: 'permission.denied', message: 'forbidden' }, '권한이 없습니다.'],
    ['reopen', 404, { code: 'not_found.record', message: 'not found' }, '존재하지 않거나 접근할 수 없는 항목입니다.'],
  ] as const)(
    '%s %i (%o) blocks submit immediately while refetch GET is held open and lifts after a newer read allows the action',
    async (action, status, body, expectedNotice) => {
      const user = userEvent.setup();
      const env = mountScreen({
        action,
        postResponse: () => json(body, status),
      });

      if (action === 'reopen') {
        await user.click(await screen.findByRole('button', { name: /후속 없음 2/ }));
      }
      const openLabel = action === 'mark' ? '후속 조치 없음…' : '다시 열기…';
      const submitLabel = action === 'mark' ? '후속 조치 없음' : '다시 열기';
      await user.click(await screen.findByRole('button', { name: openLabel }));

      const dialog = await screen.findByRole('dialog');
      await user.type(within(dialog).getByTestId('follow-up-decision-reason'), '검토 사유');

      // Hold the follow-up GET that fires after the refusal so no newer read arrives yet.
      env.holdNextFollowUpGet();
      await user.click(within(dialog).getByRole('button', { name: submitLabel }));

      expect(await within(dialog).findByTestId('follow-up-decision-notice')).toHaveTextContent(expectedNotice);
      expect(within(dialog).getByTestId('follow-up-decision-reason')).toHaveValue('검토 사유');
      await waitFor(() => expect(env.followUpGets).toBe(2));

      // While the GET is still held open, submit is blocked and a second click sends no second POST.
      const submitBtn = within(dialog).getByRole('button', { name: submitLabel });
      expect(submitBtn).toBeDisabled();
      await user.click(submitBtn);
      expect(env.postCalls).toBe(1);

      // Once a newer read arrives that still allows the action, the block lifts.
      env.releaseFollowUpGet();
      await waitFor(() => expect(submitBtn).toBeEnabled());
      await user.click(submitBtn);
      await waitFor(() => expect(env.postCalls).toBe(2));
    },
  );

  it.each([
    ['key reuse 409', 409, { code: 'conflict.idempotency_key_reuse', message: 'key reused' }],
    ['validation 422', 422, { code: 'validation.failed', message: 'invalid' }],
    ['server 500', 500, { code: 'internal.unexpected', message: 'failed' }],
  ] as const)('keeps retry enabled on %s while any refetch GET is held open', async (_label, status, body) => {
    const user = userEvent.setup();
    const env = mountScreen({
      action: 'mark',
      postResponse: () => json(body, status),
    });

    await user.click(await screen.findByRole('button', { name: '후속 조치 없음…' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByTestId('follow-up-decision-reason'), '재시도 사유');

    env.holdNextFollowUpGet();
    await user.click(within(dialog).getByRole('button', { name: '후속 조치 없음' }));

    await within(dialog).findByTestId('follow-up-decision-notice');
    const submitBtn = within(dialog).getByRole('button', { name: '후속 조치 없음' });
    expect(submitBtn).toBeEnabled();
    await user.click(submitBtn);
    await waitFor(() => expect(env.postCalls).toBe(2));
  });

  it('ties the terminal refusal block to that response so another response stays submittable while GET is held open', async () => {
    const user = userEvent.setup();
    const env = mountScreen({
      action: 'mark',
      postResponse: () =>
        json({ code: 'conflict.stale_write', message: 'stale', detail: { failure_code: 'recovery_item_resolved' } }, 409),
    });

    await user.click(await screen.findByRole('button', { name: '후속 조치 없음…' }));
    const dialogA = await screen.findByRole('dialog');
    await user.type(within(dialogA).getByTestId('follow-up-decision-reason'), '사유 A');
    env.holdNextFollowUpGet();
    await user.click(within(dialogA).getByRole('button', { name: '후속 조치 없음' }));
    expect(await within(dialogA).findByTestId('follow-up-decision-notice')).toHaveTextContent('이미 처리된 응답입니다.');
    expect(within(dialogA).getByRole('button', { name: '후속 조치 없음' })).toBeDisabled();

    // Discard dialog A and switch to response B while GET is still held open.
    await user.click(within(dialogA).getByRole('button', { name: '취소' }));
    const confirm = await screen.findByRole('alertdialog');
    await user.click(within(confirm).getByRole('button', { name: '버리기' }));
    await user.click(await screen.findByTestId('follow-up-row-5'));
    await user.click(await screen.findByRole('button', { name: '후속 조치 없음…' }));

    const dialogB = await screen.findByRole('dialog');
    await user.type(within(dialogB).getByTestId('follow-up-decision-reason'), '사유 B');
    expect(within(dialogB).getByRole('button', { name: '후속 조치 없음' })).toBeEnabled();
  });

  it('ignores a read that lands while the POST is in flight and lifts the block only after a post-refusal read with identical data', async () => {
    const user = userEvent.setup();
    const firstPost = deferred<Response>();
    let postIndex = 0;
    const basePayload = makeFollowUpPayload('mark');
    const midFlightPayload = {
      ...basePayload,
      items: basePayload.items.map((item, idx) =>
        idx === 0
          ? { ...item, low_answers: item.low_answers.map((answer) => ({ ...answer, value: 2 })) }
          : item,
      ),
    };

    const env = mountScreen({
      action: 'mark',
      followUpPayload: (getCount) => (getCount === 1 ? makeFollowUpPayload('mark') : midFlightPayload),
      postResponse: () => {
        postIndex += 1;
        if (postIndex === 1) return firstPost.promise;
        return json({ code: 'conflict.stale_write', message: 'stale', detail: { failure_code: 'recovery_item_resolved' } }, 409);
      },
    });

    await user.click(await screen.findByRole('button', { name: '후속 조치 없음…' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByTestId('follow-up-decision-reason'), '동시 읽기 사유');

    // Start POST #1 and keep it in flight.
    await user.click(within(dialog).getByRole('button', { name: '후속 조치 없음' }));
    await waitFor(() => expect(env.postCalls).toBe(1));

    // A newer list read lands WHILE POST #1 is still in flight.
    await env.queryClient.invalidateQueries({ queryKey: surveyKeys.outcomeRead(S1_ID), exact: true });
    await waitFor(() => expect(env.followUpGets).toBe(2));
    await waitFor(() => expect(env.queryClient.isFetching({ queryKey: surveyKeys.outcomeRead(S1_ID), exact: true })).toBe(0));
    const followUpBeforeRefusal = env.queryClient.getQueryData<SurveyRead<OutcomeSurveyReadPayload>>(
      surveyKeys.outcomeRead(S1_ID),
    )?.data;
    expect(followUpBeforeRefusal?.kind).toBe('agreed');

    // Hold the post-refusal refetch GET, then refuse POST #1.
    env.holdNextFollowUpGet();
    firstPost.resolve(
      json({ code: 'conflict.stale_write', message: 'stale', detail: { failure_code: 'recovery_item_resolved' } }, 409),
    );

    expect(await within(dialog).findByTestId('follow-up-decision-notice')).toHaveTextContent('이미 처리된 응답입니다.');
    await waitFor(() => expect(env.followUpGets).toBe(3));

    // The read that landed during the POST must NOT lift the block: button stays disabled and clicking sends nothing.
    const submitBtn = within(dialog).getByRole('button', { name: '후속 조치 없음' });
    expect(submitBtn).toBeDisabled();
    await user.click(submitBtn);
    expect(env.postCalls).toBe(1);

    // Release GET #3 with identical JSON to GET #2 (structural sharing keeps the same followUp object reference).
    env.releaseFollowUpGet(midFlightPayload);
    await waitFor(() => expect(submitBtn).toBeEnabled());

    const followUpAfterRefusal = env.queryClient.getQueryData<SurveyRead<OutcomeSurveyReadPayload>>(
      surveyKeys.outcomeRead(S1_ID),
    )?.data;
    expect(followUpAfterRefusal?.kind).toBe('agreed');
    if (followUpBeforeRefusal?.kind === 'agreed' && followUpAfterRefusal?.kind === 'agreed') {
      expect(followUpAfterRefusal.followUp).toBe(followUpBeforeRefusal.followUp);
    }

    // Button and command agree: clicking the now-enabled button really sends POST #2.
    await user.click(submitBtn);
    await waitFor(() => expect(env.postCalls).toBe(2));
  });

  it('keeps response A blocked after response B is also refused while reads are held, and frees only A when a later read allows only A', async () => {
    const user = userEvent.setup();
    const env = mountScreen({
      action: 'mark',
      postResponse: () =>
        json({ code: 'conflict.stale_write', message: 'stale', detail: { failure_code: 'recovery_item_resolved' } }, 409),
    });

    // Refuse response A while holding all subsequent reads.
    await user.click(await screen.findByRole('button', { name: '후속 조치 없음…' }));
    const dialogA1 = await screen.findByRole('dialog');
    await user.type(within(dialogA1).getByTestId('follow-up-decision-reason'), '사유 A');
    env.holdNextFollowUpGet();
    await user.click(within(dialogA1).getByRole('button', { name: '후속 조치 없음' }));
    expect(await within(dialogA1).findByTestId('follow-up-decision-notice')).toHaveTextContent('이미 처리된 응답입니다.');
    expect(within(dialogA1).getByRole('button', { name: '후속 조치 없음' })).toBeDisabled();
    expect(env.postCalls).toBe(1);

    // Discard A, select B, and refuse B too while all reads stay held.
    await user.click(within(dialogA1).getByRole('button', { name: '취소' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '버리기' }));
    await user.click(await screen.findByTestId('follow-up-row-5'));
    await user.click(await screen.findByRole('button', { name: '후속 조치 없음…' }));
    const dialogB1 = await screen.findByRole('dialog');
    await user.type(within(dialogB1).getByTestId('follow-up-decision-reason'), '사유 B');
    await user.click(within(dialogB1).getByRole('button', { name: '후속 조치 없음' }));
    expect(await within(dialogB1).findByTestId('follow-up-decision-notice')).toHaveTextContent('이미 처리된 응답입니다.');
    expect(within(dialogB1).getByRole('button', { name: '후속 조치 없음' })).toBeDisabled();
    expect(env.postCalls).toBe(2);

    // Discard B and reopen A while reads are still held: A must stay blocked (2 POSTs, not 3).
    await user.click(within(dialogB1).getByRole('button', { name: '취소' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '버리기' }));
    await user.click(await screen.findByTestId('follow-up-row-4'));
    await user.click(await screen.findByRole('button', { name: '후속 조치 없음…' }));
    const dialogA2 = await screen.findByRole('dialog');
    await user.type(within(dialogA2).getByTestId('follow-up-decision-reason'), '다시 보낼 사유 A');
    const submitA2 = within(dialogA2).getByRole('button', { name: '후속 조치 없음' });
    expect(submitA2).toBeDisabled();
    await user.click(submitA2);
    expect(env.postCalls).toBe(2);

    // Switch back to B with a dirty dialog, then release a read that allows only A (not B).
    await user.click(within(dialogA2).getByRole('button', { name: '취소' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '버리기' }));
    await user.click(await screen.findByTestId('follow-up-row-5'));
    await user.click(await screen.findByRole('button', { name: '후속 조치 없음…' }));
    const dialogB2 = await screen.findByRole('dialog');
    await user.type(within(dialogB2).getByTestId('follow-up-decision-reason'), '다시 보낼 사유 B');
    expect(within(dialogB2).getByRole('button', { name: '후속 조치 없음' })).toBeDisabled();

    const base = makeFollowUpPayload('mark');
    const onlyAAllowed = {
      ...base,
      items: base.items.map((item) =>
        item.response_id === RESPONSE_B ? { ...item, next_actions: [] } : item,
      ),
    };
    env.releaseFollowUpGet(onlyAAllowed);

    // B stays blocked after the read that allows only A.
    await waitFor(() => expect(env.followUpGets).toBeGreaterThanOrEqual(2));
    const submitB2 = within(dialogB2).getByRole('button', { name: '후속 조치 없음' });
    expect(submitB2).toBeDisabled();
    await user.click(submitB2);
    expect(env.postCalls).toBe(2);

    // A is freed by that read and can submit again.
    await user.click(within(dialogB2).getByRole('button', { name: '취소' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '버리기' }));
    await user.click(await screen.findByTestId('follow-up-row-4'));
    await user.click(await screen.findByRole('button', { name: '후속 조치 없음…' }));
    const dialogA3 = await screen.findByRole('dialog');
    await user.type(within(dialogA3).getByTestId('follow-up-decision-reason'), '허용 후 사유 A');
    const submitA3 = within(dialogA3).getByRole('button', { name: '후속 조치 없음' });
    await waitFor(() => expect(submitA3).toBeEnabled());
    await user.click(submitA3);
    await waitFor(() => expect(env.postCalls).toBe(3));
  });

  it('keeps the block while the screen still shows an older read than the one cached when the refusal arrived', async () => {
    const user = userEvent.setup();
    const post = deferred<Response>();
    let postCalls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        if ((init?.method ?? 'GET').toUpperCase() !== 'POST') return json({});
        postCalls += 1;
        return post.promise;
      }),
    );
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    // The cache and the screen are driven apart by hand: the cache takes a read before its observers render it.
    type FollowUp = NonNullable<React.ComponentProps<typeof OutcomeFollowUpReview>['followUpRead']>;
    const results = makeResultsPayload() as unknown as NonNullable<
      React.ComponentProps<typeof OutcomeFollowUpReview>['results']
    >;
    const cacheRead = (value: number): FollowUp => {
      const base = makeFollowUpPayload('mark');
      const followUp = {
        ...base,
        items: base.items.map((item) => ({
          ...item,
          low_answers: item.low_answers.map((answer) => ({ ...answer, value })),
        })),
      } as unknown as FollowUp;
      const stored = queryClient.setQueryData(surveyKeys.outcomeRead(S1_ID), {
        data: { kind: 'agreed', access: 'holder', results, followUp },
      }) as unknown as { data: { followUp: FollowUp } };
      return stored.data.followUp;
    };
    const view = (followUpRead: FollowUp) => (
      <QueryClientProvider client={queryClient}>
        <HostSeamProvider value={seam}>
          <OutcomeFollowUpReview
            survey={{ ...S1, type: 'outcome', status: 'closed', questions: [] } as never}
            followUpRead={followUpRead}
            results={results}
            renderDetail={(parts) => <aside>{parts.body}</aside>}
          />
        </HostSeamProvider>
      </QueryClientProvider>
    );
    const read1 = cacheRead(1);
    const { rerender } = render(view(read1));
    await user.click(await screen.findByRole('button', { name: '후속 조치 없음…' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByTestId('follow-up-decision-reason'), '겹친 읽기 사유');
    const submit = within(dialog).getByRole('button', { name: '후속 조치 없음' });
    await user.click(submit);
    await waitFor(() => expect(postCalls).toBe(1));

    const read2 = cacheRead(2);
    expect(read2).not.toBe(read1);
    post.resolve(
      json({ code: 'conflict.stale_write', message: 'stale', detail: { failure_code: 'recovery_item_resolved' } }, 409),
    );
    expect(await within(dialog).findByTestId('follow-up-decision-notice')).toHaveTextContent('이미 처리된 응답입니다.');
    expect(submit).toBeDisabled();

    // The read cached before the refusal reaches the screen: it is not a newer read either.
    rerender(view(read2));
    expect(submit).toBeDisabled();
    await user.click(submit);
    expect(postCalls).toBe(1);

    // A read after the refusal that allows the action lifts the block.
    rerender(view(cacheRead(3)));
    await waitFor(() => expect(submit).toBeEnabled());
  });
});

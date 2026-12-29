import {
  focusManager,
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SURVEY_OUTCOME_LINK_COPY } from '../../../../../lib/copy/survey-builder';
import { SURVEY_READ_COPY } from '../../../../../lib/copy/survey-read';
import { HostSeamProvider, type HostSeam } from '../../../../../lib/host/host-seam';
import { createFeatureQueryClient } from '../../../../../lib/query/query-client';
import { linkedTask } from '../../../../../test/fixtures/finding-detail';
import { S1, installSurveysFetch } from '../../../__tests__/surveys-seam-fixtures';
import { SurveyBuilderScreen } from '../../../routes/SurveyBuilderScreen';
import type { Survey, SurveyQuestion } from '../../../types';
import { SurveyBuilder } from '../SurveyBuilder';
import { useSurveyBuilderController } from '../hooks/useSurveyBuilderController';

const SURVEY_ID = '00000000-0000-4000-8000-000000000091';
const SYSTEM_ID = S1.primary_managed_system_id;
const QUESTION_1_ID = '11111111-1111-4111-8111-111111111101';
const QUESTION_2_ID = '11111111-1111-4111-8111-111111111102';

const TASK_T1 = {
  ...linkedTask,
  id: '22222222-2222-4222-8222-222222222201',
  display_id: 'TASK-101',
  title: '기존 연결 Task T1',
  primary_managed_system_id: SYSTEM_ID,
};
const TASK_T2 = {
  ...linkedTask,
  id: '22222222-2222-4222-8222-222222222202',
  display_id: 'TASK-202',
  title: '교체할 Task T2',
  primary_managed_system_id: SYSTEM_ID,
};

function makeQuestion(id: string, prompt: string, sortOrder: number): SurveyQuestion {
  return {
    id,
    survey_id: SURVEY_ID,
    kind: 'text',
    prompt,
    is_required: false,
    options: null,
    rating_min: null,
    rating_max: null,
    rating_low_label: null,
    rating_high_label: null,
    sort_order: sortOrder,
    branch_depth: 0,
    branch_parent_question_id: null,
    branch_trigger_option_key: null,
  };
}

function makeSurvey(overrides: Partial<Survey> = {}): Survey {
  return {
    ...S1,
    id: SURVEY_ID,
    display_id: 'SRV-91',
    title: '원래 제목',
    type: 'outcome',
    status: 'draft',
    description: '초기 설명',
    primary_managed_system_id: SYSTEM_ID,
    questions: [makeQuestion(QUESTION_1_ID, '첫 번째 질문', 0)],
    ...overrides,
  };
}

function makeOutcomeLink(task: typeof TASK_T1) {
  return {
    id: '44444444-4444-4444-8444-444444444401',
    source_type: 'survey',
    source_id: SURVEY_ID,
    target_type: 'task',
    target_id: task.id,
    relation_type: 'measures_outcome_of',
    visibility: 'internal_only',
    status: 'active',
    managed_system_id: SYSTEM_ID,
    created_by: S1.created_by,
    created_at: '2026-07-20T00:00:00.000Z',
    updated_at: null,
    visibility_state: 'allowed',
    target_summary: {
      type: 'task',
      id: task.id,
      display_id: task.display_id,
      title: task.title,
      status: task.status,
      priority: task.priority,
      primary_managed_system_id: SYSTEM_ID,
      assignee_actor_id: task.assignee_actor_id ?? null,
      due_date: task.due_date ?? null,
    },
  };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function headerValue(headers: RequestInit['headers'], name: string): string | null {
  return new Headers(headers).get(name);
}

const hostSeam: HostSeam = {
  canLink: () => true,
  Link: ({ to, children }) => <a href={to}>{children}</a>,
  notifyError: () => {},
  notifySuccess: () => {},
  useNavigate: () => () => {},
  useSearch: () => ({}),
  useTitle: () => {},
  useUnsavedGuard: () => {},
};

/**
 * In-memory idempotent survey server modeled on apps/platform-api's idempotency-service.ts
 * and surveys/authoring.ts: stores one response per Idempotency-Key + request hash, returns
 * 409 conflict.idempotency_key_reuse when the same key is sent with a different body, and
 * validates reorder against the exact set of persisted question IDs.
 */
function createIdempotentSurveyServer(initial: Survey, initialTask: typeof TASK_T1 | null = null) {
  const survey = structuredClone(initial);
  let linked: typeof TASK_T1 | null = initialTask;
  let nextQuestionNum = 10;
  const idempotency = new Map<string, { hash: string; status: number; body: unknown }>();
  const requests: Array<{
    method: string;
    pathname: string;
    key: string | null;
    body: unknown;
  }> = [];

  const runIdempotent = (
    key: string | null,
    hash: string,
    execute: () => { status: number; body: unknown },
  ) => {
    if (key) {
      const existing = idempotency.get(key);
      if (existing) {
        if (existing.hash !== hash) {
          return {
            status: 409,
            body: { code: 'conflict.idempotency_key_reuse', message: 'Idempotency key reused' },
          };
        }
        return { status: existing.status, body: structuredClone(existing.body) };
      }
    }
    const result = execute();
    if (key && result.status >= 200 && result.status < 300) {
      idempotency.set(key, { hash, status: result.status, body: structuredClone(result.body) });
    }
    return result;
  };

  const handle = (method: string, pathname: string, init?: RequestInit) => {
    const key = headerValue(init?.headers, 'Idempotency-Key');
    const rawBody = typeof init?.body === 'string' ? init.body : '';
    const parsedBody = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : undefined;
    requests.push({ method, pathname, key, body: parsedBody });
    const hash = `${method}:${pathname}:${rawBody}`;

    if (method === 'PATCH' && pathname === `/surveys/${survey.id}`) {
      return runIdempotent(key, hash, () => {
        if (!parsedBody || Object.keys(parsedBody).length === 0) {
          return { status: 422, body: { code: 'validation.failed', message: 'at least one field is required' } };
        }
        if (typeof parsedBody.title === 'string') survey.title = parsedBody.title;
        if (typeof parsedBody.description === 'string') survey.description = parsedBody.description;
        if ('outcome_task_id' in parsedBody) {
          if (parsedBody.outcome_task_id === null) linked = null;
          else if (parsedBody.outcome_task_id === TASK_T1.id) linked = TASK_T1;
          else if (parsedBody.outcome_task_id === TASK_T2.id) linked = TASK_T2;
        }
        return { status: 200, body: structuredClone(survey) };
      });
    }

    if (method === 'POST' && pathname === `/surveys/${survey.id}/questions`) {
      return runIdempotent(key, hash, () => {
        nextQuestionNum += 1;
        const id = `99999999-9999-4999-8999-9999999999${String(nextQuestionNum).padStart(2, '0')}`;
        const created: SurveyQuestion = {
          id,
          survey_id: survey.id,
          kind: (parsedBody?.kind as SurveyQuestion['kind']) ?? 'text',
          prompt: String(parsedBody?.prompt ?? ''),
          is_required: Boolean(parsedBody?.is_required),
          options: (parsedBody?.options as SurveyQuestion['options']) ?? null,
          rating_min: (parsedBody?.rating_min as number | null) ?? null,
          rating_max: (parsedBody?.rating_max as number | null) ?? null,
          rating_low_label: (parsedBody?.rating_low_label as string | null) ?? null,
          rating_high_label: (parsedBody?.rating_high_label as string | null) ?? null,
          sort_order: Number(parsedBody?.sort_order ?? (survey.questions?.length ?? 0)),
          branch_depth: 0,
          branch_parent_question_id: (parsedBody?.branch_parent_question_id as string | null) ?? null,
          branch_trigger_option_key: (parsedBody?.branch_trigger_option_key as string | null) ?? null,
        };
        survey.questions = [...(survey.questions ?? []), created];
        return { status: 201, body: created };
      });
    }

    const questionMatch = pathname.match(new RegExp(`^/surveys/${survey.id}/questions/([^/]+)$`));
    if (questionMatch && questionMatch[1] !== 'reorder') {
      const qid = questionMatch[1] as string;
      if (method === 'DELETE') {
        return runIdempotent(key, hash, () => {
          const exists = (survey.questions ?? []).some((q) => q.id === qid);
          if (!exists) return { status: 404, body: { code: 'not_found.record', message: 'Not found' } };
          survey.questions = (survey.questions ?? []).filter((q) => q.id !== qid);
          return { status: 200, body: { id: qid } };
        });
      }
      if (method === 'PATCH') {
        return runIdempotent(key, hash, () => {
          const idx = (survey.questions ?? []).findIndex((q) => q.id === qid);
          if (idx < 0) return { status: 404, body: { code: 'not_found.record', message: 'Not found' } };
          const existing = (survey.questions ?? [])[idx];
          if (!existing) return { status: 404, body: { code: 'not_found.record', message: 'Not found' } };
          const updated = { ...existing, ...(parsedBody as Partial<SurveyQuestion>) };
          survey.questions = (survey.questions ?? []).map((q, i) => (i === idx ? updated : q));
          return { status: 200, body: updated };
        });
      }
    }

    if (method === 'PATCH' && pathname === `/surveys/${survey.id}/questions/reorder`) {
      return runIdempotent(key, hash, () => {
        const ids = (parsedBody?.question_ids as string[]) ?? [];
        const storedIds = new Set((survey.questions ?? []).map((q) => q.id));
        if (ids.length !== storedIds.size || ids.some((id) => !storedIds.has(id))) {
          return {
            status: 422,
            body: {
              code: 'validation.failed',
              message: 'question_ids mismatch',
              detail: { fields: [{ path: ['question_ids'], code: 'invalid' }] },
            },
          };
        }
        const byId = new Map((survey.questions ?? []).map((q) => [q.id, q]));
        survey.questions = ids.flatMap((id, i) => {
          const found = byId.get(id);
          return found ? [{ ...found, sort_order: i }] : [];
        });
        return { status: 200, body: structuredClone(survey) };
      });
    }

    if (method === 'POST' && pathname === `/surveys/${survey.id}/open`) {
      return runIdempotent(key, hash, () => {
        survey.status = 'open';
        return { status: 200, body: structuredClone(survey) };
      });
    }

    return null;
  };

  return {
    get survey() {
      return survey;
    },
    get linked() {
      return linked;
    },
    requests,
    handle,
  };
}

afterEach(() => {
  cleanup();
  focusManager.setFocused(undefined);
  onlineManager.setOnline(true);
  vi.unstubAllGlobals();
});

describe('SurveyBuilder unified write path (#4989 D1-D16)', () => {
  it('D1 (C26): hides T1 and disables unlink after saving T2 until the post-write link read finishes', async () => {
    const user = userEvent.setup();
    const server = createIdempotentSurveyServer(makeSurvey(), TASK_T1);
    const secondLinkRead = deferred<Response>();
    let linkReads = 0;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input, init) => {
        const url = new URL(String(input), 'http://localhost');
        const method = init?.method ?? 'GET';
        if (url.pathname.includes('/entity-links')) {
          linkReads += 1;
          if (linkReads === 1) return json({ items: [makeOutcomeLink(TASK_T1)] });
          return secondLinkRead.promise;
        }
        if (url.pathname === `/tasks/${TASK_T2.id}`) return json(TASK_T2);
        if (url.pathname === '/tasks') return json({ items: [TASK_T1, TASK_T2], page: { has_more: false } });
        const handled = server.handle(method, url.pathname, init);
        if (handled) return json(handled.body, handled.status);
        return json({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <SurveyBuilder survey={makeSurvey()} canManage onBack={vi.fn()} />
      </QueryClientProvider>,
    );

    expect(await screen.findByText(`${TASK_T1.display_id} · ${TASK_T1.title}`, { selector: 'p' })).toBeVisible();
    await user.click(screen.getByRole('combobox', { name: SURVEY_OUTCOME_LINK_COPY.taskHeading }));
    await user.click(await screen.findByRole('option', { name: new RegExp(TASK_T2.display_id) }));
    await waitFor(() =>
      expect(screen.getByRole('combobox', { name: SURVEY_OUTCOME_LINK_COPY.taskHeading })).toHaveTextContent(TASK_T2.display_id),
    );

    await user.click(screen.getByRole('button', { name: '초안 저장' }));
    await waitFor(() => expect(linkReads).toBeGreaterThanOrEqual(2));

    expect(screen.queryAllByText(`${TASK_T1.display_id} · ${TASK_T1.title}`)).toHaveLength(0);
    expect(screen.queryByRole('button', { name: SURVEY_OUTCOME_LINK_COPY.clearTask })).not.toBeInTheDocument();

    secondLinkRead.resolve(json({ items: [makeOutcomeLink(TASK_T2)] }));
    expect(await screen.findByText(`${TASK_T2.display_id} · ${TASK_T2.title}`, { selector: 'p' })).toBeVisible();
  });

  it('D2 (C28): replays a lost create with the first key, deletes it, and leaves only the re-added row', async () => {
    const survey = makeSurvey({ questions: [] });
    const server = createIdempotentSurveyServer(survey);
    let postCount = 0;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input, init) => {
        const url = new URL(String(input), 'http://localhost');
        const method = init?.method ?? 'GET';
        if (url.pathname.includes('/entity-links')) return json({ items: [] });
        const handled = server.handle(method, url.pathname, init);
        if (handled) {
          if (method === 'POST' && url.pathname.endsWith('/questions')) {
            postCount += 1;
            if (postCount === 1) throw new TypeError('Synthetic response loss');
          }
          return json(handled.body, handled.status);
        }
        return json({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <SurveyBuilder survey={survey} canManage onBack={vi.fn()} />
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByTestId('survey-question-kind-text'));
    fireEvent.change(screen.getByLabelText('질문 제목'), { target: { value: '첫 생성 질문' } });
    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
    expect(await screen.findByRole('alert')).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Q1 질문 삭제' }));
    fireEvent.click(screen.getByTestId('survey-question-kind-text'));
    fireEvent.change(screen.getByLabelText('질문 제목'), { target: { value: '다시 추가한 질문' } });
    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));

    await waitFor(() => expect(screen.queryByText('저장되지 않은 변경 사항')).not.toBeInTheDocument());
    const posts = server.requests.filter((r) => r.method === 'POST' && r.pathname.endsWith('/questions'));
    expect(posts).toHaveLength(3);
    expect(posts[1]?.key).toBe(posts[0]?.key);
    expect(posts[2]?.key).not.toBe(posts[0]?.key);
    expect(server.survey.questions).toHaveLength(1);
    expect(server.survey.questions?.[0]?.prompt).toBe('다시 추가한 질문');
  });

  it('D3 (C28): removing a lost-response new question keeps Save enabled and deletes the stored row', async () => {
    const survey = makeSurvey({ questions: [] });
    const server = createIdempotentSurveyServer(survey);
    let postCount = 0;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input, init) => {
        const url = new URL(String(input), 'http://localhost');
        const method = init?.method ?? 'GET';
        if (url.pathname.includes('/entity-links')) return json({ items: [] });
        const handled = server.handle(method, url.pathname, init);
        if (handled) {
          if (method === 'POST' && url.pathname.endsWith('/questions')) {
            postCount += 1;
            if (postCount === 1) throw new TypeError('Synthetic response loss');
          }
          return json(handled.body, handled.status);
        }
        return json({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <SurveyBuilder survey={survey} canManage onBack={vi.fn()} />
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByTestId('survey-question-kind-text'));
    fireEvent.change(screen.getByLabelText('질문 제목'), { target: { value: '지울 질문' } });
    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
    expect(await screen.findByRole('alert')).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Q1 질문 삭제' }));
    const saveButton = screen.getByRole('button', { name: '초안 저장' });
    expect(saveButton).toBeEnabled();
    fireEvent.click(saveButton);

    await waitFor(() => expect(screen.queryByText('저장되지 않은 변경 사항')).not.toBeInTheDocument());
    expect(server.survey.questions).toHaveLength(0);
  });

  it('D4 (C29): question edit saved offline fails at once, keeps text, and sends nothing on reconnect', async () => {
    const server = createIdempotentSurveyServer(makeSurvey());
    const requestsWhenOnline: string[] = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input, init) => {
        const url = new URL(String(input), 'http://localhost');
        const method = init?.method ?? 'GET';
        if (url.pathname.includes('/entity-links')) return json({ items: [] });
        if (!onlineManager.isOnline()) throw new TypeError('Failed to fetch');
        if (method !== 'GET') requestsWhenOnline.push(`${method} ${url.pathname}`);
        const handled = server.handle(method, url.pathname, init);
        if (handled) return json(handled.body, handled.status);
        return json({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <SurveyBuilder survey={makeSurvey()} canManage onBack={vi.fn()} />
      </QueryClientProvider>,
    );

    fireEvent.change(screen.getByLabelText('질문 제목'), { target: { value: '오프라인 수정 질문' } });
    act(() => onlineManager.setOnline(false));
    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));

    expect(await screen.findByRole('alert')).toBeVisible();
    expect(screen.getByLabelText('질문 제목')).toHaveValue('오프라인 수정 질문');

    act(() => onlineManager.setOnline(true));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(requestsWhenOnline).toHaveLength(0);
  });

  it('D5 (N1): starting a survey offline fails at once and sends nothing on reconnect', async () => {
    const server = createIdempotentSurveyServer(makeSurvey());
    const openCallsWhenOnline: string[] = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input, init) => {
        const url = new URL(String(input), 'http://localhost');
        const method = init?.method ?? 'GET';
        if (url.pathname.includes('/entity-links')) return json({ items: [] });
        if (!onlineManager.isOnline()) throw new TypeError('Failed to fetch');
        if (method === 'POST' && url.pathname.endsWith('/open')) openCallsWhenOnline.push(url.pathname);
        const handled = server.handle(method, url.pathname, init);
        if (handled) return json(handled.body, handled.status);
        return json({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <SurveyBuilder survey={makeSurvey()} canManage onBack={vi.fn()} />
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: '설문 시작' }));
    const confirm = await screen.findByTestId('survey-status-confirm');
    act(() => onlineManager.setOnline(false));
    fireEvent.click(confirm);

    await waitFor(() => expect(screen.getByRole('alert')).toBeVisible());
    act(() => onlineManager.setOnline(true));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(openCallsWhenOnline).toHaveLength(0);
  });

  it('D6 (C30): failed links read still allows taking back an unsaved Task choice and starting without PATCH', async () => {
    const user = userEvent.setup();
    const server = createIdempotentSurveyServer(makeSurvey());
    let failLinks = false;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input, init) => {
        const url = new URL(String(input), 'http://localhost');
        const method = init?.method ?? 'GET';
        if (url.pathname.includes('/entity-links')) {
          if (failLinks) return json({ code: 'internal.unexpected', message: 'boom' }, 500);
          return json({ items: [] });
        }
        if (url.pathname === `/tasks/${TASK_T2.id}`) return json(TASK_T2);
        if (url.pathname === '/tasks') return json({ items: [TASK_T2], page: { has_more: false } });
        const handled = server.handle(method, url.pathname, init);
        if (handled) return json(handled.body, handled.status);
        return json({ items: [] });
      }),
    );

    const onBack = vi.fn();
    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <SurveyBuilder survey={makeSurvey()} canManage onBack={onBack} />
      </QueryClientProvider>,
    );

    await waitFor(() => expect(client.isFetching()).toBe(0));
    await user.click(screen.getByRole('combobox', { name: SURVEY_OUTCOME_LINK_COPY.taskHeading }));
    await user.click(await screen.findByRole('option', { name: new RegExp(TASK_T2.display_id) }));
    await waitFor(() =>
      expect(screen.getByRole('combobox', { name: SURVEY_OUTCOME_LINK_COPY.taskHeading })).toHaveTextContent(TASK_T2.display_id),
    );

    failLinks = true;
    await act(async () => {
      await client.refetchQueries({
        queryKey: ['entity-links', 'source', 'survey', SYSTEM_ID, SURVEY_ID],
      });
    });

    const retryLinks = await screen.findByRole('button', { name: '다시 시도' });
    const cancelBtn = screen.getByRole('button', { name: SURVEY_OUTCOME_LINK_COPY.cancelTaskChange });
    expect(cancelBtn).toBeEnabled();
    await user.click(cancelBtn);
    expect(retryLinks).toHaveFocus();

    await user.click(screen.getByRole('button', { name: '설문 시작' }));
    await user.click(await screen.findByTestId('survey-status-confirm'));

    await waitFor(() => expect(onBack).toHaveBeenCalledTimes(1));
    expect(server.requests.filter((r) => r.method === 'PATCH')).toHaveLength(0);
    expect(server.requests.filter((r) => r.method === 'POST' && r.pathname.endsWith('/open'))).toHaveLength(1);
  });

  it('D7 (N2): lost question delete answer replays with the same key and succeeds', async () => {
    const server = createIdempotentSurveyServer(makeSurvey());
    let deleteCount = 0;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input, init) => {
        const url = new URL(String(input), 'http://localhost');
        const method = init?.method ?? 'GET';
        if (url.pathname.includes('/entity-links')) return json({ items: [] });
        const handled = server.handle(method, url.pathname, init);
        if (handled) {
          if (method === 'DELETE' && url.pathname.endsWith(`/questions/${QUESTION_1_ID}`)) {
            deleteCount += 1;
            if (deleteCount === 1) throw new TypeError('Synthetic response loss');
          }
          return json(handled.body, handled.status);
        }
        return json({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <SurveyBuilder survey={makeSurvey()} canManage onBack={vi.fn()} />
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Q1 질문 삭제' }));
    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
    expect(await screen.findByRole('alert')).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
    await waitFor(() => expect(screen.queryByText('저장되지 않은 변경 사항')).not.toBeInTheDocument());

    const deletes = server.requests.filter((r) => r.method === 'DELETE');
    expect(deletes).toHaveLength(2);
    expect(deletes[0]?.key).toEqual(expect.any(String));
    expect(deletes[1]?.key).toBe(deletes[0]?.key);
  });

  it('D8: Task taken back after request lost before storing retries with same key without Task and shows T1', async () => {
    const user = userEvent.setup();
    const server = createIdempotentSurveyServer(makeSurvey(), TASK_T1);
    let patchCount = 0;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input, init) => {
        const url = new URL(String(input), 'http://localhost');
        const method = init?.method ?? 'GET';
        if (url.pathname.includes('/entity-links')) {
          return json({ items: server.linked ? [makeOutcomeLink(server.linked)] : [] });
        }
        if (url.pathname === `/tasks/${TASK_T2.id}`) return json(TASK_T2);
        if (url.pathname === '/tasks') return json({ items: [TASK_T1, TASK_T2], page: { has_more: false } });
        if (method === 'PATCH' && url.pathname === `/surveys/${SURVEY_ID}`) {
          patchCount += 1;
          if (patchCount === 1) {
            server.requests.push({
              method,
              pathname: url.pathname,
              key: headerValue(init?.headers, 'Idempotency-Key'),
              body: JSON.parse(String(init?.body)),
            });
            throw new TypeError('Lost before reaching server');
          }
        }
        const handled = server.handle(method, url.pathname, init);
        if (handled) return json(handled.body, handled.status);
        return json({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <SurveyBuilder survey={makeSurvey()} canManage onBack={vi.fn()} />
      </QueryClientProvider>,
    );

    expect(await screen.findByText(`${TASK_T1.display_id} · ${TASK_T1.title}`, { selector: 'p' })).toBeVisible();
    await user.click(screen.getByRole('combobox', { name: SURVEY_OUTCOME_LINK_COPY.taskHeading }));
    await user.click(await screen.findByRole('option', { name: new RegExp(TASK_T2.display_id) }));
    await waitFor(() =>
      expect(screen.getByRole('combobox', { name: SURVEY_OUTCOME_LINK_COPY.taskHeading })).toHaveTextContent(TASK_T2.display_id),
    );

    await user.click(screen.getByRole('button', { name: '초안 저장' }));
    expect(await screen.findByRole('alert')).toBeVisible();

    await user.click(screen.getByRole('button', { name: SURVEY_OUTCOME_LINK_COPY.cancelTaskChange }));
    const saveButton = screen.getByRole('button', { name: '초안 저장' });
    expect(saveButton).toBeEnabled();
    await user.click(saveButton);

    await waitFor(() => expect(screen.queryByText('저장되지 않은 변경 사항')).not.toBeInTheDocument());
    const patches = server.requests.filter((r) => r.method === 'PATCH' && r.pathname === `/surveys/${SURVEY_ID}`);
    expect(patches).toHaveLength(2);
    expect(patches[1]?.key).toBe(patches[0]?.key);
    expect(patches[1]?.body).toEqual({ title: '원래 제목' });
    expect(await screen.findByText(`${TASK_T1.display_id} · ${TASK_T1.title}`, { selector: 'p' })).toBeVisible();
  });

  it('D9: Task taken back after request lost after storing gets 409 text and shows T2 with unlink', async () => {
    const user = userEvent.setup();
    const server = createIdempotentSurveyServer(makeSurvey(), TASK_T1);
    let patchCount = 0;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input, init) => {
        const url = new URL(String(input), 'http://localhost');
        const method = init?.method ?? 'GET';
        if (url.pathname.includes('/entity-links')) {
          return json({ items: server.linked ? [makeOutcomeLink(server.linked)] : [] });
        }
        if (url.pathname === `/tasks/${TASK_T2.id}`) return json(TASK_T2);
        if (url.pathname === '/tasks') return json({ items: [TASK_T1, TASK_T2], page: { has_more: false } });
        const handled = server.handle(method, url.pathname, init);
        if (handled) {
          if (method === 'PATCH' && url.pathname === `/surveys/${SURVEY_ID}`) {
            patchCount += 1;
            if (patchCount === 1) throw new TypeError('Lost after storing on server');
          }
          return json(handled.body, handled.status);
        }
        return json({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <SurveyBuilder survey={makeSurvey()} canManage onBack={vi.fn()} />
      </QueryClientProvider>,
    );

    expect(await screen.findByText(`${TASK_T1.display_id} · ${TASK_T1.title}`, { selector: 'p' })).toBeVisible();
    await user.click(screen.getByRole('combobox', { name: SURVEY_OUTCOME_LINK_COPY.taskHeading }));
    await user.click(await screen.findByRole('option', { name: new RegExp(TASK_T2.display_id) }));
    await waitFor(() =>
      expect(screen.getByRole('combobox', { name: SURVEY_OUTCOME_LINK_COPY.taskHeading })).toHaveTextContent(TASK_T2.display_id),
    );

    await user.click(screen.getByRole('button', { name: '초안 저장' }));
    expect(await screen.findByRole('alert')).toBeVisible();

    await user.click(screen.getByRole('button', { name: SURVEY_OUTCOME_LINK_COPY.cancelTaskChange }));
    await user.click(screen.getByRole('button', { name: '초안 저장' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('이미 처리됐을 수 있습니다.');
    const patches = server.requests.filter((r) => r.method === 'PATCH' && r.pathname === `/surveys/${SURVEY_ID}`);
    expect(patches).toHaveLength(2);
    expect(patches[1]?.key).toBe(patches[0]?.key);
    expect(patches[1]?.body).toEqual({ title: '원래 제목' });
    expect(await screen.findByText(`${TASK_T2.display_id} · ${TASK_T2.title}`, { selector: 'p' })).toBeVisible();
    expect(screen.getByRole('button', { name: SURVEY_OUTCOME_LINK_COPY.clearTask })).toBeEnabled();
  });

  it('D10: typing the old title back after a lost title save still saves the old title to the server', async () => {
    const server = createIdempotentSurveyServer(makeSurvey());
    let patchCount = 0;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input, init) => {
        const url = new URL(String(input), 'http://localhost');
        const method = init?.method ?? 'GET';
        if (url.pathname.includes('/entity-links')) return json({ items: [] });
        const handled = server.handle(method, url.pathname, init);
        if (handled) {
          if (method === 'PATCH' && url.pathname === `/surveys/${SURVEY_ID}`) {
            patchCount += 1;
            if (patchCount === 1) throw new TypeError('Synthetic response loss');
          }
          return json(handled.body, handled.status);
        }
        return json({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <SurveyBuilder survey={makeSurvey()} canManage onBack={vi.fn()} />
      </QueryClientProvider>,
    );

    const titleInput = screen.getByRole('textbox', { name: '설문 제목' });
    fireEvent.change(titleInput, { target: { value: '새 제목' } });
    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
    expect(await screen.findByRole('alert')).toBeVisible();
    expect(server.survey.title).toBe('새 제목');

    fireEvent.change(titleInput, { target: { value: '원래 제목' } });
    const saveButton = screen.getByRole('button', { name: '초안 저장' });
    expect(saveButton).toBeEnabled();
    fireEvent.click(saveButton);

    await waitFor(() => expect(screen.queryByText('저장되지 않은 변경 사항')).not.toBeInTheDocument());
    expect(server.survey.title).toBe('원래 제목');
  });

  it('D11 (N3): leaving after a lost save and reopening shows the new title from the server', async () => {
    const server = createIdempotentSurveyServer(makeSurvey());
    let patchCount = 0;
    installSurveysFetch();
    const base = globalThis.fetch;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input, init) => {
        const url = new URL(String(input), 'http://localhost');
        const method = init?.method ?? 'GET';
        if (url.pathname === '/me/permissions/check') {
          return json({ state: 'approved', decision: { allow: true, via: 'role', requestable: null } });
        }
        if (url.pathname === `/surveys/${SURVEY_ID}` && method === 'GET') {
          return json(structuredClone(server.survey));
        }
        if (url.pathname.includes('/entity-links')) return json({ items: [] });
        const handled = server.handle(method, url.pathname, init);
        if (handled) {
          if (method === 'PATCH' && url.pathname === `/surveys/${SURVEY_ID}`) {
            patchCount += 1;
            if (patchCount === 1) throw new TypeError('Synthetic response loss');
          }
          return json(handled.body, handled.status);
        }
        return base(input, init);
      }),
    );

    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } });
    const wrap = (el: React.ReactElement) => (
      <QueryClientProvider client={client}>
        <HostSeamProvider value={hostSeam}>{el}</HostSeamProvider>
      </QueryClientProvider>
    );

    const view = render(wrap(<SurveyBuilderScreen surveyId={SURVEY_ID} onBack={vi.fn()} />));
    const titleInput = await screen.findByRole('textbox', { name: '설문 제목' });
    fireEvent.change(titleInput, { target: { value: '서버에 저장된 새 제목' } });
    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
    expect(await screen.findByRole('alert')).toBeVisible();

    view.unmount();
    render(wrap(<SurveyBuilderScreen surveyId={SURVEY_ID} onBack={vi.fn()} />));

    expect(await screen.findByDisplayValue('서버에 저장된 새 제목')).toBeVisible();
  });

  it('D12 (N3): leaving during a save and reopening waits for the save and fresh read before opening the editor', async () => {
    const server = createIdempotentSurveyServer(makeSurvey());
    const patchGate = deferred<undefined>();
    const reopenReadGate = deferred<undefined>();
    let getCount = 0;
    installSurveysFetch();
    const base = globalThis.fetch;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input, init) => {
        const url = new URL(String(input), 'http://localhost');
        const method = init?.method ?? 'GET';
        if (url.pathname === '/me/permissions/check') {
          return json({ state: 'approved', decision: { allow: true, via: 'role', requestable: null } });
        }
        if (url.pathname === `/surveys/${SURVEY_ID}` && method === 'GET') {
          getCount += 1;
          if (getCount >= 2) await reopenReadGate.promise;
          return json(structuredClone(server.survey));
        }
        if (url.pathname.includes('/entity-links')) return json({ items: [] });
        if (method === 'PATCH' && url.pathname === `/surveys/${SURVEY_ID}`) {
          await patchGate.promise;
        }
        const handled = server.handle(method, url.pathname, init);
        if (handled) return json(handled.body, handled.status);
        return base(input, init);
      }),
    );

    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } });
    const wrap = (el: React.ReactElement) => (
      <QueryClientProvider client={client}>
        <HostSeamProvider value={hostSeam}>{el}</HostSeamProvider>
      </QueryClientProvider>
    );

    const view = render(wrap(<SurveyBuilderScreen surveyId={SURVEY_ID} onBack={vi.fn()} />));
    const titleInput = await screen.findByRole('textbox', { name: '설문 제목' });
    fireEvent.change(titleInput, { target: { value: '진행 중 저장 제목' } });
    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '초안 저장' })).toBeDisabled());

    // Leave while save is in flight, then reopen immediately.
    view.unmount();
    render(wrap(<SurveyBuilderScreen surveyId={SURVEY_ID} onBack={vi.fn()} />));

    expect(screen.queryByTestId('survey-builder')).toBeNull();
    expect(screen.getByText('불러오는 중…')).toBeVisible();

    // Finish save; post-save read is still held so editor must stay closed.
    patchGate.resolve(undefined);
    await waitFor(() => expect(server.survey.title).toBe('진행 중 저장 제목'));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByTestId('survey-builder')).toBeNull();

    // Finish post-save read; editor opens with the new title.
    reopenReadGate.resolve(undefined);
    expect(await screen.findByDisplayValue('진행 중 저장 제목')).toBeVisible();
  });

  it('D13: reopening after a lost save when the fresh read fails shows ReadFailed with retry, then opens on retry', async () => {
    const server = createIdempotentSurveyServer(makeSurvey());
    let failGet = false;
    let patchCount = 0;
    installSurveysFetch();
    const base = globalThis.fetch;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input, init) => {
        const url = new URL(String(input), 'http://localhost');
        const method = init?.method ?? 'GET';
        if (url.pathname === '/me/permissions/check') {
          return json({ state: 'approved', decision: { allow: true, via: 'role', requestable: null } });
        }
        if (url.pathname === `/surveys/${SURVEY_ID}` && method === 'GET') {
          if (failGet) return json({ code: 'internal.unexpected', message: 'boom' }, 503);
          return json(structuredClone(server.survey));
        }
        if (url.pathname.includes('/entity-links')) return json({ items: [] });
        const handled = server.handle(method, url.pathname, init);
        if (handled) {
          if (method === 'PATCH' && url.pathname === `/surveys/${SURVEY_ID}`) {
            patchCount += 1;
            if (patchCount === 1) throw new TypeError('Synthetic response loss');
          }
          return json(handled.body, handled.status);
        }
        return base(input, init);
      }),
    );

    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } });
    const wrap = (el: React.ReactElement) => (
      <QueryClientProvider client={client}>
        <HostSeamProvider value={hostSeam}>{el}</HostSeamProvider>
      </QueryClientProvider>
    );

    const view = render(wrap(<SurveyBuilderScreen surveyId={SURVEY_ID} onBack={vi.fn()} />));
    fireEvent.change(await screen.findByRole('textbox', { name: '설문 제목' }), {
      target: { value: '재오픈 후 확인할 제목' },
    });
    failGet = true;
    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
    expect(await screen.findByRole('alert')).toBeVisible();

    view.unmount();
    render(wrap(<SurveyBuilderScreen surveyId={SURVEY_ID} onBack={vi.fn()} />));

    expect(await screen.findByText(SURVEY_READ_COPY.loadFailed)).toBeVisible();
    expect(screen.queryByTestId('survey-builder')).toBeNull();

    failGet = false;
    fireEvent.click(screen.getByRole('button', { name: SURVEY_READ_COPY.retry }));
    expect(await screen.findByDisplayValue('재오픈 후 확인할 제목')).toBeVisible();
  });

  it.each(['create', 'delete', 'reorder'] as const)(
    'D14 (C29): %s saved offline fails at once, keeps draft, and sends nothing on reconnect',
    async (kind) => {
      const initial = makeSurvey({
        questions: [
          makeQuestion(QUESTION_1_ID, '질문 1', 0),
          makeQuestion(QUESTION_2_ID, '질문 2', 1),
        ],
      });
      const server = createIdempotentSurveyServer(initial);
      const writesWhenOnline: string[] = [];

      vi.stubGlobal(
        'fetch',
        vi.fn(async (input, init) => {
          const url = new URL(String(input), 'http://localhost');
          const method = init?.method ?? 'GET';
          if (url.pathname.includes('/entity-links')) return json({ items: [] });
          if (!onlineManager.isOnline()) throw new TypeError('Failed to fetch');
          if (method !== 'GET') writesWhenOnline.push(`${method} ${url.pathname}`);
          const handled = server.handle(method, url.pathname, init);
          if (handled) return json(handled.body, handled.status);
          return json({ items: [] });
        }),
      );

      const client = createFeatureQueryClient();
      const wrapper = ({ children }: { children: React.ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      );
      const { result } = renderHook(
        () => useSurveyBuilderController({ survey: initial, canManage: true, onBack: vi.fn() }),
        { wrapper },
      );

      if (kind === 'create') {
        act(() => result.current.add('text'));
        act(() => {
          const added = result.current.questions.at(-1);
          if (!added) throw new Error('Expected added question');
          result.current.patch({ ...added, prompt: '오프라인 새 질문' });
        });
      } else if (kind === 'delete') {
        act(() => result.current.remove(QUESTION_2_ID));
      } else {
        act(() => result.current.reorder(0, 1));
      }

      act(() => onlineManager.setOnline(false));
      let savePromise!: Promise<boolean>;
      act(() => {
        savePromise = result.current.save();
      });
      const outcome = await Promise.race([
        savePromise,
        new Promise<'hung'>((resolve) => setTimeout(() => resolve('hung'), 250)),
      ]);
      expect(outcome).toBe(false);
      await waitFor(() => expect(result.current.saveFailed).toBe(true));
      expect(result.current.dirty).toBe(true);

      act(() => onlineManager.setOnline(true));
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(writesWhenOnline).toHaveLength(0);
    },
  );

  it.each(['update', 'reorder'] as const)(
    'D15: 409 idempotency_key_reuse to the same body on %s counts as stored and save goes on',
    async (kind) => {
      const initial = makeSurvey({
        questions: [
          makeQuestion(QUESTION_1_ID, '질문 1', 0),
          makeQuestion(QUESTION_2_ID, '질문 2', 1),
        ],
      });
      const server = createIdempotentSurveyServer(initial);
      let attempts = 0;

      vi.stubGlobal(
        'fetch',
        vi.fn(async (input, init) => {
          const url = new URL(String(input), 'http://localhost');
          const method = init?.method ?? 'GET';
          if (url.pathname.includes('/entity-links')) return json({ items: [] });
          const isTarget =
            kind === 'update'
              ? method === 'PATCH' && url.pathname.endsWith(`/questions/${QUESTION_1_ID}`)
              : method === 'PATCH' && url.pathname.endsWith('/questions/reorder');
          if (isTarget) {
            attempts += 1;
            if (attempts === 1) throw new TypeError('Synthetic response loss');
            if (attempts === 2) {
              return json({ code: 'conflict.idempotency_key_reuse', message: 'Key reused' }, 409);
            }
          }
          const handled = server.handle(method, url.pathname, init);
          if (handled) return json(handled.body, handled.status);
          return json({ items: [] });
        }),
      );

      const client = createFeatureQueryClient();
      const wrapper = ({ children }: { children: React.ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      );
      const { result } = renderHook(
        () => useSurveyBuilderController({ survey: initial, canManage: true, onBack: vi.fn() }),
        { wrapper },
      );

      if (kind === 'update') {
        act(() => {
          const first = result.current.questions[0];
          if (!first) throw new Error('Expected first question');
          result.current.patch({ ...first, prompt: '수정 질문 1' });
        });
      } else {
        act(() => result.current.reorder(0, 1));
      }

      await act(async () => {
        expect(await result.current.save()).toBe(false);
      });
      await act(async () => {
        expect(await result.current.save()).toBe(true);
      });
      expect(result.current.dirty).toBe(false);
      expect(result.current.saveFailed).toBe(false);
    },
  );

  it('D16: two calls of save in one turn run only one save', async () => {
    const server = createIdempotentSurveyServer(makeSurvey());
    const gate = deferred<undefined>();
    let patchStarts = 0;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input, init) => {
        const url = new URL(String(input), 'http://localhost');
        const method = init?.method ?? 'GET';
        if (url.pathname.includes('/entity-links')) return json({ items: [] });
        if (method === 'PATCH' && url.pathname === `/surveys/${SURVEY_ID}`) {
          patchStarts += 1;
          await gate.promise;
        }
        const handled = server.handle(method, url.pathname, init);
        if (handled) return json(handled.body, handled.status);
        return json({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(
      () => useSurveyBuilderController({ survey: makeSurvey(), canManage: true, onBack: vi.fn() }),
      { wrapper },
    );

    act(() => result.current.onTitleChange('동시 저장 테스트'));

    let first!: Promise<boolean>;
    let second!: Promise<boolean>;
    act(() => {
      first = result.current.save();
      second = result.current.save();
    });

    await waitFor(() => expect(patchStarts).toBeGreaterThanOrEqual(1));
    gate.resolve(undefined);
    const [r1, r2] = await Promise.all([first, second]);
    expect(patchStarts).toBe(1);
    expect(r1).toBe(true);
    expect(r2).toBe(false);
  });
});

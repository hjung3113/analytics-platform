import type { TaskDetailDto } from '@ap/feature-shared';
import { focusManager, onlineManager, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { fetchCapabilityScope } from '../../../../../lib/api';
import {
  SURVEY_OUTCOME_LINK_COPY,
  SURVEY_START_COPY,
} from '../../../../../lib/copy/survey-builder';
import { createFeatureQueryClient } from '../../../../../lib/query/query-client';
import { linkedTask } from '../../../../../test/fixtures/finding-detail';
import {
  surveyTemplateVisualFixture,
  surveyVisualFixture,
} from '../../../../../test/fixtures/surveys';
import { CreateSurveyDialog } from '../../../../../test/surveys-host/screen';
import { useSurveys } from '../../../hooks/useSurveys';

function SurveyListObserver() {
  useSurveys();
  return null;
}

const fetchCapabilityScopeMock = vi.hoisted(() =>
  vi.fn(async () => ({ scope: { kind: 'all' as const } })),
);

vi.mock('../../../../../lib/api', async (original) => ({
  ...(await original<typeof import('../../../../../lib/api')>()),
  fetchManagedSystems: async () => ({
    items: [
      {
        id: surveyVisualFixture.primary_managed_system_id,
        name: 'Revenue Analytics',
        archived_at: null,
      },
      { id: '99999999-9999-4999-8999-999999999999', name: 'Another System', archived_at: null },
    ],
  }),
  fetchCapabilityScope: fetchCapabilityScopeMock,
  fetchAnalyticsAreas: async () => ({ items: [] }),
}));
vi.mock('../../../../../lib/api/permission-reads', async (original) => ({
  ...(await original<typeof import('../../../../../lib/api/permission-reads')>()),
  fetchCapabilityScopeViaClient: fetchCapabilityScopeMock,
}));
vi.mock('../../../../../lib/api/registry-reads', async (original) => ({
  ...(await original<typeof import('../../../../../lib/api/registry-reads')>()),
  fetchManagedSystems: async () => ({
    items: [
      {
        id: surveyVisualFixture.primary_managed_system_id,
        name: 'Revenue Analytics',
        archived_at: null,
      },
      { id: '99999999-9999-4999-8999-999999999999', name: 'Another System', archived_at: null },
    ],
  }),
}));

const SYSTEM_ID = surveyVisualFixture.primary_managed_system_id;
const OUTCOME_TASK = {
  ...linkedTask,
  primary_managed_system_id: SYSTEM_ID,
};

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

afterEach(() => {
  focusManager.setFocused(undefined);
  onlineManager.setOnline(true);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.mocked(fetchCapabilityScope).mockImplementation(async () => ({ scope: { kind: 'all' } }));
});

async function choose(user: ReturnType<typeof userEvent.setup>, name: string, option: string) {
  screen.getByRole('combobox', { name }).focus();
  await user.keyboard('{Enter}');
  await user.click(await screen.findByRole('option', { name: option }));
}

async function selectOutcomeTemplateAndTask(user: ReturnType<typeof userEvent.setup>) {
  await choose(user, '시작 방법', '기본 템플릿');
  await choose(user, '시스템', 'Revenue Analytics');
  const outcome = surveyTemplateVisualFixture.items.find((item) => item.type === 'outcome');
  await user.click(
    await screen.findByRole('radio', { name: new RegExp(outcome?.title.slice(0, 7) ?? '') }),
  );
  const picker = () => screen.getByRole('combobox', { name: SURVEY_OUTCOME_LINK_COPY.taskPickerLabel });
  await user.click(picker());
  await user.click(await screen.findByRole('option', { name: new RegExp(OUTCOME_TASK.display_id) }));
  await waitFor(() => expect(picker()).toHaveTextContent(OUTCOME_TASK.display_id));
  await choose(user, '응답 익명 보호', '보호함');
  return picker;
}

describe('CreateSurveyDialog outcome Task exact-read contract (#4989)', () => {
  it('keeps the chosen outcome Task over a template re-read and list absence while the exact read succeeds', async () => {
    const user = userEvent.setup();
    let templateReads = 0;
    let listItems: (typeof OUTCOME_TASK)[] = [OUTCOME_TASK];
    const posts: Record<string, unknown>[] = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input, init) => {
        const url = String(input);
        if (init?.method === 'POST' && url.endsWith('/surveys')) {
          posts.push(JSON.parse(String(init.body)));
          return json(surveyVisualFixture, 201);
        }
        if (url.includes('/templates?')) {
          templateReads += 1;
          await new Promise((r) => setTimeout(r, 30));
          return json(surveyTemplateVisualFixture);
        }
        if (url.includes(`/tasks/${OUTCOME_TASK.id}`)) {
          return json(OUTCOME_TASK);
        }
        if (url.includes('/tasks')) {
          return json({ items: listItems, page: { has_more: false } });
        }
        return json({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <CreateSurveyDialog open onClose={vi.fn()} onCreated={vi.fn()} />
      </QueryClientProvider>,
    );

    const picker = await selectOutcomeTemplateAndTask(user);

    // Task disappears from list (e.g. search/paging) and template refreshes, but exact read still succeeds.
    listItems = [];
    const before = templateReads;
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await waitFor(() => expect(templateReads).toBeGreaterThan(before));
    await waitFor(() => expect(client.isFetching()).toBe(0));

    expect(picker()).toHaveTextContent(OUTCOME_TASK.display_id);
    await user.click(screen.getByTestId('survey-create-submit'));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toMatchObject({ outcome_task_id: OUTCOME_TASK.id });
  });

  it('C16 / B3: withdraws the chosen Task when the exact read is refused on tab return, alerts before Create, and omits outcome_task_id', async () => {
    const user = userEvent.setup();
    let taskRefused = false;
    let exactReads = 0;
    const posts: Record<string, unknown>[] = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input, init) => {
        const url = String(input);
        if (init?.method === 'POST' && url.endsWith('/surveys')) {
          posts.push(JSON.parse(String(init.body)));
          return json(surveyVisualFixture, 201);
        }
        if (url.includes('/templates?')) return json(surveyTemplateVisualFixture);
        if (url.includes(`/tasks/${OUTCOME_TASK.id}`)) {
          exactReads += 1;
          if (taskRefused) {
            return json({ code: 'permission.denied', message: 'Forbidden' }, 403);
          }
          return json(OUTCOME_TASK);
        }
        if (url.includes('/tasks')) {
          return json({ items: taskRefused ? [] : [OUTCOME_TASK], page: { has_more: false } });
        }
        return json({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <CreateSurveyDialog open onClose={vi.fn()} onCreated={vi.fn()} />
      </QueryClientProvider>,
    );

    const picker = await selectOutcomeTemplateAndTask(user);
    const readsBeforeReturn = exactReads;
    expect(readsBeforeReturn).toBeGreaterThanOrEqual(1);

    // Immediate tab return (within 30s) must re-read the exact Task (staleTime: 0).
    taskRefused = true;
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });

    await waitFor(() => expect(exactReads).toBeGreaterThan(readsBeforeReturn));
    await waitFor(() => expect(client.isFetching()).toBe(0));

    expect(picker()).not.toHaveTextContent(OUTCOME_TASK.display_id);
    expect(screen.getByText(SURVEY_OUTCOME_LINK_COPY.taskRejected)).toBeVisible();
    expect(screen.getByTestId('survey-create-submit')).toBeDisabled();

    await user.click(screen.getByRole('button', { name: SURVEY_OUTCOME_LINK_COPY.clearTask }));
    await user.click(screen.getByTestId('survey-create-submit'));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).not.toHaveProperty('outcome_task_id');
  });

  it('B1: hides the cached Task and blocks Create while the exact Task re-read is still running', async () => {
    const user = userEvent.setup();
    let holdNextExactRead = false;
    let heldRead = deferred<Response>();
    let listEmpty = false;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input) => {
        const url = String(input);
        if (url.includes('/templates?')) return json(surveyTemplateVisualFixture);
        if (url.includes(`/tasks/${OUTCOME_TASK.id}`)) {
          if (holdNextExactRead) {
            heldRead = deferred<Response>();
            return heldRead.promise;
          }
          return json(OUTCOME_TASK);
        }
        if (url.includes('/tasks')) {
          return json({ items: listEmpty ? [] : [OUTCOME_TASK], page: { has_more: false } });
        }
        return json({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <CreateSurveyDialog open onClose={vi.fn()} onCreated={vi.fn()} />
      </QueryClientProvider>,
    );

    const picker = await selectOutcomeTemplateAndTask(user);

    holdNextExactRead = true;
    listEmpty = true;
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });

    await waitFor(() => {
      expect(picker()).not.toHaveTextContent(OUTCOME_TASK.display_id);
      expect(screen.getByTestId('survey-create-submit')).toBeDisabled();
    });

    heldRead.resolve(json({ code: 'permission.denied', message: 'Forbidden' }, 403));
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(screen.getByTestId('survey-create-submit')).toBeDisabled();
    expect(picker()).not.toHaveTextContent(OUTCOME_TASK.display_id);

    await user.click(screen.getByRole('button', { name: SURVEY_OUTCOME_LINK_COPY.clearTask }));
    expect(screen.getByTestId('survey-create-submit')).toBeEnabled();
  });

  it('B2: does not show or send the cached Task when the exact read fails with 5xx', async () => {
    const user = userEvent.setup();
    let failExact = false;
    const posts: Record<string, unknown>[] = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input, init) => {
        const url = String(input);
        if (init?.method === 'POST' && url.endsWith('/surveys')) {
          posts.push(JSON.parse(String(init.body)));
          return json(surveyVisualFixture, 201);
        }
        if (url.includes('/templates?')) return json(surveyTemplateVisualFixture);
        if (url.includes(`/tasks/${OUTCOME_TASK.id}`)) {
          if (failExact) return json({ code: 'internal_error', message: 'boom' }, 500);
          return json(OUTCOME_TASK);
        }
        if (url.includes('/tasks')) {
          return json({ items: [OUTCOME_TASK], page: { has_more: false } });
        }
        return json({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    // Speed up retry delay so the 1 retry settles promptly in test.
    client.setDefaultOptions({
      queries: { ...client.getDefaultOptions().queries, retryDelay: 0 },
    });

    render(
      <QueryClientProvider client={client}>
        <CreateSurveyDialog open onClose={vi.fn()} onCreated={vi.fn()} />
      </QueryClientProvider>,
    );

    const picker = await selectOutcomeTemplateAndTask(user);

    failExact = true;
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });

    expect(await screen.findByText(SURVEY_OUTCOME_LINK_COPY.taskLoadError)).toBeVisible();
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(picker()).not.toHaveTextContent(OUTCOME_TASK.display_id);
    expect(screen.getByTestId('survey-create-submit')).toBeDisabled();

    await user.click(screen.getByRole('button', { name: SURVEY_OUTCOME_LINK_COPY.clearTask }));
    await user.click(screen.getByTestId('survey-create-submit'));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).not.toHaveProperty('outcome_task_id');
  });

  it('B4: after an exact read refusal, a subsequent re-read does not restore a placeholder Task while running', async () => {
    const user = userEvent.setup();
    let phase: 'ok' | 'refuse' | 'hold' = 'ok';
    let heldRead = deferred<Response>();

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input) => {
        const url = String(input);
        if (url.includes('/templates?')) return json(surveyTemplateVisualFixture);
        if (url.includes(`/tasks/${OUTCOME_TASK.id}`)) {
          if (phase === 'refuse') {
            return json({ code: 'permission.denied', message: 'Forbidden' }, 403);
          }
          if (phase === 'hold') {
            heldRead = deferred<Response>();
            return heldRead.promise;
          }
          return json(OUTCOME_TASK);
        }
        if (url.includes('/tasks')) {
          return json({ items: [OUTCOME_TASK], page: { has_more: false } });
        }
        return json({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    client.setQueryDefaults<TaskDetailDto>(['task', OUTCOME_TASK.id], {
      placeholderData: () => OUTCOME_TASK,
    });
    render(
      <QueryClientProvider client={client}>
        <CreateSurveyDialog open onClose={vi.fn()} onCreated={vi.fn()} />
      </QueryClientProvider>,
    );

    const picker = await selectOutcomeTemplateAndTask(user);

    // First refusal withdraws the cached exact read.
    phase = 'refuse';
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    expect(await screen.findByText(SURVEY_OUTCOME_LINK_COPY.taskRejected)).toBeVisible();
    expect(picker()).not.toHaveTextContent(OUTCOME_TASK.display_id);

    // Asking again while pending must never restore a placeholder title or enable Create.
    phase = 'hold';
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await waitFor(() => expect(screen.getByTestId('survey-create-submit')).toBeDisabled());
    expect(picker()).not.toHaveTextContent(OUTCOME_TASK.display_id);
    expect(picker()).not.toHaveTextContent(OUTCOME_TASK.title);

    heldRead.resolve(json({ code: 'permission.denied', message: 'Forbidden' }, 403));
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(picker()).not.toHaveTextContent(OUTCOME_TASK.display_id);
  });

  it('B5: does not supply the Task label from a stale cached list when the exact read is refused', async () => {
    const user = userEvent.setup();
    let refuseExactAndFailList = false;
    const posts: Record<string, unknown>[] = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input, init) => {
        const url = String(input);
        if (init?.method === 'POST' && url.endsWith('/surveys')) {
          posts.push(JSON.parse(String(init.body)));
          return json(surveyVisualFixture, 201);
        }
        if (url.includes('/templates?')) return json(surveyTemplateVisualFixture);
        if (url.includes(`/tasks/${OUTCOME_TASK.id}`)) {
          if (refuseExactAndFailList) {
            return json({ code: 'permission.denied', message: 'Forbidden' }, 403);
          }
          return json(OUTCOME_TASK);
        }
        if (url.includes('/tasks')) {
          if (refuseExactAndFailList) {
            return json({ code: 'internal_error', message: 'list failed' }, 500);
          }
          return json({ items: [OUTCOME_TASK], page: { has_more: false } });
        }
        return json({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <CreateSurveyDialog open onClose={vi.fn()} onCreated={vi.fn()} />
      </QueryClientProvider>,
    );

    const picker = await selectOutcomeTemplateAndTask(user);

    refuseExactAndFailList = true;
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });

    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(picker()).not.toHaveTextContent(OUTCOME_TASK.display_id);
    expect(picker()).not.toHaveTextContent(OUTCOME_TASK.title);
    expect(screen.getByText(SURVEY_OUTCOME_LINK_COPY.taskRejected)).toBeVisible();
    expect(screen.getByTestId('survey-create-submit')).toBeDisabled();

    await user.click(screen.getByRole('button', { name: SURVEY_OUTCOME_LINK_COPY.clearTask }));
    await user.click(screen.getByTestId('survey-create-submit'));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).not.toHaveProperty('outcome_task_id');
  });

  it('omits the refused Task and keeps the same idempotency key on retry after an unknown Create result', async () => {
    const user = userEvent.setup();
    let taskRefused = false;
    const postAttempts: { body: string; key: string | null }[] = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input, init) => {
        const url = String(input);
        if (init?.method === 'POST' && url.endsWith('/surveys')) {
          postAttempts.push({
            body: String(init.body),
            key: new Headers(init.headers).get('Idempotency-Key'),
          });
          if (postAttempts.length === 1) {
            throw new TypeError('network response lost');
          }
          return json(surveyVisualFixture, 201);
        }
        if (url.includes('/templates?')) return json(surveyTemplateVisualFixture);
        if (url.includes(`/tasks/${OUTCOME_TASK.id}`)) {
          if (taskRefused) {
            return json({ code: 'permission.denied', message: 'Forbidden' }, 403);
          }
          return json(OUTCOME_TASK);
        }
        if (url.includes('/tasks')) {
          return json({ items: taskRefused ? [] : [OUTCOME_TASK], page: { has_more: false } });
        }
        return json({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    const onCreated = vi.fn();
    render(
      <QueryClientProvider client={client}>
        <CreateSurveyDialog open onClose={vi.fn()} onCreated={onCreated} />
      </QueryClientProvider>,
    );

    const picker = await selectOutcomeTemplateAndTask(user);

    // First Create attempt loses its response (unknown result).
    await user.click(screen.getByTestId('survey-create-submit'));
    await waitFor(() => expect(postAttempts).toHaveLength(1));
    expect(JSON.parse(postAttempts[0]?.body ?? '{}')).toMatchObject({
      outcome_task_id: OUTCOME_TASK.id,
    });

    // Before retry, the Task read is refused so the Task drops out on screen and Create is blocked until cleared.
    taskRefused = true;
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(picker()).not.toHaveTextContent(OUTCOME_TASK.display_id);
    expect(screen.getByTestId('survey-create-submit')).toBeDisabled();

    // After clearing the refused Task, retry sends without it under the same Idempotency-Key (#4989).
    await user.click(screen.getByRole('button', { name: SURVEY_OUTCOME_LINK_COPY.clearTask }));
    await user.click(screen.getByTestId('survey-create-submit'));
    await waitFor(() => expect(postAttempts).toHaveLength(2));
    expect(JSON.parse(postAttempts[1]?.body ?? '{}')).not.toHaveProperty('outcome_task_id');
    expect(postAttempts[1]?.key).toBe(postAttempts[0]?.key);
    expect(postAttempts[1]?.key).toBeTruthy();
    expect(onCreated).toHaveBeenCalledWith(surveyVisualFixture.id);
  });

  it('T1: keeps the same idempotency key across lost response, Task refusal, 429 retry, and third retry', async () => {
    const user = userEvent.setup();
    let taskRefused = false;
    const postAttempts: { body: Record<string, unknown>; key: string | null }[] = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input, init) => {
        const url = String(input);
        if (init?.method === 'POST' && url.endsWith('/surveys')) {
          postAttempts.push({
            body: JSON.parse(String(init.body)) as Record<string, unknown>,
            key: new Headers(init.headers).get('Idempotency-Key'),
          });
          if (postAttempts.length === 1) throw new TypeError('network response lost');
          if (postAttempts.length === 2) {
            return json({ code: 'rate_limited.actor', message: 'Too many requests' }, 429);
          }
          return json(surveyVisualFixture, 201);
        }
        if (url.includes('/templates?')) return json(surveyTemplateVisualFixture);
        if (url.includes(`/tasks/${OUTCOME_TASK.id}`)) {
          if (taskRefused) return json({ code: 'permission.denied', message: 'Forbidden' }, 403);
          return json(OUTCOME_TASK);
        }
        if (url.includes('/tasks')) {
          return json({ items: taskRefused ? [] : [OUTCOME_TASK], page: { has_more: false } });
        }
        return json({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <CreateSurveyDialog open onClose={vi.fn()} onCreated={vi.fn()} />
      </QueryClientProvider>,
    );

    await selectOutcomeTemplateAndTask(user);

    await user.click(screen.getByTestId('survey-create-submit'));
    await waitFor(() => expect(postAttempts).toHaveLength(1));

    taskRefused = true;
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(screen.getByTestId('survey-create-submit')).toBeDisabled();

    await user.click(screen.getByRole('button', { name: SURVEY_OUTCOME_LINK_COPY.clearTask }));
    await user.click(screen.getByTestId('survey-create-submit'));
    await waitFor(() => expect(postAttempts).toHaveLength(2));

    await user.click(screen.getByTestId('survey-create-submit'));
    await waitFor(() => expect(postAttempts).toHaveLength(3));

    expect(postAttempts[0]?.key).toBeTruthy();
    expect(postAttempts[1]?.key).toBe(postAttempts[0]?.key);
    expect(postAttempts[2]?.key).toBe(postAttempts[0]?.key);
  });

  it('T2: keeps the same key after editing title, shows 409 guidance, refreshes survey list, and preserves input', async () => {
    const user = userEvent.setup();
    const postAttempts: { body: Record<string, unknown>; key: string | null }[] = [];
    let surveyListReads = 0;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input, init) => {
        const url = String(input);
        if (init?.method === 'POST' && url.endsWith('/surveys')) {
          postAttempts.push({
            body: JSON.parse(String(init.body)) as Record<string, unknown>,
            key: new Headers(init.headers).get('Idempotency-Key'),
          });
          if (postAttempts.length === 1) throw new TypeError('network response lost');
          return json({ code: 'conflict.idempotency_key_reuse', message: 'Key reused' }, 409);
        }
        if ((!init?.method || init.method === 'GET') && url.endsWith('/surveys')) {
          surveyListReads += 1;
          return json({ items: [], page: { has_more: false } });
        }
        if (url.includes('/templates?')) return json(surveyTemplateVisualFixture);
        if (url.includes(`/tasks/${OUTCOME_TASK.id}`)) return json(OUTCOME_TASK);
        if (url.includes('/tasks')) return json({ items: [OUTCOME_TASK], page: { has_more: false } });
        return json({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <SurveyListObserver />
        <CreateSurveyDialog open onClose={vi.fn()} onCreated={vi.fn()} />
      </QueryClientProvider>,
    );

    await selectOutcomeTemplateAndTask(user);
    await waitFor(() => expect(surveyListReads).toBeGreaterThanOrEqual(1));

    await user.click(screen.getByTestId('survey-create-submit'));
    await waitFor(() => expect(postAttempts).toHaveLength(1));
    await waitFor(() => expect(client.isFetching()).toBe(0));
    const listReadsBeforeConflict = surveyListReads;

    const titleInput = screen.getByLabelText('제목');
    await user.type(titleInput, ' 수정됨');
    const editedTitle = (titleInput as HTMLInputElement).value;

    await user.click(screen.getByTestId('survey-create-submit'));
    await waitFor(() => expect(postAttempts).toHaveLength(2));

    expect(postAttempts[1]?.key).toBe(postAttempts[0]?.key);
    expect(
      await screen.findByText('이미 처리됐을 수 있습니다. 반영됐는지 먼저 확인해 주세요.'),
    ).toBeVisible();
    await waitFor(() => expect(surveyListReads).toBeGreaterThan(listReadsBeforeConflict));
    expect(titleInput).toHaveValue(editedTitle);
  });

  it('T3: keeps the same key when changing start mode after a lost response', async () => {
    const user = userEvent.setup();
    const postAttempts: { key: string | null }[] = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input, init) => {
        const url = String(input);
        if (init?.method === 'POST' && url.endsWith('/surveys')) {
          postAttempts.push({ key: new Headers(init.headers).get('Idempotency-Key') });
          if (postAttempts.length === 1) throw new TypeError('network response lost');
          return json(surveyVisualFixture, 201);
        }
        if (url.includes('/templates?')) return json(surveyTemplateVisualFixture);
        if (url.includes(`/tasks/${OUTCOME_TASK.id}`)) return json(OUTCOME_TASK);
        if (url.includes('/tasks')) return json({ items: [OUTCOME_TASK], page: { has_more: false } });
        return json({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <CreateSurveyDialog open onClose={vi.fn()} onCreated={vi.fn()} />
      </QueryClientProvider>,
    );

    await selectOutcomeTemplateAndTask(user);
    await user.click(screen.getByTestId('survey-create-submit'));
    await waitFor(() => expect(postAttempts).toHaveLength(1));

    await choose(user, '시작 방법', '빈 설문');
    await user.click(screen.getByTestId('survey-create-submit'));
    await waitFor(() => expect(postAttempts).toHaveLength(2));

    expect(postAttempts[1]?.key).toBe(postAttempts[0]?.key);
  });

  it('T4: retries with the same body and key when nothing changed and opens the builder', async () => {
    const user = userEvent.setup();
    const postAttempts: { body: string; key: string | null }[] = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input, init) => {
        const url = String(input);
        if (init?.method === 'POST' && url.endsWith('/surveys')) {
          postAttempts.push({
            body: String(init.body),
            key: new Headers(init.headers).get('Idempotency-Key'),
          });
          if (postAttempts.length === 1) throw new TypeError('network response lost');
          return json(surveyVisualFixture, 201);
        }
        if (url.includes('/templates?')) return json(surveyTemplateVisualFixture);
        if (url.includes(`/tasks/${OUTCOME_TASK.id}`)) return json(OUTCOME_TASK);
        if (url.includes('/tasks')) return json({ items: [OUTCOME_TASK], page: { has_more: false } });
        return json({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    const onCreated = vi.fn();
    render(
      <QueryClientProvider client={client}>
        <CreateSurveyDialog open onClose={vi.fn()} onCreated={onCreated} />
      </QueryClientProvider>,
    );

    await selectOutcomeTemplateAndTask(user);
    await user.click(screen.getByTestId('survey-create-submit'));
    await waitFor(() => expect(postAttempts).toHaveLength(1));

    await user.click(screen.getByTestId('survey-create-submit'));
    await waitFor(() => expect(postAttempts).toHaveLength(2));

    expect(postAttempts[1]?.body).toBe(postAttempts[0]?.body);
    expect(postAttempts[1]?.key).toBe(postAttempts[0]?.key);
    expect(onCreated).toHaveBeenCalledWith(surveyVisualFixture.id);
  });

  it('T5: mints a new key after closing and reopening the dialog', async () => {
    const user = userEvent.setup();
    const postAttempts: { key: string | null }[] = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input, init) => {
        const url = String(input);
        if (init?.method === 'POST' && url.endsWith('/surveys')) {
          postAttempts.push({ key: new Headers(init.headers).get('Idempotency-Key') });
          if (postAttempts.length === 1) throw new TypeError('network response lost');
          return json(surveyVisualFixture, 201);
        }
        if (url.includes('/templates?')) return json(surveyTemplateVisualFixture);
        if (url.includes(`/tasks/${OUTCOME_TASK.id}`)) return json(OUTCOME_TASK);
        if (url.includes('/tasks')) return json({ items: [OUTCOME_TASK], page: { has_more: false } });
        return json({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    const onClose = vi.fn();
    const { rerender } = render(
      <QueryClientProvider client={client}>
        <CreateSurveyDialog open onClose={onClose} onCreated={vi.fn()} />
      </QueryClientProvider>,
    );

    await selectOutcomeTemplateAndTask(user);
    await user.click(screen.getByTestId('survey-create-submit'));
    await waitFor(() => expect(postAttempts).toHaveLength(1));

    await user.click(screen.getByTestId('survey-create-cancel'));
    rerender(
      <QueryClientProvider client={client}>
        <CreateSurveyDialog open={false} onClose={onClose} onCreated={vi.fn()} />
      </QueryClientProvider>,
    );
    rerender(
      <QueryClientProvider client={client}>
        <CreateSurveyDialog open onClose={onClose} onCreated={vi.fn()} />
      </QueryClientProvider>,
    );

    await selectOutcomeTemplateAndTask(user);
    await user.click(screen.getByTestId('survey-create-submit'));
    await waitFor(() => expect(postAttempts).toHaveLength(2));

    expect(postAttempts[0]?.key).toBeTruthy();
    expect(postAttempts[1]?.key).toBeTruthy();
    expect(postAttempts[1]?.key).not.toBe(postAttempts[0]?.key);
  });

  it('T6 (Create): hides a refused Task from the open option list even when the list read fails and after clearing', async () => {
    const user = userEvent.setup();
    let refuseAndFailList = false;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input) => {
        const url = String(input);
        if (url.includes('/templates?')) return json(surveyTemplateVisualFixture);
        if (url.includes(`/tasks/${OUTCOME_TASK.id}`)) {
          if (refuseAndFailList) return json({ code: 'permission.denied', message: 'Forbidden' }, 403);
          return json(OUTCOME_TASK);
        }
        if (url.includes('/tasks')) {
          if (refuseAndFailList) return json({ code: 'internal_error', message: 'list failed' }, 500);
          return json({ items: [OUTCOME_TASK], page: { has_more: false } });
        }
        return json({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <CreateSurveyDialog open onClose={vi.fn()} onCreated={vi.fn()} />
      </QueryClientProvider>,
    );

    const picker = await selectOutcomeTemplateAndTask(user);

    refuseAndFailList = true;
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await waitFor(() => expect(client.isFetching()).toBe(0));

    await user.click(picker());
    expect(screen.queryByRole('option', { name: new RegExp(OUTCOME_TASK.display_id) })).not.toBeInTheDocument();
    await user.keyboard('{Escape}');

    await user.click(screen.getByRole('button', { name: SURVEY_OUTCOME_LINK_COPY.clearTask }));
    await user.click(picker());
    expect(screen.queryByRole('option', { name: new RegExp(OUTCOME_TASK.display_id) })).not.toBeInTheDocument();
  });

  it('T7 (Create): keeps the newer exact-read title on the trigger when the list has an older title', async () => {
    const user = userEvent.setup();
    const newerTitle = '정확 조회 최신 제목';

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input) => {
        const url = String(input);
        if (url.includes('/templates?')) return json(surveyTemplateVisualFixture);
        if (url.includes(`/tasks/${OUTCOME_TASK.id}`)) {
          return json({ ...OUTCOME_TASK, title: newerTitle });
        }
        if (url.includes('/tasks')) {
          return json({ items: [OUTCOME_TASK], page: { has_more: false } });
        }
        return json({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <CreateSurveyDialog open onClose={vi.fn()} onCreated={vi.fn()} />
      </QueryClientProvider>,
    );

    const picker = await selectOutcomeTemplateAndTask(user);
    expect(picker()).toHaveTextContent(newerTitle);

    await user.click(picker());
    expect(await screen.findByText('검색 결과가 없습니다.', { selector: '[role=status]' })).toBeVisible();
    expect(within(screen.getByRole('listbox')).queryByRole('option')).not.toBeInTheDocument();
    expect(picker()).toHaveTextContent(newerTitle);
  });

  it('T8 (Create): hides the cached Task and blocks Create on offline tab return', async () => {
    const user = userEvent.setup();

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input) => {
        const url = String(input);
        if (url.includes('/templates?')) return json(surveyTemplateVisualFixture);
        if (url.includes(`/tasks/${OUTCOME_TASK.id}`)) return json(OUTCOME_TASK);
        if (url.includes('/tasks')) return json({ items: [OUTCOME_TASK], page: { has_more: false } });
        return json({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <CreateSurveyDialog open onClose={vi.fn()} onCreated={vi.fn()} />
      </QueryClientProvider>,
    );

    const picker = await selectOutcomeTemplateAndTask(user);

    act(() => {
      onlineManager.setOnline(false);
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });

    await waitFor(() => {
      expect(picker()).not.toHaveTextContent(OUTCOME_TASK.display_id);
      expect(screen.getByTestId('survey-create-submit')).toBeDisabled();
    });
  });

  it('T9: pressing Create while offline fails immediately and sends no queued POST on reconnect', async () => {
    const user = userEvent.setup();
    let holdNextExact = false;
    let heldExact = deferred<Response>();
    let postCalls = 0;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input, init) => {
        const url = String(input);
        if (init?.method === 'POST' && url.endsWith('/surveys')) {
          postCalls += 1;
          if (!onlineManager.isOnline()) throw new TypeError('offline');
          return json(surveyVisualFixture, 201);
        }
        if (url.includes('/templates?')) return json(surveyTemplateVisualFixture);
        if (url.includes(`/tasks/${OUTCOME_TASK.id}`)) {
          if (holdNextExact) {
            heldExact = deferred<Response>();
            return heldExact.promise;
          }
          return json(OUTCOME_TASK);
        }
        if (url.includes('/tasks')) return json({ items: [OUTCOME_TASK], page: { has_more: false } });
        return json({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <CreateSurveyDialog open onClose={vi.fn()} onCreated={vi.fn()} />
      </QueryClientProvider>,
    );

    await selectOutcomeTemplateAndTask(user);

    act(() => {
      onlineManager.setOnline(false);
    });

    await user.click(screen.getByTestId('survey-create-submit'));
    await waitFor(() => expect(postCalls).toBe(1));
    expect(await screen.findByText('설문을 만들지 못했습니다. 입력을 확인하고 다시 시도하세요.')).toBeVisible();

    holdNextExact = true;
    act(() => {
      onlineManager.setOnline(true);
    });

    await waitFor(() => expect(screen.getByTestId('survey-create-submit')).toBeDisabled());
    expect(postCalls).toBe(1);

    heldExact.resolve(json({ code: 'permission.denied', message: 'Forbidden' }, 403));
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(postCalls).toBe(1);
  });

  it('T12: after taking back a refused Task in Create, regaining access does not bring it back', async () => {
    const user = userEvent.setup();
    let refused = false;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input) => {
        const url = String(input);
        if (url.includes('/templates?')) return json(surveyTemplateVisualFixture);
        if (url.includes(`/tasks/${OUTCOME_TASK.id}`)) {
          if (refused) return json({ code: 'permission.denied', message: 'Forbidden' }, 403);
          return json(OUTCOME_TASK);
        }
        if (url.includes('/tasks')) {
          return json({ items: refused ? [] : [OUTCOME_TASK], page: { has_more: false } });
        }
        return json({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <CreateSurveyDialog open onClose={vi.fn()} onCreated={vi.fn()} />
      </QueryClientProvider>,
    );

    const picker = await selectOutcomeTemplateAndTask(user);

    refused = true;
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    expect(await screen.findByText(SURVEY_OUTCOME_LINK_COPY.taskRejected)).toBeVisible();

    await user.click(screen.getByRole('button', { name: SURVEY_OUTCOME_LINK_COPY.clearTask }));
    expect(picker()).toHaveFocus();

    refused = false;
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(picker()).not.toHaveTextContent(OUTCOME_TASK.display_id);
  });

  it('keeps the exact title on the Create trigger through an unanswered and empty search', async () => {
    const user = userEvent.setup();
    const emptySearch = deferred<Response>();
    const exactTitle = '정확 조회의 Task 제목';
    const fetchTasks = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://localhost');
      if (url.pathname.endsWith('/templates')) return json(surveyTemplateVisualFixture);
      if (url.pathname.endsWith(`/tasks/${OUTCOME_TASK.id}`)) {
        return json({ ...OUTCOME_TASK, title: exactTitle });
      }
      if (url.pathname.endsWith('/tasks')) {
        if (url.searchParams.get('q') === 'other') return emptySearch.promise;
        return json({ items: [OUTCOME_TASK], page: { has_more: false, total: 1 } });
      }
      return json({ items: [] });
    });
    vi.stubGlobal('fetch', fetchTasks);
    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <CreateSurveyDialog open onClose={vi.fn()} onCreated={vi.fn()} />
      </QueryClientProvider>,
    );

    const picker = await selectOutcomeTemplateAndTask(user);
    expect(picker()).toHaveTextContent(exactTitle);
    await user.click(picker());
    const search = screen.getByPlaceholderText(SURVEY_OUTCOME_LINK_COPY.taskSearchPlaceholder);
    await user.type(search, 'other');
    await waitFor(() => expect(fetchTasks.mock.calls.some(([input]) =>
      new URL(String(input), 'http://localhost').searchParams.get('q') === 'other',
    )).toBe(true));
    expect(screen.getByText('불러오는 중…', { selector: '[role=status]' })).toBeVisible();

    await user.keyboard('{ArrowDown}{Enter}');
    expect(search).toHaveFocus();
    expect(search).toHaveValue('other');
    expect(within(screen.getByRole('listbox')).queryByRole('option')).not.toBeInTheDocument();

    await act(async () => emptySearch.resolve(json({ items: [], page: { has_more: false, total: 0 } })));
    expect(await screen.findByText('검색 결과가 없습니다.', { selector: '[role=status]' })).toBeVisible();
    await user.keyboard('{ArrowDown}{Enter}');
    expect(picker()).toHaveTextContent(exactTitle);
    expect(search).toHaveFocus();
    expect(search).toHaveValue('other');
    expect(within(screen.getByRole('listbox')).queryByRole('option')).not.toBeInTheDocument();
  });

  it('refreshes the selected label through its exact read when a Task search is refused', async () => {
    const user = userEvent.setup();
    const nextExactRead = deferred<Response>();
    const refusal = {
      code: 'permission.denied',
      message: 'Forbidden',
      detail: { reason: 'role_required', minimum_role: 'developer' },
    };
    let exactReads = 0;
    vi.stubGlobal('fetch', vi.fn(async (input) => {
      const url = new URL(String(input), 'http://localhost');
      if (url.pathname.endsWith('/templates')) return json(surveyTemplateVisualFixture);
      if (url.pathname.endsWith(`/tasks/${OUTCOME_TASK.id}`)) {
        exactReads += 1;
        return exactReads === 1 ? json(OUTCOME_TASK) : (await nextExactRead.promise).clone();
      }
      if (url.pathname.endsWith('/tasks')) {
        if (url.searchParams.has('q')) return json(refusal, 403);
        return json({ items: [OUTCOME_TASK], page: { has_more: false, total: 1 } });
      }
      return json({ items: [] });
    }));

    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <CreateSurveyDialog open onClose={vi.fn()} onCreated={vi.fn()} />
      </QueryClientProvider>,
    );
    const picker = await selectOutcomeTemplateAndTask(user);
    await user.click(picker());
    await user.type(screen.getByPlaceholderText(SURVEY_OUTCOME_LINK_COPY.taskSearchPlaceholder), 'other');

    await waitFor(() => expect(exactReads).toBe(2));
    expect(picker()).not.toHaveTextContent(OUTCOME_TASK.title);
    expect(screen.getByText(SURVEY_OUTCOME_LINK_COPY.taskLoadError)).toBeVisible();
    await act(async () => nextExactRead.resolve(json(refusal, 403)));
    expect(await screen.findByText(SURVEY_OUTCOME_LINK_COPY.taskRejected)).toBeVisible();
    expect(picker()).not.toHaveTextContent(OUTCOME_TASK.title);
    expect(screen.queryByRole('option', { name: new RegExp(OUTCOME_TASK.display_id) }))
      .not.toBeInTheDocument();
    expect(exactReads).toBe(2);
  });

  it('asks for a new list page when reopening after clearing an unconfirmed Task', async () => {
    const user = userEvent.setup();
    let refused = false;
    let holdListReads = false;
    const heldListReads: Array<ReturnType<typeof deferred<Response>>> = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input) => {
        const url = String(input);
        if (url.includes('/templates?')) return json(surveyTemplateVisualFixture);
        if (url.includes(`/tasks/${OUTCOME_TASK.id}`)) {
          if (refused) return json({ code: 'permission.denied', message: 'Forbidden' }, 403);
          return json(OUTCOME_TASK);
        }
        if (url.includes('/tasks')) {
          if (holdListReads) {
            const next = deferred<Response>();
            heldListReads.push(next);
            return next.promise;
          }
          return json({ items: [OUTCOME_TASK], page: { has_more: false } });
        }
        return json({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <CreateSurveyDialog open onClose={vi.fn()} onCreated={vi.fn()} />
      </QueryClientProvider>,
    );

    const picker = await selectOutcomeTemplateAndTask(user);

    // Lose access: exact read returns 403 promptly while list re-read is held.
    refused = true;
    holdListReads = true;
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });

    expect(await screen.findByText(SURVEY_OUTCOME_LINK_COPY.taskRejected)).toBeVisible();
    expect(picker()).not.toHaveTextContent(OUTCOME_TASK.display_id);

    // Take the choice back and open the picker before the list answers.
    await user.click(screen.getByRole('button', { name: SURVEY_OUTCOME_LINK_COPY.clearTask }));
    await user.click(picker());

    expect(
      screen.queryByRole('option', { name: new RegExp(OUTCOME_TASK.display_id) }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(OUTCOME_TASK.title)).not.toBeInTheDocument();

    // Only new authorized list evidence can bring the row back.
    holdListReads = false;
    const latestListRead = heldListReads.at(-1);
    expect(latestListRead).toBeDefined();
    latestListRead?.resolve(json({ items: [OUTCOME_TASK], page: { has_more: false } }));

    expect(
      await screen.findByRole('option', { name: new RegExp(OUTCOME_TASK.display_id) }),
    ).toBeVisible();
  });

  it('refusal gate: disables Create without Retry on 403 exact read until the user clears the Task choice', async () => {
    const user = userEvent.setup();
    let refused = false;
    const posts: Record<string, unknown>[] = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input, init) => {
        const url = String(input);
        if (init?.method === 'POST' && url.endsWith('/surveys')) {
          posts.push(JSON.parse(String(init.body)));
          return json(surveyVisualFixture, 201);
        }
        if (url.includes('/templates?')) return json(surveyTemplateVisualFixture);
        if (url.includes(`/tasks/${OUTCOME_TASK.id}`)) {
          if (refused) return json({ code: 'permission.denied', message: 'Forbidden' }, 403);
          return json(OUTCOME_TASK);
        }
        if (url.includes('/tasks')) {
          return json({ items: refused ? [] : [OUTCOME_TASK], page: { has_more: false } });
        }
        return json({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <CreateSurveyDialog open onClose={vi.fn()} onCreated={vi.fn()} />
      </QueryClientProvider>,
    );

    const picker = await selectOutcomeTemplateAndTask(user);
    expect(screen.getByTestId('survey-create-submit')).toBeEnabled();

    refused = true;
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });

    expect(await screen.findByText(SURVEY_OUTCOME_LINK_COPY.taskRejected)).toBeVisible();
    await waitFor(() => expect(client.isFetching()).toBe(0));

    expect(picker()).not.toHaveTextContent(OUTCOME_TASK.display_id);
    expect(screen.getByTestId('survey-create-submit')).toBeDisabled();
    expect(screen.queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument();
    expect(posts).toHaveLength(0);

    await user.click(screen.getByRole('button', { name: SURVEY_OUTCOME_LINK_COPY.clearTask }));
    expect(screen.queryByText(SURVEY_OUTCOME_LINK_COPY.taskRejected)).not.toBeInTheDocument();
    expect(screen.getByTestId('survey-create-submit')).toBeEnabled();

    await user.click(screen.getByTestId('survey-create-submit'));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).not.toHaveProperty('outcome_task_id');
  });

  it('503 gate and retry: disables Create on settled 503, retries in place, and submits with the Task once confirmed', async () => {
    const user = userEvent.setup();
    let mode: 'ok' | 'fail503' | 'hold' = 'ok';
    let heldRead = deferred<Response>();
    const posts: Record<string, unknown>[] = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input, init) => {
        const url = String(input);
        if (init?.method === 'POST' && url.endsWith('/surveys')) {
          posts.push(JSON.parse(String(init.body)));
          return json(surveyVisualFixture, 201);
        }
        if (url.includes('/templates?')) return json(surveyTemplateVisualFixture);
        if (url.includes(`/tasks/${OUTCOME_TASK.id}`)) {
          if (mode === 'fail503') {
            return json({ code: 'service.unavailable', message: 'Unavailable' }, 503);
          }
          if (mode === 'hold') {
            heldRead = deferred<Response>();
            return heldRead.promise;
          }
          return json(OUTCOME_TASK);
        }
        if (url.includes('/tasks')) {
          return json({ items: [OUTCOME_TASK], page: { has_more: false } });
        }
        return json({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    client.setDefaultOptions({
      queries: { ...client.getDefaultOptions().queries, retryDelay: 0 },
    });

    render(
      <QueryClientProvider client={client}>
        <CreateSurveyDialog open onClose={vi.fn()} onCreated={vi.fn()} />
      </QueryClientProvider>,
    );

    const picker = await selectOutcomeTemplateAndTask(user);
    expect(screen.getByTestId('survey-create-submit')).toBeEnabled();

    mode = 'fail503';
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });

    expect(await screen.findByText(SURVEY_OUTCOME_LINK_COPY.taskLoadError)).toBeVisible();
    await waitFor(() => expect(client.isFetching()).toBe(0));

    expect(picker()).not.toHaveTextContent(OUTCOME_TASK.display_id);
    expect(screen.getByTestId('survey-create-submit')).toBeDisabled();
    const retryBtn = screen.getByRole('button', { name: '다시 시도' });
    expect(retryBtn).toBeVisible();
    expect(retryBtn).not.toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('button', { name: SURVEY_OUTCOME_LINK_COPY.clearTask })).toBeVisible();
    expect(posts).toHaveLength(0);

    // Retry in place: button stays mounted with busy/disabled state while reading.
    mode = 'hold';
    await user.click(retryBtn);
    await waitFor(() => {
      expect(screen.getByRole('button', { name: '다시 시도' })).toHaveAttribute('aria-busy', 'true');
      expect(screen.getByRole('button', { name: '다시 시도' })).toHaveAttribute('aria-disabled', 'true');
      expect(screen.getByTestId('survey-create-submit')).toBeDisabled();
    });

    // Resolve retry with 200: Task is confirmed again, Retry disappears, Create sends the Task.
    mode = 'ok';
    heldRead.resolve(json(OUTCOME_TASK));
    await waitFor(() => expect(client.isFetching()).toBe(0));

    expect(screen.queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument();
    expect(picker()).toHaveTextContent(OUTCOME_TASK.display_id);
    expect(screen.getByTestId('survey-create-submit')).toBeEnabled();

    await user.click(screen.getByTestId('survey-create-submit'));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toMatchObject({ outcome_task_id: OUTCOME_TASK.id });
  });

  it('C1: drops a 422 submit Task rejection once a newer Task read starts, shows pending then 503, and clears on successful retry', async () => {
    const user = userEvent.setup();
    let taskMode: 'ok' | 'hold' | 'fail503' = 'ok';
    let heldRead = deferred<Response>();

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input, init) => {
        const url = String(input);
        if (init?.method === 'POST' && url.endsWith('/surveys')) {
          return json(
            {
              code: 'validation.failed',
              message: 'Selected Task is not available',
              detail: { fields: [{ path: ['outcome_task_id'], code: 'invalid' }] },
            },
            422,
          );
        }
        if (url.includes('/templates?')) return json(surveyTemplateVisualFixture);
        if (url.includes(`/tasks/${OUTCOME_TASK.id}`)) {
          if (taskMode === 'hold') {
            heldRead = deferred<Response>();
            return heldRead.promise;
          }
          if (taskMode === 'fail503') {
            return json({ code: 'service.unavailable', message: 'Unavailable' }, 503);
          }
          return json(OUTCOME_TASK);
        }
        if (url.includes('/tasks')) {
          return json({ items: [OUTCOME_TASK], page: { has_more: false } });
        }
        return json({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    client.setDefaultOptions({
      queries: { ...client.getDefaultOptions().queries, retryDelay: 0 },
    });

    render(
      <QueryClientProvider client={client}>
        <CreateSurveyDialog open onClose={vi.fn()} onCreated={vi.fn()} />
      </QueryClientProvider>,
    );

    const picker = await selectOutcomeTemplateAndTask(user);
    expect(screen.getByTestId('survey-create-submit')).toBeEnabled();

    // 1. POST fails with 422 on outcome_task_id: shows field error, not generic create failure.
    await user.click(screen.getByTestId('survey-create-submit'));
    expect(await screen.findByText(SURVEY_OUTCOME_LINK_COPY.taskRejected)).toBeVisible();
    expect(screen.queryByText(SURVEY_START_COPY.createFailed)).not.toBeInTheDocument();

    // 2. Newer exact GET starts and is held: older 422 rejection is dropped, pending notice describes disabled Create.
    taskMode = 'hold';
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });

    await waitFor(() => {
      expect(screen.getByText(SURVEY_OUTCOME_LINK_COPY.taskLoading)).toBeVisible();
    });
    expect(screen.queryByText(SURVEY_OUTCOME_LINK_COPY.taskRejected)).not.toBeInTheDocument();
    expect(screen.queryByText(SURVEY_START_COPY.createFailed)).not.toBeInTheDocument();
    expect(screen.getByTestId('survey-create-submit')).toBeDisabled();
    expect(screen.getByTestId('survey-create-submit')).toHaveAttribute(
      'aria-describedby',
      'survey-outcome-task-status',
    );

    // 3. Both attempts fail with 503: shows transient load error (not old 422) and Retry.
    taskMode = 'fail503';
    heldRead.resolve(json({ code: 'service.unavailable', message: 'Unavailable' }, 503));
    expect(await screen.findByText(SURVEY_OUTCOME_LINK_COPY.taskLoadError)).toBeVisible();
    await waitFor(() => expect(client.isFetching()).toBe(0));

    expect(screen.queryByText(SURVEY_OUTCOME_LINK_COPY.taskRejected)).not.toBeInTheDocument();
    expect(screen.queryByText(SURVEY_START_COPY.createFailed)).not.toBeInTheDocument();
    expect(screen.getByTestId('survey-create-submit')).toBeDisabled();
    expect(screen.getByTestId('survey-create-submit')).toHaveAttribute(
      'aria-describedby',
      'survey-outcome-task-error',
    );

    // 4. Successful retry confirms the Task with no lingering rejection.
    taskMode = 'ok';
    await user.click(screen.getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(client.isFetching()).toBe(0));

    expect(screen.queryByText(SURVEY_OUTCOME_LINK_COPY.taskRejected)).not.toBeInTheDocument();
    expect(screen.queryByText(SURVEY_OUTCOME_LINK_COPY.taskLoadError)).not.toBeInTheDocument();
    expect(screen.queryByText(SURVEY_OUTCOME_LINK_COPY.taskLoading)).not.toBeInTheDocument();
    expect(screen.queryByText(SURVEY_START_COPY.createFailed)).not.toBeInTheDocument();
    expect(picker()).toHaveTextContent(OUTCOME_TASK.display_id);
    expect(screen.getByTestId('survey-create-submit')).toBeEnabled();
  });

  it('C2: cold first-read 503 retry stays mounted with focus while running and hands focus to the Task field on success', async () => {
    const user = userEvent.setup();
    let taskMode: 'fail503' | 'hold' | 'ok' = 'fail503';
    let heldRead = deferred<Response>();

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input) => {
        const url = String(input);
        if (url.includes('/templates?')) return json(surveyTemplateVisualFixture);
        if (url.includes(`/tasks/${OUTCOME_TASK.id}`)) {
          if (taskMode === 'fail503') {
            return json({ code: 'service.unavailable', message: 'Unavailable' }, 503);
          }
          if (taskMode === 'hold') {
            heldRead = deferred<Response>();
            return heldRead.promise;
          }
          return json(OUTCOME_TASK);
        }
        if (url.includes('/tasks')) {
          return json({ items: [OUTCOME_TASK], page: { has_more: false } });
        }
        return json({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    client.setDefaultOptions({
      queries: { ...client.getDefaultOptions().queries, retryDelay: 0 },
    });

    render(
      <QueryClientProvider client={client}>
        <CreateSurveyDialog open onClose={vi.fn()} onCreated={vi.fn()} />
      </QueryClientProvider>,
    );

    await choose(user, '시작 방법', '기본 템플릿');
    await choose(user, '시스템', 'Revenue Analytics');
    const outcome = surveyTemplateVisualFixture.items.find((item) => item.type === 'outcome');
    await user.click(
      await screen.findByRole('radio', { name: new RegExp(outcome?.title.slice(0, 7) ?? '') }),
    );
    await choose(user, '응답 익명 보호', '보호함');

    // Pick a listed Task whose first exact read fails twice with 503 (no cached detail).
    const picker = () =>
      screen.getByRole('combobox', { name: SURVEY_OUTCOME_LINK_COPY.taskPickerLabel });
    await user.click(picker());
    await user.click(await screen.findByRole('option', { name: new RegExp(OUTCOME_TASK.display_id) }));

    expect(await screen.findByText(SURVEY_OUTCOME_LINK_COPY.taskLoadError)).toBeVisible();
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(screen.getByTestId('survey-create-submit')).toBeDisabled();

    // Focus and activate Retry while the cold retry is held: button stays mounted, busy, and focused.
    taskMode = 'hold';
    const retryBtn = screen.getByRole('button', { name: '다시 시도' });
    retryBtn.focus();
    expect(document.activeElement).toBe(retryBtn);
    await user.keyboard('{Enter}');

    await waitFor(() => {
      expect(screen.getByRole('button', { name: '다시 시도' })).toHaveAttribute('aria-busy', 'true');
    });
    expect(screen.getByRole('button', { name: '다시 시도' })).toBe(retryBtn);
    expect(retryBtn).toHaveAttribute('aria-disabled', 'true');
    expect(document.activeElement).toBe(retryBtn);
    expect(screen.getByTestId('survey-create-submit')).toBeDisabled();
    expect(screen.getByTestId('survey-create-submit')).toHaveAttribute(
      'aria-describedby',
      'survey-outcome-task-status',
    );

    // Resolve retry with 200: Retry leaves and focus goes to the Task field, not the dialog frame.
    taskMode = 'ok';
    heldRead.resolve(json(OUTCOME_TASK));
    await waitFor(() => expect(client.isFetching()).toBe(0));

    expect(screen.queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument();
    expect(document.activeElement).toBe(picker());
    expect(document.activeElement).not.toBe(screen.getByRole('dialog'));
    expect(picker()).toHaveTextContent(OUTCOME_TASK.display_id);
    expect(screen.getByTestId('survey-create-submit')).toBeEnabled();
  });
});

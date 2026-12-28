import { focusManager, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { fetchCapabilityScope } from '../../../../../lib/api';
import { SURVEY_OUTCOME_LINK_COPY } from '../../../../../lib/copy/survey-builder';
import { createFeatureQueryClient } from '../../../../../lib/query/query-client';
import { linkedTask } from '../../../../../test/fixtures/finding-detail';
import {
  surveyTemplateVisualFixture,
  surveyVisualFixture,
} from '../../../../../test/fixtures/surveys';
import { CreateSurveyDialog } from '../../../../../test/surveys-host/screen';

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
    expect(screen.getByTestId('survey-create-submit')).toBeEnabled();
    expect(picker()).not.toHaveTextContent(OUTCOME_TASK.display_id);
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

    await user.click(screen.getByTestId('survey-create-submit'));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).not.toHaveProperty('outcome_task_id');
  });

  it('replays the exact same body and idempotency key on retry after an unknown Create result even if the Task is then refused', async () => {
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

    // Before retry, the Task read is refused so the Task drops out on screen.
    taskRefused = true;
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(picker()).not.toHaveTextContent(OUTCOME_TASK.display_id);

    // Unchanged retry must send the exact same body and Idempotency-Key so the server judges.
    await user.click(screen.getByTestId('survey-create-submit'));
    await waitFor(() => expect(postAttempts).toHaveLength(2));
    expect(postAttempts[1]?.body).toBe(postAttempts[0]?.body);
    expect(postAttempts[1]?.key).toBe(postAttempts[0]?.key);
    expect(postAttempts[1]?.key).toBeTruthy();
    expect(onCreated).toHaveBeenCalledWith(surveyVisualFixture.id);
  });
});

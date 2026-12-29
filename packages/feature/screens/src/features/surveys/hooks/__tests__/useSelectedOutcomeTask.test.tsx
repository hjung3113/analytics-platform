import { focusManager, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SURVEY_OUTCOME_LINK_COPY } from '../../../../lib/copy/survey-builder';
import { createFeatureQueryClient } from '../../../../lib/query/query-client';
import { linkedTask } from '../../../../test/fixtures/finding-detail';
import { surveyVisualFixture } from '../../../../test/fixtures/surveys';
import { SurveySettings } from '../../components/builder/SurveySettings';
import { useSelectedOutcomeTask } from '../useSelectedOutcomeTask';

const SYSTEM_ID = surveyVisualFixture.primary_managed_system_id;
const OUTCOME_TASK = {
  ...linkedTask,
  title: '성과 확인용 첫 번째 Task',
  primary_managed_system_id: SYSTEM_ID,
};
const OUTCOME_SURVEY = {
  ...surveyVisualFixture,
  type: 'outcome' as const,
  status: 'draft' as const,
};
const OTHER_SYSTEM_ID = 'ms-other-system-b';
const OTHER_OUTCOME_TASK = {
  ...linkedTask,
  id: 'task-other-system-b',
  display_id: 'TSK-202',
  title: 'Other Managed System outcome task',
  primary_managed_system_id: OTHER_SYSTEM_ID,
};
const OTHER_OUTCOME_SURVEY = {
  ...OUTCOME_SURVEY,
  id: 'survey-other-system-b',
  primary_managed_system_id: OTHER_SYSTEM_ID,
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function ExactTaskProbe({
  taskId,
  enabled = true,
  systemId = SYSTEM_ID,
}: {
  taskId: string | null;
  enabled?: boolean;
  systemId?: string;
}) {
  const { errorMessage, retryFailure } = useSelectedOutcomeTask(taskId, {
    enabled,
    systemId,
  });
  return (
    <>
      {errorMessage ? <p role="alert">{errorMessage}</p> : null}
      {retryFailure ? (
        <button
          type="button"
          aria-busy={retryFailure.retrying || undefined}
          onClick={retryFailure.onRetry}
        >
          다시 시도
        </button>
      ) : null}
    </>
  );
}

afterEach(() => {
  focusManager.setFocused(undefined);
  vi.unstubAllGlobals();
});

describe('Outcome Task picker reads', () => {
  it('asks again when returning to an earlier search and only offers its new answer', async () => {
    const user = userEvent.setup();
    const returnedPage = deferred<Response>();
    const emptyPage = { items: [], page: { has_more: false, total: 0 } };
    let defaultReads = 0;
    const fetchTaskPage = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://localhost');
      if (url.pathname.endsWith('/tasks') && url.searchParams.get('managed_system_id') === SYSTEM_ID) {
        if (url.searchParams.has('q')) return json(emptyPage);
        defaultReads += 1;
        return defaultReads === 1
          ? json({ items: [OUTCOME_TASK], page: { has_more: false, total: 1 } })
          : returnedPage.promise;
      }
      return json(emptyPage);
    });
    vi.stubGlobal('fetch', fetchTaskPage);
    const client = createFeatureQueryClient();
    const onOutcomeTaskChange = vi.fn();
    render(
      <QueryClientProvider client={client}>
        <SurveySettings
          survey={OUTCOME_SURVEY}
          editable
          outcomeTaskId={null}
          outcomeTask={null}
          hasOutcomeTask={false}
          outcomeTaskLoading={false}
          outcomeTaskLoadError={false}
          onOutcomeTaskChange={onOutcomeTaskChange}
          onOutcomeTaskClear={vi.fn()}
        />
      </QueryClientProvider>,
    );

    await user.click(screen.getByRole('combobox'));
    const listbox = within(screen.getByRole('listbox'));
    expect(await listbox.findByRole('option', { name: new RegExp(OUTCOME_TASK.display_id) }))
      .toBeVisible();
    const search = screen.getByPlaceholderText(SURVEY_OUTCOME_LINK_COPY.taskSearchPlaceholder);
    await user.type(search, 'other');
    expect(await screen.findByText('검색 결과가 없습니다.', { selector: '[role=status]' }))
      .toBeVisible();

    await user.clear(search);
    await waitFor(() => expect(defaultReads).toBe(2));
    expect(listbox.queryByRole('option')).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('불러오는 중…');
    await user.keyboard('{ArrowDown}{Enter}');
    expect(onOutcomeTaskChange).not.toHaveBeenCalled();

    await act(async () => returnedPage.resolve(json(emptyPage)));
    expect(await screen.findByText('검색 결과가 없습니다.', { selector: '[role=status]' }))
      .toBeVisible();
    expect(listbox.queryByRole('option')).not.toBeInTheDocument();
  });

  it('keeps the stored Survey title for the Task visible beside a failed candidate search in Builder', async () => {
    const user = userEvent.setup();
    const exactTitle = '정확 조회의 Task 제목';
    const taskRequests = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://localhost');
      if (url.pathname.endsWith(`/tasks/${OUTCOME_TASK.id}`)) {
        return json({ ...OUTCOME_TASK, title: exactTitle });
      }
      if (url.searchParams.has('q')) {
        return json({ code: 'service.unavailable', message: 'Unavailable' }, 503);
      }
      return json({ items: [OUTCOME_TASK], page: { has_more: false, total: 1 } });
    });
    vi.stubGlobal('fetch', taskRequests);
    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <SurveySettings
          survey={OUTCOME_SURVEY}
          editable
          outcomeTaskId={OUTCOME_TASK.id}
          outcomeTask={OUTCOME_TASK}
          hasOutcomeTask
          outcomeTaskLoading={false}
          outcomeTaskLoadError={false}
          onOutcomeTaskChange={vi.fn()}
          onOutcomeTaskClear={vi.fn()}
        />
      </QueryClientProvider>,
    );

    const picker = screen.getByRole('combobox');
    await waitFor(() => expect(client.getQueryState(['task', OUTCOME_TASK.id])?.status).toBe('success'));
    expect(picker).toHaveTextContent(OUTCOME_TASK.title);
    await user.click(picker);
    await user.type(screen.getByPlaceholderText(SURVEY_OUTCOME_LINK_COPY.taskSearchPlaceholder), 'other');

    expect(await screen.findByRole('alert')).toHaveTextContent(SURVEY_OUTCOME_LINK_COPY.taskLoadError);
    expect(picker).toHaveTextContent(OUTCOME_TASK.title);
    expect(within(screen.getByRole('listbox')).queryByRole('option')).not.toBeInTheDocument();
    expect(taskRequests.mock.calls.filter(([input]) => String(input).endsWith(`/tasks/${OUTCOME_TASK.id}`)))
      .toHaveLength(1);
  });

  it('does not replay an earlier picker answer after a 403 exact read and an observer remount (C27)', async () => {
    const user = userEvent.setup();
    const heldList = deferred<Response>();
    const page = { items: [OUTCOME_TASK], page: { has_more: false } };
    let refused = false;
    let heldListReads = 0;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://localhost');
      if (url.pathname.endsWith(`/tasks/${OUTCOME_TASK.id}`)) {
        return refused
          ? json({ code: 'permission.denied', message: 'Forbidden' }, 403)
          : json(OUTCOME_TASK);
      }
      if (!refused) return json(page);
      heldListReads += 1;
      return heldListReads === 1 ? heldList.promise : json(page);
    }));
    const client = createFeatureQueryClient();
    const settings = (
      <SurveySettings
        survey={OUTCOME_SURVEY}
        editable
        outcomeTaskId={null}
        outcomeTask={null}
        hasOutcomeTask={false}
        onOutcomeTaskChange={vi.fn()}
        onOutcomeTaskClear={vi.fn()}
      />
    );
    const { rerender } = render(
      <QueryClientProvider client={client}>
        <ExactTaskProbe taskId={OUTCOME_TASK.id} />
        {settings}
      </QueryClientProvider>,
    );
    const candidate = { name: new RegExp(OUTCOME_TASK.display_id) };
    await user.click(screen.getByRole('combobox'));
    expect(await screen.findByRole('option', candidate)).toBeVisible();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(client.isFetching()).toBe(0));

    refused = true;
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    expect(await screen.findByText(SURVEY_OUTCOME_LINK_COPY.taskRejected)).toBeVisible();
    await user.click(screen.getByRole('combobox'));
    await waitFor(() => expect(heldListReads).toBe(1));
    expect(screen.queryByRole('option', candidate)).not.toBeInTheDocument();

    rerender(<QueryClientProvider client={client}>{null}</QueryClientProvider>);
    await act(async () => heldList.resolve(json(page)));
    rerender(<QueryClientProvider client={client}>{settings}</QueryClientProvider>);
    await user.click(screen.getByRole('combobox'));
    expect(await screen.findByRole('option', candidate)).toBeVisible();
    expect(heldListReads).toBe(2);
  });

  it('withholds stale options during a 500 in another Managed System and recovers on a fresh read (C29)', async () => {
    const user = userEvent.setup();
    const onOutcomeTaskChange = vi.fn();
    let refusedSystemA = false;
    let failListSystemB = false;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://localhost');
      if (url.pathname.endsWith(`/tasks/${OUTCOME_TASK.id}`)) {
        return refusedSystemA
          ? json({ code: 'permission.denied', message: 'Forbidden' }, 403)
          : json(OUTCOME_TASK);
      }
      if (url.searchParams.get('managed_system_id') === OTHER_SYSTEM_ID) {
        return failListSystemB
          ? json({ code: 'internal.error', message: 'Temporary error' }, 500)
          : json({ items: [OTHER_OUTCOME_TASK], page: { has_more: false } });
      }
      return json({ items: [OUTCOME_TASK], page: { has_more: false } });
    }));
    const client = createFeatureQueryClient();
    const settings = (
      <SurveySettings
        survey={OTHER_OUTCOME_SURVEY}
        editable
        outcomeTaskId={null}
        outcomeTask={null}
        hasOutcomeTask={false}
        onOutcomeTaskChange={onOutcomeTaskChange}
        onOutcomeTaskClear={vi.fn()}
      />
    );
    const { rerender } = render(<QueryClientProvider client={client}>{settings}</QueryClientProvider>);
    const candidate = { name: new RegExp(OTHER_OUTCOME_TASK.display_id) };
    await user.click(screen.getByRole('combobox'));
    expect(await screen.findByRole('option', candidate)).toBeVisible();

    rerender(
      <QueryClientProvider client={client}>
        <ExactTaskProbe taskId={OUTCOME_TASK.id} />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(client.isFetching()).toBe(0));
    refusedSystemA = true;
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    expect(await screen.findByText(SURVEY_OUTCOME_LINK_COPY.taskRejected)).toBeVisible();

    failListSystemB = true;
    rerender(<QueryClientProvider client={client}>{settings}</QueryClientProvider>);
    const picker = screen.getByRole('combobox');
    await user.click(picker);
    expect(await screen.findByRole('alert')).toHaveTextContent(SURVEY_OUTCOME_LINK_COPY.taskLoadError);
    expect(screen.queryByRole('option', candidate)).not.toBeInTheDocument();

    failListSystemB = false;
    await user.keyboard('{Escape}');
    await user.click(picker);
    const option = await screen.findByRole('option', candidate);
    expect(option).toBeVisible();
    await user.click(option);
    expect(onOutcomeTaskChange).toHaveBeenCalledWith(OTHER_OUTCOME_TASK.id);
  });

  it('keeps retryFailure retrying through a cold 503 refetch and resets it when disabled (dialog closed)', async () => {
    const user = userEvent.setup();
    let mode: 'fail503' | 'hold' = 'fail503';
    let heldRead = deferred<Response>();

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input) => {
        const url = String(input);
        if (url.includes(`/tasks/${OUTCOME_TASK.id}`)) {
          if (mode === 'fail503') {
            return json({ code: 'service.unavailable', message: 'Unavailable' }, 503);
          }
          heldRead = deferred<Response>();
          return heldRead.promise;
        }
        return json({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    client.setDefaultOptions({
      queries: { ...client.getDefaultOptions().queries, retryDelay: 0 },
    });

    const { rerender } = render(
      <QueryClientProvider client={client}>
        <ExactTaskProbe taskId={OUTCOME_TASK.id} enabled />
      </QueryClientProvider>,
    );

    expect(await screen.findByText(SURVEY_OUTCOME_LINK_COPY.taskLoadError)).toBeVisible();
    await waitFor(() => expect(client.isFetching()).toBe(0));

    mode = 'hold';
    await user.click(screen.getByRole('button', { name: '다시 시도' }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: '다시 시도' })).toHaveAttribute('aria-busy', 'true');
    });

    // Closing the dialog (`enabled: false`) clears the retrying state for the next opening.
    rerender(
      <QueryClientProvider client={client}>
        <ExactTaskProbe taskId={OUTCOME_TASK.id} enabled={false} />
      </QueryClientProvider>,
    );
    expect(screen.queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument();

    rerender(
      <QueryClientProvider client={client}>
        <ExactTaskProbe taskId={OUTCOME_TASK.id} enabled />
      </QueryClientProvider>,
    );
    expect(screen.queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument();

    heldRead.resolve(json(OUTCOME_TASK));
  });
});

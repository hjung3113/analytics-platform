import { focusManager, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SURVEY_OUTCOME_LINK_COPY } from '../../../../lib/copy/survey-builder';
import { createFeatureQueryClient } from '../../../../lib/query/query-client';
import { linkedTask } from '../../../../test/fixtures/finding-detail';
import { surveyVisualFixture } from '../../../../test/fixtures/surveys';
import { SurveySettings } from '../../components/builder/SurveySettings';
import {
  SURVEY_OUTCOME_PICKER_QUERY_KEY,
  useOutcomeTaskPickerList,
  useSelectedOutcomeTask,
} from '../useSelectedOutcomeTask';

const SYSTEM_ID = surveyVisualFixture.primary_managed_system_id;
const OTHER_SYSTEM_ID = 'ms-other-system-b';
const OUTCOME_TASK = {
  ...linkedTask,
  primary_managed_system_id: SYSTEM_ID,
};
const OTHER_OUTCOME_TASK = {
  ...linkedTask,
  id: 'task-other-system-b',
  display_id: 'TSK-202',
  title: 'Other Managed System outcome task',
  primary_managed_system_id: OTHER_SYSTEM_ID,
};
const OUTCOME_SURVEY = {
  ...surveyVisualFixture,
  type: 'outcome' as const,
  status: 'draft' as const,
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

function PickerPage({ search }: { search: string }) {
  const list = useOutcomeTaskPickerList({ systemId: SYSTEM_ID, search, enabled: true });
  if (list.isError) return <p role="alert">읽기 실패</p>;
  return list.listUnavailable ? null : <p>{list.items?.[0]?.title}</p>;
}

it.each([
  ['role_required', true],
  ['scope_required', false],
] as const)('C32: %s withdraws the affected search pages before any can reload', async (reason, withdrawOtherScope) => {
  const client = createFeatureQueryClient();
  const reload = deferred<Response>();
  const heldPage = deferred<Response>();
  let heldSignal: AbortSignal | null | undefined;
  const otherScope = [...SURVEY_OUTCOME_PICKER_QUERY_KEY, OTHER_SYSTEM_ID, ''] as const;
  const otherPage = { items: [OTHER_OUTCOME_TASK], page: { has_more: false } };
  client.setQueryData(otherScope, otherPage);
  let revoked = false;
  const fetchList = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).includes('q=held')) {
      heldSignal = init?.signal;
      return heldPage.promise;
    }
    if (String(input).includes('q=denied')) {
      revoked = true;
      return json({
        code: withdrawOtherScope ? 'permission.denied' : 'permission.scope_required',
        message: 'Forbidden',
        detail: { reason },
      }, 403);
    }
    return revoked ? reload.promise : json({ items: [OUTCOME_TASK], page: { has_more: false } });
  });
  vi.stubGlobal('fetch', fetchList);
  const page = (search: string) => (
    <QueryClientProvider client={client}>
      <PickerPage search={search} />
      <PickerPage search="held" />
    </QueryClientProvider>
  );
  const { rerender } = render(page(''));
  expect(await screen.findByText(OUTCOME_TASK.title)).toBeVisible();
  await waitFor(() => expect(heldSignal?.aborted).toBe(false));
  rerender(page('denied'));
  expect(await screen.findAllByRole('alert')).not.toHaveLength(0);
  expect(client.getQueryData(otherScope)).toEqual(withdrawOtherScope ? undefined : otherPage);
  rerender(page(''));
  await waitFor(() => expect(fetchList).toHaveBeenCalledTimes(4));
  expect(screen.queryByText(OUTCOME_TASK.title)).toBeNull();
  expect(heldSignal?.aborted).toBe(true);
  await act(async () => {
    reload.resolve(json({ items: [], page: { has_more: false } }));
    heldPage.resolve(json({ items: [OUTCOME_TASK], page: { has_more: false } }));
  });
  expect(screen.queryByText(OUTCOME_TASK.title)).toBeNull();
});

it('C32: Builder shows a failed list beside its confirmed selection', async () => {
  const client = createFeatureQueryClient();
  vi.stubGlobal('fetch', vi.fn(() => json({ code: 'internal.unexpected', message: 'Unavailable' }, 503)));
  render(
    <QueryClientProvider client={client}>
      <SurveySettings
        survey={OUTCOME_SURVEY}
        editable
        outcomeTaskId={OUTCOME_TASK.id}
        outcomeTask={OUTCOME_TASK}
        hasOutcomeTask
        onOutcomeTaskChange={vi.fn()}
        onOutcomeTaskClear={vi.fn()}
      />
    </QueryClientProvider>,
  );
  const picker = screen.getByRole('combobox');
  await userEvent.setup().click(picker);
  expect(await screen.findByRole('alert')).toHaveTextContent(SURVEY_OUTCOME_LINK_COPY.taskLoadError);
  expect(picker).toHaveTextContent(OUTCOME_TASK.display_id);
});

describe('useSelectedOutcomeTask picker list retirement (C27)', () => {
  it('retires the Builder SurveySettings picker page and unobserved search pages on 403 exact read without reverting on observer unmount', async () => {
    const user = userEvent.setup();
    let refused = false;
    let holdListReads = false;
    const heldListReads: Array<ReturnType<typeof deferred<Response>>> = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input) => {
        const url = String(input);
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
    const cachedSearchKey = [...SURVEY_OUTCOME_PICKER_QUERY_KEY, SYSTEM_ID, 'cached-search'] as const;
    client.setQueryData(cachedSearchKey, { items: [OUTCOME_TASK], page: { has_more: false } });

    const { rerender } = render(
      <QueryClientProvider client={client}>
        <ExactTaskProbe taskId={OUTCOME_TASK.id} />
        <SurveySettings
          survey={OUTCOME_SURVEY}
          editable
          outcomeTaskId={null}
          outcomeTask={null}
          hasOutcomeTask={false}
          outcomeTaskLoading={false}
          outcomeTaskLoadError={false}
          onOutcomeTaskChange={vi.fn()}
          onOutcomeTaskClear={vi.fn()}
        />
      </QueryClientProvider>,
    );

    // Wait for initial list and exact reads to succeed.
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(
      client.getQueryData([...SURVEY_OUTCOME_PICKER_QUERY_KEY, SYSTEM_ID, '']),
    ).toEqual({ items: [OUTCOME_TASK], page: { has_more: false } });

    // Lose access: exact read returns 403 promptly while list re-read is held.
    refused = true;
    holdListReads = true;
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });

    expect(await screen.findByText(SURVEY_OUTCOME_LINK_COPY.taskRejected)).toBeVisible();

    // Unobserved cached search page is removed from cache.
    expect(client.getQueryCache().find({ queryKey: cachedSearchKey, exact: true })).toBeUndefined();

    // Opening Builder's SurveySettings picker while list re-read is held must not show the cached row.
    const picker = screen.getByRole('combobox');
    await user.click(picker);
    expect(
      screen.queryByRole('option', { name: new RegExp(OUTCOME_TASK.display_id) }),
    ).not.toBeInTheDocument();

    // Unmounting the picker observer while the post-refusal list read is still held must not revert cached data (FSC-08).
    rerender(
      <QueryClientProvider client={client}>
        <ExactTaskProbe taskId={null} />
      </QueryClientProvider>,
    );
    expect(
      client.getQueryData([...SURVEY_OUTCOME_PICKER_QUERY_KEY, SYSTEM_ID, '']),
    ).toBeUndefined();

    // Remounting and supplying new authorized list evidence allows the row to return.
    holdListReads = false;
    rerender(
      <QueryClientProvider client={client}>
        <ExactTaskProbe taskId={null} />
        <SurveySettings
          survey={OUTCOME_SURVEY}
          editable
          outcomeTaskId={null}
          outcomeTask={null}
          hasOutcomeTask={false}
          outcomeTaskLoading={false}
          outcomeTaskLoadError={false}
          onOutcomeTaskChange={vi.fn()}
          onOutcomeTaskClear={vi.fn()}
        />
      </QueryClientProvider>,
    );

    const remountedPicker = screen.getByRole('combobox');
    await user.click(remountedPicker);
    expect(
      await screen.findByRole('option', { name: new RegExp(OUTCOME_TASK.display_id) }),
    ).toBeVisible();
  });

  it('retires only the selected Managed System picker pages on 403 exact read and withholds stale options during a 500 list failure before recovering (C29)', async () => {
    const user = userEvent.setup();
    let refusedSystemA = false;
    let failListSystemB = false;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input) => {
        const url = String(input);
        if (url.includes(`/tasks/${OUTCOME_TASK.id}`)) {
          if (refusedSystemA) return json({ code: 'permission.denied', message: 'Forbidden' }, 403);
          return json(OUTCOME_TASK);
        }
        if (url.includes('/tasks')) {
          const parsed = new URL(url, 'http://localhost');
          const managedSystemId = parsed.searchParams.get('managed_system_id');
          if (managedSystemId === OTHER_SYSTEM_ID) {
            if (failListSystemB) {
              return json({ code: 'internal.error', message: 'Temporary error' }, 500);
            }
            return json({ items: [OTHER_OUTCOME_TASK], page: { has_more: false } });
          }
          if (managedSystemId === SYSTEM_ID) {
            return json({ items: [OUTCOME_TASK], page: { has_more: false } });
          }
        }
        return json({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    const systemASearchKey = [...SURVEY_OUTCOME_PICKER_QUERY_KEY, SYSTEM_ID, 'search-a'] as const;
    const systemBDefaultKey = [...SURVEY_OUTCOME_PICKER_QUERY_KEY, OTHER_SYSTEM_ID, ''] as const;
    const systemBSearchKey = [...SURVEY_OUTCOME_PICKER_QUERY_KEY, OTHER_SYSTEM_ID, 'search-b'] as const;
    client.setQueryData(systemASearchKey, { items: [OUTCOME_TASK], page: { has_more: false } });
    client.setQueryData(systemBSearchKey, { items: [OTHER_OUTCOME_TASK], page: { has_more: false } });

    // 1. Warm Builder SurveySettings in Managed System B, then leave Builder in the same session.
    const { rerender } = render(
      <QueryClientProvider client={client}>
        <SurveySettings
          survey={OTHER_OUTCOME_SURVEY}
          editable
          outcomeTaskId={null}
          outcomeTask={null}
          hasOutcomeTask={false}
          outcomeTaskLoading={false}
          outcomeTaskLoadError={false}
          onOutcomeTaskChange={vi.fn()}
          onOutcomeTaskClear={vi.fn()}
        />
      </QueryClientProvider>,
    );

    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(client.getQueryData(systemBDefaultKey)).toEqual({
      items: [OTHER_OUTCOME_TASK],
      page: { has_more: false },
    });

    // 2. Open exact Task read for Managed System A, then lose access to A while keeping B.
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

    // System A's search page is retired; System B's default and search pages stay cached.
    expect(client.getQueryCache().find({ queryKey: systemASearchKey, exact: true })).toBeUndefined();
    expect(client.getQueryData(systemBDefaultKey)).toEqual({
      items: [OTHER_OUTCOME_TASK],
      page: { has_more: false },
    });
    expect(client.getQueryData(systemBSearchKey)).toEqual({
      items: [OTHER_OUTCOME_TASK],
      page: { has_more: false },
    });

    // 3. Reopen Builder in Managed System B while B's Task list has a temporary 500 (C29):
    // stale cached rows are withheld while the list read is in error, then become selectable on recovery.
    failListSystemB = true;
    const onOutcomeTaskChange = vi.fn();
    rerender(
      <QueryClientProvider client={client}>
        <SurveySettings
          survey={OTHER_OUTCOME_SURVEY}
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

    await waitFor(() => expect(client.isFetching()).toBe(0));

    const picker = screen.getByRole('combobox');
    await user.click(picker);
    expect(
      screen.queryByRole('option', {
        name: new RegExp(OTHER_OUTCOME_TASK.display_id),
      }),
    ).toBeNull();
    expect(screen.getByText(SURVEY_OUTCOME_LINK_COPY.taskLoadError)).toBeVisible();

    // Once B's list read succeeds, the candidate is selectable again.
    failListSystemB = false;
    await act(async () => {
      await client.refetchQueries({ queryKey: systemBDefaultKey, exact: true });
    });
    const option = await screen.findByRole('option', {
      name: new RegExp(OTHER_OUTCOME_TASK.display_id),
    });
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

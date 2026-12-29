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
  useSelectedOutcomeTask,
} from '../useSelectedOutcomeTask';

const SYSTEM_ID = surveyVisualFixture.primary_managed_system_id;
const OUTCOME_TASK = {
  ...linkedTask,
  primary_managed_system_id: SYSTEM_ID,
};
const OUTCOME_SURVEY = {
  ...surveyVisualFixture,
  type: 'outcome' as const,
  status: 'draft' as const,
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

function ExactTaskProbe({ taskId }: { taskId: string | null }) {
  const { errorMessage } = useSelectedOutcomeTask(taskId, {
    enabled: true,
    systemId: SYSTEM_ID,
  });
  return errorMessage ? <p role="alert">{errorMessage}</p> : null;
}

afterEach(() => {
  focusManager.setFocused(undefined);
  vi.unstubAllGlobals();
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
});

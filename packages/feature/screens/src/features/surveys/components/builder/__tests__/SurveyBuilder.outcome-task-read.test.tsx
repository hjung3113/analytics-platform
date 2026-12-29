import { focusManager, onlineManager, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SURVEY_OUTCOME_LINK_COPY } from '../../../../../lib/copy/survey-builder';
import { createFeatureQueryClient } from '../../../../../lib/query/query-client';
import { linkedTask } from '../../../../../test/fixtures/finding-detail';
import type { Survey } from '../../../types';
import { SurveyBuilder } from '../SurveyBuilder';

const SURVEY_ID = '00000000-0000-4000-8000-000000000001';
const SYSTEM_ID = '11111111-1111-4111-8111-111111111111';

const TASK_SAVED = {
  ...linkedTask,
  id: '22222222-2222-4222-8222-222222222201',
  display_id: 'TASK-101',
  title: '저장된 기존 Task',
  primary_managed_system_id: SYSTEM_ID,
};
const TASK_T2 = {
  ...linkedTask,
  id: '22222222-2222-4222-8222-222222222202',
  display_id: 'TASK-202',
  title: '교체 대상 Task T2',
  primary_managed_system_id: SYSTEM_ID,
};
const TASK_T3 = {
  ...linkedTask,
  id: '22222222-2222-4222-8222-222222222203',
  display_id: 'TASK-303',
  title: '저장 중 고른 Task T3',
  primary_managed_system_id: SYSTEM_ID,
};

const outcomeSurvey: Survey = {
  id: SURVEY_ID,
  display_id: 'SRV-99',
  title: '결과 설문',
  type: 'outcome',
  status: 'draft',
  description: '기존 설명',
  primary_managed_system_id: SYSTEM_ID,
  analytics_area_id: null,
  operator_actor_id: null,
  responses_identity_protected: true,
  created_by: '22222222-2222-4222-8222-222222222222',
  opened_at: null,
  closed_at: null,
  created_at: '2026-07-20T00:00:00.000Z',
  updated_at: '2026-07-20T00:00:00.000Z',
  questions: [],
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

function makeOutcomeLink(task: typeof TASK_SAVED) {
  return {
    id: '44444444-4444-4444-8444-444444444444',
    source_type: 'survey',
    source_id: SURVEY_ID,
    target_type: 'task',
    target_id: task.id,
    relation_type: 'measures_outcome_of',
    visibility: 'internal_only',
    status: 'active',
    managed_system_id: SYSTEM_ID,
    created_by: outcomeSurvey.created_by,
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

afterEach(() => {
  focusManager.setFocused(undefined);
  onlineManager.setOnline(true);
  vi.unstubAllGlobals();
});

describe('SurveyBuilder outcome Task replacement refusal and D3 (#4989)', () => {
  it('keeps showing the saved Task from entity-links without calling GET /tasks/:id', async () => {
    const patches: Record<string, unknown>[] = [];
    const exactTaskReads: string[] = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input, init) => {
        const url = String(input);
        if (init?.method === 'PATCH' && url.endsWith(`/surveys/${SURVEY_ID}`)) {
          patches.push(JSON.parse(String(init.body)));
          return json(outcomeSurvey);
        }
        if (url.includes('/entity-links')) {
          return json({ items: [makeOutcomeLink(TASK_SAVED)] });
        }
        if (url.includes(`/tasks/${TASK_SAVED.id}`)) {
          exactTaskReads.push(url);
          return json({ code: 'permission.denied', message: 'Forbidden' }, 403);
        }
        if (url.includes('/tasks')) {
          return json({ items: [], page: { has_more: false } });
        }
        return json({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <SurveyBuilder survey={outcomeSurvey} canManage onBack={vi.fn()} />
      </QueryClientProvider>,
    );

    expect(
      await screen.findByText(`${TASK_SAVED.display_id} · ${TASK_SAVED.title}`, { selector: 'p' }),
    ).toBeVisible();
    expect(exactTaskReads).toHaveLength(0);

    fireEvent.change(screen.getByRole('textbox', { name: '설문 제목' }), {
      target: { value: '수정된 제목' },
    });
    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));

    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0]).toEqual({ title: '수정된 제목' });
    expect(patches[0]).not.toHaveProperty('outcome_task_id');
  });

  it('refused unsaved replacement hides the replacement, alerts, and leaves outcome_task_id out of PATCH while clear sends null', async () => {
    const user = userEvent.setup();
    let refuseT2 = false;
    const patches: Record<string, unknown>[] = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input, init) => {
        const url = String(input);
        if (init?.method === 'PATCH' && url.endsWith(`/surveys/${SURVEY_ID}`)) {
          patches.push(JSON.parse(String(init.body)));
          return json(outcomeSurvey);
        }
        if (url.includes('/entity-links')) {
          return json({ items: [makeOutcomeLink(TASK_SAVED)] });
        }
        if (url.includes(`/tasks/${TASK_T2.id}`)) {
          if (refuseT2) return json({ code: 'permission.denied', message: 'Forbidden' }, 403);
          return json(TASK_T2);
        }
        if (url.includes('/tasks')) {
          if (refuseT2) return json({ code: 'internal_error', message: 'list failed' }, 500);
          return json({ items: [TASK_T2, TASK_T3], page: { has_more: false } });
        }
        return json({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <SurveyBuilder survey={outcomeSurvey} canManage onBack={vi.fn()} />
      </QueryClientProvider>,
    );

    expect(
      await screen.findByText(`${TASK_SAVED.display_id} · ${TASK_SAVED.title}`, { selector: 'p' }),
    ).toBeVisible();

    const picker = screen.getByRole('combobox', { name: SURVEY_OUTCOME_LINK_COPY.taskHeading });
    await user.click(picker);
    await user.click(await screen.findByRole('option', { name: new RegExp(TASK_T2.display_id) }));
    await waitFor(() => expect(picker).toHaveTextContent(TASK_T2.display_id));

    // Lose access to T2 (even if list fails and keeps stale rows).
    refuseT2 = true;
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });

    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(picker).not.toHaveTextContent(TASK_T2.display_id);
    expect(screen.queryByText(`${TASK_T2.display_id} · ${TASK_T2.title}`)).not.toBeInTheDocument();
    expect(screen.getByText(SURVEY_OUTCOME_LINK_COPY.taskRejected)).toBeVisible();

    // Edit title and save: outcome_task_id must be omitted (not T2, not null).
    fireEvent.change(screen.getByRole('textbox', { name: '설문 제목' }), {
      target: { value: '제목만 저장' },
    });
    await user.click(screen.getByRole('button', { name: '초안 저장' }));

    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0]).toEqual({ title: '제목만 저장' });
    expect(patches[0]).not.toHaveProperty('outcome_task_id');

    // Only the explicit clear button sends outcome_task_id: null.
    await user.click(screen.getByRole('button', { name: SURVEY_OUTCOME_LINK_COPY.clearTask }));
    await user.click(screen.getByRole('button', { name: '초안 저장' }));

    await waitFor(() => expect(patches).toHaveLength(2));
    expect(patches[1]).toEqual({ outcome_task_id: null });
  });

  it('D3: saving T2 clears only the sent choice and keeps T3 picked while Save is in flight', async () => {
    const user = userEvent.setup();
    const patches: Record<string, unknown>[] = [];
    const firstPatch = deferred<Response>();
    let savedLinkTask: typeof TASK_SAVED | null = null;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input, init) => {
        const url = String(input);
        if (init?.method === 'PATCH' && url.endsWith(`/surveys/${SURVEY_ID}`)) {
          const body = JSON.parse(String(init.body)) as Record<string, unknown>;
          patches.push(body);
          if (patches.length === 1) {
            return firstPatch.promise;
          }
          if (body.outcome_task_id === TASK_T3.id) savedLinkTask = TASK_T3;
          return json(outcomeSurvey);
        }
        if (url.includes('/entity-links')) {
          return json({ items: savedLinkTask ? [makeOutcomeLink(savedLinkTask)] : [] });
        }
        if (url.includes(`/tasks/${TASK_T2.id}`)) return json(TASK_T2);
        if (url.includes(`/tasks/${TASK_T3.id}`)) return json(TASK_T3);
        if (url.includes('/tasks')) {
          return json({ items: [TASK_T2, TASK_T3], page: { has_more: false } });
        }
        return json({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <SurveyBuilder survey={outcomeSurvey} canManage onBack={vi.fn()} />
      </QueryClientProvider>,
    );

    const picker = await screen.findByRole('combobox', {
      name: SURVEY_OUTCOME_LINK_COPY.taskHeading,
    });
    await user.click(picker);
    await user.click(await screen.findByRole('option', { name: new RegExp(TASK_T2.display_id) }));
    await waitFor(() => expect(picker).toHaveTextContent(TASK_T2.display_id));

    // Press Save for T2 (in flight).
    await user.click(screen.getByRole('button', { name: '초안 저장' }));
    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0]).toEqual({ outcome_task_id: TASK_T2.id });

    // Pick T3 before the Save response for T2 arrives.
    await user.click(picker);
    await user.click(await screen.findByRole('option', { name: new RegExp(TASK_T3.display_id) }));
    await waitFor(() => expect(picker).toHaveTextContent(TASK_T3.display_id));

    // Now the Save response for T2 arrives and entity-links refreshes to T2.
    savedLinkTask = TASK_T2;
    firstPatch.resolve(json(outcomeSurvey));

    await waitFor(() => expect(screen.getByRole('button', { name: '초안 저장' })).toBeEnabled());
    await waitFor(() => expect(client.isFetching()).toBe(0));

    // T3 must stay selected and dirty!
    expect(picker).toHaveTextContent(TASK_T3.display_id);
    expect(screen.getByText('저장되지 않은 변경 사항')).toBeVisible();

    // Pressing Save again sends T3.
    await user.click(screen.getByRole('button', { name: '초안 저장' }));
    await waitFor(() => expect(patches).toHaveLength(2));
    expect(patches[1]).toEqual({ outcome_task_id: TASK_T3.id });
  });

  it('T6 (Builder): hides a refused Task from the open list when the list read fails and after taking the change back', async () => {
    const user = userEvent.setup();
    let refuseAndFailList = false;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input) => {
        const url = String(input);
        if (url.includes('/entity-links')) return json({ items: [] });
        if (url.includes(`/tasks/${TASK_T2.id}`)) {
          if (refuseAndFailList) return json({ code: 'permission.denied', message: 'Forbidden' }, 403);
          return json(TASK_T2);
        }
        if (url.includes('/tasks')) {
          if (refuseAndFailList) return json({ code: 'internal_error', message: 'list failed' }, 500);
          return json({ items: [TASK_T2], page: { has_more: false } });
        }
        return json({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <SurveyBuilder survey={outcomeSurvey} canManage onBack={vi.fn()} />
      </QueryClientProvider>,
    );

    const picker = await screen.findByRole('combobox', { name: SURVEY_OUTCOME_LINK_COPY.taskHeading });
    await user.click(picker);
    await user.click(await screen.findByRole('option', { name: new RegExp(TASK_T2.display_id) }));
    await waitFor(() => expect(picker).toHaveTextContent(TASK_T2.display_id));

    refuseAndFailList = true;
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await waitFor(() => expect(client.isFetching()).toBe(0));

    await user.click(picker);
    expect(screen.queryByRole('option', { name: new RegExp(TASK_T2.display_id) })).not.toBeInTheDocument();
    await user.keyboard('{Escape}');

    await user.click(screen.getByRole('button', { name: 'Task 변경 취소' }));
    await user.click(picker);
    expect(screen.queryByRole('option', { name: new RegExp(TASK_T2.display_id) })).not.toBeInTheDocument();
  });

  it('T7 (Builder): shows one row with the newer exact-read title when the list has an older title', async () => {
    const user = userEvent.setup();
    const newerTitle = '빌더 정확 조회 최신 제목';

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input) => {
        const url = String(input);
        if (url.includes('/entity-links')) return json({ items: [] });
        if (url.includes(`/tasks/${TASK_T2.id}`)) {
          return json({ ...TASK_T2, title: newerTitle });
        }
        if (url.includes('/tasks')) {
          return json({ items: [TASK_T2], page: { has_more: false } });
        }
        return json({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <SurveyBuilder survey={outcomeSurvey} canManage onBack={vi.fn()} />
      </QueryClientProvider>,
    );

    const picker = await screen.findByRole('combobox', { name: SURVEY_OUTCOME_LINK_COPY.taskHeading });
    await user.click(picker);
    await user.click(await screen.findByRole('option', { name: new RegExp(TASK_T2.display_id) }));
    await waitFor(() => expect(picker).toHaveTextContent(newerTitle));

    await user.click(picker);
    const matching = screen.getAllByRole('option', { name: new RegExp(TASK_T2.display_id) });
    expect(matching).toHaveLength(1);
    expect(matching[0]).toHaveTextContent(newerTitle);
  });

  it('T8 (Builder): hides the cached replacement on offline tab return and omits it from Save', async () => {
    const user = userEvent.setup();
    const patches: Record<string, unknown>[] = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input, init) => {
        const url = String(input);
        if (init?.method === 'PATCH' && url.endsWith(`/surveys/${SURVEY_ID}`)) {
          patches.push(JSON.parse(String(init.body)));
          return json(outcomeSurvey);
        }
        if (url.includes('/entity-links')) return json({ items: [] });
        if (url.includes(`/tasks/${TASK_T2.id}`)) return json(TASK_T2);
        if (url.includes('/tasks')) return json({ items: [TASK_T2], page: { has_more: false } });
        return json({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <SurveyBuilder survey={outcomeSurvey} canManage onBack={vi.fn()} />
      </QueryClientProvider>,
    );

    const picker = await screen.findByRole('combobox', { name: SURVEY_OUTCOME_LINK_COPY.taskHeading });
    await user.click(picker);
    await user.click(await screen.findByRole('option', { name: new RegExp(TASK_T2.display_id) }));
    await waitFor(() => expect(picker).toHaveTextContent(TASK_T2.display_id));

    act(() => {
      onlineManager.setOnline(false);
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });

    await waitFor(() => expect(picker).not.toHaveTextContent(TASK_T2.display_id));

    fireEvent.change(screen.getByRole('textbox', { name: '설문 제목' }), {
      target: { value: '오프라인 제목 수정' },
    });
    await user.click(screen.getByRole('button', { name: '초안 저장' }));
    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0]).toEqual({ title: '오프라인 제목 수정' });
    expect(patches[0]).not.toHaveProperty('outcome_task_id');
  });

  it('T10: unlinked builder lets the user take back a refused Task and start the Survey with no PATCH', async () => {
    const user = userEvent.setup();
    let refuseT2 = false;
    const patches: unknown[] = [];
    const opens: string[] = [];

    const surveyWithQuestion: Survey = {
      ...outcomeSurvey,
      questions: [
        {
          id: '33333333-3333-4333-8333-333333333331',
          survey_id: SURVEY_ID,
          sort_order: 0,
          kind: 'text',
          prompt: '의견을 남겨 주세요.',
          is_required: true,
          options: null,
          rating_min: null,
          rating_max: null,
          rating_low_label: null,
          rating_high_label: null,
          branch_depth: 0,
          branch_parent_question_id: null,
          branch_trigger_option_key: null,
        },
      ],
    };

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input, init) => {
        const url = String(input);
        if (init?.method === 'PATCH' && url.endsWith(`/surveys/${SURVEY_ID}`)) {
          patches.push(JSON.parse(String(init.body)));
          return json(surveyWithQuestion);
        }
        if (init?.method === 'POST' && url.endsWith(`/surveys/${SURVEY_ID}/open`)) {
          opens.push(url);
          return json({ ...surveyWithQuestion, status: 'open' });
        }
        if (url.includes('/entity-links')) return json({ items: [] });
        if (url.includes(`/tasks/${TASK_T2.id}`)) {
          if (refuseT2) return json({ code: 'permission.denied', message: 'Forbidden' }, 403);
          return json(TASK_T2);
        }
        if (url.includes('/tasks')) return json({ items: [TASK_T2], page: { has_more: false } });
        return json({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    const onBack = vi.fn();
    render(
      <QueryClientProvider client={client}>
        <SurveyBuilder survey={surveyWithQuestion} canManage onBack={onBack} />
      </QueryClientProvider>,
    );

    const picker = await screen.findByRole('combobox', { name: SURVEY_OUTCOME_LINK_COPY.taskHeading });
    await user.click(picker);
    await user.click(await screen.findByRole('option', { name: new RegExp(TASK_T2.display_id) }));
    await waitFor(() => expect(picker).toHaveTextContent(TASK_T2.display_id));

    refuseT2 = true;
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    expect(await screen.findByText(SURVEY_OUTCOME_LINK_COPY.taskRejected)).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'Task 변경 취소' }));
    expect(picker).toHaveFocus();
    expect(screen.queryByText('저장되지 않은 변경 사항')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '설문 시작' }));
    await user.click(await screen.findByRole('button', { name: '설문 시작', hidden: false }));

    await waitFor(() => expect(opens).toHaveLength(1));
    expect(patches).toHaveLength(0);
    expect(onBack).toHaveBeenCalledOnce();
  });

  it('T11: linked builder restores saved T1 with no unsaved mark and sends nothing when taking back refused T2', async () => {
    const user = userEvent.setup();
    let refuseT2 = false;
    const patches: unknown[] = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input, init) => {
        const url = String(input);
        if (init?.method === 'PATCH' && url.endsWith(`/surveys/${SURVEY_ID}`)) {
          patches.push(JSON.parse(String(init.body)));
          return json(outcomeSurvey);
        }
        if (url.includes('/entity-links')) return json({ items: [makeOutcomeLink(TASK_SAVED)] });
        if (url.includes(`/tasks/${TASK_T2.id}`)) {
          if (refuseT2) return json({ code: 'permission.denied', message: 'Forbidden' }, 403);
          return json(TASK_T2);
        }
        if (url.includes('/tasks')) return json({ items: [TASK_T2], page: { has_more: false } });
        return json({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <SurveyBuilder survey={outcomeSurvey} canManage onBack={vi.fn()} />
      </QueryClientProvider>,
    );

    expect(
      await screen.findByText(`${TASK_SAVED.display_id} · ${TASK_SAVED.title}`, { selector: 'p' }),
    ).toBeVisible();

    const picker = screen.getByRole('combobox', { name: SURVEY_OUTCOME_LINK_COPY.taskHeading });
    await user.click(picker);
    await user.click(await screen.findByRole('option', { name: new RegExp(TASK_T2.display_id) }));
    await waitFor(() => expect(picker).toHaveTextContent(TASK_T2.display_id));

    refuseT2 = true;
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    expect(await screen.findByText(SURVEY_OUTCOME_LINK_COPY.taskRejected)).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'Task 변경 취소' }));
    expect(picker).toHaveFocus();
    expect(
      screen.getByText(`${TASK_SAVED.display_id} · ${TASK_SAVED.title}`, { selector: 'p' }),
    ).toBeVisible();
    expect(picker).toHaveTextContent(TASK_SAVED.display_id);
    expect(screen.queryByText('저장되지 않은 변경 사항')).not.toBeInTheDocument();
    expect(patches).toHaveLength(0);
  });
});

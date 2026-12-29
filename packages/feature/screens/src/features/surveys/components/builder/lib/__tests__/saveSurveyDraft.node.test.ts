import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../../../../../lib/api/types';
import type { SurveyQuestion } from '../../../../types';
import {
  type HeldDraftWrite,
  type PendingDraftWrite,
  saveSurveyDraft,
} from '../saveSurveyDraft';

function createDeps(input: {
  title?: string;
  savedTitle?: string;
  outcomeTaskId?: string | null | undefined;
  onOutcomeTaskSaved?: () => void;
}) {
  const updateSurvey = vi.fn(async (_body: unknown, _key?: string) => undefined);
  const onOutcomeTaskSaved = input.onOutcomeTaskSaved ?? vi.fn();
  const questionsRef = { current: [] as SurveyQuestion[] };
  const heldWriteRef = { current: null as HeldDraftWrite | null };
  const sendWrite = vi.fn(async (write: PendingDraftWrite, key: string) => {
    if (write.kind === 'updateSurvey') return updateSurvey(write.body, key);
    if (write.kind === 'create') return { id: 'created-question' };
    return undefined;
  });
  return {
    updateSurvey,
    onOutcomeTaskSaved,
    sendWrite,
    deps: {
      heldWriteRef,
      questionsRef,
      titleRef: { current: input.title ?? 'Saved title' },
      savedTitleRef: { current: input.savedTitle ?? 'Saved title' },
      descriptionRef: { current: 'Saved description' },
      savedDescriptionRef: { current: 'Saved description' },
      ...(input.outcomeTaskId !== undefined ? { outcomeTaskId: input.outcomeTaskId } : {}),
      onOutcomeTaskSaved,
      savedQuestionsRef: { current: [] as SurveyQuestion[] },
      replaceLocalId: vi.fn((localId: string, serverId: string) => {
        questionsRef.current = questionsRef.current.map((question) =>
          question.id === localId ? { ...question, id: serverId } : question,
        );
      }),
      updateQuestions: vi.fn(),
      sendWrite,
    },
  };
}

describe('saveSurveyDraft Outcome Survey Task patch', () => {
  it('omits outcome_task_id when the Task field was untouched', async () => {
    const { deps, updateSurvey } = createDeps({
      title: 'Updated title',
    });

    await saveSurveyDraft(deps);

    expect(updateSurvey).toHaveBeenCalledWith({ title: 'Updated title' }, expect.any(String));
    expect(updateSurvey.mock.calls[0]?.[0]).not.toHaveProperty('outcome_task_id');
  });

  it('sends null when a hidden Task link was cleared', async () => {
    const { deps, updateSurvey } = createDeps({
      outcomeTaskId: null,
    });

    await saveSurveyDraft(deps);

    expect(updateSurvey).toHaveBeenCalledWith({ outcome_task_id: null }, expect.any(String));
  });

  it('sends a selected Task id and resets the touched state after saving', async () => {
    const touched = { current: true };
    const onOutcomeTaskSaved = vi.fn(() => {
      touched.current = false;
    });
    const { deps, updateSurvey } = createDeps({
      outcomeTaskId: 'picked-task-id',
      onOutcomeTaskSaved,
    });

    await saveSurveyDraft(deps);

    expect(updateSurvey).toHaveBeenCalledWith(
      { outcome_task_id: 'picked-task-id' },
      expect.any(String),
    );
    expect(onOutcomeTaskSaved).toHaveBeenCalledOnce();
    expect(touched.current).toBe(false);
  });

  it('T13: keeps the same idempotency key for a new question across lost response, 429, and third save', async () => {
    const localQuestion: SurveyQuestion = {
      id: 'local-q-1',
      survey_id: 'survey-1',
      sort_order: 0,
      kind: 'text',
      prompt: '새 질문',
      is_required: true,
      options: null,
      rating_min: null,
      rating_max: null,
      rating_low_label: null,
      rating_high_label: null,
      branch_depth: 0,
      branch_parent_question_id: null,
      branch_trigger_option_key: null,
    };
    const keys: string[] = [];
    const base = createDeps({});
    base.deps.questionsRef.current = [localQuestion];
    const sendWrite = vi.fn(async (write: PendingDraftWrite, key: string) => {
      if (write.kind === 'create') {
        keys.push(key);
        if (keys.length === 1) throw new TypeError('network response lost');
        if (keys.length === 2) {
          throw new ApiError(429, { code: 'rate_limited.actor', message: 'Too many requests' });
        }
        return { id: 'server-q-1' };
      }
      return undefined;
    });
    const deps = { ...base.deps, sendWrite };

    await expect(saveSurveyDraft(deps)).rejects.toThrow('network response lost');
    await expect(saveSurveyDraft(deps)).rejects.toBeInstanceOf(ApiError);
    await saveSurveyDraft(deps);

    expect(keys).toHaveLength(3);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).toBe(keys[0]);
  });

  it('T14: drops a rejected question attempt on 422 so the corrected question is sent on the next save', async () => {
    const localQuestion: SurveyQuestion = {
      id: 'local-q-2',
      survey_id: 'survey-1',
      sort_order: 0,
      kind: 'text',
      prompt: '오류 질문',
      is_required: true,
      options: null,
      rating_min: null,
      rating_max: null,
      rating_low_label: null,
      rating_high_label: null,
      branch_depth: 0,
      branch_parent_question_id: null,
      branch_trigger_option_key: null,
    };
    const sentPrompts: string[] = [];
    const base = createDeps({});
    base.deps.questionsRef.current = [localQuestion];
    const sendWrite = vi.fn(async (write: PendingDraftWrite) => {
      if (write.kind === 'create') {
        sentPrompts.push(write.body.prompt);
        if (sentPrompts.length === 1) throw new TypeError('network response lost');
        if (sentPrompts.length === 2) {
          throw new ApiError(422, { code: 'validation.failed', message: 'Invalid question' });
        }
        return { id: 'server-q-2' };
      }
      return undefined;
    });
    const deps = { ...base.deps, sendWrite };

    await expect(saveSurveyDraft(deps)).rejects.toThrow('network response lost');
    await expect(saveSurveyDraft(deps)).rejects.toBeInstanceOf(ApiError);

    base.deps.questionsRef.current = [{ ...localQuestion, prompt: '수정한 질문' }];
    await saveSurveyDraft(deps);

    expect(sentPrompts).toEqual(['오류 질문', '오류 질문', '수정한 질문']);
  });
});

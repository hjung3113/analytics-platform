import type { EntityLinkDto } from '@ap/feature-shared';
import { describe, expect, it } from 'vitest';
import type { Survey, SurveyQuestion } from '../../../../types';
import {
  type DraftSnapshot,
  mergeDraftSnapshot,
  snapshotFromSurvey,
  toDraftSaveBody,
} from '../mergeSurveyDraft';

const SURVEY_ID = '00000000-0000-4000-8000-000000000001';
const Q1 = '11111111-1111-4111-8111-111111111101';
const Q2 = '22222222-2222-4222-8222-222222222202';
const Q3 = '33333333-3333-4333-8333-333333333303';
const TASK_1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';

function choiceQ(id: string, prompt: string, sortOrder: number): SurveyQuestion {
  return {
    id,
    survey_id: SURVEY_ID,
    kind: 'single_choice',
    prompt,
    is_required: false,
    options: [
      { key: 'yes', label: '예' },
      { key: 'no', label: '아니오' },
    ],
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

function snap(overrides?: Partial<DraftSnapshot>): DraftSnapshot {
  return {
    version: '2026-07-02T00:00:01.000Z',
    title: '제목',
    description: '설명',
    questions: [choiceQ(Q1, '질문 1', 0), choiceQ(Q2, '질문 2', 1)],
    outcomeTask: { kind: 'none' },
    ...overrides,
  };
}

describe('toDraftSaveBody', () => {
  it('omits outcome_task_id when untouched, including for a hidden Task', () => {
    const base = snap({ outcomeTask: { kind: 'hidden' } });
    const mine = snap({ title: '바뀐 제목', outcomeTask: { kind: 'hidden' } });

    const body = toDraftSaveBody({ mine, base });

    expect(body).not.toHaveProperty('outcome_task_id');
    expect(body.title).toBe('바뀐 제목');
    expect(body.questions[0]).not.toHaveProperty('sort_order');
  });

  it('sends outcome_task_id: null when a hidden or linked Task is cleared', () => {
    const base = snap({ outcomeTask: { kind: 'hidden' } });
    const mine = snap({ outcomeTask: { kind: 'none' } });

    const body = toDraftSaveBody({ mine, base });

    expect(body.outcome_task_id).toBeNull();
  });

  it('sends outcome_task_id UUID when a Task is selected', () => {
    const base = snap({ outcomeTask: { kind: 'none' } });
    const mine = snap({
      outcomeTask: { kind: 'allowed', id: TASK_1, display_id: 'TSK-1', title: 'Task 1' },
    });

    const body = toDraftSaveBody({ mine, base });

    expect(body.outcome_task_id).toBe(TASK_1);
  });
});

describe('mergeDraftSnapshot', () => {
  it('clears a branch whose parent question or trigger option was removed in another tab', () => {
    const parent = choiceQ(Q1, '부모 질문', 0);
    const child: SurveyQuestion = {
      ...choiceQ(Q2, '분기 질문', 1),
      branch_depth: 1,
      branch_parent_question_id: Q1,
      branch_trigger_option_key: 'no',
    };
    const base = snap({ questions: [parent, child] });
    const mine = snap({
      questions: [parent, { ...child, prompt: '내가 수정한 분기 질문' }],
    });
    const server = snap({
      version: '2026-07-02T00:00:02.000Z',
      questions: [
        { ...parent, options: [{ key: 'yes', label: '예' }] },
        child,
      ],
    });

    const { merged } = mergeDraftSnapshot({ base, mine, server, sent: null });
    const mergedChild = merged.questions.find((q) => q.id === Q2);

    expect(mergedChild?.prompt).toBe('내가 수정한 분기 질문');
    expect(mergedChild?.branch_parent_question_id).toBeNull();
    expect(mergedChild?.branch_trigger_option_key).toBeNull();
    expect(mergedChild?.branch_depth).toBe(0);
  });

  it('keeps local order on concurrent reorder and inserts server-added questions after their predecessor', () => {
    const q1 = choiceQ(Q1, 'Q1', 0);
    const q2 = choiceQ(Q2, 'Q2', 1);
    const q3 = choiceQ(Q3, 'Q3 (added elsewhere)', 2);
    const base = snap({ questions: [q1, q2] });
    const mine = snap({ questions: [q2, q1] });
    const server = snap({
      version: '2026-07-02T00:00:02.000Z',
      questions: [q1, q3, q2],
    });

    const { merged, conflicts } = mergeDraftSnapshot({ base, mine, server, sent: null });

    expect(merged.questions.map((q) => q.id)).toEqual([Q2, Q1, Q3]);
    expect(conflicts).toEqual([]);
  });

  it('maps hidden outcome_task_link from Survey detail into hidden OutcomeTaskState', () => {
    const hiddenLink: EntityLinkDto = {
      id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1',
      source_type: 'survey',
      target_type: 'task',
      relation_type: 'measures_outcome_of',
      status: 'active',
      managed_system_id: '99999999-9999-9999-9999-999999999901',
      created_by: '22222222-2222-4222-8222-222222222222',
      created_at: '2026-07-01T00:00:00.000Z',
      updated_at: null,
      visibility_state: 'hidden',
    };
    const survey = {
      id: SURVEY_ID,
      display_id: 'SRV-1',
      type: 'outcome',
      status: 'draft',
      title: '제목',
      description: null,
      primary_managed_system_id: '99999999-9999-9999-9999-999999999901',
      analytics_area_id: null,
      operator_actor_id: null,
      responses_identity_protected: true,
      created_by: '22222222-2222-4222-8222-222222222222',
      opened_at: null,
      closed_at: null,
      created_at: '2026-07-01T00:00:00.000Z',
      updated_at: '2026-07-02T00:00:01.000Z',
      questions: [],
      outcome_task_link: hiddenLink,
    } as Survey;

    expect(snapshotFromSurvey(survey).outcomeTask).toEqual({ kind: 'hidden' });
  });
});

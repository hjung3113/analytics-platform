import type { EntityLinkDto } from '@ap/feature-shared';
import { describe, expect, it } from 'vitest';
import type { Survey, SurveyQuestion } from '../../../../types';
import {
  type Draft,
  type DraftEdit,
  isChoiceOwed,
  reconcileDraft,
  storedLinkIdFromSurvey,
  storedTaskFromSurvey,
  toDraftSaveBody,
} from '../draftState';

const SURVEY_ID = '00000000-0000-4000-8000-000000000001';
const Q1 = '11111111-1111-4111-8111-111111111101';
const Q2 = '22222222-2222-4222-8222-222222222202';
const TASK_1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const LINK_1 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';
const LINK_2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2';
const V1 = '2026-07-02T00:00:01.000Z';
const V2 = '2026-07-02T00:00:02.000Z';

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

function makeSurvey(overrides?: Partial<Survey>): Survey {
  return {
    id: SURVEY_ID,
    display_id: 'SRV-1',
    type: 'outcome',
    status: 'draft',
    title: '제목 A',
    description: '설명 A',
    primary_managed_system_id: '99999999-9999-9999-9999-999999999901',
    analytics_area_id: null,
    operator_actor_id: null,
    responses_identity_protected: true,
    created_by: '22222222-2222-4222-8222-222222222222',
    opened_at: null,
    closed_at: null,
    created_at: '2026-07-01T00:00:00.000Z',
    updated_at: V1,
    questions: [choiceQ(Q1, '질문 1', 0), choiceQ(Q2, '질문 2', 1)],
    outcome_task_link: null,
    ...overrides,
  };
}

function makeDraft(overrides?: Partial<Draft>): Draft {
  return {
    title: '제목 A',
    description: '설명 A',
    questions: [choiceQ(Q1, '질문 1', 0), choiceQ(Q2, '질문 2', 1)],
    ...overrides,
  };
}

function makeHiddenLink(id: string): EntityLinkDto {
  return {
    id,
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
}

const hiddenLink1 = makeHiddenLink(LINK_1);
const hiddenLink2 = makeHiddenLink(LINK_2);

describe('reconcileDraft (Rule 1 state table)', () => {
  type Case = {
    name: string;
    edit: DraftEdit;
    stored: Survey;
    expected: 'null' | 'same';
    choiceOwed: boolean;
  };

  const draftA = makeDraft({ title: '제목 A' });
  const draftB = makeDraft({ title: '제목 B' });

  const cases: Case[] = [
    {
      name: 'clean editor stays null when read arrives',
      edit: null,
      stored: makeSurvey({ updated_at: V2, title: '제목 B' }),
      expected: 'null',
      choiceOwed: false,
    },
    {
      name: 'revert to stored draft at same version with saveMayLand=false -> clean',
      edit: { basedOn: V1, baseLinkId: null, draft: draftA, saveMayLand: false },
      stored: makeSurvey({ updated_at: V1, title: '제목 A' }),
      expected: 'null',
      choiceOwed: false,
    },
    {
      name: 'revert to stored draft at same version while saveMayLand=true -> stays dirty (E2/F1/G13)',
      edit: { basedOn: V1, baseLinkId: null, draft: draftA, saveMayLand: true },
      stored: makeSurvey({ updated_at: V1, title: '제목 A' }),
      expected: 'same',
      choiceOwed: false,
    },
    {
      name: 'lost save committed and matches current draft at new version -> clean',
      edit: { basedOn: V1, baseLinkId: null, draft: draftB, saveMayLand: true },
      stored: makeSurvey({ updated_at: V2, title: '제목 B' }),
      expected: 'null',
      choiceOwed: false,
    },
    {
      name: 'stored after the abort: late commit moves version while draft was changed -> choice owed',
      edit: { basedOn: V1, baseLinkId: null, draft: draftA, saveMayLand: true },
      stored: makeSurvey({ updated_at: V2, title: '제목 B' }),
      expected: 'same',
      choiceOwed: true,
    },
    {
      name: 'same version with local edit -> keep edit, no choice owed',
      edit: { basedOn: V1, baseLinkId: null, draft: draftB, saveMayLand: false },
      stored: makeSurvey({ updated_at: V1, title: '제목 A' }),
      expected: 'same',
      choiceOwed: false,
    },
    {
      name: 'another tab changed draft -> keep edit, choice owed',
      edit: { basedOn: V1, baseLinkId: null, draft: draftB, saveMayLand: false },
      stored: makeSurvey({ updated_at: V2, title: '제목 C' }),
      expected: 'same',
      choiceOwed: true,
    },
    {
      name: 'untouched hidden link L1 stays L1 after title save -> clean',
      edit: { basedOn: V1, baseLinkId: LINK_1, draft: draftB, saveMayLand: false },
      stored: makeSurvey({ updated_at: V2, title: '제목 B', outcome_task_link: hiddenLink1 }),
      expected: 'null',
      choiceOwed: false,
    },
    {
      name: 'untouched hidden link L1 replaced by L2 after title save -> keep edit, choice owed (C13)',
      edit: { basedOn: V1, baseLinkId: LINK_1, draft: draftB, saveMayLand: true },
      stored: makeSurvey({ updated_at: V2, title: '제목 B', outcome_task_link: hiddenLink2 }),
      expected: 'same',
      choiceOwed: true,
    },
    {
      name: 'cleared hidden Task while another tab replaced hidden Task (v2) -> keep edit, choice owed (C2)',
      edit: { basedOn: V1, baseLinkId: LINK_1, draft: makeDraft({ taskId: null }), saveMayLand: false },
      stored: makeSurvey({ updated_at: V2, outcome_task_link: hiddenLink2 }),
      expected: 'same',
      choiceOwed: true,
    },
    {
      name: 'survey became open elsewhere -> keep edit readable, no choice owed',
      edit: { basedOn: V1, baseLinkId: null, draft: draftB, saveMayLand: false },
      stored: makeSurvey({ status: 'open', updated_at: V2, title: '제목 C' }),
      expected: 'same',
      choiceOwed: false,
    },
  ];

  it.each(cases)('$name', ({ edit, stored, expected, choiceOwed }) => {
    const next = reconcileDraft(edit, stored);
    if (expected === 'null') {
      expect(next).toBeNull();
    } else {
      expect(next).toBe(edit);
    }
    expect(isChoiceOwed(next, stored)).toBe(choiceOwed);
  });
});

describe('toDraftSaveBody, storedTaskFromSurvey, and storedLinkIdFromSurvey', () => {
  it('omits outcome_task_id when taskId is absent, sends null when cleared, sends UUID when set', () => {
    expect(toDraftSaveBody(makeDraft())).not.toHaveProperty('outcome_task_id');
    expect(toDraftSaveBody(makeDraft({ taskId: null })).outcome_task_id).toBeNull();
    expect(toDraftSaveBody(makeDraft({ taskId: TASK_1 })).outcome_task_id).toBe(TASK_1);
  });

  it('maps hidden outcome_task_link into hidden projection and exposes link id internally', () => {
    const survey = makeSurvey({ outcome_task_link: hiddenLink1 });
    expect(storedTaskFromSurvey(survey)).toEqual({ kind: 'hidden' });
    expect(storedLinkIdFromSurvey(survey)).toBe(LINK_1);
  });
});

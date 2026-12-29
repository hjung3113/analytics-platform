import { SURVEY_BUILDER_COPY, SURVEY_OUTCOME_LINK_COPY } from '../../../../../lib/copy/survey-builder';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { Survey, SurveyQuestion } from '../../../types';
import { DraftComparisonDialog } from '../DraftComparisonDialog';

const SURVEY_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const Q_PARENT_1 = '11111111-1111-4111-8111-111111111101';
const Q_PARENT_2 = '22222222-2222-4222-8222-222222222202';
const Q_TARGET = '33333333-3333-4333-8333-333333333303';

function makeQuestion(overrides: Partial<SurveyQuestion> = {}): SurveyQuestion {
  return {
    id: Q_TARGET,
    survey_id: SURVEY_ID,
    kind: 'single_choice',
    prompt: '기본 질문',
    is_required: false,
    options: [
      { key: 'opt-1', label: '예' },
      { key: 'opt-2', label: '아니오' },
    ],
    rating_min: null,
    rating_max: null,
    rating_low_label: null,
    rating_high_label: null,
    sort_order: 2,
    branch_depth: 0,
    branch_parent_question_id: null,
    branch_trigger_option_key: null,
    ...overrides,
  };
}

function makeSurvey(questions: SurveyQuestion[]): Survey {
  return {
    id: SURVEY_ID,
    display_id: 'SRV-1',
    type: 'outcome',
    status: 'draft',
    title: '제목',
    description: '설명',
    primary_managed_system_id: '99999999-9999-9999-9999-999999999901',
    analytics_area_id: null,
    operator_actor_id: null,
    responses_identity_protected: true,
    created_by: '22222222-2222-4222-8222-222222222222',
    opened_at: null,
    closed_at: null,
    created_at: '2026-07-01T00:00:00.000Z',
    updated_at: '2026-07-02T00:00:01.000Z',
    questions,
    outcome_task_link: null,
  };
}

type FieldCoverageEntry =
  | { excluded: true; reason: string }
  | {
      excluded?: false;
      buildPair: () => { stored: SurveyQuestion[]; mine: SurveyQuestion[] };
    };

const parent1 = makeQuestion({
  id: Q_PARENT_1,
  prompt: '같은 부모 질문',
  sort_order: 0,
  options: [
    { key: 'p1-a', label: '같은 선택지' },
    { key: 'p1-b', label: '같은 선택지' },
  ],
});

const parent2 = makeQuestion({
  id: Q_PARENT_2,
  prompt: '같은 부모 질문',
  sort_order: 1,
  options: [
    { key: 'p2-a', label: '같은 선택지' },
    { key: 'p2-b', label: '같은 선택지' },
  ],
});

const QUESTION_FIELD_COVERAGE: Record<keyof SurveyQuestion, FieldCoverageEntry> = {
  id: {
    excluded: true,
    reason: 'Internal question UUID; respondents see the same survey when all visible fields match.',
  },
  survey_id: {
    excluded: true,
    reason: 'Internal parent Survey UUID; both columns belong to the same Survey.',
  },
  branch_depth: {
    excluded: true,
    reason: 'Derived from branch_parent_question_id (0 or 1); not independently editable.',
  },
  kind: {
    buildPair: () => ({
      stored: [makeQuestion({ kind: 'single_choice' })],
      mine: [makeQuestion({ kind: 'multiple_choice' })],
    }),
  },
  prompt: {
    buildPair: () => ({
      stored: [makeQuestion({ prompt: '저장된 질문' })],
      mine: [makeQuestion({ prompt: '수정한 질문' })],
    }),
  },
  is_required: {
    buildPair: () => ({
      stored: [makeQuestion({ is_required: false })],
      mine: [makeQuestion({ is_required: true })],
    }),
  },
  options: {
    buildPair: () => ({
      stored: [
        makeQuestion({
          options: [
            { key: 'o1', label: 'A / B' },
            { key: 'o2', label: 'C' },
          ],
        }),
      ],
      mine: [
        makeQuestion({
          options: [
            { key: 'o1', label: 'A' },
            { key: 'o2', label: 'B / C' },
          ],
        }),
      ],
    }),
  },
  rating_min: {
    buildPair: () => ({
      stored: [makeQuestion({ kind: 'rating', options: null, rating_min: 1, rating_max: 5 })],
      mine: [makeQuestion({ kind: 'rating', options: null, rating_min: 0, rating_max: 5 })],
    }),
  },
  rating_max: {
    buildPair: () => ({
      stored: [makeQuestion({ kind: 'rating', options: null, rating_min: 1, rating_max: 5 })],
      mine: [makeQuestion({ kind: 'rating', options: null, rating_min: 1, rating_max: 10 })],
    }),
  },
  rating_low_label: {
    buildPair: () => ({
      stored: [
        makeQuestion({
          kind: 'rating',
          options: null,
          rating_min: 1,
          rating_max: 5,
          rating_low_label: '끝 라벨',
          rating_high_label: null,
        }),
      ],
      mine: [
        makeQuestion({
          kind: 'rating',
          options: null,
          rating_min: 1,
          rating_max: 5,
          rating_low_label: null,
          rating_high_label: '끝 라벨',
        }),
      ],
    }),
  },
  rating_high_label: {
    buildPair: () => ({
      stored: [
        makeQuestion({
          kind: 'rating',
          options: null,
          rating_min: 1,
          rating_max: 5,
          rating_low_label: null,
          rating_high_label: '매우 높음',
        }),
      ],
      mine: [
        makeQuestion({
          kind: 'rating',
          options: null,
          rating_min: 1,
          rating_max: 5,
          rating_low_label: null,
          rating_high_label: '아주 높음',
        }),
      ],
    }),
  },
  sort_order: {
    buildPair: () => ({
      stored: [
        makeQuestion({ id: Q_PARENT_1, prompt: '첫 번째', sort_order: 0 }),
        makeQuestion({ id: Q_PARENT_2, prompt: '두 번째', sort_order: 1 }),
      ],
      mine: [
        makeQuestion({ id: Q_PARENT_2, prompt: '두 번째', sort_order: 0 }),
        makeQuestion({ id: Q_PARENT_1, prompt: '첫 번째', sort_order: 1 }),
      ],
    }),
  },
  branch_parent_question_id: {
    buildPair: () => ({
      stored: [
        parent1,
        parent2,
        makeQuestion({
          branch_depth: 1,
          branch_parent_question_id: Q_PARENT_1,
          branch_trigger_option_key: 'p1-a',
        }),
      ],
      mine: [
        parent1,
        parent2,
        makeQuestion({
          branch_depth: 1,
          branch_parent_question_id: Q_PARENT_2,
          branch_trigger_option_key: 'p2-a',
        }),
      ],
    }),
  },
  branch_trigger_option_key: {
    buildPair: () => ({
      stored: [
        parent1,
        makeQuestion({
          branch_depth: 1,
          branch_parent_question_id: Q_PARENT_1,
          branch_trigger_option_key: 'p1-a',
        }),
      ],
      mine: [
        parent1,
        makeQuestion({
          branch_depth: 1,
          branch_parent_question_id: Q_PARENT_1,
          branch_trigger_option_key: 'p1-b',
        }),
      ],
    }),
  },
};

afterEach(() => {
  cleanup();
});

describe('G8 (C16): DraftComparisonDialog renders every visible SurveyQuestion field distinctly', () => {
  const testedFields = (
    Object.entries(QUESTION_FIELD_COVERAGE) as Array<[keyof SurveyQuestion, FieldCoverageEntry]>
  ).filter((entry): entry is [keyof SurveyQuestion, Exclude<FieldCoverageEntry, { excluded: true }>] => !entry[1].excluded);

  it.each(testedFields)('changing %s produces different text in the two columns', (_field, entry) => {
    const { stored, mine } = entry.buildPair();
    render(
      <DraftComparisonDialog
        open={true}
        storedSurvey={makeSurvey(stored)}
        storedTask={{ kind: 'none' }}
        mine={{ title: '제목', description: '설명', questions: mine }}
        mineHasOutcomeTask={false}
        mineOutcomeTask={null}
        mineOutcomeTaskLoading={false}
        mineOutcomeTaskError={undefined}
        sendLocked={false}
        onClose={() => {}}
        onUseStored={() => {}}
        onSaveMine={() => {}}
      />,
    );

    const storedCol = screen.getByTestId('comparison-stored-draft');
    const mineCol = screen.getByTestId('comparison-mine-draft');
    const storedText = storedCol.textContent?.replace(SURVEY_BUILDER_COPY.storedDraftHeading, '');
    const mineText = mineCol.textContent?.replace(SURVEY_BUILDER_COPY.mineDraftHeading, '');
    expect(storedText).not.toBe(mineText);
  });

  it('renders empty or NaN rating bounds as "–" rather than "NaN", preserves line breaks, and notes an untouched Task', () => {
    const ratingWithNaN = makeQuestion({
      kind: 'rating',
      options: null,
      rating_min: Number.NaN,
      rating_max: null,
      rating_low_label: '낮음',
      rating_high_label: null,
    });
    render(
      <DraftComparisonDialog
        open={true}
        storedSurvey={makeSurvey([ratingWithNaN])}
        storedTask={{ kind: 'hidden' }}
        mine={{
          title: '첫 줄\n둘째 줄',
          description: '설명 1\n설명 2',
          questions: [ratingWithNaN],
        }}
        mineHasOutcomeTask={true}
        mineOutcomeTask={null}
        mineOutcomeTaskLoading={false}
        mineOutcomeTaskError={undefined}
        mineTaskUntouched={true}
        sendLocked={false}
        onClose={() => {}}
        onUseStored={() => {}}
        onSaveMine={() => {}}
      />,
    );

    const mineCol = screen.getByTestId('comparison-mine-draft');
    expect(mineCol.textContent).not.toContain('NaN');
    expect(mineCol.textContent).toContain('첫 줄\n둘째 줄');
    expect(mineCol.textContent).toContain('설명 1\n설명 2');
    expect(mineCol.textContent).toContain('최소 점수 – · 낮음');
    expect(mineCol.textContent).toContain('최대 점수 –');
    expect(within(mineCol).getByText(SURVEY_OUTCOME_LINK_COPY.taskKept)).toBeInTheDocument();
  });

  it.each([
    ['leading blank line in description', { storedDesc: '설명', mineDesc: '\n설명', storedPrompt: '질문', minePrompt: '질문' }],
    ['leading blank line in prompt', { storedDesc: '설명', mineDesc: '설명', storedPrompt: '질문', minePrompt: '\n질문' }],
    ['spaces vs empty description', { storedDesc: '', mineDesc: '   ', storedPrompt: '질문', minePrompt: '질문' }],
    ['spaces vs empty prompt', { storedDesc: '설명', mineDesc: '설명', storedPrompt: '', minePrompt: '   ' }],
  ])('H11 (C16): %s produces different text in the two columns', (_label, pair) => {
    render(
      <DraftComparisonDialog
        open={true}
        storedSurvey={{
          ...makeSurvey([makeQuestion({ prompt: pair.storedPrompt })]),
          description: pair.storedDesc || null,
        }}
        storedTask={{ kind: 'none' }}
        mine={{
          title: '제목',
          description: pair.mineDesc,
          questions: [makeQuestion({ prompt: pair.minePrompt })],
        }}
        mineHasOutcomeTask={false}
        mineOutcomeTask={null}
        mineOutcomeTaskLoading={false}
        mineOutcomeTaskError={undefined}
        sendLocked={false}
        onClose={() => {}}
        onUseStored={() => {}}
        onSaveMine={() => {}}
      />,
    );

    const storedCol = screen.getByTestId('comparison-stored-draft');
    const mineCol = screen.getByTestId('comparison-mine-draft');
    const storedText = storedCol.textContent?.replace(SURVEY_BUILDER_COPY.storedDraftHeading, '');
    const mineText = mineCol.textContent?.replace(SURVEY_BUILDER_COPY.mineDraftHeading, '');
    expect(storedText).not.toBe(mineText);
  });
});

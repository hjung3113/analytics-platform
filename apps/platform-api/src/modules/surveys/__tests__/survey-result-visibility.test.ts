import { randomUUID } from 'node:crypto';
import { surveyDetailDtoSchema } from '@ap/feature-shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Decision } from '../../permissions/check-service.js';
import { checkPermissionRequestTarget } from '../../permissions/read-projections.js';
import { createSurveyAuthoring } from '../authoring.js';
import { checkSurveyPersonalResponseRead, checkSurveyRead } from '../authorization.js';
import { listDerivedFindingsForSurvey, readApprovedResultExcerpts } from '../repo-evidence.js';
import { type QuestionRow, type SurveyRow, findSurvey, listQuestions } from '../repo-read.js';
import { readSurveyResultAggregates, readSurveyResultResponseCount } from '../repo-results.js';
import { createSurveyResults } from '../results.js';
import type { SurveysActor, SurveysServiceDeps } from '../service.js';

vi.mock('../../permissions/read-projections.js', () => ({ checkPermissionRequestTarget: vi.fn() }));
vi.mock('../../findings/authorization.js', () => ({
  actorFindingReadScope: vi.fn(),
  checkFindingManage: vi.fn(async () => ({ allow: false, requestable: null })),
  isFindingInReadScope: vi.fn(),
}));
vi.mock('../authorization.js', () => ({
  checkSurveyRead: vi.fn(),
  checkSurveyPersonalResponseRead: vi.fn(),
}));
vi.mock('../repo-evidence.js', () => ({
  listDerivedFindingsForSurvey: vi.fn(),
  readApprovedResultExcerpts: vi.fn(),
  readApprovedResultExcerptsPersonal: vi.fn(async () => []),
}));
vi.mock('../repo-read.js', () => ({ findSurvey: vi.fn(), listQuestions: vi.fn() }));
vi.mock('../repo-results.js', () => ({
  readSurveyResultAggregates: vi.fn(),
  readSurveyResultResponseCount: vi.fn(),
}));

const actor: SurveysActor = {
  actor_id: randomUUID(),
  workspace_id: randomUUID(),
  role_level: 'developer',
};
const surveyId = randomUUID();
const date = new Date('2026-01-01T00:00:00.000Z');
const question = (kind: QuestionRow['kind']): QuestionRow => ({
  id: randomUUID(),
  workspace_id: actor.workspace_id,
  survey_id: surveyId,
  kind,
  prompt: kind,
  is_required: false,
  options: [{ key: 'yes', label: 'Yes' }],
  rating_min: 1,
  rating_max: 5,
  rating_low_label: null,
  rating_high_label: null,
  sort_order: 0,
  branch_depth: 0,
  branch_parent_question_id: null,
  branch_parent_depth: null,
  branch_trigger_option_key: null,
  created_at: date,
  updated_at: date,
});
const choice = question('single_choice');
const rating = question('rating');
const comment = question('text');
const questions = [choice, rating, comment];
const approved = {
  approved_excerpt_id: randomUUID(),
  question_id: comment.id,
  redacted_excerpt: 'Approved',
};
const decision = (allow: boolean): Decision =>
  allow ? { allow: true, via: 'role' } : { allow: false, reason: 'no_grant', requestable: null };
const audit = vi.fn();
const deps = {
  db: { transaction: (read: (tx: object) => unknown) => read({}) },
  resolveWorkspaceSettings: async () => ({ survey_anonymity_threshold: 5 }),
  auditService: { record: audit },
} as unknown as SurveysServiceDeps;
const { getSurveyResults } = createSurveyResults(deps);
const { getSurvey } = createSurveyAuthoring(deps);

function seed(status: SurveyRow['status'], protectedIdentity: boolean, count: number) {
  vi.mocked(findSurvey).mockResolvedValue({
    id: surveyId,
    workspace_id: actor.workspace_id,
    display_id: 'S-1',
    type: 'validation',
    status,
    title: 'Survey',
    description: null,
    primary_managed_system_id: randomUUID(),
    analytics_area_id: null,
    operator_actor_id: actor.actor_id,
    responses_identity_protected: protectedIdentity,
    created_by: actor.actor_id,
    opened_at: date,
    closed_at: status === 'closed' ? date : null,
    created_at: date,
    updated_at: date,
  });
  vi.mocked(readSurveyResultResponseCount).mockResolvedValue(count);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(checkSurveyRead).mockResolvedValue(decision(true));
  vi.mocked(checkSurveyPersonalResponseRead).mockResolvedValue(decision(false));
  vi.mocked(checkPermissionRequestTarget).mockResolvedValue({
    decision: decision(false),
    state: 'request_access',
    requestAvailability: 'requestable',
  });
  vi.mocked(listQuestions).mockResolvedValue(questions);
  vi.mocked(listDerivedFindingsForSurvey).mockResolvedValue([]);
});

describe('Survey result visibility', () => {
  it.each([0, 2])('returns the total of %i only for an unprotected Survey', async (count) => {
    vi.mocked(listQuestions).mockResolvedValue([choice]);
    const answerCount = count === 0 ? 0 : 1;
    vi.mocked(readSurveyResultAggregates).mockResolvedValue(
      count === 0 ? [] : [{
        question_id: choice.id,
        question_kind: choice.kind,
        bucket_key: null,
        bucket_count: answerCount,
      }],
    );
    vi.mocked(readApprovedResultExcerpts).mockResolvedValue([]);

    seed('closed', false, count);
    const result = await getSurveyResults(actor, surveyId);
    expect(result).toHaveProperty('response_count', count);
    expect(result.questions[0]).toMatchObject({ answer_count: answerCount });

    seed('closed', true, count);
    expect(await getSurveyResults(actor, surveyId)).not.toHaveProperty('response_count');
    vi.mocked(checkSurveyPersonalResponseRead).mockResolvedValue(decision(true));
    expect(await getSurveyResults(actor, surveyId)).not.toHaveProperty('response_count');
  });

  it.each([1, 5])(
    'separates aggregate and excerpt visibility with a cohort of %i and single-answer buckets',
    async (count) => {
      vi.mocked(readSurveyResultAggregates).mockResolvedValue(
        [
          { question: choice, buckets: [null, 'yes'] },
          { question: rating, buckets: [null, '5'] },
          { question: comment, buckets: [null] },
        ].flatMap(({ question, buckets }) =>
          buckets.map((bucket_key) => ({
            question_id: question.id,
            question_kind: question.kind,
            bucket_key,
            bucket_count: 1,
          })),
        ),
      );
      vi.mocked(readApprovedResultExcerpts).mockResolvedValue([approved]);
      vi.mocked(listDerivedFindingsForSurvey).mockImplementation(async (_db, _ws, _id, eligible) => {
        expect(eligible).toBe(count >= 5);
        return [];
      });

      seed('open', false, count);
      const result = await getSurveyResults(actor, surveyId);
      expect(result.response_state).toBe('visible');
      expect(result.questions).toEqual([
        expect.objectContaining({
          question_id: choice.id,
          answer_count: 1,
          option_buckets: [{ key: 'yes', label: 'Yes', count: 1 }],
        }),
        expect.objectContaining({
          question_id: rating.id,
          answer_count: 1,
          distribution: { low: 0, mid: 0, high: 1 },
        }),
        expect.objectContaining({
          question_id: comment.id,
          answer_count: 1,
          excerpts: [],
          excerpts_suppressed: true,
        }),
      ]);

      seed('open', true, count);
      const protectedResult = await getSurveyResults(actor, surveyId);
      expect(protectedResult.response_state).toBe(count === 1 ? 'below_threshold' : 'visible');
      expect(protectedResult.questions.map((q) => q.visibility)).toEqual([
        'suppressed',
        'suppressed',
        'suppressed',
      ]);
    },
  );

  it.each([
    ['open', false, 0, false, 'none'],
    ['closed', true, 0, true, 'none'],
    ['open', true, 1, false, 'below_threshold'],
    ['closed', true, 1, true, 'visible'],
    ['closed', false, 1, false, 'visible'],
  ] as const)(
    'reports availability for %s with identity protection %s, count %i, and personal access %s',
    async (status, protectedIdentity, count, holder, expected) => {
      seed(status, protectedIdentity, count);
      vi.mocked(checkSurveyPersonalResponseRead).mockResolvedValue(decision(holder));
      const detail = await getSurvey(actor, surveyId);
      expect(surveyDetailDtoSchema.parse(detail).result_availability).toBe(expected);
      expect(detail).not.toHaveProperty('response_count');
      expect(audit).not.toHaveBeenCalled();
    },
  );

  it('omits availability for drafts and denies detail to an actor without survey.read', async () => {
    seed('draft', true, 0);
    expect(await getSurvey(actor, surveyId)).not.toHaveProperty('result_availability');
    seed('open', false, 1);
    vi.mocked(checkSurveyRead).mockResolvedValue(decision(false));
    await expect(getSurvey(actor, surveyId)).rejects.toMatchObject({ code: 'not_found.record' });
  });

  it.each([
    ['allowed', { allow: true, via: 'direct_grant' } as Decision],
    [
      'requestable',
      {
        allow: false,
        reason: 'no_grant',
        requestable: [{ workspace_id: actor.workspace_id }],
      } as Decision,
    ],
    ['blocked', { allow: false, reason: 'explicit_deny', requestable: null } as Decision],
  ] as const)(
    'reports personal_response_access=%s from the personal-response decision (#4037 7-10)',
    async (expected, personalDecision) => {
      seed('open', false, 1);
      vi.mocked(checkSurveyPersonalResponseRead).mockResolvedValue(personalDecision);
      vi.mocked(readSurveyResultAggregates).mockResolvedValue([]);
      vi.mocked(readApprovedResultExcerpts).mockResolvedValue([]);
      const result = await getSurveyResults(actor, surveyId);
      expect(result.personal_response_access).toBe(expected);
    },
  );

  it.each([
    ['active', 'request_access', 'requestable', 'requestable'],
    ['archived', 'blocked_non_requestable', 'none', 'blocked'],
    ['pending', 'pending_request', 'pending', 'blocked'],
  ] as const)('reports whether a request can be made for a %s target', async (target, state, requestAvailability, expected) => {
    seed('open', false, 1);
    const requestableDecision = {
      allow: false,
      reason: 'no_grant',
      requestable: [{ workspace_id: actor.workspace_id }],
    } as const;
    vi.mocked(checkSurveyPersonalResponseRead).mockResolvedValue({ ...requestableDecision, requestable: [...requestableDecision.requestable] });
    vi.mocked(checkPermissionRequestTarget).mockResolvedValue({
      decision: target === 'archived' ? decision(false) : { ...requestableDecision, requestable: [...requestableDecision.requestable] },
      state,
      requestAvailability,
    });
    vi.mocked(readSurveyResultAggregates).mockResolvedValue([]);
    vi.mocked(readApprovedResultExcerpts).mockResolvedValue([]);

    expect((await getSurveyResults(actor, surveyId)).personal_response_access).toBe(expected);
  });
});

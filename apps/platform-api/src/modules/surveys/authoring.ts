import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  type ListSurveysQuery,
  type ListSurveysResponse,
  type RoleLevel,
  type SurveyDetailDto,
  type SurveyDraftDetailDto,
  type SurveyDto,
  type SurveyQuestionDto,
  type SurveyQuestionKind,
  type SurveyRespondentFormDto,
  type SurveyResponseSubmittedDto,
  type SurveyStartingPoint,
  type SurveyType,
  SURVEY_QUESTION_AUDIT_FIELDS,
  surveyCopySourceQuestionSchema,
} from '@ap/feature-shared';
import { SURVEY_STATUSES } from '@ap/feature-shared/enums';
import { sql } from 'drizzle-orm';
import { lockRecoveryCommand } from '../../db/recovery-command-lock.js';
import type { Tx } from '../../db/tx.js';
import { HttpError } from '../../lib/errors.js';
import { assertActiveAnalyticsAreaForManagedSystem } from '../analytics-areas/index.js';
import { lockWorkspaceActor } from '../auth/index.js';
import { lockManagedSystem } from '../managed-systems/index.js';
import {
  actorSurveyReadScope,
  checkSurveyManage,
  checkSurveyPersonalResponseRead,
  checkSurveyRead,
} from './authorization.js';
import {
  type CopySourcesQuery,
  decodeCopySourceCursor,
  listCopySources,
} from './repo-copy-sources.js';
import {
  type QuestionRow,
  type SurveyRow,
  actorCanAnswerSurvey,
  findSurvey,
  listQuestions,
  countSurveys,
  listSurveys,
} from './repo-read.js';
import { readSurveyResultResponseCount } from './repo-results.js';
import {
  type QuestionFields,
  advanceSurveyDraftVersion,
  clearQuestionBranches,
  deleteQuestion,
  insertQuestion,
  insertResponse,
  insertResponseAnswers,
  insertSurvey,
  lockQuestions,
  lockSurvey,
  setSurveyStatus,
  updateQuestion,
  updateQuestionSortOrders,
  updateSurvey,
} from './repo.js';
import { resolveSurveyResultVisibility } from './result-visibility.js';
import type { SurveysActor, SurveysServiceDeps } from './service.js';
import { builtinSurveyTemplates, findBuiltinSurveyTemplate } from './templates.js';

// Draft PUT uses Fastify's 1 MiB JSON limit. Strings serialize to at most 3× their wire bytes,
// and the link can repeat the Survey title. Each question uses at least 71 structural bytes
// to carry its ID, kind and prompt, with fewer than 320 additional bytes for DTO fields and
// defaults. Allow 6× the request plus 4 KiB for Survey and link metadata, including the Task
// title (at most 200 UTF-16 units or 1,200 serialized bytes).
const DRAFT_REPLAY_MAX_BYTES = 6 * 1024 * 1024 + 4 * 1024;

export type CreateSurveyInput = {
  type: SurveyType;
  title: string;
  description?: string;
  primary_managed_system_id: string;
  analytics_area_id?: string;
  operator_actor_id?: string;
  responses_identity_protected: boolean;
  starting_point?: SurveyStartingPoint;
  outcome_task_id?: string;
};
export type QuestionInput = {
  kind: SurveyQuestionKind;
  prompt: string;
  is_required?: boolean;
  options?: Array<{ key: string; label: string }> | null;
  rating_min?: number | null;
  rating_max?: number | null;
  rating_low_label?: string | null;
  rating_high_label?: string | null;
  sort_order?: number;
  branch_parent_question_id?: string | null;
  branch_trigger_option_key?: string | null;
};
export type UpdateSurveyInput = Partial<{
  type: CreateSurveyInput['type'];
  title: string;
  description: string;
  primary_managed_system_id: string;
  analytics_area_id: string;
  operator_actor_id: string;
  responses_identity_protected: boolean;
  outcome_task_id: string | null;
}>;
type SaveDraftInput = {
  title: string;
  description: string | null;
  questions: Array<Omit<QuestionInput, 'sort_order'> & { id: string }>;
  outcome_task_id?: string | null;
};
export type ResponseSubmissionInput = {
  answers: Array<{ question_id: string; value: string | string[] | number }>;
};
const dto = (s: SurveyRow) => ({
  id: s.id,
  workspace_id: s.workspace_id,
  display_id: s.display_id,
  type: s.type,
  status: s.status,
  title: s.title,
  description: s.description,
  primary_managed_system_id: s.primary_managed_system_id,
  analytics_area_id: s.analytics_area_id,
  operator_actor_id: s.operator_actor_id,
  responses_identity_protected: s.responses_identity_protected,
  created_by: s.created_by,
  opened_at: s.opened_at?.toISOString() ?? null,
  closed_at: s.closed_at?.toISOString() ?? null,
  created_at: s.created_at.toISOString(),
  updated_at: s.updated_at.toISOString(),
} satisfies SurveyDto);
const questionDto = (q: QuestionRow) => ({
  id: q.id,
  survey_id: q.survey_id,
  kind: q.kind,
  prompt: q.prompt,
  is_required: q.is_required,
  options: q.options,
  rating_min: q.rating_min,
  rating_max: q.rating_max,
  rating_low_label: q.rating_low_label,
  rating_high_label: q.rating_high_label,
  sort_order: q.sort_order,
  branch_depth: q.branch_depth,
  branch_parent_question_id: q.branch_parent_question_id,
  branch_trigger_option_key: q.branch_trigger_option_key,
} satisfies SurveyQuestionDto);

const dtoWithQuestions = (s: SurveyRow, questions: QuestionRow[]) => ({
  ...dto(s),
  questions: questions.map(questionDto),
} satisfies SurveyDetailDto);
function validateQuestions(rows: QuestionRow[]) {
  const byId = new Map(rows.map((q) => [q.id, q]));
  if (byId.size !== rows.length) validation('question IDs must be unique', ['questions', 'id']);
  const order = new Set<number>();
  for (const q of rows) {
    if (order.has(q.sort_order))
      throw new HttpError('validation.failed', 'question sort_order must be unique', {
        fields: [{ path: ['sort_order'], code: 'duplicate' }],
      });
    order.add(q.sort_order);
    const choice = q.kind === 'single_choice' || q.kind === 'multiple_choice';
    if (choice) {
      if (
        !q.options ||
        q.options.length < 2 ||
        q.options.length > 50 ||
        new Set(q.options.map((x) => x.key)).size !== q.options.length ||
        q.options.some((x) => !x.key || !x.label)
      )
        throw new HttpError('validation.failed', 'choice questions require 2-50 unique options', {
          fields: [{ path: ['options'], code: 'invalid' }],
        });
    } else if (q.options !== null)
      throw new HttpError('validation.failed', 'non-choice questions cannot have options', {
        fields: [{ path: ['options'], code: 'invalid' }],
      });
    if (q.kind === 'rating') {
      if (
        q.rating_min === null ||
        q.rating_max === null ||
        q.rating_min >= q.rating_max ||
        q.rating_min < 0 ||
        q.rating_max > 10
      )
        throw new HttpError('validation.failed', 'rating range invalid', {
          fields: [{ path: ['rating_min'], code: 'invalid' }],
        });
    } else if (
      q.rating_min !== null ||
      q.rating_max !== null ||
      q.rating_low_label !== null ||
      q.rating_high_label !== null
    )
      throw new HttpError('validation.failed', 'only rating questions have rating fields', {
        fields: [{ path: ['kind'], code: 'invalid' }],
      });
    if (q.branch_depth === 1) {
      const parent = q.branch_parent_question_id ? byId.get(q.branch_parent_question_id) : undefined;
      if (
        !parent ||
        parent.kind !== 'single_choice' ||
        parent.branch_depth !== 0 ||
        !parent.options?.some((o) => o.key === q.branch_trigger_option_key)
      )
        throw new HttpError('validation.failed', 'invalid question branch', {
          fields: [{ path: ['branch_parent_question_id'], code: 'invalid' }],
        });
    }
  }
}
function copyDefinitionQuestions(rows: QuestionRow[]) {
  if (!rows.length) validation('source definition is empty', ['starting_point']);
  const definitions = rows.map((q, index) => {
    if (q.sort_order !== index)
      validation('source question order must be dense', ['starting_point']);
    const { survey_id: _surveyId, ...definition } = questionDto(q);
    const parsed = surveyCopySourceQuestionSchema.safeParse(definition);
    if (!parsed.success) validation('invalid source definition', ['starting_point']);
    return definition;
  });
  // Validate shapes before graph rules touch persisted JSON option arrays.
  validateQuestions(rows);
  return definitions;
}
function definitionToken(survey: SurveyRow, rows: QuestionRow[]) {
  return createHash('sha256')
    .update(
      JSON.stringify({
        type: survey.type,
        primary_managed_system_id: survey.primary_managed_system_id,
        questions: copyDefinitionQuestions(rows),
      }),
    )
    .digest('hex');
}
async function requireReadable(
  deps: SurveysServiceDeps,
  tx: Tx,
  actor: SurveysActor,
  s: SurveyRow,
) {
  const r = await checkSurveyRead(deps.checkService, actor, s.primary_managed_system_id, { tx });
  if (!r.allow) throw new HttpError('not_found.record', 'survey not found');
}
async function requireManage(deps: SurveysServiceDeps, tx: Tx, actor: SurveysActor, s: SurveyRow) {
  await requireReadable(deps, tx, actor, s);
  const d = await checkSurveyManage(deps.checkService, actor, s.primary_managed_system_id, { tx });
  if (!d.allow) throw new HttpError('permission.denied', 'survey.manage capability required');
}
function draft(s: SurveyRow) {
  if (s.status !== 'draft')
    throw new HttpError('validation.failed', 'survey questions can only be changed in draft', {
      fields: [{ path: ['status'], code: 'not_draft' }],
    });
}
function assertSurveyVersion(s: SurveyRow, expectedUpdatedAt: string) {
  const currentUpdatedAt = s.updated_at.toISOString();
  if (expectedUpdatedAt !== currentUpdatedAt) {
    throw new HttpError('conflict.stale_write', 'survey updated_at does not match If-Match', {
      current_updated_at: currentUpdatedAt,
    });
  }
}

function questionRow(s: SurveyRow, id: string, n: QuestionFields): QuestionRow {
  return {
    id,
    workspace_id: s.workspace_id,
    survey_id: s.id,
    kind: n.kind,
    prompt: n.prompt,
    is_required: n.isRequired,
    options: n.options,
    rating_min: n.ratingMin,
    rating_max: n.ratingMax,
    rating_low_label: n.ratingLowLabel,
    rating_high_label: n.ratingHighLabel,
    sort_order: n.sortOrder,
    branch_depth: n.branchDepth,
    branch_parent_question_id: n.branchParentQuestionId,
    branch_parent_depth: n.branchParentDepth,
    branch_trigger_option_key: n.branchTriggerOptionKey,
    created_at: s.updated_at,
    updated_at: s.updated_at,
  };
}

function changedQuestionFields(before: QuestionRow, after: QuestionRow) {
  return SURVEY_QUESTION_AUDIT_FIELDS.filter(
    (field) => !isDeepStrictEqual(before[field], after[field]),
  );
}
function normalized(input: QuestionInput, existing?: QuestionRow): QuestionFields {
  const kind = input.kind;
  const choice = kind === 'single_choice' || kind === 'multiple_choice';
  const branchParent =
    input.branch_parent_question_id === undefined
      ? (existing?.branch_parent_question_id ?? null)
      : input.branch_parent_question_id;
  const branchTrigger =
    input.branch_trigger_option_key === undefined
      ? (existing?.branch_trigger_option_key ?? null)
      : input.branch_trigger_option_key;
  const ratingLowLabel =
    input.rating_low_label === undefined
      ? (existing?.rating_low_label ?? null)
      : input.rating_low_label;
  const ratingHighLabel =
    input.rating_high_label === undefined
      ? (existing?.rating_high_label ?? null)
      : input.rating_high_label;
  return {
    kind,
    prompt: input.prompt,
    isRequired: input.is_required ?? existing?.is_required ?? false,
    options: choice ? (input.options ?? existing?.options ?? null) : null,
    ratingMin: kind === 'rating' ? (input.rating_min ?? existing?.rating_min ?? null) : null,
    ratingMax: kind === 'rating' ? (input.rating_max ?? existing?.rating_max ?? null) : null,
    ratingLowLabel: kind === 'rating' ? ratingLowLabel : null,
    ratingHighLabel: kind === 'rating' ? ratingHighLabel : null,
    sortOrder: input.sort_order ?? existing?.sort_order ?? 0,
    branchDepth: branchParent ? 1 : 0,
    branchParentQuestionId: branchParent,
    branchParentDepth: branchParent ? 0 : null,
    branchTriggerOptionKey: branchParent ? branchTrigger : null,
  };
}

function atPosition<T>(rows: T[], position: number, value: T): T[] {
  if (position < 0 || position > rows.length)
    throw new HttpError('validation.failed', 'question sort_order is out of range', {
      fields: [{ path: ['sort_order'], code: 'out_of_range' }],
    });
  return [...rows.slice(0, position), value, ...rows.slice(position)];
}

function compactQuestionOrder(rows: QuestionRow[]): QuestionRow[] {
  return rows.map((question, sort_order) => ({ ...question, sort_order }));
}

function validation(message: string, path: Array<string | number>) {
  throw new HttpError('validation.failed', message, { fields: [{ path, code: 'invalid' }] });
}

function validateResponseAnswers(input: ResponseSubmissionInput, questions: QuestionRow[]) {
  const byId = new Map(questions.map((question) => [question.id, question]));
  const answers = new Map<string, string | string[] | number>();
  for (const [index, answer] of input.answers.entries()) {
    const question = byId.get(answer.question_id);
    if (!question)
      validation('question does not belong to survey', ['answers', index, 'question_id']);
    if (answers.has(answer.question_id))
      validation('duplicate question answer', ['answers', index, 'question_id']);
    answers.set(answer.question_id, answer.value);
  }
  for (const question of questions) {
    const value = answers.get(question.id);
    const active =
      question.branch_depth === 0 ||
      answers.get(question.branch_parent_question_id ?? '') === question.branch_trigger_option_key;
    if (!active && value !== undefined)
      validation('answer submitted for inactive branch', ['answers']);
    if (active && question.is_required && value === undefined)
      validation('required question is unanswered', ['answers']);
  }
  return [...answers.entries()].map(([questionId, rawValue]) => {
    const question = byId.get(questionId);
    if (!question) throw new Error('question disappeared during validation');
    let value: string | string[] | number = rawValue;
    const optionKeys = new Set(question.options?.map((option) => option.key) ?? []);
    if (question.kind === 'single_choice') {
      if (typeof value !== 'string' || !value || !optionKeys.has(value))
        validation('invalid single choice answer', ['answers']);
    } else if (question.kind === 'multiple_choice') {
      if (
        !Array.isArray(value) ||
        !value.length ||
        new Set(value).size !== value.length ||
        value.some((option) => !option || !optionKeys.has(option))
      )
        validation('invalid multiple choice answer', ['answers']);
    } else if (question.kind === 'rating') {
      if (
        typeof value !== 'number' ||
        !Number.isInteger(value) ||
        value < (question.rating_min ?? 0) ||
        value > (question.rating_max ?? 0)
      )
        validation('invalid rating answer', ['answers']);
    } else {
      if (typeof value !== 'string') validation('invalid text answer', ['answers']);
      const text = value as string;
      value = text.trim();
      if (!value || [...value].length > 4000) validation('invalid text answer', ['answers']);
    }
    return { questionId, answerKind: question.kind, value };
  });
}

export function createSurveyAuthoring(deps: SurveysServiceDeps) {
  function recordQuestionCreated(tx: Tx, actor: SurveysActor, q: QuestionRow) {
    return deps.auditService.record(tx, {
      workspace_id: actor.workspace_id,
      actor_id: actor.actor_id,
      event_type: 'survey_question_created',
      subject_type: 'survey_question',
      subject_id: q.id,
      summary: 'Survey question created',
      detail: {
        survey_id: q.survey_id,
        question_id: q.id,
        kind: q.kind,
        branch_depth: q.branch_depth,
        sort_order: q.sort_order,
        ...(q.branch_parent_question_id
          ? { branch_parent_question_id: q.branch_parent_question_id }
          : {}),
      },
    });
  }

  function recordQuestionDeleted(tx: Tx, actor: SurveysActor, q: QuestionRow) {
    return deps.auditService.record(tx, {
      workspace_id: actor.workspace_id,
      actor_id: actor.actor_id,
      event_type: 'survey_question_deleted',
      subject_type: 'survey_question',
      subject_id: q.id,
      summary: 'Survey question deleted',
      detail: {
        survey_id: q.survey_id,
        question_id: q.id,
        kind: q.kind,
        branch_depth: q.branch_depth,
      },
    });
  }

  function recordQuestionUpdated(
    tx: Tx,
    actor: SurveysActor,
    q: QuestionRow,
    changed: ReturnType<typeof changedQuestionFields>,
    orderingChanged: boolean,
  ) {
    return deps.auditService.record(tx, {
      workspace_id: actor.workspace_id,
      actor_id: actor.actor_id,
      event_type: 'survey_question_updated',
      subject_type: 'survey_question',
      subject_id: q.id,
      summary: 'Survey question updated',
      detail: {
        survey_id: q.survey_id,
        question_id: q.id,
        changed_fields: changed,
        ordering_changed: orderingChanged,
      },
    });
  }

  function recordSurveyEdit(
    tx: Tx,
    actor: SurveysActor,
    surveyId: string,
    eventType: 'survey_updated' | 'survey_questions_reordered',
  ) {
    return deps.auditService.record(tx, {
      workspace_id: actor.workspace_id,
      actor_id: actor.actor_id,
      event_type: eventType,
      subject_type: 'survey',
      subject_id: surveyId,
      summary: eventType === 'survey_updated' ? 'Survey updated' : 'Survey questions reordered',
      detail: { survey_id: surveyId },
    });
  }

  async function readOutcomeTaskLink(tx: Tx, actor: SurveysActor, surveyId: string) {
    const links = await deps.entityLinksService.listLinks({
      tx,
      actor,
      endpoint: { type: 'survey', id: surveyId },
      side: 'source',
    });
    return links.find((link) => link.relation_type === 'measures_outcome_of') ?? null;
  }

  async function draftDetail(
    tx: Tx,
    actor: SurveysActor,
    s: SurveyRow,
    questions: QuestionRow[],
  ): Promise<SurveyDraftDetailDto> {
    return {
      ...dtoWithQuestions(s, questions),
      status: 'draft',
      outcome_task_link: s.type === 'outcome' ? await readOutcomeTaskLink(tx, actor, s.id) : null,
    };
  }

  async function saveDraft(a: {
    actor: SurveysActor;
    surveyId: string;
    expectedUpdatedAt: string;
    input: SaveDraftInput;
    idempotency?: { key: string; requestHash: string };
  }) {
    const { input, idempotency } = a;
    const workspaceId = a.actor.workspace_id;
    const actorIdentity = { workspaceId, actorId: a.actor.actor_id };

    async function lockForSave(tx: Tx) {
      const survey = await lockSurvey(tx, workspaceId, a.surveyId);
      if (!survey) throw new HttpError('not_found.record', 'survey not found');
      // A sign-in holding the Actor must be able to insert a grant referencing this System.
      const system = await lockManagedSystem(tx, workspaceId, survey.primary_managed_system_id, 'no key update');
      if (!system) throw new HttpError('not_found.record', 'managed system not found');
      // Wait for the operator's Actor update while allowing grant commands' NO KEY UPDATE lock.
      const current = await lockWorkspaceActor(tx, actorIdentity, 'key share');
      if (!current) throw new HttpError('auth.session_invalid', 'session actor not active');
      const actor: SurveysActor = { workspace_id: workspaceId, actor_id: current.id, role_level: current.role_level };
      await requireManage(deps, tx, actor, survey);
      return { actor, survey, system };
    }

    async function write(tx: Tx, { actor, survey: s, system }: Awaited<ReturnType<typeof lockForSave>>) {
      draft(s);
      assertSurveyVersion(s, a.expectedUpdatedAt);

      // Question mutations serialize on the locked parent Survey.
      const rows = await listQuestions(tx, workspaceId, s.id);
      const previous = new Map(rows.map((q) => [q.id, q]));
      const entries = input.questions.map((question, sortOrder) => {
        const id = question.id.toLowerCase();
        const values = normalized({
          ...question,
          sort_order: sortOrder,
          branch_parent_question_id: question.branch_parent_question_id?.toLowerCase() ?? null,
        });
        const row = questionRow(s, id, values);
        return { row, values, old: previous.get(id) };
      });
      const questions = entries.map(({ row }) => row);
      validateQuestions(questions);
      if (input.outcome_task_id != null && s.type !== 'outcome') {
        validation('only Outcome Surveys may measure a Task', ['outcome_task_id']);
      }
      if (system.archived_at)
        throw new HttpError('conflict.parent_archived', 'managed system archived');

      // Release old branch references before deleting or changing the depth of their parents.
      const nextIds = new Set(questions.map(({ id }) => id));
      const changedBranches = entries
        .filter(({ row, old }) =>
          old?.branch_depth === 1 &&
          (old.branch_parent_question_id !== row.branch_parent_question_id ||
            old.branch_trigger_option_key !== row.branch_trigger_option_key),
        )
        .map(({ row }) => row.id);
      await clearQuestionBranches(tx, workspaceId, changedBranches);
      const deleted = rows.filter((q) => !nextIds.has(q.id));
      for (const q of deleted.sort((left, right) => right.branch_depth - left.branch_depth)) {
        await deleteQuestion(tx, workspaceId, q.id);
        await recordQuestionDeleted(tx, actor, q);
      }
      const writeOrder = [...entries].sort((left, right) => left.row.branch_depth - right.row.branch_depth);
      for (const { row, values, old } of writeOrder) {
        if (!old) {
          const inserted = await insertQuestion(tx, {
            ...values,
            id: row.id,
            workspaceId,
            surveyId: s.id,
          });
          await recordQuestionCreated(tx, actor, inserted);
          continue;
        }
        const changed = changedQuestionFields(old, row);
        if (changed.length === 0) continue;
        const updated = await updateQuestion(tx, workspaceId, row.id, values);
        if (!updated) throw new Error('question lost');
        await recordQuestionUpdated(tx, actor, updated, changed, changed.includes('sort_order'));
      }
      const retainedBefore = rows.filter((q) => nextIds.has(q.id)).map(({ id }) => id);
      const retainedAfter = questions.filter((q) => previous.has(q.id)).map(({ id }) => id);
      if (retainedAfter.some((id, index) => id !== retainedBefore[index])) {
        await recordSurveyEdit(tx, actor, s.id, 'survey_questions_reordered');
      }

      if (input.outcome_task_id !== undefined) {
        await deps.entityLinksService.setSurveyOutcomeTask({
          tx,
          actor,
          surveyId: s.id,
          surveyManagedSystemId: s.primary_managed_system_id,
          taskId: input.outcome_task_id,
        });
      }
      const updated = await updateSurvey(tx, workspaceId, s.id, {
        type: s.type,
        title: input.title,
        description: input.description,
        primaryManagedSystemId: s.primary_managed_system_id,
        analyticsAreaId: s.analytics_area_id,
        operatorActorId: s.operator_actor_id,
        responsesIdentityProtected: s.responses_identity_protected,
      });
      await recordSurveyEdit(tx, actor, s.id, 'survey_updated');
      return draftDetail(tx, actor, updated, questions);
    }

    return deps.db.transaction(async (tx) => {
      if (idempotency === undefined) return write(tx, await lockForSave(tx));
      const result = await deps.idempotencyService.runIdempotent<SurveyDraftDetailDto>(
        tx,
        actorIdentity.actorId,
        idempotency.key,
        idempotency.requestHash,
        async () => ({ status: 200, body: await write(tx, await lockForSave(tx)) }),
        {
          responseBodyMaxBytes: DRAFT_REPLAY_MAX_BYTES,
          beforeReplay: async ({ body }) => {
            const { actor, survey } = await lockForSave(tx);
            const storedLink = body.outcome_task_link;
            if (!storedLink) return;
            const currentLink = await readOutcomeTaskLink(tx, actor, survey.id);
            if (currentLink?.id !== storedLink.id) return { ...body, outcome_task_link: null };
            if (currentLink.visibility_state !== 'allowed') {
              return { ...body, outcome_task_link: currentLink };
            }
          },
        },
      );
      return result.body;
    });
  }

  async function createSurvey(a: {
    actor: SurveysActor;
    input: CreateSurveyInput;
    idempotencyKey: string;
    requestHash: string;
  }) {
    return deps.db.transaction((tx) =>
      deps.idempotencyService.runIdempotent<SurveyDto>(
        tx,
        a.actor.actor_id,
        a.idempotencyKey,
        a.requestHash,
        async () => {
          // Match the source-authoring lock order (Survey before Managed System).
          const lockedSource =
            a.input.starting_point?.kind === 'existing_survey'
              ? await lockSurvey(tx, a.actor.workspace_id, a.input.starting_point.survey_id)
              : null;
          const m = await lockManagedSystem(
            tx,
            a.actor.workspace_id,
            a.input.primary_managed_system_id,
          );
          if (!m) throw new HttpError('not_found.record', 'managed system not found');
          if (m.archived_at)
            throw new HttpError('conflict.parent_archived', 'managed system archived');
          const manage = await checkSurveyManage(deps.checkService, a.actor, m.id, { tx });
          if (!manage.allow)
            throw new HttpError('permission.denied', 'survey.manage capability required');
          if (a.input.outcome_task_id != null && a.input.type !== 'outcome') {
            throw new HttpError('validation.failed', 'only Outcome Surveys may measure a Task', {
              fields: [{ path: ['outcome_task_id'], code: 'invalid' }],
            });
          }
          if (a.input.analytics_area_id) {
            await assertActiveAnalyticsAreaForManagedSystem(
              tx,
              a.actor.workspace_id,
              m.id,
              a.input.analytics_area_id,
              {
                onInvalid: () =>
                  new HttpError(
                    'validation.failed',
                    'analytics area must be active and belong to managed system',
                    { fields: [{ path: ['analytics_area_id'], code: 'out_of_scope' }] },
                  ),
              },
            );
          }
          const operator =
            a.input.operator_actor_id ?? m.default_survey_operator_actor_id ?? a.actor.actor_id;
          const resolution = a.input.operator_actor_id
            ? 'explicit'
            : m.default_survey_operator_actor_id
              ? 'managed_system_default'
              : 'creator';
          const op = await tx.execute<{ id: string; role_level: RoleLevel }>(
            sql`select id,role_level from core.actors where id=${operator} and workspace_id=${a.actor.workspace_id} for update`,
          );
          if (!op.rows[0])
            throw new HttpError('validation.failed', 'operator must be in workspace', {
              fields: [{ path: ['operator_actor_id'], code: 'invalid' }],
            });
          const opDecision = await checkSurveyManage(
            deps.checkService,
            {
              actor_id: operator,
              workspace_id: a.actor.workspace_id,
              role_level: op.rows[0].role_level,
            },
            m.id,
            { tx },
          );
          if (!opDecision.allow)
            throw new HttpError('validation.failed', 'operator requires survey.manage', {
              fields: [{ path: ['operator_actor_id'], code: 'permission_denied' }],
            });
          const startingPoint = a.input.starting_point;
          const template =
            startingPoint?.kind === 'builtin'
              ? findBuiltinSurveyTemplate(startingPoint.template_id, startingPoint.version)
              : undefined;
          if (startingPoint?.kind === 'builtin' && !template)
            validation('unknown built-in template or version', ['starting_point']);
          if (template && template.type !== a.input.type)
            validation('type must match starting template', ['type']);
          let sourceQuestions: QuestionRow[] = [];
          if (startingPoint?.kind === 'existing_survey') {
            const source = lockedSource;
            if (!source) throw new HttpError('not_found.record', 'survey not found');
            await requireManage(deps, tx, a.actor, source);
            if (source.primary_managed_system_id !== m.id || source.type !== a.input.type)
              validation('source system and type must match target', ['starting_point']);
            if (!SURVEY_STATUSES.includes(source.status))
              validation('source status is not eligible', ['starting_point']);
            sourceQuestions = await lockQuestions(tx, a.actor.workspace_id, source.id);
            const token = definitionToken(source, sourceQuestions);
            if (token !== startingPoint.definition_token)
              throw new HttpError('conflict.stale_write', 'source definition changed');
          }
          const s = await insertSurvey(tx, {
            workspaceId: a.actor.workspace_id,
            type: a.input.type,
            title: a.input.title,
            description: a.input.description ?? null,
            primaryManagedSystemId: m.id,
            analyticsAreaId: a.input.analytics_area_id ?? null,
            operatorActorId: operator,
            responsesIdentityProtected: a.input.responses_identity_protected,
            createdBy: a.actor.actor_id,
          });
          if (a.input.outcome_task_id != null) {
            await deps.entityLinksService.setSurveyOutcomeTask({
              actor: a.actor,
              tx,
              surveyId: s.id,
              surveyManagedSystemId: m.id,
              taskId: a.input.outcome_task_id,
            });
          }
          const questions: QuestionRow[] = [];
          const parentIds = new Map<string, string>();
          const definitions = sourceQuestions.length
            ? [...sourceQuestions].sort(
                (a, b) => a.branch_depth - b.branch_depth || a.sort_order - b.sort_order,
              )
            : (template?.questions ?? []);
          for (const definition of definitions) {
            const input: QuestionInput =
              'id' in definition
                ? {
                    kind: definition.kind,
                    prompt: definition.prompt,
                    is_required: definition.is_required,
                    sort_order: definition.sort_order,
                    ...(definition.options !== null ? { options: definition.options } : {}),
                    ...(definition.rating_min !== null
                      ? { rating_min: definition.rating_min }
                      : {}),
                    ...(definition.rating_max !== null
                      ? { rating_max: definition.rating_max }
                      : {}),
                    rating_low_label: definition.rating_low_label,
                    rating_high_label: definition.rating_high_label,
                    branch_parent_question_id: definition.branch_parent_question_id
                      ? (parentIds.get(definition.branch_parent_question_id) ?? null)
                      : null,
                    branch_trigger_option_key: definition.branch_trigger_option_key,
                  }
                : definition;
            if (
              'id' in definition &&
              definition.branch_parent_question_id &&
              !input.branch_parent_question_id
            )
              validation('source branch parent is missing', ['starting_point']);
            const q = await insertQuestion(tx, {
              workspaceId: a.actor.workspace_id,
              surveyId: s.id,
              ...normalized(input),
            });
            questions.push(q);
            if ('id' in definition) parentIds.set(definition.id, q.id);
            await recordQuestionCreated(tx, a.actor, q);
          }
          validateQuestions(questions);
          await deps.auditService.record(tx, {
            workspace_id: a.actor.workspace_id,
            actor_id: a.actor.actor_id,
            event_type: 'survey_created',
            subject_type: 'survey',
            subject_id: s.id,
            summary: 'Survey created',
            detail: {
              survey_id: s.id,
              display_id: s.display_id,
              survey_type: s.type,
              primary_managed_system_id: s.primary_managed_system_id,
              analytics_area_id: s.analytics_area_id,
              operator_actor_id: operator,
              operator_resolution: resolution,
              responses_identity_protected: s.responses_identity_protected,
              ...(startingPoint
                ? {
                    starting_point:
                      startingPoint.kind === 'existing_survey'
                        ? { kind: startingPoint.kind, survey_id: startingPoint.survey_id }
                        : startingPoint,
                    question_count: questions.length,
                  }
                : {}),
            },
          });
          return { status: 201, body: dto(s) };
        },
        {
          beforeReplay: async ({ body }) => {
            const survey = await findSurvey(tx, a.actor.workspace_id, body.id);
            if (!survey) throw new HttpError('not_found.record', 'survey not found');
            await requireReadable(deps, tx, a.actor, survey);
          },
        },
      ),
    );
  }
  async function getSurveyTemplates(actor: SurveysActor, managedSystemId: string) {
    return deps.db.transaction(async (tx) => {
      const system = await lockManagedSystem(tx, actor.workspace_id, managedSystemId);
      if (!system) throw new HttpError('not_found.record', 'managed system not found');
      if (system.archived_at)
        throw new HttpError('conflict.parent_archived', 'managed system archived');
      const manage = await checkSurveyManage(deps.checkService, actor, system.id, { tx });
      if (!manage.allow)
        throw new HttpError('permission.denied', 'survey.manage capability required');
      return builtinSurveyTemplates();
    });
  }
  async function getSurveyCopySources(actor: SurveysActor, query: CopySourcesQuery) {
    // Parse even for denied/empty scopes; malformed cursors are never accepted.
    if (query.cursor) decodeCopySourceCursor(query.cursor);
    return deps.db.transaction(async (tx) => {
      const system = await lockManagedSystem(tx, actor.workspace_id, query.managed_system_id);
      if (!system) throw new HttpError('not_found.record', 'managed system not found');
      if (system.archived_at)
        throw new HttpError('conflict.parent_archived', 'managed system archived');
      const read = await checkSurveyRead(deps.checkService, actor, system.id, { tx });
      if (!read.allow) throw new HttpError('not_found.record', 'survey not found');
      const manage = await checkSurveyManage(deps.checkService, actor, system.id, { tx });
      if (!manage.allow)
        throw new HttpError('permission.denied', 'survey.manage capability required');
      return listCopySources(tx, actor.workspace_id, query);
    });
  }
  async function getSurveyCopySource(actor: SurveysActor, surveyId: string) {
    return deps.db.transaction(
      async (tx) => {
        const source = await findSurvey(tx, actor.workspace_id, surveyId);
        if (!source) throw new HttpError('not_found.record', 'survey not found');
        await requireManage(deps, tx, actor, source);
        const system = await lockManagedSystem(
          tx,
          actor.workspace_id,
          source.primary_managed_system_id,
        );
        if (!system) throw new HttpError('not_found.record', 'managed system not found');
        if (system.archived_at)
          throw new HttpError('conflict.parent_archived', 'managed system archived');
        const rows = await listQuestions(tx, actor.workspace_id, source.id);
        return {
          survey_id: source.id,
          display_id: source.display_id,
          title: source.title,
          type: source.type,
          definition_token: definitionToken(source, rows),
          questions: copyDefinitionQuestions(rows),
        };
      },
      { isolationLevel: 'repeatable read' },
    );
  }
  async function mutateQuestion(
    mode: 'create' | 'update' | 'delete',
    a: {
      actor: SurveysActor;
      surveyId: string;
      questionId?: string;
      input?: QuestionInput;
      idempotencyKey: string;
      requestHash: string;
    },
  ) {
    return deps.db.transaction((tx) =>
      deps.idempotencyService.runIdempotent<SurveyQuestionDto | { deleted: true; id: string }>(
        tx,
        a.actor.actor_id,
        a.idempotencyKey,
        a.requestHash,
        async () => {
          const s = await lockSurvey(tx, a.actor.workspace_id, a.surveyId);
          if (!s) throw new HttpError('not_found.record', 'survey not found');
          await requireManage(deps, tx, a.actor, s);
          draft(s);
          const rows = await lockQuestions(tx, a.actor.workspace_id, s.id);
          const old = a.questionId ? rows.find((q) => q.id === a.questionId) : undefined;
          if (a.questionId && !old) throw new HttpError('not_found.record', 'question not found');
          if (mode === 'delete') {
            if (!old) throw new HttpError('not_found.record', 'question not found');
            if (rows.some((q) => q.branch_parent_question_id === old.id))
              throw new HttpError('validation.failed', 'question has branches', {
                fields: [{ path: ['question_id'], code: 'referenced' }],
              });
            const candidate = compactQuestionOrder(rows.filter((q) => q.id !== old.id));
            validateQuestions(candidate);
            await deleteQuestion(tx, a.actor.workspace_id, old.id);
            await updateQuestionSortOrders(
              tx,
              a.actor.workspace_id,
              candidate
                .filter(
                  (question) =>
                    question.sort_order !== rows.find((q) => q.id === question.id)?.sort_order,
                )
                .map((question) => ({ id: question.id, sortOrder: question.sort_order })),
            );
            await advanceSurveyDraftVersion(tx, a.actor.workspace_id, s.id);
            await recordQuestionDeleted(tx, a.actor, old);
            return { status: 200, body: { deleted: true, id: old.id } };
          }
          if (!a.input) throw new Error('question input missing');
          if (mode === 'update' && !old)
            throw new HttpError('not_found.record', 'question not found');
          const n = normalized(a.input, old);
          const drafted = questionRow(s, old?.id ?? 'new', n);
          const position =
            a.input.sort_order ?? (mode === 'create' ? rows.length : (old?.sort_order ?? 0));
          const withoutTarget = mode === 'create' ? rows : rows.filter((q) => q.id !== old?.id);
          const candidate = compactQuestionOrder(atPosition(withoutTarget, position, drafted));
          validateQuestions(candidate);
          await advanceSurveyDraftVersion(tx, a.actor.workspace_id, s.id);
          const orderingChanged = candidate.some(
            (question) =>
              question.sort_order !== rows.find((q) => q.id === question.id)?.sort_order,
          );
          const shifted = candidate
            .filter(
              (question) =>
                question.id !== 'new' &&
                question.sort_order !== rows.find((q) => q.id === question.id)?.sort_order,
            )
            .map((question) => ({ id: question.id, sortOrder: question.sort_order }));
          if (mode === 'create') {
            await updateQuestionSortOrders(tx, a.actor.workspace_id, shifted);
            const q = await insertQuestion(tx, {
              workspaceId: a.actor.workspace_id,
              surveyId: s.id,
              ...n,
              sortOrder: candidate.find((question) => question.id === 'new')?.sort_order ?? 0,
            });
            await recordQuestionCreated(tx, a.actor, q);
            return { status: 201, body: questionDto(q) };
          }
          if (!old) throw new HttpError('not_found.record', 'question not found');
          const updated = candidate.find((question) => question.id === old.id);
          if (!updated) throw new Error('question lost from candidate');
          const changed = changedQuestionFields(old, updated);
          if (!changed.length && !orderingChanged) return { status: 200, body: questionDto(old) };
          await updateQuestionSortOrders(tx, a.actor.workspace_id, shifted);
          const q = await updateQuestion(tx, a.actor.workspace_id, old.id, {
            ...n,
            sortOrder: updated.sort_order,
          });
          if (!q) throw new Error('question lost');
          await recordQuestionUpdated(tx, a.actor, q, changed, orderingChanged);
          return { status: 200, body: questionDto(q) };
        },
        {
          beforeReplay: async () => {
            const survey = await findSurvey(tx, a.actor.workspace_id, a.surveyId);
            if (!survey) throw new HttpError('not_found.record', 'survey not found');
            await requireReadable(deps, tx, a.actor, survey);
          },
        },
      ),
    );
  }
  async function updateSurveyFields(a: {
    actor: SurveysActor;
    surveyId: string;
    input: UpdateSurveyInput;
    idempotencyKey: string;
    requestHash: string;
  }) {
    return deps.db.transaction((tx) =>
      deps.idempotencyService.runIdempotent<SurveyDto>(
        tx,
        a.actor.actor_id,
        a.idempotencyKey,
        a.requestHash,
        async () => {
          const s = await lockSurvey(tx, a.actor.workspace_id, a.surveyId);
          if (!s) throw new HttpError('not_found.record', 'survey not found');
          await requireManage(deps, tx, a.actor, s);
          draft(s);
          const hasOutcomeTaskId = Object.prototype.hasOwnProperty.call(
            a.input,
            'outcome_task_id',
          );
          const nextType = a.input.type ?? s.type;
          const nextManagedSystemId =
            a.input.primary_managed_system_id ?? s.primary_managed_system_id;
          const currentOutcomeTask = await deps.entityLinksService.getSurveyOutcomeTask({
            tx,
            workspaceId: a.actor.workspace_id,
            surveyId: s.id,
          });
          if (hasOutcomeTaskId && a.input.outcome_task_id != null && nextType !== 'outcome') {
            throw new HttpError('validation.failed', 'only Outcome Surveys may measure a Task', {
              fields: [{ path: ['outcome_task_id'], code: 'invalid' }],
            });
          }
          if (currentOutcomeTask && !hasOutcomeTaskId) {
            if (nextType !== 'outcome') {
              throw new HttpError('validation.failed', 'clear the measured Task before changing type', {
                fields: [{ path: ['outcome_task_id'], code: 'invalid' }],
              });
            }
            if (nextManagedSystemId !== s.primary_managed_system_id) {
              throw new HttpError('validation.failed', 'replace the measured Task for this system', {
                fields: [{ path: ['outcome_task_id'], code: 'managed_system_mismatch' }],
              });
            }
          }
          const primaryManagedSystemId =
            a.input.primary_managed_system_id ?? s.primary_managed_system_id;
          const m = await lockManagedSystem(tx, a.actor.workspace_id, primaryManagedSystemId);
          if (!m) throw new HttpError('not_found.record', 'managed system not found');
          if (m.archived_at)
            throw new HttpError('conflict.parent_archived', 'managed system archived');
          if (primaryManagedSystemId !== s.primary_managed_system_id) {
            const targetManage = await checkSurveyManage(deps.checkService, a.actor, m.id, {
              tx,
            });
            if (!targetManage.allow)
              throw new HttpError('permission.denied', 'survey.manage capability required');
          }
          const analyticsAreaId = a.input.analytics_area_id ?? s.analytics_area_id;
          if (analyticsAreaId) {
            await assertActiveAnalyticsAreaForManagedSystem(
              tx,
              a.actor.workspace_id,
              m.id,
              analyticsAreaId,
              {
                onInvalid: () =>
                  new HttpError(
                    'validation.failed',
                    'analytics area must be active and belong to managed system',
                    { fields: [{ path: ['analytics_area_id'], code: 'out_of_scope' }] },
                  ),
              },
            );
          }
          const operatorActorId = a.input.operator_actor_id ?? s.operator_actor_id;
          if (a.input.operator_actor_id || primaryManagedSystemId !== s.primary_managed_system_id) {
            const operator = await tx.execute<{
              id: string;
              role_level: RoleLevel;
            }>(
              sql`select id,role_level from core.actors where id=${operatorActorId} and workspace_id=${a.actor.workspace_id} for update`,
            );
            if (!operator.rows[0])
              throw new HttpError('validation.failed', 'operator must be in workspace', {
                fields: [{ path: ['operator_actor_id'], code: 'invalid' }],
              });
            const operatorManage = await checkSurveyManage(
              deps.checkService,
              { ...a.actor, actor_id: operatorActorId, role_level: operator.rows[0].role_level },
              m.id,
              { tx },
            );
            if (!operatorManage.allow)
              throw new HttpError('validation.failed', 'operator requires survey.manage', {
                fields: [{ path: ['operator_actor_id'], code: 'permission_denied' }],
              });
          }
          const updated = await updateSurvey(tx, a.actor.workspace_id, s.id, {
            type: nextType,
            title: a.input.title ?? s.title,
            description: a.input.description ?? s.description,
            primaryManagedSystemId,
            analyticsAreaId,
            operatorActorId,
            responsesIdentityProtected:
              a.input.responses_identity_protected ?? s.responses_identity_protected,
          });
          if (hasOutcomeTaskId) {
            await deps.entityLinksService.setSurveyOutcomeTask({
              actor: a.actor,
              tx,
              surveyId: s.id,
              surveyManagedSystemId: primaryManagedSystemId,
              taskId: a.input.outcome_task_id ?? null,
            });
          }
          await recordSurveyEdit(tx, a.actor, s.id, 'survey_updated');
          return { status: 200, body: dto(updated) };
        },
        {
          beforeReplay: async () => {
            const survey = await findSurvey(tx, a.actor.workspace_id, a.surveyId);
            if (!survey) throw new HttpError('not_found.record', 'survey not found');
            await requireReadable(deps, tx, a.actor, survey);
          },
        },
      ),
    );
  }
  async function reorderQuestions(a: {
    actor: SurveysActor;
    surveyId: string;
    questionIds: string[];
    idempotencyKey: string;
    requestHash: string;
  }) {
    return deps.db.transaction((tx) =>
      deps.idempotencyService.runIdempotent<SurveyDetailDto>(
        tx,
        a.actor.actor_id,
        a.idempotencyKey,
        a.requestHash,
        async () => {
          const s = await lockSurvey(tx, a.actor.workspace_id, a.surveyId);
          if (!s) throw new HttpError('not_found.record', 'survey not found');
          await requireManage(deps, tx, a.actor, s);
          draft(s);
          const questions = await lockQuestions(tx, a.actor.workspace_id, s.id);
          const questionIds = new Set(a.questionIds);
          if (
            questionIds.size !== a.questionIds.length ||
            questionIds.size !== questions.length ||
            questions.some((question) => !questionIds.has(question.id))
          )
            throw new HttpError(
              'validation.failed',
              'question_ids must list every survey question once',
              {
                fields: [{ path: ['question_ids'], code: 'invalid' }],
              },
            );
          await updateQuestionSortOrders(
            tx,
            a.actor.workspace_id,
            a.questionIds.map((id, sortOrder) => ({ id, sortOrder })),
          );
          const updated = await advanceSurveyDraftVersion(tx, a.actor.workspace_id, s.id);
          await recordSurveyEdit(tx, a.actor, s.id, 'survey_questions_reordered');
          return {
            status: 200,
            body: dtoWithQuestions(updated, await listQuestions(tx, a.actor.workspace_id, s.id)),
          };
        },
        {
          beforeReplay: async () => {
            const survey = await findSurvey(tx, a.actor.workspace_id, a.surveyId);
            if (!survey) throw new HttpError('not_found.record', 'survey not found');
            await requireReadable(deps, tx, a.actor, survey);
          },
        },
      ),
    );
  }
  async function transition(
    target: 'open' | 'closed',
    a: {
      actor: SurveysActor;
      surveyId: string;
      expectedUpdatedAt?: string;
      idempotencyKey: string;
      requestHash: string;
    },
  ) {
    return deps.db.transaction(async (tx) => {
      await lockRecoveryCommand(tx, a.actor.workspace_id);
      return deps.idempotencyService.runIdempotent<SurveyDto>(
        tx,
        a.actor.actor_id,
        a.idempotencyKey,
        a.requestHash,
        async () => {
          const recovery = await deps.recoveryRecorder?.capture(tx, a.actor.workspace_id, [
            { type: 'survey', id: a.surveyId },
          ]);
          const s = await lockSurvey(tx, a.actor.workspace_id, a.surveyId);
          if (!s) throw new HttpError('not_found.record', 'survey not found');
          await requireManage(deps, tx, a.actor, s);
          if (target === 'open' && a.expectedUpdatedAt !== undefined) {
            assertSurveyVersion(s, a.expectedUpdatedAt);
          }
          if (target === 'open' && s.status === 'open') return { status: 200, body: dto(s) };
          if (
            (target === 'open' && s.status !== 'draft') ||
            (target === 'closed' && s.status !== 'open')
          )
            throw new HttpError('validation.failed', 'invalid survey transition', {
              fields: [{ path: ['status'], code: 'invalid_transition' }],
            });
          const qs = await lockQuestions(tx, a.actor.workspace_id, s.id);
          if (target === 'open') {
            if (!qs.length)
              throw new HttpError('validation.failed', 'survey requires a question', {
                fields: [{ path: ['questions'], code: 'required' }],
              });
            validateQuestions(qs);
          }
          const updated = await setSurveyStatus(tx, a.actor.workspace_id, s.id, target);
          await deps.auditService.record(tx, {
            workspace_id: a.actor.workspace_id,
            actor_id: a.actor.actor_id,
            event_type: target === 'open' ? 'survey_opened' : 'survey_closed',
            subject_type: 'survey',
            subject_id: s.id,
            summary: target === 'open' ? 'Survey opened' : 'Survey closed',
            detail:
              target === 'open'
                ? { survey_id: s.id, display_id: s.display_id, question_count: qs.length }
                : { survey_id: s.id, display_id: s.display_id },
          });
          if (recovery)
            await deps.recoveryRecorder?.finish(tx, recovery, a.actor.actor_id, 'transitionSurvey');
          return { status: 200, body: dto(updated) };
        },
        {
          beforeReplay: async () => {
            const survey = await findSurvey(tx, a.actor.workspace_id, a.surveyId);
            if (!survey) throw new HttpError('not_found.record', 'survey not found');
            await requireReadable(deps, tx, a.actor, survey);
          },
        },
      );
    });
  }
  async function getSurvey(
    actor: SurveysActor,
    id: string,
  ): Promise<SurveyDetailDto | SurveyDraftDetailDto> {
    return deps.db.transaction(
      async (tx) => {
        const s = await findSurvey(tx, actor.workspace_id, id);
        if (!s) throw new HttpError('not_found.record', 'survey not found');
        await requireReadable(deps, tx, actor, s);
        const questions = await listQuestions(tx, actor.workspace_id, id);
        if (s.status === 'draft') return draftDetail(tx, actor, s, questions);

        const [settings, count, personal] = await Promise.all([
          deps.resolveWorkspaceSettings(tx, actor.workspace_id),
          readSurveyResultResponseCount(tx, actor.workspace_id, id),
          checkSurveyPersonalResponseRead(deps.checkService, actor, s.primary_managed_system_id, {
            tx,
          }),
        ]);
        const { responseState } = resolveSurveyResultVisibility({
          responseCount: count,
          anonymityThreshold: settings.survey_anonymity_threshold,
          identityProtected: s.responses_identity_protected,
          holder: personal.allow,
        });
        return { ...dtoWithQuestions(s, questions), result_availability: responseState };
      },
      { isolationLevel: 'repeatable read' },
    );
  }
  async function getRespondentForm(actor: SurveysActor, id: string): Promise<SurveyRespondentFormDto> {
    const survey = await findSurvey(deps.db, actor.workspace_id, id);
    if (!survey) throw new HttpError('not_found.record', 'survey not found');
    if (survey.status !== 'open')
      throw new HttpError('conflict.survey_not_open', 'survey is not open');
    if (
      !(await actorCanAnswerSurvey(deps.db, {
        workspaceId: actor.workspace_id,
        actorId: actor.actor_id,
        surveyId: survey.id,
      }))
    )
      throw new HttpError(
        'conflict.survey_response_already_submitted',
        'survey response already submitted',
      );
    const questions = await listQuestions(deps.db, actor.workspace_id, id);
    return {
      survey: {
        id: survey.id,
        title: survey.title,
        type: survey.type,
        identity_protected: survey.responses_identity_protected,
        description: survey.description,
      },
      questions: questions.map((question) => ({
        id: question.id,
        kind: question.kind,
        prompt: question.prompt,
        is_required: question.is_required,
        sort_order: question.sort_order,
        options: question.options,
        rating_min: question.rating_min,
        rating_max: question.rating_max,
        rating_low_label: question.rating_low_label,
        rating_high_label: question.rating_high_label,
        branch_parent_question_id: question.branch_parent_question_id,
        branch_trigger_option_key: question.branch_trigger_option_key,
      })),
    };
  }
  async function submitResponse(a: {
    actor: SurveysActor;
    surveyId: string;
    input: ResponseSubmissionInput;
    idempotencyKey: string;
    requestHash: string;
  }) {
    return deps.db.transaction((tx) =>
      deps.idempotencyService.runIdempotent<SurveyResponseSubmittedDto>(
        tx,
        a.actor.actor_id,
        a.idempotencyKey,
        a.requestHash,
        async () => {
          const survey = await lockSurvey(tx, a.actor.workspace_id, a.surveyId);
          if (!survey) throw new HttpError('not_found.record', 'survey not found');
          if (survey.status !== 'open')
            throw new HttpError('conflict.survey_not_open', 'survey is not open');
          const answers = validateResponseAnswers(
            a.input,
            await lockQuestions(tx, a.actor.workspace_id, survey.id),
          );
          const id = randomUUID();
          const submittedAt = new Date();
          if (
            !(await insertResponse(tx, {
              id,
              workspaceId: a.actor.workspace_id,
              surveyId: survey.id,
              respondentActorId: a.actor.actor_id,
              identityProtected: survey.responses_identity_protected,
              submittedAt,
            }))
          )
            throw new HttpError(
              'conflict.survey_response_already_submitted',
              'survey response already submitted',
            );
          await insertResponseAnswers(tx, {
            workspaceId: a.actor.workspace_id,
            surveyId: survey.id,
            responseId: id,
            answers,
          });
          const body = {
            id,
            survey_id: survey.id,
            submitted_at: submittedAt.toISOString(),
            identity_protected: survey.responses_identity_protected,
          };
          await deps.auditService.record(tx, {
            workspace_id: a.actor.workspace_id,
            actor_id: a.actor.actor_id,
            event_type: 'survey_response_submitted',
            subject_type: 'survey_response',
            subject_id: id,
            summary: 'Survey response submitted',
            detail: {
              survey_id: survey.id,
              response_id: id,
              question_count: answers.length,
              identity_protected: survey.responses_identity_protected,
            },
          });
          return { status: 201, body };
        },
      ),
    );
  }
  async function listSurvey(
    actor: SurveysActor,
    managedSystemId?: string,
    filters: ListSurveysQuery = {},
  ): Promise<ListSurveysResponse> {
    const scope = await actorSurveyReadScope(deps.db, deps.checkService, actor);
    return (await listSurveys(deps.db, actor.workspace_id, scope, managedSystemId, filters)).map(
      (s) => dto(s),
    );
  }

  return {
    createSurvey,
    saveDraft,
    getSurveyTemplates,
    getSurveyCopySources,
    getSurveyCopySource,
    updateSurveyFields,
    reorderQuestions,
    createQuestion: (a: Parameters<typeof mutateQuestion>[1]) => mutateQuestion('create', a),
    updateQuestion: (a: Parameters<typeof mutateQuestion>[1]) => mutateQuestion('update', a),
    deleteQuestion: (a: Parameters<typeof mutateQuestion>[1]) => mutateQuestion('delete', a),
    openSurvey: (a: Parameters<typeof transition>[1]) => transition('open', a),
    closeSurvey: (a: Parameters<typeof transition>[1]) => transition('closed', a),
    getSurvey,
    getRespondentForm,
    listSurvey,
    async countSurvey(actor: SurveysActor, managedSystemId?: string) {
      const scope = await actorSurveyReadScope(deps.db, deps.checkService, actor);
      return countSurveys(deps.db, actor.workspace_id, scope, managedSystemId);
    },
    submitResponse,
  };
}

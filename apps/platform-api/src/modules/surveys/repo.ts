import type { DisplayCounterEntityType } from '@ap/feature-shared/enums';
import { sql } from 'drizzle-orm';
import { stateLiteral } from '../../db/schema/check-values.js';
import type { surveyQuestions, surveyResponseAnswers, surveys } from '../../db/schema/survey.js';
import type { Tx } from '../../db/tx.js';
import { HttpError } from '../../lib/errors.js';
import { type QuestionRow, type SurveyRow, mapQuestion, mapSurvey } from './repo-read.js';

// The raw writes supply every field here, including explicit nulls for nullable columns.
type SurveyFields = Pick<
  typeof surveys.$inferSelect,
  | 'type'
  | 'title'
  | 'description'
  | 'primaryManagedSystemId'
  | 'analyticsAreaId'
  | 'operatorActorId'
  | 'responsesIdentityProtected'
>;
type NewSurvey = SurveyFields & Pick<typeof surveys.$inferInsert, 'workspaceId' | 'createdBy'>;

export type QuestionFields = Pick<
  typeof surveyQuestions.$inferSelect,
  | 'kind'
  | 'prompt'
  | 'isRequired'
  | 'ratingMin'
  | 'ratingMax'
  | 'ratingLowLabel'
  | 'ratingHighLabel'
  | 'sortOrder'
  | 'branchDepth'
  | 'branchParentQuestionId'
  | 'branchParentDepth'
  | 'branchTriggerOptionKey'
> & { options: QuestionRow['options'] };
type NewQuestion = QuestionFields &
  Pick<typeof surveyQuestions.$inferInsert, 'id' | 'workspaceId' | 'surveyId'>;
type SurveyTransitionStatus = Extract<typeof surveys.$inferSelect.status, 'open' | 'closed'>;

const surveyCols = sql`id, workspace_id, display_id, type, status, title, description, primary_managed_system_id, analytics_area_id, operator_actor_id, responses_identity_protected, created_by, opened_at, closed_at, created_at, updated_at`;
export async function lockSurvey(
  tx: Tx,
  workspaceId: string,
  id: string,
): Promise<SurveyRow | null> {
  const x = await tx.execute<Record<string, unknown>>(
    sql`select ${surveyCols} from survey.surveys where workspace_id=${workspaceId} and id=${id} for update`,
  );
  return x.rows[0] ? mapSurvey(x.rows[0]) : null;
}
export async function lockQuestions(
  tx: Tx,
  workspaceId: string,
  surveyId: string,
): Promise<QuestionRow[]> {
  const x = await tx.execute<Record<string, unknown>>(
    sql`select id,workspace_id,survey_id,kind,prompt,is_required,options,rating_min,rating_max,rating_low_label,rating_high_label,sort_order,branch_depth,branch_parent_question_id,branch_parent_depth,branch_trigger_option_key,created_at,updated_at from survey.survey_questions where workspace_id=${workspaceId} and survey_id=${surveyId} order by sort_order,id for update`,
  );
  return x.rows.map(mapQuestion);
}
export async function insertSurvey(tx: Tx, input: NewSurvey): Promise<SurveyRow> {
  const d = await tx.execute<{ v: string }>(
    sql`select core.next_display_id(${input.workspaceId}, ${stateLiteral<DisplayCounterEntityType>('survey')}) v`,
  );
  const display = d.rows[0]?.v;
  if (!display) throw new Error('next_display_id returned empty');
  const x = await tx.execute<Record<string, unknown>>(
    sql`insert into survey.surveys (workspace_id,display_id,type,title,description,primary_managed_system_id,analytics_area_id,operator_actor_id,responses_identity_protected,created_by) values (${input.workspaceId},${display},${input.type},${input.title},${input.description},${input.primaryManagedSystemId},${input.analyticsAreaId},${input.operatorActorId},${input.responsesIdentityProtected},${input.createdBy}) returning ${surveyCols}`,
  );
  if (!x.rows[0]) throw new Error('insert survey failed');
  return mapSurvey(x.rows[0]);
}
export async function insertQuestion(tx: Tx, input: NewQuestion): Promise<QuestionRow> {
  const options = input.options == null ? null : JSON.stringify(input.options);
  const id = input.id === undefined ? sql`default` : sql`${input.id}`;
  const conflict = input.id === undefined ? sql.empty() : sql`on conflict (id) do nothing`;
  const x = await tx.execute<Record<string, unknown>>(
    sql`insert into survey.survey_questions (id,workspace_id,survey_id,kind,prompt,is_required,options,rating_min,rating_max,rating_low_label,rating_high_label,sort_order,branch_depth,branch_parent_question_id,branch_parent_depth,branch_trigger_option_key) values (${id},${input.workspaceId},${input.surveyId},${input.kind},${input.prompt},${input.isRequired},${options}::jsonb,${input.ratingMin},${input.ratingMax},${input.ratingLowLabel},${input.ratingHighLabel},${input.sortOrder},${input.branchDepth},${input.branchParentQuestionId},${input.branchParentDepth},${input.branchTriggerOptionKey}) ${conflict} returning id,workspace_id,survey_id,kind,prompt,is_required,options,rating_min,rating_max,rating_low_label,rating_high_label,sort_order,branch_depth,branch_parent_question_id,branch_parent_depth,branch_trigger_option_key,created_at,updated_at`,
  );
  if (!x.rows[0] && input.id !== undefined)
    throw new HttpError('validation.failed', 'invalid question ID', {
      fields: [{ path: ['questions', 'id'], code: 'invalid' }],
    });
  if (!x.rows[0]) throw new Error('insert question failed');
  return mapQuestion(x.rows[0]);
}
export async function clearQuestionBranches(tx: Tx, workspaceId: string, questionIds: string[]) {
  if (questionIds.length === 0) return;
  await tx.execute(sql`
    update survey.survey_questions
    set branch_depth=0,branch_parent_question_id=null,branch_parent_depth=null,branch_trigger_option_key=null
    where workspace_id=${workspaceId} and id in (${sql.join(questionIds, sql`,`)})
  `);
}
export async function updateQuestion(
  tx: Tx,
  workspaceId: string,
  id: string,
  input: QuestionFields,
): Promise<QuestionRow | null> {
  const options = input.options == null ? null : JSON.stringify(input.options);
  const x = await tx.execute<Record<string, unknown>>(
    sql`update survey.survey_questions set kind=${input.kind},prompt=${input.prompt},is_required=${input.isRequired},options=${options}::jsonb,rating_min=${input.ratingMin},rating_max=${input.ratingMax},rating_low_label=${input.ratingLowLabel},rating_high_label=${input.ratingHighLabel},sort_order=${input.sortOrder},branch_depth=${input.branchDepth},branch_parent_question_id=${input.branchParentQuestionId},branch_parent_depth=${input.branchParentDepth},branch_trigger_option_key=${input.branchTriggerOptionKey},updated_at=now() where workspace_id=${workspaceId} and id=${id} returning id,workspace_id,survey_id,kind,prompt,is_required,options,rating_min,rating_max,rating_low_label,rating_high_label,sort_order,branch_depth,branch_parent_question_id,branch_parent_depth,branch_trigger_option_key,created_at,updated_at`,
  );
  return x.rows[0] ? mapQuestion(x.rows[0]) : null;
}
export async function updateQuestionSortOrders(
  tx: Tx,
  workspaceId: string,
  questions: Array<{ id: string; sortOrder: number }>,
) {
  for (const question of questions) {
    await tx.execute(
      sql`update survey.survey_questions set sort_order=${question.sortOrder},updated_at=now() where workspace_id=${workspaceId} and id=${question.id}`,
    );
  }
}
export async function deleteQuestion(tx: Tx, workspaceId: string, id: string) {
  await tx.execute(
    sql`delete from survey.survey_questions where workspace_id=${workspaceId} and id=${id}`,
  );
}
// Two committed edits must have different versions even when they finish in one millisecond.
const advanceSurveyVersion = sql`updated_at=greatest(now(), updated_at + interval '1 millisecond')`;

export async function advanceSurveyDraftVersion(tx: Tx, workspaceId: string, id: string): Promise<SurveyRow> {
  const x = await tx.execute<Record<string, unknown>>(
    sql`update survey.surveys set ${advanceSurveyVersion} where workspace_id=${workspaceId} and id=${id} returning ${surveyCols}`,
  );
  if (!x.rows[0]) throw new Error('survey version update failed');
  return mapSurvey(x.rows[0]);
}

export async function setSurveyStatus(
  tx: Tx,
  workspaceId: string,
  id: string,
  status: SurveyTransitionStatus,
): Promise<SurveyRow> {
  const time = status === 'open' ? sql`opened_at=now()` : sql`closed_at=now()`;
  const x = await tx.execute<Record<string, unknown>>(
    sql`update survey.surveys set status=${status},${time},${advanceSurveyVersion} where workspace_id=${workspaceId} and id=${id} returning ${surveyCols}`,
  );
  if (!x.rows[0]) throw new Error('survey status update failed');
  return mapSurvey(x.rows[0]);
}
export async function updateSurvey(
  tx: Tx,
  workspaceId: string,
  id: string,
  input: SurveyFields,
): Promise<SurveyRow> {
  const x = await tx.execute<Record<string, unknown>>(
    sql`update survey.surveys set type=${input.type},title=${input.title},description=${input.description},primary_managed_system_id=${input.primaryManagedSystemId},analytics_area_id=${input.analyticsAreaId},operator_actor_id=${input.operatorActorId},responses_identity_protected=${input.responsesIdentityProtected},${advanceSurveyVersion} where workspace_id=${workspaceId} and id=${id} returning ${surveyCols}`,
  );
  if (!x.rows[0]) throw new Error('survey update failed');
  return mapSurvey(x.rows[0]);
}

export async function insertResponse(
  tx: Tx,
  input: {
    id: string;
    workspaceId: string;
    surveyId: string;
    respondentActorId: string;
    identityProtected: boolean;
    submittedAt: Date;
  },
): Promise<boolean> {
  const result = await tx.execute(
    sql`insert into survey.survey_responses (id,workspace_id,survey_id,respondent_actor_id,identity_protected,submitted_at) values (${input.id},${input.workspaceId},${input.surveyId},${input.respondentActorId},${input.identityProtected},${input.submittedAt}) on conflict do nothing`,
  );
  return result.rowCount === 1;
}

export async function insertResponseAnswers(
  tx: Tx,
  input: {
    workspaceId: string;
    surveyId: string;
    responseId: string;
    answers: Array<{
      questionId: string;
      answerKind: typeof surveyResponseAnswers.$inferInsert.answerKind;
      value: string | string[] | number;
    }>;
  },
) {
  if (!input.answers.length) return;
  const values = sql.join(
    input.answers.map(
      (answer) =>
        sql`(${input.workspaceId},${input.surveyId},${input.responseId},${answer.questionId},${answer.answerKind},${JSON.stringify(answer.value)}::jsonb)`,
    ),
    sql`,`,
  );
  await tx.execute(
    sql`insert into survey.survey_response_answers (workspace_id,survey_id,response_id,question_id,answer_kind,answer_value) values ${values}`,
  );
}

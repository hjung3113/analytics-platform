// Survey read-model DTO schemas (#398). Wire shapes mirror the backend
// serializers in apps/platform-api/src/modules/surveys/service.ts (`dto` and
// `questionDto`): GET /surveys returns a bare array of surveys WITHOUT
// questions; GET /surveys/:id returns one survey WITH its questions array.
// Response objects intentionally use zod's default strip semantics (no
// `.strict()`) so additive backend fields never break older clients.

import { z } from 'zod';
import { entityLinkDtoSchema } from '../core/entity-links.js';
import { SURVEY_QUESTION_KINDS, SURVEY_STATUSES, SURVEY_TYPES } from '../enums/surveys.js';
import { surveyResponseStateSchema } from './results.js';

export const surveyTypeSchema = z.enum(SURVEY_TYPES);
export type SurveyType = z.infer<typeof surveyTypeSchema>;

export const surveyStatusSchema = z.enum(SURVEY_STATUSES);
export type SurveyStatus = z.infer<typeof surveyStatusSchema>;

export const surveyQuestionKindSchema = z.enum(SURVEY_QUESTION_KINDS);
export type SurveyQuestionKind = z.infer<typeof surveyQuestionKindSchema>;

const surveyOptionSchema = z.object({
  key: z.string().min(1),
  label: z.string().min(1),
});

export const surveyQuestionDtoSchema = z.object({
  id: z.string().uuid(),
  survey_id: z.string().uuid(),
  kind: surveyQuestionKindSchema,
  prompt: z.string(),
  is_required: z.boolean(),
  options: z.array(surveyOptionSchema).nullable(),
  rating_min: z.number().int().nullable(),
  rating_max: z.number().int().nullable(),
  rating_low_label: z.string().nullable(),
  rating_high_label: z.string().nullable(),
  sort_order: z.number().int(),
  branch_depth: z.number().int(),
  branch_parent_question_id: z.string().nullable(),
  branch_trigger_option_key: z.string().nullable(),
});
export type SurveyQuestionDto = z.infer<typeof surveyQuestionDtoSchema>;

export const surveyDtoSchema = z.object({
  id: z.string().uuid(),
  workspace_id: z.string().uuid().optional(),
  display_id: z.string(),
  type: surveyTypeSchema,
  status: surveyStatusSchema,
  title: z.string(),
  description: z.string().nullable().optional(),
  primary_managed_system_id: z.string().uuid(),
  analytics_area_id: z.string().uuid().nullable(),
  operator_actor_id: z.string().uuid().nullable(),
  responses_identity_protected: z.boolean(),
  created_by: z.string().uuid(),
  opened_at: z.string().datetime().nullable(),
  closed_at: z.string().datetime().nullable(),
  created_at: z.string().datetime(),
  updated_at: z.string().datetime(),
  questions: z.array(surveyQuestionDtoSchema).optional(),
});
export type SurveyDto = z.infer<typeof surveyDtoSchema>;

/**
 * GET /surveys/:id always emits the questions array; requiring it here means a
 * malformed detail payload fails at the network seam instead of rendering an
 * empty survey.
 */
export const surveyDetailDtoSchema = surveyDtoSchema.extend({
  questions: z.array(surveyQuestionDtoSchema),
  // A newer availability state can use neutral copy while the detail stays readable.
  result_availability: surveyResponseStateSchema.optional().catch(undefined),
});
export type SurveyDetailDto = z.infer<typeof surveyDetailDtoSchema>;

/** Versioned draft read and save response, with the viewer's Entity Links projection. */
export const surveyDraftDetailDtoSchema = surveyDetailDtoSchema.extend({
  status: z.literal('draft'),
  outcome_task_link: entityLinkDtoSchema.nullable(),
});
export type SurveyDraftDetailDto = z.infer<typeof surveyDraftDetailDtoSchema>;

/** GET /surveys responds with a bare array (no envelope), questions omitted. */
export const listSurveysResponseSchema = z.array(surveyDtoSchema);
export type ListSurveysResponse = z.infer<typeof listSurveysResponseSchema>;

const mySurveyResponseItemSchema = z
  .object({
    survey_id: z.string().uuid(),
    survey_title: z.string(),
    submitted_at: z.string().datetime({ offset: true }),
    identity_protected: z.boolean(),
  })
  .strict();

export const mySurveyResponsesResponseSchema = z
  .object({
    items: z.array(mySurveyResponseItemSchema),
    page: z
      .object({
        has_more: z.boolean(),
        cursor: z.string().optional(),
      })
      .strict(),
  })
  .strict();
export type MySurveyResponsesResponse = z.infer<typeof mySurveyResponsesResponseSchema>;

const answerableSurveyItemSchema = z
  .object({
    survey_id: z.string().uuid(),
    display_id: z.string(),
    title: z.string(),
    type: surveyTypeSchema,
    question_count: z.number().int().nonnegative(),
    opened_at: z.string().datetime({ offset: true }),
  })
  .strict();

export const answerableSurveysResponseSchema = z
  .object({
    items: z.array(answerableSurveyItemSchema),
    page: z
      .object({
        has_more: z.boolean(),
        cursor: z.string().optional(),
      })
      .strict(),
  })
  .strict();
export type AnswerableSurveysResponse = z.infer<typeof answerableSurveysResponseSchema>;

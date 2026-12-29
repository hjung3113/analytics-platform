import type {
  EntityLinkDto,
  SurveyType as SharedSurveyType,
  SurveyDto,
  SurveyQuestionDto,
  SurveyQuestionKind,
  SurveyStartingPoint,
} from '@ap/feature-shared';

export type SurveyType = SharedSurveyType;
export type SurveyStatus = 'draft' | 'open' | 'closed';
export type QuestionKind = SurveyQuestionKind;

/**
 * Wire-validated aliases (#398): these are the shared runtime schemas'
 * inferred DTOs, which `apiRequest` parses at the network seam. Aliasing the
 * schema output (instead of hand-written interfaces) keeps the FE type from
 * drifting from what the backend actually sends.
 */
export type SurveyQuestion = SurveyQuestionDto;
export type Survey = SurveyDto & {
  outcome_task_link?: EntityLinkDto | null | undefined;
};

export interface CreateSurveyInput {
  starting_point?: SurveyStartingPoint;
  type: SurveyType;
  title: string;
  description?: string;
  primary_managed_system_id: string;
  analytics_area_id?: string;
  operator_actor_id?: string;
  responses_identity_protected: boolean;
  outcome_task_id?: string;
}

export interface DraftQuestionInput {
  id: string;
  kind: QuestionKind;
  prompt: string;
  is_required?: boolean;
  options?: Array<{ key: string; label: string }> | null;
  rating_min?: number | null;
  rating_max?: number | null;
  rating_low_label?: string | null;
  rating_high_label?: string | null;
  branch_parent_question_id?: string | null;
  branch_trigger_option_key?: string | null;
}

export interface DraftSaveInput {
  title: string;
  description: string | null;
  questions: DraftQuestionInput[];
  outcome_task_id?: string | null;
}

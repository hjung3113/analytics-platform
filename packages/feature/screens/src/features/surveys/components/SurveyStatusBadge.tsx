import { SURVEY_STATUS_LABELS } from '../../../lib/copy/enum-labels';
import { LifecycleStatusBadge, type LifecycleStatusTone } from '../../../ui/badges/LifecycleStatusBadge';
import type { SurveyStatus } from '../types';

// Same lifecycle badge as Milestone (#3764 C-10): draft is not started, open is running, closed has ended.
const STATUS_TONE: Record<SurveyStatus, LifecycleStatusTone> = {
  draft: 'internal-todo',
  open: 'internal-doing',
  closed: 'muted',
};

export function surveyStatusLabel(status: SurveyStatus): string {
  return SURVEY_STATUS_LABELS[status];
}

export function SurveyStatusBadge({ status }: { status: SurveyStatus }) {
  return <LifecycleStatusBadge tone={STATUS_TONE[status]}>{SURVEY_STATUS_LABELS[status]}</LifecycleStatusBadge>;
}

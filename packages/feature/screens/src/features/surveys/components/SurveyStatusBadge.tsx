import { StatusBadgeFrame, type StatusBadgeTone } from '@ap/ui';
import { SURVEY_STATUS_LABELS } from '../../../lib/copy/enum-labels';
import type { SurveyStatus } from '../types';

// Same lifecycle badge as Milestone (#3764 C-10): draft is not started, open is running, closed has ended.
const STATUS_TONE: Record<SurveyStatus, StatusBadgeTone> = {
  draft: 'internal-todo',
  open: 'internal-doing',
  closed: 'muted',
};

export function surveyStatusLabel(status: SurveyStatus): string {
  return SURVEY_STATUS_LABELS[status];
}

export function SurveyStatusBadge({ status }: { status: SurveyStatus }) {
  return <StatusBadgeFrame appearance="compact" tone={STATUS_TONE[status]} dot>{surveyStatusLabel(status)}</StatusBadgeFrame>;
}

import { StatusBadgeFrame, type StatusBadgeTone } from '@ap/ui';
import { SURVEY_STATUS_LABELS } from '../../../lib/copy/enum-labels';
import { LifecycleListStatus } from '../../../ui/badges/LifecycleListStatus';
import type { SurveyStatus } from '../types';

// Same lifecycle badge as Milestone (#3764 C-10): draft is not started, open is running, closed has ended.
const STATUS_TONE = {
  draft: 'internal-todo',
  open: 'internal-doing',
  closed: 'muted',
} as const satisfies Record<SurveyStatus, StatusBadgeTone>;

export function surveyStatusLabel(status: SurveyStatus): string {
  return SURVEY_STATUS_LABELS[status];
}

export function SurveyStatusBadge({ status, appearance = 'pill' }: {
  status: SurveyStatus;
  appearance?: 'pill' | 'list';
}) {
  const tone = STATUS_TONE[status];
  const label = surveyStatusLabel(status);
  if (appearance === 'list') return <LifecycleListStatus tone={tone}>{label}</LifecycleListStatus>;
  return <StatusBadgeFrame appearance="compact" tone={tone} dot>{label}</StatusBadgeFrame>;
}

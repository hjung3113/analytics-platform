import { GLOSSARY } from '../../../../lib/copy/glossary';
import { FeatureTimestamp } from '../../../../components/FeatureTimestamp';
import { formatDateOnly } from '../../../../lib/format/datetime';
import type { MilestoneDetailDto } from '@ap/feature-shared';
import { UserChip, personFallbackLabel, FieldList, FieldRow, Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@ap/ui';

import { MilestoneOwnerChip, MilestonePanelSectionTitle } from '../MilestoneIdentity';
import { STATUS_OPTIONS } from './constants';
import type { UseMilestoneStatusEditResult } from './useMilestoneStatusEdit';
import type { UseMilestoneTitleEditResult } from './useMilestoneTitleEdit';

export function MilestonePropertiesPresenter({
  milestone,
  ownerName,
  ownerPending,
  titleEdit,
  statusEdit,
}: {
  milestone: MilestoneDetailDto;
  ownerName: string | undefined;
  ownerPending: boolean;
  titleEdit: UseMilestoneTitleEditResult;
  statusEdit: UseMilestoneStatusEditResult;
}) {
  const { titleMutation } = titleEdit;
  const { statusError, statusMutation, handleStatusChange, canChangeStatus } = statusEdit;

  return (
    <div className="mb-8">
      <MilestonePanelSectionTitle>속성</MilestonePanelSectionTitle>
      <FieldList>
        {/* The scroll container owns horizontal padding. */}
        <FieldRow label="상태" inset="none">
          {/* The accepted status set stays closed; the title-block badge above stays read-only. */}
          <span className="flex flex-wrap items-center gap-2">
            <Select
              value={milestone.status}
              disabled={!canChangeStatus || statusMutation.isPending || titleMutation.isPending}
              onValueChange={(value) => handleStatusChange(value, titleMutation.isPending)}
            >
              <SelectTrigger
                aria-label="상태"
                value={milestone.status}
                density="compact"
                className={
                  // eslint-disable-next-line shadcn/no-restyle -- the milestone status picker uses the detail surface and a 4px radius among the properties
                  'w-48 max-w-full rounded bg-surface-detail'
                }
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {STATUS_OPTIONS.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {statusError !== null && (
              <span className="text-sm text-accent-danger">{statusError}</span>
            )}
          </span>
        </FieldRow>
        <FieldRow label={GLOSSARY.owner} inset="none">
          {ownerName && personFallbackLabel({ id: milestone.owner_actor_id, displayName: ownerName, unavailableText: '' }) ? (
            <MilestoneOwnerChip name={ownerName} />
          ) : milestone.owner_actor_id ? (
            <UserChip user={null} pending={ownerPending} size="sm" />
          ) : (
            <span className="text-text-muted">—</span>
          )}
        </FieldRow>
        <FieldRow label={GLOSSARY.start} inset="none">
          <span className="font-mono text-xs text-text-secondary">
            {formatDateOnly(milestone.start_date)}
          </span>
        </FieldRow>
        <FieldRow label={GLOSSARY.target} inset="none">
          <span className="font-mono text-xs text-text-secondary">
            {formatDateOnly(milestone.target_date)}
          </span>
        </FieldRow>
        <FieldRow label="생성일" inset="none">
          <FeatureTimestamp at={milestone.created_at} notation="summary" />
        </FieldRow>
      </FieldList>
    </div>
  );
}

import { RereadFailedNotice, type RereadFailure } from '../../../../components/RereadFailedNotice';
import { GLOSSARY } from '../../../../lib/copy/glossary';
import type { MilestoneDetailDto } from '@ap/feature-shared';
import { DetailPanelSectionNav, EmptyState, NestedTextBlock, ProgressMeter } from '@ap/ui';
import type * as React from 'react';

import { MilestonePanelSectionTitle } from '../MilestoneIdentity';
import { MilestonePropertiesPresenter } from './MilestonePropertiesPresenter';
import { MilestoneSourceSection } from './MilestoneSourceSection';
import { MilestoneTasksSection } from './MilestoneTasksSection';
import { MilestoneTitlePresenter } from './MilestoneTitlePresenter';
import { SECTIONS } from './constants';
import { useMilestoneChildTasks } from './useMilestoneChildTasks';
import type { UseMilestoneStatusEditResult } from './useMilestoneStatusEdit';
import type { UseMilestoneTitleEditResult } from './useMilestoneTitleEdit';

interface MilestoneDetailContentProps {
  milestone: MilestoneDetailDto;
  scrollRef: React.RefObject<HTMLDivElement | null>;
  readFailure: RereadFailure | null;
  actorNamesById: ReadonlyMap<string, string>;
  actorsPending?: boolean | undefined;
  managedSystemNamesById: ReadonlyMap<string, string>;
  analyticsAreaNamesById: ReadonlyMap<string, string>;
  titleEdit: UseMilestoneTitleEditResult;
  statusEdit: UseMilestoneStatusEditResult;
}

export function MilestoneDetailContent({
  milestone,
  scrollRef,
  readFailure,
  actorNamesById,
  actorsPending = false,
  managedSystemNamesById,
  analyticsAreaNamesById,
  titleEdit,
  statusEdit,
}: MilestoneDetailContentProps) {
  const sourceFinding = milestone.source_finding;
  // This one safe projection feeds both the navigation count and the section rows/error barrier.
  const { childTasks, error: childTasksError } = useMilestoneChildTasks(milestone.id);

  const areaName =
    milestone.analytics_area_id !== null
      ? analyticsAreaNamesById.get(milestone.analytics_area_id)
      : undefined;
  const ownerName = actorNamesById.get(milestone.owner_actor_id);
  const managedSystemName =
    managedSystemNamesById.get(milestone.primary_managed_system_id) ?? '시스템';

  return (
    <>
      <DetailPanelSectionNav
        sections={SECTIONS.map((section) =>
          section.id === 'tasks' && childTasks !== undefined
            ? { ...section, count: childTasks.length }
            : section,
        )}
        scrollRef={scrollRef}
      />
      <div
        ref={scrollRef}
        tabIndex={-1}
        className="min-h-0 flex-1 overflow-y-auto px-6 pt-7 pb-8"
        data-testid="milestone-detail-scroll"
      >
        {readFailure && <RereadFailedNotice failure={readFailure} detailRef={scrollRef} />}
        {/* CP-pixel finding 3 (.review/pixel-514-findings.md): the panel body
            carries the prototype's density (styles.css): .panel-scroll padding
            28/24/32 here, .panel-section 32px bottom rhythm (mb-8) on the
            sections below, .panel-title-block margin-bottom 24 only (the
            shared px-4 py-3 is neutralized — no extra inset), and 12px-pad
            nested cards instead of the earlier 16px-padding bordered cards.
            Feature-local classes only; shared panel components are consumed,
            not redesigned. The 24px scroll padding owns all horizontal insets. */}
        <div data-anchor="overview">
          <MilestoneTitlePresenter
            milestone={milestone}
            managedSystemName={managedSystemName}
            areaName={areaName}
            titleEdit={titleEdit}
            statusEdit={statusEdit}
          />

          {/* Progress strip — real child-Task buckets from progress (B1c); planned tasks are prototype-only. */}
          <div className="mb-8 flex flex-col gap-2.5 rounded-md bg-surface-canvas p-3">
            <div className="text-sm font-medium text-text-primary">
              배포됨 {milestone.progress.released_done}/{milestone.progress.total}
            </div>
            {/* Decorative bar — the strip's text already carries the numbers. */}
            <ProgressMeter
              clip
              value={milestone.progress.percent}
              size="thin"
              tone="primary"
              trackTone="subtle"
              fillShape="square"
              semantics="decorative"
            />
          </div>

          {/* Why this milestone exists — keep the plain-text contract in NestedTextBlock. */}
          <div className="mb-8">
            <MilestonePanelSectionTitle>
              {GLOSSARY.whyThisMilestoneExists}
            </MilestonePanelSectionTitle>
            {/* eslint-disable-next-line shadcn/no-restyle -- milestone rationale uses an inset muted paragraph inside its nested text block */}
            <NestedTextBlock className="p-3 text-sm leading-relaxed-ui text-text-secondary">
              {milestone.why}
            </NestedTextBlock>
          </div>

          <MilestoneSourceSection
            sourceFinding={sourceFinding}
            titleDirty={titleEdit.titleDirty}
            discardTitleEdit={titleEdit.discardTitleEdit}
          />

          <MilestonePropertiesPresenter
            milestone={milestone}
            ownerName={ownerName}
            ownerPending={actorsPending}
            titleEdit={titleEdit}
            statusEdit={statusEdit}
          />
        </div>

        <MilestoneTasksSection
          childTasks={childTasks}
          error={childTasksError}
          actorNamesById={actorNamesById}
          actorsPending={actorsPending}
        />

        <div data-anchor="evidence" className="mb-8 last:mb-0">
          <MilestonePanelSectionTitle>근거</MilestonePanelSectionTitle>
          {/* No evidence read path in these slices (manual linking is §7 item 14); empty copy only. */}
          <EmptyState
            size="sm"
            density="compact"
            title={`연결된 ${GLOSSARY.evidenceHighlight}가 없습니다.`}
          />
        </div>

        <div data-anchor="activity" className="last:mb-0">
          <MilestonePanelSectionTitle>이력</MilestonePanelSectionTitle>
          {/* No audit_log read path exists (§7 item 9); the empty copy ships. */}
          <EmptyState size="sm" density="compact" title="활동 기록이 없습니다." />
        </div>
      </div>
    </>
  );
}

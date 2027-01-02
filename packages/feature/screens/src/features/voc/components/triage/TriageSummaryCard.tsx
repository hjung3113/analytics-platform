import { personFallbackLabel } from '@ap/ui';
/** Summary of staged changes in the triage panel. */

import { GLOSSARY } from '../../../../lib/copy/glossary';
import type { VocListItem } from '@ap/feature-shared';
import { ReporterStatusBadge, SEVERITY_LABELS } from '../../../../ui/index';
import type { ReporterFacingStatusEnum } from '../../../../ui/index';
import { FieldList, FieldRow, cn } from '@ap/ui';
import type { AvatarUser, SeverityEnum } from '@ap/ui';
import { ArrowRight } from 'lucide-react';
import type * as React from 'react';
import type { TriagePanelLocalState } from '../../hooks/useTriagePanelState';

export interface TriageSummaryCardProps {
  panelState: TriagePanelLocalState;
  baseline: TriagePanelLocalState;
  actorMap?: Map<string, AvatarUser>;
  actorsPending?: boolean;
  baselineAnalyticsAreaName?: string | null | undefined;
  analyticsAreaName?: string | null | undefined;
  ownerTeamName?: string | null | undefined;
  currentReporterStatus?: ReporterFacingStatusEnum;
  /** The VOC's actual triage state: confirming unchanged values only changes a VOC that is not triaged yet. */
  triageState?: VocListItem['triage_state'];
  className?: string;
}

function ownerLabel(
  ownerUserId: string | null,
  ownerTeamId: string | null,
  actorMap: Map<string, AvatarUser> | undefined,
  ownerTeamName: string | null | undefined,
  actorsPending: boolean,
): string {
  if (ownerUserId !== null) return personFallbackLabel({ id: ownerUserId, displayName: actorMap?.get(ownerUserId)?.display_name, pending: actorsPending });
  if (ownerTeamId !== null) return ownerTeamName ?? '알 수 없는 팀';
  return '미지정';
}

function DiffRow({ id, label, from, to }: { id: string; label: string; from: string; to: string }) {
  return (
    <FieldRow label={label} inset="none">
      <span className="flex items-center gap-1.5 text-sm" data-testid={`summary-diff-row-${id}`}>
        <span className="text-text-muted line-through">{from}</span>
        <ArrowRight size={10} className="text-text-muted shrink-0" aria-hidden="true" />
        <span className="text-text-primary font-medium">{to}</span>
      </span>
    </FieldRow>
  );
}

export function TriageSummaryCard({
  panelState,
  baseline,
  actorMap,
  actorsPending = false,
  baselineAnalyticsAreaName,
  analyticsAreaName,
  ownerTeamName,
  currentReporterStatus,
  triageState,
  className,
}: TriageSummaryCardProps): React.ReactElement {
  const severityChanged = panelState.severity !== baseline.severity;
  const ownerChanged =
    panelState.ownerUserId !== baseline.ownerUserId ||
    panelState.ownerTeamId !== baseline.ownerTeamId;
  const areaChanged = panelState.analyticsAreaId !== baseline.analyticsAreaId;
  const hasChanges = severityChanged || ownerChanged || areaChanged;

  return (
    <div className={cn('bg-surface-card shadow-subtle rounded-md p-3 flex flex-col gap-2.5', className)}>
      {!hasChanges ? (
        <p className="text-sm text-text-muted" data-testid="summary-no-changes">
          {triageState === 'triaged' ? '변경 없음' : '변경 없음 — 현재 값 그대로 확정됩니다.'}
        </p>
      ) : (
        <FieldList>
          {severityChanged && (
            <DiffRow
              id="Severity"
              label="심각도"
              from={
                baseline.severity === null
                  ? '미지정'
                  : (SEVERITY_LABELS[baseline.severity as SeverityEnum] ?? baseline.severity)
              }
              to={
                panelState.severity === null
                  ? '미지정'
                  : (SEVERITY_LABELS[panelState.severity as SeverityEnum] ?? panelState.severity)
              }
            />
          )}
          {ownerChanged && (
            <DiffRow
              id="Owner"
              label={GLOSSARY.owner}
              from={ownerLabel(baseline.ownerUserId, baseline.ownerTeamId, actorMap, ownerTeamName, actorsPending)}
              to={ownerLabel(
                panelState.ownerUserId,
                panelState.ownerTeamId,
                actorMap,
                ownerTeamName,
                actorsPending,
              )}
            />
          )}
          {areaChanged && (
            <DiffRow
              id="Analytics Area"
              label="분석 영역"
              from={
                baseline.analyticsAreaId === null
                  ? '미지정'
                  : (baselineAnalyticsAreaName ?? '분석 영역')
              }
              to={
                panelState.analyticsAreaId === null
                  ? '미지정'
                  : (analyticsAreaName ?? '분석 영역')
              }
            />
          )}
        </FieldList>
      )}

      {currentReporterStatus !== undefined && (
        <div
          className="flex flex-wrap items-center gap-1.5 text-xs text-text-muted"
          data-testid="summary-reporter-status"
        >
          <span>공개 상태:</span>
          <ReporterStatusBadge status={currentReporterStatus} />
          <span>확정해도 공개 상태는 바뀌지 않습니다.</span>
        </div>
      )}
    </div>
  );
}

TriageSummaryCard.displayName = 'TriageSummaryCard';

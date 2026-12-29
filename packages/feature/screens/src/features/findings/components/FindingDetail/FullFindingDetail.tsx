// FullFindingDetail — composition/rendering for a loaded Finding.
// Detail and execution state live in their Finding-owned section controllers.

import type { RereadQuery } from '../../../../components/RereadFailedNotice';
import { ReadContent, ReadContentRegion } from '../../../../lib/query/ReadContent';
import { ProgressNotesSection } from '../../../cross-system/progress-notes/ProgressNotesSection';
import { useProgressNotesList } from '../../../cross-system/progress-notes/useProgressNotes';
import { isRateLimited } from '../../../../lib/api/types';
import {
  FINDING_CONFIDENCE_LABELS,
  FINDING_SOURCE_TYPE_LABELS,
  FINDING_STATUS_LABELS,
} from '../../../../lib/copy/enum-labels';
import { GLOSSARY } from '../../../../lib/copy/glossary';
import { readErrorMessage } from '../../../../lib/copy/rate-limit';
import { HostLink, useHostSeam } from '../../../../lib/host/host-seam';
import { searchHref } from '../../../../lib/host/search';
import { shortId } from '../../../../lib/identity';
import type { FindingDto, FindingStatus } from '@ap/feature-shared';
import { ManagedSystemPill, SeverityBadge } from '../../../../ui/index';
import {
  Button,
  DetailPanelSectionNav,
  FieldList,
  FieldRow,
  PanelSectionTitle,
  PanelTitleBlock,
  type SeverityEnum,
  UserChip,
  personFallbackLabel,
} from '@ap/ui';
import type * as React from 'react';
import { useEvidenceHighlights } from '../../hooks/useEvidenceHighlights';
import { useFindingEvidenceVocs } from '../../hooks/useFindingEvidenceVocs';
import { AddEvidenceModal } from './AddEvidenceModal';
import { EvidenceHighlightsSection } from './EvidenceHighlights';
import {
  FindingExecutionRequestActions,
  FindingExecutionRequestDraftSlot,
  FindingExecutionRequestRow,
  useFindingExecutionSection,
} from './FindingExecutionSection';
import { FindingEvidenceVocContent } from './FindingEvidenceVocContent';
import { FindingOwnerField } from './FindingOwnerField';
import { LinkEvidenceModal } from './LinkEvidenceModal';
import { LinkTaskModal } from './LinkTaskModal';
import { FitBadge, SectionDivider } from './detail-primitives';
import { useFindingDetailController } from './useFindingDetailController';

// ── Full detail view ─────────────────────────────────────────────────────────

const LINKED_TASK_CHIP_CLASS =
  'inline-flex items-center gap-2 rounded-sm border border-border-subtle bg-surface-card px-2.5 py-1.5 text-sm text-accent-primary hover:bg-surface-row-hover';
const LINKED_SOURCE_CLASS =
  'inline-flex items-center gap-1.5 text-sm text-accent-primary underline underline-offset-2 hover:text-accent-primary/80';

type FullFindingDetailProps = {
  finding: FindingDto;
  /** The host's frame already shows the title; the summary section keeps only 요약 and the text (#1168 C-1). */
  titleInHeader?: boolean;
} & (
  | { detailQuery: RereadQuery; actionsFor: FindingDto | undefined }
  | { detailQuery?: never; actionsFor?: never }
);
export function FullFindingDetail(props: FullFindingDetailProps): React.ReactElement {
  const { finding, detailQuery, titleInHeader } = props;
  const confirmed = detailQuery ? props.actionsFor : finding;
  const {
    sections: DETAIL_SECTIONS,
    scrollRef,
    addEvidenceOpen,
    setAddEvidenceOpen,
    linkEvidenceOpen,
    setLinkEvidenceOpen,
    linkTaskOpen,
    setLinkTaskOpen,
    actorsById,
    actorsError,
    actorsPending,
    managedSystemsById,
    analyticsAreasById,
    linkedVocQuery,
    linkedClusterQuery,
    linkedTaskQuery,
    canManage: hasManagePermission,
    canWrite: canManage,
    recordReading,
    handleMarkNotActionable,
    markNotActionableBusy,
    markNotActionableDisabled,
    notActionableHistory,
    rereadQueries: controllerRereadQueries,
    manageRead,
  } = useFindingDetailController(finding, confirmed);
  const creatorName = actorsById.get(finding.created_by);
  const creatorRateLimited = !creatorName && isRateLimited(actorsError);
  const creatorUnavailableLabel = personFallbackLabel({});
  const executionController = useFindingExecutionSection(finding.id);
  const evidenceVocs = useFindingEvidenceVocs(finding.id);
  const highlightsQuery = useEvidenceHighlights(finding.id);
  const notesResource = { kind: 'finding', id: finding.id } as const;
  const notesQuery = useProgressNotesList(notesResource);
  const drawnReads = [
    ...(detailQuery ? [detailQuery] : []),
    ...controllerRereadQueries,
    executionController.requestedTaskRequestQuery,
    ...evidenceVocs.rereadQueries,
    highlightsQuery,
    notesQuery,
  ];
  const { canLink } = useHostSeam();
  const linkedTaskTo = searchHref('/tasks', {
    view: 'backlog',
    param: finding.linked_task_id ?? undefined,
  });
  const renderTaskLabel = (title: string, displayId: string) => (
    <>
      <span>{title}</span>
      <span className="shrink-0 whitespace-nowrap font-mono text-xs text-text-muted">
        {displayId}
      </span>
    </>
  );
  const taskFallback = renderTaskLabel(
    GLOSSARY.linkedTask,
    finding.linked_task_id === null ? '' : shortId(finding.linked_task_id),
  );
  const linkedTaskLabel = (
    <ReadContent read={linkedTaskQuery} pending={taskFallback} failed={taskFallback}>
      {({ shown }) => renderTaskLabel(shown.title, shown.display_id)}
    </ReadContent>
  );
  const sourceId = 'source_id' in finding ? finding.source_id : null;
  const linkedSourceTo =
    sourceId === null
      ? null
      : finding.source_type === 'voc'
        ? searchHref('/vocs', { view: 'inbox', selected: sourceId })
        : `/voc-clusters/${sourceId}`;
  function sourceLabel(to: string | null, title: string, displayId: string) {
    const label = (
      <>
        <span>{title}</span>
        <span className="font-mono text-xs text-text-muted">{displayId}</span>
      </>
    );
    return to !== null && canLink(to) ? (
      <HostLink to={to} className={LINKED_SOURCE_CLASS}>{label}</HostLink>
    ) : (
      <span className={LINKED_SOURCE_CLASS}>{label}</span>
    );
  }

  return (
    <>
      <div className="flex h-full flex-col" data-testid="finding-detail-panel">
        <DetailPanelSectionNav sections={DETAIL_SECTIONS} scrollRef={scrollRef} />

        <ReadContentRegion
          detailRef={scrollRef}
          reads={drawnReads}
          failedSecondaryReads={manageRead ? [manageRead] : []}
          className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-6 py-6 outline-hidden"
        >
          {/* Summary */}
          <div data-anchor="summary" className="flex flex-col gap-1">
            {!titleInHeader && <PanelTitleBlock title={finding.title} className="px-0" />}
            <PanelSectionTitle>요약</PanelSectionTitle>
            <p className="text-sm text-text-primary whitespace-pre-wrap">{finding.summary}</p>
          </div>

          <SectionDivider />

          {/* Metadata grid — Source Type / Severity / Confidence / Status */}
          <div data-anchor="metadata" className="flex flex-col gap-2">
            <FieldList>
              <FieldRow label="소스 유형" inset="none">
                <FitBadge>{FINDING_SOURCE_TYPE_LABELS[finding.source_type]}</FitBadge>
              </FieldRow>
              <FieldRow label="심각도" inset="none">
                <SeverityBadge severity={finding.severity as SeverityEnum} />
              </FieldRow>
              <FieldRow label="신뢰도" inset="none">
                {finding.confidence !== null ? (
                  FINDING_CONFIDENCE_LABELS[finding.confidence]
                ) : (
                  <span className="text-text-muted">—</span>
                )}
              </FieldRow>
              <FieldRow label="상태" inset="none">
                <FitBadge>{FINDING_STATUS_LABELS[finding.status]}</FitBadge>
              </FieldRow>
            </FieldList>
            {notActionableHistory ? <p className="text-xs text-text-muted">{notActionableHistory}</p> : null}
            <FindingOwnerField
              key={finding.id}
              finding={finding}
              canManage={hasManagePermission}
              canSave={canManage}
              actorsById={actorsById}
              actorsError={actorsError}
              actorsPending={actorsPending}
            />
            <FieldList>
              <FieldRow label="생성자" inset="none">
                <UserChip
                  user={creatorName ? { display_name: creatorName } : null}
                  pending={actorsPending && !creatorRateLimited}
                  unavailableLabel={creatorRateLimited
                    ? readErrorMessage(actorsError, creatorUnavailableLabel)
                    : creatorUnavailableLabel}
                  size="sm"
                />
              </FieldRow>
            </FieldList>
          </div>

          <SectionDivider />

          {/* Execution — keep the next step visible before Evidence. */}
          <div data-anchor="execution" className="flex flex-col gap-2">
            <PanelSectionTitle>실행</PanelSectionTitle>
            <FieldList>
              <FieldRow label={GLOSSARY.linkedTask} inset="none">
                {finding.linked_task_id !== null ? (
                  linkedTaskQuery.shown !== undefined && canLink(linkedTaskTo) ? (
                    <HostLink to={linkedTaskTo} className={LINKED_TASK_CHIP_CLASS}>
                      {linkedTaskLabel}
                      <span className="shrink-0 whitespace-nowrap text-xs text-text-muted">이동</span>
                    </HostLink>
                  ) : (
                    <span className={LINKED_TASK_CHIP_CLASS}>{linkedTaskLabel}</span>
                  )
                ) : (
                  <span className="text-text-muted">—</span>
                )}
              </FieldRow>
              <FindingExecutionRequestRow controller={executionController} />
            </FieldList>
          </div>
          <FindingExecutionRequestDraftSlot
            finding={finding}
            controller={executionController}
            canSubmit={canManage && (confirmed?.linked_task_id !== null || executionController.requestedTaskRequestQuery.confirmed !== undefined)}
          />

          <SectionDivider />

          {/* Evidence Highlights — per design/05 layout: after Summary/Source/Severity/Confidence */}
          <div data-anchor="evidence" className="flex flex-col gap-3">
            <PanelSectionTitle>
              {GLOSSARY.evidenceHighlight} ({finding.evidence_count})
            </PanelSectionTitle>
            <EvidenceHighlightsSection
              findingId={finding.id}
              evidenceCount={finding.evidence_count}
            />
          </div>

          <SectionDivider />

          {/* Primary Managed System */}
          <div data-anchor="managed-system" className="flex flex-col gap-2">
            <FieldList>
              <FieldRow label="시스템" inset="none">
                <ManagedSystemPill
                  name={managedSystemsById.get(finding.primary_managed_system_id) ?? '시스템'}
                />
              </FieldRow>
            </FieldList>
          </div>

          {/* Affected Analytics Area */}
          <div data-anchor="analytics-area" className="flex flex-col gap-2">
            <FieldList>
              <FieldRow label="분석 영역" inset="none">
                {finding.analytics_area_id !== null ? (
                  <FitBadge>
                    {analyticsAreasById.get(finding.analytics_area_id) ?? '분석 영역'}
                  </FitBadge>
                ) : (
                  <span className="text-text-muted">—</span>
                )}
              </FieldRow>
            </FieldList>
          </div>

          <SectionDivider />

          {/* Linked VOC — why this Finding exists */}
          <div data-anchor="links" className="flex flex-col gap-2">
            <PanelSectionTitle>연결된 VOC</PanelSectionTitle>
            <FieldList>
              <FieldRow
                label={
                  finding.source_type === 'voc_cluster' ? GLOSSARY.linkedCluster : GLOSSARY.linkedVoc
                }
                inset="none"
              >
                {linkedSourceTo !== null && sourceId !== null && finding.source_type === 'voc' ? (
                  <ReadContent
                    read={linkedVocQuery}
                    pending={sourceLabel(null, GLOSSARY.linkedVoc, shortId(sourceId))}
                    failed={sourceLabel(null, GLOSSARY.linkedVoc, shortId(sourceId))}
                  >
                    {({ shown }) => sourceLabel(
                      linkedSourceTo,
                      'title' in shown ? shown.title : GLOSSARY.linkedVoc,
                      'display_id' in shown ? shown.display_id : shortId(sourceId),
                    )}
                  </ReadContent>
                ) : linkedSourceTo !== null && finding.source_type === 'voc_cluster' ? (
                  <ReadContent
                    read={linkedClusterQuery}
                    pending={<span className="text-text-muted">—</span>}
                    failed={<span className="text-text-muted">—</span>}
                  >
                    {({ shown }) => sourceLabel(linkedSourceTo, shown.title, shown.display_id)}
                  </ReadContent>
                ) : (
                  <span className="text-text-muted">—</span>
                )}
              </FieldRow>
              <FieldRow label="근거 VOC" inset="none">
                <FindingEvidenceVocContent reads={evidenceVocs} />
              </FieldRow>
            </FieldList>
          </div>

          <SectionDivider />

          {/* Progress notes (#377) — timeline visible to any finding reader;
              composer gated to finding.manage (backend authoritative). */}
          <div data-anchor="notes" className="flex flex-col gap-2">
            <PanelSectionTitle>진행 메모</PanelSectionTitle>
            <ProgressNotesSection
              resource={notesResource}
              read={notesQuery}
              recordReading={recordReading}
              canCompose={hasManagePermission}
              canSubmit={canManage}
              actorNamesById={actorsById}
              actorsPending={actorsPending}
              renderStatusBadge={(status: FindingStatus) => (
                <FitBadge>{FINDING_STATUS_LABELS[status]}</FitBadge>
              )}
            />
          </div>
        </ReadContentRegion>

        {/* CTA Footer */}
        <div className="sticky bottom-0 shrink-0 bg-surface-canvas border-t border-border-subtle px-6 py-3 flex flex-col gap-2">
          {confirmed && (
            <FindingExecutionRequestActions
              controller={executionController}
              canManage={canManage}
              recordReading={recordReading}
              linkedTaskId={confirmed.linked_task_id}
            />
          )}
          <fieldset className="m-0 flex min-w-0 flex-wrap items-center gap-2 border-0 p-0">
            <legend className="sr-only">보조 작업</legend>
            {confirmed && (executionController.pendingTaskRequest || confirmed.linked_task_id !== null) && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => executionController.setRequestTaskOpen(true)}
                disabled={!canManage || recordReading}
                aria-busy={recordReading}
                data-testid="request-task-btn"
              >
                Task 요청
              </Button>
            )}
            {/* Add Evidence — gated to finding.manage; backend authoritative */}
            <Button
              variant="outline"
              size="sm"
              onClick={() => setAddEvidenceOpen(true)}
              disabled={!canManage || recordReading}
              aria-busy={recordReading}
              data-testid="add-evidence-btn"
            >
              {GLOSSARY.addEvidence}
            </Button>

            {/* Link Existing Evidence — gated to finding.manage; backend authoritative */}
            <Button
              variant="outline"
              size="sm"
              onClick={() => setLinkEvidenceOpen(true)}
              disabled={!canManage || recordReading}
              aria-busy={recordReading}
              data-testid="link-evidence-btn"
            >
              기존 근거 연결
            </Button>
            {confirmed?.linked_task_id === null && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => setLinkTaskOpen(true)}
                disabled={!canManage || recordReading}
                aria-busy={recordReading}
                data-testid="link-task-btn"
              >
                Task 연결
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              onClick={handleMarkNotActionable}
              disabled={markNotActionableDisabled}
              aria-busy={markNotActionableBusy}
              data-testid="mark-not-actionable-btn"
            >
              조치 불필요 표시
            </Button>
          </fieldset>
        </div>
      </div>

      {/* Modals */}
      <AddEvidenceModal
        findingId={finding.id}
        managedSystemId={finding.primary_managed_system_id}
        canSubmit={canManage}
        open={addEvidenceOpen}
        onClose={() => setAddEvidenceOpen(false)}
      />
      <LinkEvidenceModal
        findingId={finding.id}
        managedSystemId={finding.primary_managed_system_id}
        canSubmit={canManage}
        open={linkEvidenceOpen}
        onClose={() => setLinkEvidenceOpen(false)}
      />
      <LinkTaskModal
        finding={finding}
        canSubmit={canManage && confirmed?.linked_task_id === null}
        open={linkTaskOpen}
        onClose={() => setLinkTaskOpen(false)}
      />
    </>
  );
}

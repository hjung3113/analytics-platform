// FullFindingDetail — composition/rendering for a loaded Finding.
// Detail and execution state live in their Finding-owned section controllers.

import {
  RereadFailedNotice,
  type RereadQuery,
  rereadFailure,
} from '../../../../components/RereadFailedNotice';
import { withdrawsRecord } from '../../../../lib/query/refused-read';
import { ProgressNotesSection } from '../../../cross-system/progress-notes/ProgressNotesSection';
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
  SkeletonBlocks,
  UserChip,
  personFallbackLabel,
} from '@ap/ui';
import { Lock } from 'lucide-react';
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

interface FullFindingDetailProps {
  finding: FindingDto;
  /** Raw Finding detail query so one RereadFailedNotice covers the record and its drawn sub-reads (#5016). */
  detailQuery?: RereadQuery;
  /** The host's frame already shows the title; the summary section keeps only 요약 and the text (#1168 C-1). */
  titleInHeader?: boolean;
}
export function FullFindingDetail({
  finding,
  detailQuery,
  titleInHeader,
}: FullFindingDetailProps): React.ReactElement {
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
    linkedVocTitle,
    linkedVocDisplayId,
    linkedClusterTitle,
    linkedClusterDisplayId,
    linkedTaskQuery,
    canManage,
    handleMarkNotActionable,
    markNotActionableDisabled,
    notActionableHistory,
    rereadQueries: controllerRereadQueries,
  } = useFindingDetailController(finding);
  const creatorName = actorsById.get(finding.created_by);
  const creatorRateLimited = !creatorName && isRateLimited(actorsError);
  const creatorUnavailableLabel = personFallbackLabel({});
  const executionController = useFindingExecutionSection(finding);
  const evidenceVocs = useFindingEvidenceVocs(finding.id);
  const highlightsQuery = useEvidenceHighlights(finding.id);
  // Only kept re-read failures (data already on screen, whole re-read failed, not refused)
  // belong in RereadFailedNotice; first-read failures render their own section error UI.
  const keptRereadQueries = [
    ...(detailQuery ? [detailQuery] : []),
    ...controllerRereadQueries,
    ...(executionController.rereadQuery ? [executionController.rereadQuery] : []),
    ...(evidenceVocs.rereadQueries ?? []),
    highlightsQuery,
  ].filter(
    (read) =>
      read.isError &&
      read.data !== undefined &&
      read.isRefetchError !== false &&
      !withdrawsRecord(read.error),
  );
  const rereadNotice = rereadFailure(...keptRereadQueries);
  const { canLink } = useHostSeam();
  const linkedTaskTo = searchHref('/tasks', {
    view: 'backlog',
    param: finding.linked_task_id ?? undefined,
  });
  const linkedTaskLabel = (
    <>
      <span>{linkedTaskQuery.data?.title ?? GLOSSARY.linkedTask}</span>
      <span className="shrink-0 whitespace-nowrap font-mono text-xs text-text-muted">
        {linkedTaskQuery.data?.display_id ??
          (finding.linked_task_id !== null ? shortId(finding.linked_task_id) : '')}
      </span>
    </>
  );
  const sourceId = 'source_id' in finding ? finding.source_id : null;
  const linkedVocLabel = (
    <>
      <span>{linkedVocTitle ?? GLOSSARY.linkedVoc}</span>
      <span className="font-mono text-xs text-text-muted">
        {linkedVocDisplayId ?? (sourceId !== null ? shortId(sourceId) : '')}
      </span>
    </>
  );
  const linkedClusterLabel = (
    <>
      <span>{linkedClusterTitle ?? GLOSSARY.linkedCluster}</span>
      <span className="font-mono text-xs text-text-muted">{linkedClusterDisplayId}</span>
    </>
  );
  const linkedSourceTo =
    sourceId === null
      ? null
      : finding.source_type === 'voc'
        ? searchHref('/vocs', { view: 'inbox', selected: sourceId })
        : `/voc-clusters/${sourceId}`;

  return (
    <>
      <div className="flex h-full flex-col" data-testid="finding-detail-panel">
        <DetailPanelSectionNav sections={DETAIL_SECTIONS} scrollRef={scrollRef} />

        <div
          ref={scrollRef}
          tabIndex={-1}
          className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-6 py-6 outline-hidden"
        >
          {rereadNotice ? <RereadFailedNotice failure={rereadNotice} detailRef={scrollRef} /> : null}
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
              canManage={canManage}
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
                  canLink(linkedTaskTo) ? (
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
          <FindingExecutionRequestDraftSlot finding={finding} controller={executionController} />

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
                {finding.source_type === 'voc' && linkedSourceTo !== null ? (
                  canLink(linkedSourceTo) ? (
                    <HostLink to={linkedSourceTo} className={LINKED_SOURCE_CLASS}>
                      {linkedVocLabel}
                    </HostLink>
                  ) : (
                    <span className={LINKED_SOURCE_CLASS}>{linkedVocLabel}</span>
                  )
                ) : finding.source_type === 'voc_cluster' &&
                  linkedSourceTo !== null &&
                  linkedClusterDisplayId !== null ? (
                  // #1174b U2-2: named only after an authorized Cluster read succeeds;
                  // a denied or not-found read renders the safe placeholder below.
                  canLink(linkedSourceTo) ? (
                    <HostLink to={linkedSourceTo} className={LINKED_SOURCE_CLASS}>
                      {linkedClusterLabel}
                    </HostLink>
                  ) : (
                    <span className={LINKED_SOURCE_CLASS}>{linkedClusterLabel}</span>
                  )
                ) : (
                  <span className="text-text-muted">—</span>
                )}
              </FieldRow>
              <FieldRow label="근거 VOC" inset="none">
                {evidenceVocs.status === 'loading' ? (
                  <div className="w-40" aria-label="근거 VOC 불러오는 중">
                    <SkeletonBlocks blocks={[{ kind: 'body', size: 'compact', width: 'full' }]} />
                  </div>
                ) : evidenceVocs.status === 'error' ? (
                  <p className="text-sm text-text-danger">근거 VOC 목록을 불러오지 못했습니다.</p>
                ) : evidenceVocs.items.length === 0 ? (
                  <span className="text-text-muted">—</span>
                ) : (
                  <div className="flex flex-col items-end gap-1.5" data-testid="linked-evidence-voc-list">
                    {evidenceVocs.items.map((item) => {
                      if (item.kind === 'loading') {
                        return (
                          <span key={item.linkId} className="text-sm text-text-muted">
                            불러오는 중…
                          </span>
                        );
                      }
                      if (item.kind === 'error') {
                        return (
                          <span key={item.linkId} className="text-sm text-text-danger">
                            근거 VOC를 불러오지 못했습니다.
                          </span>
                        );
                      }
                      if (item.kind === 'restricted') {
                        return (
                          <span
                            key={item.linkId}
                            className="inline-flex items-center gap-1.5 text-sm text-text-muted"
                            data-testid="linked-evidence-voc-restricted"
                          >
                            <span className="inline-flex items-center gap-1 rounded border border-border-subtle bg-surface-blocked px-2 py-0.5 text-xs font-medium text-text-muted">
                              <Lock className="h-3 w-3" aria-hidden="true" />
                              권한 제한
                            </span>
                            <span>접근할 수 없는 항목</span>
                          </span>
                        );
                      }
                      const vocTo = searchHref('/vocs', { view: 'inbox', selected: item.vocId });
                      const label = (
                        <>
                          <span>{item.title}</span>
                          <span className="font-mono text-xs text-text-muted">{item.displayId}</span>
                        </>
                      );
                      return canLink(vocTo) ? (
                        <HostLink key={item.linkId} to={vocTo} className={LINKED_SOURCE_CLASS}>
                          {label}
                        </HostLink>
                      ) : (
                        <span key={item.linkId} className={LINKED_SOURCE_CLASS}>
                          {label}
                        </span>
                      );
                    })}
                  </div>
                )}
              </FieldRow>
            </FieldList>
          </div>

          <SectionDivider />

          {/* Progress notes (#377) — timeline visible to any finding reader;
              composer gated to finding.manage (backend authoritative). */}
          <div data-anchor="notes" className="flex flex-col gap-2">
            <PanelSectionTitle>진행 메모</PanelSectionTitle>
            <ProgressNotesSection
              resource={{ kind: 'finding', id: finding.id }}
              canCompose={canManage}
              actorNamesById={actorsById}
              actorsPending={actorsPending}
              renderStatusBadge={(status: FindingStatus) => (
                <FitBadge>{FINDING_STATUS_LABELS[status]}</FitBadge>
              )}
            />
          </div>
        </div>

        {/* CTA Footer */}
        <div className="sticky bottom-0 shrink-0 bg-surface-canvas border-t border-border-subtle px-6 py-3 flex flex-col gap-2">
          <FindingExecutionRequestActions
            controller={executionController}
            canManage={canManage}
            linkedTaskId={finding.linked_task_id}
          />
          <fieldset className="m-0 flex min-w-0 flex-wrap items-center gap-2 border-0 p-0">
            <legend className="sr-only">보조 작업</legend>
            {(executionController.pendingTaskRequest || finding.linked_task_id !== null) && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => executionController.setRequestTaskOpen(true)}
                disabled={!canManage}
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
              disabled={!canManage}
              data-testid="add-evidence-btn"
            >
              {GLOSSARY.addEvidence}
            </Button>

            {/* Link Existing Evidence — gated to finding.manage; backend authoritative */}
            <Button
              variant="outline"
              size="sm"
              onClick={() => setLinkEvidenceOpen(true)}
              disabled={!canManage}
              data-testid="link-evidence-btn"
            >
              기존 근거 연결
            </Button>
            {finding.linked_task_id === null && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => setLinkTaskOpen(true)}
                disabled={!canManage}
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
        open={addEvidenceOpen}
        onClose={() => setAddEvidenceOpen(false)}
      />
      <LinkEvidenceModal
        findingId={finding.id}
        managedSystemId={finding.primary_managed_system_id}
        open={linkEvidenceOpen}
        onClose={() => setLinkEvidenceOpen(false)}
      />
      <LinkTaskModal finding={finding} open={linkTaskOpen} onClose={() => setLinkTaskOpen(false)} />
    </>
  );
}

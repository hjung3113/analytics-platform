import { apiPath, isApiPathId } from '../../../../lib/api/path';
import { apiHref } from '../../../../lib/api/client';
/**
 * TriagePanel — full read+pick pass (Chunk 2) + mutation wire-up (C3.2).
 *
 * Prototype ref: screen-voc-create.jsx:393-587
 * Renders the right-column detail panel in the WorkbenchShell triage view.
 *
 * C3.2: wires useUndoableMutation into TriageActions for optimistic mutation,
 * 4-sec undo (undo marks the call; the request keeps running and is
 * compensated if it succeeds), and full error matrix.
 *
 * Token translations (PROTOTYPE-TO-PACK17.md §3.5):
 *   .panel-scroll → pt-7 pr-6 pb-8 pl-6 overflow-y-auto flex-1
 *   .panel-section → mb-8 (last child mb-0)
 *   .panel-footer handled by TriageActions component
 */

import { formatRecordDocumentTitle } from '../../../../lib/host/document-title-format';
import { useHostTitle } from '../../../../lib/host/host-seam';
import {
  type FindingSeverity,
  type VocListItem,
  isTipTapDocStructurallyEmpty,
} from '@ap/feature-shared';
import { AnalyticsAreaPicker, ReporterStatusBadge } from '../../../../ui/index';
import {
  DetailPanelFullscreenToggle,
  DetailPanelSectionNav,
  PanelSectionTitle,
  PanelTitleBlock,
  RichContentRenderer,
  type TipTapDoc,
} from '@ap/ui';
import type * as React from 'react';

import { ATTACHMENT_FALLBACK_LABEL } from '../../../../lib/copy/attachments';
import { GLOSSARY } from '../../../../lib/copy/glossary';
import {
  SEMANTIC_VOC_RECOMMENDATIONS_LABEL,
  VOC_TRIAGE_SUMMARY_SECTION_LABEL,
} from '../../../../lib/copy/voc';
import {
  VOC_ALREADY_POSTPONED_LABEL,
  VOC_POSTPONE_INVALID_STATE_LABEL,
} from '../../../../lib/copy/voc-views';
import { FeatureTimestamp } from '../../../../components/FeatureTimestamp';
import type { TriagePanelDrafts } from '../../hooks/useTriagePanelState';
import type {
  PostponedMark,
  TriageQueueOutcome,
  WriteVersionSource,
} from '../../hooks/useTriageQueue';
import type { TriageInput } from '../../lib/triage-types';
import { VocHeaderActions } from '../detail/DetailHeader';
import { ClusterSectionReadOnly } from './ClusterSectionReadOnly';
import { OwnerPicker } from './OwnerPicker';
import { type SeverityLevel, SeverityPicker } from './SeverityPicker';
import { TriageActions } from './TriageActions';
import { TriageSummaryCard } from './TriageSummaryCard';
import { useTriagePanelController } from './useTriagePanelController';

// ── Props ─────────────────────────────────────────────────────────────────────

export interface TriagePanelProps {
  voc: VocListItem;
  panelDrafts?: TriagePanelDrafts;
  postponedMark?: PostponedMark | undefined;
  serverReviewPostponedAt?: string | null;
  knownVersions?: ReadonlyMap<string, string>;
  getKnownVersion?: (vocId: string) => string | undefined;
  onWriteVersion?: (
    input: TriageInput,
    updatedAt: string | undefined,
    source: WriteVersionSource,
  ) => void;
  /**
   * Called when a triage action is triggered. For non-mutation side-effects.
   */
  onAct?: (
    kind: 'confirm' | 'finding' | 'skip',
    /** Finding defaults and committed source context for the finding action. */
    context?: {
      vocId: string;
      managedSystemId: string;
      analyticsAreaId: string | null;
      title: string;
      severity: FindingSeverity;
    },
  ) => void;
  /**
   * C3.2: Optimistic remove — called synchronously on confirm/finding/skip
   * so the queue filters this VOC out immediately.
   */
  onOptimisticRemove?: (vocId: string, input?: TriageInput) => void;
  onOptimisticPostpone?: (vocId: string, input?: TriageInput) => void;
  /** Called after a successful, non-undone confirm for a received VOC. */
  onConfirmSuccess?: (voc: VocListItem, dismissUndo: () => void) => void;
  /** Closes a matching Public Update editor before triage compensation starts. */
  onUndoConfirm?: (vocId: string) => void;
  /** Count only successfully committed actions in the mounted screen session. */
  onProcessed?: (delta: 1 | -1) => void;
  /**
   * C3.2: Optimistic restore — called on error to re-insert the VOC into
   * the queue (stale_write, rate_limited, permission.denied paths).
   */
  onMutationFailure?: (vocId: string) => void;
  onQueueOutcome?: (input: TriageInput, outcome: TriageQueueOutcome) => void;
  onOptimisticRollback?: (vocId: string, input?: TriageInput) => void;
  onOptimisticRestore?: (vocId: string, input?: TriageInput, markVersion?: string) => void;
}

// ── Component ─────────────────────────────────────────────────────────────────

// FO ADR-0051 groups the prototype's seven sections into four. The recommendation
// section is always present because FO ADR-0034 candidates are workspace-wide.
function buildTriageSections() {
  return [
    { id: 'overview', label: '개요' },
    { id: 'assignment', label: '담당 배정' },
    { id: 'similar', label: SEMANTIC_VOC_RECOMMENDATIONS_LABEL },
    { id: 'summary', label: VOC_TRIAGE_SUMMARY_SECTION_LABEL },
  ];
}

export function TriagePanel({
  voc,
  panelDrafts,
  postponedMark,
  serverReviewPostponedAt,
  knownVersions,
  getKnownVersion,
  onWriteVersion,
  onAct,
  onOptimisticRemove,
  onOptimisticPostpone,
  onConfirmSuccess,
  onUndoConfirm,
  onProcessed,
  onOptimisticRestore,
  onOptimisticRollback,
  onQueueOutcome,
  onMutationFailure,
}: TriagePanelProps): React.ReactElement {
  const {
    base,
    effectiveReviewPostponedAt,
    panelState,
    baseline,
    dispatch,
    dirty,
    vocDetailQuery,
    scrollRef,
    candidates,
    actorMap,
    actorsPending,
    analyticsAreasQuery,
    aaOptions,
    currentOwnerId,
    baselineAreaName,
    stagedAreaName,
    panelLocked,
    isSubmitting,
    awaitingRefresh,
    handleConfirmOrFinding,
    handleSkip,
  } = useTriagePanelController({
    voc,
    ...(panelDrafts !== undefined ? { panelDrafts } : {}),
    ...(postponedMark !== undefined ? { postponedMark } : {}),
    ...(serverReviewPostponedAt !== undefined ? { serverReviewPostponedAt } : {}),
    ...(knownVersions !== undefined ? { knownVersions } : {}),
    ...(getKnownVersion !== undefined ? { getKnownVersion } : {}),
    ...(onWriteVersion !== undefined ? { onWriteVersion } : {}),
    ...(onAct !== undefined ? { onAct } : {}),
    ...(onOptimisticRemove !== undefined ? { onOptimisticRemove } : {}),
    ...(onOptimisticPostpone !== undefined ? { onOptimisticPostpone } : {}),
    ...(onConfirmSuccess !== undefined ? { onConfirmSuccess } : {}),
    ...(onUndoConfirm !== undefined ? { onUndoConfirm } : {}),
    ...(onProcessed !== undefined ? { onProcessed } : {}),
    ...(onMutationFailure !== undefined ? { onMutationFailure } : {}),
    ...(onQueueOutcome !== undefined ? { onQueueOutcome } : {}),
    ...(onOptimisticRollback !== undefined ? { onOptimisticRollback } : {}),
    ...(onOptimisticRestore !== undefined ? { onOptimisticRestore } : {}),
  });
  const documentTitleRecord =
    vocDetailQuery.isSuccess &&
    !vocDetailQuery.isFetching &&
    vocDetailQuery.data?.id === voc.id &&
    vocDetailQuery.data !== undefined &&
    'title' in vocDetailQuery.data
      ? formatRecordDocumentTitle({
          displayId: vocDetailQuery.data.display_id,
          title: vocDetailQuery.data.title,
        })
      : null;
  useHostTitle(documentTitleRecord);

  // ── render ─────────────────────────────────────────────────────────────────

  const triageSections = buildTriageSections();

  return (
    <div className="flex flex-col h-full bg-surface-detail border-l border-border-subtle overflow-hidden">
      {/* Panel header */}
      <div className="flex items-center justify-between h-toolbar px-5 border-b border-border-subtle shrink-0">
        <span className="font-mono text-xs text-text-muted tabular-nums">{base.display_id}</span>
        <div className="flex items-center gap-1">
          <VocHeaderActions vocId={base.id} displayId={base.display_id} />
          <DetailPanelFullscreenToggle />
        </div>
      </div>

      {/* Section nav — grouped per FO ADR-0051; no shared nav behavior changes. */}
      <DetailPanelSectionNav key={base.id} sections={triageSections} scrollRef={scrollRef} />

      {/* Scrollable body — V1b document rhythm (no dividers, typographic-only hierarchy) */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto pt-7 pr-6 pb-8 pl-6">
        {/* FO ADR-0051 intentionally groups the real description into Overview. */}
        <div className="mb-8" data-anchor="overview">
          <PanelTitleBlock title={base.title} titleTabIndex={-1} inset="none" className="mb-2" />
          <div className="flex items-center gap-2 text-xs text-text-muted mb-4">
            <ReporterStatusBadge status={base.reporter_facing_status} />
            <span aria-hidden="true">·</span>
            <span><FeatureTimestamp at={base.created_at} notation="summary" /></span>
          </div>
          <div data-testid="triage-description-region">
            {vocDetailQuery.isLoading && !vocDetailQuery.data ? (
              <p className="text-xs text-text-muted">불러오는 중…</p>
            ) : vocDetailQuery.data && 'description_rich_content' in vocDetailQuery.data ? (
              isTipTapDocStructurallyEmpty(vocDetailQuery.data.description_rich_content) ? (
                <p className="text-sm text-text-muted">본문 없음</p>
              ) : (
                <div className="text-sm text-text-secondary leading-relaxed">
                  <RichContentRenderer
                    doc={vocDetailQuery.data.description_rich_content as TipTapDoc}
                    mode="internal"
                    attachments={vocDetailQuery.data.attachments}
                    attachmentFallbackLabel={ATTACHMENT_FALLBACK_LABEL}
                    surface="voc-description"
                    resolveAttachmentUrl={id => isApiPathId(id) ? apiHref(apiPath`/attachments/${id}/download`) : null}
                  />
                </div>
              )
            ) : vocDetailQuery.data ? (
              <div className="rounded-md border border-dashed border-border-subtle p-3 text-sm text-text-muted">
                본문을 표시할 수 없습니다 — 이 VOC의 상세 내용을 볼 권한이 없습니다.
              </div>
            ) : vocDetailQuery.isError ? (
              <div className="rounded-md border border-dashed border-border-subtle p-3 text-sm text-text-muted">
                본문을 불러오지 못했습니다.
              </div>
            ) : (
              <p className="text-xs text-text-muted">불러오는 중…</p>
            )}
          </div>
        </div>

        <div className="mb-8" data-anchor="assignment">
          <div className="mb-6">
            <PanelSectionTitle>심각도 결정</PanelSectionTitle>
            <SeverityPicker
              value={(panelState.severity as SeverityLevel) ?? null}
              onChange={(sev) => {
                dispatch({ type: 'set_severity', severity: sev });
              }}
              disabled={panelLocked || isSubmitting}
            />
          </div>

          <div className="mb-6">
            <PanelSectionTitle>담당자 배정 (선택)</PanelSectionTitle>
            <OwnerPicker
              candidates={candidates}
              value={currentOwnerId}
              onChange={({ ownerUserId, ownerTeamId }) => {
                dispatch({ type: 'set_owner', ownerUserId, ownerTeamId });
              }}
            />
            <p className="text-xs text-text-muted mt-2 leading-relaxed">
              미지정 상태로 확정할 수 있으며 {GLOSSARY.owner}는 나중에 지정할 수 있습니다.
            </p>
          </div>

          <div>
            <PanelSectionTitle>분석 영역 연결</PanelSectionTitle>
            {analyticsAreasQuery.isLoading ? (
              <p className="text-xs text-text-muted">분석 영역을 불러오는 중입니다.</p>
            ) : analyticsAreasQuery.isError ? (
              <p className="text-xs text-text-danger">분석 영역을 불러오지 못했습니다.</p>
            ) : aaOptions.length === 0 ? (
              <p className="text-xs text-text-muted">
                이 시스템에 선택할 수 있는 분석 영역이 없습니다.
              </p>
            ) : (
              <AnalyticsAreaPicker
                options={aaOptions}
                value={panelState.analyticsAreaId}
                onChange={(id) => {
                  dispatch({ type: 'set_analytics_area', analyticsAreaId: id });
                }}
                placeholder="분석 영역 선택"
                testId="triage-aa-picker"
              />
            )}
            <p className="text-xs text-text-muted mt-2 leading-relaxed">
              분석 영역은 권한 경계가 아닙니다. 분류·기본값 용도로만 사용됩니다.
            </p>
          </div>
        </div>

        {/* Semantic recommendations remain separate from the same-MS peer count. */}
        <ClusterSectionReadOnly vocId={base.id} similarCount={base.similar_count ?? 0} />

        {/* Compact changed-fields summary */}
        <div className="mb-0" data-anchor="summary">
          <PanelSectionTitle>{VOC_TRIAGE_SUMMARY_SECTION_LABEL}</PanelSectionTitle>
          <TriageSummaryCard
            panelState={panelState}
            baseline={baseline}
            actorMap={actorMap}
            actorsPending={actorsPending}
            baselineAnalyticsAreaName={baselineAreaName}
            analyticsAreaName={stagedAreaName}
            currentReporterStatus={base.reporter_facing_status}
            triageState={base.triage_state}
          />
        </div>
      </div>

      {/* Panel footer */}
      <TriageActions
        skipDisabledReason={
          base.triage_state !== 'untriaged'
            ? VOC_POSTPONE_INVALID_STATE_LABEL
            : effectiveReviewPostponedAt != null
              ? VOC_ALREADY_POSTPONED_LABEL
              : undefined
        }
        canConfirm={(dirty || base.triage_state !== 'triaged') && !panelLocked}
        submitting={isSubmitting || awaitingRefresh}
        onConfirm={() => {
          handleConfirmOrFinding('confirm');
        }}
        onFinding={() => {
          handleConfirmOrFinding('finding');
        }}
        onSkip={handleSkip}
      />
    </div>
  );
}

TriagePanel.displayName = 'TriagePanel';

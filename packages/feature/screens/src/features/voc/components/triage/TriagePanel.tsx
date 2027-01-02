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
 *   .panel-scroll → pt-7 px-5 pb-8 overflow-y-auto
 *   .panel-section → mb-8 (last child mb-0)
 *   .panel-footer handled by TriageActions component
 */

import { ReadAgainButton, RereadFailedNotice } from '../../../../components/RereadFailedNotice';
import { listView } from '../../../../lib/query/list-view';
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
  PanelSectionTitle,
  PanelTitleBlock,
  RichContentRenderer,
  type TipTapDoc,
} from '@ap/ui';
import * as React from 'react';

import { ATTACHMENT_FALLBACK_LABEL } from '../../../../lib/copy/attachments';
import { GLOSSARY } from '../../../../lib/copy/glossary';
import { VOC_TRIAGE_SUMMARY_SECTION_LABEL } from '../../../../lib/copy/voc';
import {
  VOC_ALREADY_POSTPONED_LABEL,
  VOC_POSTPONE_INVALID_STATE_LABEL,
  VOC_TRIAGE_PANEL_REGION_LABELS,
} from '../../../../lib/copy/voc-views';
import { FeatureTimestamp } from '../../../../components/FeatureTimestamp';
import type { TriagePanelDrafts } from '../../hooks/useTriagePanelState';
import type { TriageOwnWrites } from '../../hooks/useTriageOwnWrites';
import type { TriageInput } from '../../lib/triage-types';
import { VocHeaderActions } from '../detail/DetailHeader';
import { ClusterSectionReadOnly } from './ClusterSectionReadOnly';
import { OwnerPicker } from './OwnerPicker';
import { PanelContent } from './PanelContent';
import { type SeverityLevel, SeverityPicker } from './SeverityPicker';
import { TriageActions } from './TriageActions';
import { TriageSummaryCard } from './TriageSummaryCard';
import { useTriagePanelController } from './useTriagePanelController';

// ── Props ─────────────────────────────────────────────────────────────────────

export interface TriagePanelProps {
  voc: VocListItem;
  panelDrafts?: TriagePanelDrafts;
  ownWrites?: TriageOwnWrites;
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
  onOptimisticRemove?: (vocId: string) => void;
  onOptimisticPostpone?: (vocId: string) => boolean | undefined;
  /** Called after a successful, non-undone confirm for a received VOC. */
  onConfirmSuccess?: (voc: VocListItem, dismissUndo: () => void, confirmation: TriageInput) => void;
  /** Closes a matching Public Update editor before triage compensation starts. */
  onUndoConfirm?: (confirmation: TriageInput) => void;
  /** Count only successfully committed actions in the mounted screen session. */
  onProcessed?: (delta: 1 | -1) => void;
  /**
   * C3.2: Optimistic restore — called on error to re-insert the VOC into
   * the queue (stale_write, rate_limited, permission.denied paths).
   */
  onMutationFailure?: (vocId: string) => void;
  onArchived?: (vocId: string) => void;
  onOptimisticRollback?: (vocId: string) => void;
  onOptimisticRestore?: (vocId: string) => void;
}

// ── Component ─────────────────────────────────────────────────────────────────

export function TriagePanel({
  voc: row,
  panelDrafts,
  ownWrites,
  onAct,
  onOptimisticRemove,
  onOptimisticPostpone,
  onConfirmSuccess,
  onUndoConfirm,
  onProcessed,
  onOptimisticRestore,
  onOptimisticRollback,
  onArchived,
  onMutationFailure,
}: TriagePanelProps): React.ReactElement {
  const {
    voc,
    running,
    panelState,
    baseline,
    dispatch,
    dirty,
    vocDetailQuery,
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
    handleConfirmOrFinding,
    handleSkip,
  } = useTriagePanelController({
    voc: row,
    ...(panelDrafts !== undefined ? { panelDrafts } : {}),
    ...(ownWrites !== undefined ? { ownWrites } : {}),
    ...(onAct !== undefined ? { onAct } : {}),
    ...(onOptimisticRemove !== undefined ? { onOptimisticRemove } : {}),
    ...(onOptimisticPostpone !== undefined ? { onOptimisticPostpone } : {}),
    ...(onConfirmSuccess !== undefined ? { onConfirmSuccess } : {}),
    ...(onUndoConfirm !== undefined ? { onUndoConfirm } : {}),
    ...(onProcessed !== undefined ? { onProcessed } : {}),
    ...(onMutationFailure !== undefined ? { onMutationFailure } : {}),
    ...(onArchived !== undefined ? { onArchived } : {}),
    ...(onOptimisticRollback !== undefined ? { onOptimisticRollback } : {}),
    ...(onOptimisticRestore !== undefined ? { onOptimisticRestore } : {}),
  });
  const areas = listView({ reads: [analyticsAreasQuery], rows: aaOptions.length });
  const areaSection = React.useRef<HTMLDivElement>(null);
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

  const descriptionShown = vocDetailQuery.data !== undefined && 'description_rich_content' in vocDetailQuery.data;

  // The next VOC starts at its first line and its first question. Which of these boxes scrolls follows from the width.
  const scrollRef = React.useRef<HTMLDivElement>(null);
  React.useLayoutEffect(() => {
    const body = scrollRef.current;
    if (body) for (const box of [body, ...body.children]) box.scrollTop = 0;
  }, [voc.id]);

  // ── render ─────────────────────────────────────────────────────────────────

  return (
    <div className="flex flex-col h-full bg-surface-detail border-l border-border-subtle overflow-hidden">
      {/* Panel header */}
      <div className="flex items-center justify-between h-toolbar px-5 border-b border-border-subtle shrink-0">
        <span className="font-mono text-xs text-text-muted tabular-nums">{voc.display_id}</span>
        <div className="flex items-center gap-1">
          <VocHeaderActions vocId={voc.id} displayId={voc.display_id} />
          <DetailPanelFullscreenToggle />
        </div>
      </div>

      {/* Side by side from `@3xl` of `triage-panel`, each column with its own scroll; below it one scroll with the decision under the text.
          The actions stand outside every scroll, so they are in view in both. */}
      <div className="flex min-h-0 flex-1 flex-col @3xl/triage-panel:grid @3xl/triage-panel:grid-cols-[minmax(0,1fr)_21.25rem] @3xl/triage-panel:grid-rows-[minmax(0,1fr)_auto]">
        <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto @3xl/triage-panel:contents">
          <div
            role="region"
            aria-label={VOC_TRIAGE_PANEL_REGION_LABELS.text}
            // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a long text has nothing to focus, and the keyboard has to scroll it
            tabIndex={0}
            className="px-5 pt-7 focus-visible:-outline-offset-2 @3xl/triage-panel:col-start-1 @3xl/triage-panel:row-span-2 @3xl/triage-panel:row-start-1 @3xl/triage-panel:min-h-0 @3xl/triage-panel:overflow-y-auto"
          >
            <div className="mb-8">
              <PanelTitleBlock title={voc.title} titleTabIndex={-1} inset="none" className="mb-2" />
              <div className="flex items-center gap-2 text-xs text-text-muted mb-4">
                <ReporterStatusBadge status={voc.reporter_facing_status} />
                <span aria-hidden="true">·</span>
                <span><FeatureTimestamp at={voc.created_at} notation="summary" /></span>
              </div>
              {/* A link in the text leaves with its VOC, or with the text when a refusal withdraws it; the panel takes the focus it held. */}
              <PanelContent key={`${voc.id} ${descriptionShown}`}>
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
              </PanelContent>
            </div>
            {/* Semantic recommendations remain separate from the same-MS peer count. */}
            <ClusterSectionReadOnly vocId={voc.id} similarCount={voc.similar_count ?? 0} />
          </div>
          <div
            role="region"
            aria-label={VOC_TRIAGE_PANEL_REGION_LABELS.decision}
            className="break-keep px-5 pb-8 @3xl/triage-panel:col-start-2 @3xl/triage-panel:row-start-1 @3xl/triage-panel:min-h-0 @3xl/triage-panel:overflow-y-auto @3xl/triage-panel:border-l @3xl/triage-panel:border-border-subtle @3xl/triage-panel:pt-7"
          >
            <div className="mb-8">
              <div className="mb-8">
                <PanelSectionTitle>심각도 결정</PanelSectionTitle>
                <SeverityPicker
                  value={(panelState.severity as SeverityLevel) ?? null}
                  onChange={(sev) => {
                    dispatch({ type: 'set_severity', severity: sev });
                  }}
                  disabled={panelLocked}
                />
              </div>

              <div className="mb-8">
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

              <div ref={areaSection} tabIndex={-1}>
                <PanelSectionTitle>분석 영역 연결</PanelSectionTitle>
                {areas.notice && <div className="mb-2"><RereadFailedNotice failure={areas.notice} detailRef={areaSection} framed /></div>}
                {areas.body === 'waiting' ? (
                  <p className="text-xs text-text-muted">분석 영역을 불러오는 중입니다.</p>
                ) : areas.body === 'failed' ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <p role="alert" className="text-xs text-text-danger">분석 영역을 불러오지 못했습니다.</p>
                    <ReadAgainButton failure={{ count: 0, retrying: false, onRetry: areas.retry }} />
                  </div>
                ) : areas.body === 'empty' ? (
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
            {/* Compact changed-fields summary */}
            <div className="mb-0">
              <PanelSectionTitle>{VOC_TRIAGE_SUMMARY_SECTION_LABEL}</PanelSectionTitle>
              <TriageSummaryCard
                panelState={panelState}
                baseline={baseline}
                actorMap={actorMap}
                actorsPending={actorsPending}
                baselineAnalyticsAreaName={baselineAreaName}
                analyticsAreaName={stagedAreaName}
                currentReporterStatus={voc.reporter_facing_status}
                triageState={voc.triage_state}
              />
            </div>
          </div>
        </div>
        <div className="shrink-0 @3xl/triage-panel:col-start-2 @3xl/triage-panel:row-start-2 @3xl/triage-panel:border-l @3xl/triage-panel:border-border-subtle">
          <TriageActions
            skipDisabledReason={
              voc.triage_state !== 'untriaged'
                ? VOC_POSTPONE_INVALID_STATE_LABEL
                : voc.review_postponed_at != null
                  ? VOC_ALREADY_POSTPONED_LABEL
                  : undefined
            }
            canConfirm={(dirty || voc.triage_state !== 'triaged') && !panelLocked}
            submitting={isSubmitting || running}
            onConfirm={() => {
              handleConfirmOrFinding('confirm');
            }}
            onFinding={() => {
              handleConfirmOrFinding('finding');
            }}
            onSkip={handleSkip}
          />
        </div>
      </div>
    </div>
  );
}

TriagePanel.displayName = 'TriagePanel';

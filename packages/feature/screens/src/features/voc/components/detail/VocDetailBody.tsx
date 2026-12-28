import type { VocDetailEnvelope } from '@ap/feature-shared';
import { Button, DetailPanelSectionNav, DirtyConfirmation, type PanelSection } from '@ap/ui';
import * as React from 'react';

import { CreateFindingModal } from '../../../cross-system/create-finding/CreateFindingModal';
import { TaskRequestDraftCard } from '../../../cross-system/request-task/TaskRequestDraftCard';
import { vocEvidenceSummaryDefault } from '../../../cross-system/request-task/evidence-summary';
import type { MeResponse } from '../../../../lib/api/me';
import { SAME_MANAGED_SYSTEM_VOC_LABEL, VOC_FOLLOW_UP_COPY } from '../../../../lib/copy/voc';
import { ComposerSection } from './ComposerSection';
import { type ConversationTabSignal, ConversationTimeline } from './ConversationTimeline';
import { DescriptionSection } from './DescriptionSection';
import { VOC_DETAIL_SECTIONS } from './FullDetailView';
import { IdentityMetadataStrip, IdentitySection } from './IdentitySection';
import { LinkedEntityTrailSection, hasVisibleFollowUp } from './LinkedEntityTrailSection';
import { LinkedExecutionSection } from './LinkedExecutionSection';
import { NextActionFooter } from './NextActionFooter';
import { NoFollowUpSection } from './NoFollowUpSection';
import { PublicUpdateReviewModal } from './PublicUpdateReviewModal';
import { type RereadFailure, RereadFailedNotice } from './RereadFailedNotice';
import { SimilarVocSection } from './SimilarVocSection';
import { TriageBlock } from './TriageBlock';
import type { DetailCloseGuard } from './useDetailCloseGuard';
import { useVocDetailPanelController } from './useVocDetailPanelController';

/** Semantic sections for a host-owned detail frame; no SDK dependency in feature screens. */
export interface VocDetailRegionLayout {
  /** Drawn by the host above its scroll area: body and activity are separate boxes there, so nothing inside one stays in view over the other. */
  notice?: React.ReactNode;
  regions: { body: React.ReactNode; properties?: React.ReactNode; activity?: React.ReactNode };
  footer: React.ReactNode;
  /** Section entries for the host's narrow-width navigation (reporter arm has no 분류). */
  sections: PanelSection[];
}
export type RenderVocDetailRegions = (layout: VocDetailRegionLayout) => React.ReactNode;

export interface VocDetailBodyProps {
  voc: VocDetailEnvelope;
  vocId: string;
  managedSystemId?: string;
  closeGuard: DetailCloseGuard;
  /** A re-read of `voc` that failed: said above the content, which stays. */
  failure?: RereadFailure | null;
  isReporterOnOwnVoc: boolean;
  canRenderAllowedTask: boolean;
  me: MeResponse | null;
  /** The host's frame already shows the title; the body omits its own (#1168 C-1). */
  titleInHeader?: boolean;
  /** Optional host layout. Omission keeps the standalone section navigation and scroll frame. */
  renderRegions?: RenderVocDetailRegions;
}

/** The VOC detail below its header: section nav, sections, footer and the dialogs. A host places it in its own frame. */
export function VocDetailBody({
  voc,
  vocId,
  managedSystemId,
  closeGuard,
  failure = null,
  isReporterOnOwnVoc,
  canRenderAllowedTask,
  me,
  titleInHeader,
  renderRegions,
}: VocDetailBodyProps): React.ReactElement {
  const { setComposerDirty, setDiscardHandler, dirtyConfirmOpen, confirmClose, cancelClose, guard } = closeGuard;
  const {
    createFindingOpen,
    setCreateFindingOpen,
    requestTaskOpen,
    setRequestTaskOpen,
    reviewOpen,
    setReviewOpen,
    scrollRef,
    actorNamesById,
    actorsById,
    actorDirectoryState,
    ownerTeamName,
    analyticsAreasById,
    canTriage,
    triageDenied,
    noFollowUpScope,
    linkedTask,
    requestTaskIsPending,
    pendingReviewCount,
    canCreateFinding,
    canRequestTask,
    showsSimilarVocSection,
    isReporterArm,
    closeRequestTaskDraft,
    handleRequestTaskSubmit,
    handleSimilarVocSelect,
    canSelectSimilarVoc,
    canOpenTrailNode,
    handleOpenTriage,
    handleOpenTask,
    handleOpenFinding,
    handleOpenCluster,
    handleOpenRequest,
  } = useVocDetailPanelController({
    voc,
    vocId,
    canRenderAllowedTask,
    me,
    ...(managedSystemId !== undefined ? { managedSystemId } : {}),
  });

  // One sequence across all successful posts: the latest post selects its timeline tab.
  const [postSignal, setPostSignal] = React.useState<ConversationTabSignal>({
    tab: 'public',
    seq: 0,
  });
  // The other direction (#4988): the latest tab the person chose, which an empty reply field follows.
  const [chosenSignal, setChosenSignal] = React.useState<ConversationTabSignal>({
    tab: 'public',
    seq: 0,
  });

  const conversationRef = React.useRef<HTMLDivElement>(null);
  const reviewTrigger = React.useRef<HTMLButtonElement>(null);
  const reviewButtonRef = React.useCallback((button: HTMLButtonElement | null) => {
    if (!button) return;
    reviewTrigger.current = button;
    return () => {
      reviewTrigger.current = null;
      if (button.ownerDocument.activeElement === button) {
        conversationRef.current?.focus({ preventScroll: true });
      }
    };
  }, []);
  const restoreReviewFocus = (event: Event) => {
    const target = conversationRef.current;
    if (!target || target.ownerDocument.activeElement !== target.ownerDocument.body) return;
    if (reviewTrigger.current?.isConnected) return;
    event.preventDefault();
    target.focus({ preventScroll: true });
  };

  const detailSections = isReporterArm
    ? VOC_DETAIL_SECTIONS.filter((section) => section.id !== 'triage')
    : showsSimilarVocSection
      ? [
          ...VOC_DETAIL_SECTIONS.slice(0, 4),
          { id: 'similar', label: SAME_MANAGED_SYSTEM_VOC_LABEL, overflow: true },
          ...VOC_DETAIL_SECTIONS.slice(4),
        ]
      : VOC_DETAIL_SECTIONS;

  const overview = (
    <div data-anchor="overview">
      <IdentitySection
        voc={voc}
        reporterDisplayName={actorsById.get(voc.reporter_id)?.display_name}
        reporterEmail={actorsById.get(voc.reporter_id)?.email}
        reporterPending={actorDirectoryState === 'pending'}
        {...(titleInHeader ? { titleInHeader } : {})}
      />
    </div>
  );
  const properties = !isReporterArm && (
    <div data-anchor="triage">
      <TriageBlock
        voc={voc}
        leading={renderRegions !== undefined}
        ownerDisplayName={voc.owner_user_id ? actorsById.get(voc.owner_user_id)?.display_name : undefined}
        ownerEmail={voc.owner_user_id ? actorsById.get(voc.owner_user_id)?.email : undefined}
        ownerPending={actorDirectoryState === 'pending'}
        ownerTeamName={ownerTeamName}
        analyticsAreaName={
          voc.analytics_area_id != null
            ? (analyticsAreasById.get(voc.analytics_area_id) ?? null)
            : null
        }
        canTriage={canTriage}
        onOpenTriage={handleOpenTriage}
      />
    </div>
  );
  const body = (
    <>
      <div data-anchor="description">
        <DescriptionSection voc={voc} isReporterOnOwnVoc={isReporterOnOwnVoc} />
        {/* Managed System and source context remain visible below the body. */}
        <IdentityMetadataStrip voc={voc} />
      </div>
      {!isReporterArm && (
        <NoFollowUpSection
          key={noFollowUpScope}
          vocId={vocId}
          state={voc.follow_up}
          canTriage={canTriage}
          actorNames={actorNamesById}
          actorsById={actorsById}
          actorDirectoryState={actorDirectoryState}
        />
      )}
      <div data-anchor="trail">
        <LinkedExecutionSection
          voc={voc}
          isReporterContext={!canRenderAllowedTask}
          linkedTask={linkedTask}
        />
        <LinkedEntityTrailSection
          links={voc.links ?? []}
          trails={voc.linked_execution.trails}
          onOpenCluster={handleOpenCluster}
          onOpenRequest={handleOpenRequest}
          isReporterContext={!canRenderAllowedTask}
          onOpenTask={handleOpenTask}
          onOpenFinding={handleOpenFinding}
          canOpen={canOpenTrailNode}
        />
        {requestTaskOpen && (
          <TaskRequestDraftCard
            sourceKind="VOC"
            sourceDisplayId={voc.display_id}
            evidenceSummaryDefault={vocEvidenceSummaryDefault(voc)}
            isSubmitting={requestTaskIsPending}
            source={{ type: 'voc', id: vocId }}
            discard={closeGuard.nestedDiscardRef}
            onClose={closeRequestTaskDraft}
            onSubmit={handleRequestTaskSubmit}
          />
        )}
      </div>
      {showsSimilarVocSection && (
        <div data-anchor="similar">
          <SimilarVocSection
            similar={voc.similar}
            similarCount={voc.similar_count}
            onSelect={handleSimilarVocSelect}
            canSelect={canSelectSimilarVoc}
          />
        </div>
      )}
    </>
  );
  const activity = (
    <>
      <div ref={conversationRef} tabIndex={-1} data-anchor="conversation">
        <ConversationTimeline
          voc={voc}
          canTriage={canTriage}
          triageDenied={triageDenied}
          actorNamesById={actorNamesById}
          actorsById={actorsById}
          actorDirectoryState={actorDirectoryState}
          meActor={me?.actor ?? null}
          postSignal={postSignal}
          onTabChosen={(tab) => setChosenSignal((previous) => ({ tab, seq: previous.seq + 1 }))}
        />
      </div>
      <div data-anchor="compose">
        <ComposerSection
          voc={voc}
          me={me}
          canTriage={canTriage}
          onDirtyChange={setComposerDirty}
          onRegisterDiscard={setDiscardHandler}
          onConversationPosted={(tab) =>
            setPostSignal((previous) => ({ tab, seq: previous.seq + 1 }))
          }
          chosenSignal={chosenSignal}
        />
        {canCreateFinding && pendingReviewCount > 0 && (
          <div className="mt-2 flex justify-end">
            <Button
              variant="outline"
              size="sm"
              ref={reviewButtonRef}
              onClick={() => setReviewOpen(true)}
              data-testid="public-update-review-button"
            >
              리뷰{' '}
              <span className="ml-1 rounded-full bg-surface-row-hover px-1.5 py-0.5 text-xs">
                {pendingReviewCount}
              </span>
            </Button>
          </div>
        )}
      </div>
    </>
  );
  const footer = (
    <NextActionFooter
      voc={voc}
      embedded={renderRegions !== undefined}
      {...(canCreateFinding
        ? {
            primaryAction: {
              label: hasVisibleFollowUp(voc, !canRenderAllowedTask)
                ? VOC_FOLLOW_UP_COPY.showExecution
                : VOC_FOLLOW_UP_COPY.createFinding,
              onClick: () => {
                if (hasVisibleFollowUp(voc, !canRenderAllowedTask)) {
                  scrollRef.current?.querySelector('[data-anchor="trail"]')?.scrollIntoView();
                } else setCreateFindingOpen(true);
              },
            },
          }
        : {})}
      {...(canRequestTask
        ? {
            secondaryAction: {
              label: VOC_FOLLOW_UP_COPY.requestTask,
              onClick: () => setRequestTaskOpen(true),
              testId: 'voc-request-task-button',
            },
          }
        : {})}
    />
  );
  const overlays = (
    <>
      <DirtyConfirmation open={dirtyConfirmOpen} onConfirm={confirmClose} onCancel={cancelClose} />
      {guard}
      <CreateFindingModal
        vocId={vocId}
        managedSystemId={voc.primary_managed_system_id}
        sourceAnalyticsAreaId={voc.analytics_area_id ?? null}
        defaultTitle={voc.title}
        defaultSeverity={voc.severity ?? 'medium'}
        open={createFindingOpen}
        onClose={() => setCreateFindingOpen(false)}
      />
      <PublicUpdateReviewModal
        voc={voc}
        open={reviewOpen}
        onOpenChange={setReviewOpen}
        onCloseAutoFocus={restoreReviewFocus}
      />
    </>
  );

  const notice = failure ? (
    <RereadFailedNotice failure={failure} detailRef={scrollRef} framed={renderRegions !== undefined} />
  ) : null;

  if (renderRegions) {
    return (
      <>
        {renderRegions({
          notice,
          regions: {
            body: (
              <div ref={scrollRef} tabIndex={-1} className="outline-hidden">
                {overview}
                {body}
              </div>
            ),
            ...(!isReporterArm ? { properties } : {}),
            activity,
          },
          footer: (
            <>
              {footer}
              {overlays}
            </>
          ),
          sections: detailSections,
        })}
      </>
    );
  }

  return (
    <>
      {/* Section nav belongs to the standalone one-scroll frame. */}
      <DetailPanelSectionNav sections={detailSections} scrollRef={scrollRef} />
      <div
        ref={scrollRef}
        tabIndex={-1}
        className="flex flex-col flex-1 min-h-0 overflow-y-auto pt-7 px-6 pb-16 outline-hidden"
      >
        {notice}
        {overview}
        {properties}
        {body}
        {activity}
      </div>
      {footer}
      {overlays}
    </>
  );
}

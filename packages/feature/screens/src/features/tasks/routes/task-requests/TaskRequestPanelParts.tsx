import { assignTaskRequestReviewer } from '../../../../lib/api/task-requests';
import { fromConfirmed } from '../../../../lib/query/use-read';
import { armWrite } from '../../../../lib/query/armWrite';
import { DETAIL_PANEL_KICKERS } from '../../../../lib/copy/detail-panel';
import { TASK_REQUEST_STATUS_LABELS } from '../../../../lib/copy/enum-labels';
import { GLOSSARY } from '../../../../lib/copy/glossary';
import {
  TASK_REQUEST_OUTSIDE_LIST_MESSAGE,
  TASK_REQUEST_REVIEW_DECISION_LABEL,
} from '../../../../lib/copy/task-requests';
import type { WorkspaceActor } from '../../../../lib/cross-system/useWorkspaceActors';
import { FeatureTimestamp } from '../../../../components/FeatureTimestamp';
import type { ClosableDetailParts, DetailPartsOptions } from '../../../../lib/host/detail-parts';
import { formatRecordDocumentTitle } from '../../../../lib/host/document-title-format';
import { useHostSeam } from '../../../../lib/host/host-seam';
import { searchHref } from '../../../../lib/host/search';
import type { TaskRequestDto } from '@ap/feature-shared';
import {
  Button,
  DetailPanelFullscreenContext,
  DetailPanelHeader,
  DetailPanelHeaderActions,
  DetailPanelSectionNav,
  type PanelSection,
  PanelSectionTitle,
  PanelTitleBlock,
  personFallbackLabel,
} from '@ap/ui';
import * as React from 'react';

import { TaskRequestDecisionDialog } from './TaskRequestDecisionDialog';
import { TaskRequestDecisionSection } from './TaskRequestDecisionSection';
import { TaskRequestOutcomeSection } from './TaskRequestOutcomeSection';
import { TaskRequestPropertiesSection } from './TaskRequestPropertiesSection';
import { type NameMaps, TaskRequestBadge } from './TaskRequestRow';
import { TaskRequestSourceSection } from './TaskRequestSourceSection';
import { useTaskRequestDecision } from './useTaskRequestDecision';
import { useTaskRequestPanelController } from './useTaskRequestPanelController';

// FO ADR-0057 A2 amendment: keep panel navigation in Korean and preserve domain nouns.
export function buildTaskRequestSections(showDecisionSummary: boolean): PanelSection[] {
  return [
    { id: 'overview', label: '요약' },
    showDecisionSummary
      ? { id: 'outcome', label: '결정 요약' }
      : { id: 'decision', label: TASK_REQUEST_REVIEW_DECISION_LABEL },
    { id: 'source', label: '출처' },
    { id: 'properties', label: '속성' },
    { id: 'audit', label: '이력' },
  ];
}

export interface TaskRequestPanelProps extends DetailPartsOptions {
  item: TaskRequestDto;
  names: NameMaps;
  /** @deprecated Conversion loads candidates for the request’s Managed System. */
  eligibleActors?: readonly WorkspaceActor[];
  currentActorId: string | null;
  currentRole: string | null;
  onClose: () => void;
  onDecisionComplete?: (item: TaskRequestDto) => void;
  onDecisionDialogOpenChange?: (open: boolean) => void;
  onReopenRequest?: (id: string) => void;
  recentlyApproved?: boolean;
  hasNextRequest?: boolean;
  onNextRequest?: () => void;
  getCompletedFocusTarget?: (result: TaskRequestDto) => HTMLElement | null;
  onDecisionCloseComplete?: () => void;
  decisionRecovery?: React.ReactNode;
  readReady: boolean;
  confirmedItem?: TaskRequestDto | undefined;
  approvalHandoff?: boolean;
  detailRetry?: (() => void) | null;
  /**
   * #2530: the open request is not a row of the shown list (another status tab, a reviewer filter, a page not loaded
   * yet). The panel stays readable, but its decision actions are replaced by this notice, so no decision acts on a row
   * outside the list.
   */
  outsideList?: boolean;
}

/** The Task Request panel as parts a host places in its own chrome (#763 q2); `displayId` is the header's id. */
export type TaskRequestPanelParts = ClosableDetailParts & { requestId: string; displayId: string; objectTitle: string };

/** The copy-link action; the copy URL is the host's address of the request, so a host without one shows no actions. */
function TaskRequestHeaderActions({ requestId }: { requestId: string }): React.ReactElement | null {
  const { absoluteHref, notifyError, notifySuccess } = useHostSeam();
  const copyUrl =
    absoluteHref?.(searchHref('/tasks', { view: 'requests', param: requestId })) ?? null;
  if (copyUrl === null) return null;
  return (
    <DetailPanelHeaderActions
      entityKind="task"
      entityId={requestId}
      copyUrl={copyUrl}
      notify={{ success: notifySuccess, error: notifyError }}
    />
  );
}

/** Everything under the header: section nav, content and the decision dialog. Its hooks run where the host renders `body`. */
export function TaskRequestPanelBody({
  item,
  names,
  currentActorId,
  currentRole,
  onDecisionComplete,
  onDecisionDialogOpenChange,
  onReopenRequest,
  recentlyApproved = false,
  hasNextRequest = false,
  onNextRequest,
  getCompletedFocusTarget,
  onDecisionCloseComplete,
  decisionRecovery,
  readReady,
  confirmedItem = item,
  approvalHandoff = false,
  detailRetry,
  titleInHeader,
  outsideList = false,
}: TaskRequestPanelProps) {
  const fullscreen = React.useContext(DetailPanelFullscreenContext);
  const decisionHeadingRef = React.useRef<HTMLHeadingElement>(null);
  const scrollRef = React.useRef<HTMLDivElement>(null);
  const requester = names.actorsById[item.requester_actor_id];
  const reviewer = item.reviewer_actor_id ? names.actorsById[item.reviewer_actor_id] : undefined;
  const requesterLabel = personFallbackLabel({
    id: item.requester_actor_id,
    displayName: requester?.display_name,
    email: requester?.email,
    pending: names.actorsPending,
  });
  const reviewerLabel = item.reviewer_actor_id
    ? personFallbackLabel({
        id: item.reviewer_actor_id,
        displayName: reviewer?.display_name,
        email: reviewer?.email,
        pending: names.actorsPending,
      })
    : undefined;

  const decision = useTaskRequestDecision({
    item,
    readReady: readReady && !outsideList,
    confirmedItem,
    currentActorId,
    currentRole,
    onReopen: onReopenRequest,
  });
  const decisionDialogOpen = decision.dialog !== null && decision.dialog.requestId === item.id;
  React.useEffect(() => {
    onDecisionDialogOpenChange?.(decisionDialogOpen);
    return () => onDecisionDialogOpenChange?.(false);
  }, [decisionDialogOpen, onDecisionDialogOpenChange]);
  const deliveredDecisionResultRef = React.useRef<TaskRequestDto | null>(null);
  React.useEffect(() => {
    const result = decision.result;
    if (result === null || result === deliveredDecisionResultRef.current) return;
    deliveredDecisionResultRef.current = result;
    if (fullscreen?.expanded) fullscreen.toggle();
    onDecisionComplete?.(result);
  }, [decision.result, onDecisionComplete, fullscreen]);

  const system = names.managedSystemsById[item.primary_managed_system_id];
  const { sourceFindingQuery, conversion, link, resultingTask, taskForOutcome } =
    useTaskRequestPanelController({ item, currentRole, readReady: readReady && !outsideList, confirmedItem, approvalHandoff });
  const reviewerRequest = fromConfirmed({ request: { confirmed: readReady ? confirmedItem : undefined } },
    ({ request }) => conversion.canAssign ? request : undefined);
  const assign = armWrite({ request: reviewerRequest }, ({ request }) =>
    (actorId: string | null, teamId: string | null, key: string) => assignTaskRequestReviewer(request.id, {
      assigned_reviewer_actor_id: actorId, assigned_reviewer_team_id: teamId,
    }, key),
  );
  const showDecisionSummary = item.status === 'converted' || item.status === 'rejected';
  // Known-team candidates for the conversion form's team picker: the Managed
  // System defaults plus every team the queue context already names (FO ADR-0067).
  const conversionTeamCandidates = [
    ...new Set(
      [
        system?.defaultReviewerTeamId,
        system?.defaultOwnerTeamId,
        ...Object.keys(names.teamsById ?? {}),
      ].filter((id): id is string => id !== undefined),
    ),
  ];
  const sections = buildTaskRequestSections(showDecisionSummary);

  // Task Request has no impact field; omit the prototype's status-derived row (#585).
  const overviewBadges = (
    <>
      <TaskRequestBadge status={item.status} />
      <span className="text-xs text-text-muted">
        · {GLOSSARY.requestedBy}{' '}
        <strong className="text-text-secondary">
          {requesterLabel}
        </strong>
      </span>
      <span className="text-xs text-text-muted">· <FeatureTimestamp at={item.created_at} notation="summary" /></span>
    </>
  );

  return (
    <>
      <DetailPanelSectionNav sections={sections} scrollRef={scrollRef} />
      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto">
        {detailRetry && (
          <div role="alert" className="flex items-center gap-2 px-4 py-2">
            <p>Task 요청을 불러오지 못했습니다.</p>
            <Button type="button" variant="secondary" size="sm" onClick={detailRetry}>다시 시도</Button>
          </div>
        )}
        <div data-anchor="overview">
          {titleInHeader ? (
            // The drawer header already shows `ID · requested_outcome` (#1168 C-1); keep the badges row.
            <div className="flex flex-wrap items-center gap-2 px-4 pt-4 pb-3">{overviewBadges}</div>
          ) : (
            <PanelTitleBlock title={item.requested_outcome} badges={overviewBadges} />
          )}
        </div>

        {showDecisionSummary ? (
          <TaskRequestOutcomeSection
            headingRef={decisionHeadingRef}
            item={item}
            reviewerName={reviewerLabel}
            taskForOutcome={taskForOutcome}
          />
        ) : outsideList ? (
          <section
            data-anchor="decision"
            data-testid="task-request-outside-list"
            className="border-t border-border-subtle px-4 py-4"
          >
            <PanelSectionTitle ref={decisionHeadingRef} tabIndex={-1}>
              {TASK_REQUEST_REVIEW_DECISION_LABEL}
            </PanelSectionTitle>
            <p role="status" className="text-sm text-text-muted">
              {TASK_REQUEST_OUTSIDE_LIST_MESSAGE(TASK_REQUEST_STATUS_LABELS[item.status])}
            </p>
          </section>
        ) : (
          <TaskRequestDecisionSection
            headingRef={decisionHeadingRef}
            names={names}
            resultingTask={resultingTask}
            decision={decision}
            conversion={conversion}
            link={link}
            teamCandidates={conversionTeamCandidates}
            recentlyApproved={recentlyApproved}
            hasNextRequest={hasNextRequest}
            {...(onNextRequest === undefined ? {} : { onNextRequest })}
          />
        )}

        <TaskRequestSourceSection item={item} sourceFinding={sourceFindingQuery.shown} />

        <TaskRequestPropertiesSection
          item={item}
          names={names}
          reviewer={reviewer}
          assign={assign}
        />

        <section data-anchor="audit" className="border-t border-border-subtle px-4 py-4">
          <PanelSectionTitle>이력</PanelSectionTitle>
          <div className="flex flex-col gap-2 border-l border-border-subtle pl-3">
            <div className="text-xs text-text-muted">
              <strong className="text-text-secondary">
                {requesterLabel}
              </strong>
              {' · 요청 작성 · '}
              <FeatureTimestamp at={item.created_at} notation="summary" />
            </div>
            {item.decided_at && (
              <div className="text-xs text-text-muted">
                <strong className="text-text-secondary">
                  {reviewerLabel ??
                    personFallbackLabel({
                      id: item.reviewer_actor_id,
                      pending: names.actorsPending,
                    })}
                </strong>
                {' · '}
                {TASK_REQUEST_STATUS_LABELS[item.status]}
                {' · '}
                <FeatureTimestamp at={item.decided_at} notation="summary" />
              </div>
            )}
          </div>
        </section>
      </div>
      <TaskRequestDecisionDialog
        key={item.id}
        dialog={decision.dialog}
        completedResult={decision.result}
        getCompletedFocusTarget={
          getCompletedFocusTarget ??
          ((result) =>
            result.id === item.id &&
            result.status === item.status &&
            (result.status === 'approved' ||
              result.status === 'rejected' ||
              result.status === 'needs_more_evidence')
              ? decisionHeadingRef.current
              : null)
        }
        {...(onDecisionCloseComplete ? { onCompletedClose: onDecisionCloseComplete } : {})}
        recovery={decisionRecovery}
        request={item}
        isSelfApproval={decision.isSelfApproval}
        isSubmitting={decision.isSubmitting}
        onChange={decision.changeValue}
        onClose={decision.close}
        onSubmit={decision.submitDecision}
      />
    </>
  );
}

export function buildTaskRequestPanelParts(props: TaskRequestPanelProps): TaskRequestPanelParts {
  const { item } = props;
  return {
    requestId: item.id,
    displayId: item.display_id,
    objectTitle: item.requested_outcome,
    title:
      formatRecordDocumentTitle({ displayId: item.display_id, title: item.requested_outcome }) ??
      item.display_id,
    headerActions: <TaskRequestHeaderActions requestId={item.id} />,
    body: <TaskRequestPanelBody key={item.id} {...props} />,
    requestClose: props.onClose,
  };
}

/** The standalone frame: today's `<aside>` with its header around the parts. */
export function TaskRequestPanelFrame({ parts }: { parts: TaskRequestPanelParts }) {
  return (
    <aside className="flex h-full flex-col bg-surface-detail">
      <DetailPanelHeader
        {...DETAIL_PANEL_KICKERS.task_request}
        id={parts.displayId}
        onClose={parts.requestClose}
        extras={parts.headerActions}
      />
      {parts.body}
    </aside>
  );
}

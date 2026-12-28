import { ListStateMessage } from '../../../components/ListStateMessage';
import { RereadFailedNotice } from '../../../components/RereadFailedNotice';
import { ProgressNotesSection } from '../../cross-system/progress-notes/ProgressNotesSection';
import { progressNotesQueryKey } from '../../cross-system/progress-notes/useProgressNotes';
import { rereadFailure } from '../../voc/components/detail/RereadFailedNotice';
import { mapUnknownError } from '../../../lib/api/errorMapper';
import { useMeBridge } from '../../../lib/api/me';
import { getMilestone } from '../../../lib/api/milestones';
import { assignTaskMilestone, assignTaskResponsibility, getTask } from '../../../lib/api/tasks';
import { isPermissionDenied } from '../../../lib/api/types';
import {
  TASK_PRIORITY_LABELS,
  TASK_REQUEST_STATUS_LABELS,
  TASK_STATUS_LABELS,
} from '../../../lib/copy/enum-labels';
import { GLOSSARY } from '../../../lib/copy/glossary';
import { PERMISSION_BLOCKED_REASONS } from '../../../lib/copy/permission-reasons';
import { REPORTER_STATUS_LABELS } from '../../../lib/copy/reporter-status-labels';
import { MILESTONE_LABEL, TASK_STATUS_CONTROL_COPY } from '../../../lib/copy/tasks';
import { usePermissionCheckBridge } from '../../../lib/cross-system/usePermissionCheckBridge';
import type { DetailParts, DetailPartsOptions } from '../../../lib/host/detail-parts';
import { formatRecordDocumentTitle } from '../../../lib/host/document-title-format';
import { useHostSeam, useHostTitle } from '../../../lib/host/host-seam';
import { searchHref } from '../../../lib/host/search';
import { withdrawOnRefusal } from '../../../lib/query/refused-read';
import type { TaskDetailDto, TaskStatus } from '@ap/feature-shared';
import {
  InternalTaskBadge,
  LinkedEntityTrail,
  ManagedSystemPill,
  OutlineBadge,
  SeverityBadge,
} from '../../../ui/index';
import {
  Button,
  DetailPanelHeaderActions,
  EmptyState,
  DetailPanelSectionNav,
  FieldList,
  FieldRow,
  type PanelSection,
  PanelSectionTitle,
  PanelTitleBlock,
  PermissionBlockedPanel,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Skeleton,
  SkeletonBlocks,
} from '@ap/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight } from 'lucide-react';
import * as React from 'react';
import { useTaskManagedSystems } from '../adapters/taskDisplayAdapters';
import { ResponsibilityEditor } from './ResponsibilityEditor';
import { TaskMilestoneEditor } from './TaskMilestoneEditor';
import { TaskOutcomeSurveysSection } from './TaskOutcomeSurveysSection';
import { TASK_BOARD_STATUS_COLUMNS } from '../hooks/useTaskBoardData';
import { useTaskStatusTransition } from '../hooks/useTaskStatusTransition';

const PRIORITY_SEVERITY: Record<TaskDetailDto['priority'], 'low' | 'medium' | 'high' | 'critical'> =
  {
    low: 'low',
    medium: 'medium',
    high: 'high',
    urgent: 'critical',
  };

// FO ADR-0057 A2 amendment: keep panel navigation in Korean and preserve domain nouns.
export const TASK_DETAIL_SECTIONS: PanelSection[] = [
  { id: 'overview', label: '요약' },
  { id: 'properties', label: '속성' },
  { id: 'source', label: '출처' },
  { id: 'context', label: '맥락' },
  { id: 'notes', label: '진행 메모' },
];

function TaskDetailSkeletonContent({ hasActionFooter }: { hasActionFooter: boolean }) {
  return (
    <>
      <div
        aria-hidden="true"
        className="flex shrink-0 gap-4 border-b border-border-subtle px-4 py-3"
      >
        <SkeletonBlocks
          blocks={TASK_DETAIL_SECTIONS.map(() => ({ kind: 'line', width: 'w12' as const }))}
        />
      </div>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
        <SkeletonBlocks
          blocks={[
            { kind: 'line', width: 'w16' },
            { kind: 'title', size: 'large', width: 'three-quarters' },
          ]}
        />
        <div className="grid gap-3 pt-2">
          <SkeletonBlocks
            blocks={[
              { kind: 'line', width: 'full' },
              { kind: 'line', width: 'five-sixths' },
              { kind: 'line', width: 'two-thirds' },
            ]}
          />
        </div>
        <SkeletonBlocks blocks={[{ kind: 'body', size: 'regular', width: 'full' }]} />
      </div>
      {hasActionFooter ? (
        <div aria-hidden="true" className="shrink-0 border-t border-border-subtle p-3">
          <Skeleton className="h-10 w-full" />
        </div>
      ) : null}
    </>
  );
}

export interface UseTaskDetailPartsArgs extends DetailPartsOptions {
  taskId: string;
  onClose: () => void;
  actorNamesById: ReadonlyMap<string, string>;
  actorsPending?: boolean | undefined;
  managedSystemNamesById: ReadonlyMap<string, string>;
  /** 생략 시 backlog. copy URL과 board 전용 footer의 스위치. */
  view?: 'backlog' | 'my' | 'board';
  /** Board only: whether the loaded Task can show its action footer. */
  hasActionFooter?: boolean;
  /** board만 전달. 상태 그래프는 이 컴포넌트가 모른다. */
  onMoveToNextStatus?: (taskId: string) => void;
}

/** Which read state the parts show; the standalone panel picks its frame from it. */
export type TaskDetailView =
  | { kind: 'loading' }
  | { kind: 'error' }
  | { kind: 'not-found' }
  | { kind: 'forbidden' }
  | { kind: 'ready'; task: TaskDetailDto };

export type TaskDetailParts = DetailParts & {
  view: TaskDetailView;
  requestClose: () => void;
  /** The board's next-status action; the host decides where to draw it. Present only when `onMoveToNextStatus` is given and the Task can move. */
  footer?: React.ReactNode;
};

/** The copy-link action; its URL is the host's address of the Task, so a host without one shows no actions. */
function TaskHeaderActions({
  taskId,
  view,
}: {
  taskId: string;
  view: NonNullable<UseTaskDetailPartsArgs['view']>;
}): React.ReactElement | null {
  const { absoluteHref, notifyError, notifySuccess } = useHostSeam();
  const copyUrl = absoluteHref?.(searchHref('/tasks', { view, param: taskId })) ?? null;
  if (copyUrl === null) return null;
  return (
    <DetailPanelHeaderActions
      entityKind="task"
      entityId={taskId}
      copyUrl={copyUrl}
      notify={{ success: notifySuccess, error: notifyError }}
    />
  );
}

/**
 * The Task detail as the parts a host places in its own frame (`DetailParts`): the standalone panel and the platform
 * bridge both render these. Needs a `HostSeamProvider` (navigation, notices, title) and the feature providers.
 */
export function useTaskDetailParts({
  taskId,
  onClose,
  actorNamesById,
  actorsPending,
  managedSystemNamesById,
  view = 'backlog',
  hasActionFooter = false,
  onMoveToNextStatus,
  titleInHeader,
}: UseTaskDetailPartsArgs): TaskDetailParts {
  const scrollRef = React.useRef<HTMLDivElement>(null);
  const { canLink, useNavigate } = useHostSeam();
  const navigate = useNavigate?.();
  const queryClient = useQueryClient();
  const [savedLabel, setSavedLabel] = React.useState<{
    taskId: string;
    id: string | null;
    label: string | null;
    at: number;
  } | null>(null);
  const taskQuery = useQuery({
    queryKey: ['task', taskId] as const,
    queryFn: ({ signal }) => getTask(taskId, signal),
    staleTime: 30 * 1000,
    behavior: withdrawOnRefusal<TaskDetailDto>(() => {
      const cache = queryClient.getQueryCache();
      const milestone = queryClient.getQueryData<TaskDetailDto>(['task', taskId])?.milestone_id;
      const keys = [
        progressNotesQueryKey({ kind: 'task', id: taskId }),
        ...(milestone ? [['milestone', milestone] as const] : []),
      ];
      return keys.flatMap((queryKey) => {
        const query = cache.find({ queryKey, exact: true });
        return query ? [query] : [];
      });
    }),
  });
  const documentTitle =
    taskQuery.isSuccess && !taskQuery.isFetching && taskQuery.data?.id === taskId
      ? formatRecordDocumentTitle({
          displayId: taskQuery.data.display_id,
          title: taskQuery.data.title,
        })
      : null;
  useHostTitle(documentTitle);
  // #514 B3b + #1181: the Milestone row reads GET /milestones/:id, and
  // TaskMilestoneEditor below owns the assign/move/clear POST.
  const milestoneId = taskQuery.data?.milestone_id ?? null;
  const milestoneQuery = useQuery({
    queryKey: ['milestone', milestoneId] as const,
    queryFn: ({ signal }) => getMilestone(milestoneId as string, signal),
    enabled: milestoneId !== null,
    staleTime: 30 * 1000,
  });
  const { data: me } = useMeBridge();
  // Team candidates for the assignee picker: Managed System defaults (FO ADR-0067).
  const managedSystems = useTaskManagedSystems();
  // #377: backend gates Task comment GET+POST behind finding.manage + elevated
  // role on the Task's Managed System — same gate drives the composer hint.
  // Key resolves once the task loads; until then the check runs workspace-wide
  // and is superseded by the scoped key (display hint only, backend authoritative).
  const notesManageQuery = usePermissionCheckBridge({
    capability: 'finding.manage',
    ...(taskQuery.data !== undefined
      ? { managedSystemId: taskQuery.data.primary_managed_system_id }
      : {}),
  });
  const canManageNotes =
    me?.actor.role_level === 'admin' || notesManageQuery.data?.state === 'approved';
  // Status-PATCH authority: Admin, or Developer with finding.manage on the
  // Task's Managed System — the same rule behind the responsibility editor.
  const canManageAssignment =
    me?.actor.role_level === 'admin' || (me?.actor.role_level === 'developer' && canManageNotes);
  const statusPermissionReasonId = React.useId();
  const showStatusPermissionReason =
    me !== undefined && notesManageQuery.isSuccess && !canManageAssignment;
  const statusTransition = useTaskStatusTransition(
    { mode: 'detail', detailKey: ['task', taskId] },
    `task-detail:${taskId}`,
  );

  const base = { requestClose: onClose };

  if (taskQuery.isLoading) {
    return {
      ...base,
      view: { kind: 'loading' },
      title: 'Task',
      body: <TaskDetailSkeletonContent hasActionFooter={hasActionFooter} />,
    };
  }
  if (isPermissionDenied(taskQuery.error)) {
    return {
      ...base,
      view: { kind: 'forbidden' },
      title: 'Task',
      body: (
        <PermissionBlockedPanel
          state="denied"
          category="Task detail"
          reason={PERMISSION_BLOCKED_REASONS.taskDetail}
          className="m-4"
        />
      ),
    };
  }
  if ((taskQuery.error as { code?: string } | null)?.code === 'not_found.record') {
    return {
      ...base,
      view: { kind: 'not-found' },
      title: 'Task',
      body: (
        <EmptyState
          title="Task를 찾을 수 없습니다."
          body="해당 Task는 삭제되었거나 접근 권한이 없습니다."
          action={
            <Button variant="outline" size="sm" onClick={onClose}>
              닫기
            </Button>
          }
          padding="wide"
        />
      ),
    };
  }
  if (!taskQuery.data) {
    return {
      ...base,
      view: { kind: 'error' },
      title: 'Task',
      body: (
        <div className="flex min-h-0 flex-1 items-center justify-center p-6">
          <ListStateMessage
            variant="error"
            title="Task 상세를 불러오지 못했습니다."
            body={mapUnknownError(taskQuery.error).message}
            action={{
              label: '다시 시도',
              onClick: () => {
                void taskQuery.refetch();
              },
            }}
          />
        </div>
      ),
    };
  }

  const task: TaskDetailDto = taskQuery.data;
  const taskRereadFailure = rereadFailure(taskQuery);
  const source = task.source;
  const sourceFinding = source?.finding;
  const sourceVoc = source?.voc;
  const sourceTaskRequest = source?.task_request;
  const managedSystem = managedSystems.find(
    (system) => system.id === task.primary_managed_system_id,
  );
  // A trail node is navigable only when the host can link to its destination.
  const hostLink = (to: string) =>
    navigate !== undefined && canLink(to) ? { onNavigate: () => navigate(to) } : {};
  const vocLink = (vocId: string) =>
    hostLink(searchHref('/vocs', { view: 'inbox', selected: vocId }));
  const findingLink = (findingId: string) => hostLink(`/findings/${findingId}`);
  // #1181 fix round 1: after a successful Milestone save the row keeps the
  // submitted choice's label until the refetched Task and the new Milestone
  // detail have settled, so it never flashes the old value or `—` in between.
  // A failed save must not pin the row, so the label is recorded on success
  // only; entries from another Task are inert.
  const savedMilestone = savedLabel !== null && savedLabel.taskId === task.id ? savedLabel : null;
  const taskSaveSettled = savedMilestone === null || taskQuery.dataUpdatedAt >= savedMilestone.at;
  const destinationPending =
    savedMilestone !== null &&
    savedMilestone.id !== null &&
    task.milestone_id === savedMilestone.id &&
    milestoneQuery.data === undefined;
  const milestoneLabel =
    savedMilestone !== null && (!taskSaveSettled || destinationPending)
      ? savedMilestone.label
      : milestoneQuery.data && milestoneQuery.error === null
        ? `${milestoneQuery.data.display_id} ${milestoneQuery.data.title}`
        : null;
  const overviewBadges = (
    <>
      <InternalTaskBadge status={task.status} />
      <SeverityBadge
        severity={PRIORITY_SEVERITY[task.priority]}
        label={TASK_PRIORITY_LABELS[task.priority]}
        ariaLabel={`우선순위 ${TASK_PRIORITY_LABELS[task.priority]}`}
      />
    </>
  );
  return {
    ...base,
    view: { kind: 'ready', task },
    // Independent of the document-title release above: a background refetch must not blank the drawer's title (763d review F1).
    id: task.display_id,
    objectTitle: task.title,
    title:
      formatRecordDocumentTitle({ displayId: task.display_id, title: task.title }) ??
      task.display_id,
    headerActions: <TaskHeaderActions taskId={task.id} view={view} />,
    body: (
      <>
        <DetailPanelSectionNav sections={TASK_DETAIL_SECTIONS} scrollRef={scrollRef} />
        {/* #862: first-section top spacing mirrors the sibling detail panels
          (Milestone/VOC scroll bodies carry pt-7 under the section nav). */}
        <div ref={scrollRef} tabIndex={-1} className="relative min-h-0 flex-1 overflow-y-auto pt-7">
          {taskRereadFailure ? (
            <div className="px-4">
              <RereadFailedNotice failure={taskRereadFailure} detailRef={scrollRef} />
            </div>
          ) : null}
          <div data-anchor="overview">
            <PanelSectionTitle inset="panel">요약</PanelSectionTitle>
            {titleInHeader ? (
              // The drawer header already shows `ID · title` (#1168 C-1); keep the status · priority badges.
              <div className="flex flex-wrap gap-2 px-4 pb-3">{overviewBadges}</div>
            ) : (
              <PanelTitleBlock title={task.title} badges={overviewBadges} />
            )}
          </div>

          <div data-anchor="properties" className="border-t border-border-subtle py-2">
            <PanelSectionTitle inset="panel">속성</PanelSectionTitle>
            <FieldList>
              <FieldRow label={TASK_STATUS_CONTROL_COPY.select}>
                <div className="flex flex-col gap-1">
                  <Select
                    value={task.status}
                    disabled={!canManageAssignment || statusTransition.isPending}
                    onValueChange={(status) =>
                      statusTransition.mutate({ task, status: status as TaskStatus })
                    }
                  >
                    <SelectTrigger
                      className="w-fit"
                      aria-label={TASK_STATUS_CONTROL_COPY.select}
                      data-testid="task-status-select"
                      {...(showStatusPermissionReason
                        ? { 'aria-describedby': statusPermissionReasonId }
                        : {})}
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {TASK_BOARD_STATUS_COLUMNS.map((status) => (
                        <SelectItem key={status} value={status}>
                          {TASK_STATUS_LABELS[status]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {showStatusPermissionReason && (
                    <span id={statusPermissionReasonId} className="text-xs text-text-muted">
                      {TASK_STATUS_CONTROL_COPY.permissionRequired}
                    </span>
                  )}
                  {statusTransition.isPending && (
                    <span role="status" className="text-xs text-text-muted">
                      {TASK_STATUS_CONTROL_COPY.updating}
                    </span>
                  )}
                  {statusTransition.isError && (
                    <span role="alert" className="text-xs text-accent-danger">
                      {mapUnknownError(statusTransition.error).message}
                    </span>
                  )}
                </div>
              </FieldRow>
              <FieldRow label="우선순위">{TASK_PRIORITY_LABELS[task.priority]}</FieldRow>
              <FieldRow label="담당자">
                <ResponsibilityEditor
                  key={`${task.workspace_id}:${task.primary_managed_system_id}:${task.id}`}
                  label="담당자"
                  actorId={task.assignee_actor_id}
                  teamId={task.assignee_team_id}
                  workspaceId={task.workspace_id}
                  managedSystemId={task.primary_managed_system_id}
                  canEdit={canManageAssignment}
                  teamCandidates={[
                    ...new Set(
                      [
                        managedSystem?.default_owner_team_id,
                        managedSystem?.default_reviewer_team_id,
                      ].filter((id): id is string => id != null),
                    ),
                  ]}
                  onStaleWrite={() => queryClient.refetchQueries({ queryKey: ['task', task.id], exact: true })}
                  onSave={(actorId, teamId, key) =>
                    assignTaskResponsibility(
                      task.id,
                      {
                        assignee_actor_id: actorId,
                        assignee_team_id: teamId,
                      },
                      key,
                      task.updated_at,
                    )
                  }
                />
              </FieldRow>
              <FieldRow label="마감일">
                {task.due_date ?? <span className="text-text-muted">-</span>}
              </FieldRow>
              <FieldRow label="시스템">
                <ManagedSystemPill
                  name={
                    managedSystemNamesById.get(task.primary_managed_system_id) ?? '시스템'
                  }
                />
              </FieldRow>
              <FieldRow label={MILESTONE_LABEL}>
                <TaskMilestoneEditor
                  key={task.id}
                  taskId={task.id}
                  managedSystemId={task.primary_managed_system_id}
                  ifMatch={task.updated_at}
                  milestoneId={milestoneId}
                  valueLabel={milestoneLabel}
                  canEdit={canManageAssignment}
                  onSave={(nextMilestoneId, key, ifMatch) => {
                    const options = queryClient.getQueryData<{
                      items: Array<{ id: string; display_id: string; title: string }>;
                    }>(['milestones', 'task-options', task.primary_managed_system_id]);
                    const chosen =
                      nextMilestoneId === null
                        ? null
                        : (options?.items.find((milestone) => milestone.id === nextMilestoneId) ??
                          null);
                    const chosenLabel =
                      chosen === null ? null : `${chosen.display_id} ${chosen.title}`;
                    return assignTaskMilestone(
                      task.id,
                      { milestone_id: nextMilestoneId },
                      key,
                      ifMatch,
                    ).then((saved) => {
                      setSavedLabel({
                        taskId: task.id,
                        id: nextMilestoneId,
                        label: chosenLabel,
                        at: Date.now(),
                      });
                      return saved;
                    });
                  }}
                />
              </FieldRow>
            </FieldList>
          </div>

          <div data-anchor="source" className="border-t border-border-subtle px-4 py-4">
            <PanelSectionTitle>출처</PanelSectionTitle>
            {sourceFinding ? (
              <div className="mt-2 flex flex-col gap-2 rounded-sm border border-border-subtle bg-surface-card p-3">
                <span className="text-xs text-text-muted">{GLOSSARY.fromFinding}</span>
                <div className="text-sm font-medium text-text-primary">
                  {sourceFinding.title}
                  <span className="ml-2 font-mono text-xs text-text-muted">
                    {sourceFinding.display_id}
                  </span>
                </div>
                <p className="text-sm text-text-muted">{sourceFinding.summary}</p>
                <div className="flex flex-wrap gap-2">
                  <OutlineBadge>근거 · {sourceFinding.evidence_count}</OutlineBadge>
                  {source?.task_request && (
                    <OutlineBadge>
                      Task 요청 · {TASK_REQUEST_STATUS_LABELS[source.task_request.status]}
                    </OutlineBadge>
                  )}
                </div>
              </div>
            ) : sourceTaskRequest ? (
              <div className="mt-2 flex flex-col gap-2 rounded-sm border border-border-subtle bg-surface-card p-3">
                <span className="text-xs text-text-muted">{GLOSSARY.fromTaskRequest}</span>
                <div className="font-mono text-sm font-medium text-text-primary">
                  {sourceTaskRequest.display_id}
                </div>
                <div className="flex flex-wrap gap-2">
                  <OutlineBadge>
                    Task 요청 · {TASK_REQUEST_STATUS_LABELS[sourceTaskRequest.status]}
                  </OutlineBadge>
                  {sourceVoc?.visibility_state === 'allowed' && (
                    <OutlineBadge>VOC · {sourceVoc.display_id}</OutlineBadge>
                  )}
                </div>
              </div>
            ) : (
              <div className="mt-2 text-sm text-text-muted">단독 Task</div>
            )}
          </div>

          <div data-anchor="context" className="border-t border-border-subtle px-4 py-4">
            <PanelSectionTitle>맥락</PanelSectionTitle>
            {/* #378: the source VOC is rendered ONLY from the backend payload's
              visibility verdict. `allowed` leads the trail; summary_visible /
              denied render a blocked panel without identifiers (FO ADR-0023);
              hidden / absent render nothing — no synthesis, no existence leak. */}
            {sourceVoc && sourceVoc.visibility_state !== 'allowed' && (
              <PermissionBlockedPanel
                state={sourceVoc.visibility_state}
                category="출처 VOC"
                className="mt-2"
              />
            )}
            {sourceVoc?.visibility_state === 'allowed' && (
              <dl className="mt-2 flex items-center gap-2 text-sm">
                <dt className="text-text-muted">{GLOSSARY.reporterFacingStatus}</dt>
                <dd>{REPORTER_STATUS_LABELS[sourceVoc.reporter_facing_status]}</dd>
              </dl>
            )}
            <div className="mt-2">
              <LinkedEntityTrail
                nodes={[
                  ...(sourceVoc?.visibility_state === 'allowed'
                    ? [
                        {
                          type: 'voc' as const,
                          id: sourceVoc.id,
                          display_id: sourceVoc.display_id,
                          title: sourceVoc.title,
                          // Same destination as every other VOC link in the app:
                          // the /vocs URL-state selection.
                          ...vocLink(sourceVoc.id),
                        },
                      ]
                    : []),
                  ...(sourceFinding
                    ? [
                        {
                          type: 'finding' as const,
                          id: sourceFinding.id,
                          display_id: sourceFinding.display_id,
                          title: sourceFinding.title,
                          // The trail is the only place this panel names the source
                          // Finding, so it has to be the way there too.
                          ...findingLink(sourceFinding.id),
                        },
                      ]
                    : []),
                  // The last node is the task being viewed — deliberately not
                  // navigable, it is the "you are here" marker.
                  {
                    type: 'task' as const,
                    id: task.id,
                    display_id: task.display_id,
                    title: task.title,
                  },
                ]}
              />
            </div>
            <TaskOutcomeSurveysSection
              taskId={task.id}
              managedSystemId={task.primary_managed_system_id}
            />
          </div>

          <div data-anchor="notes" className="border-t border-border-subtle px-4 py-4">
            <PanelSectionTitle>진행 메모</PanelSectionTitle>
            <div className="mt-2">
              <ProgressNotesSection
                resource={{ kind: 'task', id: task.id }}
                canCompose
                actorNamesById={actorNamesById}
                actorsPending={actorsPending}
                renderStatusBadge={(status: TaskStatus) => <InternalTaskBadge status={status} />}
              />
            </div>
          </div>
        </div>
      </>
    ),
    ...(view === 'board' && task.status !== 'released' && onMoveToNextStatus
      ? {
          footer: (
            <div className="border-t border-border-subtle p-3">
              <Button
                type="button"
                variant="primary"
                className="w-full"
                onClick={() => onMoveToNextStatus(task.id)}
              >
                <ArrowRight className="h-4 w-4" />
                다음 상태로 이동
              </Button>
            </div>
          ),
        }
      : {}),
  };
}

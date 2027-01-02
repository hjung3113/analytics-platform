import { behindGate } from '../../../../lib/query/read-retention';
import { fromConfirmed, useCheckQuery, useQueryReadResult, type Decided } from '../../../../lib/query/use-read';
import { withdrawsRecord } from '../../../../lib/query/refused-read';
import { rereadFailure, type RereadFailure, type RereadQuery } from '../../../../components/RereadFailedNotice';
import { armWrite } from '../../../../lib/query/armWrite';
import { resolveActors } from '../../../../lib/api/actors';
import { GENERIC_ERROR_MESSAGE, mapUnknownError } from '../../../../lib/api/errorMapper';
import { mintIdempotencyKey } from '../../../../lib/api/idempotency';
import { listMilestones } from '../../../../lib/api/milestones';
import { fetchPermissionCheckViaClient } from '../../../../lib/api/permission-reads';
import { convertTaskRequest } from '../../../../lib/api/tasks';
import { isPermissionDenied } from '../../../../lib/api/types';
import { TASK_REQUEST_COPY } from '../../../../lib/copy/task-requests';
import { RESPONSIBILITY_COPY } from '../../../../lib/copy/tasks';
import { analyticsAreasCatalogQuery } from '../../../../lib/cross-system/analyticsAreasCatalog';
import {
  managedSystemNamesQueryKey,
  managedSystemsCatalogQuery,
} from '../../../../lib/cross-system/useManagedSystemNames';
import { zodIssueMessage } from '../../../../lib/forms/zodIssueMessage';
import { useHostNavigate, useHostNotice, useHostSeam } from '../../../../lib/host/host-seam';
import { searchHref } from '../../../../lib/host/search';
import { invalidateNavCounts } from '../../../../lib/query/navCounts';
import {
  type ConvertTaskRequestRequest,
  type MilestoneDto,
  type TaskDto,
  type TaskPriority,
  type TaskRequestDto,
  convertTaskRequestRequestSchema,
  taskPrioritySchema,
} from '@ap/feature-shared';
import { personFallbackLabel } from '@ap/ui';
import {
  type QueryClient,
  type QueryKey,
  type UseQueryResult,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import * as React from 'react';

import {
  isIneligibleTaskResponsibilityActor,
  type RefreshTaskAssigneeCandidates,
  taskAssigneeCandidatesQueryKey,
  type TaskAssigneeCandidates,
  useTaskAssigneeCandidates,
} from '../../useTaskAssigneeCandidates';
import { TASK_TITLE_MAX_LENGTH, canConvertTaskRequest, defaultConvertTitle } from './predicates';
import { permissionCheckQueryKey } from '../../../../lib/cross-system/usePermissionCheckBridge';

export interface UseTaskRequestConversionArgs {
  item: TaskRequestDto;
  readReady: boolean;
  confirmedItem?: TaskRequestDto;
  approvalHandoff?: boolean;
  sourceFindingRead?: RereadQuery;
  currentRole: string | null;
  defaultAnalyticsAreaId?: string | null | undefined;
  confirmedDefaultArea?: Decided<string | null> | undefined;
}

export type AnalyticsAreaSelection =
  | { kind: 'active'; id: string }
  | { kind: 'none' }
  | {
      kind: 'unresolved';
      reason: 'source-unavailable' | 'selection-unavailable' | null;
    };

type ConversionSubmission = {
  target: Decided<TaskRequestDto>;
  area: Decided<string | null>;
  milestone: Decided<string | null>;
  body: Omit<ConvertTaskRequestRequest, 'milestone_id' | 'analytics_area_id'>;
  selectionKey: string;
  refreshCandidates: RefreshTaskAssigneeCandidates | null;
};

type ResponsibilityMode = 'automatic' | 'unassigned' | 'actor' | 'team';

type ConversionForm =
  | { kind: 'closed'; mode: ResponsibilityMode }
  | { kind: 'manual'; mode: Exclude<ResponsibilityMode, 'automatic'>; requestId: string }
  | { kind: 'automatic'; startedAt: number; requestId: string; managedSystemId: string };

const systemPreviewQueryKey = [...managedSystemNamesQueryKey, 'conversion-preview'] as const;

function cancelPendingRead(
  client: QueryClient,
  queryKey: QueryKey,
  { shared = false }: { shared?: boolean } = {},
): void {
  const state = client.getQueryState(queryKey);
  if (!state || state.fetchStatus === 'idle') return;

  const filters = { queryKey, exact: true };
  // Cancellation reverts synchronously, so a refetch can start on the same key.
  void client.cancelQueries(filters);
  // Active pickers refetch now. A disabled picker refetches when enabled again.
  if (shared) void client.invalidateQueries(filters);
}

function readSince<T>(
  query: UseQueryResult<T>,
  startedAt: number | null,
): T | undefined {
  if (query.isSuccess && query.fetchStatus === 'idle' && updatedSince(query.dataUpdatedAt, startedAt)) {
    return query.data;
  }
  return undefined;
}

function updatedSince(dataUpdatedAt: number, startedAt: number | null): boolean {
  return startedAt !== null && dataUpdatedAt >= startedAt;
}

export const TASK_PRIORITIES: readonly TaskPriority[] = taskPrioritySchema.options;

export interface UseTaskRequestConversionResult {
  open: boolean;
  setOpen: (open: boolean) => void;
  title: string;
  setTitle: (value: string) => void;
  titleError: string | null;
  titleInputRef: React.RefObject<HTMLInputElement | null>;
  titleMaxLength: number;
  priority: TaskPriority;
  setPriority: (value: TaskPriority) => void;
  responsibilityMode: ResponsibilityMode;
  setResponsibilityMode: (value: ResponsibilityMode) => void;
  automaticAssigneePreview: string;
  teamId: string;
  setTeamId: (value: string) => void;
  assigneeId: string;
  setAssigneeId: (value: string) => void;
  /** The server's reason for rejecting the chosen assignee (ineligible for this Managed System); null otherwise. */
  assigneeError: string | null;
  assigneeCandidates: TaskAssigneeCandidates;
  /** Held assignee id is no longer present in the current filtered assignable list. */
  assigneeSelectionUnavailable?: boolean;
  dueDate: string;
  setDueDate: (value: string) => void;
  milestoneId: string;
  setMilestoneId: (value: string) => void;
  milestones: MilestoneDto[] | undefined;
  /** Settled picker read error, classified; null while the read stands. */
  milestonePickerError: { denied: boolean; message: string } | null;
  /** R4 — a held selection missing from a settled successful list. */
  milestoneSelectionUnavailable: boolean;
  pickerFailure: RereadFailure | null;
  analyticsAreaSelection: AnalyticsAreaSelection;
  analyticsAreaUnresolvedReason: 'source-unavailable' | 'selection-unavailable' | null;
  setAnalyticsAreaId: (value: string) => void;
  analyticsAreas: Array<{ id: string; name: string }> | undefined;
  isPending: boolean;
  /** Last conversion mutation's settled result, independent of toast state. */
  result: TaskDto | null;
  /** Last conversion mutation's settled error, independent of toast state. */
  error: Error | null;
  canConvert: boolean;
  canAssign: boolean;
  canSubmit: boolean;
  submit: (event: React.FormEvent<HTMLFormElement>) => void;
}

export function useTaskRequestConversion({
  item,
  currentRole,
  readReady,
  confirmedItem = item,
  approvalHandoff = false,
  sourceFindingRead,
  defaultAnalyticsAreaId,
  confirmedDefaultArea,
}: UseTaskRequestConversionArgs): UseTaskRequestConversionResult {
  const queryClient = useQueryClient();
  const navigate = useHostNavigate();
  const { notify } = useHostNotice();
  const { canLink, notifyError } = useHostSeam();
  const itemRef = React.useRef(item);
  React.useEffect(() => {
    itemRef.current = item;
  }, [item]);
  const selectedRequestId = item.id;
  const managedSystemId = item.primary_managed_system_id;
  const workspaceId = item.workspace_id;
  const requestId = JSON.stringify([workspaceId, selectedRequestId]);
  const lastResetRequestIdRef = React.useRef(requestId);
  const [form, setForm] = React.useState<ConversionForm>({ kind: 'closed', mode: 'automatic' });
  const convertOpen = form.kind !== 'closed' && form.requestId === requestId;
  const responsibilityMode = form.kind === 'automatic' ? 'automatic' : form.mode;
  const [convertTitle, setConvertTitle] = React.useState(() =>
    defaultConvertTitle(item.requested_outcome),
  );
  const [convertTitleError, setConvertTitleError] = React.useState<string | null>(null);
  const convertTitleInputRef = React.useRef<HTMLInputElement>(null);
  const [convertPriority, setConvertPriority] = React.useState<TaskPriority>('medium');
  const [teamId, setTeamId] = React.useState('');
  const [convertAssigneeId, setConvertAssigneeId] = React.useState('');
  const [assigneeError, setAssigneeError] = React.useState<string | null>(null);
  const [convertDueDate, setConvertDueDate] = React.useState('');
  const [convertMilestoneId, setConvertMilestoneId] = React.useState('');
  const [editedAnalyticsArea, setEditedAnalyticsArea] = React.useState<string | null | undefined>(undefined);

  React.useEffect(() => {
    if (lastResetRequestIdRef.current === requestId) return;
    lastResetRequestIdRef.current = requestId;
    const selectedItem = itemRef.current;
    setConvertTitle(defaultConvertTitle(selectedItem.requested_outcome));
    setConvertTitleError(null);
    setConvertPriority('medium');
    setConvertAssigneeId('');
    setAssigneeError(null);
    setTeamId('');
    setConvertDueDate('');
    setConvertMilestoneId('');
    setEditedAnalyticsArea(undefined);
    setForm({ kind: 'closed', mode: 'automatic' });
  }, [requestId]);

  const manageCheck = useCheckQuery({
    queryKey: permissionCheckQueryKey({ capability: 'finding.manage', managedSystemId: item.primary_managed_system_id }),
    queryFn: ({ signal }) =>
      fetchPermissionCheckViaClient('finding.manage', {
        managedSystemId: item.primary_managed_system_id,
        signal,
      }),
    enabled: currentRole !== 'admin',
    staleTime: 60 * 1000,
  });
  const canManage = currentRole === 'admin' || (manageCheck.confirmed?.state === 'approved');

  const previewOpening = convertOpen && form.kind === 'automatic' &&
    form.managedSystemId === managedSystemId && canManage
    ? form
    : null;
  const previewStartedAt = previewOpening?.startedAt ?? null;
  const systemCatalog = managedSystemsCatalogQuery();
  const managedSystemsQuery = useQuery({
    ...systemCatalog,
    queryKey: systemPreviewQueryKey,
    enabled: false,
    retry: false,
  });
  const system = readSince(managedSystemsQuery, previewStartedAt)?.items.find(
    ({ id }) => id === item.primary_managed_system_id,
  );
  const defaultActorId = system?.default_owner_team_id ? null : system?.default_owner_actor_id;
  const {
    candidates: assigneeCandidates,
    dataUpdatedAt: candidatesUpdatedAt,
    captureRefresh,
  } = useTaskAssigneeCandidates({
    workspaceId,
    managedSystemId,
    enabled: convertOpen && canManage && (
      responsibilityMode === 'actor' || (responsibilityMode === 'automatic' && Boolean(defaultActorId))
    ),
  });

  const [areaCatalog, areaPreviewQueryKey] = React.useMemo(() => {
    const catalog = analyticsAreasCatalogQuery(managedSystemId);
    return [catalog, [...catalog.queryKey, 'conversion-preview']] as const;
  }, [managedSystemId]);
  const analyticsAreasQuery = useQuery({
    ...areaCatalog,
    enabled: convertOpen,
  });
  const areasRead = useQueryReadResult(analyticsAreasQuery, areaCatalog);
  // A cold picker read can serve the preview. Refresh a warm catalog independently
  // so a preview failure cannot invalidate the operator's Area selection.
  const previewAreasQuery = useQuery({
    ...areaCatalog,
    queryKey: areaPreviewQueryKey,
    enabled: false,
    retry: false,
  });
  const pickerAreasRead = readSince(analyticsAreasQuery, previewStartedAt);
  const pickerReadFailedThisOpening = analyticsAreasQuery.isError &&
    updatedSince(analyticsAreasQuery.errorUpdatedAt, previewStartedAt);
  const refreshPreviewAreas = previewStartedAt !== null &&
    analyticsAreasQuery.fetchStatus === 'idle' &&
    (analyticsAreasQuery.isSuccess || analyticsAreasQuery.isError) &&
    pickerAreasRead === undefined && !pickerReadFailedThisOpening;
  const freshAreaCatalog = refreshPreviewAreas
    ? readSince(previewAreasQuery, previewStartedAt)
    : pickerAreasRead;
  const { refetch: refetchSystems } = managedSystemsQuery;
  const { refetch: refetchPreviewAreas } = previewAreasQuery;
  const startAutomaticConversion = React.useCallback(() => {
    const startedAt = Date.now();
    // A completion timestamp alone cannot distinguish a read the opening joined.
    cancelPendingRead(queryClient, systemPreviewQueryKey);
    cancelPendingRead(queryClient, areaPreviewQueryKey);
    cancelPendingRead(queryClient, areaCatalog.queryKey, { shared: true });
    cancelPendingRead(queryClient, taskAssigneeCandidatesQueryKey(workspaceId, managedSystemId), { shared: true });
    setForm({ kind: 'automatic', startedAt, requestId, managedSystemId });
  }, [queryClient, areaPreviewQueryKey, areaCatalog.queryKey, workspaceId, managedSystemId, requestId]);

  React.useEffect(() => {
    if (convertOpen && form.kind === 'automatic' && form.managedSystemId !== managedSystemId) {
      startAutomaticConversion();
    }
  }, [convertOpen, form, managedSystemId, startAutomaticConversion]);
  React.useEffect(() => {
    if (previewOpening !== null) void refetchSystems({ cancelRefetch: false });
  }, [previewOpening, refetchSystems]);
  React.useEffect(() => {
    if (refreshPreviewAreas) void refetchPreviewAreas({ cancelRefetch: false });
  }, [refreshPreviewAreas, previewOpening, refetchPreviewAreas]);
  const activeAnalyticsAreaOptions = React.useMemo(
    () => analyticsAreasQuery.data?.items.filter((area) => area.archived_at === null),
    [analyticsAreasQuery.data?.items],
  );
  const shownDefaultArea = sourceFindingRead ? defaultAnalyticsAreaId : null;
  const analyticsAreaId = editedAnalyticsArea === undefined ? shownDefaultArea : editedAnalyticsArea;
  const defaultArea = sourceFindingRead ? confirmedDefaultArea : fromConfirmed({}, () => null);
  const writeAreaId = editedAnalyticsArea === undefined ? defaultArea?.value : editedAnalyticsArea;
  const analyticsAreaChoiceInitialized = writeAreaId !== undefined;
  const analyticsAreaAvailable = activeAnalyticsAreaOptions?.some((area) => area.id === analyticsAreaId);
  const analyticsAreaSelection: AnalyticsAreaSelection = analyticsAreaId === null
    ? { kind: 'none' }
    : analyticsAreaId !== undefined && analyticsAreaAvailable
      ? { kind: 'active', id: analyticsAreaId }
      : {
          kind: 'unresolved',
          reason: analyticsAreaId === undefined ? null
            : editedAnalyticsArea === undefined ? 'source-unavailable' : 'selection-unavailable',
        };
  const analyticsAreaUnresolvedReason =
    analyticsAreaSelection.kind === 'unresolved' ? analyticsAreaSelection.reason : null;
  const area = writeAreaId === undefined ? undefined
    : writeAreaId === null ? fromConfirmed({}, () => null)
    : fromConfirmed({ catalog: areasRead }, ({ catalog }) =>
        catalog.items.find((area) => area.id === writeAreaId && area.archived_at === null)?.id);
  let automaticAssigneePreview: string = TASK_REQUEST_COPY.automaticTargetAtConversion;
  if (system && !system.default_owner_team_id && freshAreaCatalog) {
    const canPreviewActor = assigneeCandidates.kind === 'ready' &&
      updatedSince(candidatesUpdatedAt, previewStartedAt);
    const actor = canPreviewActor
      ? assigneeCandidates.actors.find(({ id }) => id === defaultActorId)
      : undefined;
    if (actor) {
      automaticAssigneePreview = TASK_REQUEST_COPY.automaticTargetActor(personFallbackLabel({
        id: actor.id,
        displayName: actor.display_name,
        email: actor.email,
      }));
    } else if ((!defaultActorId || canPreviewActor) && analyticsAreaChoiceInitialized) {
      const area = analyticsAreaSelection.kind === 'active'
        ? freshAreaCatalog.items.find(({ id, archived_at }) => id === analyticsAreaSelection.id && archived_at === null)
        : undefined;
      if (analyticsAreaSelection.kind === 'none' || (area && !area.owner_team_id)) {
        automaticAssigneePreview = TASK_REQUEST_COPY.automaticTargetUnassigned;
      }
    }
  }

  const milestonesQuery = useCheckQuery({
    queryKey: ['milestones', item.primary_managed_system_id] as const,
    meta: behindGate('milestones', item.primary_managed_system_id),
    queryFn: ({ signal }) =>
      listMilestones({
        managed_system_id: item.primary_managed_system_id,
        signal,
      }),
    enabled: convertOpen,
    staleTime: 10 * 60 * 1000,
  });

  const milestonesError = milestonesQuery.error;
  const milestonePickerDenied = isPermissionDenied(milestonesError);
  const milestonePickerError =
    milestonesError === null
      ? null
      : { denied: milestonePickerDenied, message: mapUnknownError(milestonesError).message };

  const milestones = withdrawsRecord(milestonesError) ? undefined : milestonesQuery.shown?.items;
  const milestoneSelectionUnavailable = convertMilestoneId !== '' &&
    (milestonesError !== null || milestonesQuery.shown !== undefined) &&
    !milestones?.some((milestone) => milestone.id === convertMilestoneId);
  const milestone = convertMilestoneId === '' ? fromConfirmed({}, () => null)
    : fromConfirmed({ list: milestonesQuery }, ({ list }) =>
        list.items.find(({ id }) => id === convertMilestoneId)?.id);
  const pickerFailure = rereadFailure(areasRead, milestonesQuery, ...(sourceFindingRead ? [sourceFindingRead] : []));

  // A rejection is about the responsibility selection that was submitted; one that settles after
  // the user changed the mode or assignee must not put its field error on the new selection.
  const currentSelectionKey = JSON.stringify([
    item.workspace_id, item.primary_managed_system_id, selectedRequestId,
    responsibilityMode, convertAssigneeId.trim(),
  ]);
  const currentSelectionRef = React.useRef(currentSelectionKey);
  React.useLayoutEffect(() => {
    currentSelectionRef.current = currentSelectionKey;
  }, [currentSelectionKey]);

  const convertMutation = useMutation({
    mutationFn: ({ target, area, milestone, body }: ConversionSubmission) =>
      convertTaskRequest(target.value.id, {
        ...body, analytics_area_id: area.value, milestone_id: milestone.value,
      }, mintIdempotencyKey()),
    onSuccess: async (task) => {
      invalidateNavCounts(queryClient);
      void queryClient.invalidateQueries({ queryKey: ['task-requests'] });
      void queryClient.invalidateQueries({ queryKey: ['task-request'] });
      void queryClient.invalidateQueries({ queryKey: ['tasks'] });
      void queryClient.invalidateQueries({ queryKey: ['home-pending-task-requests'] });
      void queryClient.invalidateQueries({ queryKey: ['home-my-tasks'] });
      let assignee = TASK_REQUEST_COPY.unassigned;
      if (task.assignee_actor_id || task.assignee_team_id) {
        // Resolve the server's actual recipient through the same read seam as the editor.
        const actorIds = task.assignee_actor_id ? [task.assignee_actor_id] : [];
        const teamIds = task.assignee_team_id ? [task.assignee_team_id] : [];
        const identities = await queryClient
          .fetchQuery({
            queryKey: ['actors-resolve', actorIds, teamIds],
            queryFn: ({ signal }) => resolveActors({ actorIds, teamIds }, signal),
            staleTime: 60_000,
          })
          .catch(() => null);
        const resolvedAssignee = task.assignee_actor_id
          ? identities?.actors.find((actor) => actor.id === task.assignee_actor_id)
          : undefined;
        assignee = task.assignee_actor_id
          ? personFallbackLabel({
              id: task.assignee_actor_id,
              displayName: resolvedAssignee?.display_name,
              email: resolvedAssignee?.email,
            })
          : `팀 · ${identities?.teams.find((team) => team.id === task.assignee_team_id)?.name ?? TASK_REQUEST_COPY.unknownTeam}`;
      }
      const href = searchHref('/tasks', { view: 'backlog', param: task.id });
      notify({
        tone: 'success',
        message: TASK_REQUEST_COPY.converted(task.display_id, assignee),
        durationMs: Number.POSITIVE_INFINITY,
        ...(canLink(href)
          ? {
              action: {
                label: TASK_REQUEST_COPY.openTask,
                onAction: () => {
                  navigate(href);
                },
              },
            }
          : {}),
      });
      setForm((current) => ({
        kind: 'closed',
        mode: current.kind === 'automatic' ? 'automatic' : current.mode,
      }));
    },
    onError: (err, { refreshCandidates, selectionKey }) => {
      if (refreshCandidates && isIneligibleTaskResponsibilityActor(err)) {
        if (refreshCandidates() && selectionKey === currentSelectionRef.current) {
          setConvertAssigneeId('');
          setAssigneeError(RESPONSIBILITY_COPY.ineligibleForSystem);
        }
        return;
      }
      notifyError(mapUnknownError(err).message);
    },
  });

  const assigneeSelectionUnavailable =
    responsibilityMode === 'actor' &&
    convertAssigneeId.trim() !== '' &&
    assigneeCandidates.kind === 'ready' &&
    !assigneeCandidates.actors.some((actor) => actor.id === convertAssigneeId);
  const assigneeReady =
    responsibilityMode !== 'actor' ||
    (assigneeCandidates.kind === 'ready' && convertAssigneeId.trim() !== '' && !assigneeSelectionUnavailable);

  const target = fromConfirmed({ request: { confirmed: readReady && canManage ? confirmedItem : undefined } },
    ({ request }) => canConvertTaskRequest(request.status) ? request : undefined);
  const canOpen = canConvertTaskRequest(item.status) && (target !== undefined || approvalHandoff);
  const submitWrite = armWrite({ target, area, milestone }, () =>
    assigneeReady && !convertMutation.isPending && (responsibilityMode !== 'team' || teamId.trim() !== '')
      ? submitConversion : undefined,
  );

  function submitConversion(): void {
    if (!target || !area || !milestone) return;
    const titleResult = convertTaskRequestRequestSchema.shape.title.safeParse(convertTitle);
    if (!titleResult.success) {
      const issue = titleResult.error.issues[0];
      setConvertTitleError(issue ? zodIssueMessage(issue) : GENERIC_ERROR_MESSAGE);
      convertTitleInputRef.current?.focus();
      return;
    }
    setConvertTitleError(null);
    setAssigneeError(null);
    convertMutation.mutate({
      target,
      area,
      milestone,
      selectionKey: currentSelectionKey,
      refreshCandidates: responsibilityMode === 'actor' ? captureRefresh() : null,
      body: {
        title: titleResult.data,
        priority: convertPriority,
        ...(responsibilityMode === 'automatic'
          ? {}
          : responsibilityMode === 'actor'
            ? { assignee_actor_id: convertAssigneeId.trim(), assignee_team_id: null }
            : responsibilityMode === 'team'
              ? { assignee_actor_id: null, assignee_team_id: teamId.trim() }
              : { assignee_actor_id: null, assignee_team_id: null }),
        due_date: convertDueDate.trim() || null,
      },
    });
  }

  return {
    open: convertOpen,
    setOpen: (open) => {
      if (open === convertOpen || (open && !canOpen)) return;
      if (!open) {
        setForm({ kind: 'closed', mode: responsibilityMode });
      } else if (responsibilityMode === 'automatic') {
        startAutomaticConversion();
      } else {
        setForm({ kind: 'manual', mode: responsibilityMode, requestId });
      }
    },
    title: convertTitle,
    setTitle: (value) => {
      setConvertTitle(value);
      setConvertTitleError(null);
    },
    titleError: convertTitleError,
    titleInputRef: convertTitleInputRef,
    titleMaxLength: TASK_TITLE_MAX_LENGTH,
    priority: convertPriority,
    setPriority: setConvertPriority,
    responsibilityMode,
    setResponsibilityMode: (value) => {
      if (!convertOpen) {
        setForm({ kind: 'closed', mode: value });
      } else if (value !== 'automatic') {
        setForm({ kind: 'manual', mode: value, requestId });
      } else if (form.kind !== 'automatic') {
        startAutomaticConversion();
      }
      setAssigneeError(null);
      setConvertAssigneeId('');
      setTeamId('');
    },
    automaticAssigneePreview,
    teamId,
    setTeamId,
    assigneeId: convertAssigneeId,
    setAssigneeId: (value) => {
      setConvertAssigneeId(value);
      setAssigneeError(null);
    },
    assigneeError,
    assigneeCandidates,
    assigneeSelectionUnavailable,
    dueDate: convertDueDate,
    setDueDate: setConvertDueDate,
    milestoneId: convertMilestoneId,
    setMilestoneId: setConvertMilestoneId,
    milestones,
    pickerFailure,
    milestonePickerError,
    milestoneSelectionUnavailable,
    analyticsAreaSelection,
    analyticsAreaUnresolvedReason,
    setAnalyticsAreaId: (value) => setEditedAnalyticsArea(value || null),
    analyticsAreas: activeAnalyticsAreaOptions?.map(({ id, name }) => ({ id, name })),
    isPending: convertMutation.isPending,
    result: convertMutation.data ?? null,
    error: convertMutation.error ?? null,
    canAssign: canManage && (currentRole === 'admin' || currentRole === 'developer'),
    canConvert: canOpen || convertOpen,
    canSubmit: submitWrite !== undefined,
    submit: event => {
      event.preventDefault();
      submitWrite?.();
    },
  };
}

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
  currentRole: string | null;
  defaultAnalyticsAreaId?: string | null;
  defaultAnalyticsAreaResolved?: boolean;
}

export type AnalyticsAreaSelection =
  | { kind: 'active'; id: string }
  | { kind: 'none' }
  | {
      kind: 'unresolved';
      reason: 'source-unavailable' | 'selection-unavailable';
      unavailableId: string;
    };

type ConversionSubmission = {
  requestId: string;
  body: ConvertTaskRequestRequest;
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
  /** Retained cache is suppressed on a settled read error (R2, Astra P2-3). */
  milestones: MilestoneDto[] | undefined;
  /** Settled picker read error, classified; null while the read stands. */
  milestonePickerError: { denied: boolean; message: string } | null;
  /** R4 — a held selection missing from a settled successful list. */
  milestoneSelectionUnavailable: boolean;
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
  defaultAnalyticsAreaId = null,
  defaultAnalyticsAreaResolved = true,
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
  const [convertAnalyticsAreaSelection, setConvertAnalyticsAreaSelection] =
    React.useState<AnalyticsAreaSelection>({ kind: 'none' });
  const [analyticsAreaChoiceInitialized, setAnalyticsAreaChoiceInitialized] = React.useState(false);
  const analyticsAreaEdited = React.useRef(false);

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
    setConvertAnalyticsAreaSelection({ kind: 'none' });
    setAnalyticsAreaChoiceInitialized(false);
    analyticsAreaEdited.current = false;
    setForm({ kind: 'closed', mode: 'automatic' });
  }, [requestId]);

  const manageCheck = useQuery({
    queryKey: permissionCheckQueryKey({ capability: 'finding.manage', managedSystemId: item.primary_managed_system_id }),
    queryFn: ({ signal }) =>
      fetchPermissionCheckViaClient('finding.manage', {
        managedSystemId: item.primary_managed_system_id,
        signal,
      }),
    enabled: currentRole !== 'admin',
    staleTime: 60 * 1000,
  });
  const canManage = currentRole === 'admin' || (manageCheck.isSuccess && manageCheck.data.state === 'approved');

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
  const analyticsAreaOptionsResolved = analyticsAreasQuery.isSuccess || analyticsAreasQuery.isError;
  const inheritedAnalyticsAreaIsActive =
    defaultAnalyticsAreaId !== null &&
    analyticsAreasQuery.isSuccess &&
    (activeAnalyticsAreaOptions?.some((area) => area.id === defaultAnalyticsAreaId) ?? false);

  React.useEffect(() => {
    if (
      itemRef.current.id !== selectedRequestId ||
      analyticsAreaEdited.current ||
      !analyticsAreaOptionsResolved ||
      !defaultAnalyticsAreaResolved
    ) {
      return;
    }
    setConvertAnalyticsAreaSelection(
      defaultAnalyticsAreaId === null
        ? { kind: 'none' }
        : inheritedAnalyticsAreaIsActive
          ? { kind: 'active', id: defaultAnalyticsAreaId }
          : {
              kind: 'unresolved',
              reason: 'source-unavailable',
              unavailableId: defaultAnalyticsAreaId,
            },
    );
    setAnalyticsAreaChoiceInitialized(true);
  }, [
    analyticsAreaOptionsResolved,
    defaultAnalyticsAreaId,
    defaultAnalyticsAreaResolved,
    inheritedAnalyticsAreaIsActive,
    selectedRequestId,
  ]);
  const selectedAnalyticsAreaUnavailable =
    convertAnalyticsAreaSelection.kind === 'active' &&
    (analyticsAreasQuery.isError ||
      (analyticsAreasQuery.isSuccess &&
        !(
          activeAnalyticsAreaOptions?.some(
            (area) => area.id === convertAnalyticsAreaSelection.id,
          ) ?? false
        )));
  const analyticsAreaSelection: AnalyticsAreaSelection = selectedAnalyticsAreaUnavailable
    ? {
        kind: 'unresolved',
        reason: 'selection-unavailable',
        unavailableId:
          convertAnalyticsAreaSelection.kind === 'active' ? convertAnalyticsAreaSelection.id : '',
      }
    : convertAnalyticsAreaSelection;
  const analyticsAreaUnresolvedReason =
    analyticsAreaSelection.kind === 'unresolved' ? analyticsAreaSelection.reason : null;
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

  React.useEffect(() => {
    if (!selectedAnalyticsAreaUnavailable || convertAnalyticsAreaSelection.kind !== 'active') {
      return;
    }
    setConvertAnalyticsAreaSelection({
      kind: 'unresolved',
      reason: 'selection-unavailable',
      unavailableId: convertAnalyticsAreaSelection.id,
    });
  }, [convertAnalyticsAreaSelection, selectedAnalyticsAreaUnavailable]);

  const milestonesQuery = useQuery({
    queryKey: ['milestones', item.primary_managed_system_id] as const,
    queryFn: ({ signal }) =>
      listMilestones({
        managed_system_id: item.primary_managed_system_id,
        signal,
      }),
    enabled: convertOpen,
    staleTime: 10 * 60 * 1000,
  });

  // R2 (Astra P2-3) — a settled picker read error wins over the data React
  // Query retains (same terminal-error contract as the milestone detail
  // panel, R2-1): retained titles must not render as options, a denial is
  // distinguishable from an empty list, and a selection made from the
  // retained cache cannot be submitted.
  const milestonesError = milestonesQuery.error;
  const milestonePickerDenied = isPermissionDenied(milestonesError);
  const milestonePickerError =
    milestonesError === null
      ? null
      : { denied: milestonePickerDenied, message: mapUnknownError(milestonesError).message };

  // R4 (Astra P2-2) — the list can also drop the held row inside a 200
  // response (the list filters rows the actor can no longer see). A held id
  // absent from a settled successful list is unavailable exactly like the
  // error case; it is never silently cleared.
  const milestoneSelectionUnavailable =
    milestonesError === null &&
    milestonesQuery.data != null &&
    convertMilestoneId !== '' &&
    !milestonesQuery.data.items.some((milestone) => milestone.id === convertMilestoneId);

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
    mutationFn: ({ requestId, body }: ConversionSubmission) =>
      convertTaskRequest(requestId, body, mintIdempotencyKey()),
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

  const convert = armWrite({ request: readReady && canManage ? item : undefined }, ({ request }) =>
    canConvertTaskRequest(request.status) ? request : undefined,
  );
  const submitWrite = armWrite({ request: convert }, ({ request }) =>
    assigneeReady && !convertMutation.isPending &&
    (responsibilityMode !== 'team' || teamId.trim() !== '') && analyticsAreaChoiceInitialized &&
    analyticsAreaSelection.kind !== 'unresolved' && !selectedAnalyticsAreaUnavailable &&
    ((milestonesError === null && !milestoneSelectionUnavailable) || convertMilestoneId === '')
      ? () => submitConversion(request) : undefined,
  );

  function submitConversion(request: TaskRequestDto): void {
    // R2 + R4 — a selection made from retained cache cannot ride once its
    // read has failed terminally, and a held id omitted from a successful
    // refreshed list is equally unavailable; only an explicit None ('') is
    // allowed through.
    if ((milestonesError !== null || milestoneSelectionUnavailable) && convertMilestoneId !== '') {
      return;
    }
    if (analyticsAreaSelection.kind === 'unresolved' || selectedAnalyticsAreaUnavailable) return;
    if (!assigneeReady || convertMutation.isPending) return;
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
      requestId: request.id,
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
        milestone_id: convertMilestoneId || null,
        analytics_area_id:
          convertAnalyticsAreaSelection.kind === 'active' && !selectedAnalyticsAreaUnavailable
            ? convertAnalyticsAreaSelection.id
            : null,
      },
    });
  }

  return {
    open: convertOpen,
    setOpen: (open) => {
      if (open === convertOpen || (open && !convert)) return;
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
    milestones: milestonesError === null ? milestonesQuery.data?.items : undefined,
    milestonePickerError,
    milestoneSelectionUnavailable,
    analyticsAreaSelection,
    analyticsAreaUnresolvedReason,
    setAnalyticsAreaId: (value) => {
      analyticsAreaEdited.current = true;
      setAnalyticsAreaChoiceInitialized(true);
      setConvertAnalyticsAreaSelection(
        value === '' ? { kind: 'none' } : { kind: 'active', id: value },
      );
    },
    analyticsAreas: analyticsAreasQuery.isError
      ? undefined
      : activeAnalyticsAreaOptions?.map(({ id, name }) => ({ id, name })),
    isPending: convertMutation.isPending,
    result: convertMutation.data ?? null,
    error: convertMutation.error ?? null,
    canAssign: canManage && (currentRole === 'admin' || currentRole === 'developer'),
    canConvert: convert !== undefined,
    canSubmit: submitWrite !== undefined,
    submit: event => {
      event.preventDefault();
      submitWrite?.();
    },
  };
}

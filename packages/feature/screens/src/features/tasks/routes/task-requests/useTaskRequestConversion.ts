import { listTaskAssigneeCandidates, resolveActors } from '../../../../lib/api/actors';
import { GENERIC_ERROR_MESSAGE, mapUnknownError } from '../../../../lib/api/errorMapper';
import { mintIdempotencyKey } from '../../../../lib/api/idempotency';
import { listMilestones } from '../../../../lib/api/milestones';
import { fetchPermissionCheckViaClient } from '../../../../lib/api/permission-reads';
import { convertTaskRequest } from '../../../../lib/api/tasks';
import { ApiError, isPermissionDenied } from '../../../../lib/api/types';
import { GLOSSARY } from '../../../../lib/copy/glossary';
import { TASK_REQUEST_COPY } from '../../../../lib/copy/task-requests';
import { RESPONSIBILITY_COPY } from '../../../../lib/copy/tasks';
import { analyticsAreasCatalogQuery } from '../../../../lib/cross-system/analyticsAreasCatalog';
import { zodIssueMessage } from '../../../../lib/forms/zodIssueMessage';
import { useHostNavigate, useHostNotice, useHostSeam } from '../../../../lib/host/host-seam';
import { searchHref } from '../../../../lib/host/search';
import { invalidateNavCounts } from '../../../../lib/query/navCounts';
import {
  type ActorListItem,
  type ConvertTaskRequestRequest,
  type MilestoneDto,
  type TaskDto,
  type TaskPriority,
  type TaskRequestDto,
  convertTaskRequestRequestSchema,
  taskPrioritySchema,
} from '@ap/feature-shared';
import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import * as React from 'react';

import { TASK_TITLE_MAX_LENGTH, canConvertTaskRequest, defaultConvertTitle } from './predicates';
import { permissionCheckQueryKey } from '../../../../lib/cross-system/usePermissionCheckBridge';

export interface UseTaskRequestConversionArgs {
  item: TaskRequestDto;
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

type AssigneeCandidates =
  | { kind: 'loading'; hasCachedResult: boolean }
  | { kind: 'error'; retry: () => void }
  | { kind: 'ready'; actors: ActorListItem[] };

function assigneeCandidateOptions(workspaceId: string, managedSystemId: string) {
  return queryOptions({
    queryKey: ['task-assignee-candidates', workspaceId, managedSystemId] as const,
    queryFn: ({ signal }) => listTaskAssigneeCandidates(managedSystemId, signal),
    staleTime: 0,
    retry: false,
  });
}

type ConversionSubmission = {
  requestId: string;
  body: ConvertTaskRequestRequest;
  selectionKey: string;
  candidates: ReturnType<typeof assigneeCandidateOptions> | null;
};

export const TASK_PRIORITIES: readonly TaskPriority[] = taskPrioritySchema.options;

export interface UseTaskRequestConversionResult {
  open: boolean;
  setOpen: React.Dispatch<React.SetStateAction<boolean>>;
  title: string;
  setTitle: (value: string) => void;
  titleError: string | null;
  titleInputRef: React.RefObject<HTMLInputElement | null>;
  titleMaxLength: number;
  priority: TaskPriority;
  setPriority: (value: TaskPriority) => void;
  responsibilityMode: 'automatic' | 'unassigned' | 'actor' | 'team';
  setResponsibilityMode: (value: 'automatic' | 'unassigned' | 'actor' | 'team') => void;
  teamId: string;
  setTeamId: (value: string) => void;
  assigneeId: string;
  setAssigneeId: (value: string) => void;
  /** The server's reason for rejecting the chosen assignee (ineligible for this Managed System); null otherwise. */
  assigneeError: string | null;
  assigneeCandidates: AssigneeCandidates;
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
  const lastResetRequestIdRef = React.useRef(selectedRequestId);
  const [convertOpen, setConvertOpen] = React.useState(false);
  const [convertTitle, setConvertTitle] = React.useState(() =>
    defaultConvertTitle(item.requested_outcome),
  );
  const [convertTitleError, setConvertTitleError] = React.useState<string | null>(null);
  const convertTitleInputRef = React.useRef<HTMLInputElement>(null);
  const [convertPriority, setConvertPriority] = React.useState<TaskPriority>('medium');
  const [responsibilityMode, setResponsibilityMode] = React.useState<
    'automatic' | 'unassigned' | 'actor' | 'team'
  >('automatic');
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
    if (lastResetRequestIdRef.current === selectedRequestId) return;
    lastResetRequestIdRef.current = selectedRequestId;
    const selectedItem = itemRef.current;
    setConvertTitle(defaultConvertTitle(selectedItem.requested_outcome));
    setConvertTitleError(null);
    setConvertPriority('medium');
    setConvertAssigneeId('');
    setAssigneeError(null);
    setResponsibilityMode('automatic');
    setTeamId('');
    setConvertDueDate('');
    setConvertMilestoneId('');
    setConvertAnalyticsAreaSelection({ kind: 'none' });
    setAnalyticsAreaChoiceInitialized(false);
    analyticsAreaEdited.current = false;
    setConvertOpen(false);
  }, [selectedRequestId]);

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
  const canManage = currentRole === 'admin' || manageCheck.data?.state === 'approved';

  // The host clears the feature QueryClient on session changes. Keep these reads scoped to the target.
  const candidateOptions = assigneeCandidateOptions(item.workspace_id, item.primary_managed_system_id);
  const candidatesQuery = useQuery({
    ...candidateOptions,
    enabled: convertOpen && canManage && responsibilityMode === 'actor',
  });
  let assigneeCandidates: AssigneeCandidates = {
    kind: 'loading',
    hasCachedResult: candidatesQuery.data !== undefined,
  };
  if (candidatesQuery.fetchStatus === 'idle') {
    if (candidatesQuery.isError) {
      assigneeCandidates = { kind: 'error', retry: () => { void candidatesQuery.refetch(); } };
    } else if (candidatesQuery.isSuccess) {
      assigneeCandidates = { kind: 'ready', actors: candidatesQuery.data };
    }
  }

  const analyticsAreasQuery = useQuery({
    ...analyticsAreasCatalogQuery(item.primary_managed_system_id),
    enabled: convertOpen,
  });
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
    onMutate: ({ candidates }) => candidates && queryClient.getQueryCache().find({
      queryKey: candidates.queryKey,
      exact: true,
    }),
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
        assignee = task.assignee_actor_id
          ? (identities?.actors.find((actor) => actor.id === task.assignee_actor_id)
              ?.display_name ?? GLOSSARY.unknownUser)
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
      setConvertOpen(false);
    },
    onError: (err, { candidates, selectionKey }, submittedQuery) => {
      // The server names the rule (an Actor without finding.manage on this Managed System is `ineligible_actor`);
      // the generic validation copy would not say which field or why.
      const ineligible =
        err instanceof ApiError &&
        err.code === 'validation.failed' &&
        Array.isArray(err.detail?.fields) &&
        err.detail.fields.some(
          (field: { path?: unknown; code?: unknown }) =>
            field.code === 'ineligible_actor' &&
            Array.isArray(field.path) &&
            field.path[0] === 'assignee_actor_id',
        );
      if (ineligible && candidates) {
        const filters = { queryKey: candidates.queryKey, exact: true };
        // A late rejection must not repopulate a QueryClient cleared on session retirement.
        if (!submittedQuery || queryClient.getQueryCache().find(filters) !== submittedQuery) return;
        if (selectionKey === currentSelectionRef.current) {
          setConvertAssigneeId('');
          setAssigneeError(RESPONSIBILITY_COPY.ineligibleForSystem);
        }
        void queryClient.resetQueries(filters);
        // Join the reset's refetch when observed, or start it if the user has moved to another picker.
        void queryClient.fetchQuery(candidates).catch(() => {
          // The query's error state is rendered in the picker.
        });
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

  function submit(event: React.FormEvent<HTMLFormElement>): void {
    event.preventDefault();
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
      requestId: item.id,
      selectionKey: currentSelectionKey,
      candidates: responsibilityMode === 'actor' ? candidateOptions : null,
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
    setOpen: setConvertOpen,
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
      setResponsibilityMode(value);
      setAssigneeError(null);
      setConvertAssigneeId('');
      setTeamId('');
    },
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
    canConvert: canConvertTaskRequest(item.status) && canManage,
    canSubmit:
      canConvertTaskRequest(item.status) &&
      canManage &&
      assigneeReady &&
      (responsibilityMode !== 'team' || teamId.trim() !== '') &&
      analyticsAreaChoiceInitialized &&
      analyticsAreaSelection.kind !== 'unresolved' &&
      !selectedAnalyticsAreaUnavailable,
    submit,
  };
}

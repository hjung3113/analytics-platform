import { resolveActors } from '../../../lib/api/actors';
import { mapUnknownError } from '../../../lib/api/errorMapper';
import { ApiError } from '../../../lib/api/types';
import { mintIdempotencyKey } from '../../../lib/api/idempotency';
import { TASK_REQUEST_COPY } from '../../../lib/copy/task-requests';
import { RESPONSIBILITY_COPY } from '../../../lib/copy/tasks';
import { filterEligibleResponsibilityActors } from '../../../lib/cross-system/eligibleResponsibilityActors';
import { useWorkspaceActors } from '../../../lib/cross-system/useWorkspaceActors';
import { useHostSeam } from '../../../lib/host/host-seam';
import { shortId } from '../../../lib/identity';
import { UnassignedBadge } from '../../../ui/index';
import { Button, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, personFallbackLabel } from '@ap/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import {
  isIneligibleTaskResponsibilityActor,
  type RefreshTaskAssigneeCandidates,
  useTaskAssigneeCandidates,
} from '../useTaskAssigneeCandidates';

const NO_SELECTION = '__none__';

type Mode = 'unassigned' | 'actor' | 'team';
type Submission = {
  actorId: string | null;
  teamId: string | null;
  refreshCandidates: RefreshTaskAssigneeCandidates | null;
};

/** Names for the ids the pickers can select, resolved through /actors/resolve. */
export function useResponsibilityIdentityNames(actorId: string | null, teamIds: readonly string[]) {
  const query = useQuery({
    queryKey: ['actors-resolve', actorId ? [actorId] : [], [...teamIds].sort()] as const,
    enabled: actorId !== null || teamIds.length > 0,
    queryFn: ({ signal }) =>
      resolveActors({ actorIds: actorId ? [actorId] : [], teamIds: [...teamIds] }, signal),
    staleTime: 60_000,
    // A team name is found by id, so a known one stays while a changed set of ids is read. A person is always read again: a failed read withdraws the name.
    placeholderData: (previous) => previous && { ...previous, actors: [] },
  });
  return {
    actorName: (id: string) => {
      const actor = query.isError ? undefined : query.data?.actors.find((item) => item.id === id);
      return personFallbackLabel({
        id,
        displayName: actor?.display_name,
        email: actor?.email,
        pending: query.isPending || query.isPlaceholderData,
      });
    },
    teamName: (id: string) => query.data?.teams.find((team) => team.id === id)?.name,
  };
}

/** The reviewer list filter uses elevated internal people across the workspace. */
export function useEligibleResponsibilityActors(enabled: boolean) {
  const actorOptions = useWorkspaceActors({ enabled });
  return filterEligibleResponsibilityActors(actorOptions.actors);
}

export function ResponsibilityEditor({
  actorId,
  teamId,
  workspaceId,
  managedSystemId,
  canEdit,
  label,
  teamCandidates,
  readOnlyValue,
  onSave,
  onStaleWrite,
}: {
  actorId: string | null;
  teamId: string | null;
  workspaceId: string;
  managedSystemId: string;
  canEdit: boolean;
  label: string;
  /** Team ids already known in context (current value, Managed System defaults). */
  teamCandidates?: readonly string[];
  readOnlyValue?: ReactNode;
  onStaleWrite?: () => Promise<unknown>;
  onSave: (actorId: string | null, teamId: string | null, key: string) => Promise<unknown>;
}) {
  const client = useQueryClient();
  const { notifySuccess } = useHostSeam();
  const [editing, setEditing] = useState(false);
  const [mode, setMode] = useState<Mode>('unassigned');
  const [value, setValue] = useState('');
  const [focusReturnPending, setFocusReturnPending] = useState(false);
  const submissionKey = useRef<string | null>(null);
  const editTriggerRef = useRef<HTMLButtonElement | null>(null);
  const modeSelectRef = useRef<HTMLButtonElement | null>(null);
  const candidateTeamIds = [
    ...new Set([...(teamCandidates ?? []), teamId].filter((id): id is string => id != null)),
  ];
  const showReadOnlyValue = !editing && !canEdit && readOnlyValue !== undefined;
  const identity = useResponsibilityIdentityNames(showReadOnlyValue ? null : actorId, showReadOnlyValue ? [] : candidateTeamIds);
  const { candidates, captureRefresh } = useTaskAssigneeCandidates({
    workspaceId,
    managedSystemId,
    enabled: editing && canEdit && mode === 'actor',
  });
  const actorUnavailable =
    value !== '' &&
    candidates.kind === 'ready' &&
    !candidates.actors.some((actor) => actor.id === value);
  const actorReady = candidates.kind === 'ready' && !actorUnavailable;
  const canSubmit =
    canEdit &&
    (mode === 'unassigned' || (value.trim() !== '' && (mode === 'team' || actorReady)));
  const save = useMutation({
    mutationFn: ({ actorId, teamId }: Submission) => {
      submissionKey.current ??= mintIdempotencyKey();
      return onSave(actorId, teamId, submissionKey.current);
    },
    onError: async (error, { refreshCandidates }) => {
      if (refreshCandidates && isIneligibleTaskResponsibilityActor(error)) {
        if (refreshCandidates()) {
          submissionKey.current = null;
          setValue('');
        }
        return;
      }
      if (error instanceof ApiError && error.status === 409 && error.code === 'conflict.stale_write') {
        submissionKey.current = null;
        await onStaleWrite?.();
      }
    },
    onSuccess: () => {
      for (const queryKey of [
        ['tasks'],
        ['task'],
        ['task-requests'],
        ['task-request'],
        ['home-pending-task-requests'],
        ['home-my-tasks'],
      ]) {
        void client.invalidateQueries({ queryKey });
      }
      notifySuccess(RESPONSIBILITY_COPY.saved);
      setEditing(false);
      setFocusReturnPending(true);
      submissionKey.current = null;
    },
  });
  const changeDraft = (next: string) => {
    setValue(next);
    submissionKey.current = null;
    save.reset();
  };
  const cancel = () => {
    if (save.isPending) return;
    setEditing(false);
    setFocusReturnPending(true);
  };
  // The trigger button is unmounted while the editor is open; focus it after it remounts.
  useEffect(() => {
    if (!editing && focusReturnPending) {
      editTriggerRef.current?.focus();
      setFocusReturnPending(false);
    }
  }, [editing, focusReturnPending]);
  useEffect(() => {
    if (editing) modeSelectRef.current?.focus();
  }, [editing]);

  if (showReadOnlyValue) return readOnlyValue;
  if (!editing)
    return (
      <span className="flex items-center gap-2">
        {actorId ? (
          <span>{identity.actorName(actorId)}</span>
        ) : teamId ? (
          <span>
            {RESPONSIBILITY_COPY.teamMark} · {identity.teamName(teamId) ?? `팀 ${shortId(teamId)}`}
          </span>
        ) : (
          <UnassignedBadge
            label={label === RESPONSIBILITY_COPY.reviewer ? '미배정' : '담당자 없음'}
          />
        )}
        {canEdit && (
          <Button
            ref={editTriggerRef}
            variant="ghost"
            size="sm"
            onClick={() => {
              setMode(actorId ? 'actor' : teamId ? 'team' : 'unassigned');
              changeDraft(actorId ?? teamId ?? '');
              setEditing(true);
            }}
          >
            {RESPONSIBILITY_COPY.edit}
          </Button>
        )}
      </span>
    );
  return (
    <form
      className="flex flex-col gap-2"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          cancel();
        }
      }}
      onSubmit={(event) => {
        event.preventDefault();
        if (!save.isPending && canSubmit) {
          save.mutate({
            actorId: mode === 'actor' ? value.trim() : null,
            teamId: mode === 'team' ? value.trim() : null,
            refreshCandidates: mode === 'actor' ? captureRefresh() : null,
          });
        }
      }}
    >
      <Select
        value={mode}
        disabled={save.isPending}
        onValueChange={(next) => {
          setMode(next as Mode);
          changeDraft('');
        }}
      >
        <SelectTrigger ref={modeSelectRef} aria-label={RESPONSIBILITY_COPY.mode}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {(['unassigned', 'actor', 'team'] as const).map((choice) => (
            <SelectItem key={choice} value={choice}>
              {RESPONSIBILITY_COPY.modes[choice]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {mode === 'actor' && candidates.kind === 'loading' && (
        <output className="text-xs text-text-muted">{TASK_REQUEST_COPY.assigneesLoading}</output>
      )}
      {mode === 'actor' && candidates.kind === 'error' && (
        <div className="flex items-center gap-2">
          <p role="alert" className="text-xs text-accent-danger">
            {TASK_REQUEST_COPY.assigneesLoadFailed}
          </p>
          <Button type="button" size="sm" onClick={candidates.retry}>
            {TASK_REQUEST_COPY.retry}
          </Button>
        </div>
      )}
      {mode === 'actor' && candidates.kind === 'ready' && (
        <Select
          value={actorUnavailable ? '' : value || NO_SELECTION}
          disabled={save.isPending}
          onValueChange={(next) => changeDraft(next === NO_SELECTION ? '' : next)}
        >
          <SelectTrigger aria-label={RESPONSIBILITY_COPY.actor}>
            <SelectValue
              placeholder={
                <>
                  {identity.actorName(value)} · {RESPONSIBILITY_COPY.ineligible}
                </>
              }
            />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NO_SELECTION}>{RESPONSIBILITY_COPY.selectActor}</SelectItem>
            {candidates.actors.map((actor) => (
              <SelectItem key={actor.id} value={actor.id}>
                {personFallbackLabel({
                  id: actor.id,
                  displayName: actor.display_name,
                  email: actor.email,
                })}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      {mode === 'team' && candidateTeamIds.length === 0 && (
        <span className="text-xs text-text-muted">{RESPONSIBILITY_COPY.noTeams}</span>
      )}
      {mode === 'team' && candidateTeamIds.length > 0 && (
        <Select
          value={value || NO_SELECTION}
          disabled={save.isPending}
          onValueChange={(next) => changeDraft(next === NO_SELECTION ? '' : next)}
        >
          <SelectTrigger aria-label={RESPONSIBILITY_COPY.selectTeam}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NO_SELECTION}>{RESPONSIBILITY_COPY.selectTeam}</SelectItem>
            {candidateTeamIds.map((id) => (
              <SelectItem key={id} value={id}>
                {identity.teamName(id) ?? `팀 ${shortId(id)}`}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      {save.isError && (
        <span role="alert" className="text-xs text-accent-danger">
          {isIneligibleTaskResponsibilityActor(save.error)
            ? RESPONSIBILITY_COPY.ineligibleForSystem
            : mapUnknownError(save.error).message}
        </span>
      )}
      <div className="flex gap-2">
        <Button
          type="submit"
          size="sm"
          loading={save.isPending}
          disabled={save.isPending || !canSubmit}
        >
          {RESPONSIBILITY_COPY.save}
        </Button>
        <Button type="button" variant="ghost" size="sm" disabled={save.isPending} onClick={cancel}>
          취소
        </Button>
      </div>
    </form>
  );
}

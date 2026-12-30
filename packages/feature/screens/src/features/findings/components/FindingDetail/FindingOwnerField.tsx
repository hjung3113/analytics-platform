import { useCheckQuery } from '../../../../lib/query/use-read';
import { isFocusUnclaimed, personFallbackLabel } from '@ap/ui';
import { apiPath } from '../../../../lib/api/path';
import { resolveActors } from '../../../../lib/api/actors';
import { apiRequest, captureApiSession } from '../../../../lib/api/client';
import { mapUnknownError } from '../../../../lib/api/errorMapper';
import { ApiError } from '../../../../lib/api/types';
import { useIdempotencyKey } from '../../../../lib/api/useIdempotencyKey';
import { FINDING_RESPONSIBILITY_COPY as COPY } from '../../../../lib/copy/finding-responsibility';
import { FINDING_SAVE_COPY } from '../../../../lib/copy/finding-saves';
import { GLOSSARY } from '../../../../lib/copy/glossary';
import { readErrorMessage } from '../../../../lib/copy/rate-limit';
import { permissionCheckQueryOptions } from '../../../../lib/cross-system/usePermissionCheckBridge';
import { shortId } from '../../../../lib/identity';
import { useHostSeam } from '../../../../lib/host/host-seam';
import { invalidateNavCounts } from '../../../../lib/query/navCounts';
import { useFindingReadBusy } from '../../hooks/useFindingReadBusy';
import {
  type FindingDto,
  findingOwnerCandidatesSchema,
  patchFindingResponseSchema,
} from '@ap/feature-shared';
import {
  Button,
  Callout,
  FieldList,
  FieldRow,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@ap/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import * as React from 'react';

// The server stays authoritative: a candidate the picker offered but the
// workspace cannot assign surfaces as validation.failed with an owner field
// coded ineligible_actor (apps/platform-api findings/responsibility.ts).
function hasFieldCode(field: unknown): field is { code: unknown } {
  return typeof field === 'object' && field !== null && 'code' in field;
}

function isIneligibleOwnerError(error: unknown): boolean {
  if (!(error instanceof ApiError) || error.envelope.code !== 'validation.failed') return false;
  const fields = error.envelope.detail?.fields;
  if (!Array.isArray(fields)) return false;
  return fields.some((field) => hasFieldCode(field) && field.code === 'ineligible_actor');
}

export function FindingOwnerField({
  finding,
  canManage,
  canSave = canManage,
  actorsById,
  actorsError,
  actorsPending = false,
}: {
  finding: FindingDto;
  canManage: boolean;
  canSave?: boolean;
  actorsById: Map<string, string>;
  actorsError?: unknown;
  actorsPending?: boolean;
}) {
  const [editing, setEditing] = React.useState(false);
  const [value, setValue] = React.useState('none');
  const [listOpen, setListOpen] = React.useState(false);
  const [deniedAtUpdate, setDeniedAtUpdate] = React.useState<number | null>(null);
  const [savedOwner, setSavedOwner] = React.useState<{ id: string; displayName: string } | null>(null);
  const editButtonRef = React.useRef<HTMLButtonElement>(null);
  const selectTriggerRef = React.useRef<HTMLButtonElement>(null);
  // Focus handoff: the editor's Select takes focus on open; 저장/취소/Escape
  // return it to the 담당자 변경 trigger after the editor unmounts.
  const restoreFocusRef = React.useRef(false);
  React.useEffect(() => {
    if (editing) {
      selectTriggerRef.current?.focus();
    } else if (restoreFocusRef.current) {
      restoreFocusRef.current = false;
      editButtonRef.current?.focus();
    }
  }, [editing]);
  const { key, markConsumed } = useIdempotencyKey();
  const client = useQueryClient();
  const manageOptions = permissionCheckQueryOptions({
    capability: 'finding.manage', managedSystemId: finding.primary_managed_system_id,
  });
  const managePermission = useQuery({
    ...manageOptions,
    enabled: deniedAtUpdate !== null,
    refetchOnWindowFocus: 'always',
  });
  // Only a successful point check after the PATCH denial can lift it.
  const manageUpdate = client.getQueryState(manageOptions.queryKey)?.dataUpdateCount ?? 0;
  const writeDenied = deniedAtUpdate !== null;
  if (writeDenied && manageUpdate > deniedAtUpdate && managePermission.isSuccess &&
      managePermission.fetchStatus === 'idle' && managePermission.data.decision.allow) {
    setDeniedAtUpdate(null);
  }
  const candidatesKey = ['finding-owner-candidates', finding.workspace_id, finding.id];
  // The FeatureBridge clears its QueryClient when the session changes.
  const candidates = useCheckQuery({
    queryKey: candidatesKey,
    queryFn: async ({ signal }) => {
      const response = await apiRequest(
        'GET',
        apiPath`/findings/${finding.id}/owner-candidates`,
        findingOwnerCandidatesSchema,
        { signal },
      );
      return response.data;
    },
    enabled: editing && canManage && !writeDenied,
    staleTime: 0,
    retry: false,
  });
  const candidatesLoading = candidates.fetchStatus !== 'idle' || candidates.isPending;
  const eligibleOwners = canManage && !writeDenied && !candidatesLoading
    ? candidates.confirmed?.actors ?? []
    : [];
  const keptSelection = canManage && !writeDenied
    ? candidates.shown?.actors.find(({ id }) => value === `actor:${id}`)
    : undefined;
  const keptSelectionLabel = keptSelection
    ? actorsById.get(keptSelection.id) || personFallbackLabel({ id: keptSelection.id, displayName: keptSelection.display_name })
    : undefined;
  const actorSelectionUnavailable =
    value.startsWith('actor:') &&
    (candidates.confirmed === undefined || candidatesLoading || !eligibleOwners.some(({ id }) => value === `actor:${id}`));
  const teamId = finding.owner_team_id;
  const selectionUnavailable = actorSelectionUnavailable ||
    (value.startsWith('team:') && value !== `team:${teamId}`);
  const recordReading = useFindingReadBusy(finding.id);
  const { notifySuccess } = useHostSeam();
  const team = useQuery({
    queryKey: ['actors-resolve', [], teamId ? [teamId] : []],
    enabled: !!teamId,
    queryFn: ({ signal }) => resolveActors({ teamIds: teamId ? [teamId] : [] }, signal),
    retry: false,
  });
  const teamLabel = team.data?.teams?.[0]?.name ?? `${COPY.team} · ${shortId(teamId ?? '')}`;
  const ownerName = finding.owner_actor_id
    ? personFallbackLabel({
        id: finding.owner_actor_id,
        displayName: actorsById.get(finding.owner_actor_id),
        unavailableText: '',
      }) || (savedOwner?.id === finding.owner_actor_id
        ? personFallbackLabel({
            id: savedOwner.id, displayName: savedOwner.displayName, unavailableText: '',
          })
        : '')
    : '';
  const label = finding.owner_actor_id
    ? ownerName || readErrorMessage(actorsError, personFallbackLabel({ pending: actorsPending }))
    : teamId
      ? teamLabel
      : GLOSSARY.unassigned;
  const isSessionCurrent = captureApiSession();
  const mutation = useMutation({
    mutationFn: async ({ owner }: {
      owner: Pick<FindingDto, 'owner_actor_id' | 'owner_team_id'>;
      displayName: string | undefined;
    }) =>
      (
        await apiRequest('PATCH', apiPath`/findings/${finding.id}`, patchFindingResponseSchema, {
          idempotencyKey: key,
          body: owner,
          isSessionCurrent,
        })
      ).data,
    onSuccess: () => {
      if (!isSessionCurrent()) return;
      markConsumed();
      notifySuccess(FINDING_SAVE_COPY.owner);
      invalidateNavCounts(client);
      void client.invalidateQueries({ queryKey: ['finding', finding.id] });
      void client.invalidateQueries({ queryKey: ['findings'] });
      void client.invalidateQueries({ queryKey: ['home'] });
    },
    onError: (error) => {
      if (isSessionCurrent() && isIneligibleOwnerError(error)) {
        void candidates.refetch();
      }
    },
    retry: false,
  });

  // Run as a per-save callback so only the initiating editor's subscribed observer handles the denial.
  function recoverDeniedSave(error: unknown): void {
    if (!isSessionCurrent() || !(error instanceof ApiError) || error.status !== 403) return;
    setDeniedAtUpdate(client.getQueryState(manageOptions.queryKey)?.dataUpdateCount ?? 0);
    void client.cancelQueries({ queryKey: candidatesKey, exact: true });
    // Query cancels synchronously. Start the fresh check before this callback returns.
    void client.cancelQueries({ queryKey: manageOptions.queryKey, exact: true });
    void managePermission.refetch();
  }

  function cancelEditing(): void {
    if (mutation.isPending) return;
    restoreFocusRef.current = true;
    setEditing(false);
  }
  const busy = mutation.isPending || recordReading;
  const saveDisabled = !canSave || busy || writeDenied || selectionUnavailable;
  return (
    <div data-testid="finding-owner-field">
      <FieldList>
        <FieldRow label={GLOSSARY.owner} inset="none">
          <span className="inline-flex items-center gap-2">
            <span>{label}</span>
            {canSave && !writeDenied && !editing && (
              <Button
                ref={editButtonRef}
                variant="secondary"
                size="sm"
                aria-busy={busy}
                aria-disabled={busy}
                onClick={() => {
                  if (busy) return;
                  mutation.reset();
                  restoreFocusRef.current = false;
                  setValue(
                    finding.owner_actor_id
                      ? `actor:${finding.owner_actor_id}`
                      : teamId
                        ? `team:${teamId}`
                        : 'none',
                  );
                  setEditing(true);
                }}
              >
                {COPY.edit}
              </Button>
            )}
          </span>
        </FieldRow>
      </FieldList>
      {editing && (
        // eslint-disable-next-line jsx-a11y/no-static-element-interactions -- Escape bubbles from the focusable owner Select and buttons inside; the wrapper has no role because it is not itself interactive
        <div
          className="flex flex-col gap-2"
          onKeyDown={(event) => {
            // Escape cancels only with the Select listbox closed; while it is
            // open, Escape belongs to Radix (close the listbox) — the portal
            // keeps option-level Escape keydowns out of this handler anyway.
            if (event.key === 'Escape' && !listOpen) {
              event.stopPropagation();
              cancelEditing();
            }
          }}
        >
          <Select
            value={value}
            onValueChange={setValue}
            onOpenChange={setListOpen}
            disabled={mutation.isPending || writeDenied}
          >
            <SelectTrigger ref={selectTriggerRef} aria-label={GLOSSARY.owner}>
              <SelectValue
                placeholder={value === `actor:${finding.owner_actor_id}` ? label : COPY.selectOwner}
              >{keptSelectionLabel}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="none">{GLOSSARY.unassigned}</SelectItem>
              {eligibleOwners.map(({ id, display_name }) => (
                <SelectItem key={id} value={`actor:${id}`}>
                  {actorsById.get(id) || personFallbackLabel({ id, displayName: display_name })}
                </SelectItem>
              ))}
              {teamId && <SelectItem value={`team:${teamId}`}>{teamLabel}</SelectItem>}
            </SelectContent>
          </Select>
          {!canManage || writeDenied ? null : candidatesLoading ? (
            <output className="text-xs text-text-muted">{COPY.candidatesLoading}</output>
          ) : (candidates.failed || candidates.rereadFailed) ? (
            <div className="flex items-center gap-2">
              <p role="alert" className="text-xs text-accent-danger">
                {readErrorMessage(candidates.error, COPY.candidatesLoadFailed)}
              </p>
              <Button type="button" size="sm" onClick={() => { void candidates.refetch(); }}>
                {COPY.retry}
              </Button>
            </div>
          ) : eligibleOwners.length === 0 ? (
            <output className="text-xs text-text-muted">{COPY.candidatesEmpty}</output>
          ) : null}
          {mutation.isError && (
            <div role="alert">
              <Callout tone="red">
                {isIneligibleOwnerError(mutation.error)
                  ? COPY.ineligibleOwner
                  : mapUnknownError(mutation.error).message || COPY.failed}
              </Callout>
            </div>
          )}
          <div className="flex gap-2">
            <Button
              size="sm"
              aria-busy={busy}
              disabled={saveDisabled}
              onClick={(event) => {
                if (saveDisabled) return;
                const saveButton = event.currentTarget;
                const actorId = value.startsWith('actor:') ? value.slice(6) : null;
                mutation.mutate({
                  owner: {
                    owner_actor_id: actorId,
                    owner_team_id: value.startsWith('team:') ? value.slice(5) : null,
                  },
                  displayName: eligibleOwners.find(({ id }) => id === actorId)?.display_name,
                }, {
                  onSuccess: (_, { owner, displayName }) => {
                    if (!isSessionCurrent()) return;
                    setSavedOwner(owner.owner_actor_id && displayName
                      ? { id: owner.owner_actor_id, displayName }
                      : null);
                    restoreFocusRef.current = isFocusUnclaimed() ||
                      document.activeElement === saveButton ||
                      document.activeElement === selectTriggerRef.current;
                    setEditing(false);
                  },
                  onError: recoverDeniedSave,
                });
              }}
            >
              {COPY.save}
            </Button>
            <Button variant="ghost" size="sm" disabled={mutation.isPending} onClick={cancelEditing}>
              {COPY.cancel}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

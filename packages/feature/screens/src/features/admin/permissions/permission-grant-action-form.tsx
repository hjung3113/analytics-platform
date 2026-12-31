import { useId, useLayoutEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';

import { canAcceptAdminWrite } from '../../../lib/api/admin-read-denial';
import { useMeBridge } from '../../../lib/api/me';
import { useIdempotencyKey } from '../../../lib/api/useIdempotencyKey';
import { PERMISSION_GRANTS_COPY } from '../../../lib/copy/permission-grants';
import { useHostSeam } from '../../../lib/host/host-seam';
import { Button, DecisionImpactConfirmDialog, PanelSectionTitle, Textarea, useFormSurface, type FormExitRef } from '@ap/ui';

import { useConfirmedQueryValue } from '../../../lib/query/useConfirmedQueryValue';
import {
  useWorkspaceSettings,
  type PermissionSelfApproval,
  type WorkspaceSettings,
} from '../settings/use-workspace-settings.js';
import {
  judgeSelfTargetedPermissionAction,
  useConfirmedSessionActor,
  WORKSPACE_SETTINGS_QUERY_KEY,
} from './self-targeted-permission-policy.js';
import { useRevokePermission } from './useRevokePermission.js';

export function PermissionGrantActionForm({
  kind,
  id,
  actorId,
  canDecide = true,
  impactText,
  onGrantRevoked,
  onSuccess,
  exitRef,
}: {
  kind: 'grants' | 'denies';
  id: string;
  actorId: string;
  canDecide?: boolean;
  impactText: string;
  onGrantRevoked: (id: string) => void;
  onSuccess: () => void;
  exitRef?: FormExitRef;
}) {
  const client = useQueryClient();
  const { lang = 'ko' } = useHostSeam();
  const copy = PERMISSION_GRANTS_COPY[lang];
  const [reason, setReason] = useState('');
  const reasonId = useId();
  const selfDenyReasonId = useId();
  const { key: idempotencyKey, markConsumed } = useIdempotencyKey();
  const mutation = useRevokePermission(onGrantRevoked);
  const me = useMeBridge();
  const { signedInActorId, identityPending } = useConfirmedSessionActor(me);
  const workspaceSettings = useWorkspaceSettings();
  const confirmedSelfApproval = useConfirmedQueryValue<WorkspaceSettings, PermissionSelfApproval>(
    WORKSPACE_SETTINGS_QUERY_KEY,
    (settings) => settings.permission_self_approval,
  );
  const submitLabel =
    kind === 'grants' ? copy.revokeGrant : copy.liftDeny;
  const selfDenyDecision =
    kind === 'denies'
      ? judgeSelfTargetedPermissionAction(
          {
            kind: 'compare',
            targetActorId: actorId,
            signedInActorId,
            identityPending,
          },
          { currentPolicy: confirmedSelfApproval },
        )
      : { verdict: 'allowed' as const, isSelf: false };
  const selfDenyBlockedReason =
    selfDenyDecision.verdict === 'blocked'
      ? copy.selfDenyLiftForbidden
      : selfDenyDecision.verdict === 'unknown'
        ? selfDenyDecision.cause === 'identity_pending'
          ? copy.selfDenyLiftIdentityPending
          : selfDenyDecision.cause === 'identity_failed'
            ? copy.selfDenyLiftIdentityUnavailable
            : selfDenyDecision.cause === 'policy_pending'
              ? copy.selfDenyLiftPolicyPending
              : copy.selfDenyLiftPolicyUnavailable
        : undefined;
  const selfDenyRetryTarget =
    selfDenyDecision.verdict === 'unknown' ? selfDenyDecision.retry : null;
  // Why the action is disabled, named once under the button (#2574 variant b); the policy block first, as it outlasts any typing.
  const blockers: readonly [boolean, string][] = [
    [!canDecide, copy.confirmList],
    [selfDenyBlockedReason !== undefined, selfDenyBlockedReason ?? ''],
    [reason.trim().length === 0, copy.reasonRequired],
  ];
  const blockedReason = blockers.find(([blocking]) => blocking)?.[1];
  const showSelfDenyRetry =
    selfDenyRetryTarget !== null && selfDenyBlockedReason !== undefined;
  const selfDenyDescribedByButton =
    showSelfDenyRetry && blockedReason === selfDenyBlockedReason;
  const canSubmit = blockedReason === undefined && !mutation.isPending;
  const surface = useFormSurface({
    values: { reason },
    dirty: reason.trim().length > 0 && !mutation.isSuccess,
    active: true,
    modal: true,
    leaves: 'address',
    onSubmit: () => {},
    onRouteDiscard: () => setReason(''),
  });
  const requestExitRef = useRef(surface.requestExit);
  useLayoutEffect(() => {
    requestExitRef.current = surface.requestExit;
  });
  useLayoutEffect(() => {
    if (!exitRef) return;
    exitRef.current = (proceed) => requestExitRef.current(proceed);
    return () => { exitRef.current = null; };
  }, [exitRef]);

  function submit() {
    if (!canSubmit) return;
    mutation.mutate(
      { kind, id, reason: reason.trim(), idempotencyKey },
      {
        onSuccess: (_result, _args, boundary) => {
          if (!canAcceptAdminWrite(client, boundary)) return;
          surface.markSaved();
          markConsumed();
          onSuccess();
        },
      },
    );
  }

  const submitButton = (
    <Button
      type="button"
      disabled={!canSubmit}
      disabledReason={selfDenyDescribedByButton ? undefined : blockedReason}
      aria-describedby={selfDenyDescribedByButton ? selfDenyReasonId : undefined}
      loading={mutation.isPending}
      onClick={kind === 'denies' ? submit : undefined}
      data-testid="permission-grants-submit"
    >
      {submitLabel}
    </Button>
  );

  return (
    <section className="flex flex-col gap-3 border-t border-border-subtle pt-5">
      <PanelSectionTitle>{copy.actionTitle}</PanelSectionTitle>
      <label className="flex flex-col gap-2 text-sm text-text-secondary" htmlFor={reasonId}>
        {copy.reasonLabel}
        <Textarea
          id={reasonId}
          value={reason}
          maxLength={2000}
          placeholder={copy.reasonPlaceholder}
          onChange={(event) => setReason(event.target.value)}
        />
      </label>
      {kind === 'grants' ? (
        <DecisionImpactConfirmDialog
          kind="irreversible"
          trigger={submitButton}
          impactText={impactText}
          onConfirm={submit}
          title={copy.revokeConfirmTitle}
          confirmLabel={copy.revokeConfirm}
          cancelLabel={copy.cancel}
        />
      ) : (
        <div className="flex flex-col items-start gap-1">
          {submitButton}
          {showSelfDenyRetry ? (
            <div role="alert" className="flex flex-wrap items-center gap-2 text-xs text-text-danger-label">
              <span id={selfDenyReasonId} className="break-keep break-words">
                {selfDenyBlockedReason}
              </span>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => {
                  if (selfDenyRetryTarget === 'identity') {
                    void me.refetch();
                    if (workspaceSettings.isError) void workspaceSettings.refetch();
                  } else {
                    void workspaceSettings.refetch();
                  }
                }}
              >
                {copy.retry}
              </Button>
            </div>
          ) : null}
        </div>
      )}
      {surface.confirmation}
    </section>
  );
}

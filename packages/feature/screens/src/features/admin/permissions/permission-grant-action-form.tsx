import { useId, useLayoutEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';

import { canAcceptAdminWrite } from '../../../lib/api/admin-read-denial';
import { useMeBridge } from '../../../lib/api/me';
import { useIdempotencyKey } from '../../../lib/api/useIdempotencyKey';
import { PERMISSION_GRANTS_COPY } from '../../../lib/copy/permission-grants';
import { useHostSeam } from '../../../lib/host/host-seam';
import { Button, DecisionImpactConfirmDialog, PanelSectionTitle, Textarea, useFormSurface, type FormExitRef } from '@ap/ui';

import { useWorkspaceSettings } from '../settings/use-workspace-settings.js';
import { useRevokePermission } from './useRevokePermission.js';

export function PermissionGrantActionForm({
  kind,
  id,
  actorId,
  impactText,
  onGrantRevoked,
  onSuccess,
  exitRef,
}: {
  kind: 'grants' | 'denies';
  id: string;
  actorId: string;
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
  const { key: idempotencyKey, markConsumed } = useIdempotencyKey();
  const mutation = useRevokePermission(onGrantRevoked);
  const me = useMeBridge();
  const workspaceSettings = useWorkspaceSettings();
  const submitLabel =
    kind === 'grants' ? copy.revokeGrant : copy.liftDeny;
  const isSelfDeny = kind === 'denies' && actorId === me.data?.actor.id;
  const selfApprovalPolicy = workspaceSettings.data?.permission_self_approval;
  const selfDenyLiftBlocked = isSelfDeny && selfApprovalPolicy === 'forbidden';
  const selfDenyLiftPolicyPending =
    isSelfDeny &&
    selfApprovalPolicy === undefined &&
    (workspaceSettings.isPending || workspaceSettings.isFetching);
  const selfDenyLiftPolicyUnavailable =
    isSelfDeny &&
    selfApprovalPolicy !== 'allowed' &&
    !selfDenyLiftBlocked &&
    !selfDenyLiftPolicyPending;
  // Why the action is disabled, named once under the button (#2574 variant b); the policy block first, as it outlasts any typing.
  const blockers: readonly [boolean, string][] = [
    [selfDenyLiftBlocked, copy.selfDenyLiftForbidden],
    [selfDenyLiftPolicyPending, copy.selfDenyLiftPolicyPending],
    [selfDenyLiftPolicyUnavailable, copy.selfDenyLiftPolicyUnavailable],
    [reason.trim().length === 0, copy.reasonRequired],
  ];
  const blockedReason = blockers.find(([blocking]) => blocking)?.[1];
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
      disabledReason={blockedReason}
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
      ) : submitButton}
      {surface.confirmation}
    </section>
  );
}

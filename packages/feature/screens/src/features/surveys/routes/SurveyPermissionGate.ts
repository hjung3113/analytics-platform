import { useQuery } from '@tanstack/react-query';

import { useMeBridge } from '../../../lib/api/me';
import { fetchCapabilityScopeViaClient } from '../../../lib/api/permission-reads';
import { usePermissionCheckBridge } from '../../../lib/cross-system/usePermissionCheckBridge';

/** Capability decisions are authoritative; /me is only a fail-closed readiness gate. */
export function useSurveyManageGate(managedSystemId?: string) {
  const gate = useSurveyCapabilityGate('survey.manage', managedSystemId);
  return {
    canManage: gate.approved,
    permissionState: gate.permissionState,
    gateState: gate.gateState,
  };
}

/**
 * Creation entry follows the survey.manage capability SCOPE (FO ADR-0033): Admin
 * (`all`) or a scoped grant with at least one Managed System. Shares the
 * dialog's `['permission-scope', 'survey.manage']` key so all entry points
 * share one query. Participation requires the scope to be settled.
 */
export function useSurveyManageAnySystemGate() {
  const scope = useQuery({
    queryKey: ['permission-scope', 'survey.manage'],
    queryFn: ({ signal }) => fetchCapabilityScopeViaClient('survey.manage', { signal }),
    retry: false,
  });
  const scopedIds =
    scope.data?.scope.kind === 'scoped' ? scope.data.scope.managed_system_ids : undefined;
  const canManage = scope.data?.scope.kind === 'all' || (scopedIds?.length ?? 0) > 0;
  return {
    canManage,
    canManageFromSettledScope: canManage && scope.status === 'success' && scope.fetchStatus === 'idle',
  };
}

/** Survey Result content stays fail-closed until /me and survey.read agree. */
export function useSurveyReadGate(managedSystemId?: string) {
  const gate = useSurveyCapabilityGate('survey.read', managedSystemId);
  return { canRead: gate.approved, gateState: gate.gateState, actorId: gate.actorId };
}

function useSurveyCapabilityGate(
  capability: 'survey.manage' | 'survey.read',
  managedSystemId?: string,
) {
  const me = useMeBridge();
  const permission = usePermissionCheckBridge({
    capability,
    ...(managedSystemId ? { managedSystemId } : {}),
  });
  const loading = me.isLoading || me.isPending || permission.isPending;
  const approved =
    !loading && !me.isError && !permission.isError && permission.data?.state === 'approved';
  return {
    approved,
    actorId: me.data?.actor.id,
    permissionState: permission.data?.state,
    gateState: loading
      ? ('loading' as const)
      : me.isError || permission.isError
        ? ('error' as const)
        : approved
          ? undefined
          : ('absent' as const),
  };
}

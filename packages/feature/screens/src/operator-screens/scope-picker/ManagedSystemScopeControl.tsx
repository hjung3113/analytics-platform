// Bridge-safe container for the `목록 범위` picker: the same reads, query keys and stale times as the standalone
// `AppFrame`, but through `useMeBridge`, `fetchManagedSystems` and `fetchCapabilityScopeViaClient` (all on `client.ts`),
// so the platform sidebar's Scope place shares the feature cache and the `/api/features` base path. Value only through props.

import { Button, isFocusUnclaimed } from '@ap/ui';
import { hasReadSucceeded, useCheckQuery, useContentQuery } from '../../lib/query/use-read';
import { useLayoutEffect, useRef, useState } from 'react';

import { useMeBridge } from '../../lib/api/me';
import { fetchCapabilityScopeViaClient } from '../../lib/api/permission-reads';
import { fetchManagedSystems } from '../../lib/api/registry-reads';
import { managedSystemLabels } from '../../lib/format/managed-system-label';
import { readErrorMessage } from '../../lib/copy/rate-limit';
import { SCOPE_SELECTOR_COPY } from '../../lib/copy/managed-system-scope';
import { managedSystemsCatalogBridgeQuery } from '../../lib/cross-system/managedSystemCatalog';

import { ManagedSystemScopePicker } from './ManagedSystemScopePicker';

export interface ManagedSystemScopeControlProps {
  value?: string;
  onChange: (managedSystemId: string | undefined) => void;
  disabled?: boolean;
  /**
   * The capability whose granted scope marks each system in or out of range («범위 밖»). The menu declares it for its list
   * (전체 Finding and 근거 read `finding.read`); absent keeps the VOC read scope (`voc.read`).
   */
  capability?: string;
}

export function ManagedSystemScopeControl({
  value,
  onChange,
  disabled,
  capability = 'voc.read',
}: ManagedSystemScopeControlProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const retryOwnsFocus = useRef(false);
  const [retryRequested, setRetryRequested] = useState(false);
  const me = useMeBridge();
  const actor = me.data?.actor;
  const actorId = typeof actor?.id === 'string' ? actor.id : undefined;
  const roleLevel = actor?.role_level;
  const isAdmin = typeof roleLevel === 'string' && roleLevel.toLowerCase() === 'admin';
  const lookupId = value?.toLowerCase();
  const systemsQuery = useContentQuery({
    queryKey: ['managed-systems', 'scope-selector'] as const,
    queryFn: ({ signal }) => fetchManagedSystems({ signal }),
    staleTime: 5 * 60_000,
    retry: false,
  });
  const catalogQuery = useContentQuery({
    ...managedSystemsCatalogBridgeQuery(),
    enabled: !disabled && lookupId !== undefined && systemsQuery.isSuccess &&
      !systemsQuery.data.items.some(system => system.id === lookupId),
  });
  const archivedSystemName = catalogQuery.data?.items.find(
    system => system.id === lookupId && typeof system.archived_at === 'string',
  )?.name;
  const grantsQuery = useCheckQuery({
    queryKey: ['managed-system-scope', actorId, capability] as const,
    enabled: actorId !== undefined,
    queryFn: ({ signal }) => fetchCapabilityScopeViaClient(capability, { signal }),
    staleTime: 60_000,
    retry: false,
  });
  const systemsSucceeded = hasReadSucceeded(systemsQuery);
  useLayoutEffect(() => {
    if (!systemsSucceeded || !retryOwnsFocus.current) return;
    retryOwnsFocus.current = false;
    if (isFocusUnclaimed()) {
      rootRef.current?.querySelector<HTMLButtonElement>('button')?.focus();
    }
  }, [systemsSucceeded]);
  const awaitingInitialScope =
    actorId !== undefined &&
    grantsQuery.data === undefined &&
    grantsQuery.fetchStatus === 'fetching';
  // The shared label rule (#2602): the name alone, ` (slug)` only where two systems share a name.
  const labels = managedSystemLabels(systemsQuery.data?.items ?? []);
  const managedSystems = (systemsQuery.data?.items ?? []).map((system) => ({
    id: system.id,
    name: labels.get(system.id) ?? system.name,
    // Keep the initial permission fetch from briefly marking every system out of scope.
    granted:
      awaitingInitialScope ||
      grantsQuery.data?.scope.kind === 'all' ||
      (grantsQuery.data?.scope.kind === 'scoped' &&
        grantsQuery.data.scope.managed_system_ids.includes(system.id)),
  }));
  if (systemsQuery.isPending && !retryRequested) {
    // The loading and failure states sit in the picker's own frame (border and inner padding), so the sidebar row keeps its shape.
    return <div className="border-b border-border-subtle p-2"><p role="status" className="px-1 text-xs text-text-muted break-keep">{SCOPE_SELECTOR_COPY.loading}</p></div>;
  }
  if (systemsQuery.isError || (retryRequested && systemsQuery.isPending)) {
    return (
      <div ref={rootRef} role={systemsQuery.isFetching ? 'status' : 'alert'} className="flex flex-col items-start gap-2 border-b border-border-subtle p-2 text-xs text-text-muted">
        <p className="px-1 break-keep">{systemsQuery.isFetching ? SCOPE_SELECTOR_COPY.loading : readErrorMessage(systemsQuery.error, SCOPE_SELECTOR_COPY.loadError)}</p>
        <Button
          variant="secondary"
          size="sm"
          aria-disabled={systemsQuery.isFetching}
          // eslint-disable-next-line shadcn/no-restyle -- keeps the variant's own resting fill while busy: the button must stay a pointer target so a second press keeps focus (#4819)
          className="aria-disabled:opacity-50 aria-disabled:hover:bg-surface-raised aria-disabled:on-canvas-band:hover:bg-transparent"
          onBlur={() => { retryOwnsFocus.current = false; }}
          onClick={(event) => {
            if (systemsQuery.isFetching) return;
            retryOwnsFocus.current = document.activeElement === event.currentTarget;
            setRetryRequested(true);
            void systemsQuery.refetch();
          }}
        >
          {SCOPE_SELECTOR_COPY.retry}
        </Button>
      </div>
    );
  }
  return (
    <div ref={rootRef}>
      <ManagedSystemScopePicker
        managedSystems={managedSystems}
        {...(archivedSystemName !== undefined ? { archivedSystemName } : {})}
        {...(lookupId !== undefined ? { value: lookupId } : {})}
        onChange={onChange}
        {...(disabled !== undefined ? { disabled } : {})}
        isAdmin={isAdmin}
        workspaceWideScope={
          isAdmin && (grantsQuery.data?.scope.kind === 'all' || awaitingInitialScope)
        }
        label={SCOPE_SELECTOR_COPY.listScopeLabel}
      />
    </div>
  );
}

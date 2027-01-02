import { useMeBridge } from '../../../lib/api/me';
import { fetchCapabilityScopeViaClient } from '../../../lib/api/permission-reads';
import { fetchManagedSystems } from '../../../lib/api/registry-reads';
import { analyticsAreasCatalogQuery } from '../../../lib/cross-system/analyticsAreasCatalog';
import { asListRead } from '../../../lib/query/list-view';
import { useCheckQuery } from '../../../lib/query/use-read';

/** The choices of the Analytics Area filter beside a VOC list. The list tells a failure of `reads` with its own. */
export function useVocAreaChoices(managedSystemId: string | undefined, enabled = true) {
  const me = useMeBridge();
  const actorId = typeof me.data?.actor?.id === 'string' ? me.data.actor.id : undefined;
  // `all` and an absent Managed System both query without a System scope.
  const scope = managedSystemId !== undefined && managedSystemId !== 'all' ? managedSystemId : undefined;
  const capabilityScope = useCheckQuery({
    queryKey: ['managed-system-scope', actorId, 'voc.read'] as const,
    enabled: enabled && actorId !== undefined,
    queryFn: ({ signal }) => fetchCapabilityScopeViaClient('voc.read', { signal }),
    staleTime: 60_000,
    retry: false,
  });
  // Reuse the global Managed System switcher's visible registry query.
  const systems = useCheckQuery({
    queryKey: ['managed-systems', 'scope-selector'] as const,
    enabled,
    queryFn: ({ signal }) => fetchManagedSystems({ signal }),
    staleTime: 5 * 60_000,
    retry: false,
  });
  const areas = useCheckQuery({ ...analyticsAreasCatalogQuery(scope), enabled, retry: false });

  const systemNames = new Map((systems.shown?.items ?? []).map((item) => [item.id, item.name]));
  // A background refetch keeps the last known scope; only no data yet (pending/failed) hides areas.
  const readable = capabilityScope.shown?.scope;
  const offered = (areas.shown?.items ?? []).filter(
    (item) =>
      readable !== undefined &&
      systemNames.has(item.managed_system_id) &&
      (readable.kind === 'all' || readable.managed_system_ids.includes(item.managed_system_id)) &&
      (scope === undefined || item.managed_system_id === scope),
  );
  return { offered, systemNames, reads: enabled ? [capabilityScope, systems, areas].map(asListRead) : [] };
}

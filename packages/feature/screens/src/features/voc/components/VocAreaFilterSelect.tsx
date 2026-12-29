import { useMeBridge } from '../../../lib/api/me';
import { fetchCapabilityScopeViaClient } from '../../../lib/api/permission-reads';
import { fetchManagedSystems } from '../../../lib/api/registry-reads';
import { AREA_REPORT_COPY as AREA_COPY } from '../../../lib/copy/area-report';
import { analyticsAreasCatalogQuery } from '../../../lib/cross-system/analyticsAreasCatalog';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@ap/ui';
import { useCheckQuery, useContentQuery } from '../../../lib/query/use-read';

const ALL = 'all';

/**
 * Single-select Analytics Area filter shared by the Inbox and Triage toolbars
 * (mirrors the Coverage Area select). `value` is the URL `filter.analytics_area`:
 * absent = all areas, `unset` = VOCs without an area, otherwise an area id.
 */
export function VocAreaFilterSelect({
  value,
  managedSystemId,
  onChange,
}: {
  value: string | undefined;
  managedSystemId: string | undefined;
  /** `undefined` clears the filter. */
  onChange: (next: string | undefined) => void;
}) {
  const me = useMeBridge();
  const actorId = typeof me.data?.actor?.id === 'string' ? me.data.actor.id : undefined;
  // `all` and an absent Managed System both query without a System scope.
  const scope =
    managedSystemId !== undefined && managedSystemId !== ALL ? managedSystemId : undefined;
  const capabilityScope = useCheckQuery({
    queryKey: ['managed-system-scope', actorId, 'voc.read'] as const,
    enabled: actorId !== undefined,
    queryFn: ({ signal }) => fetchCapabilityScopeViaClient('voc.read', { signal }),
    staleTime: 60_000,
    retry: false,
  });
  // Reuse the global Managed System switcher's visible registry query.
  const systems = useContentQuery({
    queryKey: ['managed-systems', 'scope-selector'] as const,
    queryFn: ({ signal }) => fetchManagedSystems({ signal }),
    staleTime: 5 * 60_000,
    retry: false,
  });
  const areas = useContentQuery({ ...analyticsAreasCatalogQuery(scope), retry: false });

  const systemNames = new Map((systems.data?.items ?? []).map((item) => [item.id, item.name]));
  // A background refetch keeps the last known scope; only no data yet (pending/failed) hides areas.
  const scopeData = capabilityScope.data;
  const offeredAreas = (areas.data?.items ?? []).filter(
    (item) =>
      scopeData !== undefined &&
      systemNames.has(item.managed_system_id) &&
      (scopeData.scope.kind === 'all' ||
        scopeData.scope.managed_system_ids.includes(item.managed_system_id)) &&
      (scope === undefined || item.managed_system_id === scope),
  );
  const showSystemName = new Set(offeredAreas.map((item) => item.managed_system_id)).size > 1;

  return (
    <Select
      value={value ?? ALL}
      onValueChange={(next) => {
        onChange(next === ALL ? undefined : next);
      }}
    >
      <SelectTrigger aria-label="분석 영역" density="compact" className="w-48">
        <SelectValue placeholder={AREA_COPY.allAreas} />
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          <SelectItem value={ALL}>{AREA_COPY.allAreas}</SelectItem>
          <SelectItem value="unset">{AREA_COPY.unset}</SelectItem>
          {offeredAreas.map((item) => (
            <SelectItem key={item.id} value={item.id}>
              {item.name}
              {showSystemName ? ` · ${systemNames.get(item.managed_system_id)}` : ''}
              {item.archived_at ? ` · ${AREA_COPY.archived}` : ''}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  );
}

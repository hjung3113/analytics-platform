import { useCallback } from 'react';
import { EntityPicker, type EntityOption } from '@ap/components';
import { defineEndpoint, isUuid, type ColumnFilter, type PageResult, type PageSort } from '@ap/contracts';
import { useMenuFetch } from '@ap/kernel';
import type { ProjectSoftwarePickerProps } from '@ap/feature-screens/operator-screens/log-lifecycle';

type Query = { q: string; page: number; pageSize: number; sorting: PageSort[]; filters: ColumnFilter[] };
type Version = { id: string; modelId: string; name: string; versionLabel: string };
const PAGE_SIZE = 200;
const CATALOG_QUERY_MAX_LENGTH = 200;

// Lookup mirror of the log-knowledge catalog read, as with the vendor and process lookups in lifecycleApi.
const softwareVersions = defineEndpoint<Query, PageResult<Version>>({
  id: 'logKnowledge.softwareVersions', menuId: 'log-knowledge-catalog', permission: 'platform:view',
  requiresScope: false, context: {}, kinds: [], mergeTimeDomain: false,
  paramKeys: { q: true, page: true, pageSize: true, sorting: true, filters: true },
});

export function ProjectSoftwarePicker({ modelId, ...field }: ProjectSoftwarePickerProps) {
  const { fetch } = useMenuFetch(softwareVersions);
  const search = useCallback(async (q: string, signal: AbortSignal): Promise<readonly EntityOption[]> => {
    if (!isUuid(modelId)) throw new Error('Invalid model for software search');
    const options = new Map<string, EntityOption>();
    for (let page = 0; ; page += 1) {
      const response = await fetch({
        q, page, pageSize: PAGE_SIZE, sorting: [{ id: 'versionLabel', desc: false }],
        filters: [{ id: 'modelId', op: 'in', value: [modelId] }],
      }, signal);
      if (response.outcome === 'empty' && page === 0) return [];
      if (response.outcome !== 'ok' || !response.data || !Array.isArray(response.data.rows)
        || !Number.isSafeInteger(response.data.total) || response.data.total < 0) throw new Error('Software search failed');
      const { rows, total } = response.data;
      if (rows.length !== Math.min(PAGE_SIZE, total - options.size)) throw new Error('Incomplete software search result');
      for (const row of rows) {
        if (typeof row?.id !== 'string' || !isUuid(row.id) || typeof row.modelId !== 'string'
          || row.modelId.toLowerCase() !== modelId.toLowerCase() || typeof row.name !== 'string'
          || typeof row.versionLabel !== 'string' || options.has(row.id.toLowerCase())) {
          throw new Error('Invalid software search result');
        }
        const name = row.name.trim();
        const version = row.versionLabel.trim();
        options.set(row.id.toLowerCase(), { id: row.id, label: name || version, detail: name && name !== version ? version : undefined });
      }
      if (options.size === total) return [...options.values()];
    }
  }, [fetch, modelId]);

  return <EntityPicker {...field} search={search} maxSearchLength={CATALOG_QUERY_MAX_LENGTH} />;
}

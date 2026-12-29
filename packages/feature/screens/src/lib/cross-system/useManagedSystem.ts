import { managedSystemMarkColor } from '../../ui/index';
import { useContentQuery } from '../query/use-read';
import { useMemo } from 'react';
import { managedSystemsCatalogQuery } from './useManagedSystemNames';

export interface ResolvedManagedSystem {
  id: string;
  name: string;
  mark: string;
  archived: boolean;
}

export function useManagedSystem(id: string | null | undefined): ResolvedManagedSystem | null {
  const { data } = useContentQuery(managedSystemsCatalogQuery());

  return useMemo(() => {
    if (!id || !data) return null;
    const ms = data.items.find((item) => item.id === id);
    if (!ms) return null;
    return {
      id: ms.id,
      name: ms.name,
      mark: managedSystemMarkColor(ms.slug),
      archived: ms.archived_at !== null,
    };
  }, [id, data]);
}

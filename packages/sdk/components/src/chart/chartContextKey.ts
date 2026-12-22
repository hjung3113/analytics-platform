import { usePlatformOptional } from '@ap/kernel';

/** Changes when the page's Context does: a local chart selection made under another Context is dropped. `drill` adds the menu's drill path, which a shared selection follows too. */
export function useChartContextKey({ drill }: { drill: boolean }): string {
  const platform = usePlatformOptional();
  const drillPath = drill ? platform?.route?.menu.drill?.levels.map(({ key, basisKey }) => [
    platform.pageParam(key), basisKey && platform.pageParam(basisKey),
  ]) : undefined;
  return JSON.stringify([platform?.user?.id, platform?.revision, platform?.global ?? null, drillPath]);
}

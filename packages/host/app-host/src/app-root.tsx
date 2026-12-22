import type { ReactNode } from 'react';
import type { EquipmentAxisDescriptor, QueryHistoryStore } from '@ap/contracts';
import { PlatformProvider, type MenuEntry, type PlatformLocation, type PlatformSlots, type Registry } from '@ap/kernel';
import { AppShell, RouteOutlet } from '@ap/shell';
import { EndpointInvalidationBridge } from './endpoint-invalidation-bridge';
import { shellStart } from './shell-downloads';
import { downloadAhead } from './stale-chunk-notice';
import type { HostAssembly } from './types';

/** `downloadAhead` for link rests: the kernel also starts the shell chunks the linked menu draws, under this key (`link-preload.ts`). Only parts nothing has started, so a needed load's failure still shows. */
const linkDownloadAhead = Object.assign((start: Parameters<typeof downloadAhead>[0]) => downloadAhead(start), {
  [Symbol.for('platform:link-shell-downloads')]: (menu: MenuEntry) => shellStart()?.(menu, true) ?? [],
});

/**
 * The mounted app under `I18nProvider`: `PlatformProvider` built from the injected values, then the invalidation bridge, the caller's
 * `children`, and `<AppShell productName={productName}><RouteOutlet /></AppShell>`. `slots` is a ready object; a caller that rebuilds it re-renders the shell through
 * the provider's context (the Host subscribes to no store of its own).
 */
export function AppRoot({ assembly, registry, queryHistory, location, slots, spaceIdMigrations, equipmentAxes, productName, children }: {
  assembly: HostAssembly;
  registry: Registry;
  queryHistory: QueryHistoryStore;
  location: PlatformLocation | undefined;
  slots: PlatformSlots;
  spaceIdMigrations?: Readonly<Record<string, string>>;
  equipmentAxes: readonly EquipmentAxisDescriptor[];
  productName?: string;
  children?: ReactNode;
}) {
  return (
    <PlatformProvider downloadAhead={linkDownloadAhead} serverPreferences={assembly.serverPreferences} spaceIdMigrations={spaceIdMigrations} queryHistory={queryHistory} savedViews={assembly.savedViews} shareSnapshots={assembly.shareSnapshots} addressMode={assembly.addressMode} addressStates={assembly.addressStates} equipmentAxes={equipmentAxes} adapter={assembly.adapter} registry={registry} location={location} slots={slots}>
      {children}
      {assembly.invalidation && <EndpointInvalidationBridge source={assembly.invalidation} />}
      <AppShell productName={productName}><RouteOutlet /></AppShell>
    </PlatformProvider>
  );
}

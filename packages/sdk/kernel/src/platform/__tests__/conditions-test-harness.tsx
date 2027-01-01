import { useContext, useLayoutEffect } from 'react';
import { render } from '@testing-library/react';
import type { EquipmentAxisDescriptor, PlatformAdapter } from '@ap/contracts';
import { I18nProvider, PlatformProvider, useUnsavedGuard, type PlatformLocation, type Registry } from '../../index';
import { SideScreenProvider, useHostPlatform, useLeaveRequest, useMainTab, type HostPlatform, type LeaveRequest, type Place } from '../../host';
import { MainTabContext, type MainTabs } from '../contexts';

type Guard = { place: Place; onDiscard: () => void };

/** Draw real main and side providers. A parked place stays in the tab stamp without a body. */
export function mountConditions({ adapter, registry, location, equipmentAxes, parked = new Set<Place>() }: {
  adapter: PlatformAdapter;
  registry: Registry;
  location?: PlatformLocation;
  equipmentAxes?: readonly EquipmentAxisDescriptor[];
  parked?: ReadonlySet<Place>;
}) {
  const hosts = new Map<Place, HostPlatform>();
  let tabs!: ReturnType<typeof useMainTab>;
  let tabPort!: MainTabs;
  let leave: LeaveRequest | null = null;

  function Probe({ place, guard }: { place: Place; guard?: Guard }) {
    const host = useHostPlatform();
    useUnsavedGuard(guard?.place === place, { leaves: 'address', onDiscard: guard?.onDiscard });
    useLayoutEffect(() => {
      hosts.set(place, host);
      return () => { hosts.delete(place); };
    }, [place, host]);
    return null;
  }

  function Board({ hidden, guard }: { hidden: ReadonlySet<Place>; guard?: Guard }) {
    const current = useMainTab();
    const port = useContext(MainTabContext);
    const pending = useLeaveRequest();
    useLayoutEffect(() => {
      if (!port) throw new Error('Conditions harness needs main tabs');
      tabs = current;
      tabPort = port;
      leave = pending;
    }, [current, port, pending]);
    return <>
      <Probe place="main" guard={guard} />
      {current.sides.map(({ id }) => {
        const place = `side:${id}` as const;
        return hidden.has(place) ? null : (
          <SideScreenProvider key={id} side={id} onLeave={() => false}><Probe place={place} guard={guard} /></SideScreenProvider>
        );
      })}
    </>;
  }

  const board = (hidden: ReadonlySet<Place>, guard?: Guard) => (
    <I18nProvider>
      {/* A host refresh lets both mounted screen providers reread an in-place adapter update. */}
      <PlatformProvider adapter={adapter} registry={registry} mainTabs location={location} equipmentAxes={equipmentAxes} slots={{}}>
        <Board hidden={hidden} guard={guard} />
      </PlatformProvider>
    </I18nProvider>
  );
  const view = render(board(parked));
  return {
    hosts,
    tabs: () => tabs,
    tabPort: () => tabPort,
    leave: () => leave,
    draw: (hidden: ReadonlySet<Place> = parked, guard?: Guard) => view.rerender(board(hidden, guard)),
    unmount: view.unmount,
  };
}

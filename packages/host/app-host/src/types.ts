import type { ReactNode } from 'react';
import type { AddressMode, AddressStateStore, PlatformAdapter, QueryHistoryStore, EquipmentAxisDescriptor, SavedViewStore, ShareSnapshotStore } from '@ap/contracts';
import type { PlatformSlots, Registry } from '@ap/kernel';
import type { CreateRegistryInput } from './build-registry';

/** Where an assembly declares which of its endpoint ids a write affects (#1106): the Host mounts one bridge that refreshes exactly those. */
export type EndpointInvalidationSource = { subscribe: (listener: (endpointIds: readonly string[]) => void) => () => void };

/**
 * What an assembly hands the Host: the server adapter and its top-bar tools (`null` when there are none). `savedViews` is the saved-view
 * store (browser-local or server-backed). `shareSnapshots` provides the optional short-link store. `serverPreferences: true` keeps the user's preferences on the server through the adapter's
 * preference ports (ADR-0098); `invalidation` is `EndpointInvalidationSource`. Domain-free: an app extends this type with what only it reads.
 */
export type HostAssembly = { adapter: PlatformAdapter; topBarTools: ReactNode; savedViews?: SavedViewStore; shareSnapshots?: ShareSnapshotStore; addressMode?: AddressMode; addressStates?: AddressStateStore; serverPreferences?: boolean; invalidation?: EndpointInvalidationSource };

/** What `createAssembly` may answer: the assembly to mount, a `redirect` target (login), or a `screen` rendered instead of the app (no Kernel, no shell). */
export type HostAssemblyOutcome = HostAssembly | { redirect: string } | { screen: ReactNode };

/** What the Host hands `createAssembly`: the built Registry, the deployment base path and the Host's teardown callback. */
export type HostAssemblyInput = {
  registry: Registry;
  basePath: string;
  /**
   * Outside a React render or commit, synchronously unmounts the app. Call after capturing the return address and drafts, before login UI or navigation.
   * If an effect observes the loss, schedule the entire sequence in a microtask after the commit. The Host always passes this optional field.
   */
  retireApp?: () => void;
};

/** Receives the built Registry; synchronous in mock builds, the real assembly awaits its bootstrap. */
export type CreateHostAssembly = (o: HostAssemblyInput) => HostAssemblyOutcome | Promise<HostAssemblyOutcome>;

/** Options of `startAppHost`. Everything that differs per installation is injected here; the Host imports no menu, space, mock or server client. */
export type StartAppHostOptions<A extends HostAssembly = HostAssembly> = {
  /** Mount point; the Host owns the React root created on it. */
  container: HTMLElement;
  /** The whole `createRegistry` input (spaces, groups, menus, permissions, carrySets, platformHomeMenuId, reservedRoots). */
  declarations: CreateRegistryInput;
  createAssembly: (o: HostAssemblyInput) => A | { redirect: string } | { screen: ReactNode } | Promise<A | { redirect: string } | { screen: ReactNode }>;
  /** Base path of a sub-path deployment (e.g. Vite's `BASE_URL`); `'/'` or absent keeps the browser location. */
  basePath?: string;
  /** Old space id → current space id (ADR-0093). */
  spaceIdMigrations?: Readonly<Record<string, string>>;
  equipmentAxes: readonly EquipmentAxisDescriptor[];
  /** Product name the shell appends to the tab title (`<menu> — <system> · <product>`); absent → no product part. */
  productName?: string;
  /** Keeps live tabs on the main screen (`PlatformProvider` `mainTabs`); absent → no tabs. Read once, at the start. */
  mainTabs?: boolean;
  queryHistory: QueryHistoryStore;
  /** App slots; the Host puts `contextBar`, `boardEntry` and `topBarTools` UNDER these, so an injected value wins. Called in the root's render on every render: it may use React hooks (keep the hook order fixed), so an assembler whose slots depend on a store subscribes there and returns the current slots. */
  slots?: (assembly: A) => PlatformSlots;
  /** Shown in the root when `createAssembly` has not settled 1 s after start, until its outcome or the failure screen replaces it; absent → the root stays empty while it waits (#3559). No Kernel or i18n exists yet: `@ap/ui` parts and fixed copy only, e.g. `StartupPending`. */
  pendingScreen?: ReactNode;
  /** Startup or uncaught root-render error; defaults to console.error. Never shown in the failure screen. */
  onStartupError?: (error: unknown) => void;
  /** Runs once after the Registry and the assembly exist and before the ready app first renders (a `pendingScreen` may have rendered before it) (the app wires its feature API and slot joins here). */
  onAssembly?: (assembly: A, registry: Registry) => void;
  /** Called once for a `{ redirect }` outcome; defaults to `window.location.replace`. */
  redirect?: (url: string) => void;
  /** Provider children mounted inside `PlatformProvider`, next to the shell (the app's session bridges). */
  children?: (assembly: A) => ReactNode;
};

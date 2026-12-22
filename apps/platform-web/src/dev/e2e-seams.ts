import type { AnyMockAction, AnyMockEndpoint, createLocalSavedViewStore, createMockAdapter, DirectoryPerson } from '@ap/mock-server';
import { setEndpointOutcome } from '@ap/mock-server';
import type { Registry } from '@ap/kernel';

/**
 * Test seams of the development assembly (#4451). The contract suite sets `window.__apE2E` before load and reads `window.__apMock`,
 * so it never asks the dev server for a source module and runs on a built app too. Development assemblies only: a `--mode mock` demo
 * build has `NODE_ENV=production`, and a production graph never holds `src/dev`.
 */
export interface E2EHooks {
  /** Replace handlers of the mock's endpoints and actions before the adapter reads them. */
  endpoints?: (endpoints: readonly AnyMockEndpoint[], actions: readonly AnyMockAction[]) => void;
  /** Wrap the adapter the app gets, to hold or rewrite a reply. */
  adapter?: (adapter: ReturnType<typeof createMockAdapter>) => ReturnType<typeof createMockAdapter>;
  /** Replace the one people list of the mock app. */
  directory?: readonly DirectoryPerson[];
  /** Wrap the saved-view store. */
  savedViews?: (store: ReturnType<typeof createLocalSavedViewStore>) => ReturnType<typeof createLocalSavedViewStore>;
  /** The one pathname that gets the Feature API seam of the grants preview. */
  featureApiPath?: string;
}

type E2EWindow = { __apE2E?: E2EHooks; __apMock?: { setEndpointOutcome: typeof setEndpointOutcome; registry: Registry } };

export function e2eHooks(): E2EHooks {
  return process.env.NODE_ENV === 'development' ? (window as unknown as E2EWindow).__apE2E ?? {} : {};
}

export function exposeMock(registry: Registry) {
  if (process.env.NODE_ENV === 'development') (window as unknown as E2EWindow).__apMock = { setEndpointOutcome, registry };
}

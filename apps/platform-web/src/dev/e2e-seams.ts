import type { AnyMockAction, AnyMockEndpoint, createLocalSavedViewStore, createMockAdapter, DirectoryPerson } from '@ap/mock-server';
import { setEndpointOutcome, storedUsage } from '@ap/mock-server';
import type { Registry } from '@ap/kernel';

declare const __AP_E2E_SEAMS__: boolean;

/**
 * Test seams of the development assembly (#4451). The contract suite sets `window.__apE2E` before load and reads `window.__apMock`,
 * so it never asks the dev server for a source module and runs on a built app too. On only where `e2eAppUse`
 * (scripts/assembly-choice.ts) says so: the dev server and the suite's own build. A `--mode mock` build drops them under any
 * `NODE_ENV`, and a production graph never holds `src/dev`.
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

interface MockHandle {
  setEndpointOutcome: typeof setEndpointOutcome;
  /** The Registry the app started with: what a check observes. */
  registry: Registry;
  /** Every menu the app declares, whatever the startup selected: what a check expects. */
  declaredRegistry: () => Promise<Registry>;
}

type E2EWindow = { __apE2E?: E2EHooks; __apMock?: MockHandle; __apUsageEvents?: () => unknown };

export function e2eHooks(): E2EHooks {
  return __AP_E2E_SEAMS__ ? (window as unknown as E2EWindow).__apE2E ?? {} : {};
}

export function exposeMock(registry: Registry) {
  if (!__AP_E2E_SEAMS__) return;
  const target = window as unknown as E2EWindow;
  // A glob, not `import()`: the assembly type check (scripts/typecheck-assembly.ts) would follow an import into every menu's source.
  const [loadMenus] = Object.values(import.meta.glob<{ registry: Registry }>('../menus.ts'));
  if (!loadMenus) throw new Error('src/menus.ts is missing from the E2E seam.');
  target.__apMock = { setEndpointOutcome, registry, declaredRegistry: async () => (await loadMenus()).registry };
  // The raw usage rows (not exposed by any adapter port), to check an entry's `via`/`fromMenuId` (#605).
  target.__apUsageEvents = () => storedUsage().map(row => ({ ...row }));
}

/**
 * The two real sample manifests share analytics:view. This fixture gives HW Time an independent gate, so the Configuration denial
 * can be exercised through the assembled application.
 */
export function configurationLendingDenialEnabled(): boolean {
  if (!__AP_E2E_SEAMS__) return false;
  try { return localStorage.getItem('platform:test:configuration-lending-denial') === '1'; }
  catch { return false; /* The optional fixture is unavailable if browser storage is blocked. */ }
}

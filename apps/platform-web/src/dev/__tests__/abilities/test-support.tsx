/** Mounts one ability subject in the real app shell, with its mock server. It knows no menu. */
import { act } from '@testing-library/react';
import { vi } from 'vitest';
import { buildRegistry, startAppHost } from '@ap/app-host';
import { menuPermissions } from '@ap/contracts';
import { createLocalSavedViewStore, createMockAdapter, getRole, setRole } from '@ap/mock-server';
import { memoryStorage, settleQueries } from '@ap/kernel/testing';
import { stubCompactTableGeometry } from '@ap/components/testing';
import { EQUIPMENT_AXES } from '../../../equipmentAxes';
import type { Subject } from './subject';

export type MountOptions = { endpointOutcomes?: ReadonlyMap<string, 'empty' | 'too_large'>; withoutPermission?: boolean };

const cleanups: (() => void)[] = [];
/** Takes down the mounted app only. Opening another address in the same test calls it first, as a new browser tab would. */
let unmount: (() => void) | undefined;
let role = getRole();

export function setUp() {
  role = getRole();
  setRole('engineer');
  const restoreGeometry = stubCompactTableGeometry(1440);
  cleanups.push(restoreGeometry);
  for (const name of ['localStorage', 'sessionStorage']) vi.stubGlobal(name, memoryStorage());
  HTMLElement.prototype.scrollIntoView = vi.fn();
  HTMLElement.prototype.scrollTo = vi.fn();
  // No stylesheet is loaded here, so inline style is all there is to compute. jsdom's own cascade was most of a mount's time.
  vi.spyOn(window, 'getComputedStyle').mockImplementation(element => (element as HTMLElement).style);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
}
export async function tearDown() {
  await close();
  await act(async () => { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  setRole(role);
  window.history.replaceState(null, '', '/');
}

async function close() {
  await act(async () => { unmount?.(); });
  unmount = undefined;
}

export async function mount(subject: Subject, search: string, { endpointOutcomes, withoutPermission }: MountOptions = {}) {
  await close();
  const registry = buildRegistry(subject.declarations);
  const adapter = createMockAdapter({ endpoints: subject.endpoints, registry, permissions: registry.permissions, equipmentAxes: EQUIPMENT_AXES, latency: 0, endpointOutcomes });
  const session = adapter.session();
  const denied = { ...session, user: { ...session.user, permissions: session.user.permissions.filter(permission => permission !== registry.menuById(subject.menuId).permission) } };
  const savedViews = createLocalSavedViewStore({
    // jsdom has no Web Locks, and one tab needs none.
    locks: { request: async (_name, run) => run() },
    menuPermissionsOf: menuId => registry.has(menuId) ? menuPermissions(registry.menuById(menuId)) : undefined,
    spaceOf: menuId => registry.has(menuId) ? registry.spaceOf(registry.menuById(menuId))?.id : undefined, sessionPermissions: () => adapter.session().user.permissions });
  window.history.replaceState(null, '', `${subject.path}?${search}`);
  const container = document.createElement('div');
  document.body.append(container);
  let retire: (() => void) | undefined;
  unmount = () => { retire?.(); container.remove(); };
  await act(async () => {
    await startAppHost({
      container, declarations: subject.declarations, basePath: '/', equipmentAxes: EQUIPMENT_AXES, queryHistory: undefined as never, slots: () => ({}),
      createAssembly: ({ retireApp }) => {
        retire = retireApp;
        return { adapter: withoutPermission ? { ...adapter, session: () => denied } : adapter, topBarTools: null, savedViews, addressMode: 'v1' };
      },
    });
  });
  await settle();
}

/** Waits for lazy code, reads and the loading states they show. */
export async function settle() {
  for (let round = 0; round < 40; round++) {
    await act(async () => { await vi.dynamicImportSettled(); await new Promise(resolve => setTimeout(resolve, 0)); });
    await settleQueries();
    if (!document.querySelector('[role="status"][aria-busy="true"]')) return;
  }
}

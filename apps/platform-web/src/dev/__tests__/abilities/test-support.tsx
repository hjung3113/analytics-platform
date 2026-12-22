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
/** The endpoints the open address has read. */
const reads: { id: string; from?: string | null; to?: string | null }[] = [];
export const readsSoFar = (): readonly string[] => reads.map(({ id }) => id);
/** Whether the open address has asked `id` for exactly this period. */
export const hasRead = (id: string, from: string, to: string) => reads.some(read => read.id === id && read.from === from && read.to === to);

/** Puts `value` in place of a global the browser has and jsdom lacks or cannot do, until the test ends. */
export function replace(target: object, key: string, value: unknown) {
  const own = Object.getOwnPropertyDescriptor(target, key);
  Object.defineProperty(target, key, { configurable: true, writable: true, value });
  cleanups.push(() => { if (own) Object.defineProperty(target, key, own); else Reflect.deleteProperty(target, key); });
}

/** Every test starts on this entry and has nothing before it, so Back never reaches what another address or test left behind. */
const START = 'before the menu';
export const atStart = () => window.history.state === START;
export async function goBack() {
  let moved = false;
  const note = () => { moved = true; };
  window.addEventListener('popstate', note);
  window.history.back();
  try { await vi.waitFor(() => { if (!moved) throw new Error('Back did not move'); }, { timeout: 2_000, interval: 5 }); } finally { window.removeEventListener('popstate', note); }
}

export function setUp() {
  window.history.replaceState(START, '', '/');
  cleanups.push(stubCompactTableGeometry(1440));
  for (const name of ['localStorage', 'sessionStorage']) vi.stubGlobal(name, memoryStorage());
  // Read, set and put back while the stub is in place, so the role never reaches the real storage.
  const role = getRole();
  setRole('engineer');
  cleanups.push(() => setRole(role));
  replace(HTMLElement.prototype, 'scrollIntoView', () => {});
  replace(HTMLElement.prototype, 'scrollTo', () => {});
  // No stylesheet is loaded here, so inline style is all there is to compute. jsdom's own cascade was most of a mount's time.
  vi.spyOn(window, 'getComputedStyle').mockImplementation(element => (element as HTMLElement).style);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  vi.spyOn(console, 'error');
}
export async function tearDown() {
  const logged = vi.mocked(console.error).mock.calls.map(call => call.map(String).join(' '));
  // Everything is put back whatever fails on the way, so one test never breaks the next.
  try { await close(); } finally {
    try { await act(async () => { for (const cleanup of cleanups.splice(0).reverse()) try { cleanup(); } catch (error) { logged.push(`cleanup: ${String(error)}`); } }); } finally {
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    }
  }
  // The SDK reports a broken declaration on the console and goes on with less, so a passing check would hide it.
  if (logged.length) throw new Error(`the console logged ${logged.length} error(s):\n${logged.join('\n').slice(0, 2000)}`);
}

async function close() {
  const open = unmount;
  unmount = undefined;
  await act(async () => { open?.(); });
  while (!atStart()) await goBack();
}

export async function mount(subject: Subject, search: string, { endpointOutcomes, withoutPermission }: MountOptions = {}) {
  await close();
  reads.length = 0;
  const registry = buildRegistry(subject.declarations);
  const mock = createMockAdapter({ endpoints: subject.endpoints, registry, permissions: registry.permissions, equipmentAxes: EQUIPMENT_AXES, latency: 0, endpointOutcomes });
  // Counted where the client sends them: the mock server refuses a request without its condition before any endpoint sees it.
  const adapter: typeof mock = { ...mock, menuQuery: (request, signal) => {
    reads.push({ id: request.endpoint, from: request.context.from, to: request.context.to });
    return mock.menuQuery(request, signal);
  } };
  const session = adapter.session();
  const denied = { ...session, user: { ...session.user, permissions: session.user.permissions.filter(permission => permission !== registry.menuById(subject.menuId).permission) } };
  const savedViews = createLocalSavedViewStore({
    // jsdom has no Web Locks, and one tab needs none.
    locks: { request: async (_name, run) => run() },
    menuPermissionsOf: menuId => registry.has(menuId) ? menuPermissions(registry.menuById(menuId)) : undefined,
    spaceOf: menuId => registry.has(menuId) ? registry.spaceOf(registry.menuById(menuId))?.id : undefined, sessionPermissions: () => adapter.session().user.permissions });
  window.history.pushState(null, '', `${subject.path}?${search}`);
  const container = document.createElement('div');
  document.body.append(container);
  let retire: (() => void) | undefined;
  unmount = () => { try { retire?.(); } finally { container.remove(); } };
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

const BUSY = '[role="status"][aria-busy="true"]';
/** Waits for lazy code, reads and the loading states they show. */
export async function settle() {
  for (let round = 0; round < 60; round++) {
    await act(async () => { await vi.dynamicImportSettled(); await new Promise(resolve => setTimeout(resolve, 0)); });
    await settleQueries();
    if (!document.querySelector(BUSY)) return;
  }
  const where = [...document.querySelectorAll(BUSY)].map(item => item.closest<HTMLElement>('[data-dock-panel]')?.dataset.dockPanel ?? item.getAttribute('aria-label') ?? item.textContent);
  throw new Error(`still loading: ${where.join(', ')}`);
}
/** Repeats `read` until it stops throwing. `surface` names what the user waits for. */
export async function until<T>(surface: string, read: () => T): Promise<T> {
  const end = Date.now() + 2_000;
  for (;;) {
    try { return read(); } catch (error) {
      if (Date.now() > end) throw new Error(`${surface}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
    await settle();
  }
}

export type Download = { name: string; text: string };
/** Takes over the browser's half of a download, and the timer that frees its URL one second later. */
export async function download(start: () => Promise<void>): Promise<Download> {
  const blobs = new Map<string, Blob>();
  const taken: { name: string; blob: Blob }[] = [];
  const free: (() => void)[] = [];
  const later = window.setTimeout;
  replace(URL, 'createObjectURL', (blob: Blob) => { const url = `blob:${blobs.size}`; blobs.set(url, blob); return url; });
  replace(URL, 'revokeObjectURL', (url: string) => { blobs.delete(url); });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    const blob = blobs.get(this.href);
    if (blob && this.download) taken.push({ name: this.download, blob });
  });
  replace(globalThis, 'setTimeout', (run: () => void, delay?: number, ...rest: unknown[]) => delay === 1000 && taken.length ? free.push(run) : later(run, delay, ...rest));
  await start();
  const file = await until('the downloaded file', () => { const [first] = taken; if (!first) throw new Error('nothing was downloaded'); return first; });
  const text = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('unreadable file'));
    reader.readAsText(file.blob);
  });
  for (const run of free) run();
  if (blobs.size) throw new Error('the download kept its URL');
  return { name: file.name, text };
}

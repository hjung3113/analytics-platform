import { Profiler, StrictMode, type ComponentProps } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { groupId, spaceId } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { testAdapter, testMenu, testSession, testSpace } from '@ap/kernel/testing';
import { House } from 'lucide-react';
import { vi } from 'vitest';
import type { DockSurface } from '../../dock/DockSurface';
import { group, installResizeObserver } from '../../dock/__tests__/harness';
import { PanelWorkspace, type PanelWorkspaceProps } from '../PanelWorkspace';
import { usePanelAddDrag } from '../PanelAddDrag';
import { applyCommand } from '../state/commands';
import { initializedWorkspace } from '../state/read';
import { readWorkspacePreference, scopedWorkspaceStorage, workspaceStorageKeys, writeWorkspacePreference } from '../state/storage';
import { resetWorkspaceStoresForTests } from '../state/store';
import type { WorkspaceState } from '../state/types';

const label = (text: string) => ({ ko: text, en: text });
const registry = createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('overview'), label: label('Overview'), icon: House, space: spaceId('mars') }],
  menus: [testMenu()],
});
const session = testSession(['platform:view']);
const adapter = testAdapter({ session: () => session });
const persistKey = 'scope-interleaving';
export const keys = workspaceStorageKeys('u1', 'home', persistKey);
export const indexKey = `${keys.current}:scopes`;
export const allPanels = ['a', 'b', 'c'].map(id => ({ id, title: label(id), primary: id === 'a', render: () => <input aria-label={id} /> }));
export const presets = [
  { id: 'base', label: label('Base'), layout: group(['a', 'b']) },
  { id: 'edited', label: label('Edited'), layout: group(['b', 'a']) },
];
export function fit(ids = ['a', 'b'], hidden?: string): WorkspaceState {
  const ctx = { spec: { panelIds: ids, primaryId: 'a', presets, initialPreset: 'base' }, viewport: null };
  const state = initializedWorkspace(ctx, { mode: 'fit' });
  return hidden === undefined ? state : applyCommand(state, { type: 'hide', panelId: hidden }, ctx);
}

export type Frame = { scope: string; ids: string[]; revealRequest?: PanelWorkspaceProps['revealRequest'] };
export const first: Frame = { scope: 'A', ids: ['a', 'b'] };
export const readScope = (scope: string) => readWorkspacePreference(keys, scopedWorkspaceStorage(scope)) as WorkspaceState | null;
export const pagehide = () => fireEvent(window, new Event('pagehide'));
export const chooseEdited = () => fireEvent.click(screen.getByRole('radio', { name: 'Edited' }));
export const tab = (id: string) => screen.getByRole('tab', { name: id });
type Drawing = { surface: HTMLElement; groups: string[][] };
const draws = vi.hoisted(() => vi.fn<(drawing: Drawing) => void>());
export { draws };

vi.mock('../../dock/DockSurface', async importOriginal => {
  const actual = await importOriginal<{ DockSurface: typeof DockSurface }>();
  const last = new WeakMap<HTMLElement, string>();
  function Observed(props: ComponentProps<typeof DockSurface>) {
    return <actual.DockSurface {...props}><Profiler id="dock" onRender={() => {
      const surface = props.surface.current;
      if (!surface) return;
      const lists = [...surface.querySelectorAll('[role=tablist]')]
        .filter(list => list.closest('[data-panel-workspace-renderer]') === surface);
      const tabs = lists.map(list => [...list.querySelectorAll<HTMLElement>('[data-tab-panel-id]')]);
      const signature = JSON.stringify(tabs.map(group => group.map(tab => [tab.dataset.tabPanelId, tab.getAttribute('aria-selected')])));
      if (last.get(surface) === signature) return;
      last.set(surface, signature);
      draws({ surface, groups: tabs.map(group => group.map(tab => tab.dataset.tabPanelId!)) });
    }}>{props.children}</Profiler></actual.DockSurface>;
  }
  return { ...actual, DockSurface: Observed };
});

export function drawIds(data: Drawing): string[] {
  return [...new Set(data.groups.flat())].sort();
}

export async function mountScopes(strict: boolean, entries: [string, WorkspaceState][]) {
  const observer = installResizeObserver();
  observer.resize(1200, 650);
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1200);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(650);
  for (const [scope, state] of [...entries].reverse()) {
    writeWorkspacePreference(keys, state, scopedWorkspaceStorage(scope));
  }
  const writes = vi.spyOn(Storage.prototype, 'setItem');
  const view = (frame: Frame) => {
    const workspace = <I18nProvider><PlatformProvider registry={registry} adapter={adapter}>
      <PanelWorkspace panels={allPanels.filter(panel => frame.ids.includes(panel.id))} presets={presets}
        initialPreset="base" initialMode="fit" label={label('Workspace')} persistKey={persistKey}
        persistenceScope={frame.scope} revealRequest={frame.revealRequest} panelAddDrag />
    </PlatformProvider></I18nProvider>;
    return strict ? <StrictMode>{workspace}</StrictMode> : workspace;
  };
  const mounted = render(view(first));
  const dispose = () => {
    cleanup();
    resetWorkspaceStoresForTests();
    observer.restore();
    vi.restoreAllMocks();
    vi.useRealTimers();
    localStorage.removeItem(indexKey);
    localStorage.removeItem(keys.current);
  };
  try {
    await screen.findByRole('tab', { name: 'a' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    draws.mockClear();
  } catch (error) {
    dispose();
    throw error;
  }
  return {
    draws,
    writes: () => writes.mock.calls.filter(([key]) => key === indexKey || key === keys.current),
    update(frame: Frame, before?: () => void) {
      act(() => {
        before?.();
        mounted.rerender(view(frame));
      });
    },
    dispose,
  };
}

// The gesture's geometry is covered by PanelWorkspace.panelAddPlacement.test.tsx.
// Deliver its accepted request in the very same React batch as new workspace props.
export function placeAdded() {
  const options = vi.mocked(usePanelAddDrag).mock.lastCall?.[1];
  if (!options) throw new Error('Workspace did not register the placement callback');
  options.place('c', { panelId: 'a', position: 'bottom' });
}

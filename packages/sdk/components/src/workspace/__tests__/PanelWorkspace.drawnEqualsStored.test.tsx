import { I18nProvider } from '@ap/kernel';
import { memoryStorage } from '@ap/kernel/testing';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { DockviewApi } from 'dockview-react';
import { Profiler } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { column, group, installResizeObserver, row } from '../../dock/__tests__/harness';
import type { DockNode } from '../../dock/schema';
import { PanelWorkspace, type PanelWorkspacePanel } from '../PanelWorkspace';
import { rowMinimumOf, withRowShares } from '../workspaceRows';
import { readWorkspaceState, writeWorkspaceState } from '../workspaceStorage';

const { edits, rebuilds, ready } = vi.hoisted(() => ({ edits: vi.fn(), rebuilds: vi.fn(), ready: vi.fn<(api: DockviewApi) => void>() }));
vi.mock('../../dock/DockLayout', async importOriginal => {
  const actual = await importOriginal<typeof import('../../dock/DockLayout')>();
  return { ...actual, DockLayoutBase: (props: Parameters<typeof actual.DockLayoutBase>[0]) => (
    <actual.DockLayoutBase {...props} onLayoutChange={next => { edits(next); props.onLayoutChange(next); }} />
  ) };
});
vi.mock('dockview-react', async importOriginal => {
  const actual = await importOriginal<typeof import('dockview-react')>();
  return { ...actual, DockviewReact: (props: Parameters<typeof actual.DockviewReact>[0]) => (
    <actual.DockviewReact {...props} onReady={event => {
      const fromJSON = event.api.fromJSON.bind(event.api);
      event.api.fromJSON = (data, options) => { rebuilds(); fromJSON(data, options); };
      ready(event.api);
      props.onReady(event);
    }} />
  ) };
});

const key = 'drawn-equals-stored';
const label = { ko: '작업 영역', en: 'Workspace' };
const panel = (id: string, minHeight = 160): PanelWorkspacePanel =>
  ({ id, primary: id === 'first', title: { ko: id, en: id }, minHeight, render: () => <span>{id}</span> });
const twoRows = column([50, 50], row([50, 50], group(['first']), group(['peer'])), group(['second']));
const tallPanels = [panel('first', 25_000.25), panel('peer'), panel('second')];

let observer: ReturnType<typeof installResizeObserver>;
beforeEach(() => {
  vi.clearAllMocks();
  observer = installResizeObserver();
  observer.resize(1200, 800);
  vi.stubGlobal('innerHeight', 800);
});
afterEach(() => {
  cleanup();
  observer.restore();
  vi.unstubAllGlobals();
});

function mountWorkspace({ layout = twoRows, panels = tallPanels, rows, compact = false }:
  { layout?: DockNode; panels?: PanelWorkspacePanel[]; rows?: number[]; compact?: boolean } = {}) {
  const storage = memoryStorage();
  const presets = [{ id: 'base', label, layout }];
  if (compact) presets.push({ id: 'compact', label, layout: group(['first', 'peer', 'second']) });
  if (rows) writeWorkspaceState(key, { v: 1, preset: 'base', layout: withRowShares(layout, rows), hidden: [], mode: 'stack', rows }, storage);
  let firstCommitHasDock: boolean | undefined;
  const committedBoxes: (string | undefined)[] = [];
  const workspace = (declarations: PanelWorkspacePanel[]) => (
    <I18nProvider><Profiler id="workspace" onRender={(_, phase) => {
      if (phase === 'mount') firstCommitHasDock = document.querySelector('[data-workspace-dock] [data-dock-layout]') !== null;
      committedBoxes.push(document.querySelector<HTMLElement>('[data-dock-rows]')?.style.getPropertyValue('--dock-rows-height'));
    }}>
      <PanelWorkspace panels={declarations} presets={presets} initialPreset="base" persistKey={key}
        compactPreset={compact ? 'compact' : undefined} label={label} persistence={{ key, storage }} />
    </Profiler></I18nProvider>
  );
  const view = render(workspace(panels));
  return {
    ...view, firstCommitHasDock, storage, presets, committedBoxes,
    setPanels: (declarations: PanelWorkspacePanel[]) => view.rerender(workspace(declarations)),
    drawn: () => Array.from(view.container.querySelectorAll<HTMLElement>(
      '[data-dock-rows-grid] > .dv-branch-node > .dv-split-view-container > .dv-view-container > .dv-view',
    ), track => Number.parseFloat(track.style.height)),
    saved: () => {
      fireEvent(window, new Event('pagehide'));
      return JSON.parse(storage.getItem(key)!);
    },
  };
}

it.each([
  { path: 'restore', rows: [20_000, 200] },
  { path: 'fresh mount', rows: undefined },
  { path: 'Home on the separator', rows: [20_000, 250], home: true },
])('draws both the capped row and its exact-floor sibling after $path', async ({ rows, home }) => {
  const view = mountWorkspace({ layout: withRowShares(twoRows, [20_000, 200]), rows });
  await screen.findByRole('tab', { name: 'first' });
  if (home) fireEvent.keyDown(view.container.querySelector('[data-dock-row-separator="1"]')!, { key: 'Home' });
  expect.soft(view.drawn()).toEqual([20_000, 200]);
  expect(view.saved().rows).toEqual([20_000, 200]);
});

it('draws four capped rows at their stored heights', async () => {
  const panels = ['first', 'second', 'third', 'fourth'].map(id => panel(id, 25_000.25));
  const layout = column([25, 25, 25, 25], ...panels.map(item => group([item.id])));
  const rows = [20_000, 20_000, 20_000, 20_000];
  const view = mountWorkspace({ layout, panels, rows });
  await screen.findByRole('tab', { name: 'fourth' });
  expect(view.drawn()).toEqual(rows);
  const api = ready.mock.calls[0]![0];
  act(() => api.layout(1350, 80_018, true));
  expect(view.drawn()).toEqual(rows);
});

it('draws an ordinary stack at its stored heights', async () => {
  const view = mountWorkspace({ panels: [panel('first'), panel('peer'), panel('second')], rows: [300, 500] });
  await screen.findByRole('tab', { name: 'first' });
  expect(view.drawn()).toEqual([300, 500]);
});

it('commits a raised live floor with its root shares and preserves the result when the floor falls', async () => {
  const panels = [panel('first'), panel('peer'), panel('second')];
  const view = mountWorkspace({ panels, rows: [300, 500] });
  await screen.findByRole('tab', { name: 'first' });
  const increased = [{ ...panels[0]!, minHeight: 660 }, ...panels.slice(1)];
  view.committedBoxes.length = 0;
  view.setPanels(increased);

  expect.soft(view.committedBoxes[0]).toBe('800px');
  expect.soft(view.drawn()).toEqual([700, 500]);
  const saved = view.saved();
  expect.soft(saved.rows).toEqual([700, 500]);
  expect.soft(saved.layout.sizes).toEqual([58.3333, 41.6667]);
  const spec = { panelIds: panels.map(item => item.id), primaryId: 'first', initialPreset: 'base', presets: view.presets,
    rowMinimum: rowMinimumOf(new Map(increased.map(item => [item.id, item]))) };
  const restored = readWorkspaceState(key, spec, view.storage)!;
  expect.soft(restored).toEqual(saved);
  writeWorkspaceState(key, restored, view.storage);
  expect.soft(readWorkspaceState(key, spec, view.storage)).toEqual(restored);

  view.setPanels(panels);
  expect.soft(view.drawn()).toEqual([700, 500]);
  expect(view.saved()).toEqual(saved);
});

it('mounts the dock in the first measured commit of an 800px capped compact workspace', async () => {
  observer.resize(800, 800);
  const view = mountWorkspace({ compact: true });
  await screen.findByRole('tab', { name: 'first' });
  expect(view.firstCommitHasDock).toBe(true);
  expect(view.container.querySelector('[data-workspace-compact]')).toBeInTheDocument();
  expect(ready).toHaveBeenCalledTimes(1);
});

it('budgets for both fixed strips when scaling a mixed capped row', async () => {
  const nested = column([65, 35], group(['first', 'tab']), group(['nested']));
  const layout = column([50, 50], row([50, 50], nested, group(['peer'])), group(['second']));
  const panels = [panel('first', 25_000.25), panel('tab', 9500), panel('nested', 12_000), panel('peer', 18_000), panel('second')];
  mountWorkspace({ layout, panels, rows: [20_000, 200] });
  await screen.findByRole('tab', { name: 'first' });
  const bounds = ready.mock.calls[0]![0].toJSON().panels;
  const scale = bounds.first!.minimumHeight! / 19_960;
  expect(Math.max(bounds.first!.minimumHeight!, bounds.tab!.minimumHeight!) + bounds.nested!.minimumHeight! + 80).toBeLessThanOrEqual(20_000);
  expect(bounds.tab!.minimumHeight).toBeCloseTo(9500 * scale, 8);
  expect(bounds.nested!.minimumHeight).toBeCloseTo(12_000 * scale, 8);
  expect(bounds.peer!.minimumHeight).toBeCloseTo(18_000 * scale, 8);
  expect(bounds.second!.minimumHeight).toBe(160);
});

it.each([
  { stack: 'capped', rows: [20_000, 200], panels: tallPanels },
  { stack: 'ordinary with a bounded inner split', rows: [300, 500], panels: [{ ...panel('first'), minWidth: 700 }, panel('peer'), panel('second')] },
])('reports no edit or rebuild for an inner sash press with no movement in the $stack stack', async ({ rows, panels }) => {
  const view = mountWorkspace({ rows, panels });
  await screen.findByRole('tab', { name: 'first' });
  const sash = view.container.querySelector('.dv-view .dv-sash')!;
  edits.mockClear();
  rebuilds.mockClear();
  const pointer = (type: string, target: Element | Document) => {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.assign(event, { clientX: 600, clientY: 120, pointerId: 1, button: 0 });
    fireEvent(target, event);
  };
  pointer('pointerdown', sash);
  expect(view.container.querySelector('[data-dock-layout]')).toHaveAttribute('data-dock-resizing');
  pointer('pointerup', document);
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
  expect(view.container.querySelector('[data-dock-layout]')).not.toHaveAttribute('data-dock-resizing');
  expect(edits).not.toHaveBeenCalled();
  expect(rebuilds).not.toHaveBeenCalled();
});

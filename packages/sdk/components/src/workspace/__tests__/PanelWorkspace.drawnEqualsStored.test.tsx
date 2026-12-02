import { I18nProvider } from '@ap/kernel';
import { memoryStorage } from '@ap/kernel/testing';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { DockviewApi } from 'dockview-react';
import { Profiler } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { dockTheme } from '../../dock/dockPresentation';
import { DOCK_STRIP_HEIGHT } from '../../dock/displayModel';
import { column, group, installResizeObserver, row } from '../../dock/__tests__/harness';
import type { DockNode } from '../../dock/schema';
import { PanelWorkspace, type PanelWorkspacePanel } from '../PanelWorkspace';
import { rowMinimumOf, withRowShares } from '../workspaceRows';
import { measureWorkspaceRows, resizeWorkspaceRows } from '../workspaceState';
import { readWorkspaceState, writeWorkspaceState } from '../workspaceStorage';

const { edits, rebuilds, ready } = vi.hoisted(() => ({ edits: vi.fn(), rebuilds: vi.fn(), ready: vi.fn<(api: DockviewApi) => void>() }));
vi.mock('../workspaceState', { spy: true });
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
  vi.restoreAllMocks();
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
  let firstCompactCommitHasDock: boolean | undefined;
  const committedBoxes: (string | undefined)[] = [];
  const workspace = (declarations: PanelWorkspacePanel[]) => (
    <I18nProvider><Profiler id="workspace" onRender={(_, phase) => {
      const hasDock = document.querySelector('[data-workspace-dock] [data-dock-layout]') !== null;
      if (phase === 'mount') firstCommitHasDock = hasDock;
      if (document.querySelector('[data-workspace-compact]')) firstCompactCommitHasDock ??= hasDock;
      committedBoxes.push(document.querySelector<HTMLElement>('[data-dock-rows]')?.style.getPropertyValue('--dock-rows-height'));
    }}>
      <PanelWorkspace panels={declarations} presets={presets} initialPreset="base" persistKey={key}
        compactPreset={compact ? 'compact' : undefined} label={label} persistence={{ key, storage }} />
    </Profiler></I18nProvider>
  );
  const view = render(workspace(panels));
  return {
    ...view, firstCommitHasDock, storage, presets, committedBoxes,
    get firstCompactCommitHasDock() { return firstCompactCommitHasDock; },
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

const gap = dockTheme(true).gap;

async function ordinaryGeometry(layout: DockNode, ids: string[], rows: number[], widths: number[] = []) {
  vi.stubGlobal('innerHeight', Math.max(800, ...rows));
  const view = mountWorkspace({ layout, panels: ids.map(id => panel(id)), rows });
  await screen.findByRole('tab', { name: 'first' });
  expect(view.saved().rows).toEqual(rows);
  const api = ready.mock.lastCall![0];
  const heights = [view.drawn()];
  for (const width of widths) {
    act(() => api.layout(width, rows.reduce((sum, px) => sum + px, (rows.length - 1) * gap), true));
    heights.push(view.drawn());
  }
  view.unmount();
  vi.stubGlobal('innerHeight', 800);
  return heights;
}

it.each([
  { path: 'restore', rows: [20_000, 200] },
  { path: 'fresh mount', rows: undefined },
  { path: 'Home on the separator', rows: [20_000, 250], home: true },
])('matches ordinary stack geometry for a capped row and its floor-height sibling after $path', async ({ rows, home }) => {
  const layout = withRowShares(twoRows, [20_000, 200]);
  const [control] = await ordinaryGeometry(layout, ['first', 'peer', 'second'], [20_000, 200]);
  const view = mountWorkspace({ layout, rows });
  await screen.findByRole('tab', { name: 'first' });
  if (home) fireEvent.keyDown(view.container.querySelector('[data-dock-row-separator="1"]')!, { key: 'Home' });
  expect.soft(view.drawn()).toEqual(control);
  expect(view.saved().rows).toEqual([20_000, 200]);
});

it('matches ordinary stack geometry for four capped rows before and after a width change', async () => {
  const panels = ['first', 'second', 'third', 'fourth'].map(id => panel(id, 25_000.25));
  const layout = column([25, 25, 25, 25], ...panels.map(item => group([item.id])));
  const rows = [20_000, 20_000, 20_000, 20_000];
  const [control, resizedControl] = await ordinaryGeometry(layout, panels.map(item => item.id), rows, [1350]);
  const view = mountWorkspace({ layout, panels, rows });
  await screen.findByRole('tab', { name: 'fourth' });
  expect(view.drawn()).toEqual(control);
  const api = ready.mock.lastCall![0];
  act(() => api.layout(1350, 80_018, true));
  expect(view.drawn()).toEqual(resizedControl);
  expect(view.saved().rows).toEqual(rows);
});

it('draws an ordinary stack with the native gap spread and keeps its stored heights', async () => {
  const view = mountWorkspace({ panels: [panel('first'), panel('peer'), panel('second')], rows: [300, 500] });
  await screen.findByRole('tab', { name: 'first' });
  expect(view.drawn()).toEqual([299, 501]);
  expect(view.saved().rows).toEqual([300, 500]);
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
  expect(view.firstCompactCommitHasDock).toBe(true);
  expect(view.container.querySelector('[data-workspace-compact]')).toBeInTheDocument();
  expect(ready).toHaveBeenCalledTimes(1);
});

it('waits for width classification before measuring a capped compact workspace', async () => {
  observer.restore();
  observer = installResizeObserver({ deferred: true });
  observer.resize(800, 800);
  const view = mountWorkspace({ compact: true });
  expect.soft(measureWorkspaceRows).not.toHaveBeenCalled();
  expect.soft(view.firstCommitHasDock).toBe(false);
  observer.deliver();
  await screen.findByRole('tab', { name: 'first' });
  expect(view.firstCompactCommitHasDock).toBe(true);
  expect(ready).toHaveBeenCalledTimes(1);
});

it('releases a capped fresh mount with zero visible height and no initial width record', async () => {
  observer.restore();
  observer = installResizeObserver({ deferred: true });
  vi.stubGlobal('innerHeight', 0);
  const view = mountWorkspace();
  await screen.findByRole('tab', { name: 'first' });
  expect(view.drawn()).toEqual([]);
  expect(ready).toHaveBeenCalledTimes(1);
});

it('sizes and mounts a capped fresh stack when the width fallback finds a visible scrollport', async () => {
  observer.restore();
  observer = installResizeObserver({ deferred: true });
  const frames: FrameRequestCallback[] = [];
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => frames.push(callback));
  let width = 0;
  let scrollportHeight = 0;
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 0, width, 0));
  const scrollport = document.createElement('div');
  scrollport.style.overflowY = 'auto';
  vi.spyOn(scrollport, 'clientHeight', 'get').mockImplementation(() => scrollportHeight);
  document.body.append(scrollport);
  const storage = memoryStorage();
  const panels = [tallPanels[0]!, tallPanels[1]!, { ...panel('second'), preferredHeight: 160 }];
  render(
    <I18nProvider>
      <PanelWorkspace panels={panels} presets={[{ id: 'base', label, layout: twoRows }]} initialPreset="base"
        persistKey={key} label={label} persistence={{ key, storage }} />
    </I18nProvider>,
    { container: scrollport },
  );
  expect(ready).not.toHaveBeenCalled();
  expect(measureWorkspaceRows).not.toHaveBeenCalled();

  // Supply layout without delivering any resize records or a window resize event.
  width = 1200;
  scrollportHeight = 640;
  act(() => { frames.splice(0).forEach(callback => callback(performance.now())); });

  expect(scrollport.querySelector('[data-workspace-dock] [data-dock-layout]')).toBeInTheDocument();
  await screen.findByRole('tab', { name: 'first' });
  expect(ready).toHaveBeenCalledTimes(1);
  expect(vi.mocked(measureWorkspaceRows).mock.lastCall?.[1].maximum).toBe(640);
  fireEvent(window, new Event('pagehide'));
  expect(JSON.parse(storage.getItem(key)!).rows).toEqual([20_000, 200]);
});

it('budgets for both fixed strips when scaling a mixed capped row', async () => {
  const nested = column([65, 35], group(['first', 'tab']), group(['nested']));
  const layout = column([50, 50], row([50, 50], nested, group(['peer'])), group(['second']));
  const panels = [panel('first', 25_000.25), panel('tab', 9500), panel('nested', 12_000), panel('peer', 18_000), panel('second')];
  mountWorkspace({ layout, panels, rows: [20_000, 200] });
  await screen.findByRole('tab', { name: 'first' });
  const bounds = ready.mock.calls[0]![0].toJSON().panels;
  const verticalOverhead = DOCK_STRIP_HEIGHT + gap / 2;
  const scale = (bounds.nested!.minimumHeight! - verticalOverhead) / 12_000;
  expect(Math.max(bounds.first!.minimumHeight!, bounds.tab!.minimumHeight!) + bounds.nested!.minimumHeight!).toBeLessThanOrEqual(20_000);
  expect(bounds.tab!.minimumHeight).toBe(Math.ceil(9500 * scale + verticalOverhead));
  expect(bounds.nested!.minimumHeight).toBe(Math.ceil(12_000 * scale + verticalOverhead));
  expect(bounds.peer!.minimumHeight).toBe(Math.ceil(18_000 * scale + DOCK_STRIP_HEIGHT));
  expect(bounds.second!.minimumHeight).toBe(160);
});

it.each([4, 5])('keeps an equal inner split during width changes in a %i-row stack', async count => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1200);
  const ids = Array.from({ length: count - 1 }, (_, index) => `row-${index}`);
  const panels = ['first', 'peer', ...ids].map(id => panel(id));
  const layout = column(Array<number>(count).fill(100 / count), row([50, 50], group(['first']), group(['peer'])), ...ids.map(id => group([id])));
  const rows = Array<number>(count).fill(400);
  const view = mountWorkspace({ layout, panels, rows });
  await screen.findByRole('tab', { name: 'first' });
  const api = ready.mock.calls[0]![0];
  const widthOf = (id: string) => Number.parseFloat(api.getPanel(id)!.group.element.closest<HTMLElement>('.dv-view')!.style.width);
  for (const width of [1200, 1500, 1000]) {
    act(() => api.layout(width, count * 400 + (count - 1) * gap, true));
    expect.soft([widthOf('first'), widthOf('peer')]).toEqual(Array<number>(2).fill((width - gap) / 2));
  }
  expect(view.saved().layout.children[0].sizes).toEqual([50, 50]);
});

it('recovers committed row geometry after a queued stale native resize', async () => {
  const panels = ['first', 'second', 'third', 'fourth'].map(id => panel(id));
  const layout = column([25, 25, 25, 25], ...panels.map(item => group([item.id])));
  const rows = [300, 410, 280, 200];
  const view = mountWorkspace({ layout, panels, rows });
  await screen.findByRole('tab', { name: 'first' });
  vi.spyOn(HTMLElement.prototype, 'offsetParent', 'get').mockReturnValue(document.body);
  const api = ready.mock.calls[0]![0];
  const frames: FrameRequestCallback[] = [];
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => frames.push(callback));
  const deliverFrame = () => {
    act(() => { frames.splice(0).forEach(callback => callback(performance.now())); });
  };
  observer.resize(1210, 1208);
  fireEvent.keyDown(view.container.querySelector('[data-dock-row-separator="0"]')!, { key: 'End' });
  const committed = view.drawn();
  expect(view.saved().rows).toEqual([800, 410, 280, 200]);
  deliverFrame();
  expect(api.height).toBe(1208);
  expect(view.drawn()).not.toEqual(committed);
  observer.resize(1210, 1708);
  deliverFrame();
  expect(api.height).toBe(1708);
  expect(view.drawn()).toEqual(committed);
  expect(view.saved().rows).toEqual([800, 410, 280, 200]);
});

it('recovers committed row geometry after a native height underflow', async () => {
  const panels = ['first', 'second', 'third', 'fourth'].map(id => panel(id, 600));
  const layout = column([25, 25, 25, 25], ...panels.map(item => group([item.id])));
  const rows = [640, 640, 640, 640];
  const view = mountWorkspace({ layout, panels, rows });
  await screen.findByRole('tab', { name: 'first' });
  const api = ready.mock.calls[0]![0];
  const committed = view.drawn();
  act(() => api.layout(1200, 700, true));
  expect(view.drawn().every(px => px < 640)).toBe(true);
  act(() => api.layout(1200, 2578, true));
  expect(view.drawn()).toEqual(committed);
  expect(view.saved().rows).toEqual(rows);
});

it('fits the scaled panel bodies inside the rendered groups of a mixed capped row', async () => {
  const nested = column([65, 35], group(['first', 'tab']), group(['nested']));
  const layout = column([50, 50], row([50, 50], nested, group(['peer'])), group(['second']));
  const panels = [panel('first', 25_000.25), panel('tab', 9500), panel('nested', 12_000), panel('peer', 18_000), panel('second')];
  mountWorkspace({ layout, panels, rows: [20_000, 200] });
  await screen.findByRole('tab', { name: 'first' });
  const api = ready.mock.calls[0]![0];
  // At the largest feasible scale the lower body has 7,477px, plus its 40px strip and its 3px share of the vertical gap.
  const scale = 7477 / 12_000;
  for (const [id, minimum] of [['first', 19_960], ['nested', 12_000], ['peer', 18_000]] as const) {
    const body = api.getPanel(id)!.group.api.height - DOCK_STRIP_HEIGHT;
    expect.soft(body, id).toBeGreaterThanOrEqual(minimum * scale);
  }
});

it('skips floor allocation when only a preferred height changes', async () => {
  const panels = [panel('first'), panel('peer'), panel('second')];
  const view = mountWorkspace({ panels, rows: [300, 500] });
  await screen.findByRole('tab', { name: 'first' });
  const saved = view.saved();
  vi.mocked(resizeWorkspaceRows).mockClear();
  view.setPanels([{ ...panels[0]!, preferredHeight: 190 }, ...panels.slice(1)]);
  expect.soft(resizeWorkspaceRows).not.toHaveBeenCalled();
  expect(view.saved()).toEqual(saved);
});

it.each([
  { stack: 'capped', rows: [20_000, 200], panels: tallPanels },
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

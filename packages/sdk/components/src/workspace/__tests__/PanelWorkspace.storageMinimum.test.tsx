import { I18nProvider } from '@ap/kernel';
import { memoryStorage } from '@ap/kernel/testing';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Profiler } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { column, group, installResizeObserver, row } from '../../dock/__tests__/harness';
import { PanelWorkspace } from '../PanelWorkspace';
import { rowMinimumOf, withRowShares } from '../workspaceRows';
import { readWorkspaceState, writeWorkspaceState } from '../workspaceStorage';

const { dockEdit, dockMount, rebuild } = vi.hoisted(() => ({ dockEdit: vi.fn(), dockMount: vi.fn(), rebuild: vi.fn() }));
vi.mock('../../dock/DockLayout', async importOriginal => {
  const actual = await importOriginal<typeof import('../../dock/DockLayout')>();
  return { ...actual, DockLayoutBase: (props: Parameters<typeof actual.DockLayoutBase>[0]) => (
    <actual.DockLayoutBase {...props} onLayoutChange={next => { dockEdit(); props.onLayoutChange(next); }} />
  ) };
});
vi.mock('dockview-react', async importOriginal => {
  const actual = await importOriginal<typeof import('dockview-react')>();
  return { ...actual, DockviewReact: (props: Parameters<typeof actual.DockviewReact>[0]) => (
    <actual.DockviewReact {...props} onReady={event => {
      dockMount();
      const fromJSON = event.api.fromJSON.bind(event.api);
      event.api.fromJSON = (data, options) => { rebuild(); fromJSON(data, options); };
      props.onReady(event);
    }} />
  ) };
});

const key = 'storage-minimum';
const label = { ko: '작업 영역', en: 'Workspace' };
const viewportHeight = 800;
const stripHeight = 40;
const tallMinimums = [20_500, 25_000.25];
const storedRows = [20_000, 530];

let observer: ReturnType<typeof installResizeObserver>;
beforeEach(() => {
  vi.clearAllMocks();
  observer = installResizeObserver();
  observer.resize(1200, viewportHeight);
  vi.stubGlobal('innerHeight', viewportHeight);
});
afterEach(() => {
  cleanup();
  observer.restore();
  vi.unstubAllGlobals();
});

function mountWorkspace(minimum: number, options: { mode?: 'fit'; rows?: readonly number[]; sizes?: number[]; nested?: boolean; compact?: boolean } = {}) {
  const first = options.nested ? column([50, 50], group(['first']), group(['nested'])) : group(['first']);
  const layout = column(options.sizes ?? [97.4184, 2.5816], row([50, 50], first, group(['peer'])), group(['second']));
  const panelIds = options.nested ? ['first', 'nested', 'peer', 'second'] : ['first', 'peer', 'second'];
  const presets = [{ id: 'base', label, layout }];
  if (options.compact) presets.push({ id: 'compact', label, layout: column([50, 50], group(['first', 'peer']), group(['second'])) });
  const panels = panelIds.map(id => ({
    id, primary: id === 'first', title: { ko: id, en: id },
    minHeight: id === 'first' || id === 'nested' ? minimum - stripHeight : undefined,
    preferredHeight: id === 'second' && !options.rows ? 530 - stripHeight : undefined,
    render: () => <span>{id}</span>,
  }));
  const storage = memoryStorage();
  if (options.rows) {
    writeWorkspaceState(key, { v: 1, preset: 'base', layout: withRowShares(layout, options.rows), hidden: [], mode: 'stack', rows: [...options.rows] }, storage);
  }
  const write = vi.spyOn(storage, 'setItem');
  let firstCommitHasDock: boolean | undefined;
  const view = render(<I18nProvider>
    <Profiler id="workspace" onRender={(_, phase) => {
      if (phase === 'mount') firstCommitHasDock = document.querySelector('[data-workspace-dock] [data-dock-layout]') !== null;
    }}>
      <PanelWorkspace panels={panels} presets={presets} initialPreset="base" initialMode={options.mode} persistKey={key}
        compactPreset={options.compact ? 'compact' : undefined} label={label} persistence={{ key, storage }} />
    </Profiler>
  </I18nProvider>);
  const displayedHeights = () => Array.from(view.container.querySelectorAll<HTMLElement>(
    '[data-dock-rows-grid] > .dv-branch-node > .dv-split-view-container > .dv-view-container > .dv-view',
  ), track => Number.parseFloat(track.style.height));
  const displayedStackHeight = () => view.container.querySelector<HTMLElement>('[data-dock-rows]')?.style.getPropertyValue('--dock-rows-height');
  const preferredHeights = new Map(panels.flatMap(panel => panel.preferredHeight === undefined ? [] : [[panel.id, panel.preferredHeight] as const]));
  const rowMinimum = rowMinimumOf(new Map(panels.map(panel => [panel.id, panel])));
  const spec = { panelIds, primaryId: 'first', presets, initialPreset: 'base', preferredHeights, rowMinimum };
  const flushWrite = () => fireEvent(window, new Event('pagehide'));
  const expectStoredRows = (expected: number[]) => {
    flushWrite();
    const saved = storage.getItem(key)!;
    expect(JSON.parse(saved).rows).toEqual(expected);
    const restored = readWorkspaceState(key, spec, storage)!;
    expect(restored).toEqual(JSON.parse(saved));
    writeWorkspaceState(key, restored, storage);
    expect(JSON.stringify(readWorkspaceState(key, spec, storage))).toBe(JSON.stringify(restored));
  };
  return { ...view, firstCommitHasDock, displayedHeights, displayedStackHeight, expectStoredRows, flushWrite, write };
}

async function ordinaryGeometry(rows: number[], nested = false) {
  // The ordinary panel can keep these stored heights in a viewport that permits them.
  vi.stubGlobal('innerHeight', rows[0]);
  const control = mountWorkspace(200, { rows, nested });
  await screen.findByRole('tab', { name: 'first' });
  const heights = control.displayedHeights();
  control.expectStoredRows(rows);
  control.unmount();
  vi.stubGlobal('innerHeight', viewportHeight);
  return heights;
}

function expectDrawnRows(view: ReturnType<typeof mountWorkspace>, control: number[]) {
  const drawn = view.displayedHeights();
  expect.soft(drawn).toEqual(control);
  expect(drawn[1]).toBeGreaterThanOrEqual(200);
}

it.each([
  { name: 'an ordinary fresh stack', minimum: 200 },
  { name: 'fit mode with a capped declaration', minimum: 20_500, mode: 'fit' as const },
  { name: 'an ordinary compact workspace', minimum: 200, compact: true },
])('mounts Dockview on the first commit for $name', ({ minimum, mode, compact }) => {
  if (compact) observer.resize(800, viewportHeight);
  const view = mountWorkspace(minimum, { mode, compact });
  expect(view.firstCommitHasDock).toBe(true);
  if (compact) expect(view.container.querySelector('[data-workspace-compact]')).toBeInTheDocument();
});

it('mounts a capped fresh stack after a zero-height measurement leaves it rowless', async () => {
  vi.stubGlobal('innerHeight', 0);
  observer.resize(1200, 0);
  const view = mountWorkspace(20_500);
  await screen.findByRole('tab', { name: 'first' });
  expect(view.displayedStackHeight()).toBeUndefined();
  expect(dockMount).toHaveBeenCalledTimes(1);
});

it.each(tallMinimums)('matches the ordinary stack on a fresh mount with a %s px declared minimum', async minimum => {
  const control = await ordinaryGeometry(storedRows);
  const view = mountWorkspace(minimum);
  await screen.findByRole('tab', { name: 'first' });
  expect(view.displayedStackHeight()).toBe('20530px');
  expectDrawnRows(view, control);
  view.expectStoredRows(storedRows);
});

it.each(tallMinimums)('matches the ordinary stack when entering stack from fit with a %s px declared minimum', async minimum => {
  const control = await ordinaryGeometry(storedRows);
  const view = mountWorkspace(minimum, { mode: 'fit' });
  await screen.findByRole('tab', { name: 'first' });
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: '높이 방식' }));
  await user.click(await screen.findByRole('menuitemradio', { name: '아래로 쌓기' }));
  await waitFor(() => expect(view.displayedStackHeight()).toBe('20530px'));
  expectDrawnRows(view, control);
  view.expectStoredRows(storedRows);
});

it.each(tallMinimums)('matches the ordinary stack on restore and resize with a %s px declared minimum', async minimum => {
  const control = await ordinaryGeometry(storedRows);
  const resizedRows = [20_000, 554];
  const resizedControl = await ordinaryGeometry(resizedRows);
  const view = mountWorkspace(minimum, { rows: storedRows });
  await screen.findByRole('tab', { name: 'first' });
  expectDrawnRows(view, control);
  view.expectStoredRows(storedRows);

  const separator = view.container.querySelector('[data-dock-row-separator][aria-valuenow="530"]')!;
  fireEvent.keyDown(separator, { key: 'ArrowDown' });
  await waitFor(() => expect(view.displayedStackHeight()).toBe('20554px'));
  expectDrawnRows(view, resizedControl);
  view.expectStoredRows(resizedRows);
});

it.each(tallMinimums)('reports no edit or rebuild when an inner sash is pressed and released with a %s px declared minimum', async minimum => {
  const view = mountWorkspace(minimum, { rows: [20_000, 530] });
  await screen.findByRole('tab', { name: 'first' });
  const sash = view.container.querySelector('.dv-view .dv-sash')!;
  expect(sash).toBeInTheDocument();
  view.flushWrite();
  dockEdit.mockClear();
  rebuild.mockClear();
  view.write.mockClear();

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
  view.flushWrite();
  expect.soft(dockEdit).not.toHaveBeenCalled();
  expect.soft(rebuild).not.toHaveBeenCalled();
  expect(view.write).not.toHaveBeenCalled();
});

it('bounds the combined Dockview minimums of a nested vertical split', async () => {
  const control = await ordinaryGeometry(storedRows, true);
  const view = mountWorkspace(13_000, { rows: storedRows, nested: true });
  await screen.findByRole('tab', { name: 'nested' });
  expectDrawnRows(view, control);
  view.expectStoredRows(storedRows);
  const nestedTracks = view.container.querySelectorAll<HTMLElement>(
    '[data-dock-rows-grid] .dv-vertical .dv-vertical > .dv-view-container > .dv-view',
  );
  expect(nestedTracks).toHaveLength(2);
  const [first, second] = Array.from(nestedTracks, track => Number.parseFloat(track.style.height));
  expect(first! + second! + 6).toBe(control[0]);
});

it('keeps an ordinary stack at its existing shares and stored heights', async () => {
  const view = mountWorkspace(200, { rows: [300, 500], sizes: [37.5, 62.5] });
  await screen.findByRole('tab', { name: 'first' });
  // Dockview's ordinary 37.5/62.5 split rounds after placing its gap.
  expect(view.displayedHeights()).toEqual([300, 500]);
  view.expectStoredRows([300, 500]);
});

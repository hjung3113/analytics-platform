import { I18nProvider } from '@ap/kernel';
import { memoryStorage } from '@ap/kernel/testing';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { installResizeObserver } from '../../dock/__tests__/harness';
import { PanelWorkspace, type PanelWorkspaceLayout } from '../PanelWorkspace';
import { readWorkspaceState, writeWorkspaceState } from '../workspaceStorage';

const key = 'display-geometry';
const label = { ko: '작업 영역', en: 'Workspace' };
const group = (id: string): PanelWorkspaceLayout => ({ type: 'group', panels: [id], active: id });
const viewportHeight = 800;
const stripHeight = 40;

let observer: ReturnType<typeof installResizeObserver>;
beforeEach(() => {
  observer = installResizeObserver();
  observer.resize(1200, viewportHeight);
  vi.stubGlobal('innerHeight', viewportHeight);
});
afterEach(() => {
  cleanup();
  observer.restore();
  vi.unstubAllGlobals();
});

function mountStack(firstRowMinimum: number, rows: number[], sizes: number[]) {
  const panelIds = rows.length === 1 ? ['first'] : ['first', 'second'];
  const layout: PanelWorkspaceLayout = rows.length === 1 ? group('first') : {
    type: 'branch', dir: 'column', sizes, children: panelIds.map(group),
  };
  const presets = [{ id: 'base', label, layout }];
  const panels = panelIds.map(id => ({
    id, primary: id === 'first', title: { ko: id, en: id }, minHeight: id === 'first' ? firstRowMinimum - stripHeight : undefined,
    render: () => <span>{id}</span>,
  }));
  const storage = memoryStorage();
  const state = { v: 1, preset: 'base', layout, hidden: [], mode: 'stack', rows } as const;
  storage.setItem(key, JSON.stringify(state));

  const view = render(<I18nProvider>
    <PanelWorkspace panels={panels} presets={presets} initialPreset="base" persistKey={key}
      label={label} persistence={{ key, storage }} />
  </I18nProvider>);
  const displayedHeights = () => panelIds.map(id => {
    const tab = view.container.querySelector(`[role="tab"][data-tab-panel-id="${id}"]`);
    const row = tab?.closest<HTMLElement>('.dv-view');
    // Dockview sets this height itself. jsdom does not compute the rendered box.
    return Number.parseFloat(row?.style.height ?? '');
  });
  return { ...view, displayedHeights, storage, state, spec: { panelIds, primaryId: 'first', presets, initialPreset: 'base' } };
}

it.each([20_500, 25_000.25])('displays at least the %s px row minimum without growing its sibling or persisting display shares', async minimum => {
  const { container, displayedHeights, storage, state, spec } = mountStack(minimum, [20_000, 530], [97.4184, 2.5816]);
  await waitFor(() => expect(displayedHeights().every(Number.isFinite)).toBe(true));
  const [first, second] = displayedHeights();
  expect.soft(first).toBeGreaterThanOrEqual(minimum);
  expect.soft(second).toBeGreaterThanOrEqual(527);
  expect.soft(second).toBeLessThanOrEqual(530);

  // Flush both sash edits so the final assertions read an actual workspace write.
  const siblingSash = (height: number) => container.querySelector(`[data-dock-row-separator][aria-valuenow="${height}"]`)!;
  fireEvent.keyDown(siblingSash(530), { key: 'ArrowDown' });
  fireEvent(window, new Event('pagehide'));
  expect(JSON.parse(storage.getItem(key)!).rows).toEqual([20_000, 554]);
  fireEvent.keyDown(siblingSash(554), { key: 'ArrowUp' });
  fireEvent(window, new Event('pagehide'));
  expect(JSON.parse(storage.getItem(key)!)).toEqual(state);
  const restored = readWorkspaceState(key, spec, storage)!;
  expect(restored.rows).toEqual([20_000, 530]);
  expect(restored.layout).toEqual(state.layout);
  writeWorkspaceState(key, restored, storage);
  expect(JSON.stringify(readWorkspaceState(key, spec, storage))).toBe(JSON.stringify(restored));
});

it('keeps ordinary stack geometry at the stored shares', async () => {
  const { displayedHeights } = mountStack(200, [300, 500], [37.5, 62.5]);
  // The stored 37.5/62.5 split yields these heights after Dockview places its gap.
  await waitFor(() => expect(displayedHeights()).toEqual([299, 501]));
});

it('gives a single tall row the entire effective height', async () => {
  const { container, getByRole } = mountStack(20_500, [20_000], []);
  await waitFor(() => expect(getByRole('tab', { name: 'first' })).toBeInTheDocument());
  expect(container.querySelector('[data-dock-rows]')).toHaveStyle('--dock-rows-box: 20500px');
});

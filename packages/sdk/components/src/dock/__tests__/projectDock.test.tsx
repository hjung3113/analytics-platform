import { afterEach, expect, it, vi } from 'vitest';
import { panelOrder, projectDock } from '..';
import type { DockPlace } from '../dockTypes';
import { DOCK_GAP } from '../layoutGeometry';
import { drawnBounds } from './drawnBounds';
import { column, group, installResizeObserver, mountDock, row } from './harness';
import { waitFor } from '@testing-library/react';

const box = { width: 900, height: 600 };
const minPanelSize = { width: 120, height: 80 };
const a = group(['a']);
const b = group(['b']);
const c = group(['c']);
const grouped = row([40, 60], group(['a', 'b'], 'b'), c);

afterEach(() => vi.restoreAllMocks());

it.each([
  { name: 'row', tree: row([30, 30, 40], a, b, c), width: 360 },
  { name: 'row in a column', tree: column([50, 50], row([50, 50], a, b), c), width: 240 },
  { name: 'column in a row', tree: row([50, 50], a, column([50, 50], b, c)), width: 240 },
  { name: 'stacked', tree: row([30, 30, 40], a, b, c), narrow: true, width: 180 },
  { name: 'maximized', tree: row([30, 30, 40], a, b, c), maximizedPanelId: 'c', width: 180 },
])('fits external places in the projected width for $name', ({ tree, width, narrow, maximizedPanelId }) => {
  const projection = projectDock(tree, { box: { ...box, width: 180 }, minPanelSize, fitWidth: true, narrow, maximizedPanelId });
  expect(projection.width).toBe(width);
  const right = Math.max(...projection.places.flatMap(({ box }) => box ? [box.left + box.width] : []));
  expect(right).toBeLessThanOrEqual(width);
});

it('keeps the boxes of a row that already fits', () => {
  const projection = projectDock(row([40, 60], a, b), { box, minPanelSize, fitWidth: true });
  expect(projection.places.map(place => place.box)).toEqual([
    { left: 0, top: 0, width: 356, height: 600 },
    { left: 364, top: 0, width: 536, height: 600 },
  ]);
  expect(projection.width).toBe(box.width);
});

it('keeps the outer row’s nested row within the floor gap at minimum width', () => {
  const d = group(['d']);
  const tree = row([50, 50], a, column([50, 50], row([50, 50], b, c), d));
  const projection = projectDock(tree, { box: { ...box, width: 180 }, minPanelSize, fitWidth: true });
  const right = Math.max(...projection.places.flatMap(({ box }) => box ? [box.left + box.width] : []));
  expect(projection.width).toBe(360);
  expect(right - projection.width).toBeGreaterThan(0);
  expect(right - projection.width).toBeLessThanOrEqual(DOCK_GAP);
});

it.each([
  { name: 'row', tree: row([40, 60], a, b), panelIds: ['a', 'b'] },
  { name: 'column', tree: column([40, 60], a, b), panelIds: ['a', 'b'] },
  { name: 'nested', tree: row([10, 90], a, column([60, 40], b, c)), panelIds: ['a', 'b', 'c'] },
  { name: 'grouped', tree: grouped, panelIds: ['a', 'b', 'c'] },
  { name: 'maximized', tree: grouped, panelIds: ['a', 'b', 'c'], maximizedPanelId: 'a' },
  { name: 'narrow', tree: grouped, panelIds: ['c', 'b', 'a'], maximizedPanelId: 'c', narrow: true, currentPanelId: 'a' },
])('matches the external places of the real dock for $name', async ({ tree, panelIds, narrow, maximizedPanelId, currentPanelId }) => {
  const projection = projectDock(tree, { box, minPanelSize, panelIds, narrow, maximizedPanelId, currentPanelId });
  const observer = installResizeObserver();
  // Resolve the CSS track lengths independently of measureDock. jsdom needs the strip and border insets supplied as well.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const frame = this.closest<HTMLElement>('[data-dock-group]');
    if (frame?.hidden) return new DOMRect();
    if (frame && (this === frame || this.classList.contains('dv-content-container'))) {
      const { x, y, width, height } = drawnBounds(frame, box.width, box.height);
      return this === frame ? new DOMRect(x + 13, y + 17, width, height)
        : new DOMRect(x + 14, y + 58, width - 2, height - 42);
    }
    return new DOMRect(13, 17, box.width, box.height);
  });
  const onPlaces = vi.fn<(places: readonly DockPlace[]) => void>();
  try {
    mountDock({ layout: tree, ids: panelIds, maximized: maximizedPanelId, props: {
      narrow, currentPanelId, minPanelSize, outside: { elementId: id => id, onPlaces },
    } });
    await waitFor(() => expect(onPlaces).toHaveBeenCalled());
    const reported = onPlaces.mock.lastCall![0];
    expect(panelOrder(projection.tree)).toEqual(reported.map(place => place.panelId));
    expect(new Set(reported.filter(place => place.visible).map(place => place.panelId))).toEqual(projection.visible);
    expect(reported.map(({ panelId, visible, lone }) => ({ panelId, visible, lone }))).toEqual(
      projection.places.map(({ panelId, visible, lone }) => ({ panelId, visible, lone })),
    );
    for (const { panelId, box: expected } of projection.places) {
      if (expected) expect(reported.find(place => place.panelId === panelId)).toMatchObject(expected);
    }
  } finally {
    observer.restore();
  }
});

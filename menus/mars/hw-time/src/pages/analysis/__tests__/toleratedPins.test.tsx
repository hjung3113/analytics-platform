// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildQuery, type MenuView, type PanelInstance } from '@ap/contracts';
import { usePlatform } from '@ap/kernel';
import { createFakeSavedViewStore, memoryStorage, testSavedView, useSavedViews, type SavedViews } from '@ap/kernel/testing';
import { answer, renderOverview, requests, settle } from '../test-support';

const config = () => JSON.parse(screen.getByTestId('workspace').getAttribute('data-config')!);
const tree = () => screen.getByRole('tree', { name: '계층' });
const visiblePinsInSearch = () => new URLSearchParams(window.location.search).getAll('pins');
const warningButton = () => screen.queryByRole('button', { name: /초기화|복구|지우기/ });
const makeInstance = (panel: string): PanelInstance => ({ id: panel, source: { kind: 'declared', panel }, inputs: [], outputs: [] });

let layoutStorage: Storage;
let sessionStore: Storage;
let setItemSpy: ReturnType<typeof vi.spyOn>;
let removeItemSpy: ReturnType<typeof vi.spyOn>;
let clearSpy: ReturnType<typeof vi.spyOn>;
let sessionSetSpy: ReturnType<typeof vi.spyOn>;
const expectNoWorkspaceStorageWrite = ({ selectedView = false } = {}) => {
  // Kernel navigation writes only recent-menu/last-scope/usage/space-last entries (plus main-selected on explicit Open);
  // assert no workspace layout or pin value is written to localStorage or sessionStorage on passive open.
  const localCalls = setItemSpy.mock.calls as [string, string][];
  const sessionCalls = sessionSetSpy.mock.calls as [string, string][];
  expect(localCalls.filter(([key]) => key !== 'platform:recent:u1' && key !== 'platform:lastScope:u1')).toEqual([]);
  const allowedSessionKeys = new Set([
    'platform:usageSession',
    'platform:space-last:u1',
    ...(selectedView ? ['platform:saved-view:main-selected:v2:["u1","hw-time"]'] : []),
  ]);
  expect(sessionCalls.filter(([key]) => !allowedSessionKeys.has(key))).toEqual([]);
  for (const [, value] of [...localCalls, ...sessionCalls]) {
    expect(value).not.toContain('motion-distribution');
    expect(value).not.toContain('motion-equipment');
  }
  expect(removeItemSpy).not.toHaveBeenCalled();
  expect(clearSpy).not.toHaveBeenCalled();
};

beforeEach(() => {
  requests.length = 0;
  layoutStorage = memoryStorage();
  sessionStore = memoryStorage();
  setItemSpy = vi.spyOn(layoutStorage, 'setItem');
  removeItemSpy = vi.spyOn(layoutStorage, 'removeItem');
  clearSpy = vi.spyOn(layoutStorage, 'clear');
  sessionSetSpy = vi.spyOn(sessionStore, 'setItem');
  vi.stubGlobal('localStorage', layoutStorage);
  vi.stubGlobal('sessionStorage', sessionStore);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

describe('HW Time tolerated future pins (#4493 slice 4)', () => {
  let views: SavedViews;
  let observedPins: readonly string[];
  let observedQuery: string;

  function Probe() {
    const platform = usePlatform();
    views = useSavedViews();
    observedPins = platform.pageParams('pins');
    observedQuery = buildQuery(platform.global, platform.page);
    return null;
  }

  it.each([
    ['motion-distribution alone', ['motion-distribution'], ['tree', 'current']],
    ['motion-equipment alone', ['motion-equipment'], ['tree', 'current']],
    ['both together', ['motion-distribution', 'motion-equipment'], ['tree', 'current']],
    ['with known pins preserving order', ['donut', 'motion-distribution', 'motion-equipment'], ['tree', 'current', 'donut']],
  ])('accepts %s passively without warning, panel additions or storage writes', async (_label, pins, expectedIds) => {
    const query = pins.map(id => `&pins=${id}`).join('');
    await renderOverview(query, answer, { children: <Probe /> });

    expect(warningButton()).toBeNull();
    expect(tree()).toBeTruthy();
    expect(within(tree()).getByText('PM')).toBeTruthy();
    // `pins` is a hidden page key, so the kernel holds it off `window.location.search` and exposes it through `platform.page`.
    expect(visiblePinsInSearch()).toEqual([]);
    expect(observedPins).toEqual(pins);
    expect(new URLSearchParams(observedQuery).getAll('pins')).toEqual(pins);
    expect(config().ids).toEqual(expectedIds);
    expect(screen.queryByRole('button', { name: 'pin motion-distribution' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'pin motion-equipment' })).toBeNull();
    expectNoWorkspaceStorageWrite();

    // Hierarchy remains interactive.
    fireEvent.click(within(tree()).getAllByText('PM', { exact: true })[0]!);
    await settle();
    expect(new URLSearchParams(window.location.search).get('moduleType')).toBe('PM');
    expect(observedPins).toEqual(pins);
    expect(new URLSearchParams(observedQuery).getAll('pins')).toEqual(pins);
  });

  it('keeps tolerated pins on passive open and Save even when matching declared nodes exist in the saved view', async () => {
    const futureView = testSavedView({
      id: 'future',
      kind: 'menu-view',
      menuId: 'hw-time',
      menuSchemaVersion: 1,
      savedScopeId: 'MEM',
      context: { roomNames: ['PHOTO'], from: '2026-09-19T09:00:00', to: '2026-09-26T09:00:00' },
      page: [['pins', 'donut'], ['pins', 'motion-distribution'], ['pins', 'motion-equipment']],
      chartOptions: {},
      layout: null,
      panels: {
        version: 1,
        instances: [makeInstance('donut'), makeInstance('motion-distribution'), makeInstance('motion-equipment')],
      },
    });
    const store = createFakeSavedViewStore([futureView]);
    await renderOverview('', answer, { savedViews: store, children: <Probe /> });
    await waitFor(() => expect(views.status).toBe('ready'));

    await act(async () => {
      expect(await views.select('future')).toMatchObject({ ok: true });
    });
    await settle();

    expect(warningButton()).toBeNull();
    expect(tree()).toBeTruthy();
    expect(observedPins).toEqual(['donut', 'motion-distribution', 'motion-equipment']);
    expect(new URLSearchParams(observedQuery).getAll('pins')).toEqual(['donut', 'motion-distribution', 'motion-equipment']);
    expect(config().ids).toEqual(['tree', 'current', 'donut', 'saved-instance-motion-distribution', 'saved-instance-motion-equipment']);
    expectNoWorkspaceStorageWrite({ selectedView: true });

    const saved = await act(() => views.saveAs({ name: 'Roundtrip', kind: 'menu-view' }));
    if (!saved.ok) throw new Error('Failed to save view');
    const savedPage = (saved.value.view as MenuView).page;
    expect(Array.isArray(savedPage)).toBe(true);
    expect(Array.isArray(savedPage) ? savedPage.filter(([key]) => key === 'pins') : []).toEqual([
      ['pins', 'donut'],
      ['pins', 'motion-distribution'],
      ['pins', 'motion-equipment'],
    ]);
  });

  it('writes no workspace layout storage with the real PanelWorkspace on passive open', async () => {
    await renderOverview('&pins=donut&pins=motion-distribution&pins=motion-equipment', answer, { children: <Probe />, realWorkspace: true });

    expect(warningButton()).toBeNull();
    expect(tree()).toBeTruthy();
    expect(observedPins).toEqual(['donut', 'motion-distribution', 'motion-equipment']);
    expect(new URLSearchParams(observedQuery).getAll('pins')).toEqual(['donut', 'motion-distribution', 'motion-equipment']);
    expectNoWorkspaceStorageWrite();
  });

  it('still cleans up genuine stale pins from saved views without dropping tolerated ones', async () => {
    const mixedView = testSavedView({
      id: 'mixed',
      kind: 'menu-view',
      menuId: 'hw-time',
      menuSchemaVersion: 1,
      savedScopeId: 'MEM',
      context: { roomNames: ['PHOTO'], from: '2026-09-19T09:00:00', to: '2026-09-26T09:00:00' },
      page: [['pins', 'retired'], ['pins', 'donut'], ['pins', 'motion-distribution'], ['pins', 'motion-equipment']],
      chartOptions: {},
      layout: null,
      panels: {
        version: 1,
        instances: [makeInstance('retired'), makeInstance('donut'), makeInstance('motion-distribution'), makeInstance('motion-equipment')],
      },
    });
    const store = createFakeSavedViewStore([mixedView]);
    await renderOverview('', answer, { savedViews: store, children: <Probe /> });
    await waitFor(() => expect(views.status).toBe('ready'));

    await act(async () => {
      expect(await views.select('mixed')).toMatchObject({ ok: true });
    });
    await settle();

    expect(warningButton()).toBeNull();
    expect(observedPins).toEqual(['donut', 'motion-distribution', 'motion-equipment']);
    expect(new URLSearchParams(observedQuery).getAll('pins')).toEqual(['donut', 'motion-distribution', 'motion-equipment']);
    expect(observedPins).not.toContain('retired');
  });

  it.each([
    ['unknown alone', '&pins=unknown-panel'],
    ['unknown beside tolerated value', '&pins=motion-distribution&pins=unknown-panel'],
    ['unknown beside known and both tolerated values', '&pins=donut&pins=motion-distribution&pins=motion-equipment&pins=unknown-panel'],
  ])('still warns and blocks reads for %s, and recovery clears pins', async (_label, query) => {
    await renderOverview(query, answer, { waitForData: false, children: <Probe /> });

    const recover = warningButton();
    expect(recover).toBeTruthy();
    expect(requests).toHaveLength(0);
    // The warning names the unknown value, never a tolerated one.
    expect(document.body.textContent).toContain('unknown-panel');
    expect(document.body.textContent).not.toMatch(/“motion-(distribution|equipment)”/);

    fireEvent.click(recover!);
    await settle();
    expect(observedPins).toEqual([]);
    expect(visiblePinsInSearch()).toEqual([]);
  });

  it('drops hidden future pins and keeps known ones when the user toggles a known pin', async () => {
    await renderOverview('&pins=donut&pins=motion-distribution&pins=motion-equipment', answer, { children: <Probe /> });
    expect(observedPins).toEqual(['donut', 'motion-distribution', 'motion-equipment']);
    expect(config().pins.donut).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'pin donut' }));
    await settle();
    expect(observedPins).toEqual([]);
    expect(new URLSearchParams(observedQuery).getAll('pins')).toEqual([]);
  });

  it('keeps other known pins and drops hidden future pins on unpin toggle', async () => {
    await renderOverview('&pins=donut&pins=pareto&pins=motion-distribution&pins=motion-equipment', answer, { children: <Probe /> });
    expect(observedPins).toEqual(['donut', 'pareto', 'motion-distribution', 'motion-equipment']);

    fireEvent.click(screen.getByRole('button', { name: 'pin donut' }));
    await settle();
    expect(observedPins).toEqual(['pareto']);
    expect(new URLSearchParams(observedQuery).getAll('pins')).toEqual(['pareto']);
  });
});

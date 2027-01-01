// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { usePlatform } from '@ap/kernel';
import { createFakeSavedViewStore, memoryStorage, testSavedView, testSession, useSavedViews, type SavedViews } from '@ap/kernel/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MOTION_EQUIPMENT_KEY } from '../../../endpoints';
import { answer, renderOverview, settle } from '../test-support';

await vi.hoisted(async () => { (await import('@ap/components/testing/engines')).mockEchartsCanvas(); });

const step = '&moduleType=PM&drillMotion=Chuck&drillModule=PM1';
const baseContext = { roomNames: ['PHOTO'], from: '2026-09-19T09:00:00', to: '2026-09-26T09:00:00' };
const basePage: [string, string][] = [['moduleType', 'PM'], ['drillMotion', 'Chuck'], ['drillModule', 'PM1']];

const makeView = (id: string, over: Partial<Parameters<typeof testSavedView>[0]> = {}) => testSavedView({
  id, name: id, kind: 'menu-view', menuId: 'hw-time', menuSchemaVersion: 1, savedScopeId: 'MEM',
  context: baseContext, page: basePage, chartOptions: {}, layout: null, panels: null,
  ...over,
});

let views: SavedViews;
function Controls() {
  views = useSavedViews();
  const { setPage, setGlobal } = usePlatform();
  return <>
    <output data-testid="saved-view">{`${views.status}:${views.selected?.view.id ?? ''}:${views.state.modified}`}</output>
    <button onClick={() => setPage({ [MOTION_EQUIPMENT_KEY]: ['PHOTO0105'] })}>Pick PHOTO0105</button>
    <button onClick={() => setPage({ [MOTION_EQUIPMENT_KEY]: ['PHOTO0103'] })}>Pick PHOTO0103</button>
    <button onClick={() => setPage({ [MOTION_EQUIPMENT_KEY]: ['FDRY0101'] })}>Pick FDRY0101</button>
    <button onClick={() => setGlobal({ from: '2026-09-20T09:00:00' })}>Change period</button>
    <button onClick={() => setGlobal({ scopeId: 'FDRY', roomNames: ['PHOTO'] })}>Switch to FDRY</button>
  </>;
}

const pickedEquipment = () => new URLSearchParams(window.location.search).getAll(MOTION_EQUIPMENT_KEY);
const summary = () => screen.getByRole('region', { name: '분석 선택 요약' });
const CLEARED_NOTICE = '설비 선택 해제 · 조회 조건에 맞는 설비 전체';

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  HTMLElement.prototype.scrollIntoView ??= vi.fn();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

async function waitReady() {
  await waitFor(() => expect(views.status).toBe('ready'));
  await settle();
}

async function openView(id: string) {
  const outcome = await act(() => views.select(id));
  await settle();
  return outcome;
}

it('saves picked equipment in a menu view and restores it when opened', async () => {
  const store = createFakeSavedViewStore([makeView('old')]);
  await renderOverview(step, answer, { savedViews: store, children: <Controls /> });
  await waitReady();
  fireEvent.click(screen.getByRole('button', { name: 'Pick PHOTO0105' }));
  await waitFor(() => expect(pickedEquipment()).toEqual(['PHOTO0105']));
  const saved = await act(() => views.saveAs({ name: 'With equipment', kind: 'menu-view' }));
  expect(saved.ok).toBe(true);
  if (!saved.ok || saved.value.view.kind !== 'menu-view') throw new Error('expected menu-view');
  expect(saved.value.view.page).toContainEqual([MOTION_EQUIPMENT_KEY, 'PHOTO0105']);
  await openView('old');
  expect(pickedEquipment()).toEqual([]);
  await openView(saved.value.view.id);
  await waitFor(() => expect(pickedEquipment()).toEqual(['PHOTO0105']));
  expect(summary().textContent).toContain('PHOTO0105');
  expect(summary().textContent).not.toContain(CLEARED_NOTICE);
  expect(views.state.modified).toBe(false);
});

it('old view without equipment clears the pick, shows the notice, and clears the notice on subsequent actions', async () => {
  const store = createFakeSavedViewStore([makeView('oldA'), makeView('oldB')]);
  await renderOverview(`${step}&${MOTION_EQUIPMENT_KEY}=PHOTO0105`, answer, { savedViews: store, children: <Controls /> });
  await waitReady();
  expect(pickedEquipment()).toEqual(['PHOTO0105']);
  await openView('oldA');
  await waitFor(() => expect(pickedEquipment()).toEqual([]));
  expect(summary().textContent).toContain(CLEARED_NOTICE);

  // Picking equipment clears the notice.
  fireEvent.click(screen.getByRole('button', { name: 'Pick PHOTO0103' }));
  await waitFor(() => expect(pickedEquipment()).toEqual(['PHOTO0103']));
  expect(summary().textContent).not.toContain(CLEARED_NOTICE);

  // Re-opening old view clears again and shows the notice; opening another view without a pick clears the notice.
  await openView('oldA');
  await waitFor(() => expect(pickedEquipment()).toEqual([]));
  expect(summary().textContent).toContain(CLEARED_NOTICE);
  await openView('oldB');
  expect(summary().textContent).not.toContain(CLEARED_NOTICE);

  // Changing conditions clears the notice.
  fireEvent.click(screen.getByRole('button', { name: 'Pick PHOTO0105' }));
  await waitFor(() => expect(pickedEquipment()).toEqual(['PHOTO0105']));
  await openView('oldA');
  expect(summary().textContent).toContain(CLEARED_NOTICE);
  fireEvent.click(screen.getByRole('button', { name: 'Change period' }));
  await settle();
  expect(summary().textContent).not.toContain(CLEARED_NOTICE);

  // Drill step clears the notice.
  fireEvent.click(screen.getByRole('button', { name: 'Pick PHOTO0105' }));
  await waitFor(() => expect(pickedEquipment()).toEqual(['PHOTO0105']));
  await openView('oldA');
  expect(summary().textContent).toContain(CLEARED_NOTICE);
  fireEvent.click(screen.getByRole('button', { name: 'Motion: Chuck' }));
  await settle();
  expect(summary().textContent).not.toContain(CLEARED_NOTICE);
});

it('old view with nothing picked before says nothing', async () => {
  const store = createFakeSavedViewStore([makeView('old')]);
  await renderOverview(step, answer, { savedViews: store, children: <Controls /> });
  await waitReady();
  expect(pickedEquipment()).toEqual([]);
  await openView('old');
  expect(pickedEquipment()).toEqual([]);
  expect(summary().textContent).not.toContain(CLEARED_NOTICE);
});

it('reload on an old view says nothing', async () => {
  const store = createFakeSavedViewStore([makeView('old')]);
  const storage = memoryStorage();
  vi.stubGlobal('sessionStorage', storage);
  await renderOverview(`${step}&${MOTION_EQUIPMENT_KEY}=PHOTO0105`, answer, { savedViews: store, children: <Controls /> });
  await waitReady();
  await openView('old');
  expect(summary().textContent).toContain(CLEARED_NOTICE);
  cleanup();
  // Remount at the same URL with the same sessionStorage (simulating reload).
  await renderOverview(step, answer, { savedViews: store, children: <Controls /> });
  await waitReady();
  expect(views.selected?.view.id).toBe('old');
  expect(summary().textContent).not.toContain(CLEARED_NOTICE);
});

it('failed opening keeps the pick and says nothing', async () => {
  const store = createFakeSavedViewStore([makeView('stale', { menuSchemaVersion: 99 })]);
  await renderOverview(`${step}&${MOTION_EQUIPMENT_KEY}=PHOTO0105`, answer, { savedViews: store, children: <Controls /> });
  await waitReady();
  const outcome = await openView('stale');
  expect(outcome).toEqual({ ok: false, reason: 'stale-schema' });
  expect(pickedEquipment()).toEqual(['PHOTO0105']);
  expect(summary().textContent).not.toContain(CLEARED_NOTICE);
});

it('changing equipment marks the view as modified and revert brings it back', async () => {
  const withEq = makeView('with-eq', { page: [...basePage, [MOTION_EQUIPMENT_KEY, 'PHOTO0105']] });
  const store = createFakeSavedViewStore([withEq]);
  await renderOverview(step, answer, { savedViews: store, children: <Controls /> });
  await waitReady();
  await openView('with-eq');
  await waitFor(() => expect(pickedEquipment()).toEqual(['PHOTO0105']));
  expect(views.state.modified).toBe(false);

  fireEvent.click(screen.getByRole('button', { name: 'Pick PHOTO0103' }));
  await waitFor(() => expect(pickedEquipment()).toEqual(['PHOTO0103']));
  expect(views.state.modified).toBe(true);

  await act(() => views.revertToSaved());
  await settle();
  expect(pickedEquipment()).toEqual(['PHOTO0105']);
  expect(views.state.modified).toBe(false);
});

it('Rule 4a: saved equipment outside the conditions population is not silently replaced and tells why', async () => {
  const outOfPop = makeView('out-of-pop', { page: [...basePage, [MOTION_EQUIPMENT_KEY, 'ETCH0101']] });
  const store = createFakeSavedViewStore([outOfPop]);
  await renderOverview(step, answer, { savedViews: store, children: <Controls /> });
  await waitReady();
  await openView('out-of-pop');
  await waitFor(() => expect(pickedEquipment()).toEqual(['ETCH0101']));
  await waitFor(() => expect(summary().textContent).toContain('선택한 설비 중 현재 조건에 해당하지 않는 설비가 있습니다.'));
  expect(summary().textContent).not.toContain('PHOTO0103');
  expect(summary().textContent).not.toContain('PHOTO0105');
});

it('Rule 4b: view saved in another Scope drops Site-bound equipment, reports scopeExcluded, stays unmodified, and reverts cleanly', async () => {
  const memView = makeView('mem-eq', { savedScopeId: 'MEM', page: [...basePage, [MOTION_EQUIPMENT_KEY, 'PHOTO0105']] });
  const store = createFakeSavedViewStore([memView]);
  const multiScopeSession = testSession(['analytics:view', 'platform:view'], {
    scopes: [
      { id: 'MEM', label: 'MEM', grantedRooms: 4, totalRooms: 4 },
      { id: 'FDRY', label: 'FDRY', grantedRooms: 4, totalRooms: 4 },
    ],
  });
  await renderOverview(step, answer, {
    savedViews: store,
    children: <Controls />,
    sessionAdapter: { session: () => multiScopeSession, subscribe: () => () => {} },
  });
  await waitReady();
  fireEvent.click(screen.getByRole('button', { name: 'Switch to FDRY' }));
  await waitFor(() => expect(new URLSearchParams(window.location.search).get('scopeId')).toBe('FDRY'));
  await settle();

  const outcome = await openView('mem-eq');
  expect(outcome.ok).toBe(true);
  if (outcome.ok) expect(outcome.excludedByScope).toContain(MOTION_EQUIPMENT_KEY);
  expect(pickedEquipment()).toEqual([]);
  expect(views.scopeExcluded?.keys).toContain(MOTION_EQUIPMENT_KEY);
  expect(views.state.modified).toBe(false);

  // Picking FDRY equipment marks modified; reverting clears it back and stays unmodified.
  fireEvent.click(screen.getByRole('button', { name: 'Pick FDRY0101' }));
  await waitFor(() => expect(pickedEquipment()).toEqual(['FDRY0101']));
  expect(views.state.modified).toBe(true);

  await act(() => views.revertToSaved());
  await settle();
  expect(pickedEquipment()).toEqual([]);
  expect(views.state.modified).toBe(false);
  expect(views.scopeExcluded?.keys).toContain(MOTION_EQUIPMENT_KEY);
});

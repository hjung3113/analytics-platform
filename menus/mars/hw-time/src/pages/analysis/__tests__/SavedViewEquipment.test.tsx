// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { usePlatform, useUnsavedGuard } from '@ap/kernel';
import { createFakeSavedViewStore, memoryStorage, testSavedView, testSession, useLeaveRequest, useSavedViews, type SavedViews } from '@ap/kernel/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ApiResponse, MenuQuery } from '@ap/contracts';
import { MOTION_EQUIPMENT_KEY, type HwTimeRunSelection, type HwTimeRuns } from '../../../endpoints';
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
    <button onClick={() => setPage({ [MOTION_EQUIPMENT_KEY]: null })}>Unpick</button>
    <button onClick={() => setGlobal({ scopeId: 'FDRY', roomNames: ['PHOTO'] })}>Switch to FDRY</button>
    <button onClick={() => setPage({ module: ['~none'] }, { replace: true })}>Uncheck modules</button>
    <button onClick={() => setPage({ module: null }, { replace: true })}>Check all modules</button>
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

it('old view without equipment clears the pick, shows the notice, and a new pick or another opening ends it', async () => {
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

it('reload on an old view with a pick in the address keeps the pick and says nothing', async () => {
  const store = createFakeSavedViewStore([makeView('old')]);
  const storage = memoryStorage();
  vi.stubGlobal('sessionStorage', storage);
  await renderOverview(`${step}&${MOTION_EQUIPMENT_KEY}=PHOTO0105`, answer, { savedViews: store, children: <Controls /> });
  await waitReady();
  await openView('old');
  expect(summary().textContent).toContain(CLEARED_NOTICE);
  const keptSelected = storage.getItem('platform:saved-view:main-selected:v2:["u1","hw-time"]');
  expect(keptSelected).toBe('old');
  cleanup();
  // Remount at an address carrying a pick while sessionStorage still holds the old view ID.
  await renderOverview(`${step}&${MOTION_EQUIPMENT_KEY}=PHOTO0105`, answer, { savedViews: store, children: <Controls /> });
  await waitReady();
  expect(pickedEquipment()).toEqual(['PHOTO0105']);
  expect(summary().textContent).toContain('PHOTO0105');
  expect(summary().textContent).not.toContain(CLEARED_NOTICE);
  cleanup();
  // Also remount at the cleared address with the old view selected: stays silent.
  storage.setItem('platform:saved-view:main-selected:v2:["u1","hw-time"]', 'old');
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

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(r => { resolve = r; });
  return { promise, resolve };
}

it('C2: old view with a retired panel pin keeps the clear notice across automatic pin cleanup and delayed hierarchy', async () => {
  const retiredView = makeView('old-retired-pin', {
    context: { roomNames: ['PHOTO'], from: '2026-09-20T09:00:00', to: '2026-09-26T09:00:00' },
    page: [...basePage, ['pins', 'retired']],
    panels: { version: 1, instances: [{ id: 'retired', source: { kind: 'declared', panel: 'retired' }, inputs: [], outputs: [] }] },
  });
  const store = createFakeSavedViewStore([retiredView]);
  let holdNextHierarchy = false;
  const heldHierarchy = deferred<ApiResponse<unknown>>();
  const respond = (request: MenuQuery): ApiResponse<unknown> | Promise<ApiResponse<unknown>> => {
    if (request.endpoint === 'hwTime.hierarchy' && holdNextHierarchy) {
      holdNextHierarchy = false;
      return heldHierarchy.promise;
    }
    return answer(request);
  };
  await renderOverview(`${step}&${MOTION_EQUIPMENT_KEY}=PHOTO0105`, respond, { savedViews: store, children: <Controls /> });
  await waitReady();
  expect(pickedEquipment()).toEqual(['PHOTO0105']);

  holdNextHierarchy = true;
  await act(() => views.select('old-retired-pin'));
  // Wait for the retired pin normalizer to strip `pins=retired` while hierarchy is still pending.
  await waitFor(() => expect(new URLSearchParams(window.location.search).getAll('pins')).toEqual([]));
  expect(pickedEquipment()).toEqual([]);

  // Now release the delayed hierarchy reply and wait for the workspace summary to mount.
  await act(async () => { heldHierarchy.resolve(answer({ endpoint: 'hwTime.hierarchy', params: {} } as MenuQuery)); });
  await waitFor(() => expect(summary().textContent).toContain(CLEARED_NOTICE));
});

it.each(['first-answers-first', 'second-answers-first'] as const)('C2/C6: two openings in a row (%s) let the latest opening decide the notice', async order => {
  const oldA = makeView('oldA');
  const withEq = makeView('withEq', { page: [...basePage, [MOTION_EQUIPMENT_KEY, 'PHOTO0103']] });
  const store = createFakeSavedViewStore([oldA, withEq]);
  const realGet = store.get.bind(store);
  const firstGate = deferred<Awaited<ReturnType<typeof realGet>>>();
  const secondGate = deferred<Awaited<ReturnType<typeof realGet>>>();
  vi.spyOn(store, 'get').mockImplementation(id => {
    if (id === 'oldA') return firstGate.promise;
    if (id === 'withEq') return secondGate.promise;
    return realGet(id);
  });
  await renderOverview(`${step}&${MOTION_EQUIPMENT_KEY}=PHOTO0105`, answer, { savedViews: store, children: <Controls /> });
  await waitReady();

  const p1 = views.select('oldA');
  const p2 = views.select('withEq');
  const [r1, r2] = await Promise.all([realGet('oldA'), realGet('withEq')]);
  if (order === 'first-answers-first') {
    await act(async () => { firstGate.resolve(r1); await p1; });
    await act(async () => { secondGate.resolve(r2); await p2; });
  } else {
    await act(async () => { secondGate.resolve(r2); await p2; });
    await act(async () => { firstGate.resolve(r1); await p1; });
  }
  await waitFor(() => expect(pickedEquipment()).toEqual(['PHOTO0103']));
  expect(summary().textContent).not.toContain(CLEARED_NOTICE);
});

it('C2/C6: equal-address open keeps a pick silent and retires a prior clear notice', async () => {
  const withEq = makeView('withEq', { page: [...basePage, [MOTION_EQUIPMENT_KEY, 'PHOTO0105']] });
  const oldA = makeView('oldA');
  const store = createFakeSavedViewStore([withEq, oldA]);
  await renderOverview(`${step}&${MOTION_EQUIPMENT_KEY}=PHOTO0105`, answer, { savedViews: store, children: <Controls /> });
  await waitReady();
  await openView('withEq');
  expect(pickedEquipment()).toEqual(['PHOTO0105']);
  expect(summary().textContent).not.toContain(CLEARED_NOTICE);

  await openView('oldA');
  await waitFor(() => expect(summary().textContent).toContain(CLEARED_NOTICE));
  await openView('oldA');
  await waitFor(() => expect(summary().textContent).not.toContain(CLEARED_NOTICE));
});

it('C2/C6: cancelled opening via leave guard keeps the pick and says nothing', async () => {
  const oldA = makeView('oldA');
  const store = createFakeSavedViewStore([oldA]);
  function GuardHost() {
    useUnsavedGuard(true, { leaves: 'address' });
    const pending = useLeaveRequest();
    return <>
      <Controls />
      {pending && <button onClick={() => pending.cancel()}>Cancel leave</button>}
    </>;
  }
  await renderOverview(`${step}&${MOTION_EQUIPMENT_KEY}=PHOTO0105`, answer, { savedViews: store, children: <GuardHost /> });
  await waitReady();
  const outcome = await act(() => views.select('oldA'));
  expect(outcome).toEqual({ ok: false, reason: 'held' });
  fireEvent.click(await screen.findByRole('button', { name: 'Cancel leave' }));
  await settle();
  expect(pickedEquipment()).toEqual(['PHOTO0105']);
  expect(summary().textContent).not.toContain(CLEARED_NOTICE);
});

it('C3: confirmed empty hierarchy shows missing-equipment reason and clear notice', async () => {
  const withEq = makeView('withEq', { page: [...basePage, [MOTION_EQUIPMENT_KEY, 'PHOTO0105']] });
  const oldA = makeView('oldA');
  const store = createFakeSavedViewStore([withEq, oldA]);
  const clearAssessments = [{ kind: 'collection', state: 'clear' }, { kind: 'processing_delay', state: 'clear' }, { kind: 'coverage', state: 'clear' }] as const;
  const emptyHierarchy = (request: MenuQuery): ApiResponse<unknown> => request.endpoint === 'hwTime.hierarchy'
    ? { outcome: 'empty', data: null, assessments: [...clearAssessments], trust: null, correlationId: 'empty-h' }
    : answer(request);
  await renderOverview(`${step}&${MOTION_EQUIPMENT_KEY}=PHOTO0105`, emptyHierarchy, { savedViews: store, waitForData: false, children: <Controls /> });
  await waitReady();
  await waitFor(() => expect(summary().textContent).toContain('선택한 설비 중 현재 조건에 해당하지 않는 설비가 있습니다.'));
  expect(pickedEquipment()).toEqual(['PHOTO0105']);

  await openView('oldA');
  await waitFor(() => expect(summary().textContent).toContain(CLEARED_NOTICE));
  expect(summary().textContent).not.toContain('선택한 설비 중 현재 조건에 해당하지 않는 설비가 있습니다.');
});

it.each(['forbidden', 'error'] as const)('C3: %s hierarchy never reports equipment as non-matching, while still showing clear notice', async outcome => {
  const oldA = makeView('oldA');
  const store = createFakeSavedViewStore([oldA]);
  const respond = (request: MenuQuery): ApiResponse<unknown> => request.endpoint === 'hwTime.hierarchy'
    ? { outcome, data: null, assessments: [], trust: null, correlationId: `${outcome}-h`, message: outcome }
    : answer(request);
  await renderOverview(`${step}&${MOTION_EQUIPMENT_KEY}=PHOTO0105`, respond, { savedViews: store, waitForData: false, children: <Controls /> });
  await waitReady();
  expect(pickedEquipment()).toEqual(['PHOTO0105']);
  expect(screen.queryByText('선택한 설비 중 현재 조건에 해당하지 않는 설비가 있습니다.')).toBeNull();

  await openView('oldA');
  await waitFor(() => expect(summary().textContent).toContain(CLEARED_NOTICE));
  expect(screen.queryByText('선택한 설비 중 현재 조건에 해당하지 않는 설비가 있습니다.')).toBeNull();
});

it('C3: invalid drill still shows the equipment clear notice', async () => {
  const invalidDrillView = makeView('old-invalid-drill', { page: [['moduleType', 'PM'], ['drillModule', 'PM1']] });
  const store = createFakeSavedViewStore([invalidDrillView]);
  await renderOverview(`${step}&${MOTION_EQUIPMENT_KEY}=PHOTO0105`, answer, { savedViews: store, children: <Controls /> });
  await waitReady();
  await openView('old-invalid-drill');
  await waitFor(() => expect(pickedEquipment()).toEqual([]));
  await waitFor(() => expect(summary().textContent).toContain(CLEARED_NOTICE));
});

it('C2: saved Condition with reversed axis order still shows the clear notice', async () => {
  const reversedConditionView = makeView('old-reversed-condition', {
    context: { ...baseContext, condition: { team: ['T1'], stgroup: ['SG1'] } },
  });
  const store = createFakeSavedViewStore([reversedConditionView]);
  const axes = [
    { id: 'stgroup', label: { ko: 'StGroup', en: 'StGroup' }, membershipHistory: false },
    { id: 'team', label: { ko: 'Team', en: 'Team' }, membershipHistory: false },
  ];
  await renderOverview(`${step}&${MOTION_EQUIPMENT_KEY}=PHOTO0105`, answer, { savedViews: store, equipmentAxes: axes, children: <Controls /> });
  await waitReady();
  await openView('old-reversed-condition');
  await waitFor(() => expect(pickedEquipment()).toEqual([]));
  await waitFor(() => expect(summary().textContent).toContain(CLEARED_NOTICE));
});

it('C2: guarded opening of a view with a retired pin confirms selection and keeps the clear notice across pin normalization', async () => {
  const retiredView = makeView('old-retired-pin', {
    context: { roomNames: ['PHOTO'], from: '2026-09-20T09:00:00', to: '2026-09-26T09:00:00' },
    page: [...basePage, ['pins', 'retired']],
    panels: { version: 1, instances: [{ id: 'retired', source: { kind: 'declared', panel: 'retired' }, inputs: [], outputs: [] }] },
  });
  const store = createFakeSavedViewStore([retiredView]);
  function GuardHost() {
    useUnsavedGuard(true, { leaves: 'address' });
    const pending = useLeaveRequest();
    return <>
      <Controls />
      {pending && <button onClick={() => pending.confirm()}>Confirm leave</button>}
    </>;
  }
  await renderOverview(`${step}&${MOTION_EQUIPMENT_KEY}=PHOTO0105`, answer, { savedViews: store, children: <GuardHost /> });
  await waitReady();
  const outcome = await act(() => views.select('old-retired-pin'));
  expect(outcome).toEqual({ ok: false, reason: 'held' });
  fireEvent.click(await screen.findByRole('button', { name: 'Confirm leave' }));
  await waitFor(() => expect(new URLSearchParams(window.location.search).getAll('pins')).toEqual([]));
  await settle();
  expect(pickedEquipment()).toEqual([]);
  expect(views.selected?.view.id).toBe('old-retired-pin');
  expect(summary().textContent).toContain(CLEARED_NOTICE);
});

it('C3: one always-mounted visually hidden status region starts empty, receives the clear text, and stays the same node across the hierarchy gate', async () => {
  const oldA = makeView('oldA', {
    context: { roomNames: ['PHOTO'], from: '2026-09-20T09:00:00', to: '2026-09-26T09:00:00' },
    page: [['moduleType', 'PM']],
  });
  const store = createFakeSavedViewStore([oldA]);
  let holdNextHierarchy = false;
  const heldHierarchy = deferred<ApiResponse<unknown>>();
  const respond = (request: MenuQuery): ApiResponse<unknown> | Promise<ApiResponse<unknown>> => {
    if (request.endpoint === 'hwTime.hierarchy' && holdNextHierarchy) {
      holdNextHierarchy = false;
      return heldHierarchy.promise;
    }
    return answer(request);
  };
  await renderOverview(`&moduleType=PM&${MOTION_EQUIPMENT_KEY}=PHOTO0105`, respond, { savedViews: store, children: <Controls /> });
  await waitReady();

  // Before opening: the visually hidden status region exists and is empty.
  const emptyStatusNodes = screen.getAllByRole('status').filter(node => node.classList.contains('sr-only') && node.textContent === '');
  expect(emptyStatusNodes).toHaveLength(1);
  const liveNode = emptyStatusNodes[0]!;

  // Open view while hierarchy is pending: same DOM node receives the clear text.
  holdNextHierarchy = true;
  await act(() => views.select('oldA'));
  await waitFor(() => expect(liveNode.textContent).toBe(CLEARED_NOTICE));
  expect(liveNode.isConnected).toBe(true);
  // Visible line inside SelectionSummary has no role="status" so nothing is announced twice.
  expect(summary().querySelector('[role="status"]')).toBeNull();
  expect(summary().textContent).toContain(CLEARED_NOTICE);

  // Release hierarchy so gate transitions from fallback to workspace: same node, unchanged text.
  await act(async () => { heldHierarchy.resolve(answer({ endpoint: 'hwTime.hierarchy', params: {} } as MenuQuery)); });
  await settle();
  expect(liveNode.isConnected).toBe(true);
  expect(liveNode.textContent).toBe(CLEARED_NOTICE);
  expect(summary().querySelector('[role="status"]')).toBeNull();
  expect(summary().textContent).toContain(CLEARED_NOTICE);
});

it('C7: empty hierarchy with a confirmed cause leaves the page explanation standing without a non-match line and keeps the pick', async () => {
  const store = createFakeSavedViewStore([]);
  const confirmedCollection = [
    {
      kind: 'collection', state: 'confirmed', explainsEmpty: true,
      statusSource: 'collector', observedAt: '2026-09-26T09:00:00Z', detail: '수집 누락으로 데이터가 없습니다.',
    },
    { kind: 'processing_delay', state: 'clear' },
    { kind: 'coverage', state: 'clear' },
  ] as const;
  const emptyWithCause = (request: MenuQuery): ApiResponse<unknown> => request.endpoint === 'hwTime.hierarchy'
    ? { outcome: 'empty', data: null, assessments: [...confirmedCollection], trust: null, correlationId: 'empty-cause-h' }
    : answer(request);
  await renderOverview(`${step}&${MOTION_EQUIPMENT_KEY}=PHOTO0105`, emptyWithCause, { savedViews: store, waitForData: false, children: <Controls /> });
  await waitReady();
  expect(pickedEquipment()).toEqual(['PHOTO0105']);
  expect(screen.getByText('수집 누락으로 데이터가 없습니다.')).toBeTruthy();
  expect(screen.queryByText('선택한 설비 중 현재 조건에 해당하지 않는 설비가 있습니다.')).toBeNull();
});

it('C7: empty matrix and motionDays with a confirmed cause do not report equipment as non-matching', async () => {
  const store = createFakeSavedViewStore([]);
  const confirmedCollection = [
    {
      kind: 'collection', state: 'confirmed', explainsEmpty: true,
      statusSource: 'collector', observedAt: '2026-09-26T09:00:00Z', detail: '수집 누락으로 데이터가 없습니다.',
    },
    { kind: 'processing_delay', state: 'clear' },
    { kind: 'coverage', state: 'clear' },
  ] as const;
  const emptyMatrixAndMotion = (request: MenuQuery): ApiResponse<unknown> =>
    request.endpoint === 'hwTime.matrix' || request.endpoint === 'hwTime.motionDays'
      ? { outcome: 'empty', data: null, assessments: [...confirmedCollection], trust: null, correlationId: `empty-cause-${request.endpoint}` }
      : answer(request);
  await renderOverview(`${step}&${MOTION_EQUIPMENT_KEY}=PHOTO0105`, emptyMatrixAndMotion, { savedViews: store, waitForData: false, children: <Controls /> });
  await waitReady();
  expect(pickedEquipment()).toEqual(['PHOTO0105']);
  expect(screen.queryByText('선택한 설비 중 현재 조건에 해당하지 않는 설비가 있습니다.')).toBeNull();
});

const told = () => [summary().textContent?.includes(CLEARED_NOTICE), screen.getAllByRole('status').some(node => node.textContent === CLEARED_NOTICE)];

it('the clear notice stays, seen and announced, whatever else changes, until equipment is picked', async () => {
  await renderOverview(`${step}&${MOTION_EQUIPMENT_KEY}=PHOTO0105`, answer, { savedViews: createFakeSavedViewStore([makeView('old')]), children: <Controls /> });
  await waitReady();
  await openView('old');
  await waitFor(() => expect(told()).toEqual([true, true]));
  // What the line says is still true after each: the drill, conditions and checks.
  for (const name of ['Motion: Chuck', 'Change period', 'Uncheck modules', 'Check all modules']) {
    fireEvent.click(screen.getByRole('button', { name }));
    await settle();
    await waitFor(() => expect(told()).toEqual([true, true]));
  }
  for (const [name, equipment] of [['Pick PHOTO0103', ['PHOTO0103']], ['Unpick', []]] as const) {
    fireEvent.click(screen.getByRole('button', { name }));
    await waitFor(() => expect(pickedEquipment()).toEqual(equipment));
    await settle();
    expect(told()).toEqual([false, false]);
  }
});

// The other population read fails, so the line rests on this one alone. With nothing missing the line shows: the control that the case is real.
it.each([
  ['hwTime.matrix', 'clear', true], ['hwTime.matrix', 'confirmed', false],
  ['hwTime.motionDays', 'clear', true], ['hwTime.motionDays', 'confirmed', false],
] as const)('%s with coverage %s tells of equipment outside the conditions: %s', async (endpoint, state, tells) => {
  const answered = new Set<string>();
  const respond = (request: MenuQuery): ApiResponse<unknown> => {
    answered.add(request.endpoint);
    if (request.endpoint !== 'hwTime.matrix' && request.endpoint !== 'hwTime.motionDays') return answer(request);
    if (request.endpoint !== endpoint) return { outcome: 'timeout', data: null, assessments: [], trust: null, correlationId: 'other' };
    const reply = answer(request);
    return { ...reply, assessments: reply.assessments.map(finding => ({ ...finding, statusSource: 'upstream-routing', observedAt: '2026-09-26T09:00:00Z',
      ...(finding.kind === 'coverage' && { state }) })) };
  };
  await renderOverview(`${step}&${MOTION_EQUIPMENT_KEY}=ETCH0101`, respond, { savedViews: createFakeSavedViewStore([]), waitForData: false, children: <Controls /> });
  await waitReady();
  await waitFor(() => expect([...answered]).toEqual(expect.arrayContaining(['hwTime.matrix', 'hwTime.motionDays'])));
  // Both answers are on the screen: nothing is loading, and the summary has its run count or the reason there is none.
  await waitFor(() => {
    expect(document.querySelectorAll('[aria-busy="true"]')).toHaveLength(0);
    expect(summary().textContent).toMatch(endpoint === 'hwTime.matrix' ? /회차 수를 불러올 수 없습니다/ : /0회차/);
  });
  await waitFor(() => expect(screen.queryAllByText('선택한 설비 중 현재 조건에 해당하지 않는 설비가 있습니다.').length > 0).toBe(tells));
  expect(pickedEquipment()).toEqual(['ETCH0101']);
});

function twoDayRespond(request: MenuQuery): ApiResponse<unknown> {
  const reply = answer(request);
  if (request.endpoint === 'hwTime.runs') {
    const runs = reply.data as HwTimeRuns;
    return { ...reply, data: { ...runs, daily: [...runs.daily, ...runs.daily.map(row => ({ ...row, at: '2026-09-20T00:00:00' }))] } };
  }
  if (request.endpoint === 'hwTime.motionDays') {
    const selected = (request.params as HwTimeRunSelection).motionEquipment;
    const equipment = ['PHOTO0103', 'PHOTO0105'].filter(id => selected === undefined || selected.includes(id));
    const days = ['2026-09-19', '2026-09-20'].map((date, day) => ({
      date,
      binCounts: [equipment.length * (10 + day * 20)],
      equipment: equipment.map((equipmentId, index) => ({ equipmentId, count: 10 + day * 20 + index, sumSeconds: 100 })),
    }));
    return { ...reply, outcome: 'ok', data: { days, bins: [{ start: 0, end: 50, count: 80 }], bounds: { lower: null, upper: null } } };
  }
  return reply;
}

it('C9: keyboard pick of «이 지점만 선택» while a range preview is pending ends both notice outputs', async () => {
  const store = createFakeSavedViewStore([makeView('old')]);
  await renderOverview(`${step}&${MOTION_EQUIPMENT_KEY}=PHOTO0105`, twoDayRespond, {
    savedViews: store,
    realChart: ['hw-current', 'hw-overview-runs-trend'],
    children: <Controls />,
  });
  await waitReady();
  await openView('old');
  await waitFor(() => expect(told()).toEqual([true, true]));

  // Start a pending range preview on the real trend range control without settling trendRange into the address.
  fireEvent.keyDown(await screen.findByRole('slider', { name: '구간 시작' }), { key: 'ArrowRight' });
  await waitFor(() => expect(summary().textContent).toContain('2026-09-20'));
  expect(new URLSearchParams(window.location.search).get('trendRange')).toBeNull();
  expect(told()).toEqual([true, true]);

  // Activate «이 지점만 선택» via keyboard while the range preview is still pending.
  const currentChart = within(screen.getByRole('region', { name: 'hw-current' }));
  const selectOnly = await currentChart.findByRole('button', { name: '이 지점만 선택' });
  act(() => { selectOnly.focus(); });
  fireEvent.keyDown(selectOnly, { key: 'Enter' });
  fireEvent.click(selectOnly, { detail: 0 });

  await waitFor(() => expect(pickedEquipment()).toEqual(['PHOTO0103']));
  // Range preview is still pending, yet both visible line and live region text are gone.
  expect(new URLSearchParams(window.location.search).get('trendRange')).toBeNull();
  expect(summary().textContent).toContain('2026-09-20');
  await waitFor(() => expect(told()).toEqual([false, false]));
});

it('a keyboard pick while a range preview is pending ends both outputs of the non-match notice', async () => {
  const missing = '선택한 설비 중 현재 조건에 해당하지 않는 설비가 있습니다.';
  const tells = () => [summary().textContent?.includes(missing), screen.getAllByRole('status').some(node => node.textContent === missing)];
  const view = makeView('old', { page: [...basePage, [MOTION_EQUIPMENT_KEY, 'PHOTO0105'], [MOTION_EQUIPMENT_KEY, 'ETCH0101']] });
  await renderOverview(step, twoDayRespond, { savedViews: createFakeSavedViewStore([view]), realChart: ['hw-current', 'hw-overview-runs-trend'], children: <Controls /> });
  await waitReady();
  await openView('old');
  await waitFor(() => expect(tells()).toEqual([true, true]));
  fireEvent.keyDown(await screen.findByRole('slider', { name: '구간 시작' }), { key: 'ArrowRight' });
  await waitFor(() => expect(summary().textContent).toContain('2026-09-20'));
  expect(tells()).toEqual([true, true]);
  const selectOnly = await within(screen.getByRole('region', { name: 'hw-current' })).findByRole('button', { name: '이 지점만 선택' });
  act(() => { selectOnly.focus(); });
  fireEvent.keyDown(selectOnly, { key: 'Enter' });
  fireEvent.click(selectOnly, { detail: 0 });
  await waitFor(() => expect(pickedEquipment()).not.toContain('ETCH0101'));
  expect(new URLSearchParams(window.location.search).get('trendRange')).toBeNull();
  expect(summary().textContent).toContain('2026-09-20');
  await waitFor(() => expect(tells()).toEqual([false, false]));
});

it('C10: a real raw-table pager clamp after opening an equipment-free view with a shorter period keeps both notice outputs', async () => {
  const shorter = makeView('shorter', {
    context: { roomNames: ['PHOTO'], from: '2026-09-20T09:00:00', to: '2026-09-26T09:00:00' },
    page: [...basePage, ['pins', 'table'], ['page', '2']],
  });
  const store = createFakeSavedViewStore([shorter]);
  const heldPage2 = deferred<ApiResponse<unknown>>();
  let page2Request: MenuQuery | null = null;
  let page1Requested = false;
  const row = (equipmentId: string) => ({ id: equipmentId, equipmentId, values: {}, total: 1 });
  const respond = (request: MenuQuery): ApiResponse<unknown> | Promise<ApiResponse<unknown>> => {
    if (request.endpoint !== 'hwTime.tableRows') return answer(request);
    const params = request.params as { page: number };
    const from = request.context.from;
    if (from === '2026-09-19T09:00:00') {
      return { ...answer(request), data: { rows: [row('PHOTO0105')], total: 30 } };
    }
    if (params.page === 1) {
      page2Request = request;
      return heldPage2.promise;
    }
    if (params.page === 0) page1Requested = true;
    return { ...answer(request), data: { rows: [row('PHOTO0103')], total: 2 } };
  };

  await renderOverview(`${step}&${MOTION_EQUIPMENT_KEY}=PHOTO0105&pins=table&page=2`, respond, {
    savedViews: store,
    children: <Controls />,
  });
  await waitReady();
  const tablePanel = within(screen.getByRole('region', { name: 'panel table' }));
  await waitFor(() => expect(tablePanel.getByRole('row', { name: /PHOTO0105/ })).toBeTruthy());

  // Open the shorter-period view without equipment; hold its page-2 answer.
  await act(() => views.select('shorter'));
  await waitFor(() => expect(page2Request).not.toBeNull());
  expect(new URLSearchParams(window.location.search).get('page')).toBe('2');
  expect(pickedEquipment()).toEqual([]);
  await waitFor(() => expect(told()).toEqual([true, true]));

  // Release page-2 answer as out of range: the table clamps automatically to page 1.
  await act(async () => {
    heldPage2.resolve({ ...answer(page2Request!), data: { rows: [], total: 2 } });
  });
  await waitFor(() => expect(page1Requested).toBe(true));
  await waitFor(() => expect(new URLSearchParams(window.location.search).get('page')).toBeNull());
  expect(told()).toEqual([true, true]);
  expect(views.selected?.view.id).toBe('shorter');
});

it('C10: browser history keeps the notice on an entry without a pick, ends it on an entry with a pick, and never resurrects it', async () => {
  const store = createFakeSavedViewStore([makeView('old')]);
  await renderOverview(`${step}&${MOTION_EQUIPMENT_KEY}=PHOTO0105`, answer, {
    savedViews: store,
    children: <Controls />,
  });
  await waitReady();
  // Entry 0 has PHOTO0105. Opening `old` pushes Entry 1 without a pick and shows the notice.
  await openView('old');
  await waitFor(() => expect(told()).toEqual([true, true]));

  // Drill up via the real breadcrumb to push Entry 2 without a pick.
  fireEvent.click(screen.getByRole('button', { name: 'Motion: Chuck' }));
  await waitFor(() => expect(new URLSearchParams(window.location.search).get('drillModule')).toBeNull());
  expect(told()).toEqual([true, true]);

  // Back to Entry 1 (no pick) keeps the notice.
  act(() => history.back());
  await waitFor(() => expect(new URLSearchParams(window.location.search).get('drillModule')).toBe('PM1'));
  expect(pickedEquipment()).toEqual([]);
  expect(told()).toEqual([true, true]);

  // Back to Entry 0 (with pick) ends the notice.
  act(() => history.back());
  await waitFor(() => expect(pickedEquipment()).toEqual(['PHOTO0105']));
  await waitFor(() => expect(told()).toEqual([false, false]));

  // Forward again to Entry 1 (no pick) does not bring the notice back.
  act(() => history.forward());
  await waitFor(() => expect(pickedEquipment()).toEqual([]));
  expect(told()).toEqual([false, false]);
});

it.each([false, true] as const)('C10: a new session revision of the same actor ends both outputs (strict: %s)', async strict => {
  const listeners = new Set<() => void>();
  const sameActor = testSession(['analytics:view', 'platform:view']);
  const store = createFakeSavedViewStore([makeView('old')]);
  await renderOverview(`${step}&${MOTION_EQUIPMENT_KEY}=PHOTO0105`, answer, {
    savedViews: store,
    strict,
    sessionAdapter: {
      session: () => sameActor,
      subscribe: listener => {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
      },
    },
    children: <Controls />,
  });
  await waitReady();
  await openView('old');
  await waitFor(() => expect(told()).toEqual([true, true]));

  act(() => { for (const notify of listeners) notify(); });
  await waitFor(() => expect(told()).toEqual([false, false]));
});

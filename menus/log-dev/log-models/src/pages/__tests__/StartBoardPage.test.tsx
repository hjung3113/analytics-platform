// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Cpu } from 'lucide-react';
import { groupId, menuPermission, spaceId, type ActionResponse, type ApiResponse, type MenuAction, type MenuQuery } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider, useMenuAction, usePlatform } from '@ap/kernel';
import { memoryStorage, testAdapter, testSession, useLeaveRequest } from '@ap/kernel/testing';
import { DetailPanelSlotProvider, useDetailPanelSlotHost } from '@ap/ui';
import { actionNamed, endpointNamed, GATE_DECIDE, ITEM_DECIDE, PROJECT_MANAGE, ROUND_MANAGE, type Model, type VfDetail, type VfReview } from '../../endpoints';
import { manifests } from '../../index';
import { setStartBoardReviewSource, type StartBoardReviewSource } from '../../start-board-review-slot';
import StartBoardPage, { RegistrationEntry } from '../StartBoardPage';
import { VfItemView } from '../../vf-item-view';
import { protectedLifecycleApi } from '../lifecycleApi';

const modelId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const projectId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const roundId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const model: Model = {
  id: modelId, code: 'SYN-1', name: '합성 모델 A', vendorName: '합성 설비사', vendorId: modelId, processes: [],
  updatedAt: '2026-12-01T00:00:00Z', validation: 'pass', pendingRequests: 0, gateDecision: null,
  project: { projectId, stage: 'alpha', latestRound: { id: roundId, seq: 2, status: 'open' } },
};
const requestId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const attemptId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const queueRow = {
  itemId: 'VF-001', requestId, attemptId, projectId, roundId, modelCode: model.code, softwareLabel: '2.1',
  roundSeq: 1, waitingReason: 'binding_changed', reviewKind: 'defect_candidate',
  waitingSince: '2026-12-01T00:00:00Z', checkIds: ['check-a', 'check-b', 'check-c'],
};
const catalogManage = menuPermission('knowledge:catalog-manage');
const registryConfig = {
  permissions: [PROJECT_MANAGE, ROUND_MANAGE, ITEM_DECIDE, GATE_DECIDE, catalogManage],
  spaces: [{ id: spaceId('logDev'), label: { ko: '로그', en: 'Log' }, description: { ko: '로그 개발', en: 'Log development' }, homeMenuId: 'log-start-board' }],
  groups: [{ id: groupId('logModels'), label: { ko: '모델', en: 'Models' }, icon: Cpu, space: spaceId('logDev') }],
  menus: [
    ...manifests,
    { ...manifests[0]!, id: 'log-my-queue', primary: false, path: '/log/my-queue' },
    { ...manifests[0]!, id: 'log-knowledge-catalog', primary: false, path: '/log/catalog', pageKeys: ['tab', 'focus'] },
  ],
};
const registry = createRegistry(registryConfig);
const restrictedRound = menuPermission('fixture:round-view');
const restrictedRegistry = createRegistry({
  ...registryConfig,
  permissions: [...registryConfig.permissions, restrictedRound],
  menus: registryConfig.menus.map(menu => menu.id === 'log-model-project' ? { ...menu, permission: restrictedRound } : menu),
});
type DestinationState = 'registered' | 'absent' | 'denied';
type Destinations = {
  queue?: DestinationState;
  catalog?: DestinationState;
  models?: 'registered' | 'denied';
};
const restrictedDestination = menuPermission('fixture:destination-view');

function registryForDestinations({ queue = 'registered', catalog = 'registered', models = 'registered' }: Destinations) {
  const states: Partial<Record<string, DestinationState>> = {
    'log-my-queue': queue,
    'log-knowledge-catalog': catalog,
    'log-models': models,
  };
  return createRegistry({
    ...registryConfig,
    permissions: [...registryConfig.permissions, restrictedDestination],
    menus: registryConfig.menus.filter(menu => states[menu.id] !== 'absent')
      .map(menu => {
        if (states[menu.id] === 'denied') return { ...menu, permission: restrictedDestination };
        if (menu.id === 'log-knowledge-catalog') return { ...menu, permission: catalogManage };
        return menu;
      }),
  });
}
const answer = (data: unknown): ApiResponse<never> =>
  ({ outcome: 'ok', data, assessments: [], trust: null, correlationId: 'fixture' }) as ApiResponse<never>;

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(420);
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1000);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); setStartBoardReviewSource(null); });

function DetailHost() {
  const slot = useDetailPanelSlotHost();
  return <aside ref={slot.ref} />;
}

function mount({ upload = true, review = true, register = false, manage = true, catalog = manage, lang = 'ko', gate = false, restrictRound = false, destinations, respond, drawer, onSessionSwitch, itemLabels, extra }: {
  upload?: boolean; review?: boolean; register?: boolean; manage?: boolean; catalog?: boolean;
  lang?: 'ko' | 'en';
  gate?: boolean; restrictRound?: boolean;
  destinations?: Destinations;
  respond: (query: MenuQuery) => ApiResponse<never> | Promise<ApiResponse<never>>;
  drawer?: (action: MenuAction) => Promise<ActionResponse<unknown>>;
  onSessionSwitch?: (switchSession: () => void) => void;
  itemLabels?: StartBoardReviewSource['itemLabels'];
  extra?: React.ReactNode;
}) {
  if (drawer) vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const storage = memoryStorage();
  storage.setItem('platform:lang', lang);
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('sessionStorage', memoryStorage());
  setStartBoardReviewSource({
    endpoint: {
      id: 'logLifecycle.vfMyQueue', menuId: 'log-my-queue', permission: 'platform:view', requiresScope: false,
      context: {}, kinds: [], mergeTimeDomain: false, paramKeys: { order: true, limit: true, cursor: true },
    },
    alsoInvalidatedBy: [],
    ...(itemLabels ? { itemLabels } : {}),
    ...(drawer ? { ItemView: VfItemView, alsoInvalidatedBy: ['logLifecycle.vfReviewItems'] } : {}),
    reviewKindText: () => ({ ko: '결함 후보', en: 'Defect candidate' }),
    waitingText: reason => reason === 'binding_changed'
      ? { ko: '근거 변경 · 다시 결정', en: 'Evidence changed · Re-decide' }
      : { ko: '결정 필요', en: 'Decision needed' },
  });
  const menuQuery = vi.fn(async (query: MenuQuery) => respond(query));
  let session = testSession(['platform:view', ...(manage ? [PROJECT_MANAGE] : []), ...(catalog ? [catalogManage] : []), ...(upload ? [ROUND_MANAGE] : []),
    ...(review ? [ITEM_DECIDE] : []), ...(gate ? [GATE_DECIDE] : [])]);
  const listeners = new Set<() => void>();
  onSessionSwitch?.(() => act(() => {
    session = testSession(session.user.permissions, { user: { id: modelId } });
    listeners.forEach(listener => listener());
  }));
  const adapter = testAdapter({
    session: () => session,
    menuQuery,
    ...(drawer ? { menuAction: drawer } : {}),
    ...(onSessionSwitch ? { subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    } } : {}),
  });
  window.history.replaceState(null, '', register ? '/logDev/log-models?v=1' : '/logDev/log-start-board?v=1');
  const mountedRegistry = destinations ? registryForDestinations(destinations) : restrictRound ? restrictedRegistry : registry;
  const page = register ? <RegistrationEntry /> : <StartBoardPage />;
  render(<I18nProvider><PlatformProvider adapter={adapter} registry={mountedRegistry}>
    {drawer ? <DetailPanelSlotProvider>{page}<DetailHost /></DetailPanelSlotProvider> : page}
    {extra}
  </PlatformProvider></I18nProvider>);
  return menuQuery;
}

const projectTitle = '진행 중인 개발 건';
const reviewTitle = '검수 대기';
const combinedEmpty = '진행 중인 개발 건과 검수할 항목이 없습니다.';

it('shows header starts, bounded lists, server totals, and review evidence without extra reads', async () => {
  const query = mount({ respond: request => request.endpoint === 'logLifecycle.vfMyQueue'
    ? answer({ rows: [queueRow, { ...queueRow, requestId: attemptId, checkIds: ['check-d'] }], total: 12 })
    : answer({ rows: [model, ...[2, 3, 4, 5].map(index => ({
      ...model, id: `aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa${index}`, name: `합성 모델 ${index}`,
    }))], total: 16 }) });

  expect(screen.getByRole('heading', { name: '개발 작업' })).toBeVisible();
  expect(screen.getByRole('link', { name: '기존 모델로 시작' })).toBeVisible();
  expect(screen.getByRole('link', { name: '새 모델 등록' })).toBeVisible();
  await screen.findByText('16건 중 4건');
  expect(screen.queryByText(/권한이 없습니다\./)).toBeNull();
  const projects = screen.getByRole('table', { name: projectTitle });
  expect(within(projects).getAllByRole('row')).toHaveLength(5);
  expect(await screen.findByText('12건 중 2건')).toBeVisible();
  expect(screen.getAllByRole('link', { name: '2차 보기' })[0]).toHaveAttribute('href', expect.stringContaining(roundId));

  const reviewLink = screen.getByRole('link', { name: /VF-001 · 결함 후보 · 검사 check-a, check-b, check-c/ });
  expect(reviewLink).toHaveTextContent('VF-001 · 결함 후보 · 검사 check-a 외 2');
  expect(reviewLink).toHaveAttribute('title', expect.stringContaining('check-a, check-b, check-c'));
  expect(reviewLink).toHaveAttribute('href', expect.stringContaining(`request=${requestId}`));
  expect(reviewLink).toHaveAttribute('href', expect.stringContaining('vfItem=VF-001'));
  const second = screen.getByRole('link', { name: /VF-001 · 결함 후보 · 검사 check-d/ });
  expect(second).not.toHaveTextContent('외');
  expect(second).toHaveAttribute('href', expect.stringContaining(`request=${attemptId}`));
  expect(query).toHaveBeenCalledTimes(2);
  expect(query.mock.calls.find(([request]) => request.endpoint === 'logLifecycle.vfMyQueue')?.[0].params)
    .toMatchObject({ order: 'oldest', limit: 4 });
});

it('uses the review title with the original item route and tooltip', async () => {
  mount({ respond: request => request.endpoint === 'logLifecycle.vfMyQueue'
    ? answer({ rows: [{ ...queueRow, title: '합성 공정 검수' }, { ...queueRow, itemId: 'legacy-id' }], total: 2 })
    : answer({ rows: [model], total: 1 }) });

  const link = await screen.findByRole('link', { name: /^합성 공정 검수 · 결함 후보/ });
  expect(link).toHaveAttribute('title', expect.stringContaining('VF-001'));
  expect(link).toHaveAttribute('href', expect.stringContaining('vfItem=VF-001'));
  expect(screen.getByRole('link', { name: /^legacy-id · 결함 후보/ })).toBeVisible();
});

it('passes both rendered preview names to the label source and shows the resolved destinations', async () => {
  const rows = [
    { ...queueRow, itemId: 'signal-a', title: 'Seal check' },
    { ...queueRow, itemId: 'signal-b', title: 'Seal check' },
    { ...queueRow, itemId: 'signal-c', title: 'Seal check · signal-a' },
  ];
  const itemLabels: NonNullable<StartBoardReviewSource['itemLabels']> = (shown, options) => {
    const projections = options.projectNames?.(shown[0]!, { itemText: rows[2]!.title, requestSuffix: '' });
    const collides = projections?.label === 'Seal check · signal-a · Defect candidate · Check check-a +2 more'
      && projections.accessible === 'Seal check · signal-a · Defect candidate · Check check-a, check-b, check-c';
    return new Map(shown.map((row, index) => [
      row, {
        itemText: index === 0 ? rows[2]!.title : index === 1 ? 'Seal check · signal-b' : row.title!,
        requestSuffix: '',
        ...(index === 0 && collides ? { collisionSuffix: ' · 2' } : {}),
      },
    ]));
  };
  mount({ lang: 'en', itemLabels, respond: request => request.endpoint === 'logLifecycle.vfMyQueue'
    ? answer({ rows, total: rows.length }) : answer({ rows: [model], total: 1 }) });

  const table = within(await screen.findByRole('table', { name: 'Review queue' }));
  const links = await table.findAllByRole<HTMLAnchorElement>('link', { name: /^Seal check/ });
  const names = ['Seal check · signal-a', 'Seal check · signal-b', 'Seal check · signal-a'];
  for (const [index, row] of rows.entries()) {
    const ending = index === 0 ? ' · 2' : '';
    const link = links[index]!;
    expect(link.textContent).toBe(`${names[index]} · Defect candidate · Check check-a +2 more${ending}`);
    expect(link).toHaveAccessibleName(`${names[index]} · Defect candidate · Check check-a, check-b, check-c${ending}`);
    const url = new URL(link.href);
    expect(url.searchParams.get('vfItem')).toBe(row.itemId);
    expect(url.searchParams.get('request')).toBe(row.requestId);
  }
});

const firstReviewItemId = '12345678-0000-4000-8000-000000000001';
const secondReviewItemId = '12345678-0000-4000-8000-000000000002';

it.each(['ko', 'en'] as const)('uses both slot label parts for the displayed preview rows (%s)', async lang => {
  const first = { ...queueRow, itemId: firstReviewItemId, checkIds: ['check-a', 'check-b'] };
  const second = { ...first, requestId: attemptId };
  const rows = [first, second, ...['VF-002', 'VF-003', 'VF-004'].map(itemId => ({ ...queueRow, itemId }))];
  const request = lang === 'ko' ? '요청' : 'request';
  const itemLabels = vi.fn<NonNullable<StartBoardReviewSource['itemLabels']>>(
    shown => new Map(shown.slice(0, 2).map(row => [
      row, { itemText: '12345678-0…', requestSuffix: ` · ${request} ${row.requestId.slice(0, 8)}` },
    ])),
  );
  mount({ lang, itemLabels, respond: query => query.endpoint === 'logLifecycle.vfMyQueue'
    ? answer({ rows, total: rows.length }) : answer({ rows: [model], total: 1 }) });

  const table = within(await screen.findByRole('table', { name: lang === 'ko' ? reviewTitle : 'Review queue' }));
  const links = await table.findAllByRole('link', { name: /12345678/ });
  expect(links).toHaveLength(2);
  expect(itemLabels).toHaveBeenCalledWith(rows.slice(0, 4), { lang, projectNames: expect.any(Function) });
  const evidence = lang === 'ko' ? '결함 후보 · 검사' : 'Defect candidate · Check';
  const more = lang === 'ko' ? '외 1' : '+1 more';
  for (const [index, row] of [first, second].entries()) {
    const link = links[index]!;
    const suffix = ` · ${request} ${row.requestId.slice(0, 8)}`;
    expect(link.textContent).toBe(`12345678-0… · ${evidence} check-a ${more}${suffix}`);
    expect(link).toHaveAccessibleName(`12345678-0… · ${evidence} check-a, check-b${suffix}`);
    expect(link).toHaveAttribute('title', expect.stringContaining(row.itemId));
    expect(link).toHaveClass('whitespace-normal', 'wrap-anywhere');
    expect(link).toHaveAttribute('href', expect.stringContaining(`request=${row.requestId}`));
  }
});

it.each(['ko', 'en'] as const)('keeps the plain preview when the host omits label formatting (%s)', async lang => {
  const first = { ...queueRow, itemId: firstReviewItemId, checkIds: ['check-a', 'check-b'] };
  const rows = [first, { ...first, itemId: secondReviewItemId }, { ...first, requestId: attemptId }];
  mount({ lang, respond: query => query.endpoint === 'logLifecycle.vfMyQueue'
    ? answer({ rows, total: rows.length }) : answer({ rows: [model], total: 1 }) });

  const table = within(await screen.findByRole('table', { name: lang === 'ko' ? reviewTitle : 'Review queue' }));
  const links = await table.findAllByRole('link', { name: /12345678/ });
  expect(links).toHaveLength(rows.length);
  const evidence = lang === 'ko' ? '결함 후보 · 검사' : 'Defect candidate · Check';
  const more = lang === 'ko' ? '외 1' : '+1 more';
  for (const [index, row] of rows.entries()) {
    const link = links[index]!;
    expect(link.textContent).toBe(`12345678… · ${evidence} check-a ${more}`);
    expect(link).toHaveAccessibleName(`12345678… · ${evidence} check-a, check-b`);
    expect(link).toHaveAttribute('title', expect.stringContaining(row.itemId));
  }
});

it('queries open projects before paging and routes a closed round to logs without inventing a number', async () => {
  const query = mount({ review: false, respond: request => {
    const params = request.params as { includeClosedProjects?: boolean; filters?: { id: string; op: string }[] };
    const closed = { ...model, name: '종료 모델', project: { ...model.project!, stage: 'completed' } };
    const openOnly = params.includeClosedProjects === false
      && params.filters?.some(filter => filter.id === 'stage' && filter.op === 'isNotEmpty');
    return answer({ rows: openOnly ? [{ ...model, validation: 'fail', project: {
      ...model.project!, latestRound: { id: roundId, seq: 2, status: 'closed' },
    } }] : [closed], total: 1 });
  } });
  expect(await screen.findByRole('link', { name: '다음 로그 올리기' })).toHaveAttribute('href', expect.stringContaining('stage=logs'));
  expect(screen.queryByRole('link', { name: 'Gate 근거' })).toBeNull();
  expect(screen.getByText(/Gate 결정 권한이 없습니다/)).toBeVisible();
  expect(screen.getByRole('link', { name: '차수 결과' })).toHaveAttribute('href', expect.not.stringContaining('view=gate'));
  expect(screen.queryByText('종료 모델')).toBeNull();
  expect(query).toHaveBeenCalledTimes(1);
});

it('withholds both Gate and results links when the Round route is denied even to a Gate decider', async () => {
  mount({ gate: true, restrictRound: true, review: false, respond: () => answer({
    rows: [{ ...model, validation: 'incomplete' }], total: 1,
  }) });
  expect(await screen.findByText('Gate 근거를 확인할 수 없습니다.')).toBeVisible();
  expect(screen.queryByRole('link', { name: 'Gate 근거' })).toBeNull();
  expect(screen.queryByRole('link', { name: '차수 결과' })).toBeNull();
});

function pendingRead() {
  let resolve!: (response: ApiResponse<never>) => void;
  const promise = new Promise<ApiResponse<never>>(done => { resolve = done; });
  return { promise, resolve };
}

function mountPendingLists() {
  const projects = pendingRead();
  const reviews = pendingRead();
  mount({ respond: request => request.endpoint === 'logLifecycle.vfMyQueue' ? reviews.promise : projects.promise });
  return { projects, reviews };
}

const listRegion = (name: string) => within(screen.getByRole('heading', { name }).closest('section')!);
const expectLoading = (region: ReturnType<typeof within>) => expect(region.getByRole('table')).toHaveAttribute('aria-busy', 'true');

it('counts only rendered projects and keeps the English total when all review rows are shown', async () => {
  mount({ lang: 'en', respond: request => request.endpoint === 'logLifecycle.vfMyQueue'
    ? answer({ rows: [queueRow], total: 1 })
    : answer({ rows: [model, { ...model, project: { ...model.project!, stage: 'completed' } }], total: 2 }) });
  const projects = listRegion('Development projects in progress');
  expect(await projects.findByText('1 of 2')).toBeVisible();
  expect(projects.getAllByRole('row')).toHaveLength(2);
  expect(await listRegion('Review queue').findByText('Total: 1')).toBeVisible();
});

it.each([
  { lang: 'ko', manage: false, upload: false, review: true, notice: '개발 건 관리, 차수 관리 권한이 없습니다.' },
  { lang: 'en', manage: true, upload: true, review: false, notice: 'You do not have permission to add models to the catalog or decide log validation items.' },
] as const)('lists missing permissions in one blue callout in $lang', async ({ lang, manage, upload, review, notice }) => {
  mount({ lang, manage, upload, review, catalog: false, respond: request => request.endpoint === 'logLifecycle.vfMyQueue'
    ? answer({ rows: [queueRow], total: 1 }) : answer({ rows: [model], total: 1 }) });
  const callout = (await screen.findByText(notice)).closest('[data-tone]');
  expect(callout).toHaveAttribute('data-tone', 'blue');
  expect(callout?.textContent).toBe(notice);
});

it('shows both lists loading and combines the empty state only after both reads confirm zero', async () => {
  const { projects, reviews } = mountPendingLists();
  const projectRegion = listRegion(projectTitle);
  const reviewRegion = listRegion(reviewTitle);
  expectLoading(projectRegion);
  expectLoading(reviewRegion);
  expect(projectRegion.getByRole('status')).toHaveTextContent('불러오는 중…');
  expect(reviewRegion.getByRole('status')).toHaveTextContent('불러오는 중…');
  expect(screen.queryByText(combinedEmpty)).toBeNull();
  await act(async () => projects.resolve(answer({ rows: [], total: 0 })));
  expect(await projectRegion.findByText('진행 중인 개발 건이 없습니다.')).toBeVisible();
  expect(projectRegion.queryByRole('table')).toBeNull();
  expectLoading(reviewRegion);
  expect(screen.queryByText(combinedEmpty)).toBeNull();
  await act(async () => reviews.resolve(answer({ rows: [], total: 0 })));
  expect(await screen.findByText(combinedEmpty)).toBeVisible();
});

it('keeps separate failure notices and never reports a failed read as empty or zero', async () => {
  const { projects, reviews } = mountPendingLists();
  const projectRegion = listRegion(projectTitle);
  const reviewRegion = listRegion(reviewTitle);
  const failure = { ...answer(null), outcome: 'error', recovery: { retryable: true } } as const;
  await act(async () => reviews.resolve(failure));
  expectLoading(projectRegion);
  expect(await reviewRegion.findByRole('button', { name: '다시 시도' })).toBeVisible();
  expect(projectRegion.queryByRole('button', { name: '다시 시도' })).toBeNull();
  await act(async () => projects.resolve(failure));
  expect(await projectRegion.findByRole('button', { name: '다시 시도' })).toBeVisible();
  expect(reviewRegion.getByRole('button', { name: '다시 시도' })).toBeVisible();
  for (const copy of [combinedEmpty, '진행 중인 개발 건이 없습니다.', '지금 결정할 검수 항목이 없습니다.', '0건']) {
    expect(screen.queryByText(copy)).toBeNull();
  }
});

it.each([
  ['ko', '검증 결과 없음', '미요청'],
  ['en', 'No validation results', 'Not requested'],
] as const)('describes a visible round without a validation result in %s', async (lang, label, notRequested) => {
  mount({ lang, review: false, respond: () => answer({ rows: [{ ...model, validation: 'none' }], total: 1 }) });
  expect(await screen.findByText(label)).toBeVisible();
  expect(screen.queryByText(notRequested)).toBeNull();
});

it('keeps the review table when the development read fails', async () => {
  mount({ respond: request => request.endpoint === 'logLifecycle.vfMyQueue'
    ? answer({ rows: [queueRow], total: 1 }) : { ...answer(null), outcome: 'error', recovery: { retryable: true } } });
  expect(await screen.findByRole('table', { name: reviewTitle })).toBeVisible();
  expect(await screen.findByRole('button', { name: '다시 시도' })).toBeVisible();
  expect(screen.queryByText(combinedEmpty)).toBeNull();
});

it.each(['forbidden', 'ok'] as const)('keeps review read outcome %s separate from a project total of zero', async outcome => {
  mount({ respond: request => request.endpoint === 'logLifecycle.vfMyQueue'
    ? { ...answer(null), outcome } : answer({ rows: [], total: 0 }) });
  const table = await screen.findByRole('heading', { name: reviewTitle });
  const review = within(table.closest('section')!);
  const notice = outcome === 'forbidden' ? /권한/ : /상태를 불러오지 못했습니다/;
  expect((await review.findAllByText(notice)).length).toBeGreaterThan(0);
  expect(screen.getAllByText('0건')).toHaveLength(1);
  expect(screen.queryByText(combinedEmpty)).toBeNull();
});

it('offers more without a total and leaves an invalid review item address unlinked', async () => {
  mount({ respond: request => request.endpoint === 'logLifecycle.vfMyQueue'
    ? answer({ rows: [{ ...queueRow, itemId: 'VF/001' }] }) : answer({ rows: [model], total: 1 }) });
  const heading = await screen.findByRole('heading', { name: reviewTitle });
  const review = within(heading.closest('section')!);
  await waitFor(() => {
    expect(review.getByText(/VF\/001 · 결함 후보/)).toBeVisible();
    expect(review.queryByRole('link', { name: /VF\/001/ })).toBeNull();
  });
  expect(review.getByRole('link', { name: '더 보기' })).toBeVisible();
  expect(review.queryByRole('status')).toBeNull();
});

it('keeps readable projects while withholding protected review and upload actions', async () => {
  const query = mount({ upload: false, review: false, manage: false, respond: () => answer({ rows: [model], total: 1 }) });
  expect(await screen.findByRole('link', { name: /합성 모델 A/ })).toBeVisible();
  expect(query.mock.calls.map(([request]) => request.endpoint)).toEqual(['logLifecycle.models']);
  expect(screen.getByRole('link', { name: '상세 보기' })).toBeVisible();
  expect(screen.getByRole('table', { name: '조회 가능한 개발 건' })).toBeVisible();
  expect(screen.getByRole('link', { name: '모델 목록 보기' })).toBeVisible();
  expect(listRegion('조회 가능한 개발 건').getByRole('link', { name: '전체 보기' }))
    .toHaveAttribute('href', expect.stringContaining('/log-models'));
  expect(screen.getByText('개발 건 등록·로그 업로드·검수 권한이 없습니다. 모델 목록에서 조회할 수 있습니다.').closest('[data-tone]'))
    .toHaveAttribute('data-tone', 'blue');
  expect(screen.queryByRole('link', { name: '새 모델 등록' })).toBeNull();
  expect(screen.queryByText(combinedEmpty)).toBeNull();
});

it('searches the server by model name or code and offers to clear an empty search', async () => {
  const query = mount({ respond: request => request.endpoint === 'logLifecycle.vfMyQueue'
    ? answer({ rows: [], total: 0 })
    : answer((request.params as { q?: string }).q ? { rows: [], total: 0 } : { rows: [model], total: 1 }) });
  const field = await screen.findByRole('searchbox', { name: '모델명 또는 코드 검색' });
  fireEvent.change(field, { target: { value: 'missing' } });
  fireEvent.submit(field.closest('form')!);
  expect(await screen.findByText('조건에 맞는 항목이 없습니다.')).toBeVisible();
  expect(screen.queryByText(combinedEmpty)).toBeNull();
  expect(query.mock.calls.some(([request]) => (request.params as { q?: string }).q === 'missing')).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: '조건 지우기' }));
  expect(await screen.findByRole('link', { name: /합성 모델 A/ })).toBeVisible();
});

it('offers first logs without a round number when the list has no visible round', async () => {
  mount({ review: false, respond: () => answer({
    rows: [{ ...model, validation: 'none', project: { ...model.project!, latestRound: null } }], total: 1,
  }) });
  const link = await screen.findByRole('link', { name: '첫 로그 올리기' });
  expect(link).toHaveAttribute('href', expect.stringContaining('stage=logs'));
  expect(link).not.toHaveAttribute('href', expect.stringContaining('round='));
  expect(link.closest('[role="row"]')).toHaveTextContent('알파');
  expect(link.closest('[role="row"]')).not.toHaveTextContent('검증 전');
  expect(link.closest('[role="row"]')).not.toHaveTextContent('미요청');
});

it('the registration picker keeps the stage without a visible round', async () => {
  mount({ register: true, review: false, respond: () => answer({
    rows: [{ ...model, validation: 'none', project: { ...model.project!, latestRound: null } }], total: 1,
  }) });
  const link = await screen.findByRole('link', { name: /합성 모델 A/ });
  expect(link.closest('li')).toHaveTextContent('알파');
  expect(link.closest('li')).not.toHaveTextContent('검증 전');
});

it.each([
  'open', 'closed',
])('keeps registration picker rows linked without an upload mark (%s)', async status => {
  const query = mount({ register: true, review: false, respond: () => answer({
    rows: [{ ...model, project: { ...model.project!, latestRound: { id: roundId, seq: 2, status } } }], total: 1,
  }) });
  const link = await screen.findByRole('link', { name: /합성 모델 A/ });
  expect(link).toHaveAttribute('href', expect.stringContaining(projectId));
  const row = link.closest('li')!;
  expect(row).not.toHaveTextContent('닫은 뒤 올리기');
  expect(query).toHaveBeenCalledTimes(1);
});

const allGrants = { manage: true, catalog: true, upload: true, review: true };
const noGrants = { manage: false, catalog: false, upload: false, review: false };
const bothAbsent = { queue: 'absent', catalog: 'absent' } as const;
const permissionNoticeKo = /권한이 없습니다\./;
const readOnlyNotice = '개발 건 등록·로그 업로드·검수 권한이 없습니다. 모델 목록에서 조회할 수 있습니다.';
const permissionCases = [false, true].flatMap(manage => [false, true].flatMap(catalog =>
  [false, true].flatMap(upload => [false, true].map(review => ({ manage, catalog, upload, review })))));
const destinationCases: { assembly: string; destinations: Destinations }[] = [
  { assembly: 'both registered', destinations: {} },
  { assembly: 'queue absent', destinations: { queue: 'absent' } },
  { assembly: 'catalog absent', destinations: { catalog: 'absent' } },
  { assembly: 'both absent', destinations: bothAbsent },
  { assembly: 'queue denied', destinations: { queue: 'denied' } },
  { assembly: 'catalog denied', destinations: { catalog: 'denied' } },
];
const answerBoard = (request: MenuQuery) => request.endpoint === 'logLifecycle.vfMyQueue'
  ? answer({ rows: [], total: 0 }) : answer({ rows: [model], total: 1 });

it.each(permissionCases.flatMap(grants => destinationCases.map(assembly => ({ ...grants, ...assembly }))))(
  'T1 notice with $assembly (project=$manage, catalog=$catalog, round=$upload, decide=$review)',
  async ({ destinations, manage, catalog, upload, review }) => {
    mount({ manage, catalog, upload, review, destinations, respond: answerBoard });
    await screen.findByRole('link', { name: /합성 모델 A/ });
    const labels = [
      !manage && '개발 건 관리',
      manage && !catalog && '카탈로그 모델 추가',
      !upload && '차수 관리',
      !review && '로그 검증 항목 결정',
    ].filter(Boolean);
    const expected = !manage && !upload && !review ? [readOnlyNotice]
      : labels.length ? [`${labels.join(', ')} 권한이 없습니다.`] : [];
    expect(screen.queryAllByText(permissionNoticeKo).map(notice => notice.textContent)).toEqual(expected);
  },
);

it.each([
  { lang: 'ko', test: 'T2a', existing: '기존 모델로 시작', create: '새 모델 등록', review: '검수 대기', notice: permissionNoticeKo },
  { lang: 'en', test: 'T2g (a)', existing: 'Start with an existing model', create: 'Register a new model', review: 'Review queue', notice: /You do not have permission/ },
] as const)('$test keeps the existing-model start when both optional destinations are absent', async ({ lang, existing, create, review, notice }) => {
  const query = mount({ ...allGrants, lang, destinations: bothAbsent, respond: answerBoard });
  await screen.findByRole('link', { name: /합성 모델 A/ });
  expect(screen.queryByText(notice)).toBeNull();
  expect(screen.queryByText(create)).toBeNull();
  expect(screen.queryByRole('region', { name: review })).toBeNull();
  expect(query.mock.calls.map(([request]) => request.endpoint)).toEqual(['logLifecycle.models']);
  expect(screen.getByRole('link', { name: existing })).toBeVisible();
});

it.each([
  { lang: 'ko', test: 'T2b', title: projectTitle, review: reviewTitle, notice: '개발 건 관리, 차수 관리 권한이 없습니다.' },
  { lang: 'en', test: 'T2g (b)', title: 'Development projects in progress', review: 'Review queue', notice: 'You do not have permission to manage development projects or manage Rounds.' },
] as const)('$test describes the held decision grant when the queue is absent', async ({ lang, title, review, notice }) => {
  const query = mount({ ...noGrants, review: true, lang, destinations: { queue: 'absent' }, respond: answerBoard });
  await screen.findByRole('link', { name: /합성 모델 A/ });
  expect(screen.getByRole('table', { name: title })).toBeVisible();
  expect(screen.getByText(notice)).toBeVisible();
  expect(screen.queryByRole('region', { name: review })).toBeNull();
  expect(query.mock.calls.map(([request]) => request.endpoint)).toEqual(['logLifecycle.models']);
});

it('T2c reports the missing catalog grant to a project manager when the catalog is absent', async () => {
  mount({ ...noGrants, manage: true, destinations: { catalog: 'absent' }, respond: answerBoard });
  await screen.findByRole('link', { name: /합성 모델 A/ });
  expect(screen.getByText('카탈로그 모델 추가, 차수 관리, 로그 검증 항목 결정 권한이 없습니다.')).toBeVisible();
});

it('T2d offers the model list to read-only users with both optional destinations absent', async () => {
  mount({ ...noGrants, destinations: bothAbsent, respond: answerBoard });
  await screen.findByRole('link', { name: /합성 모델 A/ });
  expect(screen.getByText(readOnlyNotice)).toBeVisible();
  expect(screen.getByRole('link', { name: '전체 보기' })).toBeVisible();
});

it('T2e names the missing grants when the model list is denied', async () => {
  mount({ ...noGrants, destinations: { models: 'denied' }, respond: answerBoard });
  await screen.findByRole('link', { name: /합성 모델 A/ });
  expect(screen.queryAllByText(permissionNoticeKo).map(notice => notice.textContent))
    .toEqual(['개발 건 관리, 차수 관리, 로그 검증 항목 결정 권한이 없습니다.']);
  expect(screen.queryByText(/모델 목록에서 조회할 수 있습니다/)).toBeNull();
  expect(screen.queryByRole('link', { name: '전체 보기' })).toBeNull();
  expect(screen.queryByRole('link', { name: '모델 목록 보기' })).toBeNull();
});

it('T2f withholds the denied queue and its read when all grants are held', async () => {
  const query = mount({ ...allGrants, destinations: { queue: 'denied' }, respond: answerBoard });
  await screen.findByRole('link', { name: /합성 모델 A/ });
  expect(screen.queryByText(permissionNoticeKo)).toBeNull();
  expect(query.mock.calls.map(([request]) => request.endpoint)).toEqual(['logLifecycle.models']);
  expect(screen.queryByRole('region', { name: reviewTitle })).toBeNull();
});

it('T2f withholds the denied catalog entry when all grants are held', async () => {
  mount({ ...allGrants, destinations: { catalog: 'denied' }, respond: answerBoard });
  await screen.findByRole('link', { name: /합성 모델 A/ });
  expect(screen.queryByText(permissionNoticeKo)).toBeNull();
  expect(screen.queryByRole('link', { name: '새 모델 등록' })).toBeNull();
});

const catalogDenied = '카탈로그에 모델을 추가할 권한이 없습니다.';

it.each([
  { test: 'T3a', catalog: true, state: 'absent' },
  { test: 'T3b', catalog: false, state: 'absent' },
  { test: 'T3e', catalog: true, state: 'denied' },
] as const)('$test keeps the picker when the catalog is $state and the grant is $catalog', async ({ catalog, state }) => {
  mount({ register: true, catalog, destinations: { catalog: state }, respond: answerBoard });
  expect(await screen.findByRole('link', { name: /합성 모델 A/ })).toBeVisible();
  expect(screen.queryByRole('link', { name: '새 모델 추가' })).toBeNull();
  expect(screen.queryByRole('button', { name: '새 모델 추가' })).toBeNull();
  expect(screen.queryByText(catalogDenied)).toBeNull();
});

it('T3c explains the disabled catalog button when the menu is registered and the grant is missing', async () => {
  mount({ register: true, catalog: false, destinations: { catalog: 'registered' }, respond: answerBoard });
  await screen.findByRole('link', { name: /합성 모델 A/ });
  const button = screen.getByRole('button', { name: '새 모델 추가' });
  expect(button).toBeDisabled();
  expect(button).toHaveAccessibleDescription(catalogDenied);
});

it('T3d links to the registered catalog when the grant is held', async () => {
  mount({ register: true, catalog: true, destinations: { catalog: 'registered' }, respond: answerBoard });
  await screen.findByRole('link', { name: /합성 모델 A/ });
  expect(screen.getByRole('link', { name: '새 모델 추가' })).toBeVisible();
});

const NEXT = { ...queueRow, itemId: 'VF-002' };
const DRAFT_REASON = 'My unsaved review reason';
const SAVED_REASON = 'The other reviewer recorded this';
const earlier = {
  decisionId: 'earlier-decision', choice: 'reject' as const, actor: { id: modelId, displayName: 'Earlier reviewer' },
  recordedAt: queueRow.waitingSince, version: 1, reason: SAVED_REASON,
};

function boardItem(row = queueRow): VfDetail {
  return {
    ...row, modelId, itemKind: 'single', reviewState: 'decidable', reviewKind: 'defect_candidate', stale: false,
    pending: true, waitingReason: 'undecided', currentDecision: null, previousDecision: null, decisionVersion: 0,
    validationIssueId: null, issueLink: 'none', confirmedDefect: false, staleReconfirmEligible: false,
    applyState: 'unapplied', reasonReentryRequired: false,
    binding: {
      verdictRevision: 'rev-1', snapshotDigest: 'a'.repeat(64), claimDigest: 'b'.repeat(64),
      membershipDigest: 'c'.repeat(64), evidenceDigest: 'd'.repeat(64), ruleDigest: 'e'.repeat(64),
    },
    reason: null, candidateReasonCode: 'end_event_missing', evidenceRefs: [], ruleResultIds: [],
    memberCount: 1, decisions: [], hasMoreDecisions: false,
  };
}

function boardReview(selected: VfDetail | null, canDecide = true): VfReview {
  return {
    selected, canDecide, canRequestFollowup: false, verdictRevision: selected ? 'rev-1' : null, decisionSetDigest: null,
    rows: selected ? [selected] : [], nextCursor: null, counts: { all: 1, pending: 1, stale: 0, hold: 0, missing: 0 },
    followups: { open: null, lastSuccessfulApply: null, history: [], hasMoreHistory: false, updateNeeded: false },
    apply: { included: [], excluded: [], missingCount: 0 },
  };
}

const writeEnvelope = { replayed: false, correlationId: 'fixture' };
const invalidDecision = (code: string): ActionResponse<unknown> =>
  ({ ...writeEnvelope, outcome: 'invalid', data: null, version: null, fieldErrors: [{ path: ['expectedVersion'], code }] });
const unconfirmedDecision: ActionResponse<unknown> =
  { ...writeEnvelope, outcome: 'unknown', message: 'timeout', data: null, version: null, fieldErrors: [] };
const unexpectedWrite = async () => { throw new Error('Unexpected decision write'); };
const queueLink = async (id: string) => within(await screen.findByRole('table', { name: /Review queue|검수 대기/ }))
  .findByRole('link', { name: new RegExp(id) });
const reasonLabel = /Reason \(one line\)/;

async function openItem(id: string) {
  const link = await queueLink(id);
  link.focus();
  fireEvent.click(link);
  return within(await screen.findByRole('dialog', { name: id }));
}

/** Another row over a typed or still unanswered reason asks first. */
async function discardAndOpenItem(id: string) {
  fireEvent.click(await queueLink(id));
  fireEvent.click(await screen.findByRole('button', { name: 'Discard' }));
  return within(await screen.findByRole('dialog', { name: id }));
}

function enterReason(dialog: ReturnType<typeof within>) {
  fireEvent.click(dialog.getByRole('radio', { name: 'Confirm' }));
  fireEvent.change(dialog.getByLabelText(reasonLabel), { target: { value: DRAFT_REASON } });
}

function closeItem(dialog: ReturnType<typeof within>) {
  fireEvent.click(dialog.getByRole('button', { name: 'Close details' }));
}

it('opens in place, copies the Round item link, and returns focus to the opener', async () => {
  const writeText = vi.fn(async (_value: string) => {});
  vi.stubGlobal('isSecureContext', true);
  const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  try {
    const query = mount({ lang: 'en', drawer: unexpectedWrite, respond: request => {
      if (request.endpoint === 'logLifecycle.vfReviewItems') return answer(boardReview(boardItem()));
      if (request.endpoint === 'logLifecycle.vfMyQueue') return answer({ rows: [queueRow, NEXT] });
      return answer({ rows: [model], total: 1 });
    } });
    const address = window.location.href;
    const dialog = await openItem(queueRow.itemId);
    expect(dialog.getByText('end_event_missing')).toBeVisible();
    expect(window.location.href).toBe(address);
    const headingLink = dialog.getByRole('link', { name: queueRow.itemId });
    expect(new URL((headingLink as HTMLAnchorElement).href).searchParams.get('returnTo')).toBe('/logDev/log-start-board?v=1');
    expect(query.mock.calls.find(([request]) => request.endpoint === 'logLifecycle.vfReviewItems')?.[0].params)
      .toMatchObject({ roundId, requestId, attemptId, itemId: queueRow.itemId });
    enterReason(dialog);
    fireEvent.click(dialog.getByRole('button', { name: 'Copy link' }));
    await waitFor(() => expect(writeText).toHaveBeenCalled());
    const copy = new URL(writeText.mock.calls[0]![0]);
    expect(copy.pathname).toContain(`/log-model-project/${projectId}`);
    expect(copy.searchParams.get('round')).toBe(roundId);
    const itemParams = new URLSearchParams({
      attempt: attemptId, request: requestId, round: roundId, stage: 'review', vfItem: queueRow.itemId, view: 'vf-review',
    });
    copy.searchParams.delete('v');
    copy.searchParams.sort();
    expect(copy.searchParams.toString()).toBe(itemParams.toString());
    closeItem(dialog);
    await waitFor(async () => expect(await queueLink(queueRow.itemId)).toHaveFocus());
    const reopened = await openItem(queueRow.itemId);
    expect(reopened.getByLabelText(reasonLabel)).toHaveValue(DRAFT_REASON);
  } finally {
    if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard);
    else Reflect.deleteProperty(navigator, 'clipboard');
  }
});

it('re-reads the queue on a confirmed decision and returns focus to the next row', async () => {
  let saved = false;
  const write = vi.fn(async (): Promise<ActionResponse<unknown>> => {
    saved = true;
    return { ...writeEnvelope, outcome: 'ok', version: '1', data: {}, fieldErrors: [] };
  });
  const query = mount({ lang: 'en', drawer: write, respond: request => {
    if (request.endpoint === 'logLifecycle.vfMyQueue') return answer({ rows: saved ? [NEXT] : [queueRow, NEXT] });
    if (request.endpoint === 'logLifecycle.vfReviewItems') return answer(boardReview(saved
      ? { ...boardItem(), currentDecision: earlier, decisionVersion: 1, pending: false } : boardItem()));
    return answer({ rows: [model], total: 1 });
  } });
  const dialog = await openItem(queueRow.itemId);
  enterReason(dialog);
  fireEvent.click(dialog.getByRole('button', { name: 'Record decision' }));
  await waitFor(() => expect(write).toHaveBeenCalledOnce());
  await waitFor(() => expect(query.mock.calls.filter(([request]) => request.endpoint === 'logLifecycle.vfMyQueue').length).toBeGreaterThan(1));
  const queue = await screen.findByRole('table', { name: 'Review queue' });
  expect(within(queue).queryByRole('link', { name: /VF-001/ })).toBeNull();
  closeItem(dialog);
  await waitFor(async () => expect(await queueLink(NEXT.itemId)).toHaveFocus());
});

it.each(['Escape', 'Close'])('closes a pending first detail read with %s and ignores its late answer', async dismissal => {
  const pending = pendingRead();
  const query = mount({ lang: 'en', drawer: unexpectedWrite, respond: request => {
    if (request.endpoint === 'logLifecycle.vfMyQueue') return answer({ rows: [queueRow], total: 1 });
    if (request.endpoint === 'logLifecycle.vfReviewItems') return pending.promise;
    return answer({ rows: [model], total: 1 });
  } });
  const link = await queueLink(queueRow.itemId);
  link.focus();
  fireEvent.click(link);
  const panel = await screen.findByRole('dialog', { name: 'Item detail' });
  const dialog = within(panel);
  expect(dialog.getByRole('status', { busy: true })).toBeVisible();
  expect(dialog.queryByText(queueRow.itemId)).toBeNull();
  expect(dialog.queryByRole('button', { name: 'Copy link' })).toBeNull();
  expect(dialog.queryByRole('link')).toBeNull();
  await waitFor(() => expect(panel).toContainElement(document.activeElement as HTMLElement));
  await waitFor(() => expect(query.mock.calls.some(([request]) => request.endpoint === 'logLifecycle.vfReviewItems')).toBe(true));

  if (dismissal === 'Escape') fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  else closeItem(dialog);
  await waitFor(() => expect(link).toHaveFocus());
  await act(async () => { pending.resolve(answer(boardReview(boardItem()))); });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.queryByText('end_event_missing')).toBeNull();
});

it('keeps the first read failure and its retry inside the selected item drawer', async () => {
  let failed = false;
  mount({ lang: 'en', drawer: unexpectedWrite, respond: request => {
    if (request.endpoint === 'logLifecycle.vfMyQueue') return answer({ rows: [queueRow], total: 1 });
    if (request.endpoint === 'logLifecycle.vfReviewItems') {
      if (failed) return answer(boardReview(boardItem()));
      failed = true;
      return { ...answer(null), outcome: 'error', recovery: { retryable: true } };
    }
    return answer({ rows: [model], total: 1 });
  } });
  const link = await queueLink(queueRow.itemId);
  fireEvent.click(link);
  const panel = await screen.findByRole('dialog', { name: 'Item detail' });
  const dialog = within(panel);
  const retry = await dialog.findByRole('button', { name: 'Retry' });
  expect(dialog.getByRole('button', { name: 'Close details' })).toBeVisible();
  expect(dialog.queryByRole('link')).toBeNull();
  fireEvent.click(retry);
  expect(await dialog.findByText('end_event_missing')).toBeVisible();
  expect(await dialog.findByRole('link', { name: queueRow.itemId })).toBeVisible();
  closeItem(dialog);
  await waitFor(() => expect(link).toHaveFocus());
});

it.each(['forbidden', 'round_closed', 'binding_stale'] as const)('refreshes the board after a late %s decision refusal in another drawer', async refusal => {
  let reply!: (response: ActionResponse<unknown>) => void;
  let refused = false;
  const action = vi.fn(() => new Promise<ActionResponse<unknown>>(resolve => { reply = resolve; }));
  mount({ lang: 'en', drawer: action, respond: request => {
    if (request.endpoint === 'logLifecycle.vfMyQueue') {
      if (!refused) return answer({ rows: [queueRow, NEXT], total: 2 });
      if (refusal === 'forbidden') return { ...answer(null), outcome: 'forbidden' };
      return answer({ rows: [NEXT], total: 1 });
    }
    if (request.endpoint === 'logLifecycle.vfReviewItems') {
      const { itemId } = request.params as { itemId: string };
      return answer(boardReview(boardItem(itemId === NEXT.itemId ? NEXT : queueRow)));
    }
    return answer({ rows: [model], total: 1 });
  } });
  const first = await openItem(queueRow.itemId);
  enterReason(first);
  fireEvent.click(first.getByRole('button', { name: 'Record decision' }));
  expect(action).toHaveBeenCalledOnce();
  await discardAndOpenItem(NEXT.itemId);
  const review = listRegion('Review queue');
  expect(review.getByText('Total: 2')).toBeVisible();
  await act(async () => {
    refused = true;
    reply(refusal === 'forbidden'
      ? { ...writeEnvelope, outcome: 'forbidden', data: null, version: null, fieldErrors: [] }
      : invalidDecision(refusal));
  });
  if (refusal === 'forbidden') {
    expect(await review.findByText('You do not have access to this scope')).toBeVisible();
    expect(review.queryByText(/Total:/)).toBeNull();
    expect(review.queryByRole('link', { name: /VF-002/ })).toBeNull();
  } else {
    expect(await review.findByText('Total: 1')).toBeVisible();
    expect(await queueLink(NEXT.itemId)).toBeVisible();
  }
  expect(review.queryByRole('link', { name: /VF-001/ })).toBeNull();
  expect(await screen.findByRole('dialog', { name: NEXT.itemId })).toBeVisible();
});

it.each([
  { name: 'another reviewer saved first', code: 'supersedes_mismatch', notice: /Latest decision:.*Earlier reviewer/ },
  { name: 'write permission was revoked', code: 'forbidden', notice: /do not have permission/i },
  { name: 'the Round closed', code: 'round_closed', notice: /Items in a closed Round cannot be decided/i },
])('re-reads and retains the reason when $name', async ({ code, notice }) => {
  let refused = false;
  const action = vi.fn(async (): Promise<ActionResponse<unknown>> => {
    refused = true;
    return code === 'forbidden' ? { ...writeEnvelope, outcome: 'forbidden', data: null, version: null, fieldErrors: [] } : invalidDecision(code);
  });
  mount({ lang: 'en', drawer: action, respond: request => {
    if (request.endpoint === 'logLifecycle.vfMyQueue') {
      if (!refused) return answer({ rows: [queueRow, NEXT], total: 2 });
      if (code === 'forbidden') return { ...answer(null), outcome: 'forbidden' };
      return answer({ rows: [NEXT], total: 1 });
    }
    if (request.endpoint === 'logLifecycle.vfReviewItems') {
      if (refused && code === 'supersedes_mismatch') return answer(boardReview({
        ...boardItem(), currentDecision: earlier, decisionVersion: 1, pending: false, reason: SAVED_REASON, decisions: [earlier],
      }));
      return answer(boardReview(boardItem(), !refused));
    }
    return answer({ rows: [model], total: 1 });
  } });
  const dialog = await openItem(queueRow.itemId);
  enterReason(dialog);
  fireEvent.click(dialog.getByRole('button', { name: 'Record decision' }));
  expect((await dialog.findAllByText(notice)).length).toBeGreaterThan(0);
  expect(dialog.getByText(new RegExp(DRAFT_REASON))).toBeVisible();
  expect(dialog.queryByRole('button', { name: 'Record decision' })).toBeNull();
  expect(action).toHaveBeenCalledOnce();
  const review = listRegion('Review queue');
  if (code === 'forbidden') {
    expect(await review.findByText('You do not have access to this scope')).toBeVisible();
    expect(review.queryByText(/Total:/)).toBeNull();
    expect(review.queryByRole('link', { name: /VF-002/ })).toBeNull();
  } else {
    expect(await review.findByText('Total: 1')).toBeVisible();
    expect(await queueLink(NEXT.itemId)).toBeVisible();
  }
  expect(review.queryByRole('link', { name: /VF-001/ })).toBeNull();
  expect(dialog.getByText(new RegExp(DRAFT_REASON))).toBeVisible();
});

it.each([
  {
    name: 'the item became undecidable after remerge',
    reply: (): ActionResponse<unknown> => ({ ...writeEnvelope, outcome: 'invalid', data: null, version: null, fieldErrors: [{ path: ['itemId'], code: 'item_not_decidable' }] }),
    refreshed: () => ({ ...boardItem(), reviewState: 'hold' as const, pending: false, waitingReason: null, holdReasonCode: 'hold_after_remerge' }),
    notice: /This item cannot be decided in its current state\./,
    canReRecord: false,
  },
  {
    name: 'the item binding changed after remerge',
    reply: (): ActionResponse<unknown> => ({ ...writeEnvelope, outcome: 'invalid', data: null, version: null, fieldErrors: [{ path: ['verdictRevision'], code: 'binding_stale' }] }),
    refreshed: () => ({ ...boardItem(), decisionVersion: 1, binding: { ...boardItem().binding, verdictRevision: 'rev-2' } }),
    notice: /Item evidence changed, so the previous baseline cannot be recorded\./,
    canReRecord: true,
  },
  {
    name: 'the request identifier was already used',
    reply: (): ActionResponse<unknown> => ({ ...writeEnvelope, outcome: 'invalid', data: null, version: null, fieldErrors: [{ path: ['idempotencyKey'], code: 'decision_id_reused' }] }),
    refreshed: () => ({ ...boardItem(), currentDecision: earlier, decisionVersion: 1, pending: false, reason: SAVED_REASON, decisions: [earlier] }),
    notice: /This request identifier was already used for another decision\./,
    canReRecord: true,
  },
  {
    name: 'the write port reports idempotency_key_reuse',
    reply: (): ActionResponse<unknown> => ({
      ...writeEnvelope, outcome: 'error', data: null, version: null, message: 'idempotency_key_reuse',
      fieldErrors: [{ path: ['idempotencyKey'], code: 'idempotency_key_reuse' }],
    }),
    refreshed: () => ({ ...boardItem(), currentDecision: earlier, decisionVersion: 1, pending: false, reason: SAVED_REASON, decisions: [earlier] }),
    notice: /This request identifier was already used for another decision\./,
    canReRecord: true,
    keepsPreview: true,
  },
])('retains the draft and updates the preview according to the refusal when $name', async ({ reply, refreshed, notice, canReRecord, keepsPreview }) => {
  let refused = false;
  const action = vi.fn(async (): Promise<ActionResponse<unknown>> => {
    refused = true;
    return reply();
  });
  mount({ lang: 'en', drawer: action, respond: request => {
    if (request.endpoint === 'logLifecycle.vfMyQueue') {
      return refused ? answer({ rows: [NEXT], total: 1 }) : answer({ rows: [queueRow, NEXT], total: 2 });
    }
    if (request.endpoint === 'logLifecycle.vfReviewItems') {
      return answer(boardReview(refused ? refreshed() : boardItem()));
    }
    return answer({ rows: [model], total: 1 });
  } });
  const dialog = await openItem(queueRow.itemId);
  enterReason(dialog);
  fireEvent.click(dialog.getByRole('button', { name: 'Record decision' }));
  expect((await dialog.findAllByText(notice)).length).toBeGreaterThan(0);
  expect(dialog.getByText(new RegExp(DRAFT_REASON))).toBeVisible();
  if (canReRecord) expect(dialog.getByRole('button', { name: 'Re-record my decision' })).toBeVisible();
  else expect(dialog.queryByRole('button', { name: 'Re-record my decision' })).toBeNull();
  expect(action).toHaveBeenCalledOnce();
  const review = listRegion('Review queue');
  if (keepsPreview) {
    expect(review.getByText('Total: 2')).toBeVisible();
    expect(await queueLink(queueRow.itemId)).toBeVisible();
  } else {
    expect(await review.findByText('Total: 1')).toBeVisible();
    expect(await queueLink(NEXT.itemId)).toBeVisible();
    expect(review.queryByRole('link', { name: /VF-001/ })).toBeNull();
  }
});

it.each([
  { name: 'detail read denied', detail: { ...answer(null), outcome: 'forbidden' } as const },
  { name: 'hidden target', detail: answer(null) },
  { name: 'baseline attempt replaced', detail: answer(boardReview(null)) },
])('withdraws the preview and detail after $name', async ({ detail }) => {
  const query = mount({ drawer: unexpectedWrite, respond: request => {
    if (request.endpoint === 'logLifecycle.vfMyQueue') return answer({ rows: [queueRow], total: 1 });
    if (request.endpoint === 'logLifecycle.vfReviewItems') return detail;
    return answer({ rows: [model], total: 1 });
  } });
  fireEvent.click(await queueLink(queueRow.itemId));
  await waitFor(() => expect(query.mock.calls.filter(([request]) => request.endpoint === 'logLifecycle.vfMyQueue')).toHaveLength(2));
  await waitFor(() => expect(screen.queryByText(/VF-001 · 결함 후보/)).toBeNull());
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(listRegion(reviewTitle).queryByRole('status')).toBeNull();
  expect(listRegion(reviewTitle).getByRole('link', { name: '전체 보기' })).toBeVisible();
  expect(await screen.findByRole('table', { name: projectTitle })).toBeVisible();
});

it('drops the draft when the reviewer switches items', async () => {
  mount({ lang: 'en', drawer: unexpectedWrite, respond: request => {
    if (request.endpoint === 'logLifecycle.vfMyQueue') return answer({ rows: [queueRow, NEXT] });
    if (request.endpoint === 'logLifecycle.vfReviewItems') {
      return answer(boardReview(boardItem((request.params as { itemId: string }).itemId === NEXT.itemId ? NEXT : queueRow)));
    }
    return answer({ rows: [model], total: 1 });
  } });
  const first = await openItem(queueRow.itemId);
  enterReason(first);
  closeItem(first);
  closeItem(await discardAndOpenItem(NEXT.itemId));
  const reopened = await openItem(queueRow.itemId);
  expect(reopened.getByLabelText(reasonLabel)).toHaveValue('');
});

it('retires the open drawer and its draft when the session changes', async () => {
  let switchSession: (() => void) | undefined;
  mount({ lang: 'en', drawer: unexpectedWrite, onSessionSwitch: change => { switchSession = change; }, respond: request => {
    if (request.endpoint === 'logLifecycle.vfMyQueue') return answer({ rows: [queueRow] });
    if (request.endpoint === 'logLifecycle.vfReviewItems') return answer(boardReview(boardItem()));
    return answer({ rows: [model], total: 1 });
  } });
  enterReason(await openItem(queueRow.itemId));
  switchSession?.();
  expect(screen.queryByRole('dialog')).toBeNull();
  expect((await openItem(queueRow.itemId)).getByLabelText(reasonLabel)).toHaveValue('');
});

it('keeps an unconfirmed write pending confirmation and rechecks the same request', async () => {
  const action = vi.fn(async (_request: MenuAction) => unconfirmedDecision);
  mount({ lang: 'en', drawer: action, respond: request => {
    if (request.endpoint === 'logLifecycle.vfMyQueue') return answer({ rows: [queueRow] });
    if (request.endpoint === 'logLifecycle.vfReviewItems') return answer(boardReview(boardItem()));
    return answer({ rows: [model], total: 1 });
  } });
  const dialog = await openItem(queueRow.itemId);
  enterReason(dialog);
  fireEvent.click(dialog.getByRole('button', { name: 'Record decision' }));
  const recheck = await dialog.findByRole('button', { name: 'Re-check same request' });
  expect(await dialog.findByRole('button', { name: 'Record decision' })).toBeDisabled();
  expect(dialog.queryByRole('button', { name: 'Change decision' })).toBeNull();
  expect(await queueLink(queueRow.itemId)).toBeVisible();
  fireEvent.click(recheck);
  await waitFor(() => expect(action).toHaveBeenCalledTimes(2));
  expect(action.mock.calls[1]![0]).toEqual(action.mock.calls[0]![0]);
});

it('refreshes the queue after a refused same-request recheck while keeping the attempt unconfirmed', async () => {
  let refused = false;
  const action = vi.fn(async (_request: MenuAction): Promise<ActionResponse<unknown>> => {
    if (action.mock.calls.length === 1) return unconfirmedDecision;
    refused = true;
    return { ...writeEnvelope, outcome: 'forbidden', data: null, version: null, fieldErrors: [] };
  });
  mount({ lang: 'en', drawer: action, respond: request => {
    if (request.endpoint === 'logLifecycle.vfMyQueue') return refused
      ? { ...answer(null), outcome: 'forbidden' }
      : answer({ rows: [queueRow], total: 1 });
    if (request.endpoint === 'logLifecycle.vfReviewItems') return answer(boardReview(boardItem(), !refused));
    return answer({ rows: [model], total: 1 });
  } });
  const dialog = await openItem(queueRow.itemId);
  enterReason(dialog);
  fireEvent.click(dialog.getByRole('button', { name: 'Record decision' }));
  const recheck = await dialog.findByRole('button', { name: 'Re-check same request' });
  expect(await queueLink(queueRow.itemId)).toBeVisible();
  fireEvent.click(recheck);
  const review = listRegion('Review queue');
  expect(await review.findByText('You do not have access to this scope')).toBeVisible();
  expect(review.queryByText(/Total:/)).toBeNull();
  expect(review.queryByRole('link', { name: /VF-001/ })).toBeNull();
  expect(await dialog.findByText(new RegExp(DRAFT_REASON))).toBeVisible();
  expect(dialog.getByRole('button', { name: 'Re-check same request' })).toHaveAttribute('aria-disabled', 'true');
  expect(action.mock.calls).toHaveLength(2);
  expect(action.mock.calls[1]![0]).toEqual(action.mock.calls[0]![0]);
});

it.each(['queue access denied', 'a new attempt for the same item'])('keeps the drawer on queue denial and retires it on replacement ($change)', async change => {
  const replacement = { ...queueRow, attemptId: modelId };
  let changed = false;
  mount({ lang: 'en', drawer: async () => { changed = true; return unconfirmedDecision; }, respond: request => {
    if (request.endpoint === 'logLifecycle.vfMyQueue') {
      if (!changed) return answer({ rows: [queueRow], total: 1 });
      if (change === 'queue access denied') return { ...answer(null), outcome: 'forbidden' };
      return answer({ rows: [replacement], total: 1 });
    }
    if (request.endpoint === 'logLifecycle.vfReviewItems') {
      const { attemptId: requestedAttempt } = request.params as { attemptId: string };
      return answer(boardReview(boardItem(requestedAttempt === replacement.attemptId ? replacement : queueRow)));
    }
    return answer({ rows: [model], total: 1 });
  } });
  const dialog = await openItem(queueRow.itemId);
  enterReason(dialog);
  fireEvent.click(dialog.getByRole('button', { name: 'Record decision' }));
  if (change === 'queue access denied') {
    const review = listRegion('Review queue');
    expect(await review.findByText('You do not have access to this scope')).toBeVisible();
    const recheck = within(await screen.findByRole('dialog', { name: queueRow.itemId })).getByRole('button', { name: 'Re-check same request' });
    expect(recheck).toBeEnabled();
    expect(review.queryByText(/Total:/)).toBeNull();
    expect(review.queryByRole('link', { name: /VF-001/ })).toBeNull();
  } else {
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(await queueLink(queueRow.itemId)).toHaveAttribute('href', expect.stringContaining(`attempt=${replacement.attemptId}`));
    expect((await openItem(queueRow.itemId)).getByLabelText(reasonLabel)).toHaveValue('');
  }
});

it('requests in-progress projects ordered by recent project activity without changing columns or the registration picker', async () => {
  const first = { ...model, id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', code: 'Z-900', name: '최근 작업 모델' };
  const second = { ...model, id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2', code: 'A-100', name: '이전 작업 모델' };
  const boardQuery = mount({
    review: false,
    respond: () => answer({ rows: [first, second], total: 6 }),
  });

  await screen.findByText('최근 작업 모델');
  const table = screen.getByRole('table', { name: projectTitle });
  const rows = within(table).getAllByRole('row');
  expect(rows).toHaveLength(3);
  expect(rows[1]).toHaveTextContent('최근 작업 모델');
  expect(rows[2]).toHaveTextContent('이전 작업 모델');
  expect(within(rows[0]!).getAllByRole('columnheader').map(h => h.textContent)).toEqual([
    '모델', '설비사', '개발 단계', '최근 차수', '자동 검증', 'Gate', '작업',
  ]);
  expect(boardQuery.mock.calls.find(([request]) => request.endpoint === 'logLifecycle.models')?.[0].params).toEqual({
    q: null,
    page: 0,
    pageSize: 4,
    includeClosedProjects: false,
    filters: [{ id: 'stage', op: 'isNotEmpty' }],
    sorting: [{ id: 'projectActivity', desc: true }],
  });

  cleanup();
  const pickerQuery = mount({
    register: true,
    review: false,
    respond: () => answer({ rows: [second, first], total: 2 }),
  });
  await screen.findByText(/A-100/);
  const pickerParams = pickerQuery.mock.calls.find(([request]) => request.endpoint === 'logLifecycle.models')?.[0].params;
  expect(pickerParams).toEqual({ q: null, page: 0, pageSize: 10 });
});

it('refreshes the in-progress projects preview when a VF decision succeeds in the start-board drawer and moves the fifth project into the displayed four', async () => {
  const projects = [1, 2, 3, 4, 5].map(index => ({
    ...model,
    id: `aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa${index}`,
    code: `ACT-${index}`,
    name: `프로젝트 ${index}`,
    project: {
      projectId: `bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb${index}`,
      stage: 'alpha',
      latestRound: { id: `cccccccc-cccc-4ccc-8ccc-ccccccccccc${index}`, seq: index, status: 'open' },
    },
  }));
  const fifth = projects[4]!;
  const fifthQueueRow = {
    ...queueRow,
    itemId: 'VF-500',
    projectId: fifth.project.projectId,
    roundId: fifth.project.latestRound.id,
    modelCode: fifth.code,
  };
  let saved = false;
  const action = vi.fn(async (): Promise<ActionResponse<unknown>> => {
    saved = true;
    return {
      ...writeEnvelope,
      outcome: 'ok',
      version: null,
      fieldErrors: [],
      data: {
        decisionId: '11111111-1111-4111-8111-111111111111',
        requestId: fifthQueueRow.requestId,
        itemId: fifthQueueRow.itemId,
        verdictRevision: 'rev-1',
        decisionDigest: 'd'.repeat(64),
        decisionVersion: 1,
        recordedAt: '2026-12-14T00:00:00.000Z',
      },
    };
  });
  mount({
    lang: 'en',
    drawer: action,
    respond: request => {
      if (request.endpoint === 'logLifecycle.vfMyQueue') {
        return saved ? answer({ rows: [], total: 0 }) : answer({ rows: [fifthQueueRow], total: 1 });
      }
      if (request.endpoint === 'logLifecycle.vfReviewItems') {
        const item = boardItem(fifthQueueRow);
        return answer(boardReview(saved
          ? { ...item, pending: false, waitingReason: null, currentDecision: earlier, decisionVersion: 1, reason: DRAFT_REASON, decisions: [earlier] }
          : item));
      }
      const ordered = saved ? [fifth, projects[0]!, projects[1]!, projects[2]!] : projects.slice(0, 4);
      return answer({ rows: ordered, total: 5 });
    },
  });

  const projectTable = () => within(screen.getByRole('table', { name: 'Development projects in progress' }));
  await screen.findByText('프로젝트 1');
  expect(projectTable().queryByText('프로젝트 5')).toBeNull();
  expect(projectTable().getByText('프로젝트 4')).toBeVisible();

  const dialog = await openItem(fifthQueueRow.itemId);
  enterReason(dialog);
  fireEvent.click(dialog.getByRole('button', { name: 'Record decision' }));
  await waitFor(() => expect(action).toHaveBeenCalledOnce());

  await waitFor(() => expect(projectTable().getByText('프로젝트 5')).toBeVisible());
  const rows = projectTable().getAllByRole('row');
  expect(rows).toHaveLength(5);
  expect(rows[1]).toHaveTextContent('프로젝트 5');
  expect(projectTable().queryByText('프로젝트 4')).toBeNull();
});

it('withholds the project count and rows on a held refetch after a save', async () => {
  const projects = [1, 2, 3, 4, 5].map(index => ({
    ...model,
    id: `aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa${index}`,
    code: `ACT-${index}`,
    name: `프로젝트 ${index}`,
    project: {
      projectId: `bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb${index}`,
      stage: 'alpha',
      latestRound: { id: `cccccccc-cccc-4ccc-8ccc-ccccccccccc${index}`, seq: index, status: 'open' },
    },
  }));
  const fifth = projects[4]!;
  const fifthQueueRow = {
    ...queueRow,
    itemId: 'VF-500',
    projectId: fifth.project.projectId,
    roundId: fifth.project.latestRound.id,
    modelCode: fifth.code,
  };
  let saved = false;
  let modelsReadCount = 0;
  const firstRead = pendingRead();
  const heldRefetch = pendingRead();
  const action = vi.fn(async (): Promise<ActionResponse<unknown>> => {
    saved = true;
    return {
      ...writeEnvelope,
      outcome: 'ok',
      version: null,
      fieldErrors: [],
      data: {
        decisionId: '11111111-1111-4111-8111-111111111111',
        requestId: fifthQueueRow.requestId,
        itemId: fifthQueueRow.itemId,
        verdictRevision: 'rev-1',
        decisionDigest: 'd'.repeat(64),
        decisionVersion: 1,
        recordedAt: '2026-12-14T00:00:00.000Z',
      },
    };
  });
  mount({
    lang: 'en',
    drawer: action,
    respond: request => {
      if (request.endpoint === 'logLifecycle.vfMyQueue') {
        return saved ? answer({ rows: [], total: 0 }) : answer({ rows: [fifthQueueRow], total: 1 });
      }
      if (request.endpoint === 'logLifecycle.vfReviewItems') {
        const item = boardItem(fifthQueueRow);
        return answer(boardReview(saved
          ? { ...item, pending: false, waitingReason: null, currentDecision: earlier, decisionVersion: 1, reason: DRAFT_REASON, decisions: [earlier] }
          : item));
      }
      modelsReadCount += 1;
      return modelsReadCount === 1 ? firstRead.promise : heldRefetch.promise;
    },
  });

  const projectRegion = listRegion('Development projects in progress');
  expectLoading(projectRegion);
  expect(projectRegion.getByRole('status')).toHaveTextContent('Loading…');

  await act(async () => firstRead.resolve(answer({ rows: projects.slice(0, 4), total: 5 })));
  await projectRegion.findByText('프로젝트 1');
  expect(projectRegion.getByRole('status')).toHaveTextContent('4 of 5');
  expect(projectRegion.getByRole('table')).toHaveAttribute('aria-busy', 'false');

  const dialog = await openItem(fifthQueueRow.itemId);
  enterReason(dialog);
  fireEvent.click(dialog.getByRole('button', { name: 'Record decision' }));
  await waitFor(() => expect(modelsReadCount).toBe(2));

  expect(projectRegion.getByRole('status')).toHaveTextContent('Loading…');
  expect(projectRegion.queryByText('프로젝트 1')).toBeNull();
  expect(projectRegion.getByRole('table')).toHaveAttribute('aria-busy', 'true');

  await act(async () => heldRefetch.resolve(answer({ rows: [fifth, projects[0]!, projects[1]!, projects[2]!], total: 5 })));
  await waitFor(() => expect(projectRegion.getByText('프로젝트 5')).toBeVisible());
  expect(projectRegion.getByRole('table')).toHaveAttribute('aria-busy', 'false');
  expect(projectRegion.getByRole('status')).toHaveTextContent('4 of 5');
});

it('withholds the empty project preview and count on a held refetch after a save', async () => {
  let saved = false;
  let modelsReadCount = 0;
  const heldRefetch = pendingRead();
  const action = vi.fn(async (): Promise<ActionResponse<unknown>> => {
    saved = true;
    return {
      ...writeEnvelope,
      outcome: 'ok',
      version: null,
      fieldErrors: [],
      data: {
        decisionId: '11111111-1111-4111-8111-111111111111',
        requestId: queueRow.requestId,
        itemId: queueRow.itemId,
        verdictRevision: 'rev-1',
        decisionDigest: 'd'.repeat(64),
        decisionVersion: 1,
        recordedAt: '2026-12-14T00:00:00.000Z',
      },
    };
  });
  mount({
    lang: 'en',
    drawer: action,
    respond: request => {
      if (request.endpoint === 'logLifecycle.vfMyQueue') {
        return answer({ rows: [queueRow], total: 1 });
      }
      if (request.endpoint === 'logLifecycle.vfReviewItems') {
        const item = boardItem(queueRow);
        return answer(boardReview(saved
          ? { ...item, pending: false, waitingReason: null, currentDecision: earlier, decisionVersion: 1, reason: DRAFT_REASON, decisions: [earlier] }
          : item));
      }
      modelsReadCount += 1;
      return modelsReadCount === 1 ? answer({ rows: [], total: 0 }) : heldRefetch.promise;
    },
  });

  const projectRegion = listRegion('Development projects in progress');
  await projectRegion.findByText('There are no in-progress projects.');
  expect(projectRegion.getByRole('status')).toHaveTextContent('Total: 0');
  expect(projectRegion.queryByRole('table')).toBeNull();

  const dialog = await openItem(queueRow.itemId);
  enterReason(dialog);
  fireEvent.click(dialog.getByRole('button', { name: 'Record decision' }));
  await waitFor(() => expect(modelsReadCount).toBe(2));

  expect(projectRegion.queryByText('There are no in-progress projects.')).toBeNull();
  expect(projectRegion.getByRole('status')).toHaveTextContent('Loading…');
  expect(projectRegion.getByRole('table')).toHaveAttribute('aria-busy', 'true');

  await act(async () => heldRefetch.resolve(answer({ rows: [], total: 0 })));
  expect(projectRegion.getByText('There are no in-progress projects.')).toBeVisible();
  expect(projectRegion.getByRole('status')).toHaveTextContent('Total: 0');
});

it('keeps answered review cell DOM nodes across later renders and hides old rows, total, and labels during a held re-read', async () => {
  const firstRow = { ...queueRow, waitingReason: 'undecided' as const };
  const surviving = { ...NEXT, waitingReason: 'binding_changed' as const };
  let saved = false;
  let queueReadCount = 0;
  const heldQueueRefetch = pendingRead();
  const action = vi.fn(async (): Promise<ActionResponse<unknown>> => {
    saved = true;
    return {
      ...writeEnvelope,
      outcome: 'ok',
      version: null,
      fieldErrors: [],
      data: {
        decisionId: '11111111-1111-4111-8111-111111111111',
        requestId: firstRow.requestId,
        itemId: firstRow.itemId,
        verdictRevision: 'rev-1',
        decisionDigest: 'd'.repeat(64),
        decisionVersion: 1,
        recordedAt: '2026-12-14T00:00:00.000Z',
      },
    };
  });
  mount({
    lang: 'en',
    drawer: action,
    itemLabels: rows => new Map(rows.map(row => [row, { itemText: `label:${row.itemId}`, requestSuffix: '' }])),
    respond: request => {
      if (request.endpoint === 'logLifecycle.vfMyQueue') {
        queueReadCount += 1;
        return queueReadCount === 1
          ? answer({ rows: [firstRow, surviving], total: 2 })
          : heldQueueRefetch.promise;
      }
      if (request.endpoint === 'logLifecycle.vfReviewItems') {
        const item = boardItem(firstRow);
        return answer(boardReview(saved
          ? { ...item, pending: false, waitingReason: null, currentDecision: earlier, decisionVersion: 1, reason: DRAFT_REASON, decisions: [earlier] }
          : item));
      }
      return answer({ rows: [model], total: 1 });
    },
  });

  const reviewRegion = listRegion('Review queue');
  const badgeBefore = await reviewRegion.findByText('Evidence changed · Re-decide');
  const linkBefore = reviewRegion.getByRole('link', { name: /label:VF-002/ });
  expect(reviewRegion.getByRole('status')).toHaveTextContent('Total: 2');
  expect(reviewRegion.getByRole('table')).toHaveAttribute('aria-busy', 'false');

  // Later renders of BoardLists and ReviewRead do not remount answered review cells.
  const searchbox = screen.getByRole('searchbox');
  fireEvent.change(searchbox, { target: { value: 'M' } });
  const dialog = await openItem(queueRow.itemId);
  expect(reviewRegion.getByText('Evidence changed · Re-decide')).toBe(badgeBefore);
  expect(badgeBefore.isConnected).toBe(true);
  expect(reviewRegion.getByRole('link', { name: /label:VF-002/ })).toBe(linkBefore);
  expect(linkBefore.isConnected).toBe(true);

  enterReason(dialog);
  fireEvent.click(dialog.getByRole('button', { name: 'Record decision' }));
  await waitFor(() => expect(queueReadCount).toBe(2));

  // While the protected cursor list is re-reading, hide the previous rows, total, and formatted labels.
  expect(reviewRegion.getByRole('table')).toHaveAttribute('aria-busy', 'true');
  expect(reviewRegion.getByRole('status')).toHaveTextContent('Loading…');
  expect(reviewRegion.queryByText('Evidence changed · Re-decide')).toBeNull();
  expect(reviewRegion.queryByRole('link', { name: /VF-001/ })).toBeNull();
  expect(reviewRegion.queryByRole('link', { name: /VF-002/ })).toBeNull();
  expect(reviewRegion.queryByText(/label:VF-001/)).toBeNull();
  expect(reviewRegion.queryByText(/label:VF-002/)).toBeNull();

  await act(async () => heldQueueRefetch.resolve(answer({ rows: [surviving], total: 1 })));
  await waitFor(() => expect(reviewRegion.getByRole('status')).toHaveTextContent('Total: 1'));
  expect(reviewRegion.getByRole('table')).toHaveAttribute('aria-busy', 'false');
  expect(reviewRegion.queryByRole('link', { name: /VF-001/ })).toBeNull();
  const badgeAfter = reviewRegion.getByText('Evidence changed · Re-decide');
  const linkAfter = reviewRegion.getByRole('link', { name: /label:VF-002/ });
  expect(badgeAfter).toBeVisible();
  expect(linkAfter).toBeVisible();

  fireEvent.change(searchbox, { target: { value: '' } });
  expect(reviewRegion.getByText('Evidence changed · Re-decide')).toBe(badgeAfter);
  expect(badgeAfter.isConnected).toBe(true);
  expect(reviewRegion.getByRole('link', { name: /label:VF-002/ })).toBe(linkAfter);
  expect(linkAfter.isConnected).toBe(true);
});

it('hides the old empty review preview and count badge while a re-read is held', async () => {
  let queueReadCount = 0;
  const heldQueueRefetch = pendingRead();
  let invalidateReview!: () => Promise<unknown>;
  function Trigger() {
    const { run } = useMenuAction(actionNamed('itemDecide'));
    invalidateReview = () => run({
      requestId, itemId: queueRow.itemId, expectedVersion: 0, choice: 'confirm', reason: DRAFT_REASON,
      verdictRevision: 'rev-1', snapshotDigest: 'a'.repeat(64), claimDigest: 'b'.repeat(64),
      membershipDigest: 'c'.repeat(64), evidenceDigest: 'd'.repeat(64), ruleDigest: 'e'.repeat(64),
    });
    return null;
  }
  mount({
    lang: 'en',
    drawer: async () => ({ ...writeEnvelope, outcome: 'ok', version: null, fieldErrors: [], data: {} }),
    extra: <Trigger />,
    respond: request => {
      if (request.endpoint === 'logLifecycle.vfMyQueue') {
        queueReadCount += 1;
        return queueReadCount === 1 ? answer({ rows: [], total: 0 }) : heldQueueRefetch.promise;
      }
      return answer({ rows: [model], total: 1 });
    },
  });

  const reviewRegion = listRegion('Review queue');
  await reviewRegion.findByText('No review items are ready for your decision.');
  expect(reviewRegion.getByRole('status')).toHaveTextContent('Total: 0');
  expect(reviewRegion.queryByRole('table')).toBeNull();

  await act(async () => { await invalidateReview(); });
  await waitFor(() => expect(queueReadCount).toBe(2));

  expect(reviewRegion.queryByText('No review items are ready for your decision.')).toBeNull();
  expect(reviewRegion.getByRole('status')).toHaveTextContent('Loading…');
  expect(reviewRegion.getByRole('table')).toHaveAttribute('aria-busy', 'true');

  await act(async () => heldQueueRefetch.resolve(answer({ rows: [], total: 0 })));
  expect(await reviewRegion.findByText('No review items are ready for your decision.')).toBeVisible();
  expect(reviewRegion.getByRole('status')).toHaveTextContent('Total: 0');
  expect(reviewRegion.queryByRole('table')).toBeNull();
});

it('start board refresh masks tables and preserves independent VF preview', async () => {
  const projects = pendingRead();
  const reviews = pendingRead();
  const models = endpointNamed('models');
  const queue = { ...models, id: 'logLifecycle.vfMyQueue', menuId: 'log-my-queue' };
  const refreshLists = { ...actionNamed('projectCreate'), invalidates: [models, queue] };
  let refresh!: () => Promise<unknown>;
  function Trigger() {
    const { run } = useMenuAction(refreshLists);
    refresh = () => run({ modelId });
    return null;
  }
  let refreshed = false;
  const query = mount({
    lang: 'en',
    extra: <Trigger />,
    drawer: async () => ({ ...writeEnvelope, outcome: 'ok', version: null, fieldErrors: [], data: {} }),
    respond: request => {
      if (request.endpoint === 'logLifecycle.vfReviewItems') return answer(boardReview(boardItem()));
      if (request.endpoint === 'logLifecycle.vfMyQueue') return refreshed ? reviews.promise : answer({ rows: [queueRow], total: 1 });
      return refreshed ? projects.promise : answer({ rows: [model], total: 1 });
    },
  });
  const development = listRegion('Development projects in progress');
  const review = listRegion('Review queue');
  await development.findByText(model.code);
  const dialog = await openItem(queueRow.itemId);
  enterReason(dialog);
  refreshed = true;
  await act(async () => { await refresh(); });
  await waitFor(() => {
    expectLoading(development);
    expectLoading(review);
    expect(development.getByRole('status')).toHaveTextContent('Loading…');
    expect(review.getByRole('status')).toHaveTextContent('Loading…');
  });
  expect(dialog.getByLabelText(reasonLabel)).toHaveValue(DRAFT_REASON);
  expect(query.mock.calls.filter(([request]) => request.endpoint === 'logLifecycle.vfReviewItems')).toHaveLength(1);
  await act(async () => projects.resolve(answer({ rows: [model], total: 1 })));
  await development.findByText(model.code);
  expectLoading(review);
  await act(async () => reviews.resolve(answer({ rows: [queueRow], total: 1 })));
  await queueLink(queueRow.itemId);
  expect(dialog.getByLabelText(reasonLabel)).toHaveValue(DRAFT_REASON);
});

it.each([true, false])('protected A entry requires a valid subject without fallback (picker: %s)', async register => {
  const read = protectedLifecycleApi.useRead;
  const stripProof = vi.spyOn(protectedLifecycleApi, 'useRead').mockImplementation((...args) =>
    ({ ...read(...args), protection: undefined }) as unknown as ReturnType<typeof read>);
  const query = mount({ register, review: false, respond: () => answer({ rows: [model], total: 1 }) });
  await waitFor(() => expect(query).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(stripProof.mock.results.some(result =>
    (result.value?.data as { rows?: Model[] } | null)?.rows?.length === 1)).toBe(true));
  expect(screen.queryByText(/합성 모델 A/)).toBeNull();
  expect(screen.queryByText('1개')).toBeNull();
});

it('protected A entry withholds the Board review list when the cursor answer is malformed', async () => {
  mount({ respond: request => request.endpoint === 'logLifecycle.vfMyQueue'
    ? answer({ rows: { ...queueRow }, total: 17 }) : answer({ rows: [model], total: 1 }) });
  const review = listRegion(reviewTitle);
  expect(await review.findByRole('button', { name: '다시 시도' })).toBeVisible();
  expect(review.queryByRole('table')).toBeNull();
  expect(review.queryByRole('status')).toBeNull();
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('withholds previous project rows and marks the table busy while a new project search is held', async () => {
  const searchedModel = { ...model, id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2', code: 'SYN-2', name: '합성 모델 B' };
  const heldSearch = pendingRead();
  let modelsReadCount = 0;
  const query = mount({
    lang: 'en',
    respond: request => {
      if (request.endpoint === 'logLifecycle.vfMyQueue') return answer({ rows: [queueRow], total: 1 });
      modelsReadCount += 1;
      return (request.params as { q?: string | null }).q ? heldSearch.promise : answer({ rows: [model], total: 1 });
    },
  });

  const projectRegion = listRegion('Development projects in progress');
  expect(await projectRegion.findByRole('link', { name: /합성 모델 A/ })).toBeVisible();
  expect(projectRegion.getByRole('table')).toHaveAttribute('aria-busy', 'false');

  const queueStatus = await listRegion('Review queue').findByRole('status');
  expect(queueStatus).toHaveTextContent('Total: 1');

  const field = screen.getByRole('searchbox');
  fireEvent.change(field, { target: { value: 'SYN-2' } });
  fireEvent.submit(field.closest('form')!);
  await waitFor(() => expect(modelsReadCount).toBe(2));
  expect(query.mock.calls.some(([request]) => (request.params as { q?: string | null }).q === 'SYN-2')).toBe(true);

  expect(projectRegion.getByRole('table')).toHaveAttribute('aria-busy', 'true');
  expect(projectRegion.getByRole('status')).toHaveTextContent('Loading…');
  expect(listRegion('Review queue').getByRole('status')).toBe(queueStatus);
  expect(queueStatus).toHaveTextContent('Total: 1');
  expect(query.mock.calls.filter(([request]) => request.endpoint === 'logLifecycle.vfMyQueue')).toHaveLength(1);
  expect(projectRegion.queryByRole('link', { name: /합성 모델 A/ })).toBeNull();

  await act(async () => heldSearch.resolve(answer({ rows: [searchedModel], total: 1 })));
  expect(await projectRegion.findByRole('link', { name: /합성 모델 B/ })).toBeVisible();
  expect(projectRegion.queryByRole('link', { name: /합성 모델 A/ })).toBeNull();
  expect(projectRegion.getByRole('table')).toHaveAttribute('aria-busy', 'false');
});

describe('an unsent reason in the review preview (#4801)', () => {
  const discardQuestion = () => screen.queryByRole('alertdialog', { name: 'Discard what you were writing?' });
  const answerQuestion = (name: 'Keep editing' | 'Discard') => fireEvent.click(within(discardQuestion()!).getByRole('button', { name }));
  const reloadAsks = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
  const openDialog = (id: string) => screen.queryByRole('dialog', { name: id });
  const clickRow = async (id: string) => fireEvent.click(await queueLink(id));
  function Leave() {
    const { navigate, linkTo } = usePlatform();
    const leave = useLeaveRequest();
    return <><button type="button" onClick={() => navigate(linkTo('log-models'))}>Leave</button>{leave && <p>Leave question</p>}</>;
  }
  async function openWith(text?: string) {
    const write = vi.fn(async (): Promise<ActionResponse<unknown>> => ({ ...writeEnvelope, outcome: 'ok', version: '1', data: {}, fieldErrors: [] }));
    mount({ lang: 'en', drawer: write, extra: <Leave />, respond: request => {
      if (request.endpoint === 'logLifecycle.vfMyQueue') return answer({ rows: [queueRow, NEXT] });
      if (request.endpoint === 'logLifecycle.vfReviewItems') return answer(boardReview(boardItem({ ...queueRow, itemId: String((request.params as { itemId?: string }).itemId) })));
      return answer({ rows: [model], total: 1 });
    } });
    const dialog = await openItem(queueRow.itemId);
    if (text) enterReason(dialog);
    return { dialog, write };
  }

  it.each(['open', 'closed'])('asks before another row when the preview is %s, and «Keep editing» keeps it', async state => {
    const { dialog } = await openWith(DRAFT_REASON);
    if (state === 'closed') closeItem(dialog);
    expect(discardQuestion()).toBeNull();
    await clickRow(NEXT.itemId);
    expect(discardQuestion()).toBeVisible();
    answerQuestion('Keep editing');
    await waitFor(() => expect(discardQuestion()).toBeNull());
    expect(openDialog(NEXT.itemId)).toBeNull();
    const kept = await openItem(queueRow.itemId);
    expect(discardQuestion()).toBeNull();
    expect(kept.getByLabelText(reasonLabel)).toHaveValue(DRAFT_REASON);
    await clickRow(NEXT.itemId);
    answerQuestion('Discard');
    const next = within(await screen.findByRole('dialog', { name: NEXT.itemId }));
    expect(next.getByLabelText(reasonLabel)).toHaveValue('');
    expect((await queueLink(NEXT.itemId)).closest('[role="row"]')).toHaveAttribute('aria-current', 'true');
    expect(reloadAsks()).toBe(false);
  });

  it('asks before another menu and a reload, also once the preview is closed', async () => {
    const { dialog } = await openWith(DRAFT_REASON);
    closeItem(dialog);
    expect(reloadAsks()).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Leave' }));
    expect(screen.getByText('Leave question')).toBeVisible();
  });

  it.each(['nothing was typed', 'the decision was saved'])('asks nothing when %s', async state => {
    const saved = state === 'the decision was saved';
    const { dialog, write } = await openWith(saved ? DRAFT_REASON : undefined);
    if (saved) {
      fireEvent.click(dialog.getByRole('button', { name: 'Record decision' }));
      await waitFor(() => expect(write).toHaveBeenCalledOnce());
    }
    await waitFor(() => expect(reloadAsks()).toBe(false));
    await clickRow(NEXT.itemId);
    expect(discardQuestion()).toBeNull();
    expect(await screen.findByRole('dialog', { name: NEXT.itemId })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Leave' }));
    expect(screen.queryByText('Leave question')).toBeNull();
  });

  it.each(['ok', 'forbidden'] as const)('closes the question once the decision being sent is answered %s, and opens the chosen row only when it was saved', async outcome => {
    let reply!: (response: ActionResponse<unknown>) => void;
    const { dialog, write } = await openWith(DRAFT_REASON);
    write.mockImplementation(() => new Promise(resolve => { reply = resolve; }));
    fireEvent.click(dialog.getByRole('button', { name: 'Record decision' }));
    await waitFor(() => expect(write).toHaveBeenCalledOnce());
    await clickRow(NEXT.itemId);
    expect(discardQuestion()).toBeVisible();
    await act(async () => { reply({ ...writeEnvelope, outcome, version: '1', data: {}, fieldErrors: [] }); });
    await waitFor(() => expect(discardQuestion()).toBeNull());
    if (outcome === 'ok') expect(await screen.findByRole('dialog', { name: NEXT.itemId })).toBeVisible();
    else expect(openDialog(NEXT.itemId)).toBeNull();
  });
});

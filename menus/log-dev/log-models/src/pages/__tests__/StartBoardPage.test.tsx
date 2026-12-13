// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Cpu } from 'lucide-react';
import { groupId, menuPermission, spaceId, type ApiResponse, type MenuQuery } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { memoryStorage, testAdapter, testSession } from '@ap/kernel/testing';
import { ITEM_DECIDE, PROJECT_MANAGE, ROUND_MANAGE, type Model } from '../../endpoints';
import { manifests } from '../../index';
import { setStartBoardReviewSource } from '../../start-board-review-slot';
import StartBoardPage, { RegistrationEntry } from '../StartBoardPage';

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
const registry = createRegistry({
  permissions: [PROJECT_MANAGE, ROUND_MANAGE, ITEM_DECIDE, catalogManage],
  spaces: [{ id: spaceId('logDev'), label: { ko: '로그', en: 'Log' }, description: { ko: '로그 개발', en: 'Log development' }, homeMenuId: 'log-start-board' }],
  groups: [{ id: groupId('logModels'), label: { ko: '모델', en: 'Models' }, icon: Cpu, space: spaceId('logDev') }],
  menus: [
    ...manifests,
    { ...manifests[0]!, id: 'log-my-queue', primary: false, path: '/log/my-queue' },
    { ...manifests[0]!, id: 'log-knowledge-catalog', primary: false, path: '/log/catalog', pageKeys: ['tab', 'focus'] },
  ],
});
const answer = (data: unknown): ApiResponse<never> =>
  ({ outcome: 'ok', data, assessments: [], trust: null, correlationId: 'fixture' }) as ApiResponse<never>;

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(420);
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1000);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); setStartBoardReviewSource(null); });

function mount({ upload = true, review = true, register = false, manage = true, respond }: {
  upload?: boolean; review?: boolean; register?: boolean; manage?: boolean;
  respond: (query: MenuQuery) => ApiResponse<never> | Promise<ApiResponse<never>>;
}) {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  setStartBoardReviewSource({
    endpoint: {
      id: 'logLifecycle.vfMyQueue', menuId: 'log-my-queue', permission: 'platform:view', requiresScope: false,
      context: {}, kinds: [], mergeTimeDomain: false, paramKeys: { order: true, limit: true, cursor: true },
    },
    alsoInvalidatedBy: [],
    reviewKindText: () => ({ ko: '결함 후보', en: 'Defect candidate' }),
    waitingText: reason => reason === 'binding_changed'
      ? { ko: '근거 변경 · 다시 결정', en: 'Evidence changed · Re-decide' }
      : { ko: '결정 필요', en: 'Decision needed' },
  });
  const menuQuery = vi.fn(async (query: MenuQuery) => respond(query));
  const session = testSession(['platform:view', ...(manage ? [PROJECT_MANAGE, catalogManage] : []), ...(upload ? [ROUND_MANAGE] : []), ...(review ? [ITEM_DECIDE] : [])]);
  const adapter = testAdapter({
    session: () => session,
    menuQuery,
  });
  window.history.replaceState(null, '', register ? '/logDev/log-models?v=1' : '/logDev/log-start-board?v=1');
  render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
    {register ? <RegistrationEntry /> : <StartBoardPage />}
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
  await screen.findByText('16건');
  const projects = screen.getByRole('table', { name: projectTitle });
  expect(within(projects).getAllByRole('row')).toHaveLength(5);
  expect(await screen.findByText('12건')).toBeVisible();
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
  expect(screen.getByRole('link', { name: 'Gate 근거' })).toHaveAttribute('href', expect.stringContaining('view=gate'));
  expect(screen.queryByText('종료 모델')).toBeNull();
  expect(query).toHaveBeenCalledTimes(1);
});

it('combines the empty state only once both reads confirm zero', async () => {
  let finish!: (response: ApiResponse<never>) => void;
  const pending = new Promise<ApiResponse<never>>(resolve => { finish = resolve; });
  mount({ respond: () => pending });
  expect(screen.queryByText(combinedEmpty)).toBeNull();
  await act(async () => finish(answer({ rows: [], total: 0 })));
  expect(await screen.findByText(combinedEmpty)).toBeVisible();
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

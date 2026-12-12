// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { Cpu } from 'lucide-react';
import { groupId, spaceId, type ApiResponse, type MenuQuery } from '@ap/contracts';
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
const queueRow = { modelId, modelCode: model.code, roundSeq: 1, waitingReason: 'binding_changed' };
const registry = createRegistry({
  permissions: [PROJECT_MANAGE, ROUND_MANAGE, ITEM_DECIDE],
  spaces: [{ id: spaceId('logDev'), label: { ko: '로그', en: 'Log' }, description: { ko: '로그 개발', en: 'Log development' }, homeMenuId: 'log-start-board' }],
  groups: [{ id: groupId('logModels'), label: { ko: '모델', en: 'Models' }, icon: Cpu, space: spaceId('logDev') }],
  menus: [...manifests, { ...manifests[0]!, id: 'log-my-queue', primary: false, path: '/log/my-queue' }],
});
const answer = (data: unknown): ApiResponse<never> =>
  ({ outcome: 'ok', data, assessments: [], trust: null, correlationId: 'fixture' }) as ApiResponse<never>;

afterEach(() => { cleanup(); vi.unstubAllGlobals(); setStartBoardReviewSource(null); });

function mount({ upload = true, review = true, register = false, respond }: {
  upload?: boolean; review?: boolean; register?: boolean;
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
    waitingText: reason => reason === 'binding_changed'
      ? { ko: '근거 변경 · 다시 결정', en: 'Evidence changed · Re-decide' }
      : { ko: '결정 필요', en: 'Decision needed' },
  });
  const menuQuery = vi.fn(async (query: MenuQuery) => respond(query));
  const session = testSession(['platform:view', PROJECT_MANAGE, ...(upload ? [ROUND_MANAGE] : []), ...(review ? [ITEM_DECIDE] : [])]);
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

const uploadButton = () => screen.getByRole('button', { name: '받은 로그 올리기' });
const uploadEmpty = '진행 중인 개발 건이 없습니다.';
const reviewEmpty = '검수할 차수가 없습니다.';
const filtersOf = (query: MenuQuery) => (query.params as { filters?: { id: string; op: string; value?: unknown }[] }).filters ?? [];
const isNameLookup = (query: MenuQuery) => filtersOf(query).some(({ id, op, value }) =>
  id === 'id' && op === 'in' && Array.isArray(value) && value.length === 1 && value[0] === modelId);

it('summarizes one row per action using list status copy and reuses the first upload page', async () => {
  const query = mount({ respond: request => {
    if (request.endpoint === 'logLifecycle.vfMyQueue') return answer({ rows: [queueRow], total: 2 });
    if (isNameLookup(request)) return answer({ rows: [{ ...model, name: '합성 검수 모델' }], total: 1 });
    if (filtersOf(request).some(filter => filter.id === 'id')) return answer({ rows: [], total: 0 });
    const additional = [2, 3].map(index => ({
      ...model, id: `aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa${index}`, name: `숨긴 다음 모델 ${index}`,
    }));
    return answer({ rows: [model, ...additional], total: 3 });
  } });
  expect(await screen.findByText('알파 · 통과')).toBeVisible();
  expect(screen.getByText('합성 모델 A')).toBeVisible();
  expect(screen.getByText('2차')).toBeVisible();
  expect(screen.getByText('외 2건')).toBeVisible();
  expect(screen.queryByText(/숨긴 다음 모델/)).toBeNull();
  expect(await screen.findByText('합성 검수 모델')).toBeVisible();
  expect(screen.getByText('1차')).toBeVisible();
  expect(screen.getByText('근거 변경 · 다시 결정')).toBeVisible();
  expect(screen.getByText('외 1건')).toBeVisible();
  expect(query).toHaveBeenCalledTimes(3);
  fireEvent.click(uploadButton());
  expect(await screen.findByRole('link', { name: /합성 모델 A/ })).toBeVisible();
  expect(query).toHaveBeenCalledTimes(3);
});

it('requests open projects before paging and shows the ongoing project even with earlier closed projects', async () => {
  const query = mount({ review: false, respond: request => {
    const params = request.params as { includeClosedProjects?: boolean; filters?: { id: string; op: string }[] };
    const closed = { ...model, name: '종료 모델', project: { ...model.project!, stage: 'completed' } };
    const openOnly = params.includeClosedProjects === false
      && params.filters?.some(filter => filter.id === 'stage' && filter.op === 'isNotEmpty');
    return answer(openOnly ? { rows: [model], total: 1 } : { rows: [closed], total: 11 });
  } });
  expect(await screen.findByText('합성 모델 A')).toBeVisible();
  expect(screen.queryByText('종료 모델')).toBeNull();
  expect(screen.queryByText(uploadEmpty)).toBeNull();
  expect(query).toHaveBeenCalledTimes(1);
});

it('shows empty copy only after both lists return empty', async () => {
  let finish!: (response: ApiResponse<never>) => void;
  const pending = new Promise<ApiResponse<never>>(resolve => { finish = resolve; });
  mount({ respond: () => pending });
  expect(screen.getAllByText('불러오는 중…')).toHaveLength(2);
  expect(screen.queryByText(uploadEmpty)).toBeNull();
  expect(screen.queryByText(reviewEmpty)).toBeNull();
  await act(async () => finish(answer({ rows: [], total: 0 })));
  expect(await screen.findByText(uploadEmpty)).toBeVisible();
  expect(screen.getByText(reviewEmpty)).toBeVisible();
});

it('shows failures in both status areas without reporting an empty list', async () => {
  mount({ respond: () => ({ ...answer(null), outcome: 'error' }) });
  await waitFor(() => expect(screen.getAllByText('상태를 불러오지 못했습니다.')).toHaveLength(2));
  expect(screen.queryByText(uploadEmpty)).toBeNull();
  expect(screen.queryByText(reviewEmpty)).toBeNull();
});

it('keeps summaries and requests behind their action permissions', async () => {
  const query = mount({ upload: false, review: false, respond: () => answer({ rows: [], total: 0 }) });
  expect(uploadButton()).toBeDisabled();
  expect(screen.getByRole('button', { name: '내가 검수할 것' })).toBeDisabled();
  expect(screen.getByText('로그 검증 항목 결정 권한이 없습니다.')).toBeVisible();
  expect(screen.queryByText('불러오는 중…')).toBeNull();
  expect(screen.queryByText(uploadEmpty)).toBeNull();
  expect(screen.queryByText(reviewEmpty)).toBeNull();
  await act(async () => {});
  expect(query).not.toHaveBeenCalled();
});

it('fetches review data and the model name when only review is permitted', async () => {
  const query = mount({ upload: false, respond: request => request.endpoint === 'logLifecycle.vfMyQueue'
    ? answer({ rows: [{ ...queueRow, waitingReason: 'undecided' }], total: 1 })
    : answer(isNameLookup(request) ? { rows: [model], total: 1 } : { rows: [], total: 0 }) });
  expect(await screen.findByText('합성 모델 A')).toBeVisible();
  expect(screen.getByText('결정 필요')).toBeVisible();
  expect(uploadButton()).toBeDisabled();
  expect(query.mock.calls.map(([request]) => request.endpoint)).toEqual(['logLifecycle.vfMyQueue', 'logLifecycle.models']);
  expect(isNameLookup(query.mock.calls[1]![0])).toBe(true);
});

it.each(['board', 'upload', 'register'] as const)('shows the stage alone without a visible round (%s)', async view => {
  mount({ register: view === 'register', review: false, respond: () => answer({
    rows: [{ ...model, validation: 'none', project: { ...model.project!, latestRound: null } }], total: 1,
  }) });
  if (view === 'board') {
    expect(await screen.findByText('알파')).toBeVisible();
    expect(screen.queryByText(/검증 전/)).toBeNull();
  } else {
    if (view === 'upload') fireEvent.click(uploadButton());
    const link = await screen.findByRole('link', { name: /합성 모델 A/ });
    expect(link.closest('li')).toHaveTextContent('알파');
    expect(link.closest('li')).not.toHaveTextContent('검증 전');
  }
});

it.each([
  { register: false, status: 'open', marked: true },
  { register: false, status: 'closed', marked: false },
  { register: true, status: 'open', marked: false },
])('keeps the picker row linked and shows the mark only for an open upload round (%j)', async ({ register, status, marked }) => {
  const query = mount({ register, review: false, respond: () => answer({
    rows: [{ ...model, project: { ...model.project!, latestRound: { id: roundId, seq: 2, status } } }], total: 1,
  }) });
  if (!register) fireEvent.click(uploadButton());
  const link = await screen.findByRole('link', { name: /합성 모델 A/ });
  expect(link).toHaveAttribute('href', expect.stringContaining(projectId));
  const row = link.closest('li')!;
  if (marked) expect(row).toHaveTextContent('2차 열림 · 닫은 뒤 올리기');
  else expect(row).not.toHaveTextContent('닫은 뒤 올리기');
  expect(query).toHaveBeenCalledTimes(1);
});

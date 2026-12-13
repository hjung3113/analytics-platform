import type { ActionResult } from '@ap/contracts';
import { useMenuAction } from '@ap/kernel';
import { ATTEMPT_ID, REQUEST_ID, ROUND_ID, resetLifecycle } from '@ap/menu-log-models/mock';
import { createMockAdapter, getRole, setRole } from '@ap/mock-server';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { useLayoutEffect } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MOCK_ACTIONS, MOCK_ENDPOINTS } from '../mock-assembly';
import { EQUIPMENT_AXES } from '../../equipmentAxes';
import { registry } from '../../menus';

const previousRole = getRole();
const adapterFor = () => createMockAdapter({
  registry, permissions: registry.permissions, equipmentAxes: EQUIPMENT_AXES,
  endpoints: MOCK_ENDPOINTS, actions: MOCK_ACTIONS, latency: 0,
});
let adapter: ReturnType<typeof adapterFor>;
let retire: (() => void) | undefined;
let submitDecision: (input: Record<string, unknown>) => Promise<ActionResult<unknown>>;

// Send the real action while the board stays mounted so a fresh mount cannot hide missing invalidation.
function DecisionDriver() {
  const action = MOCK_ACTIONS.find(({ spec }) => spec.id === 'logLifecycle.itemDecide')!;
  const { run } = useMenuAction(action.spec);
  useLayoutEffect(() => { submitDecision = run; }, [run]);
  return null;
}

vi.mock('#platform-assembly', async importOriginal => ({
  ...await importOriginal<typeof import('../mock-assembly')>(),
  createAssembly: ({ retireApp }: { retireApp: () => void }) => {
    retire = retireApp;
    return { adapter, topBarTools: <DecisionDriver /> };
  },
}));

beforeEach(() => {
  resetLifecycle();
  setRole('engineer');
  adapter = adapterFor();
});

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(420);
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1000);
});
afterEach(() => {
  act(() => retire?.());
  vi.restoreAllMocks();
  retire = undefined;
  document.body.innerHTML = '';
  window.history.replaceState(null, '', '/');
  resetLifecycle();
  setRole(previousRole);
});

it('boots the Start Board with queue copy and refreshes the mounted list after the last VF decision', async () => {
  document.body.innerHTML = '<div id="root"></div>';
  window.history.replaceState(null, '', '/log/start-board?v=1');
  await act(async () => { await import('../../main'); });
  const find = (copy: string) => screen.findByText(copy, {}, { timeout: 5_000 });
  const reviewHeading = await screen.findByRole('heading', { name: '검수 대기' }, { timeout: 5_000 });
  const review = within(reviewHeading.closest('section')!);
  expect(await review.findByText('3건')).toBeVisible();

  const decide = async (itemId: string) => {
    const detail = await adapter.menuQuery({
      endpoint: 'logLifecycle.vfReviewItems', context: {},
      params: { roundId: ROUND_ID, requestId: REQUEST_ID, attemptId: ATTEMPT_ID, itemId },
    });
    expect(detail.outcome).toBe('ok');
    const { binding, decisionVersion } = (detail.data as { selected: {
      binding: Record<string, string>; decisionVersion: number;
    } }).selected;
    await act(async () => {
      const result = await submitDecision({ requestId: REQUEST_ID, itemId, ...binding, expectedVersion: decisionVersion, classification: 'defect' });
      expect(result).toMatchObject({ outcome: 'ok' });
    });
  };

  await decide('VF-002');
  expect(await review.findByText('2건')).toBeVisible();
  await decide('VF-005');
  expect(await find('근거 변경 · 다시 결정')).toBeVisible();
  await decide('VF-004');
  expect(await find('지금 결정할 검수 항목이 없습니다.')).toBeVisible();
  Object.defineProperty(screen.getByRole('main'), 'scrollTo', { value: vi.fn() });
  fireEvent.click(review.getByRole('link', { name: '전체 보기' }));
  expect(await find('결정할 로그 검증 항목이 없습니다.')).toBeVisible();
}, 30_000);

it('removes waiting items after their round closes', async () => {
  const read = () => adapter.menuQuery({ endpoint: 'logLifecycle.vfMyQueue', params: { limit: 1 }, context: {} });
  expect(await read()).toMatchObject({ outcome: 'ok', data: { total: 3 } });
  const close = await adapter.menuAction({
    action: 'logLifecycle.roundClose', input: { id: ROUND_ID }, context: {},
    idempotencyKey: crypto.randomUUID(), expectedVersion: '1',
  });
  expect(close).toMatchObject({ outcome: 'ok' });
  expect(await read()).toMatchObject({ outcome: 'ok', data: { rows: [], total: 0, nextCursor: null } });
});

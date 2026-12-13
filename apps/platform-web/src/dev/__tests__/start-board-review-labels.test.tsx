import { defineAction, type ActionResult } from '@ap/contracts';
import { useMenuAction } from '@ap/kernel';
import { ATTEMPT_ID, PROJECT_ID, REQUEST_ID, ROUND_ID } from '@ap/menu-log-models/mock';
import { createMockAdapter, getRole, setRole } from '@ap/mock-server';
import { act, screen, within } from '@testing-library/react';
import { useLayoutEffect } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { EQUIPMENT_AXES } from '../../equipmentAxes';
import { registry } from '../../menus';
import { MOCK_ACTIONS, MOCK_ENDPOINTS } from '../mock-assembly';

const queue = MOCK_ENDPOINTS.find(({ spec }) => spec.id === 'logLifecycle.vfMyQueue')!.spec;
const refreshQueue = defineAction<Record<string, never>, Record<string, never>>({
  id: 'logLifecycle.testRefreshVfMyQueue', menuId: 'log-my-queue', permission: 'platform:view',
  requiresScope: false, inputKeys: {}, concurrency: 'none', invalidates: [queue],
});

let adapter: ReturnType<typeof createMockAdapter>;
let retire: (() => void) | undefined;
let refresh: () => Promise<ActionResult<unknown>>;

function RefreshDriver() {
  const { run } = useMenuAction(refreshQueue);
  useLayoutEffect(() => { refresh = () => run({}); }, [run]);
  return null;
}

vi.mock('#platform-assembly', async importOriginal => ({
  ...await importOriginal<typeof import('../mock-assembly')>(),
  createAssembly: ({ retireApp }: { retireApp: () => void }) => {
    retire = retireApp;
    return { adapter, topBarTools: <RefreshDriver /> };
  },
}));

const previousRole = getRole();
afterEach(() => {
  act(() => retire?.());
  vi.restoreAllMocks();
  document.body.innerHTML = '';
  window.history.replaceState(null, '', '/');
  setRole(previousRole);
});

it('renders distinct Start Board item labels through the production review slot', async () => {
  setRole('engineer');
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(420);
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1000);
  adapter = createMockAdapter({
    registry, permissions: registry.permissions, equipmentAxes: EQUIPMENT_AXES,
    endpoints: MOCK_ENDPOINTS, actions: MOCK_ACTIONS, latency: 0,
  });

  const itemA = '12345678-0000-4000-8000-000000000001';
  const itemB = '12345678-0000-4000-8000-000000000002';
  const otherRequest = 'dddddddd-eddd-4ddd-8ddd-dddddddddddd';
  const first = {
    itemId: itemA, requestId: REQUEST_ID, attemptId: ATTEMPT_ID, projectId: PROJECT_ID, roundId: ROUND_ID,
    modelCode: 'SYN-1', softwareLabel: '2.1', roundSeq: 1, reviewKind: 'defect_candidate',
    waitingReason: 'undecided', waitingSince: '2026-12-01T00:07:10Z', checkIds: ['check-a', 'check-b'],
  };
  const second = { ...first, itemId: itemB };
  const third = { ...first, requestId: otherRequest };
  let rows = [first, second, third];
  const menuQuery = adapter.menuQuery.bind(adapter);
  vi.spyOn(adapter, 'menuQuery').mockImplementation(query => query.endpoint === queue.id
    ? Promise.resolve({ outcome: 'ok', data: { rows, total: rows.length }, assessments: [], trust: null, correlationId: 'fixture' })
    : menuQuery(query));
  vi.spyOn(adapter, 'menuAction').mockResolvedValue({
    outcome: 'ok', data: {}, version: '1', fieldErrors: [], replayed: false, correlationId: 'fixture',
  });

  document.body.innerHTML = '<div id="root"></div>';
  window.history.replaceState(null, '', '/log/start-board?v=1');
  await act(async () => { await import('../../main'); });
  const heading = await screen.findByRole('heading', { name: '검수 대기' });
  const board = within(heading.closest('section')!);

  async function expectLabels(expected: readonly [typeof first, string][]) {
    const links = await board.findAllByRole('link', { name: /12345678|VF-001/ });
    expect(links).toHaveLength(expected.length);
    for (const [index, [row, tag]] of expected.entries()) {
      const link = links[index]!;
      const [firstCheck] = row.checkIds;
      const more = row.checkIds.length > 1 ? ' 외 1' : '';
      const kind = row.reviewKind === 'defect_candidate' ? '결함 후보' : '검토 후보';
      expect(link.textContent).toBe(`${row.itemId} · ${kind} · 검사 ${firstCheck}${more}${tag}`);
      expect(link).toHaveAccessibleName(`${row.itemId} · ${kind} · 검사 ${row.checkIds.join(', ')}${tag}`);
      expect(link).toHaveAttribute('title', expect.stringContaining(row.itemId));
      const href = new URL(link.getAttribute('href')!, window.location.origin);
      expect(href.searchParams.get('request')).toBe(row.requestId);
      expect(href.searchParams.get('vfItem')).toBe(row.itemId);
    }
    expect(new Set(links.map(link => link.textContent)).size).toBe(links.length);
  }

  await expectLabels([[first, ` · 요청 ${REQUEST_ID.slice(0, 8)}`], [second, ''], [third, ' · 요청 dddddddd']]);

  rows = [first, second];
  await act(async () => { expect((await refresh()).outcome).toBe('ok'); });
  await board.findByText('2건');
  await expectLabels([[first, ''], [second, '']]);

  const earlier = { ...first, itemId: 'VF-001' };
  const later = { ...third, itemId: 'VF-001', waitingSince: '2026-12-01T00:17:10Z', reviewKind: 'review_candidate',
    checkIds: ['check-d'] };
  rows = [earlier, later];
  await act(async () => { expect((await refresh()).outcome).toBe('ok'); });
  await board.findAllByRole('link', { name: /VF-001/ });
  await expectLabels([[earlier, ` · 요청 ${REQUEST_ID.slice(0, 8)}`], [later, ' · 요청 dddddddd']]);
}, 30_000);

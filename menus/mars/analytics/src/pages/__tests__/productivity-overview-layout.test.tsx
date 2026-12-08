// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { Timer } from 'lucide-react';
import { groupId, menuPermission, spaceId, type ApiResponse, type MenuQuery } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { memoryStorage, testAdapter, testSession } from '@ap/kernel/testing';
import { type AttentionRow, type KpiSet, type TrendBucket } from '../../endpoints';
import { manifests } from '../../index';
import { TEST_AXES } from '../../test-axes';
import ProductivityOverview from '../ProductivityOverview';

vi.mock('@ap/components', async importOriginal => {
  const actual = await importOriginal<typeof import('@ap/components')>();
  // The frame records the sizing the menu declares; chart rendering itself is covered by SDK tests.
  return { ...actual, AnalysisChartFrame: ({ chartId, size, chrome, fillMin }: { chartId: string; size?: string; chrome?: string; fillMin?: number }) =>
    <figure aria-label={chartId} data-size={size} data-chrome={chrome} data-fill-min={fillMin} /> };
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const permission = menuPermission('analytics:view');
const registry = createRegistry({
  permissions: [permission],
  spaces: [{ id: spaceId('mars'), label: { ko: '분석', en: 'Analytics' }, description: { ko: '목적', en: 'Purpose' }, permission, homeMenuId: 'productivity-overview' }],
  groups: [{ id: groupId('analytics'), label: { ko: '생산성 분석', en: 'Productivity' }, icon: Timer, space: spaceId('mars') }],
  menus: manifests,
});
const kpis: KpiSet = {
  equipmentCount: 4, knownBuckets: 2, occupancy: { num: 1, den: 2, pct: 50 },
  dwell: { hours: 2, jobs: 2, perJobH: 1 }, cycle: { jobs: 3, p50: 10, p95: 20 }, throughput: { jobs: 7, started: 8 },
};
const bucket = (start: string, jobs: number): TrendBucket => ({ start, known: true, occupancyPct: 50, dwellPerJobH: 1, jobs, p50: 10, p95: 20 });
const ranking = (kind: AttentionRow['kind'], equipmentId: string, value: number): AttentionRow => ({
  kind, equipmentId, room: 'PHOTO', stgroup: 'STG-PHOTO-A', jobs: 3,
  dwellPerJobH: kind === 'dwell' ? value : null, p95Min: kind === 'p95' ? value : null,
});

function answer({ endpoint }: MenuQuery): ApiResponse<unknown> {
  const assessments = [{ kind: 'collection', state: 'clear' }, { kind: 'processing_delay', state: 'clear' }, { kind: 'coverage', state: 'clear' }] as const;
  const success = (data: unknown): ApiResponse<unknown> => ({ outcome: 'ok', data, assessments: [...assessments], trust: null, correlationId: 'fixture' });
  if (endpoint.endsWith('.kpis')) return { ...success({ current: kpis, previous: null }), assessments: [...assessments, { kind: 'time_domain', state: 'clear' }] };
  if (endpoint.endsWith('.trend')) return success({ equipmentCount: 4, current: [bucket('2026-09-25T09:00:00', 3), bucket('2026-09-25T10:00:00', 4)], previous: [] });
  if (endpoint.endsWith('.breakdown')) return success([{ key: 'PHOTO', equipmentCount: 2, occupiedHours: 1, observableHours: 2, jobs: 3 }]);
  if (endpoint.endsWith('.attention')) return success([
    ranking('p95', 'EQ-P95-B', 20), ranking('dwell', 'EQ-DWELL-B', 2),
    ranking('p95', 'EQ-P95-A', 10), ranking('dwell', 'EQ-DWELL-A', 1),
  ]);
  return { outcome: 'empty', data: null, assessments: [], trust: null, correlationId: 'fixture' };
}

function renderOverview() {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  const session = testSession(['analytics:view', 'platform:view'], { user: { id: 'analyst-a', name: 'analyst-a', title: { ko: '분석가', en: 'Analyst' } } });
  const adapter = testAdapter({ session: () => session, menuQuery: async request => answer(request) });
  window.history.replaceState(null, '', '/analytics/productivity?v=1&scopeId=MEM&from=2026-09-25T09:00:00&to=2026-09-26T09:00:00');
  render(<I18nProvider><PlatformProvider equipmentAxes={TEST_AXES} adapter={adapter} registry={registry}><ProductivityOverview params={{}} /></PlatformProvider></I18nProvider>);
}

it('renders four KPI cards without mini trends and separates the two attention rankings', async () => {
  renderOverview();
  await screen.findByRole('figure', { name: 'productivity-trend-throughput' });
  const summary = within(screen.getByRole('region', { name: '지표 요약' }));
  const cards = await summary.findAllByRole('button', { pressed: false });
  expect(cards).toHaveLength(3);
  const selected = summary.getByRole('button', { pressed: true });
  // The decorative StatCard mini trend is an aria-hidden 80×28 SVG.
  expect.soft([...cards, selected].flatMap(card => [...card.querySelectorAll('svg[viewBox="0 0 80 28"][aria-hidden="true"]')])).toHaveLength(0);

  const attention = within(screen.getByRole('region', { name: '확인할 항목' }));
  await attention.findByText('EQ-P95-A');
  const lists = attention.getAllByRole('list');
  expect.soft(lists).toHaveLength(2);
  const idsIn = (label: string) => {
    const list = attention.queryByRole('list', { name: label });
    return list ? within(list).getAllByRole('listitem').map(item => within(item).getByText(/^EQ-/).textContent) : [];
  };
  expect.soft(idsIn('비Process 체류 상위')).toEqual(['EQ-DWELL-B', 'EQ-DWELL-A']);
  expect.soft(idsIn('P95 상위')).toEqual(['EQ-P95-B', 'EQ-P95-A']);
});

it('lets the trend and 점유 구성 panels fill one row and their charts take the leftover height', async () => {
  renderOverview();
  const trend = await screen.findByRole('figure', { name: 'productivity-trend-throughput' });
  const breakdown = await screen.findByRole('figure', { name: 'productivity-occupancy-breakdown' });
  for (const [chart, fillMin] of [[trend, '356'], [breakdown, '176']] as const) {
    expect(chart.dataset).toMatchObject({ size: 'fill', chrome: 'standard', fillMin });
  }
  for (const name of ['Job 처리량 추세', '점유 구성']) {
    const classes = screen.getByRole('region', { name }).classList;
    expect(['flex', 'flex-auto', 'flex-col'].every(token => classes.contains(token)), `${name} fills its grid cell`).toBe(true);
  }
  expect(screen.getByRole('region', { name: '확인할 항목' }).classList.contains('flex-auto')).toBe(false);
});

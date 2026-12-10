// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { Timer } from 'lucide-react';
import { groupId, menuPermission, spaceId, type ApiResponse, type MenuQuery } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { memoryStorage, testAdapter, testSession } from '@ap/kernel/testing';
import { type KpiSet } from '../../endpoints';
import { manifests } from '../../index';
import { TEST_AXES } from '../../test-axes';
import ProductivityOverview from '../ProductivityOverview';

vi.mock('@ap/components', async importOriginal => {
  const actual = await importOriginal<typeof import('@ap/components')>();
  // Chart drawing is the SDK's; this file checks the notes the menu declares on its panels.
  return { ...actual, AnalysisChartFrame: ({ chartId }: { chartId: string }) => <figure aria-label={chartId} /> };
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

function answer({ endpoint }: MenuQuery): ApiResponse<unknown> {
  const success = (data: unknown): ApiResponse<unknown> => ({ outcome: 'ok', data, assessments: [], trust: null, correlationId: 'fixture' });
  if (endpoint.endsWith('.kpis')) return success({ current: kpis, previous: null });
  if (endpoint.endsWith('.trend')) return success({ equipmentCount: 4, current: [], previous: [] });
  if (endpoint.endsWith('.breakdown')) return success([]);
  if (endpoint.endsWith('.attention')) return success([]);
  return { outcome: 'empty', data: null, assessments: [], trust: null, correlationId: 'fixture' };
}

const DWELL = '비Process 체류: Job이 설비 안에 있었지만 Process(PRC)를 실행하지 않은 시간(큐 대기). Job 1건당 시간으로 셉니다.';
const PERCENTILES = 'P50·P95: 완료 Job 사이클타임의 50번째·95번째 백분위수.';

it.each(['지표 요약', '확인할 항목'])('the «%s» panel note states what 비Process 체류 and P50·P95 mean (#3764 UX-06)', async panel => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  const session = testSession(['analytics:view', 'platform:view'], { user: { id: 'analyst-a', name: 'analyst-a', title: { ko: '분석가', en: 'Analyst' } } });
  const adapter = testAdapter({ session: () => session, menuQuery: async request => answer(request) });
  window.history.replaceState(null, '', '/analytics/productivity?v=1&scopeId=MEM&from=2026-09-25T09:00:00&to=2026-09-26T09:00:00');
  render(<I18nProvider><PlatformProvider equipmentAxes={TEST_AXES} adapter={adapter} registry={registry}><ProductivityOverview params={{}} /></PlatformProvider></I18nProvider>);
  const region = within(await screen.findByRole('region', { name: panel }));
  const note = await region.findByRole('button', { name: '설명' });
  // InfoTip describes its button by a persistent sr-only copy of the note.
  const description = document.getElementById(note.getAttribute('aria-describedby') ?? '')?.textContent ?? '';
  expect(description).toContain(DWELL);
  expect(description).toContain(PERCENTILES);
  // Percentiles are interpolated and rounded, so the note promises no observed share of jobs (#3764 UX-06 C3).
  expect(description).not.toContain('P50 안에');
});

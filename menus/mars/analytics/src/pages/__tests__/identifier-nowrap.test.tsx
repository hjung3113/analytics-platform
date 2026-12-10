// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Timer } from 'lucide-react';
import { createRegistry, I18nProvider, PlatformProvider, type QueryState } from '@ap/kernel';
import { memoryStorage, testAdapter, testSession } from '@ap/kernel/testing';
import { DetailPanelSlotProvider } from '@ap/ui';
import { groupId, menuPermission, spaceId, type ApiResponse, type MenuQuery } from '@ap/contracts';
import { manifests } from '../../index';
import type { DrillData } from '../../endpoints';
import ProductivityOverview from '../ProductivityOverview';
import { ProductivityDrillBody } from '../productivity-drill';
import { TEST_AXES } from '../../test-axes';

// The SDK table cell wraps long words anywhere (`[overflow-wrap:anywhere]`), so a squeezed auto-layout column
// broke a short identifier inside the word («PHOT / O», #3764). Identifier cells keep the ID on one line.
vi.mock('@ap/components', async importOriginal => {
  const actual = await importOriginal<typeof import('@ap/components')>();
  return { ...actual, AnalysisChartFrame: (props: { chartId: string }) => <figure aria-label={props.chartId} /> };
});
class FakeResizeObserver {
  constructor(private readonly callback: ResizeObserverCallback) {}
  observe(target: Element) { this.callback([{ target, contentRect: { width: 1200, height: 600 } } as ResizeObserverEntry], this as unknown as ResizeObserver); }
  unobserve() {}
  disconnect() {}
}
const previousObserver = (globalThis as { ResizeObserver?: unknown }).ResizeObserver;
beforeAll(() => { (globalThis as { ResizeObserver?: unknown }).ResizeObserver = FakeResizeObserver; });
afterAll(() => { (globalThis as { ResizeObserver?: unknown }).ResizeObserver = previousObserver; });
beforeEach(() => { vi.stubGlobal('localStorage', memoryStorage()); vi.stubGlobal('sessionStorage', memoryStorage()); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const registry = createRegistry({
  permissions: [menuPermission('analytics:view')],
  spaces: [{ id: spaceId('mars'), label: { ko: '분석', en: 'Analytics' }, description: { ko: '목적', en: 'Purpose' }, permission: menuPermission('analytics:view'), homeMenuId: 'productivity-overview' }],
  groups: [{ id: groupId('analytics'), label: { ko: '생산성 분석', en: 'Productivity' }, icon: Timer, space: spaceId('mars') }],
  menus: manifests,
});
const session = testSession(['analytics:view', 'platform:view'], { user: { id: 'analyst-a', name: 'analyst-a', title: { ko: '분석가', en: 'Analyst' } } });
const kpi: DrillData['kpi'] = {
  equipmentCount: 2, knownBuckets: 12,
  occupancy: { num: 1, den: 2, pct: 50 }, dwell: null,
  cycle: { jobs: 3, p50: 1, p95: 2 }, throughput: { jobs: 2, started: 3 },
};

const ASSESSMENTS = [{ kind: 'collection', state: 'clear' }, { kind: 'processing_delay', state: 'clear' }, { kind: 'coverage', state: 'clear' }] as const;
const bucket = (start: string) => ({ start, known: true, occupancyPct: 50, dwellPerJobH: 1, jobs: 3, p50: 10, p95: 20 });
const kpiSet = { equipmentCount: 2, knownBuckets: 4, occupancy: { num: 1, den: 2, pct: 50 }, dwell: { hours: 2, jobs: 2, perJobH: 1 }, cycle: { jobs: 3, p50: 10, p95: 20 }, throughput: { jobs: 3, started: 4 } };
function answer(request: MenuQuery): ApiResponse<unknown> {
  let data: unknown = [];
  if (request.endpoint.endsWith('.kpis')) data = { current: kpiSet, previous: null };
  if (request.endpoint.endsWith('.trend')) data = { equipmentCount: 2, current: [bucket('2026-09-25T09:00:00')], previous: [bucket('2026-09-24T09:00:00')] };
  if (request.endpoint.endsWith('.breakdown')) data = [{ key: 'PHOTO', equipmentCount: 2, occupiedHours: 1, observableHours: 2, jobs: 3 }];
  return { outcome: 'ok', data, assessments: request.endpoint.endsWith('.kpis') ? [...ASSESSMENTS, { kind: 'time_domain', state: 'clear' }] : [...ASSESSMENTS], trust: null, correlationId: 'fixture' };
}

/** The element that renders the identifier text inside its table cell must not wrap. */
function expectOneLine(cell: HTMLElement, id: string) {
  const text = within(cell).getByText(id, { exact: true });
  expect(text.classList.contains('whitespace-nowrap'), `${id} may wrap inside the word`).toBe(true);
}

describe('identifier cells stay on one line (#3764)', () => {
  it('overview 점유 구성 table keeps the process name unbroken', async () => {
    const adapter = testAdapter({ session: () => session, menuQuery: async request => answer(request) });
    window.history.replaceState(null, '', '/analytics/productivity?v=1&scopeId=MEM&from=2026-09-25T09:00:00&to=2026-09-26T09:00:00');
    render(<I18nProvider><PlatformProvider equipmentAxes={TEST_AXES} adapter={adapter} registry={registry}><ProductivityOverview params={{}} /></PlatformProvider></I18nProvider>);
    const cell = (await screen.findByText('PHOTO', { exact: true })).closest('td')!;
    expectOneLine(cell, 'PHOTO');
  });

  function mountDrill(stgroup: string | null) {
    const data: DrillData = {
      roomFound: true, stgroupFound: true, kpi,
      stgroups: [{ stgroup: 'STG-PHOTO-A', equipmentCount: 2, occupancyPct: 50, jobs: 4 }],
      equipment: [{ equipmentId: 'EQ01', occupancyPct: 40, jobs: 3, p95Min: 1.5 }],
    };
    const done: QueryState<DrillData> = {
      status: 'done', missing: [], completedAt: null, refetch: vi.fn(),
      response: { outcome: 'ok', data, assessments: [], trust: null, correlationId: 'c' } as ApiResponse<DrillData>,
    };
    render(<I18nProvider><PlatformProvider equipmentAxes={TEST_AXES} adapter={testAdapter({ session: () => session })} registry={registry}><DetailPanelSlotProvider>
      <ProductivityDrillBody ko room="PHOTO" stgroup={stgroup} equipment={null}
        stgroupQuery={done} equipmentQuery={done}
        onEnterStgroup={vi.fn()} onEnterEquipment={vi.fn()} onCloseEquipment={vi.fn()}
        equipmentHref="/" n1={v => v.toFixed(1)} ni={v => String(v)} />
    </DetailPanelSlotProvider></PlatformProvider></I18nProvider>);
  }

  it('drill StGroup table keeps the StGroup unbroken', () => {
    mountDrill(null);
    expectOneLine(screen.getAllByRole('cell').find(cell => cell.textContent === 'STG-PHOTO-A')!, 'STG-PHOTO-A');
  });

  it('drill EquipmentID table keeps the EquipmentID unbroken', () => {
    mountDrill('STG-PHOTO-A');
    expectOneLine(screen.getAllByRole('cell').find(cell => cell.textContent === 'EQ01')!, 'EQ01');
  });
});

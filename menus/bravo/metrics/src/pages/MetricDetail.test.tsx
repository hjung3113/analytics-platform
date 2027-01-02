// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Activity, Gauge, Timer } from 'lucide-react';
import { createRegistry, I18nProvider, PlatformProvider, type MenuEntry } from '@ap/kernel';
import { memoryStorage, settleQueries, testAdapter, testSession } from '@ap/kernel/testing';
import { manifests } from '../index';
import MetricDetailPage from './MetricDetail';
import {
  type DefinitionPayload, type MetricDef, type MetricVersion, type UsagePayload,
} from '../endpoints';
import { groupId, menuPermission, spaceId, type ApiResponse, type AuditEvent, type Capability, type ContextKey, type EntityRef, type MenuQuery, type PlatformAdapter } from '@ap/contracts';

// #299 B-10: the Data Trust indicator next to the definition must not claim "확정" for a draft
// version. The envelope below reproduces the real mock definition response (06 §19 envelope:
// mart read trust + declared processing_delay assessment); the catalog values are copied from the
// synthetic catalog. Page tests may not import src/mock (ap/no-menu-mock-import), so the payload
// lives here with the real field values.
const none: Record<ContextKey, Capability> = { time: 'unsupported', roomNames: 'unsupported', line: 'unsupported', prcGroup: 'unsupported', condition: 'unsupported', selection: 'unsupported', lot: 'unsupported', ppid: 'unsupported', recipe: 'unsupported', metric: 'unsupported' };
const noFeatures = { export: false, savedView: false, annotate: false, compare: false };
// usage rows resolveLink into analytics menus; cross-package manifests are not importable, so the
// registry carries id-honest stubs for the two destinations the usage table links to.
const consumerMenus: MenuEntry[] = [
  { id: 'productivity-overview', primary: true, group: groupId('analytics'), label: { ko: '생산성 개요', en: 'Productivity overview' },
    description: { ko: '물리 점유율, 비Process 체류, 사이클타임 P50·P95, Job 처리량을 요약합니다.', en: 'Occupancy, non-process dwell, cycle time P50/P95 and job throughput.' },
    path: '/analytics/productivity', icon: Activity, permission: menuPermission('analytics:view'), requiresScope: true, pageType: 'overview',
    context: { ...none, time: 'apply', roomNames: 'apply', condition: 'apply', selection: 'apply', ppid: 'apply', recipe: 'apply', metric: 'reference' }, features: { ...noFeatures, export: true }, pageKeys: [] },
  { id: 'cycle-time', group: groupId('analytics'), label: { ko: '사이클타임 상세', en: 'Cycle time detail' },
    description: { ko: '사이클타임 분포에서 느린 실행을 찾아 실행 상세로 드릴다운합니다.', en: 'Find slow executions in the cycle-time distribution and drill into them.' },
    path: '/analytics/cycle-time', icon: Timer, permission: menuPermission('analytics:view'), requiresScope: true, pageType: 'analysis',
    context: { ...none, time: 'apply', roomNames: 'apply', condition: 'apply', selection: 'apply', lot: 'apply', ppid: 'apply', recipe: 'apply', metric: 'apply' },
    features: { export: true, savedView: false, annotate: true, compare: true }, pageKeys: ['granularity', 'percentile', 'sort', 'page', 'bucket', 'bin'], contextResetKeys: ['page', 'bucket', 'bin'], initializesMetric: true },
];

const registry = createRegistry({
  permissions: [menuPermission('analytics:view'), menuPermission('metrics:view')],
  spaces: [
    { id: spaceId('bravo'), label: { ko: '지표', en: 'Metrics' }, description: { ko: '지표 카탈로그', en: 'Metric catalog' }, permission: menuPermission('metrics:view'), homeMenuId: 'metric-catalog' },
    { id: spaceId('mars'), label: { ko: '생산성 분석', en: 'Analytics' }, description: { ko: '목적', en: 'Purpose' }, permission: menuPermission('analytics:view'), homeMenuId: 'productivity-overview' },
  ],
  groups: [
    { id: groupId('metrics'), label: { ko: '지표', en: 'Metrics' }, icon: Gauge, space: spaceId('bravo') },
    { id: groupId('analytics'), label: { ko: '생산성 분석', en: 'Productivity' }, icon: Timer, space: spaceId('mars') },
  ],
  menus: [...manifests, ...consumerMenus],
});

const session = testSession(['metrics:view', 'analytics:view', 'platform:view'], { user: { id: 'analyst-a', name: 'analyst-a', title: { ko: '분석가', en: 'Analyst' } } });

const JOB_COV: MetricVersion['coverage'] = {
  populationRef: { ko: '유효한 관측 시간', en: 'Valid observed time' },
  includedBasis: { ko: 'anchor가 있는 완료 실행', en: 'Completed executions with an anchor' },
  excludedBasis: { ko: '미완료·anchor 없음', en: 'Incomplete or missing anchor' },
  denominatorBasis: { ko: '대상 관측 시간 (지표 분모와 별개 필드)', en: 'In-population observed time (separate from the metric denominator)' },
  sourceRef: null,
};

function version(pick: {
  version: string; state: MetricVersion['state']; unit: string; numerator: string | null;
  formula: { ko: string; en: string }; filters: { ko: string; en: string }[]; sourceContractRef: string;
  changeReason: { ko: string; en: string }; registeredAt: string; publishedAt: string | null;
  updatedAt: string; updatedBy: string;
}): MetricVersion {
  return {
    ...pick, grain: { ko: 'Job 실행', en: 'Job execution' }, denominator: null,
    numeratorAgg: pick.numerator === null ? null : 'sum', denominatorAgg: null,
    reaggregationRule: pick.numerator === null ? 'recomputeFromDistribution' : 'sum',
    averageOfRatiosAllowed: false, averageOfQuantilesAllowed: pick.numerator === null ? false : null,
    coverage: JOB_COV, deprecatedAt: null,
  };
}

const QUEUE_TIME_V1 = version({
  version: '1', state: 'draft', unit: 's', numerator: 'queue_duration',
  formula: { ko: 'queue_duration 합 · 초안 · 발행 초기화 대상 제외', en: 'Sum of queue_duration · draft · excluded from release initialization' },
  filters: [{ ko: '대기 구간', en: 'Queue interval' }], sourceContractRef: 'queue-basis-draft',
  changeReason: { ko: '초안 등록. 발행하지 않음.', en: 'Draft registered. Not released.' },
  registeredAt: '2026-09-22T09:00:00', publishedAt: null, updatedAt: '2026-09-22T09:00:00', updatedBy: 'park.seo',
});

const CYCLE_TIME: MetricDef = {
  metricId: 'cycle_time', name: { ko: '사이클타임', en: 'Cycle time' }, domain: 'time', kind: 'quantile',
  description: { ko: 'Job 실행 분포의 분위수 · P50/P95는 같은 지표 버전 사용', en: 'Quantiles of the job-execution distribution · P50/P95 use the same metric version' },
  ownerId: 'time-analyst', owner: { ko: '시간 분석 담당', en: 'Time analyst' }, organizationRef: 'ORG-TIME',
  publishedPointer: '4', catalogVersion: '4', draftVersion: '5', catalogStatus: 'published', populationRule: 'etch', updatedAt: '2026-09-24T09:00:00',
  usage: [
    { menuId: 'productivity-overview', place: { ko: '사이클 P50/P95 KPI', en: 'Cycle P50/P95 KPI' }, versions: ['4'] },
    { menuId: 'cycle-time', place: { ko: '사이클타임 분포', en: 'Cycle-time distribution' }, versions: ['3', '4'] },
  ],
  versions: [
    version({
      version: '1', state: 'deprecated', unit: 's', numerator: null,
      formula: { ko: '초기 분포 정의. 폐기됨.', en: 'Initial distribution definition. Deprecated.' },
      filters: [{ ko: '완료 Job', en: 'Completed jobs' }], sourceContractRef: 'cycle-time-basis-v1',
      changeReason: { ko: '최초 등록', en: 'Initial registration' },
      registeredAt: '2026-06-02T09:00:00', publishedAt: '2026-06-03T09:00:00', updatedAt: '2026-08-01T09:00:00', updatedBy: 'kim.hana',
    }),
    version({
      version: '4', state: 'published', unit: 's', numerator: null,
      formula: { ko: '분포 재계산. PRC 구간과 큐 대기 포함. averageOfQuantilesAllowed=false.', en: 'Recompute from the distribution, process interval plus queue wait included. averageOfQuantilesAllowed=false.' },
      filters: [{ ko: '완료 Job', en: 'Completed jobs' }, { ko: 'PRC 구간과 큐 대기 포함', en: 'Process interval plus queue wait included' }], sourceContractRef: 'cycle-time-basis-v3',
      changeReason: { ko: 'PRC 구간과 큐 대기 포함. 발행 포인터.', en: 'Process interval plus queue wait included. Published pointer.' },
      registeredAt: '2026-09-18T09:00:00', publishedAt: '2026-09-20T11:00:00', updatedAt: '2026-09-20T11:00:00', updatedBy: 'park.seo',
    }),
    version({
      version: '5', state: 'draft', unit: 's', numerator: null,
      formula: { ko: 'v4 복사 · 필터 문구 초안 · 분석 기본값은 발행된 버전', en: 'Copy of v4 · draft filter wording · released version used by default for analysis' },
      filters: [{ ko: '완료 Job (초안 문구)', en: 'Completed jobs (draft wording)' }], sourceContractRef: 'cycle-time-basis-v3',
      changeReason: { ko: '필터 문구 초안. 발행 아님.', en: 'Draft filter wording. Not released.' },
      registeredAt: '2026-09-24T09:00:00', publishedAt: null, updatedAt: '2026-09-24T09:00:00', updatedBy: 'park.seo',
    }),
  ],
};

const QUEUE_TIME: MetricDef = {
  ...CYCLE_TIME, metricId: 'queue_time', name: { ko: '대기 시간', en: 'Queue time' }, kind: 'duration',
  description: { ko: '초안만 있습니다. 발행 포인터가 없습니다.', en: 'Draft only. No released pointer.' },
  publishedPointer: null, catalogVersion: '1', draftVersion: '1', catalogStatus: 'draft', updatedAt: '2026-09-22T09:00:00',
  usage: [], versions: [QUEUE_TIME_V1],
};

/** The definition endpoint's real envelope: mart read trust with the requested version stamped, provisional false. */
const trustEnvelope = (metricVersion: string) => ({
  updatedAt: '2026-09-26T09:02:00', dataThrough: '2026-09-26T08:00:00', coverage: 0.987,
  metricVersion, provisional: false, source: 'mart.productivity_hourly',
});
const MART_ASSESSMENTS = [{ kind: 'processing_delay', state: 'clear', statusSource: 'mart-watermark', observedAt: '2026-09-26T08:58:00' }] as const;

function definitionResponse(metric: MetricDef, requested: string): ApiResponse<DefinitionPayload> {
  const index = metric.versions.findIndex(v => v.version === requested);
  return {
    outcome: 'ok',
    data: {
      problem: null, requestedVersion: requested,
      metric, version: metric.versions[index] ?? null,
      previous: index > 0 ? metric.versions[index - 1] : null,
    },
    assessments: [...MART_ASSESSMENTS], trust: trustEnvelope(requested), correlationId: 'corr-fixture',
  };
}

const usageResponse = (payload: UsagePayload): ApiResponse<UsagePayload> =>
  ({ outcome: 'ok', data: payload, assessments: [...MART_ASSESSMENTS], trust: null, correlationId: 'corr-fixture' });

/** One cast at the adapter seam: the fixture answers heterogeneous endpoints with one declared return type. */
const asFixtureResponse = <T,>(response: ApiResponse<T>): ApiResponse<never> => response as unknown as ApiResponse<never>;

function fixtureAdapter(): PlatformAdapter {
  const empty: ApiResponse<never> = { outcome: 'empty', data: null, assessments: [], trust: null, correlationId: 'corr-fixture' };
  const menuQuery = async (req: MenuQuery): Promise<ApiResponse<never>> => {
    if (req.endpoint === 'metrics.definition') {
      const { metricId, version } = req.params as { metricId: string; version: string | null };
      const metric = metricId === 'queue_time' ? QUEUE_TIME : metricId === 'cycle_time' ? CYCLE_TIME : null;
      // The problem payloads mirror buildDefinition (src/mock/catalog.ts): ok envelopes carry the declared
      // assessment even for problems — the Kernel rewrites kinds-mismatched ok/empty replies into errors
      // (W-s9 F1) — and a known metric travels with need-version/version-not-member, or the page would show
      // "metric not found" instead of the no-version definition state.
      const problemResponse = (problem: 'unknown-metric' | 'need-version' | 'version-not-member', requestedVersion: string | null, withMetric: boolean): ApiResponse<never> =>
        asFixtureResponse({ outcome: 'ok', data: { problem, requestedVersion, metric: withMetric ? metric : null, version: null, previous: null }, assessments: [...MART_ASSESSMENTS], trust: null, correlationId: 'corr-fixture' });
      if (!metric) return problemResponse('unknown-metric', version, false);
      if (version === null) return problemResponse('need-version', version, true);
      if (!metric.versions.some(v => v.version === version)) return problemResponse('version-not-member', version, true);
      return asFixtureResponse(definitionResponse(metric, version));
    }
    if (req.endpoint === 'metrics.usage') {
      const { metricId, version } = req.params as { metricId: string; version: string };
      const rows = (metricId === 'cycle_time' ? CYCLE_TIME.usage : [])
        .filter(u => u.versions.includes(version))
        .map(u => ({ menuId: u.menuId, place: u.place, version, evidenceSource: 'declared-dependency' as const, observedAt: null }));
      return asFixtureResponse(usageResponse({ problem: null, rows }));
    }
    if (req.endpoint === 'metrics.pair') return asFixtureResponse({ outcome: 'ok', data: { kind: 'absent' }, assessments: [...MART_ASSESSMENTS], trust: null, correlationId: 'corr-fixture' });
    return empty;
  };
  return testAdapter({
    menuQuery,
    session: () => session,
    getEntity: async () => empty,
    listAnnotations: async () => empty,
    saveAnnotation: async () => empty,
    usageSummary: async () => empty,
    auditTrail: async () => empty,
    entityAudit: async () => empty,
    accessDirectory: async () => empty,
  });
}

function renderDetail(path: string, metricId: string, adapter: PlatformAdapter = fixtureAdapter()) {
  window.history.replaceState(null, '', path);
  render(<I18nProvider><PlatformProvider equipmentAxes={equipmentAxes} adapter={adapter} registry={registry}><MetricDetailPage params={{ metricId }} /></PlatformProvider></I18nProvider>);
}

/** Waits for the version badge (the definition response arrived), then: no Data Trust beside the definition. */
async function expectNoDefinitionTrust(path: string, metricId: string, badge: string) {
  renderDetail(path, metricId);
  expect((await screen.findAllByText(badge)).length).toBeGreaterThan(0);
  expect(screen.queryByRole('button', { name: /^데이터 신뢰/ })).toBeNull();
}

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
});

afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

// 06 §18: Data Trust states a displayed number's status. The definition section shows no numbers, and the envelope
// trust describes the catalog mart read — so no version state (draft, published, deprecated) gets a trust claim there
// (user decision 2026-10-13, #299 UX review).
describe('MetricDetail pair and version notices above the fold (#2303)', () => {
  it('shows the metric description in the page body', async () => {
    renderDetail('/metrics/cycle_time', 'cycle_time');
    const description = await screen.findByText(CYCLE_TIME.description.ko);
    expect(description.closest('[data-platform-page-content]')).toBeTruthy();
  });

  it('joins an absent pair and the version prompt on one status line', async () => {
    renderDetail('/metrics/cycle_time', 'cycle_time');
    const line = await screen.findByText(/발행 포인터는 v4/);
    const status = line.closest('[role="status"]');
    expect(status?.textContent).toContain('전역 지표 쌍 없음');
    expect(screen.queryByText('버전을 선택하세요')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });
  it('keeps a danger pair verdict as an alert and the version prompt as its own status line', async () => {
    const base = fixtureAdapter();
    const adapter: PlatformAdapter = { ...base, menuQuery: async (req, signal) => req.endpoint === 'metrics.pair'
      ? asFixtureResponse({ outcome: 'ok', data: { kind: 'conflict', metricId: 'cycle_time', globalVersion: '3', pageVersion: '4' }, assessments: [...MART_ASSESSMENTS], trust: null, correlationId: 'corr-fixture' })
      : base.menuQuery(req, signal) };
    renderDetail('/metrics/cycle_time', 'cycle_time', adapter);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('3');
    const prompt = (await screen.findByText('버전을 선택하세요')).closest('[role="status"]');
    expect(prompt?.textContent).toContain('발행 포인터는 v4');
    expect(alert.textContent).not.toContain('발행 포인터');
  });
});

describe('MetricDetail change history reads the shared audit store (#90, ADR-0048)', () => {
  it('asks entityAudit for the metric with no site, never a menu history endpoint, and shows the recorded reason in English too', async () => {
    const storage = memoryStorage();
    storage.setItem('platform:lang', 'en');
    vi.stubGlobal('localStorage', storage);
    const refs: EntityRef[] = [];
    const endpoints: string[] = [];
    const recorded: AuditEvent = {
      id: 'cycle_time-v4-publish', at: '2026-09-20T02:00:00.000Z', actor: 'park.seo', action: 'update', source: 'user',
      target: { type: 'metric', id: 'cycle_time', scopeId: null }, reason: '정의 발행 확정 · mart 재계산은 별도',
      changes: { publicationState: ['draft', 'published'] },
    };
    const base = fixtureAdapter();
    const adapter: PlatformAdapter = {
      ...base,
      menuQuery: (req, signal) => { endpoints.push(req.endpoint); return base.menuQuery(req, signal); },
      entityAudit: async ref => { refs.push(ref); return { outcome: 'ok', data: { events: [recorded] }, assessments: [], trust: null, correlationId: 'corr-audit' }; },
    };
    renderDetail('/metrics/cycle_time?version=4', 'cycle_time', adapter);
    expect(await screen.findByText('정의 발행 확정 · mart 재계산은 별도')).toBeTruthy();
    expect(screen.getAllByText('Change history').length).toBeGreaterThan(0); // the screen is English; the record is not translated
    expect(refs).toEqual([{ type: 'metric', id: 'cycle_time', scopeId: null }]);
    expect(endpoints).not.toContain('metrics.history');
  });
});


describe('MetricDetail keeps the previous version while another version loads (#1365)', () => {
  const releases: Array<() => void> = [];
  function heldAdapter() {
    const base = fixtureAdapter();
    let held = false;
    const adapter: PlatformAdapter = {
      ...base,
      menuQuery: async (req, signal) => {
        if (held && req.endpoint === 'metrics.definition') await new Promise<void>(resolve => { releases.push(resolve); });
        return base.menuQuery(req, signal);
      },
    };
    return { adapter, hold: () => { held = true; } };
  }

  it('shows the old definition as refreshing without a skeleton, marks the new version as chosen and offers no apply action until it arrives', async () => {
    const { adapter, hold } = heldAdapter();
    renderDetail('/metrics/cycle_time?version=4', 'cycle_time', adapter);
    expect((await screen.findAllByText('분포 재계산. PRC 구간과 큐 대기 포함. averageOfQuantilesAllowed=false.')).length).toBeGreaterThan(0);
    await settleQueries();
    hold();
    fireEvent.click(screen.getByRole('button', { name: /^v5/ }));
    // The v4 definition is still drawn, the refreshing label shows, no loading skeleton replaced it.
    expect(screen.getAllByText('분포 재계산. PRC 구간과 큐 대기 포함. averageOfQuantilesAllowed=false.').length).toBeGreaterThan(0);
    expect(screen.getAllByText('이전 선택의 결과 · 갱신 중').length).toBeTruthy();
    expect(document.querySelectorAll('[role="status"][aria-busy]').length).toBe(0);
    // The chosen version is v5 right away, not the version of the old result; applying it as Context is not offered for the stale v4.
    expect(screen.getByRole('button', { name: /^v5/ }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: /^v4/ }).getAttribute('aria-pressed')).toBe('false');
    expect(screen.queryByTestId('metric-apply-context')).toBeNull();
    await act(async () => { releases.forEach(release => release()); });
    expect((await screen.findAllByText('v4 복사 · 필터 문구 초안 · 분석 기본값은 발행된 버전')).length).toBeGreaterThan(0);
  });
});

describe('MetricDetail shows one refreshing notice per version transition (#1365 IMP-02)', () => {
  const releases: Array<() => void> = [];
  it('the pair verdict and the definition do not both label the same transition; the usage keeps its own', async () => {
    const base = fixtureAdapter();
    let held = false;
    const adapter: PlatformAdapter = {
      ...base,
      menuQuery: async (req, signal) => {
        if (held && ['metrics.definition', 'metrics.pair', 'metrics.usage'].some(name => req.endpoint === name)) await new Promise<void>(resolve => { releases.push(resolve); });
        return base.menuQuery(req, signal);
      },
    };
    renderDetail('/metrics/cycle_time?version=4', 'cycle_time', adapter);
    expect((await screen.findAllByText('분포 재계산. PRC 구간과 큐 대기 포함. averageOfQuantilesAllowed=false.')).length).toBeGreaterThan(0);
    await settleQueries();
    held = true;
    fireEvent.click(screen.getByRole('button', { name: /^v5/ }));
    await waitFor(() => expect(screen.getAllByText('이전 선택의 결과 · 갱신 중').length).toBeGreaterThan(0));
    // definition + usage; the pair verdict (busy, but no label of its own) makes no third.
    expect(screen.getAllByText('이전 선택의 결과 · 갱신 중')).toHaveLength(2);
    await act(async () => { releases.forEach(release => release()); });
  });

  it.each([
    // The pair resolves first: only the definition and usage are still previous, so the pair shows no notice (2).
    { name: 'pair first', held: ['metrics.definition', 'metrics.usage'], notices: 2 },
    // The definition and usage resolve first: the pair alone is still previous and must label itself (1).
    { name: 'pair last', held: ['metrics.pair'], notices: 1 },
  ])('$name: the pair verdict shows its own notice exactly when the definition does not explain the transition', async ({ held: heldEndpoints, notices }) => {
    const base = fixtureAdapter();
    let held = false;
    const adapter: PlatformAdapter = {
      ...base,
      menuQuery: async (req, signal) => {
        if (held && heldEndpoints.includes(req.endpoint)) await new Promise<void>(resolve => { releases.push(resolve); });
        return base.menuQuery(req, signal);
      },
    };
    renderDetail('/metrics/cycle_time?version=4', 'cycle_time', adapter);
    expect((await screen.findAllByText('분포 재계산. PRC 구간과 큐 대기 포함. averageOfQuantilesAllowed=false.')).length).toBeGreaterThan(0);
    await settleQueries();
    held = true;
    fireEvent.click(screen.getByRole('button', { name: /^v5/ }));
    await waitFor(() => expect(screen.getAllByText('이전 선택의 결과 · 갱신 중')).toHaveLength(notices));
    await act(async () => { releases.forEach(release => release()); });
  });
});

describe('MetricDetail describes the kept usage and pair result by the version it was loaded with (#1365 F6)', () => {
  const releases: Array<() => void> = [];
  it('while v4 usage is kept under a v5 pick the subtitle names v4, the rows are not openable, and v5 usage opens again once it arrives', async () => {
    const base = fixtureAdapter();
    let held = false;
    const adapter: PlatformAdapter = {
      ...base,
      menuQuery: async (req, signal) => {
        if (held && (req.endpoint === 'metrics.usage' || req.endpoint === 'metrics.pair')) await new Promise<void>(resolve => { releases.push(resolve); });
        return base.menuQuery(req, signal);
      },
    };
    renderDetail('/metrics/cycle_time?version=4', 'cycle_time', adapter);
    await screen.findByText(/cycle_time @ 4 만 조회/);
    await settleQueries();
    held = true;
    fireEvent.click(screen.getByRole('button', { name: /^v5/ }));
    expect(screen.getByText(/v4 사용처 \(v5 불러오는 중\)/)).toBeTruthy();
    expect(screen.queryByText(/만 조회/)).toBeNull();
    expect(screen.getAllByText(/v5 불러오는 중 · 열기는 그 뒤에/).length).toBeGreaterThan(0);
    await act(async () => { releases.forEach(release => release()); });
    expect(await screen.findByText(/cycle_time @ 5 만 조회/)).toBeTruthy();
    expect(screen.queryByText(/불러오는 중 · 열기는 그 뒤에/)).toBeNull();
  });
});

describe('MetricDetail usage rows whose consumer menu this assembly lacks (06 §22, #1903)', () => {
  it('keep the consumer name and id as text, with neither a link nor a permission reason', async () => {
    const metricsOnly = createRegistry({
      permissions: [menuPermission('analytics:view'), menuPermission('metrics:view')],
      spaces: [{ id: spaceId('bravo'), label: { ko: '지표', en: 'Metrics' }, description: { ko: '지표 카탈로그', en: 'Metric catalog' }, permission: menuPermission('metrics:view'), homeMenuId: 'metric-catalog' }],
      groups: [{ id: groupId('metrics'), label: { ko: '지표', en: 'Metrics' }, icon: Gauge, space: spaceId('bravo') }],
      menus: manifests,
    });
    window.history.replaceState(null, '', '/metrics/cycle_time?version=4');
    render(<I18nProvider><PlatformProvider equipmentAxes={equipmentAxes} adapter={fixtureAdapter()} registry={metricsOnly}><MetricDetailPage params={{ metricId: 'cycle_time' }} /></PlatformProvider></I18nProvider>);
    await screen.findByText(/cycle_time @ 4 만 조회/);
    expect(await screen.findByText('productivity-overview')).toBeTruthy();
    expect(screen.queryByText('열 권한이 없습니다')).toBeNull();
    expect(screen.queryByRole('link', { name: '사용처 열기' })).toBeNull();
  });
});

describe('MetricDetail change history pages (ADR-0085)', () => {
  const recorded = (id: string, minute: number, reason: string): AuditEvent => ({
    id, at: `2026-09-20T02:${String(minute).padStart(2, '0')}:00.000Z`, actor: 'park.seo', action: 'update', source: 'user', target: { type: 'metric', id: 'cycle_time', scopeId: null }, reason,
  });

  it('shows the older-changes button for a first page with a cursor and appends the next page on press', async () => {
    const cursors: (string | undefined)[] = [];
    const adapter: PlatformAdapter = {
      ...fixtureAdapter(),
      entityAudit: async (req) => {
        cursors.push(req.cursor);
        const data = req.cursor === undefined ? { events: [recorded('v5', 5, '새 변경')], nextCursor: 'c1' } : { events: [recorded('v4', 4, '옛 변경')], nextCursor: null };
        return { outcome: 'ok', data, assessments: [], trust: null, correlationId: 'corr-audit' };
      },
    };
    renderDetail('/metrics/cycle_time?version=4', 'cycle_time', adapter);
    expect(await screen.findByText('새 변경')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '이전 변경 이력 더 보기' }));
    expect(await screen.findByText('옛 변경')).toBeTruthy();
    expect(cursors).toEqual([undefined, 'c1']);
  });
});

describe('MetricDetail definition draws no Data Trust (#299 B-10, 06 §18)', () => {
  it.each([
    ['queue_time@1 (draft, no released pointer)', '/metrics/queue_time?v=1&version=1', 'queue_time', '초안'],
    ['cycle_time@5 (draft beside a published v4)', '/metrics/cycle_time?v=1&version=5', 'cycle_time', '초안'],
    ['cycle_time@4 (published)', '/metrics/cycle_time?v=1&version=4', 'cycle_time', '발행'],
    ['cycle_time@1 (deprecated)', '/metrics/cycle_time?v=1&version=1', 'cycle_time', '폐기'],
  ])('%s', async (_name, path, metricId, badge) => {
    await expectNoDefinitionTrust(path, metricId, badge);
  });
});

// B-13 / #301: a native disabled primary cannot take focus, so keyboard users never hear the reason.
describe('MetricDetail draft primary (B-13, #301)', () => {
  it('is aria-disabled and focusable with the reason as visible, described text', async () => {
    renderDetail('/metrics/queue_time?v=1&version=1', 'queue_time');
    expect((await screen.findAllByText('초안')).length).toBeGreaterThan(0);
    const button = screen.getByRole('button', { name: '이 버전을 분석 Context로 사용' });
    expect(button.getAttribute('aria-disabled')).toBe('true');
    // FIX1: the dim must not fade the focus ring (DESIGN Shared interaction: opaque focus);
    // jsdom cannot compute styled opacity, so this is pinned as a class contract.
    expect(button.classList.contains('aria-disabled:opacity-50')).toBe(true);
    expect(button.classList.contains('aria-disabled:focus-visible:opacity-100')).toBe(true);
    expect(button.getAttribute('disabled')).toBeNull(); // stays in the tab order
    const describedBy = button.getAttribute('aria-describedby');
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy!)?.textContent).toContain('초안은 분석 Context로 쓰지 않습니다');
    // Click is ignored: the draft must never enter the analysis context.
    fireEvent.click(button);
    expect(new URLSearchParams(window.location.search).has('metricId')).toBe(false);
  });
});

// #325-2: a `tab=history` deep link must land on the arrived-at section. The anchor scroll waits until the
// queries rendering at or above the target have answered (any outcome counts; the pair banner above every
// anchor and, below usage, usage itself count too) — otherwise late data above grows the page and pushes the
// target out of the viewport. Once per arrival (every change of `tab` to a known value): a refetch must not
// yank the viewport back; re-entering a tab (chip, Back/Forward) must scroll again. jsdom has no
// scrollIntoView, so the describe carries a per-test stub (CommandPalette.test.tsx pattern) and assertions
// read which section ids it was called on.
describe('MetricDetail tab anchor scroll timing (#325-2)', () => {
  const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
  beforeEach(() => { HTMLElement.prototype.scrollIntoView = vi.fn(); });
  afterEach(() => {
    if (originalScrollIntoView) HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
    else delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView;
  });

  const settle = settleQueries;

  function scrollTargets(): string[] {
    const stub = HTMLElement.prototype.scrollIntoView as unknown as { mock: { contexts: unknown[] } };
    return stub.mock.contexts.map(element => (element as HTMLElement).id);
  }

  function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
    let resolve: (value: T) => void = () => undefined;
    const promise = new Promise<T>(res => { resolve = res; });
    return { promise, resolve };
  }

  /** fixtureAdapter with the definition reply held behind a caller-resolved promise. */
  function delayedDefinitionAdapter(definition: Promise<ApiResponse<never>>): PlatformAdapter {
    const base = fixtureAdapter();
    return { ...base, menuQuery: req => (req.endpoint === 'metrics.definition' ? definition : base.menuQuery(req)) };
  }

  const pairAbsent: ApiResponse<never> = asFixtureResponse({ outcome: 'ok', data: { kind: 'absent' }, assessments: [...MART_ASSESSMENTS], trust: null, correlationId: 'corr-fixture' });

  /** fixtureAdapter with the pair-banner reply (metrics.pair, above every anchor) held. */
  function delayedPairAdapter(pair: Promise<ApiResponse<never>>): PlatformAdapter {
    const base = fixtureAdapter();
    return { ...base, menuQuery: req => (req.endpoint === 'metrics.pair' ? pair : base.menuQuery(req)) };
  }

  /** fixtureAdapter with the usage reply held. */
  function delayedUsageAdapter(usage: Promise<ApiResponse<never>>): PlatformAdapter {
    const base = fixtureAdapter();
    return { ...base, menuQuery: req => (req.endpoint === 'metrics.usage' ? usage : base.menuQuery(req)) };
  }

  it('a. scrolls to metric-section-history only after the queries above it have answered', async () => {
    const definition = deferred<ApiResponse<never>>();
    renderDetail('/metrics/cycle_time?version=4&tab=history', 'cycle_time', delayedDefinitionAdapter(definition.promise));
    await settle(); // usage·usage-less history land immediately; the definition reply is held back
    expect(scrollTargets()).toEqual([]);
    await act(async () => { definition.resolve(asFixtureResponse(definitionResponse(CYCLE_TIME, '4'))); });
    await settle();
    expect(scrollTargets()).toEqual(['metric-section-history']);
  });

  it('b. does not scroll again when the same queries answer after a refetch', async () => {
    renderDetail('/metrics/cycle_time?version=4&tab=history', 'cycle_time');
    await screen.findAllByText('발행'); // the definition response arrived
    await settle(); // passive effects (the one anchor scroll) flushed
    expect(scrollTargets()).toEqual(['metric-section-history']);
    fireEvent.click(screen.getByRole('button', { name: /v5/ })); // re-query: version=5 refetches the definition
    await screen.findAllByText('초안'); // the refetched definition response arrived
    await settle();
    expect(scrollTargets()).toEqual(['metric-section-history']); // still the single scroll from arrival
  });

  it('c. keeps the immediate section-chip scroll on 버전', async () => {
    renderDetail('/metrics/cycle_time?version=4', 'cycle_time');
    await screen.findAllByText('발행');
    await settle();
    expect(scrollTargets()).toEqual([]); // no tab param — no anchor scroll on arrival
    fireEvent.click(screen.getByRole('button', { name: '버전' }));
    expect(scrollTargets()).toEqual(['metric-section-version']);
  });

  it('d. holds the history scroll while the pair banner above every anchor is still loading', async () => {
    const pair = deferred<ApiResponse<never>>();
    renderDetail('/metrics/cycle_time?version=4&tab=history', 'cycle_time', delayedPairAdapter(pair.promise));
    await screen.findAllByText('발행'); // definition answered; usage·history answer in the same flush
    await settle();
    expect(scrollTargets()).toEqual([]); // the pair skeleton still sits above the anchor — no scroll yet
    await act(async () => { pair.resolve(pairAbsent); });
    await settle();
    expect(scrollTargets()).toEqual(['metric-section-history']); // exactly one, after the banner loads
    // The released banner must be the success reply, not a Kernel contract_violation rewrite: an ok
    // envelope without the declared processing_delay assessment is turned into an error, and the gate
    // opens on errors too — scroll assertions alone used to pass through the error UI (W-s9 F1).
    expect(screen.getByText('전역 지표 쌍 없음')).toBeTruthy();
    expect(screen.queryAllByText('데이터를 불러오지 못했습니다')).toEqual([]);
  });

  it('e. scrolls to an upper section without waiting for the usage query below it', async () => {
    const usage = deferred<ApiResponse<never>>();
    renderDetail('/metrics/cycle_time?version=4&tab=version', 'cycle_time', delayedUsageAdapter(usage.promise));
    await screen.findAllByText('발행'); // definition + pair answered; usage is held below the target
    await settle();
    expect(scrollTargets()).toEqual(['metric-section-version']); // an upper target never waits for usage
    await act(async () => { usage.resolve(asFixtureResponse(usageResponse({ problem: null, rows: [] }))); });
    await settle();
    expect(scrollTargets()).toEqual(['metric-section-version']); // still exactly one scroll
  });

  it('f. scrolls again when history traversal re-enters the same tab', async () => {
    renderDetail('/metrics/cycle_time?version=4&tab=history', 'cycle_time');
    await screen.findAllByText('발행');
    await settle();
    expect(scrollTargets()).toEqual(['metric-section-history']); // arrival 1
    await act(async () => {
      window.history.pushState(null, '', '/metrics/cycle_time?version=4');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(scrollTargets()).toEqual(['metric-section-history']); // no tab — no scroll
    await act(async () => {
      window.history.pushState(null, '', '/metrics/cycle_time?version=4&tab=history');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(scrollTargets()).toEqual(['metric-section-history', 'metric-section-history']); // arrival 2 scrolls again
  });

  it('g. keeps exactly one pending history scroll across known→known moves while the gate is closed', async () => {
    const definition = deferred<ApiResponse<never>>();
    renderDetail('/metrics/cycle_time?tab=history', 'cycle_time', delayedDefinitionAdapter(definition.promise));
    await settle(); // pair·history answered; the definition reply is held back
    await act(async () => {
      window.history.pushState(null, '', '/metrics/cycle_time?tab=version');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await act(async () => {
      window.history.pushState(null, '', '/metrics/cycle_time?tab=history');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(scrollTargets()).toEqual([]); // the gate stayed closed through both arrivals — nothing scrolled
    await act(async () => { definition.resolve(asFixtureResponse(definitionResponse(CYCLE_TIME, '4'))); });
    await settle();
    expect(scrollTargets()).toEqual(['metric-section-history']); // exactly one — the stale arrivals do not scroll
  });

  it('h. opens the gate on an explicit error response above the anchor', async () => {
    // "Any outcome counts as landed" (#325-2) is the gate's real contract, so it is pinned with an
    // honest outcome:'error' reply — not with an ok envelope the Kernel rewrites into an error (W-s9 F1).
    const pair = deferred<ApiResponse<never>>();
    renderDetail('/metrics/cycle_time?version=4&tab=history', 'cycle_time', delayedPairAdapter(pair.promise));
    await screen.findAllByText('발행'); // definition answered; usage·history answer in the same flush
    await settle();
    expect(scrollTargets()).toEqual([]);
    const pairError: ApiResponse<never> = { outcome: 'error', data: null, assessments: [], trust: null, correlationId: 'corr-fixture', message: 'Upstream mart query failed' };
    await act(async () => { pair.resolve(pairError); });
    await settle();
    expect(scrollTargets()).toEqual(['metric-section-history']); // the error response opens the gate
    expect(screen.getAllByText('데이터를 불러오지 못했습니다').length).toBeGreaterThan(0); // the banner shows that error
  });

  it('i. anchors the version-less tab=definition arrival on the 정의 heading (U1)', async () => {
    renderDetail('/metrics/cycle_time?tab=definition', 'cycle_time');
    await screen.findByText('버전을 고르기 전에는 정의를 보여 주지 않습니다.'); // definition answered; no version selected
    const anchor = document.getElementById('metric-section-definition');
    expect(anchor?.tagName).toBe('H2'); // the id sits on the Panel h2, like every other section — not the sentence
    expect(anchor?.textContent).toBe('정의');
    await settle(); // flush the one arrival scroll
    expect(scrollTargets()).toEqual(['metric-section-definition']); // the heading itself is the scroll target
  });
});

const equipmentAxes = [
  { id: 'stgroup', label: { ko: 'StGroup', en: 'StGroup' }, membershipHistory: false },
  { id: 'team', label: { ko: '분임조', en: 'Team' }, membershipHistory: false },
  { id: 'maker', label: { ko: 'Maker', en: 'Maker' }, membershipHistory: false },
  { id: 'model', label: { ko: 'Model', en: 'Model' }, membershipHistory: false, dependsOn: 'maker' },
];

it('uses shared static headers and numeric alignment for usage (#2192)', async () => {
  renderDetail('/metrics/cycle_time?v=1&version=4', 'cycle_time');
  const header = await screen.findByRole('columnheader', { name: 'metricVersion' });
  expect(header.classList.contains('t-table-header')).toBe(true);
  expect(header.classList.contains('text-right')).toBe(true);
  expect(header.closest('table')!.classList.contains('border-separate')).toBe(true);
});

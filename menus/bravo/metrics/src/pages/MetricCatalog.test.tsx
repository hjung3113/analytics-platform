// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, onTestFinished } from 'vitest';
import { Gauge } from 'lucide-react';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { testAdapter, testSession } from '@ap/kernel/testing';
import { stubCompactTableGeometry } from '@ap/components/testing';
import { manifests } from '../index';
import type { CatalogRow } from '../endpoints';
import MetricCatalogPage from './MetricCatalog';
import { groupId, spaceId, type ApiResponse, type Assessment, type MenuQuery, type PlatformAdapter } from '@ap/contracts';
import { PERMISSION } from '../permission';

afterEach(cleanup);

/** 1217c: the table description is no longer a visible second line — it sits in the ⓘ tooltip, opened here by focus. */
const descriptionTip = async () => { fireEvent.focus(await screen.findByRole('button', { name: '설명' })); return screen.findByRole('tooltip'); };

// Real manifests so /metrics keeps its declared pageKeys; only the group/space wiring is added.
const registry = createRegistry({
  permissions: [PERMISSION],
  spaces: [{ id: spaceId('mars'), label: { ko: '분석', en: 'Analytics' }, description: { ko: '목적', en: 'Purpose' }, homeMenuId: 'metric-catalog' }],
  groups: [{ id: groupId('metrics'), label: { ko: '지표관리', en: 'Metrics' }, icon: Gauge, space: spaceId('mars') }],
  menus: manifests,
});

const session = testSession(['platform:view', 'metrics:view'], { user: { id: 'user-a', name: 'user-a', title: { ko: 'a', en: 'a' } } });

/** The catalog count query (`metrics.catalog.list`) fails; every other menu query answers empty. */
function fixture(): PlatformAdapter {
  return testAdapter({
    menuQuery: async (request: MenuQuery): Promise<ApiResponse<unknown>> =>
      request.endpoint === 'metrics.catalog.list'
        ? { outcome: 'error', data: null, message: 'catalog unavailable', assessments: [], trust: null, correlationId: 'fixture' }
        : { outcome: 'empty', data: null, assessments: [], trust: null, correlationId: 'fixture' },
    session: () => session,
  });
}

describe('metric catalog count under a failed list query (UXA-4)', () => {
  /** Same as `fixture()`, but the `metrics.catalog.list` response is held until the test releases it. */
  function deferredFixture(): { adapter: PlatformAdapter; release: (response: ApiResponse<unknown>) => void } {
    let release!: (response: ApiResponse<unknown>) => void;
    const pending = new Promise<ApiResponse<unknown>>(resolve => { release = resolve; });
    const base = fixture();
    return {
      release,
      adapter: {
        ...base,
        menuQuery: (request: MenuQuery) =>
          request.endpoint === 'metrics.catalog.list' ? pending : base.menuQuery(request),
      },
    };
  }

  it('shows the pending count (…) until the failing response lands, then drops the number', async () => {
    window.history.replaceState(null, '', '/metrics');
    const { adapter, release } = deferredFixture();
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><MetricCatalogPage params={{}} /></PlatformProvider></I18nProvider>);
    // No response yet: the count stays pending, it is neither a number nor a failure statement.
    const pending = await descriptionTip();
    expect(pending.textContent).toContain('발행 포인터: 레코드에 저장된 버전');
    expect(pending.textContent).toContain('합성 …건');
    expect(pending.textContent).not.toContain('합성 지표입니다');
    await act(async () => {
      release({ outcome: 'error', data: null, message: 'catalog unavailable', assessments: [], trust: null, correlationId: 'fixture' });
    });
    await waitFor(() => expect(screen.getByRole('tooltip').textContent).toContain('합성 지표입니다'));
    expect(screen.getByRole('tooltip').textContent).not.toContain('…');
  });

  it('drops the numeric count (no …) once the count query failed', async () => {
    window.history.replaceState(null, '', '/metrics');
    render(<I18nProvider><PlatformProvider adapter={fixture()} registry={registry}><MetricCatalogPage params={{}} /></PlatformProvider></I18nProvider>);
    // The count line first paints as pending (…) — wait for the failure itself, not the first paint.
    const subtitle = await descriptionTip();
    await waitFor(() => expect(subtitle.textContent).toContain('합성 지표입니다'));
    expect(subtitle.textContent).toContain('발행 포인터: 레코드에 저장된 버전');
    expect(subtitle.textContent).not.toContain('…');
  });
});

it.each([
  ['too_large', '조회 범위가 너무 큽니다'],
  ['forbidden', '이 Scope에 접근 권한이 없습니다'],
] as const)('shows the %s outcome for the catalog count independently of the paged table', async (outcome, title) => {
  window.history.replaceState(null, '', '/metrics');
  const base = fixture();
  const adapter = { ...base, menuQuery: (request: MenuQuery, signal?: AbortSignal): Promise<ApiResponse<unknown>> =>
    request.endpoint === 'metrics.catalog.list'
      ? Promise.resolve({ outcome, data: null, assessments: [{ kind: 'processing_delay', state: 'clear' }], trust: null, correlationId: 'fixture' })
      : base.menuQuery(request, signal) };
  render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><MetricCatalogPage params={{}} /></PlatformProvider></I18nProvider>);
  const notice = within(await screen.findByRole('region', { name: '지표 수' }));
  expect(notice.getByRole('status').textContent).toContain(title);
  expect(notice.queryByRole('button', { name: '다시 시도' })).toBeNull();
});

it('counts an answered empty catalog as zero metrics and says so in its own words', async () => {
  window.history.replaceState(null, '', '/metrics');
  const base = fixture();
  const adapter = { ...base, menuQuery: (request: MenuQuery, signal?: AbortSignal): Promise<ApiResponse<unknown>> =>
    request.endpoint === 'metrics.catalog.list'
      ? Promise.resolve({ outcome: 'empty', data: null, assessments: [{ kind: 'processing_delay', state: 'clear' }], trust: null, correlationId: 'fixture' })
      : base.menuQuery(request, signal) };
  render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><MetricCatalogPage params={{}} /></PlatformProvider></I18nProvider>);
  expect(await screen.findByText(/합성 0건/)).toBeTruthy();
  const status = within(screen.getByRole('region', { name: '지표 수' })).getByRole('status');
  expect(status.textContent).toContain('등록된 지표가 없습니다.');
  expect(status.textContent).not.toContain('조건에 맞는 결과가 없습니다');
});

describe('catalog count and paged table outcomes', () => {
  const row: CatalogRow = {
    metricId: 'cycle_time', nameKo: '사이클타임', nameEn: 'Cycle time', nameSort: '사이클타임',
    domain: 'time', grain: 'equipment × hour', numerator: 'run_minutes', denominator: 'runs',
    publishedPointer: '3', catalogVersion: '3', draftVersion: '4', status: 'published',
    ownerId: 'u1', owner: '생산팀', updatedAt: '2026-10-01T09:30:00',
  };

  function renderCatalog(pageOutcome: 'ok' | 'forbidden') {
    const assessments: Assessment[] = [{ kind: 'processing_delay', state: 'clear' }];
    const envelope = { assessments, trust: null, correlationId: 'fixture' };
    const refusal = { ...envelope, outcome: 'forbidden', data: null } as const;
    const adapter = testAdapter({
      menuQuery: async (request: MenuQuery): Promise<ApiResponse<unknown>> => {
        if (request.endpoint === 'metrics.catalog.list') return refusal;
        if (request.endpoint === 'metrics.catalog.page') {
          return pageOutcome === 'ok' ? { ...envelope, outcome: 'ok', data: { rows: [row], total: 1 } } : refusal;
        }
        return { ...envelope, outcome: 'ok', data: { kind: 'absent' } };
      },
      session: () => session,
    });
    window.history.replaceState(null, '', '/metrics');
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><MetricCatalogPage params={{}} /></PlatformProvider></I18nProvider>);
  }

  it('shows the named count notice while the successful catalog row stays visible', async () => {
    onTestFinished(stubCompactTableGeometry());
    renderCatalog('ok');
    expect(await screen.findByRole('row', { name: /cycle_time/ })).toBeTruthy();
    const notice = within(await screen.findByRole('group', { name: '지표 수' }));
    expect(notice.getByRole('status').textContent).toContain('이 Scope에 접근 권한이 없습니다');
  });

  it('shares one notice when the count and page reads have the same outcome', async () => {
    renderCatalog('forbidden');
    const banners = await screen.findAllByRole('group', { name: '위젯 상태 요약' });
    expect(banners).toHaveLength(1);
    const count = screen.getByRole('group', { name: '지표 수' });
    const table = screen.getByRole('group', { name: '지표 카탈로그' });
    expect(count.getAttribute('aria-describedby')).toBe(banners[0]!.id);
    expect(table.getAttribute('aria-describedby')).toBe(banners[0]!.id);
  });
});

// #1175: the pair banner and the catalog table register in the page's OutcomeScope; the same failure is one banner, not two boxes.
describe('same server error / 0건 on the pair banner and the table (#1175)', () => {
  const same = (outcome: 'error' | 'empty'): ApiResponse<unknown> =>
    ({ outcome, data: outcome === 'empty' ? { rows: [], total: 0 } : null, message: 'same response', assessments: [], trust: null, correlationId: 'same' });
  const sameAdapter = (outcome: 'error' | 'empty') => testAdapter({
    menuQuery: async (request: MenuQuery): Promise<ApiResponse<unknown>> =>
      request.endpoint === 'metrics.pair' || request.endpoint === 'metrics.catalog.page' ? same(outcome) : { outcome: 'empty', data: null, assessments: [], trust: null, correlationId: 'fixture' },
    session: () => session,
  });
  it.each(['error', 'empty'] as const)('draws one banner and a compact table state for %s', async outcome => {
    window.history.replaceState(null, '', '/metrics');
    render(<I18nProvider><PlatformProvider adapter={sameAdapter(outcome)} registry={registry}><MetricCatalogPage params={{}} /></PlatformProvider></I18nProvider>);
    const banners = await screen.findAllByRole('group', { name: '위젯 상태 요약' });
    expect(banners).toHaveLength(1);
    expect(banners[0].textContent).toContain('위젯 2개가 같은 이유로 열리지 않았습니다');
    expect(screen.getByRole('group', { name: '지표 쌍 검증' }).hasAttribute('data-widget-state')).toBe(true);
    expect(screen.getByRole('group', { name: '지표 카탈로그' }).hasAttribute('data-widget-state')).toBe(true);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

// #304 FIX1: the warning keeps the field's user name and the raw value as entered (quoted, untruncated),
// one sentence per invalid field — never `key=value`.
describe('invalid URL value warnings keep field name and raw value (#304 FIX1)', () => {
  it('the footer caption names the Context keys by their user labels (U-5)', () => {
    window.history.replaceState(null, '', '/metrics?v=1&scopeId=MEM');
    render(<I18nProvider><PlatformProvider adapter={fixture()} registry={registry}><MetricCatalogPage params={{}} /></PlatformProvider></I18nProvider>);
    expect(screen.getByText(/다른 분석 화면의 조건/).textContent).toContain('기간·Lot·공정·설비 그룹 조건·설비 선택: 다른 분석 화면의 조건.');
  });

  it('domain:in:bogus names the 도메인 field and the entered value, without key=value', async () => {
    window.history.replaceState(null, '', '/metrics?v=1&scopeId=MEM&filter=domain:in:bogus');
    render(<I18nProvider><PlatformProvider adapter={fixture()} registry={registry}><MetricCatalogPage params={{}} /></PlatformProvider></I18nProvider>);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('도메인');
    expect(alert.textContent).toContain('bogus');
    expect(alert.textContent).toContain('등록되지 않은 도메인입니다.');
    expect(alert.textContent).not.toContain('domain=');
    expect(alert.textContent).toContain('초기화');
  });

  it('invalid sort and page values each name their own field and raw value', async () => {
    window.history.replaceState(null, '', '/metrics?v=1&scopeId=MEM&sort=bogus&page=zzz');
    render(<I18nProvider><PlatformProvider adapter={fixture()} registry={registry}><MetricCatalogPage params={{}} /></PlatformProvider></I18nProvider>);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('정렬');
    expect(alert.textContent).toContain('bogus');
    expect(alert.textContent).toContain('페이지');
    expect(alert.textContent).toContain('zzz');
    expect(alert.textContent).not.toContain('sort=');
    expect(alert.textContent).not.toContain('page=');
  });
});

describe('metric catalog invalid URL values (ADR-0034 sentences)', () => {
  const renderAt = (path: string) => {
    window.history.replaceState(null, '', path);
    render(<I18nProvider><PlatformProvider adapter={fixture()} registry={registry}><MetricCatalogPage params={{}} /></PlatformProvider></I18nProvider>);
  };
  const alertParagraphs = (alert: HTMLElement) => [...alert.querySelectorAll('p')].map(p => p.textContent);

  it('an invalid status condition states the exact filter sentence and Reset clears the condition key, not the sort', async () => {
    renderAt('/metrics?filter=status:in:bogus&sort=metricId:desc');
    const alert = await screen.findByRole('alert');
    // #304 FIX1: the field's user name and the raw condition as entered, then the page check's own reason.
    expect(alertParagraphs(alert)).toEqual([
      '상태 조건 “status:in:bogus”: 이 화면에서 쓸 수 없는 필터입니다. 조건을 초기화하세요. 등록되지 않은 발행 상태입니다.',
    ]);
    fireEvent.click(within(alert).getByRole('button', { name: '초기화' }));
    const params = new URLSearchParams(window.location.search);
    expect(params.has('filter')).toBe(false);
    expect(params.get('sort')).toBe('metricId:desc');
  });

  it('Reset of an invalid filter moves focus off the removed button (06 §26, #924)', async () => {
    renderAt('/metrics?filter=status:in:bogus');
    const alert = await screen.findByRole('alert');
    const reset = within(alert).getByRole('button', { name: '초기화' });
    reset.focus();
    fireEvent.click(reset);
    await act(async () => { await Promise.resolve(); });
    expect(reset.isConnected).toBe(false);
    // The button went away with the message: focus must not fall to <body>.
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement).not.toBe(reset);
  });

  it('invalid sort and page state the exact value sentences and Reset clears both', async () => {
    renderAt('/metrics?sort=bogus&page=0&q=abc');
    const alert = await screen.findByRole('alert');
    expect(alertParagraphs(alert)).toEqual([
      '정렬 값 “bogus”: 이 화면에서 쓸 수 없는 값입니다. 조건을 초기화하세요.',
      '페이지 값 “0”: 이 화면에서 쓸 수 없는 값입니다. 조건을 초기화하세요.',
    ]);
    fireEvent.click(within(alert).getByRole('button', { name: '초기화' }));
    const params = new URLSearchParams(window.location.search);
    expect(params.has('sort')).toBe(false);
    expect(params.has('page')).toBe(false);
    expect(params.get('q')).toBe('abc');
  });
});

// ADR-0105 (#1218): 상태·도메인 are conditions of the hidden repeated `filter` key; `q` stays the toolbar quick
// search. The page query carries the conditions; the count query never does.
describe('metric catalog table filter wiring (ADR-0105, #1218)', () => {
  /** The catalog page answers empty; every `metrics.catalog.page`/`list` request is captured. */
  function wireFixture(): { adapter: PlatformAdapter; pageQueries: MenuQuery[]; listQueries: MenuQuery[] } {
    const pageQueries: MenuQuery[] = [];
    const listQueries: MenuQuery[] = [];
    const base = fixture();
    return {
      pageQueries, listQueries,
      adapter: {
        ...base,
        menuQuery: async (request: MenuQuery) => {
          if (request.endpoint === 'metrics.catalog.page') pageQueries.push(request);
          if (request.endpoint === 'metrics.catalog.list') listQueries.push(request);
          return base.menuQuery(request);
        },
      },
    };
  }

  it('sends only the quick search when no condition is set, and the count query stays unfiltered', async () => {
    window.history.replaceState(null, '', '/metrics?v=1&scopeId=MEM&q=yield');
    const { adapter, pageQueries, listQueries } = wireFixture();
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><MetricCatalogPage params={{}} /></PlatformProvider></I18nProvider>);
    await waitFor(() => expect(pageQueries.length).toBeGreaterThan(0));
    expect(pageQueries.at(-1)!.params).toMatchObject({ q: 'yield', lang: 'ko', page: 0, pageSize: 8 });
    expect(pageQueries.at(-1)!.params).not.toHaveProperty('filters');
    await waitFor(() => expect(listQueries.length).toBeGreaterThan(0));
    expect(listQueries.at(-1)!.params).toEqual({ lang: 'ko' });
  });

  it('sends the URL conditions to the page endpoint and draws them as labeled chips', async () => {
    window.history.replaceState(null, '', '/metrics?v=1&scopeId=MEM&filter=status:in:published&filter=domain:in:time');
    const { adapter, pageQueries } = wireFixture();
    const view = render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><MetricCatalogPage params={{}} /></PlatformProvider></I18nProvider>);
    await waitFor(() => expect(pageQueries.length).toBeGreaterThan(0));
    expect(pageQueries.at(-1)!.params).toMatchObject({ q: null, lang: 'ko' });
    expect(pageQueries.at(-1)!.params).toHaveProperty('filters', [
      { id: 'status', op: 'in', value: ['published'] },
      { id: 'domain', op: 'in', value: ['time'] },
    ]);
    // The chips read the editor's localized options, not the wire tokens.
    await waitFor(() => expect(view.container.querySelector('[data-column-filter-chip="status"]')?.textContent).toContain('발행'));
    expect(view.container.querySelector('[data-column-filter-chip="domain"]')?.textContent).toContain('시간');
  });

  it('an unknown condition value warns instead of querying (rejected, never corrected)', async () => {
    window.history.replaceState(null, '', '/metrics?v=1&scopeId=MEM&filter=status:in:bogus');
    const { adapter, pageQueries } = wireFixture();
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><MetricCatalogPage params={{}} /></PlatformProvider></I18nProvider>);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('status:in:bogus');
    expect(screen.queryByRole('table')).toBeNull();
    await act(async () => { await Promise.resolve(); });
    expect(pageQueries).toHaveLength(0);
  });
});

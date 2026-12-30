import { StrictMode, useState, type ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider, type QueryState } from '@ap/kernel';
import { memoryStorage } from '@ap/kernel/testing';
import type { ApiResponse, Assessment } from '@ap/contracts';
import { OutcomeBanners, OutcomeScope, useSharedOutcome } from '../OutcomeScope';
import { OutcomeView, QueryView } from '../../StateView';
import { StateMessage } from '../../state/StateMessage';
import { trustInstantText, type TrustFooterText } from '../../state/trustFormat';
import { DetailDrawer } from '../../drawer/DetailDrawer';
import { DetailPanelSlotProvider, useDetailPanelSlotHost } from '@ap/ui';
import { useI18n } from '@ap/kernel';
import { QueryBarStatusContext } from '../QueryBarStatus';
import { itemAt } from '../../itemAt';
import { DockChartPaneId } from '../../dock/DockChartHead';
import { InWorkspacePanelProvider } from '../../workspace/panelContext';
import { WorkspaceQueryHeads, useWorkspaceQuerySlot } from '../../workspace/WorkspaceQueryHeads';

const response = (outcome: ApiResponse<unknown>['outcome'] = 'error', message = 'Same response', assessments: Assessment[] = []): ApiResponse<unknown> =>
  ({ outcome, message, assessments, data: null, trust: null, correlationId: 'corr-widget',
    recovery: outcome === 'timeout' || (outcome === 'error' && !message.startsWith('customGroup blocked:') && !message.startsWith('time_domain')) ? { retryable: true } : undefined });
const query = (r = response(), retry = vi.fn()): QueryState<unknown> => ({ response: r, refetch: retry, missing: [], completedAt: null, status: 'done' });
const Widget = ({ q, name = 'Widget A', hide = false }: { q: QueryState<unknown>; name?: string; hide?: boolean }) =>
  <QueryView query={q} widgetName={name} hideWidgetName={hide}>{() => <p>Success</p>}</QueryView>;
const Page = ({ children, compact }: { children: ReactNode; compact?: boolean }) => <I18nProvider><div data-outcome-focus-target role="region" aria-label="Page content" tabIndex={-1}><OutcomeScope><OutcomeBanners compact={compact} />{children}</OutcomeScope></div></I18nProvider>;
function textWithoutDetail(node: HTMLElement) {
  const clone = node.cloneNode(true) as HTMLElement;
  clone.querySelectorAll('[role="note"]').forEach(note => note.remove());
  return clone.textContent ?? '';
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function WorkspacePanel({ q, name, footerTrust }: { q: QueryState<unknown>; name: string; footerTrust?: () => TrustFooterText }) {
  const head = useWorkspaceQuerySlot(name, 'signal');
  return <InWorkspacePanelProvider value>
    <div ref={head} />
    <DockChartPaneId.Provider value={name}>
      <QueryView query={q} panel={{ title: name, kind: 'chart', height: 100, footerTrust }}>{() => <p>Previous data</p>}</QueryView>
    </DockChartPaneId.Provider>
  </InWorkspacePanelProvider>;
}

it.each([
  ['time_domain_unverified', '집계 불가'],
  ['customGroup blocked: synthetic (not-found)', '조회 안 함'],
] as const)('names a single grouped cause in workspace panels (%s)', (message, cause) => {
  const q = query(response('error', message));
  render(<Page compact><WorkspaceQueryHeads>
    <WorkspacePanel q={q} name="Trend" /><WorkspacePanel q={q} name="Heatmap" />
    <InWorkspacePanelProvider value><Widget q={q} name="Undeclared" /></InWorkspacePanelProvider>
  </WorkspaceQueryHeads></Page>);
  const banner = screen.getByRole('group', { name: '패널 상태 요약' });
  expect(banner).toHaveTextContent(cause);
  for (const name of ['Trend', 'Heatmap']) {
    const region = screen.getByRole('region', { name });
    expect(region).toHaveAttribute('aria-describedby', banner.id);
    expect(within(region).getByText(`불러오지 못함(${cause})`)).toBeVisible();
  }
  expect(screen.getByRole('group', { name: 'Undeclared' })).toHaveTextContent(`불러오지 못함(${cause})`);
});

it('names the aggregation failure in each page-flow widget with one banner', () => {
  const q = query(response('error', 'time_domain_unverified'));
  render(<Page compact><Widget q={q} name="Trend" /><Widget q={q} name="Heatmap" /></Page>);
  const banner = screen.getByRole('group', { name: '위젯 상태 요약' });
  expect(banner).toHaveTextContent('집계 불가');
  for (const name of ['Trend', 'Heatmap']) {
    const widget = screen.getByRole('group', { name });
    expect(widget).toHaveAttribute('aria-describedby', banner.id);
    expect(within(widget).getByText('불러오지 못함(집계 불가)')).toBeVisible();
  }
});

it('shows the grouped cause beside retained data and names its details trigger and dialog', () => {
  const q = { ...query(response('error', 'time_domain_unverified')),
    previousResult: { response: { ...response('ok'), data: 'Previous data' }, completedAt: Date.now() } };
  render(<Page compact><WorkspaceQueryHeads>
    <WorkspacePanel q={q} name="Trend" /><Widget q={q} name="Heatmap" />
  </WorkspaceQueryHeads></Page>);
  expect(screen.getByRole('group', { name: '패널 상태 요약' })).toHaveTextContent('집계 불가');
  const region = within(screen.getByRole('region', { name: 'Trend' }));
  const notice = '불러오지 못함(집계 불가)';
  expect(region.getByText('Previous data')).toBeVisible();
  expect.soft(region.queryByText(notice)).toBeVisible();
  const trigger = screen.getByRole('button', { name: notice });
  fireEvent.click(trigger);
  expect(screen.getByRole('dialog', { name: notice })).toBeVisible();
});

it.each([
  ['workspace', 'ko', 'custom', '불러오지 못함(집계 불가)', '데이터 신뢰 · 문제 없음'],
  ['workspace', 'en', 'custom', 'Could not load (cannot aggregate)', 'Data trust · No issue'],
  ['workspace', 'ko', 'raw', '불러오지 못함(집계 불가)', '데이터 신뢰 · 문제 없음'],
  ['page-flow', 'ko', 'raw', '불러오지 못함(집계 불가)', '데이터 신뢰 · 문제 없음'],
  ['page-flow', 'en', 'raw', 'Could not load (cannot aggregate)', 'Data trust · No issue'],
  ['page-flow', 'ko', 'custom', '불러오지 못함(집계 불가)', '데이터 신뢰 · 문제 없음'],
  ['page-flow', 'en', 'custom', 'Could not load (cannot aggregate)', 'Data trust · No issue'],
] as const)('uses the footer for the retained cause and keeps source details in Trust (%s, %s, %s)', (mode, lang, trustMode, notice, trustName) => {
  const storage = memoryStorage();
  storage.setItem('platform:lang', lang);
  vi.stubGlobal('localStorage', storage);
  const trust = { source: 'mart.productivity_hourly', updatedAt: '2026-09-26T00:02:00Z', dataThrough: '2026-09-26T08:00:00+09:00', coverage: 0.987, provisional: false };
  const customTrust = { source: 'panel-source', updated: 'panel-updated', coverage: 'panel-coverage' };
  const footerTrust = trustMode === 'custom' ? () => customTrust : undefined;
  const expectedSource = trustMode === 'custom' ? customTrust.source : trust.source;
  const okResponse: ApiResponse<unknown> = { ...response('ok'), data: 'Previous data', trust };
  const renderPanel = (q: QueryState<unknown>) => <Page compact><WorkspaceQueryHeads>
    {mode === 'workspace'
      ? <WorkspacePanel q={q} name="Trend" footerTrust={footerTrust} />
      : <QueryView query={q} panel={{ title: 'Trend', kind: 'chart', height: 100, footerTrust }}>{() => <p>Previous data</p>}</QueryView>}
    <Widget q={q} name="Heatmap" />
  </WorkspaceQueryHeads></Page>;
  const { rerender } = render(renderPanel(query(okResponse)));
  const regionEl = screen.getByRole('region', { name: 'Trend' });
  const body = regionEl.querySelector('[aria-busy]')!;
  const baselineChildren = body.children.length;
  expect(regionEl.textContent).not.toMatch(/panel-source|mart\.productivity_hourly|98\.7%/);

  const failed = { ...query(response('error', 'time_domain_unverified')),
    previousResult: { response: okResponse, completedAt: Date.now() } };
  rerender(renderPanel(failed));
  const footer = regionEl.querySelector('footer')!;
  expect(body.children).toHaveLength(baselineChildren);
  expect(body).not.toHaveTextContent(notice);
  expect(footer).toHaveClass('min-h-8');
  const cause = within(footer).getByText(notice, { exact: true });
  expect(cause).toBeVisible();
  expect(cause.parentElement).toBe(footer);
  expect(cause).toHaveClass('whitespace-normal', 'leading-4', 'wrap-anywhere');
  expect(footer).not.toHaveTextContent(/panel-source|panel-updated|panel-coverage|mart\.productivity_hourly|98\.7%/);
  expect(cause.closest('[aria-live], [role="status"], [role="alert"], [role="log"]')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: notice }));
  expect(screen.getByRole('dialog', { name: notice })).toBeVisible();
  fireEvent.keyDown(document, { key: 'Escape' });

  const trustTrigger = within(regionEl).getByRole('button', { name: trustName });
  expect(trustTrigger.closest(mode === 'workspace' ? 'footer' : 'header')).not.toBeNull();
  fireEvent.click(trustTrigger);
  const details = within(screen.getByRole('dialog'));
  expect(details.getByText(expectedSource)).toBeVisible();
  expect(details.getByText(trustMode === 'custom' ? customTrust.updated : trustInstantText(trust.updatedAt, lang, 'minute'))).toBeVisible();
  expect(details.getByText(trustMode === 'custom' ? customTrust.coverage : '98.7%')).toBeVisible();
  fireEvent.keyDown(document, { key: 'Escape' });

  const generic = { ...query(response('error', 'Unavailable')),
    previousResult: { response: okResponse, completedAt: Date.now() } };
  rerender(renderPanel(generic));
  expect(body.children).toHaveLength(baselineChildren);
  expect(regionEl.querySelector('footer')?.textContent ?? '').not.toContain(notice);
  fireEvent.click(within(regionEl).getByRole('button', { name: trustName }));
  expect(within(screen.getByRole('dialog')).getByText(expectedSource)).toBeVisible();
  fireEvent.keyDown(document, { key: 'Escape' });

  rerender(renderPanel(query(okResponse)));
  expect(regionEl.querySelector('footer')?.textContent ?? '').not.toContain(notice);
});

it.each([
  ['workspace', 'ko', '데이터 신뢰 · 응답에 Trust 없음', '응답에 Trust 없음', '문제 없음', '응답에 Trust 없음 · 갱신 시각·커버리지·확정 여부를 알 수 없습니다.', '응답에 Trust 없음 · 확정 여부를 알 수 없습니다.', /갱신 시각|커버리지/],
  ['workspace', 'en', 'Data trust · No Trust in the response', 'No Trust in the response', 'No issue', 'No Trust in the response · update time, coverage and final status are unknown.', 'No Trust in the response · final status is unknown.', /update time|coverage/i],
  ['page-flow', 'ko', '데이터 신뢰 · 응답에 Trust 없음', '응답에 Trust 없음', '문제 없음', '응답에 Trust 없음 · 갱신 시각·커버리지·확정 여부를 알 수 없습니다.', '응답에 Trust 없음 · 확정 여부를 알 수 없습니다.', /갱신 시각|커버리지/],
  ['page-flow', 'en', 'Data trust · No Trust in the response', 'No Trust in the response', 'No issue', 'No Trust in the response · update time, coverage and final status are unknown.', 'No Trust in the response · final status is unknown.', /update time|coverage/i],
] as const)('uses neutral no-Trust status and avoids contradicting custom footer values on a retained no-Trust response (%s, %s)', (mode, lang, trustName, noTrust, noIssues, rawNotice, customNotice, suppliedUnknown) => {
  const storage = memoryStorage();
  storage.setItem('platform:lang', lang);
  vi.stubGlobal('localStorage', storage);
  const customTrust = { source: 'panel-source', updated: 'panel-updated', coverage: 'panel-coverage' };
  const okWithoutTrust: ApiResponse<unknown> = { ...response('ok'), data: 'Previous data', trust: null, assessments: [] };
  const failed = { ...query(response('error', 'time_domain_unverified')),
    previousResult: { response: okWithoutTrust, completedAt: Date.now() } };

  for (const withCustom of [false, true]) {
    const footerTrust = withCustom ? () => customTrust : undefined;
    const view = render(<Page compact><WorkspaceQueryHeads>
      {mode === 'workspace'
        ? <WorkspacePanel q={failed} name="Trend" footerTrust={footerTrust} />
        : <QueryView query={failed} panel={{ title: 'Trend', kind: 'chart', height: 100, footerTrust }}>{() => <p>Previous data</p>}</QueryView>}
      <Widget q={failed} name="Heatmap" />
    </WorkspaceQueryHeads></Page>);
    const regionEl = screen.getByRole('region', { name: 'Trend' });
    const trigger = within(regionEl).getByRole('button', { name: trustName });
    expect(trigger.querySelector('svg.lucide-database')).not.toBeNull();
    expect(trigger).toHaveAttribute('title', trustName);
    expect(trigger.getAttribute('title')).toContain(noTrust);
    expect(trigger.getAttribute('title')).not.toContain(noIssues);
    fireEvent.click(trigger);
    const dialog = screen.getByRole('dialog');
    const noticeParagraph = dialog.querySelector('p.text-text-secondary')!;
    if (withCustom) {
      expect(noticeParagraph).toHaveTextContent(customNotice);
      expect(noticeParagraph.textContent).not.toMatch(suppliedUnknown);
      expect(within(dialog).getByText(customTrust.source)).toBeVisible();
      expect(within(dialog).getByText(customTrust.updated)).toBeVisible();
      expect(within(dialog).getByText(customTrust.coverage)).toBeVisible();
    } else {
      expect(noticeParagraph).toHaveTextContent(rawNotice);
      expect(within(dialog).getByText('—')).toBeVisible();
    }
    fireEvent.keyDown(document, { key: 'Escape' });
    view.unmount();
  }
});

it.each(['workspace', 'page-flow'] as const)('falls back to raw Trust fields when footerTrust returns a Trust override (%s)', mode => {
  const trust = { source: 'mart.productivity_hourly', updatedAt: '2026-09-26T00:02:00Z', dataThrough: '2026-09-26T08:00:00+09:00', coverage: 0.987, provisional: false };
  const okResponse: ApiResponse<unknown> = { ...response('ok'), data: 'Previous data', trust };
  const failed = { ...query(response('error', 'time_domain_unverified')),
    previousResult: { response: okResponse, completedAt: Date.now() } };
  const footerTrust = (_data: unknown, res: ApiResponse<unknown>) => res.trust ? { ...res.trust, source: 'panel-source' } : null;
  render(<Page compact><WorkspaceQueryHeads>
    {mode === 'workspace'
      ? <InWorkspacePanelProvider value><DockChartPaneId.Provider value="Trend">
          <QueryView query={failed} panel={{ title: 'Trend', kind: 'chart', height: 100, footerTrust }}>{() => <p>Previous data</p>}</QueryView>
        </DockChartPaneId.Provider></InWorkspacePanelProvider>
      : <QueryView query={failed} panel={{ title: 'Trend', kind: 'chart', height: 100, footerTrust }}>{() => <p>Previous data</p>}</QueryView>}
    <Widget q={failed} name="Heatmap" />
  </WorkspaceQueryHeads></Page>);
  const regionEl = screen.getByRole('region', { name: 'Trend' });
  fireEvent.click(within(regionEl).getByRole('button', { name: '데이터 신뢰 · 문제 없음' }));
  const details = within(screen.getByRole('dialog'));
  expect(details.getByText('panel-source')).toBeVisible();
  expect(details.getByText(trustInstantText(trust.updatedAt, 'ko', 'minute'))).toBeVisible();
  expect(details.getByText('98.7%')).toBeVisible();
});

it.each([
  ['time_domain_unverified', false, '불러오지 못함(집계 불가)'],
  ['Unavailable', false, '불러오지 못함'],
  ['Unavailable', true, '불러오지 못함(서버 오류)'],
  ['time_domain_unverified', true, '불러오지 못함(집계 불가)'],
] as const)('labels a grouped panel failure (%s, second banner: %s)', (message, secondBanner, text) => {
  const q = query(response('error', message));
  const other = query(response('error', 'Different'));
  render(<Page>
    <QueryView query={q} panel={{ title: 'Panel A', kind: 'chart', height: 100 }}>{() => null}</QueryView>
    <Widget q={q} name="Panel peer" />
    {secondBanner && <><Widget q={other} name="Other A" /><Widget q={other} name="Other B" /></>}
  </Page>);
  const panel = screen.getByRole('group', { name: 'Panel A' });
  expect(within(panel).getByText(text, { exact: true })).toBeVisible();
  expect(panel.closest('[aria-describedby]')).toHaveAccessibleDescription(expect.stringContaining('Panel A'));
  if (secondBanner) expect(screen.getByRole('group', { name: 'Other A' })).toHaveTextContent('불러오지 못함(서버 오류)');
});

it.each([
  ['too_large', 'fixed_equipment_limit: 25/24', 'status', 'Query too large',
    'You selected 25 pieces of equipment. The limit is 24. Select 24 or fewer and query again.'],
  ['error', 'time_domain_unverified · fixed_equipment_limit: 36/24', 'alert', 'Unable to load data',
    'Excluding the affected equipment would leave 36, above the fixed selection limit of 24. Narrow the equipment in the conditions.'],
] as const)('shows standalone fixed-equipment guidance in English for %s (#3064)', (outcome, message, role, title, reason) => {
  const storage = memoryStorage();
  storage.setItem('platform:lang', 'en');
  vi.stubGlobal('localStorage', storage);
  const openConditions = vi.fn();
  render(<I18nProvider><QueryBarStatusContext.Provider value={{ status: null, report: vi.fn(), editorFocus: openConditions }}>
    <Widget q={query(response(outcome, message))} />
  </QueryBarStatusContext.Provider></I18nProvider>);
  const card = within(screen.getByRole(role));
  expect(card.getByText(title)).toBeVisible();
  expect(card.getByText(reason)).toBeVisible();
  fireEvent.click(card.getByRole('button', { name: 'Open conditions' }));
  expect(openConditions).toHaveBeenCalledOnce();
});

describe('compact error banner wording (#2509)', () => {
  it.each([
    ['too_large', 'fixed_equipment_limit: 36/24', '조회 과대', '조회 범위가 너무 큽니다',
      '고정 설비는 최대 24대입니다. 현재 36대를 선택했습니다. 설비를 24대 이하로 줄여 다시 조회하세요.'],
    ['error', 'time_domain_unverified · fixed_equipment_limit: 36/24', '집계 불가', '데이터를 불러오지 못했습니다',
      '영향 설비를 빼면 36대가 남아 고정 한도 24대를 넘습니다. 조건에서 설비를 줄이세요.'],
  ] as const)('shows the fixed-equipment reason and conditions action for %s (#3064)', (outcome, message, label, title, reason) => {
    const q = query(response(outcome, message));
    const openConditions = vi.fn();
    render(<I18nProvider><QueryBarStatusContext.Provider value={{ status: null, report: vi.fn(), editorFocus: openConditions }}>
      <OutcomeScope><OutcomeBanners compact />
        <Widget q={q} /><Widget q={q} name="Widget B" /><Widget q={q} name="Widget C" />
      </OutcomeScope>
    </QueryBarStatusContext.Provider></I18nProvider>);
    const banner = screen.getByRole('group', { name: '위젯 상태 요약' });
    expect(banner).toHaveTextContent(label);
    expect(within(banner).getByText(reason)).toBeVisible();
    expect(banner).not.toHaveTextContent(/서버 오류|corr-widget/);
    expect(within(banner).queryByRole('button', { name: /빼고 다시 조회/ })).toBeNull();
    fireEvent.click(within(banner).getByRole('button', { name: '조건 열기' }));
    expect(openConditions).toHaveBeenCalledOnce();
    fireEvent.click(within(banner).getByRole('button', { name: '자세히' }));
    expect(screen.getByRole('dialog', { name: title })).toHaveTextContent(reason);
  });

  it.each([
    ['too_large', 'fixed_equipment_limit: 36/0', '한 번에 가져오기에는 범위가 큽니다. 조회 조건을 좁혀 다시 시도하세요.'],
    ['error', 'time_domain_unverified · fixed_equipment_limit: 36/36', '시간 기준이 확인되지 않아 함께 집계할 수 없습니다. 설비를 좁히거나 기간을 줄이세요.'],
  ] as const)('uses the default guidance for %s when limit counts are invalid', (outcome, message, guidance) => {
    const q = query(response(outcome, message));
    render(<I18nProvider><OutcomeScope><OutcomeBanners compact />
      <Widget q={q} /><Widget q={q} name="Widget B" />
    </OutcomeScope></I18nProvider>);
    const banner = screen.getByRole('group', { name: '위젯 상태 요약' });
    expect(within(banner).getByText(guidance)).toBeVisible();
  });

  it('names the refusal label in each widget reference when several groups share the page', () => {
    render(<I18nProvider><OutcomeScope><OutcomeBanners compact />
      <Widget q={query(response('error', 'time_domain_unverified: X-1'))} name="Refused A" />
      <Widget q={query(response('error', 'time_domain_unverified: X-1'))} name="Refused B" />
      <Widget q={query(response('error', 'err'))} name="Error C" />
      <Widget q={query(response('error', 'err'))} name="Error D" />
    </OutcomeScope></I18nProvider>);
    expect(screen.getByRole('group', { name: 'Refused A' })).toHaveTextContent('불러오지 못함(집계 불가)');
    expect(screen.getByRole('group', { name: 'Error C' })).toHaveTextContent('불러오지 못함(서버 오류)');
  });

  it('shows the aggregation refusal and its guidance inline', () => {
    const q = query(response('error', 'time_domain_unverified: X-1, X-2'));
    render(<I18nProvider><OutcomeScope><OutcomeBanners compact />
      <Widget q={q} /><Widget q={q} name="Widget B" />
    </OutcomeScope></I18nProvider>);
    const banner = screen.getByRole('group', { name: '위젯 상태 요약' });
    const guidance = '시간 기준이 확인되지 않아 함께 집계할 수 없습니다. 설비를 좁히거나 기간을 줄이세요.';
    expect(banner).toHaveTextContent('집계 불가');
    expect(within(banner).getByText(guidance)).toHaveAttribute('title', guidance);
    expect(banner).not.toHaveTextContent('서버 오류');
    expect(banner).not.toHaveTextContent('위젯 2개가 같은 이유로 열리지 않았습니다.');
    fireEvent.click(within(banner).getByRole('button', { name: '자세히' }));
    expect(screen.getByRole('dialog')).toHaveTextContent('위젯 2개가 같은 이유로 열리지 않았습니다.');
  });

  it('keeps the server error wording and summary for an unguided error', () => {
    const q = query(response('error', 'Something went wrong'));
    render(<I18nProvider><OutcomeScope><OutcomeBanners compact />
      <Widget q={q} /><Widget q={q} name="Widget B" />
    </OutcomeScope></I18nProvider>);
    const banner = screen.getByRole('group', { name: '위젯 상태 요약' });
    expect(banner).toHaveTextContent('서버 오류');
    expect(banner).toHaveTextContent('위젯 2개가 같은 이유로 열리지 않았습니다.');
  });
});

it('unregisters grouped outcomes when their queries become idle without leaving a retry banner', () => {
  const first = query(); const second = query();
  const view = render(<Page><Widget q={first} /><Widget q={second} name="Widget B" /></Page>);
  expect(screen.getByRole('group', { name: '위젯 상태 요약' })).toBeVisible();
  const idle: QueryState<unknown> = { status: 'idle', response: null, completedAt: null, missing: [], refetch: vi.fn() };
  view.rerender(<Page><Widget q={idle} /><Widget q={idle} name="Widget B" /></Page>);
  expect(screen.queryByRole('group', { name: '위젯 상태 요약' })).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
  expect(screen.getAllByText('아직 조회하지 않았습니다')).toHaveLength(2);
});

/** The server original is folded behind «기술 정보» (#1940): open it, then return the note. */
function openDetail(scope: HTMLElement) {
  const toggle = within(scope).getByRole('button', { name: '기술 정보' });
  if (toggle.getAttribute('aria-expanded') === 'false') fireEvent.click(toggle);
  return within(scope).getByRole('note', { name: '서버 세부' });
}

describe('shared outcome contract #55', () => {
  it('announces one error banner, preserves named compact states and retries exactly its members', () => {
    const a = query(); const b = query(); const other = query(response('error', 'Different'));
    render(<StrictMode><Page><Widget q={a} /><Widget q={b} name="Widget B" /><Widget q={other} name="Other" /></Page></StrictMode>);
    const banner = screen.getByRole('group', { name: '위젯 상태 요약' });
    expect(banner).toHaveTextContent('위젯 2개가 같은 이유로 열리지 않았습니다.');
    expect(banner).not.toHaveTextContent('corr-widget');
    expect(within(banner).getAllByRole('button')).toHaveLength(1);
    for (const name of ['Widget A', 'Widget B']) {
      const state = screen.getByRole('group', { name });
      expect(state).toHaveTextContent(name);
      expect(openDetail(state)).toHaveTextContent('Same response');
      expect(textWithoutDetail(state)).not.toContain('Same response');
      expect(state).toHaveTextContent('corr-widget');
      expect(within(state).queryByRole('alert')).toBeNull();
    }
    fireEvent.click(within(banner).getByRole('button', { name: '다시 시도' }));
    expect(a.refetch).toHaveBeenCalledTimes(1); expect(b.refetch).toHaveBeenCalledTimes(1); expect(other.refetch).not.toHaveBeenCalled();
    expect(within(screen.getByRole('group', { name: 'Widget A' })).queryByRole('button', { name: '다시 시도' })).toBeNull();
  });
  it('uses a neutral empty banner and keeps confirmed explanations and trace without retry', () => {
    const assessments: Assessment[] = [{ kind: 'collection', state: 'confirmed', explainsEmpty: true, detail: 'Confirmed explanation', statusSource: 'worker', observedAt: '2026-10-04' }];
    render(<Page><Widget q={query(response('empty', '', assessments))} /><Widget q={query(response('empty', '', assessments))} name="Widget B" /></Page>);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('group', { name: '위젯 상태 요약' })).toHaveTextContent('위젯 2개');
    const state = screen.getByRole('group', { name: 'Widget A' });
    expect(screen.getByRole('group', { name: '위젯 상태 요약' })).toHaveTextContent('Confirmed explanation'); expect(openDetail(state)).toHaveTextContent('corr-widget');
    expect(within(state).queryByRole('button', { name: '다시 시도' })).toBeNull();
  });
  it('names the confirmed cause in the title, never the plain "no matching result", also for a finding without detail and in the shared banner (#1886, 06 §19)', () => {
    const noDetail: Assessment[] = [{ kind: 'collection', state: 'confirmed', explainsEmpty: true, statusSource: 'worker', observedAt: '2026-10-04' }];
    const view = render(<Page><Widget q={query(response('empty', '', noDetail))} /><Widget q={query(response('empty', '', noDetail))} name="Widget B" /></Page>);
    const state = screen.getByRole('group', { name: 'Widget A' });
    expect(state).toHaveTextContent('위 안내 참고');
    expect(screen.getByRole('group', { name: '위젯 상태 요약' })).toHaveTextContent('원천이 0건의 원인을 확인했습니다: 아직 수집되지 않았습니다.');
    expect(state).not.toHaveTextContent('조건에 맞는 결과가 없습니다');
    expect(screen.getByRole('group', { name: '위젯 상태 요약' })).toHaveTextContent('아직 수집되지 않았습니다');
    expect(screen.getByRole('group', { name: '위젯 상태 요약' })).not.toHaveTextContent('조건에 맞는 결과가 없습니다');
    view.unmount();
    render(<Page><Widget q={query(response('empty', ''))} /></Page>);
    expect(screen.getByText('조건에 맞는 결과가 없습니다')).toBeVisible();
  });
  it('keeps a default sentence for a finding without detail next to one that has detail (#1886)', () => {
    const mixed: Assessment[] = [
      { kind: 'collection', state: 'confirmed', explainsEmpty: true, statusSource: 'worker', observedAt: '2026-10-04' },
      { kind: 'processing_delay', state: 'confirmed', explainsEmpty: true, detail: 'Queue waiting', statusSource: 'worker', observedAt: '2026-10-04' },
    ];
    render(<Page><Widget q={query(response('empty', '', mixed))} /><Widget q={query(response('empty', '', mixed))} name="Widget B" /></Page>);
    expect(screen.getByRole('group', { name: '위젯 상태 요약' })).toHaveTextContent('원천이 0건의 원인을 확인했습니다: 아직 수집되지 않았습니다.');
    expect(screen.getByRole('group', { name: '위젯 상태 요약' })).toHaveTextContent('Queue waiting');
  });
  it('does not group different messages or explanation evidence', () => {
    const a: Assessment = { kind: 'collection', state: 'confirmed', explainsEmpty: true, detail: 'one', statusSource: 'worker', observedAt: '2026-10-04' };
    render(<Page><Widget q={query(response('error', 'one'))} /><Widget q={query(response('error', 'two'))} />
      <Widget q={query(response('empty', '', [a]))} /><Widget q={query(response('empty', '', [{ ...a, statusSource: 'other' }]))} /></Page>);
    expect(screen.queryByRole('group', { name: '위젯 상태 요약' })).toBeNull();
    expect(screen.queryByRole('group', { name: '위젯 상태 요약' })).toBeNull();
    expect(screen.queryByRole('group', { name: '위젯 상태 요약' })).toBeNull();
  });
  it.each(['ok', 'unknown'] as const)('never groups %s', outcome => {
    const r = response(outcome as ApiResponse<unknown>['outcome']);
    render(<Page><Widget q={query(r)} /><Widget q={query(r)} /></Page>);
    expect(screen.queryByRole('group', { name: '위젯 상태 요약' })).toBeNull();
    expect(screen.queryByRole('group', { name: '위젯 상태 요약' })).toBeNull();
    expect(screen.queryByRole('group', { name: '위젯 상태 요약' })).toBeNull();
  });
  it('keeps a single failure full, and unregisters on unmount', () => {
    const a = query(); const b = query();
    const view = render(<Page><Widget q={a} /><Widget q={b} name="Widget B" /></Page>);
    expect(screen.getByRole('group', { name: '위젯 상태 요약' })).toBeVisible();
    view.rerender(<Page><Widget q={a} /></Page>);
    expect(screen.queryByRole('group', { name: '위젯 상태 요약' })).toBeNull();
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.getByRole('alert')).toHaveClass('min-h-24');
  });
  it('keeps standalone QueryViews unchanged', () => {
    render(<I18nProvider><Widget q={query()} /><Widget q={query()} /></I18nProvider>);
    expect(screen.getAllByRole('alert')).toHaveLength(2); expect(screen.queryByRole('group', { name: '위젯 상태 요약' })).toBeNull();
  });
  it('shows timeout advice in the banner and omits duplicate widget headings', () => {
    render(<Page><h2>Widget A</h2><Widget q={query(response('timeout'))} hide /><Widget q={query(response('timeout'))} name="Widget B" /></Page>);
    expect(screen.getAllByText('Widget A')).toHaveLength(1);
    expect(screen.getByRole('group', { name: '위젯 상태 요약' })).toHaveTextContent('기간을 줄이거나 집계 단위를 키워 다시 시도하세요.');
    expect(openDetail(screen.getByRole('group', { name: 'Widget A' }))).toHaveTextContent('Same response');
    expect(textWithoutDetail(screen.getByRole('group', { name: 'Widget A' }))).not.toContain('Same response');
    expect(screen.queryByRole('alert')).toBeNull();
  });
  it('orders every qualifying group largest first and updates on response changes', () => {
    const a = query(); const b = query(); const c = query(); const empty = query(response('empty'));
    const view = render(<Page><Widget q={empty} /><Widget q={empty} /><Widget q={a} /><Widget q={b} /><Widget q={c} /></Page>);
    const banners = view.container.querySelectorAll('[data-outcome-banner]');
    expect(banners).toHaveLength(2); expect(banners[0]).toHaveTextContent('위젯 3개'); expect(banners[1]).toHaveTextContent('위젯 2개');
    view.rerender(<Page><Widget q={{ ...a, response: null, missing: [], completedAt: null, status: 'loading' }} /><Widget q={b} /></Page>);
    expect(view.container.querySelectorAll('[data-outcome-banner]')).toHaveLength(0);
  });
  it('keeps neighboring page scopes isolated', () => {
    render(<I18nProvider><OutcomeScope><OutcomeBanners /><Widget q={query()} /></OutcomeScope>
      <OutcomeScope><OutcomeBanners /><Widget q={query()} /></OutcomeScope></I18nProvider>);
    expect(screen.queryByRole('group', { name: '위젯 상태 요약' })).toBeNull();
    expect(screen.getAllByRole('alert')).toHaveLength(2);
  });
  it('groups reordered confirmed explanations but ignores unconfirmed findings', () => {
    const a: Assessment = { kind: 'collection', state: 'confirmed', explainsEmpty: true, detail: 'a', statusSource: 'worker', observedAt: '2026-10-04' };
    const b: Assessment = { ...a, kind: 'processing_delay', detail: 'b' };
    render(<Page><Widget q={query(response('empty', '', [a, b]))} />
      <Widget q={query(response('empty', '', [b, a, { kind: 'coverage', state: 'unknown', reason: 'source_unavailable' }]))} /></Page>);
    expect(screen.getByRole('group', { name: '위젯 상태 요약' })).toHaveTextContent('위젯 2개');
  });

});


describe('Fix round 1 regressions', () => {
  it('never commits transient widget alerts on fresh grouped retry responses', async () => {
    const a = query(); const b = query();
    const view = render(<Page><Widget q={a} /><Widget q={b} name="Widget B" /></Page>);
    const alerts: Element[] = [];
    const collect = (node: Node) => {
      if (node instanceof Element) {
        if (node.matches('[role="alert"]:not([data-outcome-banner])')) alerts.push(node);
        alerts.push(...node.querySelectorAll('[role="alert"]:not([data-outcome-banner])'));
      }
    };
    const observer = new MutationObserver(records => records.forEach(record => {
      if (record.type === 'attributes') collect(record.target);
      record.addedNodes.forEach(collect);
    }));
    observer.observe(view.container, { subtree: true, childList: true, attributes: true });
    view.rerender(<Page><Widget q={{ ...a, response: response() }} /><Widget q={{ ...b, response: response() }} name="Widget B" /></Page>);
    await act(async () => { await Promise.resolve(); });
    observer.disconnect();
    expect(alerts).toHaveLength(0);
  });
  it('renders the second matching arrival compact on its first commit', async () => {
    const a = query(); const b = query();
    const view = render(<Page><Widget q={a} /><Widget q={{ ...b, response: null, missing: [], completedAt: null, status: 'loading' }} name="Widget B" /></Page>);
    const alerts: Element[] = [];
    const observer = new MutationObserver(records => records.forEach(record => {
      if (record.attributeName === 'role' && record.oldValue === 'alert' && record.target instanceof Element) alerts.push(record.target);
      record.addedNodes.forEach(node => {
        if (node instanceof Element) {
          if (node.matches('[role="alert"]')) alerts.push(node);
          alerts.push(...node.querySelectorAll('[role="alert"]'));
        }
      });
    }));
    observer.observe(view.container, { subtree: true, childList: true, attributes: true, attributeOldValue: true });
    view.rerender(<Page><Widget q={a} /><Widget q={b} name="Widget B" /></Page>);
    await act(async () => { await Promise.resolve(); });
    observer.disconnect(); expect(alerts).toHaveLength(0);
  });
  it('announces group refreshing once and guards a second activation while pending', () => {
    const retries = [vi.fn(), vi.fn()];
    function Retrying() {
      const [pending, setPending] = useState(false);
      const [r] = useState(response);
      return <Page>{retries.map((retry, i) => <Widget key={i} name={`Widget ${i}`} q={{ missing: [], completedAt: null, response: r, status: pending ? 'refreshing' : 'done', refetch: () => { retry(); setPending(true); } }} />)}</Page>;
    }
    const view = render(<Retrying />);
    const button = within(screen.getByRole('group', { name: '위젯 상태 요약' })).getByRole('button');
    button.focus(); fireEvent.click(button); fireEvent.click(button);
    expect(retries[0]).toHaveBeenCalledTimes(1); expect(retries[1]).toHaveBeenCalledTimes(1);
    expect(button).toHaveFocus(); expect(button).toHaveAttribute('aria-busy', 'true'); expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).toHaveTextContent('다시 시도');
    expect(view.container.querySelectorAll('[aria-busy="true"]')).toHaveLength(3);
    const live = [...view.container.querySelectorAll('[aria-live], [role="status"]')].filter(node => node.textContent?.includes('같은 조건으로 갱신 중'));
    expect(live).toHaveLength(1); expect(live[0]).toHaveAttribute('aria-live', 'assertive');
  });
  it.each(['error', 'empty'] as const)('keeps the %s announcement channel mounted before qualification', outcome => {
    const a = query(response(outcome)); const b = query(response(outcome));
    const view = render(<Page><Widget q={a} /></Page>);
    const channel = view.container.querySelector(`[data-outcome-announcer="${outcome === 'empty' ? 'polite' : 'assertive'}"]`);
    expect(channel).not.toBeNull(); expect(channel).toBeEmptyDOMElement();
    view.rerender(<Page><Widget q={a} /><Widget q={b} name="Widget B" /></Page>);
    expect(view.container.querySelector(`[data-outcome-announcer="${outcome === 'empty' ? 'polite' : 'assertive'}"]`)).toBe(channel);
    expect(channel).toHaveTextContent('위젯 2개가 같은 이유로');
    const banner = screen.getByRole('group', { name: '위젯 상태 요약' });
    expect(banner).not.toHaveAttribute('aria-live'); expect(banner).not.toHaveAttribute('role', 'alert');
  });
  it.each(['recovered', 'single'] as const)('returns focus to a stable target on %s', result => {
    const a = query(); const b = query();
    const view = render(<Page><Widget q={a} /><Widget q={b} name="Widget B" /></Page>);
    within(screen.getByRole('group', { name: '위젯 상태 요약' })).getByRole('button').focus();
    view.rerender(<Page><Widget q={result === 'single' ? a : query(response('ok'))} /><Widget q={query(response('ok'))} name="Widget B" /></Page>);
    expect(screen.getByRole('region', { name: 'Page content' })).toHaveFocus();
  });
  it.each(['main', 'side card', 'page content'] as const)('inside the platform layout returns focus to the %s without an extra landmark', place => {
    const a = query(); const b = query();
    const Layout = ({ children }: { children: ReactNode }) => {
      const content = <div data-platform-page-content tabIndex={-1}><OutcomeScope><OutcomeBanners />{children}</OutcomeScope></div>;
      return <I18nProvider>{place === 'main' ? <main tabIndex={-1}>{content}</main> : place === 'side card' ? <section data-side-screen tabIndex={-1}>{content}</section> : content}</I18nProvider>;
    };
    const view = render(<Layout><Widget q={a} /><Widget q={b} name="Widget B" /></Layout>);
    within(screen.getByRole('group', { name: '위젯 상태 요약' })).getByRole('button').focus();
    view.rerender(<Layout><Widget q={query(response('ok'))} /><Widget q={query(response('ok'))} name="Widget B" /></Layout>);
    const expected = view.container.querySelector<HTMLElement>({ main: 'main', 'side card': '[data-side-screen]', 'page content': '[data-platform-page-content]' }[place])!;
    expect(expected).toHaveFocus();
    expect(screen.queryByRole('region')).toBeNull();
  });
  it('does not steal focus that has moved out of the banner', () => {
    const a = query(); const b = query();
    const view = render(<Page><button>Elsewhere</button><Widget q={a} /><Widget q={b} /></Page>);
    const outside = screen.getByRole('button', { name: 'Elsewhere' }); outside.focus();
    view.rerender(<Page><button>Elsewhere</button><Widget q={query(response('ok'))} /><Widget q={query(response('ok'))} /></Page>);
    expect(outside).toHaveFocus();
  });
  it('does not re-render successful widget children for an unrelated registration', () => {
    let renderCount = 0;
    const b = query(response('ok'));
    function ChangingA() {
      const [r, setResponse] = useState(response);
      return <><button onClick={() => setResponse(response('error', 'new message'))}>Change A</button><Widget q={query(r)} /></>;
    }
    render(<Page><ChangingA /><Widget q={query(response('error', 'new message'))} name="Peer C" /><QueryView query={b} widgetName="B">{() => { renderCount++; return <p>Stable B</p>; }}</QueryView></Page>);
    const before = renderCount; fireEvent.click(screen.getByRole('button', { name: 'Change A' }));
    expect(renderCount).toBe(before);
  });
  it('omits invented names and labels for unnamed grouped widgets', () => {
    const view = render(<Page><QueryView query={query()}>{() => null}</QueryView><QueryView query={query()}>{() => null}</QueryView></Page>);
    const states = view.container.querySelectorAll('[data-widget-state]'); expect(states).toHaveLength(2);
    for (const state of states) { expect(state).not.toHaveAttribute('aria-label'); expect(state).not.toHaveAttribute('aria-labelledby'); }
    expect(screen.queryByText('위젯', { exact: true })).toBeNull();
  });
  it('names visible widgets through their non-heading label, and hidden names via aria-label', () => {
    render(<Page><Widget q={query()} /><Widget q={query()} name="Widget B" hide /></Page>);
    const a = screen.getByRole('group', { name: 'Widget A' }); const b = screen.getByRole('group', { name: 'Widget B' });
    expect(a).toHaveAttribute('aria-labelledby'); expect(a).not.toHaveAttribute('aria-label');
    expect(document.getElementById(a.getAttribute('aria-labelledby')!)?.tagName).toBe('P');
    expect(b).toHaveAttribute('aria-label', 'Widget B'); expect(b).not.toHaveAttribute('aria-labelledby');
    expect(within(a).queryByRole('heading')).toBeNull();
  });
});

function DrawerSlot() {
  const host = useDetailPanelSlotHost();
  return <aside ref={host.ref} aria-label="Drawer slot" />;
}

describe('Fix round 1 boundaries', () => {
  it('isolates matching page and drawer failures, with drawer-local banners', () => {
    const a = query(); const b = query(); const c = query();
    const makePage = (two: boolean) => <Page><DetailPanelSlotProvider><Widget q={a} />
      <DetailDrawer title="Drawer" onClose={() => {}} tabs={[{ id: 'one', label: 'Details', content: <><Widget q={b} name="Drawer B" />{two && <Widget q={c} name="Drawer C" />}</> }]} />
      <DrawerSlot /></DetailPanelSlotProvider></Page>;
    const view = render(makePage(false));
    expect(view.container.querySelectorAll('[data-outcome-banner]')).toHaveLength(0);
    expect(view.container.querySelectorAll('[data-widget-state]')).toHaveLength(0);
    view.rerender(makePage(true));
    const dialog = screen.getByRole('dialog', { name: 'Drawer' });
    expect(within(dialog).getByRole('group', { name: '위젯 상태 요약' })).toHaveTextContent('위젯 2개');
    expect(view.container.querySelectorAll('[data-outcome-banner]')).toHaveLength(1);
    expect(screen.getAllByRole('alert')).toHaveLength(1); // The page failure is still full.
  });
  it('does not expose grouping through the standalone public APIs', () => {
    // @ts-expect-error Scope-only grouping cannot be supplied to StateMessage.
    const state = <StateMessage grouped widgetName="Bypass" icon={null} title="State" tone="danger" />;
    // @ts-expect-error Scope-only grouping cannot be supplied to OutcomeView.
    const outcome = <OutcomeView grouped widgetName="Bypass" response={response()} onRetry={() => {}}>{() => null}</OutcomeView>;
    render(<I18nProvider>{state}{outcome}</I18nProvider>);
    expect(screen.getAllByRole('alert')).toHaveLength(2);
    expect(screen.queryByRole('group', { name: '위젯 상태 요약' })).toBeNull();
  });
  it('uses dictionary interpolation and translations for group summary and region labels', () => {
    function Language() {
      const { setLang } = useI18n();
      return <><button onClick={() => setLang('en')}>English</button><button onClick={() => setLang('ko')}>Korean</button></>;
    }
    const view = render(<Page><Language /><Widget q={query()} /><Widget q={query()} name="Widget B" /></Page>);
    fireEvent.click(screen.getByRole('button', { name: 'English' }));
    expect(screen.getByRole('group', { name: 'Widget state summary' })).toHaveTextContent('2 widgets could not open for the same reason.');
    expect(screen.getAllByText('Could not load')).toHaveLength(2);
    expect(view.container.querySelector('[aria-live="assertive"]')).toHaveTextContent('2 widgets could not open for the same reason.');
    fireEvent.click(screen.getByRole('button', { name: 'Korean' }));
  });
});


describe('Fix round 1 refresh settlement', () => {
  it('keeps retry guarded until all members settle, then restores retry without losing focus', () => {
    const a = query(); const b = query();
    const page = (qa: QueryState<unknown>, qb: QueryState<unknown>) => <Page><Widget q={qa} /><Widget q={qb} name="Widget B" /></Page>;
    const view = render(page(a, b));
    const button = within(screen.getByRole('group', { name: '위젯 상태 요약' })).getByRole('button');
    button.focus(); fireEvent.click(button);
    view.rerender(page({ ...a, missing: [], completedAt: null, status: 'refreshing' }, { ...b, missing: [], completedAt: null, status: 'refreshing' }));
    const settledA = { ...a, response: response() }; const settledB = { ...b, response: response() };
    view.rerender(page(settledA, { ...b, missing: [], completedAt: null, status: 'refreshing' }));
    expect(button).toHaveAttribute('aria-busy', 'true'); fireEvent.click(button);
    expect(a.refetch).toHaveBeenCalledTimes(1); expect(b.refetch).toHaveBeenCalledTimes(1);
    view.rerender(page(settledA, settledB));
    expect(button).toHaveAttribute('aria-busy', 'false'); expect(button).toHaveFocus();
    fireEvent.click(button); expect(a.refetch).toHaveBeenCalledTimes(2); expect(b.refetch).toHaveBeenCalledTimes(2);
  });
});


describe('Fix round 1 peer lookup', () => {
  it('recognizes a matching peer before the new response is registered', () => {
    const decisions: boolean[] = [];
    function Arrival({ q }: { q: QueryState<unknown> }) {
      const grouped = useSharedOutcome(q.response, q.refetch, 'Arrival', q.status);
      if (q.response) decisions.push(grouped);
      return <span>{grouped ? 'Compact arrival' : 'Full arrival'}</span>;
    }
    const a = query(); const b = query();
    const view = render(<Page><Widget q={a} /><Arrival q={{ ...b, response: null, missing: [], completedAt: null, status: 'loading' }} /></Page>);
    view.rerender(<Page><Widget q={a} /><Arrival q={b} /></Page>);
    expect(decisions[0]).toBe(true);
  });
});

describe('server message is detail, not the body (#304)', () => {
  it.each([
    ['error', 'time_domain_unverified: PHOTO0103, PHOTO0105', ['함께 집계할 수 없습니다', '설비를 좁히거나 기간을 줄이세요']],
    ['timeout', 'Upstream mart query failed', ['조회가 제한 시간 안에 끝나지 않았습니다', '기간을 줄이거나 집계 단위를 키워 다시 시도하세요']],
    ['empty', 'same empty message', ['조건에 맞는 결과가 없습니다', '조회는 성공했고 결과가 0건입니다']],
  ] as const)('groups two %s widgets and keeps support information in each named detail', (outcome, message, phrases) => {
    const q = () => query(response(outcome, message));
    render(<Page><Widget q={q()} /><Widget q={q()} name="Widget B" /></Page>);
    const summary = screen.getByRole('group', { name: '위젯 상태 요약' });
    expect(summary).toBeTruthy();
    expect(within(summary).queryByRole('alert')).toBeNull();
    expect(within(summary).queryByRole('status')).toBeNull();
    for (const name of ['Widget A', 'Widget B']) {
      const state = screen.getByRole('group', { name });
      expect(within(state).queryByRole('alert')).toBeNull();
      expect(within(state).queryByRole('status')).toBeNull();
      const body = textWithoutDetail(state);
      for (const phrase of phrases) { expect(body).not.toContain(phrase); expect(summary).toHaveTextContent(phrase); }
      expect(body).toContain(outcome === 'empty' ? '위 안내 참고' : '불러오지 못함');
      expect(body).not.toContain(message);
      const detail = openDetail(state);
      if (outcome === 'error') {
        expect(detail).toHaveTextContent('time_domain_unverified');
        expect(detail).not.toHaveTextContent('MEM-PHOTO');
      } else expect(detail).toHaveTextContent(message);
      expect(state).toHaveTextContent('corr-widget');
      expect(within(state).queryByRole('button', { name: '다시 시도' })).toBeNull();
    }
  });

  it('keeps a confirmed empty explanation in the banner and the server message in the detail', () => {
    const assessments: Assessment[] = [{ kind: 'collection', state: 'confirmed', explainsEmpty: true, detail: 'Confirmed explanation', statusSource: 'worker', observedAt: '2026-10-04' }];
    const message = 'same empty message';
    render(<Page><Widget q={query(response('empty', message, assessments))} /><Widget q={query(response('empty', message, assessments))} name="Widget B" /></Page>);
    const state = screen.getByRole('group', { name: 'Widget A' });
    expect(textWithoutDetail(state)).not.toContain('Confirmed explanation');
    expect(screen.getByRole('group', { name: '위젯 상태 요약' })).toHaveTextContent('Confirmed explanation');
    expect(textWithoutDetail(state)).not.toContain(message);
    expect(openDetail(state)).toHaveTextContent(message);
  });
});

describe('required text keeps the allowed foreground without opacity fade (#301)', () => {
  const hasFade = (el: Element, prefix: 'opacity-' | 'text-text-') => Array.from(el.classList).some(c => c.startsWith(prefix));
  it('renders a standalone neutral StateMessage body and Correlation ID unfaded, inheriting secondary', () => {
    render(<I18nProvider><StateMessage icon={null} title="상태" body="본문 설명" correlationId="corr-standalone" /></I18nProvider>);
    const root = screen.getByRole('status');
    expect(root).toHaveClass('text-text-secondary'); // sunken surface pairing: the required text inherits secondary
    const body = within(root).getByText('본문 설명');
    const correlation = within(root).getByText(/corr-standalone/).closest('span');
    expect(correlation).not.toBeNull();
    for (const el of [body, correlation!]) {
      expect(hasFade(el, 'opacity-')).toBe(false);
      expect(hasFade(el, 'text-text-')).toBe(false); // no per-node override; the root's secondary applies
    }
  });
});

describe('compact outcome strip on fill pages (#680)', () => {
  const CompactPage = ({ children }: { children: ReactNode }) => <I18nProvider><div data-outcome-focus-target role="region" aria-label="Page content" tabIndex={-1}><OutcomeScope><OutcomeBanners compact />{children}</OutcomeScope></div></I18nProvider>;

  it('draws one thin strip per group with the status prefix, the truncated sentence (title) and 자세히 / 다시 시도', () => {
    const a = query(); const b = query();
    const empty = query(response('empty', 'No rows'));
    render(<CompactPage><Widget q={a} /><Widget q={b} name="Widget B" /><Widget q={empty} name="C" /><Widget q={query(response('empty', 'No rows'))} name="D" /></CompactPage>);
    const strips = screen.getAllByRole('group', { name: '위젯 상태 요약' });
    expect(strips).toHaveLength(2);
    expect(strips[0]).toHaveAttribute('data-outcome-banner');
    expect(strips[0]).toHaveAttribute('data-outcome-compact');
    expect(strips[0]).toHaveTextContent('서버 오류 ·');
    expect(strips[0]).not.toHaveTextContent('데이터를 불러오지 못했습니다');
    const sentence = within(itemAt(strips, 0)).getByText('위젯 2개가 같은 이유로 열리지 않았습니다.');
    expect(sentence).toHaveAttribute('title', '위젯 2개가 같은 이유로 열리지 않았습니다.');
    expect(sentence).toHaveClass('truncate');
    expect(strips[0]).toHaveClass('border-text-danger-label');
    expect(strips[1]).toHaveClass('border-border-control');
    expect(strips[1]).toHaveTextContent('0건 ·');
    fireEvent.click(within(itemAt(strips, 0)).getByRole('button', { name: '다시 시도' }));
    expect(a.refetch).toHaveBeenCalledTimes(1); expect(b.refetch).toHaveBeenCalledTimes(1);
  });

  it('opens the full title and sentence from 자세히 (Popover), and keeps the live announcers', () => {
    render(<CompactPage><Widget q={query()} /><Widget q={query()} name="Widget B" /></CompactPage>);
    const strip = screen.getByRole('group', { name: '위젯 상태 요약' });
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(within(strip).getByRole('button', { name: '자세히' }));
    expect(within(screen.getByRole('dialog')).getByText('데이터를 불러오지 못했습니다')).toBeVisible();
    expect(screen.getByRole('dialog')).toHaveTextContent('위젯 2개가 같은 이유로 열리지 않았습니다.');
    expect(document.querySelector('[data-outcome-announcer="assertive"]')).toHaveTextContent('위젯 2개가 같은 이유로 열리지 않았습니다.');
  });

  it('returns focus to the page target when the strip disappears while focus is inside its open details', () => {
    const view = render(<CompactPage><Widget q={query()} /><Widget q={query()} name="Widget B" /></CompactPage>);
    const trigger = screen.getByRole('button', { name: '자세히' });
    fireEvent.click(trigger);
    const popover = screen.getByRole('dialog');
    act(() => { popover.focus(); });
    expect(popover.contains(document.activeElement)).toBe(true);
    const idle: QueryState<unknown> = { status: 'idle', response: null, completedAt: null, missing: [], refetch: vi.fn() };
    view.rerender(<CompactPage><Widget q={idle} /><Widget q={idle} name="Widget B" /></CompactPage>);
    expect(screen.queryByRole('group', { name: '위젯 상태 요약' })).toBeNull();
    expect(screen.getByRole('region', { name: 'Page content' })).toHaveFocus();
  });

  it('names the details popover by its title', () => {
    render(<CompactPage><Widget q={query()} /><Widget q={query()} name="Widget B" /></CompactPage>);
    fireEvent.click(screen.getByRole('button', { name: '자세히' }));
    expect(screen.getByRole('dialog', { name: '데이터를 불러오지 못했습니다' })).toBeVisible();
  });

  it('leaves focus in group A\'s open details when only group B disappears', () => {
    const missing = (message: string) => query(response('error', message));
    const idle: QueryState<unknown> = { status: 'idle', response: null, completedAt: null, missing: [], refetch: vi.fn() };
    const a1 = missing('A'); const a2 = missing('A'); const b1 = missing('B'); const b2 = missing('B');
    const tree = (bGone: boolean) => <CompactPage>
      <Widget q={a1} name="A1" /><Widget q={a2} name="A2" />
      <Widget q={bGone ? idle : b1} name="B1" /><Widget q={bGone ? idle : b2} name="B2" />
    </CompactPage>;
    const view = render(tree(false));
    const strips = screen.getAllByRole('group', { name: '위젯 상태 요약' });
    expect(strips).toHaveLength(2);
    fireEvent.click(within(itemAt(strips, 0)).getByRole('button', { name: '자세히' }));
    const popover = screen.getByRole('dialog');
    act(() => { popover.focus(); });
    view.rerender(tree(true));
    expect(screen.getAllByRole('group', { name: '위젯 상태 요약' })).toHaveLength(1);
    expect(screen.getByRole('dialog')).toBe(popover);
    expect(popover.contains(document.activeElement)).toBe(true);
  });

  it('keeps the full banner without the compact flag (flow pages, DetailDrawer)', () => {
    render(<Page><Widget q={query()} /><Widget q={query()} name="Widget B" /></Page>);
    const banner = screen.getByRole('group', { name: '위젯 상태 요약' });
    expect(banner).not.toHaveAttribute('data-outcome-compact');
    expect(banner).toHaveTextContent('데이터를 불러오지 못했습니다');
    expect(within(banner).queryByRole('button', { name: '자세히' })).toBeNull();
  });
});

describe('say a shared cause once (#1994)', () => {
  it('keeps only the name, notice line and folded per-widget trace in grouped errors', () => {
    const a = query({ ...response(), correlationId: 'trace-a' });
    const b = query({ ...response(), correlationId: 'trace-b' });
    render(<Page><Widget q={a} /><Widget q={b} name="Widget B" /></Page>);
    const banner = screen.getByRole('group', { name: '위젯 상태 요약' });
    expect(banner).toHaveTextContent('서버가 데이터를 보내지 못했습니다.');
    for (const [name, trace] of [['Widget A', 'trace-a'], ['Widget B', 'trace-b']] as const) {
      const state = screen.getByRole('group', { name });
      expect(state).toHaveTextContent('불러오지 못함');
      expect(state).not.toHaveTextContent('서버가 데이터를 보내지 못했습니다.');
      expect(state).not.toHaveTextContent(trace);
      expect(within(state).queryByRole('button', { name: '다시 시도' })).toBeNull();
      expect(openDetail(state)).toHaveTextContent(trace);
    }
  });
  it('groups forbidden widgets, preserves the panel names and offers no retry', () => {
    const view = render(<Page><Widget q={query(response('forbidden'))} name="Job 처리량 추세" /><Widget q={query(response('forbidden'))} name="점유 구성" /></Page>);
    expect(view.container.querySelectorAll('[data-outcome-banner]')).toHaveLength(1);
    for (const name of ['Job 처리량 추세', '점유 구성']) {
      const state = screen.getByRole('group', { name });
      expect(state).toHaveTextContent(name);
      expect(state).toHaveTextContent('위 안내 참고(권한 없음)');
      expect(within(state).queryByRole('status')).toBeNull();
    }
    expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
    expect(view.container.querySelector('[data-outcome-announcer="polite"]')).toHaveTextContent('위젯 2개');
  });
  it('shows timeout advice once in the banner', () => {
    render(<Page><Widget q={query(response('timeout'))} /><Widget q={query(response('timeout'))} name="Widget B" /></Page>);
    expect(screen.getAllByText(/기간을 줄이거나 집계 단위를 키워 다시 시도하세요/)).toHaveLength(1);
    expect(screen.getByRole('group', { name: '위젯 상태 요약' })).toHaveTextContent('기간을 줄이거나 집계 단위를 키워 다시 시도하세요');
  });
  it('keeps the complete body and visible trace for a single failing widget', () => {
    render(<Page><Widget q={query()} /></Page>);
    expect(screen.getByRole('alert')).toHaveTextContent('서버가 데이터를 보내지 못했습니다.');
    expect(screen.getByRole('alert')).toHaveTextContent('corr-widget');
    expect(screen.queryByText('위 안내 참고')).toBeNull();
  });
});


it('keeps different forbidden evidence separate (#1994)', () => {
  render(<Page><Widget q={query(response('forbidden', 'one'))} /><Widget q={query(response('forbidden', 'two'))} name="Widget B" /></Page>);
  expect(screen.queryByRole('group', { name: '위젯 상태 요약' })).toBeNull();
  expect(screen.getAllByRole('status')).toHaveLength(2);
});

it('puts timeout advice in the thin strip details, once (#1994)', () => {
  render(<I18nProvider><OutcomeScope><OutcomeBanners compact /><Widget q={query(response('timeout'))} /><Widget q={query(response('timeout'))} name="Widget B" /></OutcomeScope></I18nProvider>);
  expect(screen.queryByText(/기간을 줄이거나 집계 단위를 키워 다시 시도하세요/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '자세히' }));
  expect(screen.getByRole('dialog')).toHaveTextContent('기간을 줄이거나 집계 단위를 키워 다시 시도하세요');
  expect(screen.getAllByText(/기간을 줄이거나 집계 단위를 키워 다시 시도하세요/)).toHaveLength(1);
});

describe('multi-group banner linkage (#1994 C1)', () => {
  it('connects each grouped widget to its own banner with status notice and member names for error + timeout', () => {
    const e1 = query(response('error', 'err'));
    const e2 = query(response('error', 'err'));
    const t1 = query(response('timeout', 'to'));
    const t2 = query(response('timeout', 'to'));
    function LangToggle() {
      const { setLang } = useI18n();
      return <><button onClick={() => setLang('en')}>English</button><button onClick={() => setLang('ko')}>Korean</button></>;
    }
    const view = render(<Page>
      <LangToggle />
      <Widget q={e1} name="Error A" /><Widget q={e2} name="Error B" />
      <Widget q={t1} name="Timeout C" /><Widget q={t2} name="Timeout D" />
    </Page>);
    const banners = Array.from(view.container.querySelectorAll<HTMLElement>('[data-outcome-banner]'));
    expect(banners).toHaveLength(2);
    const errBanner = itemAt(banners, 0); const toBanner = itemAt(banners, 1);
    expect(errBanner?.id).toBeTruthy();
    expect(toBanner?.id).toBeTruthy();
    expect(errBanner?.id).not.toBe(toBanner?.id);
    expect(errBanner).toHaveTextContent('서버가 데이터를 보내지 못했습니다.');
    expect(errBanner).toHaveTextContent('Error A');
    expect(errBanner).toHaveTextContent('Error B');
    expect(errBanner).not.toHaveTextContent('Timeout C');
    expect(toBanner).toHaveTextContent('기간을 줄이거나 집계 단위를 키워 다시 시도하세요.');
    expect(toBanner).toHaveTextContent('Timeout C');
    expect(toBanner).toHaveTextContent('Timeout D');
    expect(toBanner).not.toHaveTextContent('Error A');

    for (const name of ['Error A', 'Error B']) {
      const state = screen.getByRole('group', { name });
      expect(state).toHaveAttribute('aria-describedby', errBanner?.id);
      expect(state).toHaveTextContent('불러오지 못함(서버 오류)');
    }
    for (const name of ['Timeout C', 'Timeout D']) {
      const state = screen.getByRole('group', { name });
      expect(state).toHaveAttribute('aria-describedby', toBanner?.id);
      expect(state).toHaveTextContent('불러오지 못함(시간 초과)');
    }

    fireEvent.click(within(errBanner).getByRole('button', { name: '다시 시도' }));
    expect(e1.refetch).toHaveBeenCalledTimes(1);
    expect(e2.refetch).toHaveBeenCalledTimes(1);
    expect(t1.refetch).not.toHaveBeenCalled();
    expect(t2.refetch).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'English' }));
    expect(screen.getByRole('group', { name: 'Error A' })).toHaveTextContent('Could not load (server error)');
    expect(screen.getByRole('group', { name: 'Timeout C' })).toHaveTextContent('Could not load (timeout)');
    fireEvent.click(screen.getByRole('button', { name: 'Korean' }));
  });

  it('connects two different forbidden evidence groups to separate banners', () => {
    const view = render(<Page>
      <Widget q={query(response('forbidden', 'one'))} name="Alpha" />
      <Widget q={query(response('forbidden', 'one'))} name="Beta" />
      <Widget q={query(response('forbidden', 'two'))} name="Gamma" />
      <Widget q={query(response('forbidden', 'two'))} name="Delta" />
    </Page>);
    const banners = Array.from(view.container.querySelectorAll<HTMLElement>('[data-outcome-banner]'));
    expect(banners).toHaveLength(2);
    expect(banners[0]?.id).toBeTruthy();
    expect(banners[1]?.id).toBeTruthy();
    expect(banners[0]?.id).not.toBe(banners[1]?.id);
    const alphaBanner = document.getElementById(screen.getByRole('group', { name: 'Alpha' }).getAttribute('aria-describedby')!)!;
    const betaBanner = document.getElementById(screen.getByRole('group', { name: 'Beta' }).getAttribute('aria-describedby')!)!;
    const gammaBanner = document.getElementById(screen.getByRole('group', { name: 'Gamma' }).getAttribute('aria-describedby')!)!;
    const deltaBanner = document.getElementById(screen.getByRole('group', { name: 'Delta' }).getAttribute('aria-describedby')!)!;
    expect(alphaBanner).toBe(betaBanner);
    expect(gammaBanner).toBe(deltaBanner);
    expect(alphaBanner).not.toBe(gammaBanner);
    expect(alphaBanner).toHaveTextContent('Alpha');
    expect(alphaBanner).toHaveTextContent('Beta');
    expect(alphaBanner).not.toHaveTextContent('Gamma');
    expect(gammaBanner).toHaveTextContent('Gamma');
    expect(gammaBanner).toHaveTextContent('Delta');
    expect(gammaBanner).not.toHaveTextContent('Alpha');
    for (const name of ['Alpha', 'Beta', 'Gamma', 'Delta']) {
      expect(screen.getByRole('group', { name })).toHaveTextContent('위 안내 참고(권한 없음)');
    }
  });

  it('links each widget to its thin strip and lists members in the details popover on compact fill pages', () => {
    const view = render(<I18nProvider><div data-outcome-focus-target role="region" aria-label="Page content" tabIndex={-1}><OutcomeScope><OutcomeBanners compact />
      <Widget q={query(response('error', 'err'))} name="Error A" />
      <Widget q={query(response('error', 'err'))} name="Error B" />
      <Widget q={query(response('timeout', 'to'))} name="Timeout C" />
      <Widget q={query(response('timeout', 'to'))} name="Timeout D" />
    </OutcomeScope></div></I18nProvider>);
    const strips = Array.from(view.container.querySelectorAll<HTMLElement>('[data-outcome-banner]'));
    expect(strips).toHaveLength(2);
    expect(strips[0]?.id).toBeTruthy();
    expect(strips[1]?.id).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Error A' })).toHaveAttribute('aria-describedby', strips[0]?.id);
    expect(screen.getByRole('group', { name: 'Error A' })).toHaveTextContent('불러오지 못함(서버 오류)');
    expect(screen.getByRole('group', { name: 'Timeout C' })).toHaveAttribute('aria-describedby', strips[1]?.id);
    expect(screen.getByRole('group', { name: 'Timeout C' })).toHaveTextContent('불러오지 못함(시간 초과)');
    fireEvent.click(within(itemAt(strips, 0)).getByRole('button', { name: '자세히' }));
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent('Error A');
    expect(dialog).toHaveTextContent('Error B');
    expect(dialog).not.toHaveTextContent('Timeout C');
  });
});

describe('a query the Kernel refused before sending (#2440)', () => {
  const blocked = () => response('error', 'customGroup blocked: gone-9 (not-found)');
  it('groups into a neutral notice with the cause, never a server-error banner or a retry', () => {
    render(<Page><Widget q={query(blocked())} /><Widget q={query(blocked())} name="Widget B" /></Page>);
    const banner = screen.getByRole('group', { name: '위젯 상태 요약' });
    expect(banner).not.toHaveTextContent('서버 오류');
    expect(banner).not.toHaveClass('bg-accent-danger-soft');
    expect(banner).toHaveTextContent('고른 커스텀 조회 그룹을 쓸 수 없어 조회하지 않았습니다.');
    expect(within(banner).queryByRole('button', { name: '다시 시도' })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
  });
  it('shows one widget as a notice without a retry, keeping the code in the technical detail', () => {
    const state = render(<Page><Widget q={query(blocked())} /></Page>).container;
    expect(state).not.toHaveTextContent('데이터를 불러오지 못했습니다');
    expect(state).toHaveTextContent('고른 커스텀 조회 그룹을 쓸 수 없어 조회하지 않았습니다.');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
    expect(openDetail(state)).toHaveTextContent('gone-9 (not-found)');
  });
  it('announces a grouped block on the polite channel, and a real error beside it on the assertive one', () => {
    const view = render(<Page><Widget q={query(blocked())} /><Widget q={query(blocked())} name="Widget B" /></Page>);
    const channel = (kind: string) => view.container.querySelector(`[data-outcome-announcer="${kind}"]`);
    expect(channel('polite')).toHaveTextContent('위젯 2개가 같은 이유로 열리지 않았습니다.');
    expect(channel('assertive')).toHaveTextContent('');
    view.rerender(<Page><Widget q={query(blocked())} /><Widget q={query(blocked())} name="Widget B" />
      <Widget q={query(response('error', 'boom'))} name="Widget C" /><Widget q={query(response('error', 'boom'))} name="Widget D" /></Page>);
    expect(channel('polite')).toHaveTextContent('위젯 2개가 같은 이유로 열리지 않았습니다.');
    expect(channel('assertive')).toHaveTextContent('위젯 2개가 같은 이유로 열리지 않았습니다.');
  });
  it('keeps a failed group expansion an error with a retry: loading again can help', () => {
    render(<Page><Widget q={query({ ...response('error', 'customGroup expansion blocked: equipment facts could not load (offline)'), recovery: { retryable: true } })} /></Page>);
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.getByRole('button', { name: '다시 시도' })).toBeTruthy();
  });
});

describe('reply-specific recovery (#2535)', () => {
  it('groups only matching recovery parameters and keeps each widget associated with its strip', () => {
    const reply = response('too_large');
    const first = query({ ...reply, recovery: { maxHours: 24 } });
    const different = query({ ...reply, recovery: { maxHours: 12 } });
    render(<I18nProvider><OutcomeScope><OutcomeBanners compact />
      <Widget q={first} /><Widget q={first} name="Widget B" /><Widget q={different} name="Widget C" />
    </OutcomeScope></I18nProvider>);
    const banner = screen.getByRole('group', { name: '위젯 상태 요약' });
    expect(screen.getByRole('group', { name: 'Widget A' })).toHaveAttribute('aria-describedby', banner.id);
    expect(screen.getByRole('group', { name: 'Widget B' })).toHaveTextContent('위 안내 참고(조회 과대)');
    expect(screen.getByRole('group', { name: 'Widget C' })).not.toHaveAttribute('aria-describedby');
  });

  it.each(['http_404', 'invalid_response'])('omits retry for inline and grouped permanent errors (%s)', message => {
    const q = query({ ...response('error', message), recovery: undefined });
    const view = render(<Page><Widget q={q} /></Page>);
    expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
    view.rerender(<Page><Widget q={q} /><Widget q={q} name="Widget B" /></Page>);
    expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
  });

  it.each([undefined, false, true])('offers one secondary retry only with an explicit transient reply (%s)', retryable => {
    const q = query({ ...response(), recovery: retryable === undefined ? undefined : { retryable } });
    render(<Page><Widget q={q} /><Widget q={q} name="Widget B" /></Page>);
    const buttons = screen.queryAllByRole('button', { name: '다시 시도' });
    expect(buttons).toHaveLength(retryable === true ? 1 : 0);
  });
});

// #2009 MEN-1 / #2044: every chart frame takes the response `Trust` directly and formats it with the shared Trust
// formatter (viewer time zone — vitest pins Asia/Seoul); the old text triple still shows as given; `null` draws no footer.
import type { ReactElement } from 'react';
import { House } from 'lucide-react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupId, spaceId, type Trust } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { AnalysisChart } from '../AnalysisChart';
import { AnalysisChartFrame } from '../AnalysisChartFrame';
import { ChartTrustFooter } from '../analysisChartFrameParts';
import { LaneTimeline } from '../LaneTimeline';
import { OrderedIntervalTrack } from '../OrderedIntervalTrack';
import { chartTrustText, type ChartTrust } from '../../state/trustFormat';
import { DeclaredQueryPanelContext } from '../../workspace/panelContext';

vi.mock('../EChartImpl', () => ({ default: (props: { ariaLabel?: string }) => <div role="img" aria-label={props.ariaLabel} /> }));

const trust: Trust = { updatedAt: '2026-09-26T00:02:00Z', dataThrough: '2026-09-26T08:00:00+09:00', coverage: 0.987, provisional: false, source: 'mart.productivity_hourly' };

const registry = createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('overview'), label: { ko: 'G', en: 'G' }, icon: House, space: spaceId('mars') }],
  menus: [{ id: 'home', group: groupId('overview'), primary: true, label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' }, path: '/', icon: House, permission: 'platform:view', requiresScope: false, context: noContext, pageType: 'analysis', query: { mode: 'live' as const }, features: { export: false, compare: false, annotate: false, savedView: false }, pageKeys: [] }],
});
const session = testSession(['platform:view']);
const mountIn = (element: ReactElement) => {
  window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
  return render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry}>{element}</PlatformProvider></I18nProvider>);
};

const FRAMES: [string, (t: ChartTrust) => ReactElement][] = [
  ['AnalysisChartFrame', t => <AnalysisChartFrame chartId="c" title="Chart" unit="ea" series={[{ id: 's', name: 'S', color: 'chart-series-1', points: [['2026-09-26T00:00:00', 1]] }]} trust={t} />],
  ['AnalysisChart', t => <AnalysisChart chartId="c" title="Chart" unit="ea" spec={{ kind: 'donut', slices: [{ id: 'a', label: 'A', value: 1 }] }} trust={t} />],
  ['LaneTimeline', t => <LaneTimeline ariaLabel="Timeline" lanes={[{ id: 'l', label: 'L', segments: [{ id: 's', start: 0, end: 10 }] }]} trust={t} />],
  ['OrderedIntervalTrack', t => <OrderedIntervalTrack ariaLabel="Track" lanes={[{ laneKey: 'a', label: 'A' }]} states={{ ok: { label: '완료', colorToken: 'chart-series-1' } }} items={[{ id: '1', laneKey: 'a', orderStart: 0, orderEnd: 2, state: 'ok', label: 'x' }]} domain={[0, 10]} trust={t} />],
];

const context = new Proxy({}, { get: (_, key) => (key === 'measureText' ? () => ({ width: 10 }) : () => undefined) });
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('requestAnimationFrame', () => 0);
  vi.stubGlobal('cancelAnimationFrame', () => undefined);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as unknown as CanvasRenderingContext2D);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const footer = () => document.querySelector('footer');

describe.each(FRAMES)('%s trust footer', (_name, frame) => {
  it('moves source, viewer-zone update time and coverage into the trust detail popover (#4036)', () => {
    mountIn(frame(trust));
    const el = footer()!;
    expect(el.textContent).toBe('');
    const button = el.querySelector('button')!;
    expect(button).toHaveAttribute('aria-label', '데이터 신뢰');
    fireEvent.click(button);
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent('mart.productivity_hourly');
    expect(dialog).toHaveTextContent('2026-09-26 09:02');
    expect(dialog).toHaveTextContent('98.7%');
  });
  it('says 미확인 for an unknown coverage and 「—」 for an offset-less update time in details instead of crashing', () => {
    mountIn(frame({ ...trust, updatedAt: '2026-09-26T09:02:00', coverage: null }));
    fireEvent.click(footer()!.querySelector('button')!);
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent('—');
    expect(dialog).toHaveTextContent('미확인');
  });
  it('draws no footer for a null Trust', () => {
    mountIn(frame(null));
    expect(footer()).toBeNull();
  });
  it('moves a text triple as given into the trust detail popover (#4036)', () => {
    mountIn(frame({ source: 'src', updated: 'as given', coverage: 'Complete' }));
    const el = footer()!;
    expect(el.textContent).toBe('');
    const button = el.querySelector('button')!;
    expect(button).toHaveAttribute('aria-label', '데이터 신뢰');
    fireEvent.click(button);
    const dialog = screen.getByRole('dialog');
    expect(dialog).not.toHaveTextContent('Trust 없음');
    expect(dialog).toHaveTextContent('src');
    expect(dialog).toHaveTextContent('as given');
    expect(dialog).toHaveTextContent('Complete');
  });
  it('omits its indicator when the declared panel shows the same Trust', () => {
    const shown = chartTrustText(trust, 'ko')!;
    mountIn(<DeclaredQueryPanelContext.Provider value={{ trust: shown, lang: 'ko' }}>{frame(trust)}</DeclaredQueryPanelContext.Provider>);
    expect(footer()).toBeNull();
  });
  it('keeps its indicator when the declared panel shows a different Trust', () => {
    mountIn(<DeclaredQueryPanelContext.Provider value={{ trust: { source: 'other', updated: 'x', coverage: 'y' }, lang: 'ko' }}>{frame(trust)}</DeclaredQueryPanelContext.Provider>);
    fireEvent.click(footer()!.querySelector('button')!);
    expect(screen.getByRole('dialog')).toHaveTextContent('mart.productivity_hourly');
  });
});

describe('ChartTrustFooter declared panel (#3094, #4036)', () => {
  const shown = chartTrustText(trust, 'ko')!;
  it('keeps the metric version when the matching indicator is omitted', () => {
    mountIn(<DeclaredQueryPanelContext.Provider value={{ trust: shown, lang: 'ko' }}>
      <ChartTrustFooter trust={trust} metricVersion="v3" />
    </DeclaredQueryPanelContext.Provider>);
    expect(footer()).toHaveTextContent('v3');
    expect(footer()!.querySelector('button')).toBeNull();
  });
  it('keeps the chart indicator while the panel has no result yet', () => {
    mountIn(<DeclaredQueryPanelContext.Provider value={{ trust: null, lang: 'ko' }}>
      <ChartTrustFooter trust={trust} />
    </DeclaredQueryPanelContext.Provider>);
    fireEvent.click(footer()!.querySelector('button')!);
    expect(screen.getByRole('dialog')).toHaveTextContent('mart.productivity_hourly');
  });

  it('moves source, updated time and coverage into trust detail including for a formatted text triple (#4036)', () => {
    const view = mountIn(<ChartTrustFooter trust={{ source: 'src', updated: 'as given', coverage: 'Complete' }} />);
    const el = view.container.querySelector('footer')!;
    expect(el.textContent).toBe('');
    const button = el.querySelector('button')!;
    expect(button).toHaveAttribute('aria-label', '데이터 신뢰');
    fireEvent.click(button);
    const dialog = screen.getByRole('dialog');
    expect(dialog).not.toHaveTextContent('Trust 없음');
    expect(dialog).toHaveTextContent('src');
    expect(dialog).toHaveTextContent('as given');
    expect(dialog).toHaveTextContent('Complete');
  });

  it('shows confirmed problem label and provisional/mixed badges in chart footer when assessments are supplied (#4036)', () => {
    mountIn(<ChartTrustFooter
      trust={{ ...trust, provisional: true, sourceLogicVersions: ['v1', 'v2'] }}
      assessments={[{ kind: 'collection', state: 'confirmed', statusSource: 'svc', observedAt: '2026-09-26T00:02:00Z' }]}
    />);
    const button = screen.getByRole('button', { name: '데이터 신뢰 · 데이터 수집 누락 · 잠정 · 로직 버전 혼재' });
    expect(button).toHaveTextContent('데이터 수집 누락');
    expect(button).toHaveTextContent('잠정');
    expect(button).toHaveTextContent('로직 버전 혼재');
  });

  it('shows confirmed problem label without claiming no-Trust for a formatted text triple with assessments (R5, #4036)', () => {
    mountIn(<ChartTrustFooter
      trust={{ source: 'src', updated: 'as given', coverage: 'Complete' }}
      assessments={[{ kind: 'collection', state: 'confirmed', reason: 'check_failed' }]}
    />);
    const button = screen.getByRole('button', { name: '데이터 신뢰 · 데이터 수집 누락' });
    expect(button).toHaveTextContent('데이터 수집 누락');
    expect(button.getAttribute('title')).not.toContain('Trust 없음');
    fireEvent.click(button);
    const dialog = screen.getByRole('dialog');
    expect(dialog).not.toHaveTextContent('Trust 없음');
    expect(dialog).toHaveTextContent('src');
  });
});

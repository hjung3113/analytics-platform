import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, expectTypeOf, it } from 'vitest';
import type { Trust } from '@ap/contracts';
import { I18nProvider, useI18n } from '@ap/kernel';
import { useEffect, type JSX } from 'react';
import { DataTrustIndicator, DataTrustIndicatorContent } from '../DataTrustIndicator';

afterEach(cleanup);

const trust: Trust = { updatedAt: '2026-10-16T09:00:00+09:00', dataThrough: '2026-10-16T08:00:00+09:00', coverage: 0.98, source: 'fixture', provisional: false };

describe('DataTrustIndicator wrap (table status line, ADR-0037, #4036)', () => {
  it('keeps the non-wrapping default rendering (page header)', () => {
    render(<I18nProvider><DataTrustIndicator trust={trust} assessments={[]} /></I18nProvider>);
    expect(screen.getByRole('button', { name: '데이터 신뢰 · 문제 없음' }).className).not.toContain('max-w-full');
  });

  it('lets warning label and badges wrap inside the button when asked', () => {
    render(<I18nProvider><DataTrustIndicator
      trust={{ ...trust, provisional: true, sourceLogicVersions: ['v1', 'v2'] }}
      assessments={[{ kind: 'coverage', state: 'confirmed', statusSource: 'fixture', observedAt: '2026-10-16T09:00:00+09:00' }]}
      wrap
    /></I18nProvider>);
    const button = screen.getByRole('button', { name: '데이터 신뢰 · 일부 데이터 빠짐 · 잠정 · 로직 버전 혼재' });
    expect(button).toHaveClass('max-w-full', 'flex-wrap', 'text-left');
    expect(screen.getByText('잠정')).toHaveClass('whitespace-nowrap');
    expect(screen.getByText('로직 버전 혼재')).toHaveClass('whitespace-nowrap');
  });
});

describe('source logic versions', () => {
  function English() {
    const { setLang } = useI18n();
    useEffect(() => setLang('en'), [setLang]);
    return null;
  }

  it.each([
    ['ko', '데이터 신뢰 · 문제 없음 · 잠정 · 로직 버전 혼재', '잠정', '로직 버전 혼재', '원천 로직 버전', '지표 버전'],
    ['en', 'Data trust · No issue · Provisional · Logic versions mixed', 'Provisional', 'Logic versions mixed', 'Source logic versions', 'Metric version'],
  ])('%s: displays mixed versions in server order after the provisional badge and metric row', (lang, name, provisional, mixed, source, metric) => {
    render(<I18nProvider>{lang === 'en' && <English />}<DataTrustIndicator trust={{ ...trust, provisional: true, metricVersion: '3', sourceLogicVersions: ['v1.3', 'v1.2'] }} assessments={[]} /></I18nProvider>);
    const button = screen.getByRole('button', { name });
    const badge = screen.getByText(mixed);
    expect(badge.previousElementSibling).toHaveTextContent(provisional);
    expect(badge).toHaveClass('bg-accent-warn-soft');
    expect(button.querySelector('svg.lucide-database')).not.toBeNull();
    fireEvent.click(button);
    const row = screen.getByText(source);
    expect(row.nextElementSibling).toHaveTextContent('v1.3, v1.2');
    expect(row.previousElementSibling?.previousElementSibling).toHaveTextContent(metric);
  });

  it.each([
    [['v1.2'], true], [undefined, false], [[], false],
  ])('shows a detail row only for nonempty versions %s', (versions, hasRow) => {
    render(<I18nProvider><DataTrustIndicator trust={{ ...trust, sourceLogicVersions: versions }} assessments={[]} /></I18nProvider>);
    expect(screen.queryByText('로직 버전 혼재')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '데이터 신뢰 · 문제 없음' }));
    expect(!!screen.queryByText('원천 로직 버전')).toBe(hasRow);
    if (hasRow) expect(screen.getByText('원천 로직 버전').nextElementSibling).toHaveTextContent('v1.2');
  });

  it.each([false, true])('provisional and mixed badges always stay visible regardless of hideProvisional=%s (#4036)', hideProvisional => {
    render(<I18nProvider><DataTrustIndicator trust={{ ...trust, provisional: true, sourceLogicVersions: ['v1', 'v2'] }} assessments={[]} compact hideProvisional={hideProvisional} /></I18nProvider>);
    const button = screen.getByRole('button', { name: /로직 버전 혼재/ });
    expect(button).toHaveAttribute('title', expect.stringContaining(' · 로직 버전 혼재'));
    expect(screen.getByText('로직 버전 혼재')).toBeTruthy();
    expect(screen.getByText('잠정')).toBeTruthy();
  });

  it.each([
    ['ko', '데이터 신뢰 · 문제 없음', '로직 버전 혼재'],
    ['en', 'Data trust · No issue', 'Logic versions mixed'],
  ])('%s: the mixed name carries the status and mixed text; a non-mixed one stays the status', (lang, base, mixed) => {
    const withLang = (versions: string[]) => <I18nProvider>{lang === 'en' && <English />}<DataTrustIndicator trust={{ ...trust, sourceLogicVersions: versions }} assessments={[]} /></I18nProvider>;
    const view = render(withLang(['v1', 'v2']));
    expect(screen.getByRole('button', { name: `${base} · ${mixed}` })).toBeTruthy();
    view.rerender(withLang(['v1']));
    expect(screen.getByRole('button')).toHaveAttribute('aria-label', base);
  });

  it('keeps the non-mixed icon-only button and descriptive name', () => {
    render(<I18nProvider><DataTrustIndicator trust={trust} assessments={[]} compact /></I18nProvider>);
    const button = screen.getByRole('button', { name: '데이터 신뢰 · 문제 없음' });
    expect(button.querySelector('svg.lucide-database')).not.toBeNull();
    expect(button.title).not.toContain('로직 버전 혼재');
  });

  it('keeps mixed badges in the wrapping button flow', () => {
    render(<I18nProvider><DataTrustIndicator trust={{ ...trust, provisional: true, sourceLogicVersions: ['v1', 'v2'] }} assessments={[]} wrap /></I18nProvider>);
    const button = screen.getByRole('button', { name: '데이터 신뢰 · 문제 없음 · 잠정 · 로직 버전 혼재' });
    expect(button).toHaveClass('flex-wrap', 'max-w-full');
    expect(screen.getByText('로직 버전 혼재').parentElement).toBe(button);
  });
});

describe('deprecated summary/probe props (#4036)', () => {
  it('renders the same icon and visible badges when deprecated summary is passed', () => {
    const clear = [{ kind: 'coverage', state: 'clear', statusSource: 'fixture', observedAt: '2026-10-16T09:00:00' }] as never;
    render(<I18nProvider><DataTrustIndicator trust={{ ...trust, sourceLogicVersions: ['v1', 'v2'] }} assessments={clear} summary /></I18nProvider>);
    const button = screen.getByRole('button', { name: '데이터 신뢰 · 문제 없음 · 로직 버전 혼재' });
    expect(button.querySelector('svg.lucide-database')).not.toBeNull();
    expect(screen.getByText('로직 버전 혼재')).toBeTruthy();
  });

  it('renders nothing when deprecated probe is passed', () => {
    const ref = (node: HTMLElement | null) => { void node; };
    const { container } = render(<I18nProvider><DataTrustIndicator trust={{ ...trust, provisional: true }} assessments={[]} summary probe={ref} /></I18nProvider>);
    expect(container.querySelector('button')).toBeNull();
    expect(container.textContent).toBe('');
  });
});

describe('DataTrustIndicator showWithoutTrust (#1769)', () => {
  const unknown = [{ kind: 'coverage', state: 'unknown', reason: 'check_failed' }] as const;
  it('renders nothing for a null trust by default', () => {
    const { container } = render(<I18nProvider><DataTrustIndicator trust={null} assessments={[...unknown]} /></I18nProvider>);
    expect(container.textContent).toBe('');
  });
  it('shows assessments only, without update time, coverage or final status', () => {
    render(<I18nProvider><DataTrustIndicator trust={null} assessments={[...unknown]} showWithoutTrust /></I18nProvider>);
    const button = screen.getByRole('button', { name: '데이터 신뢰 · 일부 항목 미확인 · 응답에 Trust 없음' });
    expect(button.textContent).toBe('');
    expect(button.getAttribute('title')).toContain('응답에 Trust 없음');
    fireEvent.click(button);
    expect(screen.getByText(/갱신 시각·커버리지·확정 여부를 알 수 없습니다/)).toBeTruthy();
    expect(screen.queryByText('확정')).toBeNull();
    expect(screen.getByText('미확인')).toBeTruthy();
  });
  it('keeps the null-Trust claims out of wrap and compact forms', () => {
    for (const form of [{ summary: true, wrap: true }, { compact: true }] as const) {
      const { container, unmount } = render(<I18nProvider><DataTrustIndicator trust={null} assessments={[...unknown]} showWithoutTrust {...form} /></I18nProvider>);
      const button = screen.getByRole('button', { name: /데이터 신뢰/ });
      expect(button.getAttribute('title')).toContain('응답에 Trust 없음');
      expect(button.getAttribute('title')).not.toMatch(/커버리지|갱신/);
      expect(container.textContent).not.toMatch(/잠정|확정|로직 버전 혼재/);
      unmount();
    }
  });
  it('still renders nothing when there are no assessment items', () => {
    const { container } = render(<I18nProvider><DataTrustIndicator trust={null} assessments={[]} showWithoutTrust /></I18nProvider>);
    expect(container.textContent).toBe('');
  });
});

describe('DataTrustIndicator shared Trust formatter (#2009, #2044)', () => {
  it('words an unknown coverage 미확인 in the popover', () => {
    render(<I18nProvider><DataTrustIndicator trust={{ ...trust, coverage: null }} assessments={[]} /></I18nProvider>);
    fireEvent.click(screen.getByRole('button', { name: '데이터 신뢰 · 문제 없음' }));
    const coverage = screen.getAllByText('커버리지').find(n => n.tagName === 'DT')!;
    expect(coverage.nextElementSibling).toHaveTextContent('미확인');
  });
  it('shows Trust instants in the viewer zone (a Z instant read in Seoul), not the digits of the string', () => {
    render(<I18nProvider><DataTrustIndicator trust={{ ...trust, updatedAt: '2026-10-28T00:00:00Z', dataThrough: '2026-10-27T23:00:00Z' }} assessments={[{ kind: 'coverage', state: 'clear', statusSource: 'svc', observedAt: '2026-10-27T23:30:00Z' }]} /></I18nProvider>);
    fireEvent.click(screen.getByRole('button', { name: '데이터 신뢰 · 문제 없음' }));
    expect(screen.getAllByText('갱신').find(n => n.tagName === 'DT')!.nextElementSibling).toHaveTextContent('2026-10-28 09:00');
    expect(screen.getByText('데이터 기준').nextElementSibling).toHaveTextContent('2026-10-28 08:00');
    expect(screen.getByText('svc · 10-28 08:30')).toBeTruthy();
  });
  it('shows 「—」 for an offset-less update time instead of crashing the screen', () => {
    render(<I18nProvider><DataTrustIndicator trust={{ ...trust, updatedAt: '2026-10-16T09:00:00' }} assessments={[]} /></I18nProvider>);
    fireEvent.click(screen.getByRole('button', { name: '데이터 신뢰 · 문제 없음' }));
    expect(screen.getAllByText('갱신').find(n => n.tagName === 'DT')!.nextElementSibling).toHaveTextContent('—');
  });
});

describe('DataTrustIndicator retained footer without Trust (C7, C8)', () => {
  function English() {
    const { setLang } = useI18n();
    useEffect(() => setLang('en'), [setLang]);
    return null;
  }

  it('keeps the public DataTrustIndicator return type as JSX.Element | null', () => {
    expectTypeOf<ReturnType<typeof DataTrustIndicator>>().toEqualTypeOf<JSX.Element | null>();
  });

  it.each([
    ['ko', 'none', '데이터 신뢰 · 응답에 Trust 없음', '응답에 Trust 없음', '문제 없음', { source: '—' }, '응답에 Trust 없음 · 갱신 시각·커버리지·확정 여부를 알 수 없습니다.'],
    ['en', 'none', 'Data trust · No Trust in the response', 'No Trust in the response', 'No issue', { source: '—' }, 'No Trust in the response · update time, coverage and final status are unknown.'],
    ['ko', 'updated+coverage', '데이터 신뢰 · 응답에 Trust 없음', '응답에 Trust 없음', '문제 없음', { source: 'panel-source', updated: 'panel-updated', coverage: 'panel-coverage' }, '응답에 Trust 없음 · 확정 여부를 알 수 없습니다.'],
    ['en', 'updated+coverage', 'Data trust · No Trust in the response', 'No Trust in the response', 'No issue', { source: 'panel-source', updated: 'panel-updated', coverage: 'panel-coverage' }, 'No Trust in the response · final status is unknown.'],
    ['ko', 'updated-only', '데이터 신뢰 · 응답에 Trust 없음', '응답에 Trust 없음', '문제 없음', { source: 'panel-source', updated: 'panel-updated' }, '응답에 Trust 없음 · 커버리지·확정 여부를 알 수 없습니다.'],
    ['en', 'updated-only', 'Data trust · No Trust in the response', 'No Trust in the response', 'No issue', { source: 'panel-source', updated: 'panel-updated' }, 'No Trust in the response · coverage and final status are unknown.'],
    ['ko', 'coverage-only', '데이터 신뢰 · 응답에 Trust 없음', '응답에 Trust 없음', '문제 없음', { source: 'panel-source', coverage: 'panel-coverage' }, '응답에 Trust 없음 · 갱신 시각·확정 여부를 알 수 없습니다.'],
    ['en', 'coverage-only', 'Data trust · No Trust in the response', 'No Trust in the response', 'No issue', { source: 'panel-source', coverage: 'panel-coverage' }, 'No Trust in the response · update time and final status are unknown.'],
  ] as const)('%s (%s): reports no-Trust status and only missing metadata', (lang, _label, triggerName, noTrust, noIssues, retainedFooter, expectedNotice) => {
    render(<I18nProvider>{lang === 'en' && <English />}<DataTrustIndicatorContent footerDetails={retainedFooter} trust={null} assessments={[]} /></I18nProvider>);
    const button = screen.getByRole('button', { name: triggerName });
    expect(button.querySelector('svg.lucide-database')).not.toBeNull();
    expect(button).toHaveAttribute('title', triggerName);
    expect(button.getAttribute('title')).toContain(noTrust);
    expect(button.getAttribute('title')).not.toContain(noIssues);
    fireEvent.click(button);
    const dialog = screen.getByRole('dialog');
    expect(dialog.querySelector('p.text-text-secondary')).toHaveTextContent(expectedNotice);
    expect(dialog).toHaveTextContent(retainedFooter.source);
    if ('updated' in retainedFooter) expect(dialog).toHaveTextContent(retainedFooter.updated);
    if ('coverage' in retainedFooter) expect(dialog).toHaveTextContent(retainedFooter.coverage);
  });

  it('keeps public DataTrustIndicator returning null when trust is null and assessments are empty', () => {
    const { container } = render(<I18nProvider><DataTrustIndicator trust={null} assessments={[]} /></I18nProvider>);
    expect(container.textContent).toBe('');
  });
});

describe('DataTrustIndicator icon/warning presentation (#4036)', () => {
  function English() {
    const { setLang } = useI18n();
    useEffect(() => setLang('en'), [setLang]);
    return null;
  }

  it.each([
    ['ko', 'clear', [], '데이터 신뢰 · 문제 없음'],
    ['en', 'clear', [], 'Data trust · No issue'],
    ['ko', 'unknown', [{ kind: 'collection', state: 'unknown', reason: 'source_unavailable' }], '데이터 신뢰 · 일부 항목 미확인'],
    ['en', 'unknown', [{ kind: 'collection', state: 'unknown', reason: 'source_unavailable' }], 'Data trust · Some checks unconfirmed'],
  ] as const)('%s %s renders grey database icon only with descriptive accessible name and opens details', (lang, _state, assessments, expectedName) => {
    render(<I18nProvider>{lang === 'en' && <English />}<DataTrustIndicator trust={trust} assessments={[...assessments]} /></I18nProvider>);
    const button = screen.getByRole('button', { name: expectedName });
    expect(button.textContent).toBe('');
    expect(button.querySelector('svg.lucide-database')).not.toBeNull();
    expect(button.querySelector('svg.lucide-info')).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
    fireEvent.click(button);
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent('fixture');
    expect(dialog).toHaveTextContent('98.0%');
    expect(dialog).toHaveTextContent('2026-10-16 09:00');
  });

  it.each([
    ['ko', 'coverage', '일부 데이터 빠짐', '데이터 신뢰 · 일부 데이터 빠짐'],
    ['en', 'coverage', 'Some data missing', 'Data trust · Some data missing'],
    ['ko', 'collection', '데이터 수집 누락', '데이터 신뢰 · 데이터 수집 누락'],
    ['en', 'collection', 'Collection gap', 'Data trust · Collection gap'],
    ['ko', 'time_domain', '조회 기간 일부 빠짐', '데이터 신뢰 · 조회 기간 일부 빠짐'],
    ['en', 'time_domain', 'Part of period missing', 'Data trust · Part of period missing'],
    ['ko', 'processing_delay', '데이터 처리 지연', '데이터 신뢰 · 데이터 처리 지연'],
    ['en', 'processing_delay', 'Processing delayed', 'Data trust · Processing delayed'],
    ['ko', 'respondent_history', '응답 이력 문제', '데이터 신뢰 · 응답 이력 문제'],
    ['en', 'respondent_history', 'Response history issue', 'Data trust · Response history issue'],
  ] as const)('%s confirmed %s shows orange warning icon and short label', (lang, kind, label, expectedName) => {
    render(<I18nProvider>{lang === 'en' && <English />}<DataTrustIndicator trust={trust} assessments={[{ kind, state: 'confirmed', statusSource: 'svc', observedAt: '2026-10-16T09:00:00+09:00' }]} /></I18nProvider>);
    const button = screen.getByRole('button', { name: expectedName });
    expect(button.querySelector('svg.lucide-triangle-alert')).not.toBeNull();
    expect(button).toHaveTextContent(label);
  });

  it.each([
    ['ko', ['processing_delay', 'collection', 'coverage'], '일부 데이터 빠짐 외 2건'],
    ['en', ['processing_delay', 'collection', 'coverage'], 'Some data missing and 2 more'],
    ['ko', ['processing_delay', 'time_domain', 'collection'], '데이터 수집 누락 외 2건'],
    ['ko', ['processing_delay', 'time_domain'], '조회 기간 일부 빠짐 외 1건'],
    ['ko', ['respondent_history', 'processing_delay'], '데이터 처리 지연 외 1건'],
  ] as const)('%s picks highest-priority confirmed problem (%s -> %s) and shows the rest in details', (lang, kinds, expectedLabel) => {
    const assessments = kinds.map(kind => ({ kind, state: 'confirmed' as const, statusSource: 'svc', observedAt: '2026-10-16T09:00:00+09:00' }));
    render(<I18nProvider>{lang === 'en' && <English />}<DataTrustIndicator trust={trust} assessments={assessments} /></I18nProvider>);
    const button = screen.getByRole('button', { name: new RegExp(expectedLabel) });
    expect(button).toHaveTextContent(expectedLabel);
    fireEvent.click(button);
    const dialog = screen.getByRole('dialog');
    expect(dialog.querySelectorAll('li')).toHaveLength(kinds.length);
  });

  it('announces a confirmed problem once when it appears and does not repeat on rerenders', async () => {
    const clear: import('@ap/contracts').Assessment[] = [{ kind: 'coverage', state: 'clear', statusSource: 'svc', observedAt: '2026-10-16T09:00:00+09:00' }];
    const problem: import('@ap/contracts').Assessment[] = [{ kind: 'coverage', state: 'confirmed', statusSource: 'svc', observedAt: '2026-10-16T09:00:00+09:00' }];
    const view = render(<I18nProvider><DataTrustIndicator trust={trust} assessments={clear} /></I18nProvider>);
    const live = view.container.querySelector('[aria-live="polite"]')!;
    expect(live).toBeEmptyDOMElement();

    view.rerender(<I18nProvider><DataTrustIndicator trust={trust} assessments={problem} /></I18nProvider>);
    expect(view.container.querySelector('[aria-live="polite"]')).toBe(live);
    expect(live).toHaveAttribute('aria-live', 'polite');
    expect(live).toHaveTextContent('데이터 신뢰 · 일부 데이터 빠짐');

    let mutations = 0;
    const observer = new MutationObserver(() => { mutations += 1; });
    observer.observe(live, { childList: true, characterData: true, subtree: true });

    // Rerender with refreshed timestamp and open popover: same confirmed problem must not re-announce.
    view.rerender(<I18nProvider><DataTrustIndicator trust={{ ...trust, updatedAt: '2026-10-16T09:05:00+09:00' }} assessments={[{ ...problem[0]! }]} /></I18nProvider>);
    fireEvent.click(screen.getByRole('button', { name: /일부 데이터 빠짐/ }));
    await Promise.resolve();
    expect(mutations).toBe(0);

    // A new confirmed problem announces once more.
    view.rerender(<I18nProvider><DataTrustIndicator trust={trust} assessments={[...problem, { kind: 'collection', state: 'confirmed', statusSource: 'svc', observedAt: '2026-10-16T09:00:00+09:00' }]} /></I18nProvider>);
    expect(live).toHaveTextContent('데이터 신뢰 · 일부 데이터 빠짐 외 1건');
    observer.disconnect();
  });

  it('never hides provisional or mixed badges even when compact, hideProvisional, or summary are set', () => {
    render(<I18nProvider><DataTrustIndicator trust={{ ...trust, provisional: true, sourceLogicVersions: ['v1', 'v2'] }} assessments={[]} compact hideProvisional summary /></I18nProvider>);
    const button = screen.getByRole('button', { name: '데이터 신뢰 · 문제 없음 · 잠정 · 로직 버전 혼재' });
    expect(button).toHaveTextContent('잠정');
    expect(button).toHaveTextContent('로직 버전 혼재');
  });

  it('opens trust details by keyboard and returns focus on Escape', async () => {
    const user = userEvent.setup();
    render(<I18nProvider><DataTrustIndicator trust={trust} assessments={[]} /></I18nProvider>);
    const button = screen.getByRole('button', { name: '데이터 신뢰 · 문제 없음' });
    await user.tab();
    expect(button).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('dialog')).toHaveTextContent('fixture');
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(button).toHaveFocus();
  });
});

it('announces one confirmed problem once however many indicators show it (#4036)', () => {
  const assessments = [{ kind: 'collection', state: 'confirmed', statusSource: 'fixture', observedAt: '2026-10-16T09:00:00+09:00' }] as const;
  const indicator = <DataTrustIndicator trust={trust} assessments={[...assessments]} />;
  const view = render(<I18nProvider>{indicator}{indicator}{indicator}</I18nProvider>);
  const spoken = [...view.container.querySelectorAll('[aria-live="polite"]')].map(region => region.textContent).filter(Boolean);
  expect(spoken).toEqual(['데이터 신뢰 · 데이터 수집 누락']);
});

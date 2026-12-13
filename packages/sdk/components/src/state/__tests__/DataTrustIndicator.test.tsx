import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, expectTypeOf, it } from 'vitest';
import type { Trust } from '@ap/contracts';
import { I18nProvider, useI18n } from '@ap/kernel';
import { useEffect, type JSX } from 'react';
import { DataTrustIndicator, DataTrustIndicatorContent } from '../DataTrustIndicator';

afterEach(cleanup);

const trust: Trust = { updatedAt: '2026-10-16T09:00:00+09:00', dataThrough: '2026-10-16T08:00:00+09:00', coverage: 0.98, source: 'fixture', provisional: false };
const details = () => screen.getByRole('button', { name: '데이터 신뢰' }).querySelector('[data-trust-summary-details]')!;

describe('DataTrustIndicator wrap (table status line, ADR-0037)', () => {
  it('keeps the non-wrapping default rendering (page header)', () => {
    render(<I18nProvider><DataTrustIndicator trust={trust} assessments={[]} /></I18nProvider>);
    expect(details().className).not.toContain('flex-wrap');
    expect(screen.getByRole('button', { name: '데이터 신뢰' }).className).not.toContain('max-w-full');
  });

  it('lets headline · coverage · updated wrap inside the button when asked', () => {
    render(<I18nProvider><DataTrustIndicator trust={trust} assessments={[]} wrap /></I18nProvider>);
    expect(details().className).toContain('flex-wrap');
    expect(screen.getByRole('button', { name: '데이터 신뢰' }).className).toContain('max-w-full');
  });

  it('keeps each fragment on one line and the text left-aligned when wrapping (#1942)', () => {
    render(<I18nProvider><DataTrustIndicator trust={trust} assessments={[]} wrap /></I18nProvider>);
    const fragments = [...details().querySelectorAll('.tabular')];
    expect(fragments).toHaveLength(3);
    for (const f of fragments) expect(f).toHaveClass('whitespace-nowrap');
    expect(screen.getByRole('button', { name: '데이터 신뢰' })).toHaveClass('text-left');
    expect(details()).toHaveClass('justify-start', 'text-left');
  });

  // jsdom has no layout, so the DOM structure is what pins "a break never leaves the dot or the icon alone".
  it('groups the dot with the headline and the info icon with the last fragment in nowrap units when wrapping (#1942)', () => {
    render(<I18nProvider><DataTrustIndicator trust={trust} assessments={[]} wrap /></I18nProvider>);
    const [headline, , updated] = [...details().querySelectorAll('.tabular')];
    const first = headline!.parentElement!, last = updated!.parentElement!;
    expect(first).toHaveClass('whitespace-nowrap');
    expect(first.querySelector('.rounded-pill')).not.toBeNull();
    expect(last).toHaveClass('whitespace-nowrap');
    expect(last.querySelector('svg')).not.toBeNull();
    expect(first).not.toBe(last);
  });

  it('groups the info icon with the no-Trust text when wrapping (#1942)', () => {
    render(<I18nProvider><DataTrustIndicator trust={null} assessments={[{ kind: 'collection', state: 'unknown', statusSource: 'fixture', observedAt: '2026-10-16T09:00:00', reason: 'check_failed' }]} showWithoutTrust wrap /></I18nProvider>);
    const text = [...details().querySelectorAll('.tabular')].at(-1)!;
    expect(text.parentElement).toHaveClass('whitespace-nowrap');
    expect(text.parentElement!.querySelector('svg')).not.toBeNull();
  });
});

describe('source logic versions', () => {
  function English() {
    const { setLang } = useI18n();
    useEffect(() => setLang('en'), [setLang]);
    return null;
  }

  it.each([
    ['ko', '데이터 신뢰 · 로직 버전 혼재', '잠정', '로직 버전 혼재', '원천 로직 버전', '지표 버전'],
    ['en', 'Data trust · Logic versions mixed', 'Provisional', 'Logic versions mixed', 'Source logic versions', 'Metric version'],
  ])('%s: displays mixed versions in server order after the provisional badge and metric row', (lang, name, provisional, mixed, source, metric) => {
    render(<I18nProvider>{lang === 'en' && <English />}<DataTrustIndicator trust={{ ...trust, provisional: true, metricVersion: '3', sourceLogicVersions: ['v1.3', 'v1.2'] }} assessments={[]} /></I18nProvider>);
    const button = screen.getByRole('button', { name });
    const badge = screen.getByText(mixed);
    expect(badge.previousElementSibling).toHaveTextContent(provisional);
    expect(badge).toHaveClass('bg-accent-warn-soft');
    expect(button.firstElementChild).toHaveClass('bg-accent-success');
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
    fireEvent.click(screen.getByRole('button', { name: '데이터 신뢰' }));
    expect(!!screen.queryByText('원천 로직 버전')).toBe(hasRow);
    if (hasRow) expect(screen.getByText('원천 로직 버전').nextElementSibling).toHaveTextContent('v1.2');
  });

  it.each([false, true])('compact mixed signal survives hideProvisional=%s', hideProvisional => {
    render(<I18nProvider><DataTrustIndicator trust={{ ...trust, provisional: true, sourceLogicVersions: ['v1', 'v2'] }} assessments={[]} compact hideProvisional={hideProvisional} /></I18nProvider>);
    const button = screen.getByRole('button', { name: /로직 버전 혼재/ });
    expect(button).toHaveAttribute('title', expect.stringContaining(' · 로직 버전 혼재'));
    expect(button.firstElementChild).toHaveClass('bg-accent-warn');
    expect(!!screen.queryByText('로직 버전 혼재')).toBe(!hideProvisional);
    expect(!!screen.queryByText('잠정')).toBe(!hideProvisional);
  });

  it.each([
    ['ko', '데이터 신뢰', '로직 버전 혼재'],
    ['en', 'Data trust', 'Logic versions mixed'],
  ])('%s: the expanded mixed name carries the label and the mixed text; a non-mixed one stays the label', (lang, label, mixed) => {
    const withLang = (versions: string[]) => <I18nProvider>{lang === 'en' && <English />}<DataTrustIndicator trust={{ ...trust, sourceLogicVersions: versions }} assessments={[]} /></I18nProvider>;
    const view = render(withLang(['v1', 'v2']));
    expect(screen.getByRole('button', { name: `${label} · ${mixed}` })).toBeTruthy();
    expect(screen.getByRole('button', { name: new RegExp(label) })).toBeTruthy();
    view.rerender(withLang(['v1']));
    expect(screen.getByRole('button')).toHaveAttribute('aria-label', label);
  });

  it('keeps the non-mixed compact name and tone', () => {
    render(<I18nProvider><DataTrustIndicator trust={trust} assessments={[]} compact /></I18nProvider>);
    const button = screen.getByRole('button', { name: '데이터 신뢰' });
    expect(button.firstElementChild).toHaveClass('bg-accent-success');
    expect(button.title).not.toContain('로직 버전 혼재');
  });

  it('keeps mixed badges in the wrapping button flow', () => {
    render(<I18nProvider><DataTrustIndicator trust={{ ...trust, provisional: true, sourceLogicVersions: ['v1', 'v2'] }} assessments={[]} wrap /></I18nProvider>);
    const button = screen.getByRole('button', { name: '데이터 신뢰 · 로직 버전 혼재' });
    expect(button).toHaveClass('flex-wrap', 'max-w-full');
    expect(screen.getByText('로직 버전 혼재').parentElement).toBe(button);
  });
});

describe('summary mode keeps the mixed-version signal (§18, #1166)', () => {
  function English() {
    const { setLang } = useI18n();
    useEffect(() => setLang('en'), [setLang]);
    return null;
  }
  it.each([
    ['ko', '데이터 신뢰', '이슈 없음', '로직 버전 혼재'],
    ['en', 'Data trust', 'No issues', 'Logic versions mixed'],
  ])('%s: clear assessments + mixed versions → warning dot, name and title carry the mixed text', (lang, label, short, mixed) => {
    const clear = [{ kind: 'coverage', state: 'clear', statusSource: 'fixture', observedAt: '2026-10-16T09:00:00' }] as never;
    render(<I18nProvider>{lang === 'en' && <English />}<DataTrustIndicator trust={{ ...trust, sourceLogicVersions: ['v1', 'v2'] }} assessments={clear} summary /></I18nProvider>);
    const button = screen.getByRole('button', { name: new RegExp(mixed) });
    expect(button.getAttribute('aria-label')).toContain(label);
    expect(button.getAttribute('aria-label')).not.toBe(`${label} · ${short} · ${lang === 'ko' ? '자세히' : 'Details'}`);
    expect(button).toHaveAttribute('title', expect.stringContaining(mixed));
    expect(button.firstElementChild).toHaveClass('bg-accent-warn');
    expect(button.querySelector('[data-trust-short]')).toHaveTextContent(short);
  });
  it('without mixed versions the summary keeps the success dot and the plain name', () => {
    render(<I18nProvider><DataTrustIndicator trust={trust} assessments={[]} summary /></I18nProvider>);
    const button = screen.getByRole('button', { name: '데이터 신뢰 · 이슈 없음 · 자세히' });
    expect(button.firstElementChild).toHaveClass('bg-accent-success');
  });
});

describe('probe', () => {
  it('is hidden, unfocusable, not announced, and ignores summary', () => {
    const ref = (node: HTMLElement | null) => { void node; };
    const { container } = render(<I18nProvider><DataTrustIndicator trust={{ ...trust, provisional: true }} assessments={[]} summary probe={ref} /></I18nProvider>);
    expect(container.querySelector('button')).toBeNull();
    expect(container.firstElementChild).toHaveAttribute('aria-hidden', 'true');
    const probeEl = container.querySelector('[data-trust-probe]')!;
    expect(probeEl.textContent).toBe(''); // no text nodes: nothing else on the page matches it twice
    expect([...probeEl.querySelectorAll('[data-text]')].map(n => n.getAttribute('data-text')).join('|')).toBe('확인된 이슈 없음|·|커버리지 98.0%|·|갱신 10-16 09:00|잠정');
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
    const text = details().textContent ?? '';
    expect(text).toContain('응답에 Trust 없음');
    expect(text).toContain('데이터 커버리지 미확인');
    expect(text).not.toMatch(/·\s*커버리지|갱신/);
    fireEvent.click(screen.getByRole('button', { name: '데이터 신뢰' }));
    expect(screen.getByText(/갱신 시각·커버리지·확정 여부를 알 수 없습니다/)).toBeTruthy();
    expect(screen.queryByText('확정')).toBeNull();
    expect(screen.getByText('미확인')).toBeTruthy();
  });
  it('keeps the null-Trust claims out of summary wrap, compact and probe forms', () => {
    for (const form of [{ summary: true, wrap: true }, { compact: true }] as const) {
      const { container, unmount } = render(<I18nProvider><DataTrustIndicator trust={null} assessments={[...unknown]} showWithoutTrust {...form} /></I18nProvider>);
      const button = screen.getByRole('button', { name: /데이터 신뢰/ });
      expect(button.getAttribute('title')).toContain('응답에 Trust 없음');
      expect(button.getAttribute('title')).toContain('데이터 커버리지 미확인');
      expect(button.getAttribute('title')).not.toMatch(/·\s*커버리지|갱신/);
      expect(container.textContent).not.toMatch(/잠정|확정|로직 버전 혼재/);
      unmount();
    }
    let node: HTMLElement | null = null;
    const { container } = render(<I18nProvider><DataTrustIndicator trust={null} assessments={[...unknown]} showWithoutTrust probe={n => { node = n ?? node; }} /></I18nProvider>);
    expect(node).not.toBeNull();
    expect(container.querySelector('[aria-hidden]')).not.toBeNull();
    const words = [...container.querySelectorAll('[data-text]')].map(e => e.getAttribute('data-text')).join(' ');
    expect(words).toContain('응답에 Trust 없음');
    expect(words).toContain('데이터 커버리지 미확인');
    expect(words).not.toMatch(/·\s*커버리지|갱신/);
  });
  it('still renders nothing when there are no assessment items', () => {
    const { container } = render(<I18nProvider><DataTrustIndicator trust={null} assessments={[]} showWithoutTrust /></I18nProvider>);
    expect(container.textContent).toBe('');
  });
});

describe('DataTrustIndicator shared Trust formatter (#2009, #2044)', () => {
  it('words an unknown coverage 미확인 in the line and the popover, the same as the chart footer', () => {
    render(<I18nProvider><DataTrustIndicator trust={{ ...trust, coverage: null }} assessments={[]} /></I18nProvider>);
    expect(details()).toHaveTextContent('커버리지 미확인');
    expect(details().textContent).not.toContain('커버리지 —');
    fireEvent.click(screen.getByRole('button', { name: '데이터 신뢰' }));
    const coverage = screen.getAllByText('커버리지').find(n => n.tagName === 'DT')!;
    expect(coverage.nextElementSibling).toHaveTextContent('미확인');
  });
  it('shows Trust instants in the viewer zone (a Z instant read in Seoul), not the digits of the string', () => {
    render(<I18nProvider><DataTrustIndicator trust={{ ...trust, updatedAt: '2026-10-28T00:00:00Z', dataThrough: '2026-10-27T23:00:00Z' }} assessments={[{ kind: 'coverage', state: 'clear', statusSource: 'svc', observedAt: '2026-10-27T23:30:00Z' }]} /></I18nProvider>);
    expect(details()).toHaveTextContent('갱신 10-28 09:00');
    fireEvent.click(screen.getByRole('button', { name: '데이터 신뢰' }));
    expect(screen.getAllByText('갱신').find(n => n.tagName === 'DT')!.nextElementSibling).toHaveTextContent('2026-10-28 09:00');
    expect(screen.getByText('데이터 기준').nextElementSibling).toHaveTextContent('2026-10-28 08:00');
    expect(screen.getByText('svc · 10-28 08:30')).toBeTruthy();
  });
  it('shows 「—」 for an offset-less update time instead of crashing the screen', () => {
    render(<I18nProvider><DataTrustIndicator trust={{ ...trust, updatedAt: '2026-10-16T09:00:00' }} assessments={[]} /></I18nProvider>);
    expect(details()).toHaveTextContent('갱신 —');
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
    ['ko', 'none', '데이터 신뢰', '응답에 Trust 없음', '확인된 이슈 없음', { source: '—' }, '응답에 Trust 없음 · 갱신 시각·커버리지·확정 여부를 알 수 없습니다.'],
    ['en', 'none', 'Data trust', 'No Trust in the response', 'No confirmed issues', { source: '—' }, 'No Trust in the response · update time, coverage and final status are unknown.'],
    ['ko', 'updated+coverage', '데이터 신뢰', '응답에 Trust 없음', '확인된 이슈 없음', { source: 'panel-source', updated: 'panel-updated', coverage: 'panel-coverage' }, '응답에 Trust 없음 · 확정 여부를 알 수 없습니다.'],
    ['en', 'updated+coverage', 'Data trust', 'No Trust in the response', 'No confirmed issues', { source: 'panel-source', updated: 'panel-updated', coverage: 'panel-coverage' }, 'No Trust in the response · final status is unknown.'],
    ['ko', 'updated-only', '데이터 신뢰', '응답에 Trust 없음', '확인된 이슈 없음', { source: 'panel-source', updated: 'panel-updated' }, '응답에 Trust 없음 · 커버리지·확정 여부를 알 수 없습니다.'],
    ['en', 'updated-only', 'Data trust', 'No Trust in the response', 'No confirmed issues', { source: 'panel-source', updated: 'panel-updated' }, 'No Trust in the response · coverage and final status are unknown.'],
    ['ko', 'coverage-only', '데이터 신뢰', '응답에 Trust 없음', '확인된 이슈 없음', { source: 'panel-source', coverage: 'panel-coverage' }, '응답에 Trust 없음 · 갱신 시각·확정 여부를 알 수 없습니다.'],
    ['en', 'coverage-only', 'Data trust', 'No Trust in the response', 'No confirmed issues', { source: 'panel-source', coverage: 'panel-coverage' }, 'No Trust in the response · update time and final status are unknown.'],
  ] as const)('%s (%s): reports neutral no-Trust status and only missing metadata', (lang, _label, triggerName, noTrust, noIssues, retainedFooter, expectedNotice) => {
    render(<I18nProvider>{lang === 'en' && <English />}<DataTrustIndicatorContent compact hideProvisional retainedFooter={retainedFooter} trust={null} assessments={[]} /></I18nProvider>);
    const button = screen.getByRole('button', { name: triggerName });
    expect(button.firstElementChild).toHaveClass('bg-accent-neutral');
    expect(button.firstElementChild).not.toHaveClass('bg-accent-success');
    expect(button).toHaveAttribute('title', noTrust);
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

it.each([false, true])('names the unconfirmed collection check (summary %s)', summary => {
  render(<I18nProvider><DataTrustIndicator trust={trust} assessments={[
    { kind: 'collection', state: 'unknown', reason: 'check_failed' },
    { kind: 'coverage', state: 'clear', statusSource: 'fixture', observedAt: '2026-10-16T09:00:00Z' },
  ]} summary={summary} /></I18nProvider>);
  const button = screen.getByRole('button', { name: /데이터 신뢰/ });
  expect(button).toHaveAttribute('title', expect.stringContaining('데이터 수집 미확인'));
  expect(button).toHaveTextContent('데이터 수집 미확인');
  if (summary) expect(button).toHaveAccessibleName(/데이터 수집 미확인/);
});

it.each([
  ['ko', '데이터 신뢰 · 데이터 수집, 처리 지연, 커버리지 미확인 · 자세히', '데이터 수집, 처리 지연, 커버리지 미확인'],
  ['en', 'Data trust · Unconfirmed data checks · Collection, Processing delay, Coverage · Details', 'Unconfirmed data checks · Collection, Processing delay, Coverage'],
] as const)('lets three unconfirmed checks wrap in the compact summary in %s', (lang, name, checks) => {
  function Locale() {
    const { setLang } = useI18n();
    useEffect(() => setLang(lang), [setLang]);
    return <DataTrustIndicator trust={trust} assessments={[
      { kind: 'collection', state: 'unknown', reason: 'check_failed' },
      { kind: 'processing_delay', state: 'unknown', reason: 'check_failed' },
      { kind: 'coverage', state: 'unknown', reason: 'check_failed' },
    ]} wrap summary />;
  }
  render(<I18nProvider><Locale /></I18nProvider>);
  const button = screen.getByRole('button', { name });
  const status = button.querySelector('[data-trust-short] .tabular')!;
  expect(status.textContent).toBe(`${checks}·`);
  expect(button).toHaveClass('max-w-full');
  expect(status.parentElement).toHaveClass('min-w-0');
  expect(status).toHaveClass('min-w-0', 'whitespace-normal');
});

describe('unconfirmed collection in the narrow summary', () => {
  const cases = [
    ['ko', '데이터 수집 미확인', '자세히'],
    ['en', 'Unconfirmed data checks · Collection', 'Details'],
  ] as const;

  function renderSummary(lang: 'ko' | 'en', status: string, detailsLabel: string) {
    function Locale() {
      const { setLang } = useI18n();
      useEffect(() => setLang(lang), [setLang]);
      return <DataTrustIndicator trust={trust} assessments={[
        { kind: 'collection', state: 'unknown', reason: 'check_failed' },
      ]} wrap summary />;
    }
    render(<I18nProvider><Locale /></I18nProvider>);
    const button = screen.getByRole('button', { name: new RegExp(`${status} · ${detailsLabel}`) });
    const summary = button.querySelector<HTMLElement>('[data-trust-short]')!;
    return { button, summary, statusText: summary.querySelector('.tabular')! };
  }

  it.each(cases)('%s: wraps at word boundaries with a fallback for overlong words', (lang, status, detailsLabel) => {
    const { button, statusText } = renderSummary(lang, status, detailsLabel);
    expect(button).toHaveClass('max-w-full');
    expect(statusText).toHaveClass('min-w-0', 'whitespace-normal', 'break-keep', 'wrap-break-word');
  });

  it.each(cases)('%s: aligns the dot with the first status line', (lang, status, detailsLabel) => {
    const { statusText } = renderSummary(lang, status, detailsLabel);
    const statusGroup = statusText.parentElement!;
    expect(statusGroup).toHaveClass('items-start', 'min-w-0', 'max-w-full');
    const dot = statusGroup.querySelector('.rounded-pill');
    expect(dot?.parentElement).toHaveClass('h-lh', 'items-center');
  });

  it.each(cases)('%s: keeps the separator with the last status word and lets Details and its icon wrap together', (lang, status, detailsLabel) => {
    const { summary, statusText } = renderSummary(lang, status, detailsLabel);
    const detailsGroup = within(summary).getByText(detailsLabel).parentElement!;
    const separator = within(summary).getByText('·');
    expect(summary).toHaveClass('flex-wrap');
    expect(statusText).toContainElement(separator);
    expect(separator).toHaveAttribute('aria-hidden', 'true');
    expect(separator.parentElement).toHaveClass('inline-flex', 'gap-2');
    expect(separator.parentElement?.textContent).toBe(`${status.split(' ').at(-1)}·`);
    expect(statusText.textContent).toBe(`${status}·`);
    expect(detailsGroup).toHaveClass('whitespace-nowrap');
    expect(detailsGroup.previousElementSibling).toBe(statusText.parentElement);
    expect(detailsGroup.textContent).toBe(detailsLabel);
    expect(detailsGroup.querySelector('svg')).not.toBeNull();
  });
});

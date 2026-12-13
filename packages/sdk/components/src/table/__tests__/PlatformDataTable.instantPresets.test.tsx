import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { useEffect } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { House } from 'lucide-react';
import { calendarPeriod, groupId, spaceId, type ColumnFilter } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider, useI18n, type Lang } from '@ap/kernel';
import { noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { PlatformDataTable, type PlatformColumn, type TableUrlState } from '../PlatformDataTable';
import { describeFilter } from '../columnFilters';

type Row = { id: string };

const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'm' })],
  groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [{ id: 'm', group: groupId('overview'), primary: true, label: { ko: '메뉴', en: 'Menu' }, description: { ko: '', en: '' }, path: '/', icon: House, permission: 'platform:view', requiresScope: false, context: noContext, pageType: 'management', features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [] }],
});
const session = testSession(['platform:view'], { user: { id: 'user-a' } });
const adapter = testAdapter({ session: () => session });
const axes = [{ id: 'maker', label: { ko: 'Maker', en: 'Maker' }, membershipHistory: false }];

const fieldValue = (el: HTMLElement) => (el as HTMLInputElement).value.replace(/\.000$/, '');

beforeAll(() => {
  HTMLElement.prototype.scrollIntoView = vi.fn();
  HTMLElement.prototype.hasPointerCapture = () => false;
  HTMLElement.prototype.releasePointerCapture = () => {};
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});

function SetLang({ lang }: { lang: Lang }) {
  const { setLang } = useI18n();
  useEffect(() => { setLang(lang); }, [lang, setLang]);
  return null;
}

function Owner({ cols, initial = [], onChange, lang = 'ko' }: {
  cols: PlatformColumn<Row>[];
  initial?: ColumnFilter[];
  onChange: (next: ColumnFilter[]) => void;
  lang?: Lang;
}) {
  const urlState: TableUrlState = {
    sorting: [],
    page: 0,
    filters: initial,
    onChange: patch => { if (patch.filters !== undefined) onChange(patch.filters); },
  };
  return <I18nProvider>
    <SetLang lang={lang} />
    <PlatformProvider equipmentAxes={axes} adapter={adapter} registry={registry}>
      <PlatformDataTable<Row>
        title="테스트"
        ariaLabel="테스트 표"
        columns={cols}
        getRowId={r => r.id}
        preferenceKey="test:instant-presets"
        height={200}
        urlState={urlState}
        loadPage={async () => ({ outcome: 'ok', data: { rows: [{ id: '1' }], total: 1 }, assessments: [], trust: null, correlationId: 'c1' })}
      />
    </PlatformProvider>
  </I18nProvider>;
}

afterEach(() => { cleanup(); localStorage.clear(); });

describe('calendarPeriod lastWeek and lastMonth presets', () => {
  it.each([
    ['Sunday anchor', '2026-12-13T15:30:00', 'lastWeek', { from: '2026-11-30T00:00:00', to: '2026-12-07T00:00:00' }],
    ['Monday anchor', '2026-12-07T00:00:00', 'lastWeek', { from: '2026-11-30T00:00:00', to: '2026-12-07T00:00:00' }],
    ['Wednesday anchor', '2026-12-09T12:00:00', 'lastWeek', { from: '2026-11-30T00:00:00', to: '2026-12-07T00:00:00' }],
    ['year boundary lastMonth', '2026-01-15T08:00:00', 'lastMonth', { from: '2025-12-01T00:00:00', to: '2026-01-01T00:00:00' }],
    ['leap February lastMonth', '2024-03-10T08:00:00', 'lastMonth', { from: '2024-02-01T00:00:00', to: '2024-03-01T00:00:00' }],
    ['at the lower calendar boundary', '0100-01-01T00:00:00', 'lastWeek', null],
    ['December anchor lastMonth', '2026-12-13T22:00:00', 'lastMonth', { from: '2026-11-01T00:00:00', to: '2026-12-01T00:00:00' }],
  ] as const)('computes %s (%s)', (_label, anchor, preset, expected) => {
    expect(calendarPeriod(anchor, preset)).toEqual(expected);
  });
});

describe('instant filter editor period presets', () => {
  // 2026-12-13T16:00:00Z is 2026-12-14 01:00:00 in Asia/Seoul (Monday) and 2026-12-13 11:00:00 in America/New_York (Sunday).
  const FIXED_NOW = Date.parse('2026-12-13T16:00:00.000Z');

  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(FIXED_NOW); });
  afterEach(() => { vi.useRealTimers(); });

  it('fills start and end in the viewer time zone, marks the chosen preset pressed, and applies the exact zoned instants', async () => {
    const onChange = vi.fn();
    const cols: PlatformColumn<Row>[] = [{
      id: 'at',
      header: '시각',
      filter: { kind: 'instant', ops: ['between'] },
      filterEntry: {
        timeZone: 'Asia/Seoul',
        precision: 'second',
        presets: ['today', 'last7Days', 'lastWeek', 'lastMonth'],
      },
      value: () => '-',
    }];
    render(<Owner cols={cols} onChange={onChange} />);
    await waitFor(() => expect(screen.getByRole('button', { name: '시각 필터' })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: '시각 필터' }));

    const todayBtn = await screen.findByRole('button', { name: '오늘' });
    const last7Btn = screen.getByRole('button', { name: '최근 7일' });
    const lastWeekBtn = screen.getByRole('button', { name: '지난주' });
    const lastMonthBtn = screen.getByRole('button', { name: '지난달' });

    // In Asia/Seoul, FIXED_NOW is Monday 2026-12-14 01:00:00, so last week (Mon–Sun) is 2026-12-07..2026-12-14.
    // HTML datetime-local inputs normalize trailing `:00` seconds to `YYYY-MM-DDTHH:mm`.
    fireEvent.click(lastWeekBtn);
    expect(lastWeekBtn.getAttribute('aria-pressed')).toBe('true');
    expect(todayBtn.getAttribute('aria-pressed')).toBe('false');
    expect(fieldValue(screen.getByLabelText('시작 (이상)'))).toBe('2026-12-07T00:00');
    expect(fieldValue(screen.getByLabelText('끝 (미만)'))).toBe('2026-12-14T00:00');

    fireEvent.click(lastMonthBtn);
    expect(lastMonthBtn.getAttribute('aria-pressed')).toBe('true');
    expect(lastWeekBtn.getAttribute('aria-pressed')).toBe('false');
    expect(fieldValue(screen.getByLabelText('시작 (이상)'))).toBe('2026-11-01T00:00');
    expect(fieldValue(screen.getByLabelText('끝 (미만)'))).toBe('2026-12-01T00:00');

    fireEvent.click(last7Btn);
    expect(last7Btn.getAttribute('aria-pressed')).toBe('true');
    expect(fieldValue(screen.getByLabelText('시작 (이상)'))).toBe('2026-12-08T00:00');
    expect(fieldValue(screen.getByLabelText('끝 (미만)'))).toBe('2026-12-15T00:00');

    fireEvent.click(todayBtn);
    expect(todayBtn.getAttribute('aria-pressed')).toBe('true');
    expect(fieldValue(screen.getByLabelText('시작 (이상)'))).toBe('2026-12-14T00:00');
    expect(fieldValue(screen.getByLabelText('끝 (미만)'))).toBe('2026-12-15T00:00');

    fireEvent.click(screen.getByRole('button', { name: '적용' }));
    expect(onChange).toHaveBeenLastCalledWith([
      { id: 'at', op: 'between', value: { from: '2026-12-13T15:00:00.000Z', to: '2026-12-14T15:00:00.000Z' } },
    ]);
  });

  it('uses the viewer time zone (America/New_York is still Sunday 2026-12-13 at FIXED_NOW) and renders English labels', async () => {
    const onChange = vi.fn();
    const cols: PlatformColumn<Row>[] = [{
      id: 'at',
      header: 'At',
      filter: { kind: 'instant', ops: ['between'] },
      filterEntry: {
        timeZone: 'America/New_York',
        precision: 'second',
        presets: ['today', 'last7Days', 'lastWeek', 'lastMonth'],
      },
      value: () => '-',
    }];
    render(<Owner cols={cols} onChange={onChange} lang="en" />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'At filter' })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'At filter' }));

    const lastWeekBtn = await screen.findByRole('button', { name: 'Last week' });
    fireEvent.click(lastWeekBtn);
    expect(lastWeekBtn.getAttribute('aria-pressed')).toBe('true');
    // In America/New_York, FIXED_NOW is Sunday 2026-12-13 11:00:00, so last week (Mon–Sun) is 2026-11-30..2026-12-07.
    expect(fieldValue(screen.getByLabelText('From'))).toBe('2026-11-30T00:00');
    expect(fieldValue(screen.getByLabelText('To (exclusive)'))).toBe('2026-12-07T00:00');
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(onChange).toHaveBeenLastCalledWith([
      { id: 'at', op: 'between', value: { from: '2026-11-30T05:00:00.000Z', to: '2026-12-07T05:00:00.000Z' } },
    ]);
  });

  it('shows the matching preset as pressed when reopening an already-applied filter', async () => {
    const cols: PlatformColumn<Row>[] = [{
      id: 'at',
      header: '시각',
      filter: { kind: 'instant', ops: ['between'] },
      filterEntry: {
        timeZone: 'Asia/Seoul',
        precision: 'second',
        presets: ['today', 'last7Days', 'lastWeek', 'lastMonth'],
      },
      value: () => '-',
    }];
    const initial: ColumnFilter[] = [
      { id: 'at', op: 'between', value: { from: '2026-12-06T15:00:00.000Z', to: '2026-12-13T15:00:00.000Z' } },
    ];
    render(<Owner cols={cols} initial={initial} onChange={vi.fn()} />);
    await waitFor(() => expect(screen.getByRole('button', { name: '시각 필터' })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: '시각 필터' }));
    const lastWeekBtn = await screen.findByRole('button', { name: '지난주' });
    expect(lastWeekBtn.getAttribute('aria-pressed')).toBe('true');
  });

  it('does not show a preset as pressed when the applied bound differs below what the field shows', async () => {
    const cols: PlatformColumn<Row>[] = [{
      id: 'at',
      header: '시각',
      filter: { kind: 'instant', ops: ['between'] },
      filterEntry: { timeZone: 'Asia/Seoul', precision: 'second', presets: ['lastWeek'] },
      value: () => '-',
    }];
    // The field reads 2026-12-07 00:00:00, but applying it keeps the half second.
    const initial: ColumnFilter[] = [
      { id: 'at', op: 'between', value: { from: '2026-12-06T15:00:00.500Z', to: '2026-12-13T15:00:00.000Z' } },
    ];
    render(<Owner cols={cols} initial={initial} onChange={vi.fn()} />);
    await waitFor(() => expect(screen.getByRole('button', { name: '시각 필터' })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: '시각 필터' }));
    const lastWeek = await screen.findByRole('button', { name: '지난주' });
    expect(lastWeek.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(lastWeek);
    expect(lastWeek.getAttribute('aria-pressed')).toBe('true');
  });

  it('omits preset shortcuts when filterEntry.presets is not configured', async () => {
    const cols: PlatformColumn<Row>[] = [{
      id: 'at',
      header: '시각',
      filter: { kind: 'instant', ops: ['between'] },
      filterEntry: { timeZone: 'Asia/Seoul', precision: 'second' },
      value: () => '-',
    }];
    render(<Owner cols={cols} onChange={vi.fn()} />);
    await waitFor(() => expect(screen.getByRole('button', { name: '시각 필터' })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: '시각 필터' }));
    await screen.findByLabelText('시작 (이상)');
    expect(screen.queryByRole('button', { name: '오늘' })).toBeNull();
    expect(screen.queryByRole('button', { name: '지난주' })).toBeNull();
  });
});

describe('whole-day instant range wording', () => {
  const spec = { kind: 'instant', ops: ['between'] } as const;
  const entry = { timeZone: 'Asia/Seoul' };
  const text = (from: string, to: string) => describeFilter({ id: 'at', op: 'between', value: { from, to } }, spec, 'ko', entry);

  it('shows dates only, end inclusive, when both ends are midnight in the field zone', () => {
    expect(text('2026-12-13T00:00:00+09:00', '2026-12-14T00:00:00+09:00')).toBe('2026-12-13 ~ 2026-12-13');
    expect(text('2026-12-07T00:00:00+09:00', '2026-12-13T15:00:00.000Z')).toBe('2026-12-07 ~ 2026-12-13');
  });

  it('keeps the times when either end is not midnight', () => {
    expect(text('2026-12-13T00:00:00+09:00', '2026-12-13T16:00:00+09:00')).toContain('4:00');
    expect(text('2026-12-13T00:00:30+09:00', '2026-12-14T00:00:00+09:00')).toContain('12:00');
  });

  it('keeps the times when an end is the second midnight of a repeated hour', () => {
    // Havana repeats 00:00–01:00 on 2026-11-01: the range ending at the second midnight still includes that day.
    const havana = (from: string, to: string) => describeFilter({ id: 'at', op: 'between', value: { from, to } }, spec, 'ko', { timeZone: 'America/Havana' });
    expect(havana('2026-10-31T04:00:00.000Z', '2026-11-01T05:00:00.000Z')).not.toBe('2026-10-31 ~ 2026-10-31');
    expect(havana('2026-10-31T04:00:00.000Z', '2026-11-01T05:00:00.000Z')).toContain('12:00');
    expect(havana('2026-10-31T04:00:00.000Z', '2026-11-01T04:00:00.000Z')).toBe('2026-10-31 ~ 2026-10-31');
  });
});

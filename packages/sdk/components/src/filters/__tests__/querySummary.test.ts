import { describe, expect, it } from 'vitest';
import { noContext } from '@ap/kernel/testing';
import { formatQuerySummary, presetOutsideAxes, querySummaryItems } from '../querySummary';
import { formatPeriod, type GlobalContext } from '@ap/contracts';

const global: GlobalContext = { scopeId: 'S', from: null, to: null, roomNames: ['PHOTO'], lineNames: ['L1', 'L2'], prcGroups: null, condition: { vendor: ['V1'] }, membershipBasis: 'asOf', selection: [], lotIds: ['LOT'], ppid: 'PP', recipeIds: ['R'], metricId: 'M', metricVersion: '3' };
describe('query summary values', () => {
  it('includes injected axes, all carried keys, capability status and menu page labels', () => {
    const text = formatQuerySummary(global, { lang: 'ko', context: { ...noContext, roomNames: 'apply', condition: 'apply' }, axes: [{ id: 'vendor', label: { ko: '공급사', en: 'Vendor' }, membershipHistory: true }], pageSummary: [{ key: 'grain', label: '집계', value: '일' }] });
    for (const value of ['공정 PHOTO', 'Line L1, L2', '공급사 V1', '그 시점 소속', '명시적 빈 선택', 'LOT', 'PP', 'Recipe R', 'M @ 3', '집계 일', '이 화면에서 미사용']) expect(text).toContain(value);
  });
  it('distinguishes unrestricted, explicit empty and fixed equipment IDs', () => {
    const summary = (selection: string[] | null) => formatQuerySummary({ ...global, selection }, { lang: 'ko' });
    expect(summary(null)).toContain('전체');
    expect(summary(null)).not.toContain('전체 후보');
    expect(summary([])).toContain('명시적 빈 선택');
    expect(summary(['EQX'])).toContain('EQX');
  });
});

describe('custom group in the summary (#2390)', () => {
  it('labels the customGroup axis and never counts it outside a preset', () => {
    const g = { ...global, condition: { customGroup: ['g1'], vendor: ['V1'] } };
    expect(querySummaryItems(g, { lang: 'ko' }).find(item => item.key === 'condition:customGroup')?.label).toBe('커스텀 조회 그룹');
    expect(presetOutsideAxes(g, { key: 'set', id: 'eq', presets: [{ id: 'eq', label: { ko: '설비 기준', en: 'Equipment' }, axes: [] }] })).toEqual(['vendor']);
  });
});

describe('query summary period (#913)', () => {
  it.each([
    ['ko', '2026-09-25T09:00:00', '2026-09-26T09:00:00', '2026-09-25 09:00 ~ 2026-09-26 09:00 (24시간)'],
    ['en', '2026-09-19T09:00:00', '2026-09-26T09:00:00', '2026-09-19 09:00 ~ 2026-09-26 09:00 (168h)'],
    ['ko', '2026-09-19T09:00:00', '2026-09-26T09:00:00', '2026-09-19 09:00 ~ 2026-09-26 09:00 (168시간)'],
  ] as const)('prints the same readable range as the Context bar (%s)', (lang, from, to, text) => {
    const time = querySummaryItems({ ...global, from, to }, { lang }).find(item => item.key === 'time');
    expect(time?.value).toBe(text);
    expect(time?.value).toBe(formatPeriod(from, to, lang));
    expect(formatQuerySummary({ ...global, from, to }, { lang })).not.toContain('[20');
  });
  it.each([
    ['2026-09-19T00:00:00', '2026-09-26T00:00:00', '2026-09-19 → 2026-09-25 (7일)'],
    ['2026-09-25T00:00:00', '2026-09-26T00:00:00', '2026-09-25 → 2026-09-25 (1일)'],
    ['2026-01-30T00:00:00', '2026-02-02T00:00:00', '2026-01-30 → 2026-02-01 (3일)'],
    ['2026-12-31T00:00:00', '2027-01-01T00:00:00', '2026-12-31 → 2026-12-31 (1일)'],
    [null, '2026-10-01T00:00:00', '— → 2026-09-30'],
    ['2026-09-25T09:00:00', '2026-09-26T00:00:00', '2026-09-25 09:00 ~ 2026-09-26 00:00 (15시간)'],
    ['2026-09-25T00:00:00', '2026-09-25T00:00:00', '2026-09-25 → 2026-09-25'],
    ['2026-09-26T00:00:00', '2026-09-25T00:00:00', '2026-09-26 → 2026-09-25'],
  ] as const)('formats %s through %s as %s', (from, to, text) => {
    expect(formatPeriod(from, to, 'ko')).toBe(text);
  });
  it.each([
    ['2025-09-25T09:00:00', '2025-09-26T09:00:00', '2025-09-25 09:00 ~ 2025-09-26 09:00 (24시간)'],
    ['2026-09-25T09:00:00', '2026-09-26T09:00:00', '2026-09-25 09:00 ~ 2026-09-26 09:00 (24시간)'],
    ['2025-12-26T00:00:00', '2026-01-02T00:00:00', '2025-12-26 → 2026-01-01 (7일)'],
    ['2026-12-26T00:00:00', '2027-01-02T00:00:00', '2026-12-26 → 2027-01-01 (7일)'],
    ['2025-12-31T00:00:00', '2026-01-01T00:00:00', '2025-12-31 → 2025-12-31 (1일)'],
    ['2026-12-31T00:00:00', '2027-01-01T00:00:00', '2026-12-31 → 2026-12-31 (1일)'],
  ] as const)('keeps %s through %s apart from the same month and day in another year', (from, to, text) => {
    expect(formatPeriod(from, to, 'ko')).toBe(text);
  });
  it('keeps an open end visible', () => {
    expect(querySummaryItems({ ...global, from: '2026-09-25T09:00:00' }, { lang: 'ko' }).find(item => item.key === 'time')?.value).toBe('2026-09-25 09:00 → —');
    expect(formatPeriod(null, '2026-12-31T09:00:00', 'ko')).toBe('— → 2026-12-31 09:00');
  });
  it('rounds no date up, even where the old rule crossed the last wire year', () => {
    expect(formatPeriod('9999-12-31T01:00:00', '9999-12-31T09:00:00', 'ko')).toBe('9999-12-31 01:00~09:00 (8시간)');
  });
  it.each([
    ['ko', '2026-09-25T09:00:00', '2026-09-26T09:00:00', '09-25 09:00 ~ 09-26 09:00'],
    ['en', '2026-09-25T09:00:00', '2026-09-26T09:00:00', '09-25 09:00 ~ 09-26 09:00'],
    ['ko', '2026-09-19T00:00:00', '2026-09-26T00:00:00', '09-19 → 09-25'],
  ] as const)('sets shortValue from formatPeriod(short: true) when both raw ends are in currentYear (%s %s)', (lang, from, to, shortText) => {
    const time = querySummaryItems({ ...global, from, to }, { lang, currentYear: '2026' }).find(item => item.key === 'time');
    expect(time?.shortValue).toBe(shortText);
    expect(time?.shortValue).toBe(formatPeriod(from, to, lang, { short: true }));
    expect(formatQuerySummary({ ...global, from, to }, { lang, currentYear: '2026' })).toContain(formatPeriod(from, to, lang));
  });
  it.each([
    ['another year', '2025-09-25T09:00:00', '2025-09-26T09:00:00', '2026'],
    ['ends in two years', '2026-12-26T00:00:00', '2027-01-02T00:00:00', '2026'],
    ['raw midnight end in next year', '2026-12-31T00:00:00', '2027-01-01T00:00:00', '2026'],
    ['no reference year', '2026-09-25T09:00:00', '2026-09-26T09:00:00', undefined],
    ['open end (to null)', '2026-09-25T09:00:00', null, '2026'],
    ['open end (from null)', null, '2026-09-26T09:00:00', '2026'],
  ] as const)('omits shortValue for %s', (_case, from, to, currentYear) => {
    const time = querySummaryItems({ ...global, from, to }, { lang: 'ko', currentYear }).find(item => item.key === 'time');
    expect(time?.shortValue).toBeUndefined();
  });
});

describe('query summary with a Condition preset (ADR-0083)', () => {
  const presets = [{ id: 'eqp', label: { ko: '설비 기준', en: 'By equipment' }, axes: ['maker'] }, { id: 'org', label: { ko: '조직 기준', en: 'By organization' }, axes: ['team'] }];
  const axes = ['maker', 'team'].map(id => ({ id, label: { ko: id, en: id }, membershipHistory: false }));
  const both: GlobalContext = { ...global, condition: { maker: ['TEL'], team: ['T1'] } };
  const summary = (id: string) => formatQuerySummary(both, { lang: 'ko', axes, preset: { key: 'view', presets, id } });
  it('names the preset once and drops the axes it leaves out', () => {
    const text = summary('eqp');
    expect(text).toContain('maker TEL');
    expect(text).not.toContain('team T1');
    expect(text).toContain('조건 묶음 설비 기준');
    expect(text).not.toContain('view eqp');
  });
  it('shows the switched preset, and its label even with no page value', () => {
    expect(summary('org')).toContain('team T1');
    expect(summary('org')).not.toContain('maker TEL');
  });
  it('lists every non-empty axis without a preset, and never a page key the menu did not declare (#2795)', () => {
    const text = formatQuerySummary(both, { lang: 'ko', axes });
    expect(text).toContain('maker TEL');
    expect(text).toContain('team T1');
    expect(text).not.toContain('view');
  });
});

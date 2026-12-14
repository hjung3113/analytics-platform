import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { JudgementSummary, worstJudgement } from './JudgementSummary';
import type { HtmJudgement } from '../endpoints';
const unjudgeable: HtmJudgement = { value: 2, lower: null, upper: null, status: 'unjudgeable', reason: 'recipe-unsplit' };
describe('server judgement presentation', () => {
  it('uses the common unjudgeable wording with its reason', () => {
    const html = renderToStaticMarkup(<I18nProvider><JudgementSummary block={{ series: [], totals: { values: {}, total: 2 }, rows: [{ id: 'PHOTO0103', equipmentId: 'PHOTO0103', values: { PM1: 2 }, total: 2, judgements: { PM1: unjudgeable } }] }} /></I18nProvider>);
    expect(html).toContain('판정:');
    expect(html).toContain('Recipe');
  });
  it('selects worst server status, never derives status from values or bounds', () => {
    const under: HtmJudgement = { value: 99, lower: 1, upper: 2, status: 'under' };
    const normal: HtmJudgement = { value: 3, lower: 1, upper: 4, status: 'normal' };
    const notMeasured: HtmJudgement = { value: null, lower: 1, upper: 4, status: 'unjudgeable', reason: 'not-measured' };
    expect(worstJudgement({ a: unjudgeable, b: under })?.status).toBe('under');
    expect(worstJudgement({ a: under, b: { ...under, status: 'over' } })?.status).toBe('over');
    expect(worstJudgement({ a: normal, b: notMeasured })).toMatchObject({ status: 'unjudgeable', reason: 'not-measured', partial: true });
    expect(worstJudgement({ a: notMeasured, b: notMeasured })).toMatchObject({ status: 'unjudgeable', reason: 'not-measured' });
    expect(worstJudgement({ a: normal, b: { value: 3, lower: null, upper: null, status: 'unjudgeable', reason: 'no-criteria' } })?.status).toBe('normal');
    expect(worstJudgement({ a: under, b: notMeasured })?.status).toBe('under');
    expect(worstJudgement({ a: { ...under, status: 'over' }, b: notMeasured })?.status).toBe('over');
    expect(worstJudgement(undefined)).toBeUndefined();
  });

  it('keeps a shared unjudgeable reason in counts and falls back to plain unjudgeable when reasons differ', () => {
    const normal: HtmJudgement = { value: 3, lower: 1, upper: 4, status: 'normal' };
    const notMeasured: HtmJudgement = { value: null, lower: 1, upper: 4, status: 'unjudgeable', reason: 'not-measured' };
    const partlyMeasured: HtmJudgement = { value: null, lower: null, upper: null, status: 'unjudgeable', reason: 'not-measured', partial: true };
    const noCriteria: HtmJudgement = { value: null, lower: null, upper: null, status: 'unjudgeable', reason: 'no-criteria' };
    const renderSummary = (judgements: Record<string, HtmJudgement>) => renderToStaticMarkup(
      <I18nProvider><JudgementSummary block={{ series: [], totals: { values: {}, total: 3 }, rows: [{ id: 'PHOTO0103', equipmentId: 'PHOTO0103', values: {}, total: 3, judgements }] }} /></I18nProvider>,
    );

    const singleReason = renderSummary({ a: normal, b: notMeasured });
    expect(singleReason).toContain('정상 1 · 미측정 — 판정 불가 1');
    expect(singleReason).not.toContain('Recipe');

    const mixedReasons = renderSummary({ a: normal, b: notMeasured, c: noCriteria });
    expect(mixedReasons).toContain('정상 1 · 판정 불가 2');
    expect(mixedReasons).not.toContain('미측정 — 판정 불가');
    expect(mixedReasons).not.toContain('HTM 미등록');

    const mixedPartial = renderSummary({ a: normal, b: notMeasured, c: partlyMeasured });
    expect(mixedPartial).toContain('정상 1 · 판정 불가 2');
    expect(mixedPartial).not.toContain('일부 미측정');

    const statusOnly = renderSummary({ a: { value: null, lower: null, upper: null, status: 'unjudgeable' } });
    expect(statusOnly).toContain('판정 불가');
    expect(statusOnly).not.toContain('Recipe');
  });
});

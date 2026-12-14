import { describe, expect, it } from 'vitest';
import { htmEmphasisStatus, htmStatusText, htmStatusView } from './htm';

describe('htmStatusView (#1794 server judgement)', () => {
  it('maps over to danger, under to warning, unjudgeable to neutral with its reason, normal to nothing', () => {
    expect(htmStatusView({ status: 'over' }, 'ko')).toEqual({ tone: 'danger', label: 'HTM 상한 초과' });
    expect(htmStatusView({ status: 'under' }, 'ko')).toEqual({ tone: 'warning', label: 'HTM 하한 미달' });
    expect(htmStatusView({ status: 'unjudgeable', reason: 'recipe-unsplit' }, 'ko')?.label).toBe('Recipe 미구분 — 판정 불가');
    expect(htmStatusView({ status: 'unjudgeable', reason: 'no-criteria' }, 'ko')?.tone).toBe('neutral');
    expect(htmStatusView({ status: 'normal' }, 'ko')).toBeUndefined();
    expect(htmStatusText({ status: 'normal' }, 'ko')).toBe('정상');
  });
});

it.each(['ko', 'en'] as const)('emphasises only out-of-bound HTM statuses in %s', lang => {
  for (const status of ['over', 'under', 'normal', 'unjudgeable'] as const) {
    const view = htmStatusView({ status, reason: 'no-criteria' }, lang);
    expect(htmEmphasisStatus(view)).toEqual(status === 'over' || status === 'under' ? view : undefined);
  }
  expect(htmEmphasisStatus(undefined)).toBeUndefined();
});

it.each(['ko', 'en'] as const)('formats all three unjudgeable reasons and partly measured wording in %s', lang => {
  const expected = lang === 'ko'
    ? {
      recipe: 'Recipe 미구분 — 판정 불가',
      noCriteria: 'HTM 미등록 — 판정 불가',
      notMeasured: '미측정 — 판정 불가',
      partly: '일부 미측정 — 판정 불가',
      word: '미측정',
    }
    : {
      recipe: 'Recipe not split — not judgeable',
      noCriteria: 'No HTM registered — not judgeable',
      notMeasured: 'Not measured — not judgeable',
      partly: 'Partly not measured — not judgeable',
      word: /not measured/i,
    };

  expect(htmStatusView({ status: 'unjudgeable', reason: 'recipe-unsplit' }, lang)?.label).toBe(expected.recipe);
  expect(htmStatusView({ status: 'unjudgeable', reason: 'no-criteria' }, lang)?.label).toBe(expected.noCriteria);

  const single = htmStatusView({ status: 'unjudgeable', reason: 'not-measured' }, lang);
  expect(single?.label).toBe(expected.notMeasured);
  expect(single?.reason).toMatch(expected.word);
  expect(single?.label).not.toContain('미등록');
  expect(single?.label).not.toContain('값 없음');

  const partly = htmStatusView({ status: 'unjudgeable', reason: 'not-measured', partial: true }, lang);
  expect(partly?.label).toBe(expected.partly);
  expect(partly?.reason).toMatch(expected.word);
  expect(partly?.label).not.toContain('미등록');
  expect(partly?.label).not.toContain('값 없음');

  const withoutReason = htmStatusView({ status: 'unjudgeable' }, lang);
  expect(withoutReason).toEqual({ tone: 'neutral', label: lang === 'ko' ? '판정 불가' : 'Unjudgeable' });
  expect(htmStatusText({ status: 'unjudgeable' }, lang)).toBe(lang === 'ko' ? '판정 불가' : 'Unjudgeable');
});

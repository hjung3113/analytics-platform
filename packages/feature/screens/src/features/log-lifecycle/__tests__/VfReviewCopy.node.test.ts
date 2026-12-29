import { expect, it } from 'vitest';
import { CAPABILITY_LABELS, CAPABILITY_LABELS_EN } from '@ap/feature-shared';
import { vfText } from '../VfReview.messages';
import { PERMISSION_DECLARATIONS } from '../../../lib/copy/permission-selection';

/** Every string of the review copy: nested objects included, functions called with neutral values (the two summaries take an overview). */
const OVERVIEW = { counts: { all: 0, pending: 0, stale: 0, hold: 0, missing: 0 }, updateNeeded: false };
const ARGUMENTS = [OVERVIEW, OVERVIEW, OVERVIEW, OVERVIEW] as const;
function strings(value: unknown, lang?: 'ko' | 'en'): string[] {
  if (typeof value === 'string') return [value];
  if (typeof value === 'function') return strings(value(...ARGUMENTS), lang);
  if (value && typeof value === 'object') {
    if (lang && 'ko' in value && 'en' in value) return strings(value[lang]);
    return Object.values(value).flatMap(entry => strings(entry, lang));
  }
  return [];
}
const vfCopy = strings(vfText, 'ko');

// #3722: VF stays the internal term (GLOSSARY «VF 검토 용어»); the screen and permission labels say «로그 검증».
it('shows no «VF» in the review tab, drawer and follow-up copy (#3722)', () => {
  const all = strings(vfCopy).filter(text => /\bVF\b/u.test(text));
  expect(all).toEqual([]);
});

it('names the two review permissions after the screen family in Korean and English (#3722)', () => {
  expect(CAPABILITY_LABELS['lifecycle.item.decide']).toBe('로그 검증 항목 결정');
  expect(CAPABILITY_LABELS['lifecycle.followup.request']).toBe('로그 검증 후속 처리 요청');
  expect(CAPABILITY_LABELS_EN['lifecycle.item.decide']).toBe('Decide log validation items');
  expect(CAPABILITY_LABELS_EN['lifecycle.followup.request']).toBe('Request log validation follow-up');
  expect(PERMISSION_DECLARATIONS['lifecycle.item.decide'].description).not.toMatch(/\bVF\b/u);
});

// The human-reported `ValidationIssue` permissions and the engine's log validation items are different targets (GLOSSARY); their English names must not read the same.
it.each(['lifecycle.issue.contribute', 'lifecycle.issue.link', 'lifecycle.issue.triage'] as const)('names %s after human-reported items, apart from «log validation items»', id => {
  expect(CAPABILITY_LABELS_EN[id]).toMatch(/human-reported items$/u);
  expect(CAPABILITY_LABELS_EN[id]).not.toMatch(/log validation items/u);
});

it('shows no «VF» in bilingual review text (ko or en) (#3722)', () => {
  const all = strings(vfText).filter(text => /\bVF\b/u.test(text));
  expect(all).toEqual([]);
});

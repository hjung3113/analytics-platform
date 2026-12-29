import { describe, expect, it } from 'vitest';
import { CONTEXT_LABELS } from '../context/contextLabels';
import { objectParticle, queryMissingSentence, subjectParticle, URL_FIELD_NAMES, userFacingEntries } from '../i18n';

describe('objectParticle', () => {
  it.each([['공정', '을'], ['기간', '을'], ['지표', '를'], ['Scope', '를'], ['PPID', '를'], ['', '를']] as const)('%s → %s', (name, particle) => {
    expect(objectParticle(name)).toBe(particle);
  });
});

describe('subjectParticle', () => {
  it.each([['공정', '이'], ['설비 선택', '이'], ['지표', '가'], ['EQP', '가'], ['Scope', '가'], ['', '가']] as const)('%s → %s', (name, particle) => {
    expect(subjectParticle(name)).toBe(particle);
  });
});

describe('queryMissingSentence', () => {
  it('names the label with its subject particle in ko and says it is required in en (#5059)', () => {
    expect(queryMissingSentence('ko', { ko: '공정', en: 'Process' })).toBe('공정이 필요합니다');
    expect(queryMissingSentence('ko', { ko: '지표', en: 'Metric' })).toBe('지표가 필요합니다');
    expect(queryMissingSentence('en', { ko: '공정', en: 'Process' })).toBe('Process is required');
  });
  it.each([
    ['설비 선택', '설비 선택이 필요합니다'],
    ['EQP', 'EQP가 필요합니다'],
  ] as const)('particles the name that ends in %s by its last letter', (label, sentence) => {
    expect(queryMissingSentence('ko', { ko: label, en: label })).toBe(sentence);
    expect(queryMissingSentence('en', { ko: label, en: label })).toBe(`${label} is required`);
  });
  it('never writes the particle in parentheses', () => {
    for (const label of ['공정', '지표', '설비 선택', 'EQP']) expect(queryMissingSentence('ko', { ko: label, en: label })).not.toMatch(/\([가이]\)/);
  });
});

describe('roomNames screen label (#1993)', () => {
  it('uses 공정 / Process in CONTEXT_LABELS, i18n dictionary and URL_FIELD_NAMES', () => {
    expect(CONTEXT_LABELS.roomNames).toEqual({ ko: '공정', en: 'Process' });
    expect(URL_FIELD_NAMES.roomNames).toEqual({ ko: '공정', en: 'Process' });
    expect(userFacingEntries().find(entry => entry.key === 'roomNames')).toEqual({ key: 'roomNames', ko: '공정', en: 'Process' });
  });
});

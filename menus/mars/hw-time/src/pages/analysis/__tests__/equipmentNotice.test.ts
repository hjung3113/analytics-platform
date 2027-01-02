import { describe, expect, it } from 'vitest';
import { isConclusivePopulation } from '../equipmentNotice';

describe('isConclusivePopulation', () => {
  const unknown = { kind: 'collection', state: 'unknown', reason: 'source_unavailable' } as const;
  const clear = { kind: 'coverage', state: 'clear', statusSource: 'collector', observedAt: '2026-09-26T09:00:00Z' } as const;
  const partial = { kind: 'coverage', state: 'confirmed', statusSource: 'upstream-routing' } as const;
  it.each([
    ['no answer', undefined, false],
    ['a refusal', { outcome: 'forbidden', assessments: [] } as const, false],
    ['a failure', { outcome: 'timeout', assessments: [] } as const, false],
    ['rows', { outcome: 'ok', assessments: [clear] } as const, true],
    ['no rows', { outcome: 'empty', assessments: [clear] } as const, true],
    ['no rows, the check could not run', { outcome: 'empty', assessments: [unknown] } as const, true],
    ['rows with part of the data missing', { outcome: 'ok', assessments: [partial] } as const, false],
    ['no rows because data is missing', { outcome: 'empty', assessments: [{ ...partial, explainsEmpty: true }] } as const, false],
  ])('%s', (_name, response, expected) => expect(isConclusivePopulation(response && { ...response, assessments: [...response.assessments] })).toBe(expected));
});

// #3521: the server's claim-body judgment (`parseClaimFilter`, which owns the worker field codes) and the published worker
// contract (`validationClaimInputSchema`) accept and refuse the same claim bodies, and share the limits. A body that is not
// an object is outside the contract (the route ignores it as before), so the table holds object bodies only.
import { ENGINE_PROFILES_MAX as CONTRACT_PROFILES_MAX, ENGINE_PROFILE_REF_MAX as CONTRACT_REF_MAX, validationClaimInputSchema } from '@ap/contract-schemas';
import { describe, expect, it } from 'vitest';

import { ENGINE_PROFILES_MAX, ENGINE_PROFILE_REF_MAX, parseClaimFilter } from '../domain/claim-filter.js';
import { QUEUE_INPUT_SCHEMAS } from '../domain/queue-input.js';

const many = (n: number) => Array.from({ length: n }, (_v, i) => `engine-${i}`);

const CASES: [label: string, body: Record<string, unknown>, ok: boolean][] = [
  ['no field', {}, true],
  ['an unknown field only', { other: 1 }, true],
  ['one profile and an unknown field', { engineProfiles: ['engine-a'], other: 1 }, true],
  ['20 profiles', { engineProfiles: many(20) }, true],
  ['a 200-code-point profile', { engineProfiles: ['p'.repeat(200)] }, true],
  ['a 200-code-point profile of astral characters', { engineProfiles: ['\u{1F600}'.repeat(200)] }, true],
  ['a whitespace profile (compared exactly)', { engineProfiles: [' '] }, true],
  ['undefined', { engineProfiles: undefined }, true],
  ['an empty list', { engineProfiles: [] }, false],
  ['null', { engineProfiles: null }, false],
  ['not a list', { engineProfiles: 'engine-a' }, false],
  ['an object', { engineProfiles: { 0: 'engine-a' } }, false],
  ['a non-string entry', { engineProfiles: ['engine-a', 7] }, false],
  ['an empty entry', { engineProfiles: [''] }, false],
  ['a NUL entry', { engineProfiles: ['bad\u0000ref'] }, false],
  ['a lone high surrogate entry', { engineProfiles: ['bad\ud800ref'] }, false],
  ['a lone low surrogate entry', { engineProfiles: ['bad\udc00ref'] }, false],
  ['a duplicate entry', { engineProfiles: ['engine-a', 'engine-b', 'engine-a'] }, false],
  ['21 profiles', { engineProfiles: many(21) }, false],
  ['a 201-code-point profile', { engineProfiles: ['p'.repeat(201)] }, false],
  ['a 201-code-point profile of astral characters', { engineProfiles: ['\u{1F600}'.repeat(201)] }, false],
];

describe('claim body: server judgment and worker contract agree (#3521)', () => {
  it.each(CASES)('%s', (_label, body, ok) => {
    expect(parseClaimFilter(body).ok).toBe(ok);
    expect(validationClaimInputSchema.safeParse(body).success).toBe(ok);
  });

  it('share one set of limits, also with the stored engine profile of requestCreate', () => {
    expect([ENGINE_PROFILES_MAX, ENGINE_PROFILE_REF_MAX]).toEqual([CONTRACT_PROFILES_MAX, CONTRACT_REF_MAX]);
    const create = (engineProfileRef: string) => QUEUE_INPUT_SCHEMAS.requestCreate.safeParse({ roundId: '0f2c1c0e-8a53-4c43-9d0b-6a7f3a1d2e10', priority: 1, engineProfileRef }).success;
    expect([create('p'.repeat(ENGINE_PROFILE_REF_MAX)), create('p'.repeat(ENGINE_PROFILE_REF_MAX + 1))]).toEqual([true, false]);
  });
});

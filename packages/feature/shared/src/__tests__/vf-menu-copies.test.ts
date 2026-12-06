// Node APIs in this test only; the package config keeps `types: []` so source stays Node-free (#3030).
/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { VF_APPLY_STATES, VF_ITEM_DECISION_CHOICES, VF_REVIEW_KINDS, VF_REVIEW_STATES, VF_WAITING_REASONS } from '../vf-review.js';

/** The `export type <name> = 'a' | 'b'` copy a menu keeps because menus cannot import this package (#3678). */
function unionCopy(menu: 'log-cross' | 'log-my-work', name: string): string[] {
  const source = readFileSync(fileURLToPath(new URL(`../../../../../menus/log-dev/${menu}/src/endpoints.ts`, import.meta.url)), 'utf8');
  const literal = new RegExp(`export type ${name} = ((?:'[a-z_]+'(?: \\| )?)+);`).exec(source)?.[1];
  expect(literal, `${menu} declares no union copy named ${name}`).toBeDefined();
  return [...(literal ?? '').matchAll(/'([a-z_]+)'/g)].map((m) => m[1] ?? '');
}

// A derived row adds `missing` when its item left the snapshot (see `VF_REVIEW_STATES`).
const ROW_REVIEW_STATES = [...VF_REVIEW_STATES, 'missing'];

describe('menu copies of the VF unions equal the shared VF_* lists (#3678)', () => {
  it('log-cross', () => {
    expect(unionCopy('log-cross', 'VfApplyState')).toEqual([...VF_APPLY_STATES]);
    expect(unionCopy('log-cross', 'VfDecisionChoice')).toEqual([...VF_ITEM_DECISION_CHOICES]);
    expect(unionCopy('log-cross', 'VfReviewKind')).toEqual([...VF_REVIEW_KINDS]);
    expect(unionCopy('log-cross', 'VfReviewState')).toEqual(ROW_REVIEW_STATES);
  });

  it('log-my-work', () => {
    expect(unionCopy('log-my-work', 'VfReviewKind')).toEqual([...VF_REVIEW_KINDS]);
    expect(unionCopy('log-my-work', 'VfReviewState')).toEqual(ROW_REVIEW_STATES);
    expect(unionCopy('log-my-work', 'VfWaitingReason')).toEqual([...VF_WAITING_REASONS]);
  });
});

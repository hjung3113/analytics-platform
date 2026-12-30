import { describe, expect, it } from 'vitest';

import {
  coverageThresholdPairPatchSchema,
  coverageThresholdsPatchSchema,
} from '../coverage-thresholds.js';

describe('coverageThresholdsPatchSchema single-cutoff support (#4989)', () => {
  it.each([
    { 'voc-task': { good_min_percent: 85 } },
    { 'voc-task': { warn_min_percent: 30 } },
    { 'voc-task': { good_min_percent: 85, warn_min_percent: 50 } },
    {
      'voc-task': { good_min_percent: 85 },
      'high-followup': { warn_min_percent: 45 },
    },
  ])('accepts single-cutoff and full-pair patches %j', (patch) => {
    expect(coverageThresholdsPatchSchema.parse(patch)).toEqual(patch);
  });

  it.each([
    {},
    { 'voc-task': {} },
    { 'voc-task': { good_min_percent: 50, warn_min_percent: 50 } },
    { 'voc-task': { good_min_percent: 40, warn_min_percent: 50 } },
    { 'voc-task': { good_min_percent: 0 } },
    { 'voc-task': { good_min_percent: 101 } },
    { 'voc-task': { warn_min_percent: -1 } },
    { 'voc-task': { warn_min_percent: 100 } },
    { 'voc-task': { good_min_percent: 80.5 } },
    { 'voc-task': { good_min_percent: 80, extra: 1 } },
    { 'milestone-outcome': { good_min_percent: 80 } },
    { unknown: { good_min_percent: 80 } },
  ])('rejects invalid patch %j', (patch) => {
    expect(coverageThresholdsPatchSchema.safeParse(patch).success).toBe(false);
  });

  it('rejects an empty single-metric patch', () => {
    expect(coverageThresholdPairPatchSchema.safeParse({}).success).toBe(false);
  });
});

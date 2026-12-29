// The Coverage thresholds stored in `core.workspace_settings`.
import { z } from 'zod';

export const COVERAGE_METRIC_IDS = [
  'voc-task',
  'finding-execution',
  'high-followup',
  'released-update',
  'analytics-area',
] as const;
export type CoverageMetricId = (typeof COVERAGE_METRIC_IDS)[number];

export const coverageThresholdPairSchema = z
  .object({
    good_min_percent: z.number().int().min(1).max(100),
    warn_min_percent: z.number().int().min(0).max(99),
  })
  .strict()
  .refine((pair) => pair.warn_min_percent < pair.good_min_percent, {
    message: 'warn_min_percent must be less than good_min_percent',
  });
export type CoverageThresholdPair = z.infer<typeof coverageThresholdPairSchema>;

export const coverageThresholdPairPatchSchema = z
  .object({
    good_min_percent: z.number().int().min(1).max(100).optional(),
    warn_min_percent: z.number().int().min(0).max(99).optional(),
  })
  .strict()
  .refine(
    (pair) => pair.good_min_percent !== undefined || pair.warn_min_percent !== undefined,
    {
      message: 'at least one cutoff is required',
    },
  )
  .refine(
    (pair) =>
      pair.good_min_percent === undefined ||
      pair.warn_min_percent === undefined ||
      pair.warn_min_percent < pair.good_min_percent,
    {
      message: 'warn_min_percent must be less than good_min_percent',
    },
  );
export type CoverageThresholdPairPatch = z.infer<typeof coverageThresholdPairPatchSchema>;

export const coverageThresholdsSchema = z
  .object({
    'voc-task': coverageThresholdPairSchema,
    'finding-execution': coverageThresholdPairSchema,
    'high-followup': coverageThresholdPairSchema,
    'released-update': coverageThresholdPairSchema,
    'analytics-area': coverageThresholdPairSchema,
  })
  .strict();
export const coverageThresholdsPatchSchema = z
  .object({
    'voc-task': coverageThresholdPairPatchSchema.optional(),
    'finding-execution': coverageThresholdPairPatchSchema.optional(),
    'high-followup': coverageThresholdPairPatchSchema.optional(),
    'released-update': coverageThresholdPairPatchSchema.optional(),
    'analytics-area': coverageThresholdPairPatchSchema.optional(),
  })
  .strict()
  .refine((bands) => Object.keys(bands).length > 0, {
    message: 'at least one Coverage metric is required',
  });
export type CoverageThresholds = z.infer<typeof coverageThresholdsSchema>;
export type CoverageThresholdsPatch = z.infer<typeof coverageThresholdsPatchSchema>;

export function resolveCoverageThresholds(
  stored?: Partial<CoverageThresholds> | null,
): CoverageThresholds {
  return {
    'voc-task': stored?.['voc-task'] ?? { good_min_percent: 75, warn_min_percent: 40 },
    'finding-execution': stored?.['finding-execution'] ?? {
      good_min_percent: 75,
      warn_min_percent: 40,
    },
    'high-followup': stored?.['high-followup'] ?? { good_min_percent: 75, warn_min_percent: 40 },
    'released-update': stored?.['released-update'] ?? {
      good_min_percent: 75,
      warn_min_percent: 40,
    },
    'analytics-area': stored?.['analytics-area'] ?? { good_min_percent: 75, warn_min_percent: 40 },
  };
}

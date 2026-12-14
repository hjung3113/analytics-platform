// #4032 L2a: remove each path here and from the CI baseline when its owning lane merges.
export const switchExhaustivenessExceptions = {
  'apps/platform-api/src/modules/log-lifecycle/domain/vf-review-snapshot.ts': 'The log-lifecycle lane owns this file.',
  'apps/platform-api/src/modules/log-lifecycle/repositories/lifecycle-read.ts': 'The log-lifecycle lane owns this file.',
  'apps/platform-api/src/modules/log-lifecycle/vf-followup-admission.ts': 'The log-lifecycle lane owns this file.',
  'menus/log-dev/log-knowledge/src/pages/items/AssessFields.tsx': 'The log-dev lane owns this file.',
  'menus/log-dev/log-knowledge/src/pages/items/ItemActivity.tsx': 'The log-dev lane owns this file.',
  'menus/log-dev/log-knowledge/src/pages/spec/conceptModel.ts': 'The log-dev lane owns this file.',
  'menus/log-dev/log-models/src/mock/index.ts': 'The log-dev lane owns this file.',
  'packages/sdk/components/src/chart/analysisChartShared.ts': 'The chart lane owns this file.',
};

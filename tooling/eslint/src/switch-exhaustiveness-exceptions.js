// #4032 L2a: remove covered members here and from the CI test's baseline.
export const switchExhaustivenessExceptions = {
  'apps/platform-api/src/modules/log-lifecycle/domain/vf-review-snapshot.ts': {
    reason: 'The log-lifecycle lane owns this file.',
    switches: {
      'vfInputFieldErrors: error . code': [
        '"invalid_arguments"', '"invalid_date"', '"invalid_enum_value"', '"invalid_intersection_types"',
        '"invalid_return_type"', '"invalid_string"', '"invalid_union_discriminator"', '"invalid_union"',
        '"not_finite"', '"not_multiple_of"',
      ],
    },
  },
  'apps/platform-api/src/modules/log-lifecycle/repositories/lifecycle-read.ts': {
    reason: 'The log-lifecycle lane owns this file.',
    switches: {
      'stageFilter: condition . op': ['"isNotEmpty"'],
      'processFilter: condition . op': ['"isNotEmpty"'],
    },
  },
  'apps/platform-api/src/modules/log-lifecycle/vf-followup-admission.ts': {
    reason: 'The log-lifecycle lane owns this file.',
    switches: {
      'admitVfFollowupResult: row . state': ['"cancelled"', '"failed"', '"succeeded"'],
    },
  },
  'menus/log-dev/log-knowledge/src/pages/items/AssessFields.tsx': {
    reason: 'The log-dev lane owns this file.',
    switches: {
      'AssessControl/submit: result . outcome': ['"error"', '"forbidden"', '"not_found"'],
    },
  },
  'menus/log-dev/log-knowledge/src/pages/items/ItemActivity.tsx': {
    reason: 'The log-dev lane owns this file.',
    switches: {
      'itemError: result . fieldErrors . find ( error => error . path [ 0 ] === "id" ) ?. code': ['undefined'],
    },
  },
  'menus/log-dev/log-knowledge/src/pages/spec/conceptModel.ts': {
    reason: 'The log-dev lane owns this file.',
    switches: {
      'reviewOutcome: result . outcome': ['"error"', '"not_found"', '"unknown"'],
    },
  },
  'menus/log-dev/log-models/src/mock/index.ts': {
    reason: 'The log-dev lane owns this file.',
    switches: {
      'read: f . op': [
        '"after"', '"before"', '"between"', '"contains"', '"endsWith"', '"eq"', '"equals"', '"gt"',
        '"gte"', '"lt"', '"lte"', '"neq"', '"notContains"', '"notEquals"', '"startsWith"',
      ],
    },
  },
  'packages/sdk/components/src/chart/analysisChartShared.ts': {
    reason: 'The chart lane owns this file.',
    switches: {
      'followedChartKey: spec . kind': ['"boxPlot"', '"pareto"', '"scatter"'],
    },
  },
};

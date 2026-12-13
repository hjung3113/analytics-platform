// #4032 L2a: delete a switch entry when its missing cases are covered.
export const switchExhaustivenessExceptions = {
  'apps/platform-api/src/modules/log-lifecycle/domain/vf-review-snapshot.ts': {
    reason: 'The log-lifecycle lane owns this file.',
    switches: [
      ['error.code', '"invalid_arguments" | "invalid_date" | "invalid_enum_value" | "invalid_intersection_types" | "invalid_return_type" | "invalid_string" | "invalid_union_discriminator" | "invalid_union" | "not_finite" | "not_multiple_of"'],
    ],
  },
  'apps/platform-api/src/modules/log-lifecycle/repositories/lifecycle-read.ts': {
    reason: 'The log-lifecycle lane owns this file.',
    switches: [
      ['condition.op', '"isNotEmpty"'],
      ['condition.op', '"isNotEmpty"'],
    ],
  },
  'apps/platform-api/src/modules/log-lifecycle/vf-followup-admission.ts': {
    reason: 'The log-lifecycle lane owns this file.',
    switches: [
      ['row.state', '"cancelled" | "failed" | "succeeded"'],
    ],
  },
  'menus/log-dev/log-knowledge/src/pages/items/AssessFields.tsx': {
    reason: 'The log-dev lane owns this file.',
    switches: [
      ['result.outcome', '"error" | "forbidden" | "not_found"'],
    ],
  },
  'menus/log-dev/log-knowledge/src/pages/items/ItemActivity.tsx': {
    reason: 'The log-dev lane owns this file.',
    switches: [
      ['result.fieldErrors.find(error => error.path[0] === \'id\')?.code', 'undefined'],
    ],
  },
  'menus/log-dev/log-knowledge/src/pages/spec/conceptModel.ts': {
    reason: 'The log-dev lane owns this file.',
    switches: [
      ['result.outcome', '"error" | "not_found" | "unknown"'],
    ],
  },
  'menus/log-dev/log-models/src/mock/index.ts': {
    reason: 'The log-dev lane owns this file.',
    switches: [
      ['f.op', '"after" | "before" | "between" | "contains" | "endsWith" | "eq" | "equals" | "gt" | "gte" | "lt" | "lte" | "neq" | "notContains" | "notEquals" | "startsWith"'],
    ],
  },
  'packages/sdk/components/src/chart/analysisChartShared.ts': {
    reason: 'The chart lane owns this file.',
    switches: [
      ['spec.kind', '"boxPlot" | "pareto" | "scatter"'],
    ],
  },
};

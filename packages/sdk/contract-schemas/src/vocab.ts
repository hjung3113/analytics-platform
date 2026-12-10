// Closed vocabularies the schemas spell out. Schema tests pin the contracts-owned lists to the contracts' values and types.
export const OUTCOME_VALUES = ['ok', 'empty', 'error', 'forbidden', 'too_large', 'timeout'] as const;
export const ASSESSMENT_KINDS = ['collection', 'processing_delay', 'coverage', 'time_domain', 'respondent_history'] as const;
export const ASSESSMENT_STATES = ['confirmed', 'clear', 'unknown'] as const;
export const ASSESSMENT_REASONS = ['source_unavailable', 'check_failed'] as const;
export const CONTEXT_KEYS = ['time', 'roomNames', 'line', 'prcGroup', 'condition', 'selection', 'lot', 'ppid', 'recipe', 'metric'] as const;
/** `unsupported` is the absence of a key in an endpoint's `context`, so it is not a value there. */
export const APPLIED_CAPABILITIES = ['apply', 'reference'] as const;
/** Column filter operators per field kind (ADR-0105); src/__tests__/equivalence.test.ts compares each list with the contracts' lists. */
export const TEXT_FILTER_OPS = ['contains', 'notContains', 'startsWith', 'endsWith', 'equals', 'notEquals', 'isEmpty', 'isNotEmpty'] as const;
export const NUMBER_FILTER_OPS = ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'between', 'isEmpty', 'isNotEmpty'] as const;
export const DATE_FILTER_OPS = ['between', 'before', 'after', 'isEmpty', 'isNotEmpty'] as const;
export const INSTANT_FILTER_OPS = ['between', 'isEmpty', 'isNotEmpty'] as const;
export const ENUM_FILTER_OPS = ['in', 'notIn', 'isEmpty', 'isNotEmpty'] as const;

// The platform API's vf-worker-schema-equivalence.test.ts pins these to @ap/feature-shared.
export const VF_REVIEW_KINDS = ['defect_candidate', 'review_candidate'] as const;
export const VF_REVIEW_STATES = ['decidable', 'hold'] as const;
export const VF_RECOMMENDATION_CLASSES = ['defect', 'practice', 'false_positive'] as const;
export const VF_LOG_REF_ROLES = ['defect', 'related'] as const;

// ADR-0184 inspection refusal codes. service-ports.test.ts checks parity with the Runtime contract.
export const LOG_ARCHIVE_REFUSALS = [
  'too_large', 'unsupported_type', 'type_mismatch', 'invalid_archive', 'entry_name_invalid', 'too_many_entries',
  'entry_too_large', 'archive_too_large', 'inflate_ratio', 'nested_archive', 'encrypted_entry', 'symlink_entry',
  'unsupported_text',
] as const;

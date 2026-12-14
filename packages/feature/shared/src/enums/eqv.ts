export const TYPE_DICTIONARY_LEVELS = ['global', 'maker', 'model'] as const;
export type TypeDictionaryLevel = (typeof TYPE_DICTIONARY_LEVELS)[number];

export const ALIAS_RULE_LEVELS = [...TYPE_DICTIONARY_LEVELS, 'equipment'] as const;
export type AliasRuleLevel = (typeof ALIAS_RULE_LEVELS)[number];

export const SAMPLE_WINDOW_STATES = ['active', 'staged', 'replaced', 'retired'] as const;
export type SampleWindowState = (typeof SAMPLE_WINDOW_STATES)[number];

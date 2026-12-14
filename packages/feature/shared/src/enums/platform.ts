export const USAGE_EVENT_NAMES = ['entry', 'dwell'] as const;
export type UsageEventName = (typeof USAGE_EVENT_NAMES)[number];

export const USAGE_SOURCES = ['main', 'board'] as const;
export type UsageSource = (typeof USAGE_SOURCES)[number];

export const DISPLAY_COUNTER_ENTITY_TYPES = ['task', 'finding', 'cluster', 'task_request', 'survey', 'milestone'] as const;
export type DisplayCounterEntityType = (typeof DISPLAY_COUNTER_ENTITY_TYPES)[number];

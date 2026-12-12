export const IMPROVEMENT_ITEM_STATUSES = ['open', 'in_progress', 'done', 'verified', 'dropped'] as const;
export type ImprovementItemStatus = (typeof IMPROVEMENT_ITEM_STATUSES)[number];

export const IMPROVEMENT_EFFECT_RESULTS = ['effective', 'ineffective', 'inconclusive'] as const;
export type ImprovementEffectResult = (typeof IMPROVEMENT_EFFECT_RESULTS)[number];

export const IMPROVEMENT_TARGET_KINDS = ['equipment', 'process'] as const;
export type ImprovementTargetKind = (typeof IMPROVEMENT_TARGET_KINDS)[number];

export const IMPROVEMENT_ITEM_EVENT_TYPES = [
  'created', 'updated', 'status_changed', 'assigned', 'quest_linked', 'reopened',
] as const;
export type ImprovementItemEventType = (typeof IMPROVEMENT_ITEM_EVENT_TYPES)[number];

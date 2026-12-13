export const INVESTIGATION_ORIGINS = ['standalone', 'round'] as const;
export type InvestigationOrigin = (typeof INVESTIGATION_ORIGINS)[number];

export const INVESTIGATION_STATUSES = ['open', 'archived'] as const;
export type InvestigationStatus = (typeof INVESTIGATION_STATUSES)[number];

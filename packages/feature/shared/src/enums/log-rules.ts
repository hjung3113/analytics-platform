export const CATALOG_REPORT_OUTCOMES = ['accepted', 'rejected'] as const;
export type CatalogReportOutcome = (typeof CATALOG_REPORT_OUTCOMES)[number];

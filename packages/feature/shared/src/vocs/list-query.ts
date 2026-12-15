import { z } from 'zod';

import { vocTraceIdSchema } from './create-request.js';
import { reporterFacingStatusEnumSchema, severityEnumSchema } from './list-item.js';

// Filter keys use dot notation (e.g. `filter.severity`) because Fastify query
// params are flat strings. The route layer passes the raw query object directly
// to this schema — zod reads the literal key `'filter.severity'` from the flat
// record. This avoids a preprocessing step and keeps Fastify's query typings
// simple. The dot keys are documented here so readers don't mistake them for
// nested objects.

function commaListOf<T extends z.ZodTypeAny>(itemSchema: T) {
  return z
    .string()
    .transform((s) =>
      // Drop empty tokens that arise from trailing/leading commas.
      s
        .split(',')
        .map((t) => t.trim())
        .filter((t) => t.length > 0),
    )
    .pipe(
      z
        .array(itemSchema)
        .max(10, 'filter may contain at most 10 comma-separated values'),
    );
}

const inboxOnlyTabs = ['all', 'mine'] as const;
type InboxOnlyTab = typeof inboxOnlyTabs[number];

export function isInboxOnlyVocTab(tab: unknown): tab is InboxOnlyTab {
  return inboxOnlyTabs.some((value) => value === tab);
}

export function isVocTabAllowedForView(view: string, tab: unknown): boolean {
  return view === 'inbox' || !isInboxOnlyVocTab(tab);
}

export const vocTabEnumSchema = z.enum([
  ...inboxOnlyTabs,
  'untriaged',
  'high',
  'unassigned',
  'similar',
  'no-link',
  'no-task',
  'high-no-link',
  'waiting',
]);

export const listVocsQuerySchema = z.object({
  // view is required — the route determines which data set to return.
  view: z.enum(['inbox', 'my', 'triage']),
  // 'all' means no MS filter; a UUID narrows to a single MS.
  // view=my rejects 'all' at the service layer (422) — not enforced here.
  managed_system_id: z
    .union([z.string().uuid(), z.literal('all')])
    .optional(),
  tab: vocTabEnumSchema.optional(),
  // Re-triage deep link (#383). view=triage only — the triage queue predicate
  // excludes already-triaged VOCs, so the VOC detail panel's "트리아지에서 변경"
  // link needs an explicit way to carry its target into the queue. Honoured
  // only inside the caller's existing triage scope; out-of-scope or unknown
  // ids are dropped silently (never 403/404 — that would be an existence probe).
  pin_voc_id: z.string().uuid().optional(),
  // Text search (#821). view=inbox and view=my only — the service rejects it
  // for view=triage with 422 `invalid_for_view`, same shape as pin_voc_id.
  // Trimmed; a blank value is normalised to undefined (no filter, no error);
  // more than 100 characters fails at path `q`. Matching is case-insensitive
  // display_id prefix OR title contains, applied inside the list predicate
  // after the read-scope clause (never on count paths).
  q: z
    .string()
    .trim()
    .max(100)
    .optional()
    .transform((v) => (v === undefined || v === '' ? undefined : v)),
  // Dot-key filter fields — Fastify query params are flat strings.
  'filter.severity': commaListOf(severityEnumSchema).optional(),
  'filter.reporter_facing_status': commaListOf(reporterFacingStatusEnumSchema).optional(),
  // Comma list like severity (#1888): the inbox owner chip sends `assigned,unassigned`
  // when both are chosen. Both values (or none) mean no filter; one value keeps its meaning.
  'filter.owner': commaListOf(z.enum(['assigned', 'unassigned']))
    .transform((values): 'assigned' | 'unassigned' | undefined => {
      const distinct = [...new Set(values)];
      return distinct.length === 1 ? distinct[0] : undefined;
    })
    .optional(),
  'filter.analytics_area': z.union([z.string().uuid(), z.literal('unset')]).optional(),
  // Exact match on the client error id (#606). Applied inside the list predicate after the read-scope clause.
  'filter.trace_id': vocTraceIdSchema.optional(),
  // Sort whitelist is enforced here; mapped to drizzle column + direction in
  // repo layer via a fixed SORT_COLUMN_MAP dict (never string-interpolated).
  sort: z
    .enum([
      'created_at:desc',
      'created_at:asc',
      'severity:asc',
      'severity:desc',
      'reporter_facing_status:asc',
    ])
    .optional(),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).optional().default(50),
});
export type ListVocsQuery = z.infer<typeof listVocsQuerySchema>;

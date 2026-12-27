import { isSearchFieldValueValid, parseRouteSearch, returnToField } from '../../../lib/host/search-fields';
// /vocs search schema — owned by the feature layer (admin/permissions
// precedent) so both the route file and VocRouteShell import one definition.
// The route file re-exports these for existing consumers (findings route,
// tests).

import { isVocTabAllowedForView, listVocsQuerySchema, vocTabEnumSchema } from '@ap/feature-shared';
import { z } from 'zod';

export const vocSearchSchema = z
  .object({
    returnTo: returnToField,
    view: z.enum(['inbox', 'my', 'triage']).optional(),
    action: z.enum(['create']).optional(),
    selected: z.string().uuid().toLowerCase().optional(),
    managedSystem: listVocsQuerySchema.shape.managed_system_id,
    // D-1.1: shared VOC list-query schema owns every supported tab value.
    tab: vocTabEnumSchema.optional(),
    // #821 server-side text search — inbox and my views only. Mirrors the
    // backend's 100-character cap; the list endpoint owns trimming/validation.
    q: z.string().max(100).optional(),
    sort: z
      .enum([
        'created_at:desc',
        'created_at:asc',
        'severity:desc',
        'severity:asc',
        'reporter_facing_status:asc',
      ])
      .optional(),
    // filter.* keys reserved for #20 per-view filters. Declared as explicit
    // dot-keys here to keep .strict() — no open-ended passthrough.
    'filter.severity': z.string().refine((value) => listVocsQuerySchema.shape['filter.severity'].safeParse(value).success).optional(),
    'filter.reporterStatus': z.string().refine((value) => listVocsQuerySchema.shape['filter.reporter_facing_status'].safeParse(value).success).optional(),
    'filter.owner': z.string().refine((value) => listVocsQuerySchema.shape['filter.owner'].safeParse(value).success).optional(),
    'filter.analytics_area': z.union([z.string().uuid(), z.literal('unset')]).optional(),
  })
  .strict(); // reject unknown query keys — prevents link-poisoning as #20 grows

export type VocSearch = z.infer<typeof vocSearchSchema>;

export function validateVocSearch(raw: unknown) {
  const search = parseRouteSearch(vocSearchSchema, raw);
  if (!isVocTabAllowedForView(search.view ?? VOC_DEFAULT_VIEW, search.tab)) {
    return { ...search, tab: undefined };
  }
  return search;
}

/**
 * Strict per-field check: whether `value` is one `key` accepts under {@link vocSearchSchema}. `validateVocSearch` drops a value that fails and
 * the screen then queries a default; a host that must reject instead (platform ADR-0071 decision 9) asks this before mounting.
 */
export function isVocSearchValueValid(key: string, value: string): boolean {
  return isSearchFieldValueValid(vocSearchSchema, key, value);
}

export function isTriageSearchValueValid(key: string, value: string): boolean {
  return isVocSearchValueValid(key, value) &&
    (key !== 'tab' || isVocTabAllowedForView('triage', value));
}

// Lives here (not in VocRouteShell.tsx) so the route file's component import
// pulls nothing but the component — #982 code-splitting severs eager imports
// only when the module exports nothing else the shell needs eagerly.
export const VOC_DEFAULT_VIEW = 'inbox' as const;

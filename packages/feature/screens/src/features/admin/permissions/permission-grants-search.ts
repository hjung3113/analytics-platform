import { capabilityNameSchema } from '@ap/feature-shared';
import { ADMIN_PERMISSIONS_COPY } from '../../../lib/copy/admin-permissions';
import { isSearchFieldValueValid, parseRouteSearch } from '../../../lib/host/search-fields';
import { z } from 'zod';

/** A site or room name as the Scope fields carry it: one line, no control characters. */
const scopeNameSchema = z.string().min(1).max(100).refine(value => !Array.from(value).some(character => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127));

export const permissionGrantsSearchSchema = z
  .object({
    tab: z.literal('denies').optional(),
    selected: z.string().uuid().optional(),
    // The prefilled direct-grant target a blocked place links to (#3764); how the keys combine is `grantTargetOf`'s.
    grantCapability: capabilityNameSchema.optional(),
    grantSystem: z.string().uuid().optional(),
    grantSite: scopeNameSchema.optional(),
    grantRoom: scopeNameSchema.optional(),
  })
  .strict();

export type PermissionGrantTab = 'grants' | 'denies';

export function validatePermissionGrantsSearch(raw: unknown) {
  return parseRouteSearch(permissionGrantsSearchSchema, raw);
}

/** Strict per-field check against {@link permissionGrantsSearchSchema}. */
export function isPermissionGrantsSearchValueValid(key: string, value: string): boolean {
  return isSearchFieldValueValid(permissionGrantsSearchSchema, key, value);
}

export const permissionGrantTabs: Array<{ value: PermissionGrantTab; label: string }> = [
  { value: 'grants', label: ADMIN_PERMISSIONS_COPY.grantsTab },
  { value: 'denies', label: ADMIN_PERMISSIONS_COPY.deniesTab },
];

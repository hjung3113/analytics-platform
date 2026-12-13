import { hasRequestScope, type ScopeGrant } from '../menu-dispatch/index.js';
import type { ItemRow } from './repositories/item-read.js';

const object = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};

/** Response-only projection. Unknown Site fails closed; arbitrary saved page keys may also contain equipment IDs. */
export function maskItem<Row extends ItemRow>(row: Row, grants: readonly ScopeGrant[]) {
  const visible = hasRequestScope(object(row.origin?.context), grants);
  // Infer each whole row separately so masking does not hide keys of the visible targets.
  if (!visible) {
    return {
      ...row,
      restricted: true as const,
      targets: row.targets.map(target => ({ kind: target.kind, externalKey: '', displayName: '' })),
      origin: row.origin ? { menuId: row.origin.menuId, context: {}, restricted: true as const } : null,
      ...(row.effectCompareLink ? { effectCompareRestricted: true as const } : {}),
      effectCompareLink: null,
    };
  }
  const compareVisible = visibleLink(row.effectCompareLink, grants);
  return {
    ...row,
    ...(row.effectCompareLink && !compareVisible ? { effectCompareRestricted: true as const } : {}),
    effectCompareLink: compareVisible ? row.effectCompareLink : null,
  };
}

function visibleLink(link: string | null, grants: readonly ScopeGrant[]): boolean {
  if (!link) return false;
  try {
    const params = new URL(link, 'https://platform.invalid').searchParams;
    return params.getAll('scopeId').length === 1 && hasRequestScope({ scopeId: params.get('scopeId'), roomNames: params.getAll('roomNames') }, grants);
  }
  catch { return false; }
}

/** Historical snapshots must prove their own Site, rather than inherit an item's possibly changed origin. */
export function maskChanges(changes: Record<string, unknown>, grants: readonly ScopeGrant[]): Record<string, unknown> {
  const project = (value: unknown, inheritedVisible = false, snapshot = false): unknown => {
    if (Array.isArray(value)) return value.map(entry => project(entry, inheritedVisible));
    if (value === null || typeof value !== 'object') return value;
    return projectObject(object(value), inheritedVisible, snapshot);
  };

  function projectObject(source: Record<string, unknown>, inheritedVisible: boolean, snapshot: boolean): Record<string, unknown> {
    const origin = object(source.origin);
    const visible = 'origin' in source ? hasRequestScope(object(origin.context), grants) : inheritedVisible;
    const result: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(source)) {
      if (key === 'origin' && !visible) {
        result[key] = entry ? { menuId: origin.menuId, context: {}, restricted: true } : null;
      } else if (key === 'targets' && !visible) {
        result[key] = Array.isArray(entry) ? entry.map(target => ({ kind: object(target).kind, externalKey: '', displayName: '' })) : [];
      } else if (key === 'effectCompareLink' || key === 'compareLink') {
        result[key] = visible && typeof entry === 'string' && visibleLink(entry, grants) ? entry : null;
      } else {
        // Each before/after is independent; nested effect objects inherit only that snapshot's Site.
        const boundary = key === 'before' || key === 'after';
        result[key] = project(entry, boundary ? false : visible, boundary);
      }
    }
    if (!visible && (snapshot || 'origin' in source || 'targets' in source)) result.restricted = true;
    return result;
  }
  return projectObject(changes, false, false);
}

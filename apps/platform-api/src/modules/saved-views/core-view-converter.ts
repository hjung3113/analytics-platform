// #4481: what a `core.saved_views` row would be in the Core store (`platform.saved_views`), and back. Pure and inactive: only the
// read-only comparison (`cli/saved-views-compare.ts`) calls it. It never drops a key or picks a default: a row that
// does not translate whole is kept exactly, with the reason.
import { savedViewDraftSchema } from '@ap/contract-schemas';
import { VOC_SAVED_VIEW_KEYS, VOC_VIEW_MENUS, savedViewFilterToMenuPage } from '@ap/feature-shared';

import type { savedViews } from '../../db/schema/core.js';
import { filterSchemaBySurface } from './service.js';

/** `createdAt` is the database's own text: a `Date` would drop the microseconds, which the Core column can hold. */
export type LegacyRow = Omit<typeof savedViews.$inferSelect, 'createdAt'> & { createdAt: string };

export const NOT_APPLICABLE_REASONS = [
  'filter-invalid', // fails the surface's own list schema, a missing view included
  'surface-without-screen', // no shipped screen saves or applies this surface
  'tab-not-in-view', // the sidebar refuses this view and tab
  'key-not-mapped', // the sidebar drops this key
  'key-not-in-menu', // the menu of this view does not read the key, so the sidebar opens nothing
  'value-cleared', // the sidebar clears this value (empty, or `all` systems), so a page pair would open another address
  'name-changes', // Core stores the name trimmed
  'core-refused', // the Core store's own draft rules refuse it
] as const;
export type NotApplicableReason = (typeof NOT_APPLICABLE_REASONS)[number];

/** The Core columns a converted row fills; the rest keep their defaults (private, no approval, version 1). */
export interface CoreMenuView {
  id: string;
  workspaceId: string;
  ownerId: string;
  menuId: string;
  name: string;
  /** `menuSchemaVersion` is a placeholder: the VOC menus declare none yet. */
  content: { context: object; menuSchemaVersion: number; page: [string, string][]; chartOptions: object; layout: null; panels: null };
  createdAt: string;
  updatedAtMs: number;
}
export type Conversion =
  | { status: 'converted'; view: CoreMenuView }
  | { status: 'not-applicable'; reason: NotApplicableReason; legacy: LegacyRow };

const pageKeysOf = (view: keyof typeof VOC_VIEW_MENUS): Readonly<Record<string, string>> => VOC_VIEW_MENUS[view].keys;

export function toCoreView(row: LegacyRow): Conversion {
  const kept = (reason: NotApplicableReason): Conversion => ({ status: 'not-applicable', reason, legacy: row });
  if (!filterSchemaBySurface[row.surface].safeParse(row.filterPayload).success) return kept('filter-invalid');
  if (row.surface !== 'voc') return kept('surface-without-screen');
  const target = savedViewFilterToMenuPage(row.filterPayload as Parameters<typeof savedViewFilterToMenuPage>[0]);
  if ('reason' in target) return kept(target.reason);
  const { menuId, page } = target;
  const content = { context: {}, menuSchemaVersion: 1, page, chartOptions: {}, layout: null, panels: null };
  if (!savedViewDraftSchema.safeParse({ schemaVersion: 1, kind: 'menu-view', name: row.name, menuId, ...content }).success) {
    return kept('core-refused');
  }
  if (row.name !== row.name.trim()) return kept('name-changes');
  return {
    status: 'converted',
    view: {
      id: row.id, workspaceId: row.workspaceId, ownerId: row.actorId, menuId, name: row.name, content,
      createdAt: row.createdAt, updatedAtMs: row.updatedAt.getTime(),
    },
  };
}

/** Rebuilds the row from the Core columns alone, so comparing it with the original shows what Core would lose. */
export function toLegacyRow(conversion: Conversion): LegacyRow {
  if (conversion.status === 'not-applicable') return conversion.legacy;
  const { view: core } = conversion;
  const view = (Object.keys(VOC_VIEW_MENUS) as (keyof typeof VOC_VIEW_MENUS)[]).find((key) => VOC_VIEW_MENUS[key].menuId === core.menuId);
  if (view === undefined) throw new Error('not a menu of a saved VOC view');
  const filterPayload: Record<string, string> = { view };
  for (const [pageKey, value] of core.content.page) {
    const key = VOC_SAVED_VIEW_KEYS.find(({ search }) => pageKeysOf(view)[search] === pageKey)?.filter;
    if (key === undefined) throw new Error('not a page key of a saved VOC view');
    filterPayload[key] = value;
  }
  return {
    id: core.id, workspaceId: core.workspaceId, actorId: core.ownerId, surface: 'voc', name: core.name, filterPayload,
    createdAt: core.createdAt, updatedAt: new Date(core.updatedAtMs),
  };
}

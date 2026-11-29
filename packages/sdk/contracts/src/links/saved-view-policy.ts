/**
 * Server-facing saved-view rules that the core server and every store share through the contract-schemas leaf
 * (`@ap/contract-schemas/saved-view-policy`, #3294). This module imports nothing, so the leaf compiles it alone and links no
 * SDK at runtime (ADR-0097). `saved-view.ts` re-exports its types and builds its drafts on them.
 */

export type SavedViewKind = 'condition-set' | 'menu-view' | 'custom-group';

export type ViewVisibility = { kind: 'private' } | { kind: 'people'; userIds: string[] } | { kind: 'groups'; groupIds: string[] } | { kind: 'official' };

/** Project an already authorized view's audience. Group standings contain only the viewer's memberships and management roles. */
export function projectSavedViewVisibility(visibility: ViewVisibility, {
  ownerId, viewerId, workspaceAdmin, groupStandings,
}: { ownerId: string; viewerId: string; workspaceAdmin: boolean; groupStandings: ReadonlyMap<string, { manager: boolean }> }): ViewVisibility {
  if (ownerId === viewerId || workspaceAdmin) return visibility;
  // A reader's own targets, each once and sorted, so repeats in the stored list cannot inflate the audience they see.
  const own = (ids: readonly string[], keep: (id: string) => boolean) => [...new Set(ids.filter(keep))].sort();
  if (visibility.kind === 'people') return { kind: 'people', userIds: own(visibility.userIds, id => id === viewerId) };
  if (visibility.kind === 'groups' && !visibility.groupIds.some(id => groupStandings.get(id)?.manager)) {
    return { kind: 'groups', groupIds: own(visibility.groupIds, id => groupStandings.has(id)) };
  }
  return visibility;
}

/**
 * The fields the change summary compares: a saved-view draft, or a store's own record of one. Absent menu-view fields compare as absent.
 */
export type OfficialViewSummarySource = {
  kind: SavedViewKind;
  name: string;
  context?: unknown;
  menuSchemaVersion?: number;
  page?: unknown;
  chartOptions?: unknown;
  layout?: unknown;
  panels?: unknown;
  tables?: unknown;
};

/** Describe the fields that reapproving an official view would publish. */
export function summarizeOfficialViewEdit(approved: OfficialViewSummarySource, proposed: OfficialViewSummarySource): string[] {
  const lines: string[] = [];
  const differs = (left: unknown, right: unknown) => JSON.stringify(left) !== JSON.stringify(right);
  if (proposed.name !== approved.name) lines.push(`이름 "${approved.name}" → "${proposed.name}"`);
  if (proposed.kind !== 'custom-group' && differs(proposed.context, approved.context)) lines.push('조회 조건 변경');
  if (proposed.kind === 'menu-view' && approved.kind === 'menu-view') {
    if (proposed.menuSchemaVersion !== approved.menuSchemaVersion) lines.push(`메뉴 화면 버전 ${approved.menuSchemaVersion} → ${proposed.menuSchemaVersion}`);
    if (differs(proposed.page, approved.page)) lines.push('화면 키 변경');
    if (differs(proposed.chartOptions, approved.chartOptions)) lines.push('차트 옵션 변경');
    if (differs(proposed.layout, approved.layout)) lines.push('레이아웃 변경');
    if (differs(proposed.panels, approved.panels)) lines.push('패널 변경');
    if (differs(proposed.tables, approved.tables)) lines.push('열 묶음');
  }
  return lines.length > 0 ? lines : ['내용 변경 없이 재승인 요청'];
}

/**
 * The change summary of an official application: `summarizeOfficialViewEdit` against the approved copy, or, for a first
 * publication (`approved` is `null`: the view is not official now), one line naming the view.
 */
export function summarizeOfficialViewRequest(approved: OfficialViewSummarySource | null, proposed: OfficialViewSummarySource): string[] {
  return approved === null ? [`공식 등록 신청: "${proposed.name}"`] : summarizeOfficialViewEdit(approved, proposed);
}

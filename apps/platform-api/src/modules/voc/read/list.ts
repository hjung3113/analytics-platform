// VOC list and navigation count read methods.
import { type ListVocsQuery, type VocListItem, isInboxOnlyVocTab } from '@ap/feature-shared';
import { HttpError } from '../../../lib/errors.js';
import {
  type Scope,
  actorEffectiveScope,
  actorReadScope,
  actorTriageScope,
  inReporterArm,
} from '../authorization.js';
import { decodeCursor, encodeCursor } from '../cursor.js';
import type { CountVocsQuery, VocGroupedCountArgs } from '../read-contract.js';
import type { ReadActorContext, VocReadServiceDeps } from '../read-service.js';
import * as repoRead from '../repo-read.js';
import { mapRowToListItem } from './mappers.js';
import { resolveVocListScope } from './scope.js';

// Applied to list and count paths so My VOC never becomes a severity oracle.
function assertMySeverityQuery(query: CountVocsQuery & { sort?: string | undefined }): void {
  if (query.view !== 'my') return;
  const field =
    query['filter.severity'] !== undefined
      ? 'filter.severity'
      : query.sort?.startsWith('severity:')
        ? 'sort'
        : query.tab === 'high' || query.tab === 'high-no-link'
          ? 'tab'
          : undefined;
  if (field !== undefined) {
    throw new HttpError('validation.failed', 'severity queries are not valid for view=my', {
      fields: [{ path: [field], code: 'invalid_for_view' }],
    });
  }
}

function assertTabForView(view: ListVocsQuery['view'], tab: ListVocsQuery['tab']): void {
  if (tab === 'waiting' && view !== 'triage') {
    throw new HttpError('validation.failed', 'tab=waiting is only valid for view=triage', {
      fields: [{ path: ['tab'], code: 'invalid_for_view' }],
    });
  }
  if (view !== 'inbox' && isInboxOnlyVocTab(tab)) {
    throw new HttpError('validation.failed', `tab=${tab} is only valid for view=inbox`, {
      fields: [{ path: ['tab'], code: 'invalid_for_view' }],
    });
  }
}

export function createVocListReaders(deps: VocReadServiceDeps) {
  async function countVocs(args: {
    actor: ReadActorContext;
    query: CountVocsQuery;
  }, scopes?: { read(): Promise<Scope>; triage(): Promise<Scope> }): Promise<number> {
    const { actor, query } = args;
    const { view, tab } = query;
    assertMySeverityQuery(query);
    const filterSeverity = query['filter.severity'];
    const filterReporterFacingStatus = query['filter.reporter_facing_status'];
    const filterOwner = query['filter.owner'];
    const areaFilter = query['filter.analytics_area'];
    const analyticsAreaId =
      areaFilter === 'unset' ? undefined : (areaFilter ?? query.analyticsAreaId);
    assertTabForView(view, tab);
    const [readScope, triageScope] = await Promise.all([
      scopes?.read() ?? actorReadScope(deps.db, actor),
      view === 'triage' ? (scopes?.triage() ?? actorTriageScope(deps.db, actor)) : undefined,
    ]);
    const { scopeFilter, actorIdForMyFilter } = await resolveVocListScope({
      actor,
      db: deps.db,
      checkService: deps.checkService,
      query,
      readScope,
      triageScope,
      withRequestHint: false,
    });
    return repoRead.countVocsForRead(deps.db, {
      workspaceId: actor.workspace_id,
      scopeFilter,
      view,
      ...(actorIdForMyFilter !== undefined ? { actorIdForMyFilter } : {}),
      ...(tab !== undefined ? { tab } : {}),
      ...(tab === 'mine' ? { actorIdForOwnerFilter: actor.actor_id } : {}),
      ...(filterSeverity !== undefined ? { filterSeverity } : {}),
      ...(filterReporterFacingStatus !== undefined ? { filterReporterFacingStatus } : {}),
      ...(filterOwner !== undefined ? { filterOwner } : {}),
      ...(analyticsAreaId !== undefined ? { analyticsAreaId } : {}),
      ...(areaFilter === 'unset' ? { filterAnalyticsAreaUnset: true } : {}),
      ...(query['filter.trace_id'] !== undefined ? { filterTraceId: query['filter.trace_id'] } : {}),
    });
  }

  function countVocsMany({ actor, queries }: { actor: ReadActorContext; queries: readonly CountVocsQuery[] }): Promise<(number | Error)[]> {
    let read: Promise<Scope> | undefined;
    let triage: Promise<Scope> | undefined;
    const scopes = {
      read: () => read ??= actorReadScope(deps.db, actor),
      triage: () => triage ??= actorTriageScope(deps.db, actor),
    };
    return Promise.all(queries.map(query => countVocs({ actor, query }, scopes).catch(error => {
      if (error instanceof Error) return error;
      throw error;
    })));
  }

  async function countGroupedVocs(args: VocGroupedCountArgs) {
    const { scopeFilter } = await resolveVocListScope({
      actor: args.actor,
      db: deps.db,
      checkService: deps.checkService,
      query: {
        view: 'inbox',
        ...(args.managedSystemId !== undefined ? { managed_system_id: args.managedSystemId } : {}),
      },
      readScope: args.readScope,
      triageScope: undefined,
      withRequestHint: false,
    });
    return repoRead.countGroupedVocsForRead(deps.db, {
      workspaceId: args.actor.workspace_id,
      scopeFilter,
    });
  }
  // ── listVocs ───────────────────────────────────────────────────────────────

  async function listVocs(args: {
    actor: ReadActorContext;
    query: ListVocsQuery;
  }): Promise<{
    items: VocListItem[];
    page: { cursor?: string; has_more: boolean };
    out_of_scope_summary?: { count: number; severity_distribution: Record<string, number> };
  }> {
    const { actor, query } = args;
    const { view, tab, limit } = query;
    assertMySeverityQuery(query);
    const filterSeverity = query['filter.severity'];
    const filterReporterFacingStatus = query['filter.reporter_facing_status'];
    const filterOwner = query['filter.owner'];
    const filterAnalyticsAreaUnset = query['filter.analytics_area'] === 'unset';

    // ── 1. View=triage: reject query.sort (server-pinned sort) ──────────────
    if (view === 'triage' && query.sort !== undefined) {
      throw new HttpError('validation.failed', 'sort param not allowed for view=triage', {
        fields: [{ path: ['sort'], code: 'invalid' }],
      });
    }

    // ── 2. Tab filter cross-view validation ──────────────────────────────────
    assertTabForView(view, tab);

    // ── 2b. pin_voc_id cross-view validation (#383) ──────────────────────────
    const pinVocId = query.pin_voc_id?.toLowerCase();
    if (pinVocId !== undefined && view !== 'triage') {
      throw new HttpError('validation.failed', 'pin_voc_id is only valid for view=triage', {
        fields: [{ path: ['pin_voc_id'], code: 'invalid_for_view' }],
      });
    }

    // ── 2c. q cross-view validation (#821) ────────────────────────────────────
    // Text search is an inbox/my surface only. Schema-level trimming already
    // normalised blank values to undefined, so a blank q never 422s here.
    const q = query.q;
    if (q !== undefined && view === 'triage') {
      throw new HttpError('validation.failed', 'q is only valid for view=inbox or view=my', {
        fields: [{ path: ['q'], code: 'invalid_for_view' }],
      });
    }

    // ── 3. Determine sort key and direction ──────────────────────────────────
    // For triage view, use internal 'triage_pinned' sort.
    // For other views, default to 'created_at:desc' if sort not specified.
    let sortKey: string;
    let sortDir: 'asc' | 'desc';

    if (view === 'triage') {
      sortKey = 'triage_pinned';
      sortDir = 'asc'; // triage_pinned uses ASC direction internally (it has its own multi-key sort)
    } else {
      const rawSort = query.sort ?? 'created_at:desc';
      // triage_pinned is not in the listVocsQuerySchema sort enum so this
      // branch is unreachable at runtime — guard kept for belt-and-suspenders.
      sortKey = rawSort;
      sortDir = rawSort.endsWith(':asc') ? 'asc' : 'desc';
    }

    // ── 4. Decode cursor ──────────────────────────────────────────────────────
    let decodedCursor: { sv: string | number; id: string } | undefined;
    if (query.cursor) {
      const cursor = decodeCursor(query.cursor, sortKey, sortDir);
      decodedCursor = { sv: cursor.sv, id: cursor.id };
    }

    // ── 5. Resolve scopes (skip triageScope for non-triage views) ─────────────
    let readScope: Scope;
    let effectiveScope: Scope;
    let triageScope: Scope | undefined;

    if (view === 'triage') {
      [readScope, effectiveScope, triageScope] = await Promise.all([
        actorReadScope(deps.db, actor),
        actorEffectiveScope(deps.db, actor),
        actorTriageScope(deps.db, actor),
      ]);
    } else {
      [readScope, effectiveScope] = await Promise.all([
        actorReadScope(deps.db, actor),
        actorEffectiveScope(deps.db, actor),
      ]);
    }

    // ── 6. Resolve view-specific scope and validation ─────────────────────────
    const { scopeFilter, actorIdForMyFilter } = await resolveVocListScope({
      actor,
      db: deps.db,
      checkService: deps.checkService,
      query,
      readScope,
      triageScope,
    });

    // ── 7. Call repo ──────────────────────────────────────────────────────────
    const repoArgs: repoRead.ListVocsRepoArgs = {
      workspaceId: actor.workspace_id,
      scopeFilter,
      view,
      sort: sortKey as repoRead.ListVocsRepoArgs['sort'],
      limit,
    };
    if (actorIdForMyFilter !== undefined) repoArgs.actorIdForMyFilter = actorIdForMyFilter;
    if (tab !== undefined) repoArgs.tab = tab;
    if (tab === 'mine') repoArgs.actorIdForOwnerFilter = actor.actor_id;
    if (filterSeverity !== undefined) repoArgs.filterSeverity = filterSeverity;
    if (filterReporterFacingStatus !== undefined)
      repoArgs.filterReporterFacingStatus = filterReporterFacingStatus;
    if (filterOwner !== undefined) repoArgs.filterOwner = filterOwner;
    if (query['filter.trace_id'] !== undefined) repoArgs.filterTraceId = query['filter.trace_id'];
    if (filterAnalyticsAreaUnset) repoArgs.filterAnalyticsAreaUnset = true;
    else if (query['filter.analytics_area'] !== undefined)
      repoArgs.analyticsAreaId = query['filter.analytics_area'];
    // #821: q only rides the list path — counts, nav counts, the pinned-row
    // select, and out_of_scope_summary deliberately never see it.
    if (q !== undefined) repoArgs.q = q;
    if (decodedCursor !== undefined) repoArgs.cursor = decodedCursor;

    const {
      rows,
      hasMore,
      nextCursor: repoCursor,
    } = await repoRead.listVocsForRead(deps.db, repoArgs);

    // ── 8. Pin the re-triage deep-link target (#383) ─────────────────────────
    // The triage queue predicate excludes already-triaged VOCs, so a deep link
    // from the VOC detail panel would otherwise land on a queue that cannot
    // show its target — and the screen would silently fall back to a different
    // VOC's commit form. Union the requested row in FIRST, and only when the
    // caller's own triage scope already covers it.
    //
    // Deliberately placed AFTER the repo call and BEFORE the count/mapping
    // stage so the pinned row gets the same attachment/similar projection as
    // every other row. `hasMore` / `nextCursor` are computed from the tab query
    // alone and are NOT touched here — pagination must not shift because a row
    // was pinned.
    let pinnedRows = rows;
    if (pinVocId !== undefined && !rows.some((r) => r.id === pinVocId)) {
      const pinnedRow = await repoRead.selectPinnedVocListRow(deps.db, {
        workspaceId: actor.workspace_id,
        scopeFilter,
        vocId: pinVocId,
      });
      // Out of scope, archived, other workspace, or unknown id → drop silently.
      if (pinnedRow !== null) pinnedRows = [pinnedRow, ...rows];
    }

    // ── 9. Bulk attachment count per row (PLAN-22 §Bug-1) ────────────────────
    const sourceVocIds = pinnedRows.map((r) => r.id);
    const [attachmentCounts, similarCounts] = await Promise.all([
      repoRead.selectVocAttachmentCounts(deps.db, sourceVocIds),
      repoRead.selectSimilarVocCounts(deps.db, {
        workspaceId: actor.workspace_id,
        sourceVocIds,
        actorId: actor.actor_id,
        readScope,
      }),
    ]);

    // ── 9b. Map rows → VocListItem with attachment_count ─────────────────────
    const items = pinnedRows.map((r) =>
      mapRowToListItem(
        r,
        attachmentCounts.get(r.id) ?? 0,
        similarCounts.get(r.id) ?? 0,
        view,
        inReporterArm({
          isReporter: r.reporterId === actor.actor_id,
          effectiveScope,
          managedSystemId: r.primaryManagedSystemId,
        }),
      ),
    );

    // ── 10. Encode nextCursor ──────────────────────────────────────────────────
    let nextCursorStr: string | undefined;
    if (hasMore && repoCursor) {
      nextCursorStr = encodeCursor({
        s: sortKey,
        d: sortDir,
        sv: repoCursor.sv,
        id: repoCursor.id,
      });
    }

    // ── 11. out_of_scope_summary (inbox only) ──────────────────────────────────
    let out_of_scope_summary:
      | { count: number; severity_distribution: Record<string, number> }
      | undefined;
    // Mine is a private assignment queue and has no workspace-wide summary.
    if (view === 'inbox' && tab !== 'mine' && readScope.kind === 'scoped') {
      const summary = await repoRead.outOfScopeSummary(deps.db, {
        workspaceId: actor.workspace_id,
        effectiveScope,
        readScope,
      });
      if (summary !== null) {
        out_of_scope_summary = summary;
      }
    }

    const page: { cursor?: string; has_more: boolean } = { has_more: hasMore };
    if (nextCursorStr !== undefined) page.cursor = nextCursorStr;

    return {
      items,
      page,
      ...(out_of_scope_summary !== undefined ? { out_of_scope_summary } : {}),
    };
  }
  return { listVocs, countVocs, countVocsMany, countGroupedVocs };
}

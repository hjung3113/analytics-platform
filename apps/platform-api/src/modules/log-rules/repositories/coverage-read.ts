// Reads the catalog side of the spec coverage (#1494 R-d): the current active Revisions of the accepted catalog and the
// Rules of them that declare at least one requirement id. Read-only, every statement scoped to the workspace. «Current»
// is the R-b rule (`loadGroups`: accepted, not superseded reports; the active head of each RuleSet); a retired Revision or
// a Rule of an older Revision never reaches the computation. One query for the Revisions' digests, one for the declaring
// Rules (a Rule without a requirement id changes nothing, so it is not read).

import { and, eq, inArray, isNull, sql } from 'drizzle-orm';

import { catalogReports, ruleSetRevisions, ruleTargets, rules } from '../../../db/schema/log-rules.js';
import type { Tx } from '../../../db/tx.js';
import { loadGroups } from './catalog-read.js';

function groupBy<T, K>(items: readonly T[], keyOf: (item: T) => K) {
  const out = new Map<K, [T, ...T[]]>();
  for (const item of items) {
    const key = keyOf(item);
    const bucket = out.get(key);
    if (bucket) bucket.push(item);
    else out.set(key, [item]);
  }
  return out;
}

export async function loadCoverageCatalog(tx: Tx, workspaceId: string) {
  const [report] = await tx
    .select({ id: catalogReports.id })
    .from(catalogReports)
    .where(and(eq(catalogReports.workspaceId, workspaceId), eq(catalogReports.outcome, 'accepted'), isNull(catalogReports.supersededAt)))
    .limit(1);
  if (!report) return { received: false, revisions: [], rules: [] };
  const groups = await loadGroups(tx, workspaceId);
  const current = groups.flatMap((g) => (g.current ? [{ ruleSetKey: g.ruleSetKey, ...g.current }] : []));
  if (current.length === 0) return { received: true, revisions: [], rules: [] };
  const ids = current.map((c) => c.id);
  const digests = await tx
    .select({ id: ruleSetRevisions.id, revisionDigest: ruleSetRevisions.revisionDigest })
    .from(ruleSetRevisions)
    .where(and(eq(ruleSetRevisions.workspaceId, workspaceId), inArray(ruleSetRevisions.id, ids)));
  const digestById = new Map(digests.map((d) => [d.id, d.revisionDigest]));
  const revisions = current.map((c) => ({
    ruleSetKey: c.ruleSetKey,
    revision: c.revision,
    resultRef: c.resultRef,
    revisionDigest: digestById.get(c.id) ?? '',
  }));
  const byId = new Map(current.map((c) => [c.id, c]));
  const rows = await tx
    .select({
      ruleId: rules.id,
      revisionId: rules.ruleSetRevisionId,
      ruleKey: rules.ruleKey,
      support: rules.support,
      requirementIds: ruleTargets.requirementIds,
    })
    .from(rules)
    .innerJoin(ruleTargets, and(eq(ruleTargets.workspaceId, rules.workspaceId), eq(ruleTargets.ruleId, rules.id)))
    .where(
      and(
        eq(rules.workspaceId, workspaceId),
        inArray(rules.ruleSetRevisionId, ids),
        sql`coalesce(array_length(${ruleTargets.requirementIds}, 1), 0) > 0`,
      ),
    );
  const paired = [];
  for (const row of rows) {
    const rev = byId.get(row.revisionId);
    if (rev) paired.push({ row, rev });
  }
  const catalogRules = [...groupBy(paired, ({ row }) => row.ruleId).values()].map((entries) => {
    const [{ row, rev }] = entries;
    const reqIds = new Set<string>();
    for (const entry of entries) {
      for (const id of entry.row.requirementIds) reqIds.add(id);
    }
    return {
      ruleSetKey: rev.ruleSetKey,
      revision: rev.revision,
      ruleKey: row.ruleKey,
      support: row.support,
      requirementIds: [...reqIds],
    };
  });
  return {
    received: true,
    revisions,
    rules: catalogRules,
  };
}

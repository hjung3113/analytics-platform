import { and, eq, inArray, ne, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { z } from 'zod';
import { actors, teams } from '../../../db/schema/core.js';
import type { Tx } from '../../../db/tx.js';
import { loginComparisonKey, loginId, projectInternalPeople } from '../person-display.js';

// platform ADR-0069 decision 6: the allowlisted audit projection for the platform audit screen.
// `core.platform_audit_events` owns the row and field allowlists, including settings changes (migration 0180).
// The global read parses settings changes and can resolve current names within the caller's workspace.
// Caller owns request authorization.

export interface PlatformAuditFilter {
  workspaceId: string;
  includeLabels?: true;
  subjectType?: string;
  subjectId?: string;
  actor?: string;
  action?: string;
  source?: string;
  /** Inclusive. */
  from?: Date;
  /** Exclusive. */
  to?: Date;
  /** event_type → platform action; a type missing from the map is excluded by SQL. */
  actionByEventType: Readonly<Record<string, string>>;
  sort: { field: 'at' | 'actor' | 'action' | 'source' | 'targetType'; desc: boolean };
  /** null = every row (entity audit). */
  limit: number | null;
  /** bigint: a far page's offset exceeds SQL integer; past the end it yields no rows and the true total. */
  offset: bigint;
}

export interface PlatformAuditRow {
  id: string;
  at: string;
  actor: string;
  actorLabel?: string;
  actorLabelIsLogin?: true;
  actorDisambiguation?: string;
  actorIsTarget?: true;
  personTarget?: { displayName: string; disambiguation?: string };
  actorType: string;
  eventType: string;
  subjectType: string;
  subjectId: string;
  /** Capability names of an issued or revoked API token (migration 0122); undefined for every other row. */
  scopes?: string[];
  changes?: SettingsChanges;
}

type SettingValue = string | null;
type SettingsChanges = Record<string, [SettingValue, SettingValue]>;
const settingValueSchema = z.string().nullable();

const rowSchema = z.object({
  total: z.coerce.number().int().nonnegative(),
  audit_id: z.string().uuid().nullable(),
  occurred_at: z.union([z.date(), z.string()]).nullable(),
  actor_label: z.string().nullable().optional(),
  label_actor_id: z.string().uuid().nullable().optional(),
  actor_external_id: z.string().nullable(),
  actor_kind: z.string().nullable(),
  event_type: z.string().nullable(),
  subject_type: z.string().nullable(),
  subject_id: z.string().uuid().nullable(),
  scopes: z.array(z.string()).nullable().optional(),
});

const globalRowSchema = rowSchema.extend({
  changes: z.record(z.string(), z.tuple([settingValueSchema, settingValueSchema])).nullable(),
});

type NameKind = 'actor' | 'team';
const uuidSchema = z.string().uuid();
const nameKindByField = new Map<string, NameKind>([
  ['default_owner_actor_id', 'actor'],
  ['default_reviewer_actor_id', 'actor'],
  ['default_owner_team_id', 'team'],
  ['default_reviewer_team_id', 'team'],
  ['owner_team_id', 'team'],
]);

async function settingsActorLabels(tx: Tx, workspaceId: string, ids: Set<string>) {
  const labels = new Map<string, string>();
  if (ids.size === 0) return labels;
  // One statement, so a name and both addresses come from one snapshot: two reads could pair an old
  // address with a namesake's new one and release a full address that no one needs.
  const peer = alias(actors, 'peer');
  const found = await tx
    .select({ id: actors.id, name: actors.displayName, email: actors.email, peerEmail: peer.email })
    .from(actors)
    .leftJoin(peer, and(
      eq(actors.actorType, 'internal_member'),
      eq(peer.workspaceId, actors.workspaceId),
      eq(peer.actorType, 'internal_member'),
      eq(peer.displayName, actors.displayName),
      ne(peer.id, actors.id),
    ))
    .where(and(eq(actors.workspaceId, workspaceId), inArray(actors.id, [...ids])));
  for (const { id, name, email, peerEmail } of found) {
    if (peerEmail === null) {
      labels.set(id, name);
      continue;
    }
    // One row per namesake: a matching login on any of them keeps the full address.
    const full = `${name} · ${email}`;
    if (labels.get(id) === full) continue;
    const login = loginId(email);
    const same = loginComparisonKey(peerEmail) === loginComparisonKey(email);
    labels.set(id, same ? full : `${name} · ${login}`);
  }
  return labels;
}

async function labelSettingsChanges(tx: Tx, workspaceId: string, rows: PlatformAuditRow[]) {
  const ids = { actor: new Set<string>(), team: new Set<string>() };
  for (const row of rows) {
    for (const [field, pair] of Object.entries(row.changes ?? {})) {
      const kind = nameKindByField.get(field);
      if (!kind) continue;
      for (const value of pair) {
        if (value !== null && uuidSchema.safeParse(value).success) {
          ids[kind].add(value.toLowerCase());
        }
      }
    }
  }
  if (ids.actor.size === 0 && ids.team.size === 0) return;

  const actorLabels = await settingsActorLabels(tx, workspaceId, ids.actor);
  const foundTeams = ids.team.size === 0 ? [] : await tx
    .select({ id: teams.id, name: teams.name })
    .from(teams)
    .where(and(eq(teams.workspaceId, workspaceId), inArray(teams.id, [...ids.team])));
  const names = { actor: actorLabels, team: new Map(foundTeams.map(({ id, name }) => [id, name])) };

  for (const row of rows) {
    const changes = row.changes;
    if (!changes) continue;
    for (const [field, [before, after]] of Object.entries(changes)) {
      const kind = nameKindByField.get(field);
      if (!kind) continue;
      const beforeName = before === null ? undefined : names[kind].get(before.toLowerCase());
      const afterName = after === null ? undefined : names[kind].get(after.toLowerCase());
      if (kind === 'team' && before !== null && after !== null && beforeName !== undefined && beforeName === afterName) {
        const idPrefixLength = 8;
        changes[field] = [
          `${beforeName} · ${before.slice(0, idPrefixLength)}`,
          `${afterName} · ${after.slice(0, idPrefixLength)}`,
        ];
      } else {
        changes[field] = [beforeName ?? before, afterName ?? after];
      }
    }
  }
}

export async function platformAuditEvents(
  tx: Tx,
  f: PlatformAuditFilter,
): Promise<{ rows: PlatformAuditRow[]; total: number }> {
  const result = await tx.execute(sql`
    SELECT p.*, a.display_name AS actor_label, a.id AS label_actor_id FROM core.platform_audit_events(
      ${f.workspaceId}::uuid, ${f.subjectType ?? null}::text, ${f.subjectId ?? null}::uuid,
      ${f.actor ?? null}::text, ${f.action ?? null}::text, ${f.source ?? null}::text,
      ${f.from ? f.from.toISOString() : null}::timestamptz,
      ${f.to ? f.to.toISOString() : null}::timestamptz,
      ${JSON.stringify(f.actionByEventType)}::jsonb, ${f.sort.field}::text, ${f.sort.desc}::boolean,
      ${f.limit}::integer, ${f.offset.toString()}::bigint) WITH ORDINALITY AS p
    LEFT JOIN core.actors AS a ON ${f.includeLabels === true}
      AND a.workspace_id = ${f.workspaceId}::uuid AND a.external_id = p.actor_external_id
    ORDER BY p.ordinality
  `);
  const parsed = result.rows.map((row) => globalRowSchema.parse(row));
  const rows: PlatformAuditRow[] = [];
  for (const r of parsed) {
    if (r.audit_id === null) continue; // the total-only row of a page past the end
    rows.push({
      id: r.audit_id,
      at: new Date(r.occurred_at as Date | string).toISOString(),
      actor: r.actor_external_id as string,
      ...(r.actor_label && { actorLabel: r.actor_label }),
      actorType: r.actor_kind as string,
      eventType: r.event_type as string,
      subjectType: r.subject_type as string,
      subjectId: r.subject_id as string,
      ...(r.scopes ? { scopes: r.scopes } : {}),
      ...(r.changes ? { changes: r.changes } : {}),
    });
  }
  if (f.includeLabels) await labelSettingsChanges(tx, f.workspaceId, rows);
  await labelAuditPeople(tx, f, parsed, rows);
  return { rows, total: parsed[0]?.total ?? 0 };
}

async function labelAuditPeople(
  tx: Tx,
  filter: PlatformAuditFilter,
  parsed: readonly z.infer<typeof globalRowSchema>[],
  rows: PlatformAuditRow[],
) {
  if (!filter.includeLabels) return;
  const actorIds = new Map<string, string>();
  for (const row of parsed) {
    if (row.actor_external_id && row.label_actor_id && row.actor_kind === 'internal_member') {
      actorIds.set(row.actor_external_id, row.label_actor_id);
    }
  }
  const personIds = [...actorIds.values()];
  for (const row of rows) if (row.subjectType === 'actor') personIds.push(row.subjectId);
  const people = await projectInternalPeople(tx, filter.workspaceId, personIds);
  for (const row of rows) {
    const id = actorIds.get(row.actor);
    const actor = id === undefined ? undefined : people.get(id);
    if (actor) {
      row.actorLabel = actor.displayName;
      if (actor.displayNameIsLogin) row.actorLabelIsLogin = true;
      if (actor.disambiguation !== undefined) row.actorDisambiguation = actor.disambiguation;
    }
    if (row.subjectType === 'actor') {
      const target = people.get(row.subjectId);
      if (target) {
        row.personTarget = target;
        if (id === row.subjectId) row.actorIsTarget = true;
      }
    }
  }
}

export interface PlatformEntityAuditPageFilter {
  workspaceId: string;
  subjectType: string;
  subjectId: string;
  actionByEventType: Readonly<Record<string, string>>;
  /** Keyset position of the last row already sent: `at` (ms ISO) and audit id; null = first page. */
  after: { at: string; id: string } | null;
  limit: number;
}

/**
 * One keyset page of a subject's audit rows, `at` (millisecond instant) descending then id ascending.
 * Ordering on the millisecond value keeps the order equal to the emitted `at`, which the raw
 * microsecond `created_at` would not. The keyset is applied over the definer's whole-subject read.
 */
export async function platformEntityAuditPage(
  tx: Tx,
  f: PlatformEntityAuditPageFilter,
): Promise<PlatformAuditRow[]> {
  const result = await tx.execute(sql`
    SELECT p.total, p.audit_id, p.at_ms AS occurred_at, p.actor_external_id, p.actor_kind,
           p.event_type, p.subject_type, p.subject_id, p.scopes
    FROM (
      SELECT e.total, e.audit_id, e.actor_external_id, e.actor_kind, e.event_type,
             e.subject_type, e.subject_id, e.scopes, date_trunc('milliseconds', e.occurred_at) AS at_ms
      FROM core.platform_audit_events(
        ${f.workspaceId}::uuid, ${f.subjectType}::text, ${f.subjectId}::uuid,
        NULL::text, NULL::text, NULL::text, NULL::timestamptz, NULL::timestamptz,
        ${JSON.stringify(f.actionByEventType)}::jsonb, 'at'::text, true::boolean,
        NULL::integer, 0::bigint) AS e
      WHERE e.audit_id IS NOT NULL
    ) p
    WHERE ${f.after === null}::boolean OR p.at_ms < ${f.after?.at ?? null}::timestamptz
       OR (p.at_ms = ${f.after?.at ?? null}::timestamptz AND p.audit_id > ${f.after?.id ?? null}::uuid)
    ORDER BY p.at_ms DESC, p.audit_id ASC
    LIMIT ${f.limit}::integer
  `);
  return result.rows.map((row) => {
    const r = rowSchema.parse(row);
    return {
      id: r.audit_id as string,
      at: new Date(r.occurred_at as Date | string).toISOString(),
      actor: r.actor_external_id as string,
      actorType: r.actor_kind as string,
      eventType: r.event_type as string,
      subjectType: r.subject_type as string,
      subjectId: r.subject_id as string,
      ...(r.scopes ? { scopes: r.scopes } : {}),
    };
  });
}

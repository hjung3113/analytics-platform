// An audit event table: event type -> detail schema and platform `AuditAction` (platform ADR-0069 decision 6). The owner of
// the events declares it with `defineAuditEvents`; the audit service validates against it and the audit screen reads the
// actions of every table the server was built with. An event type in no table is not shown (fail closed).
//
// create: names containing _created/_submitted/_registered/_uploaded/_requested/_added,
//   plus entity_link.created and knowledge.catalog.created. delete: *_deleted/*_removed and entity_link.detached.
// retire: state-ending *_archived/_retired/_closed/_revoked/_expired/_dismissed,
//   plus knowledge.catalog.deactivated.
// sync: none — no event is a system recompute (voc_recommendation_* and
//   voc_cluster_suggestion_* are user decisions); a future recompute event needs a decision.
// update: everything else.

import type { z } from 'zod';

export const PLATFORM_AUDIT_ACTIONS = ['create', 'update', 'retire', 'sync', 'delete'] as const;
export type PlatformAuditAction = (typeof PLATFORM_AUDIT_ACTIONS)[number];

export interface AuditEventRow {
  readonly detail: z.ZodTypeAny;
  readonly action: PlatformAuditAction;
}

export type AuditEventTable<E extends string = string> = Readonly<Record<E, AuditEventRow>>;

/** The platform action of each event type, as `core.platform_audit_events` takes it. */
export type AuditActionMap = Readonly<Record<string, PlatformAuditAction>>;

/** One row per detail schema; a missing or unknown event type in `actions` does not compile. */
export function defineAuditEvents<E extends string>(
  details: Readonly<Record<E, z.ZodTypeAny>>,
  actions: Readonly<Record<NoInfer<E>, PlatformAuditAction>>,
): AuditEventTable<E> {
  const types = Object.keys(details) as E[];
  return Object.fromEntries(types.map((type) => [type, { detail: details[type], action: actions[type] }])) as Record<E, AuditEventRow>;
}

type EventsOf<T> = T extends AuditEventTable<infer E> ? E : never;

/** One table of several. An event type two of them declare is a wiring bug and throws. */
export function joinAuditEvents<const T extends readonly AuditEventTable[]>(...tables: T): AuditEventTable<EventsOf<T[number]>> {
  const joined = new Map<string, AuditEventRow>();
  for (const [type, row] of tables.flatMap((table) => Object.entries(table))) {
    if (joined.has(type)) throw new Error(`audit event '${type}' registered twice`);
    joined.set(type, row);
  }
  return Object.fromEntries(joined) as Record<EventsOf<T[number]>, AuditEventRow>;
}

export function auditActionsOf(events: AuditEventTable): AuditActionMap {
  return Object.fromEntries(Object.entries(events).map(([type, { action }]) => [type, action]));
}

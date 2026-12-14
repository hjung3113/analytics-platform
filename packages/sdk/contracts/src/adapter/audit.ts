/** Audit event (docs/06 §13) shown by the platform AuditTimeline and read by the audit-trail ports (issue
 *  #50). One type for the timeline and the global list — no second DTO. The domain supplies events. */

/** The audit action vocabulary at runtime — emitted to `vocab.json` (#674). */
export const AUDIT_ACTIONS = ['create', 'update', 'retire', 'sync', 'delete'] as const;
export type AuditAction = typeof AUDIT_ACTIONS[number];
export type AuditSource = 'user' | 'system';

/** Destination of the change (06 §22). Not an analysis Context. */
export type AuditTarget = {
  type: string; // EntityRef.type vocabulary. Not a contracts union.
  /** Authorized human-readable name, when the producer can resolve it. */
  label?: string;
  /** Labeled global audit only, for a person target with an internal namesake. */
  disambiguation?: string;
  id: string; // opaque destination id. Callers must not parse it.
  scopeId: string | null; // site when the destination is site-partitioned; null when it has no site. Never inferred from id (ADR-0004).
};

export type AuditEvent = {
  id: string;
  /** When a person or system committed the change. Real instant, not §6.3 naive wall-clock. */
  at: string;
  /** Stable principal id. Not a translated title. Not the session user of a read. */
  actor: string;
  /** Authorized human-readable name of the event principal, when available. */
  actorLabel?: string;
  /** True when labeled global Audit used a verified directory login as the actor name. */
  actorLabelIsLogin?: true;
  /** Labeled global audit only, for an internal principal with an internal namesake. */
  actorDisambiguation?: string;
  /** Labeled global Audit verified that the principal and internal person target are the same person. */
  actorIsTarget?: true;
  action: AuditAction;
  source: AuditSource;
  /** Required. No persisted events exist, so there is no optional shim. */
  target: AuditTarget;
  /** Field snapshot. Values may themselves be naive wall-clock. Not instants. */
  changes?: Record<string, [string | null, string | null]>;
  /** Recorded user text. Not a Text. Not translated (06 §23). */
  reason?: string;
};

/** Most events one `entityAudit` page may carry (ADR-0085). The server picks the actual size; the client sends no limit. */
export const ENTITY_AUDIT_PAGE_MAX = 50;

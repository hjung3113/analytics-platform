// Audit application service. Owned by the Core module per
// apps/platform-api/docs/02-domain-module-boundaries.md:32-42.
//
// Contract (FO ADR-0008):
//   * Every domain mutation that produces an audit_log row MUST commit the
//     row in the SAME transaction as the underlying mutation. To enforce
//     this at compile time, the only public API takes a Drizzle transaction
//     handle as its first parameter. There is no `record-without-tx` variant.
//   * A service records only the events of the table it was created with
//     (FO ADR-0008:53): others do not compile, and one that gets past the types
//     throws. This is a programmer error, not a user-facing 422.
//   * `detail` is validated against that event's schema in the table. A malformed
//     detail throws; the application service that emitted the audit is responsible
//     for shaping it correctly.

import { auditLog } from '../../../db/schema/core.js';
import { currentAuthContext } from '../../../lib/auth-context.js';
import type { Tx } from '../../../db/tx.js';
import type { CoreAuditEvent } from './core-events.js';
import type { AuditEventTable } from './event-table.js';

export type { Tx };

export interface AuditRecordInput<E extends string = CoreAuditEvent> {
  workspace_id: string;
  actor_id: string;
  event_type: E;
  subject_type: string;
  subject_id: string;
  summary: string;
  detail: Record<string, unknown>;
}

/** Records the events `E`. A service of more events fits where fewer are asked for; the default is the core's own. */
export interface AuditService<E extends string = CoreAuditEvent> {
  readonly record: (tx: Tx, input: AuditRecordInput<E>) => Promise<void>;
}

export function createAuditService<E extends string>(events: AuditEventTable<E>): AuditService<E> {
  async function record(tx: Tx, input: AuditRecordInput<E>): Promise<void> {
    const eventType = input.event_type;
    if (!Object.hasOwn(events, eventType)) throw new Error(`audit event '${eventType}' is not in this service's table`);
    // Validate detail against the per-event schema. Throws on shape error.
    const parsed: unknown = events[eventType].detail.parse(input.detail);
    // ADR-0116: every write made by a token call carries the token id. Added here, once, from the request's
    // auth context, after the per-event schema has validated the module's own detail.
    const auth = currentAuthContext();
    const detail =
      auth.kind === 'token' && typeof parsed === 'object' && parsed !== null
        ? { ...(parsed as Record<string, unknown>), api_token_id: auth.tokenId }
        : parsed;

    await tx.insert(auditLog).values({
      workspaceId: input.workspace_id,
      actorId: input.actor_id,
      eventType,
      subjectType: input.subject_type,
      subjectId: input.subject_id,
      summary: input.summary,
      detail: detail as object,
    });
  }

  return { record };
}

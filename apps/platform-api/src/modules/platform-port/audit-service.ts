// Platform port audit reads (platform ADR-0069 decisions 6, 7, 9): `auditTrail` and `entityAudit`.
// Judges a request and returns an outcome; the route wraps it in the envelope. Reads
// `core.audit_log` only through the allowlisted projection (core/audit), never directly.

import type { Db } from '../../db/client.js';
import { isUuid } from '../../lib/input/fields.js';
import {
  type AuditActionMap,
  type PlatformAuditAction,
  type PlatformAuditRow,
  platformAuditEvents,
  platformEntityAuditPage,
} from '../core/audit/index.js';
import type { CheckService } from '../permissions/check-service.js';
import { createPermissionAdminTargetLabelReader } from '../permissions/index.js';
import { parseAuditQuery } from './audit-query.js';
import {
  ENTITY_AUDIT_PAGE_MAX,
  decodeEntityAuditCursor,
  encodeEntityAuditCursor,
  splitEntityAuditBody,
} from './entity-audit-cursor.js';
import type { EntityReader } from './entity-read.js';
import type { Outcome } from './envelope.js';
import { type PlatformActor, holdsPlatformPermission } from './permissions.js';

/**
 * The contract's `AuditEvent` minus `reason`. `changes` carries API token scopes on issue or revoke (#1690)
 * and the allowlisted settings values from the global audit projection (#4039).
 */
export interface PlatformAuditEvent {
  id: string;
  at: string;
  actor: string;
  actorLabel?: string;
  actorLabelIsLogin?: true;
  actorDisambiguation?: string;
  actorIsTarget?: true;
  action: PlatformAuditAction;
  source: 'user' | 'system';
  target: { type: string; id: string; scopeId: null; label?: string; disambiguation?: string };
  changes?: Record<string, [string | null, string | null]>;
}

export interface AuditJudgement<T> {
  outcome: Outcome;
  data?: T;
  message?: string;
}

export interface PlatformAuditServiceDeps {
  db: Db;
  checkService: CheckService;
  /** The shared read gate: `entityAudit` releases exactly what `getEntity` would. */
  entityReader: EntityReader;
  /** The events this server knows; the projection drops a row of any other. */
  auditActions: AuditActionMap;
}

function tokenScopeChanges(row: PlatformAuditRow): PlatformAuditEvent['changes'] {
  if (row.subjectType !== 'api_token' || !row.scopes || row.scopes.length === 0) return undefined;
  const joined = row.scopes.join(', ');
  if (row.eventType === 'api_token.issue') return { scopes: [null, joined] };
  if (row.eventType === 'api_token.revoke') return { scopes: [joined, null] };
  return undefined;
}

export function toAuditEvent(row: PlatformAuditRow, actions: AuditActionMap, targetLabel?: string): PlatformAuditEvent {
  const changes = { ...tokenScopeChanges(row), ...row.changes };
  const action = actions[row.eventType];
  if (!action) throw new Error(`audit event '${row.eventType}' has no platform action`);
  return {
    id: row.id,
    at: row.at,
    actor: row.actor,
    ...(row.actorLabel !== undefined && { actorLabel: row.actorLabel }),
    ...(row.actorLabelIsLogin && { actorLabelIsLogin: true }),
    ...(row.actorIsTarget && { actorIsTarget: row.actorIsTarget }),
    ...(row.actorDisambiguation !== undefined && { actorDisambiguation: row.actorDisambiguation }),
    action,
    source: row.actorType === 'system' ? 'system' : 'user',
    target: {
      type: row.subjectType, id: row.subjectId, scopeId: null,
      ...(targetLabel && { label: targetLabel }),
      ...(row.personTarget && { label: row.personTarget.displayName }),
      ...(row.personTarget?.disambiguation !== undefined && { disambiguation: row.personTarget.disambiguation }),
    },
    ...(Object.keys(changes).length > 0 ? { changes } : {}),
  };
}

export function createPlatformAuditService(deps: PlatformAuditServiceDeps) {
  const { adminTargetLabel } = createPermissionAdminTargetLabelReader(deps);

  async function auditTrail(
    actor: PlatformActor,
    body: unknown,
  ): Promise<AuditJudgement<{ items: PlatformAuditEvent[]; total: number }>> {
    // Permission before validation, as the reference implementation does.
    if (!(await holdsPlatformPermission(deps.checkService, actor, 'console:access'))) {
      return { outcome: 'forbidden', message: 'No permission console:access' };
    }
    const query = parseAuditQuery(body);
    if (!query) return { outcome: 'error', message: 'Invalid audit filter' };
    // An id that is not a uuid matches nothing; it is not a format error.
    if (query.targetId !== undefined && !isUuid(query.targetId)) return { outcome: 'empty' };
    const { rows, total } = await platformAuditEvents(deps.db, {
      workspaceId: actor.workspace_id,
      ...(query.includeLabels && { includeLabels: query.includeLabels }),
      ...(query.type !== undefined ? { subjectType: query.type } : {}),
      ...(query.targetId !== undefined ? { subjectId: query.targetId } : {}),
      ...(query.actor !== undefined ? { actor: query.actor } : {}),
      ...(query.action !== undefined ? { action: query.action } : {}),
      ...(query.source !== undefined ? { source: query.source } : {}),
      ...(query.from ? { from: query.from } : {}),
      ...(query.to ? { to: query.to } : {}),
      actionByEventType: deps.auditActions,
      sort: query.sort,
      limit: query.pageSize,
      offset: BigInt(query.page - 1) * BigInt(query.pageSize),
    });
    if (total === 0) return { outcome: 'empty' };
    const labels = new Map<string, Promise<string | undefined>>();
    const items = await Promise.all(rows.map(async row => {
      const permissionRequest = row.subjectType === 'permission_request';
      if (!query.includeLabels || (!permissionRequest && !deps.entityReader.hasType(row.subjectType))) {
        return toAuditEvent(row, deps.auditActions);
      }
      const key = `${row.subjectType}:${row.subjectId}`;
      let label = labels.get(key);
      if (!label) {
        label = permissionRequest
          ? adminTargetLabel(actor, row.subjectId)
          : deps.entityReader.gateEntity(actor, { type: row.subjectType, id: row.subjectId, scopeId: null })
            .then(gate => gate.ok ? gate.entity.title : undefined);
        labels.set(key, label);
      }
      return toAuditEvent(row, deps.auditActions, await label);
    }));
    return { outcome: 'ok', data: { items, total } };
  }

  async function entityAudit(
    actor: PlatformActor,
    body: unknown,
  ): Promise<AuditJudgement<{ events: PlatformAuditEvent[]; nextCursor: string | null }>> {
    const { ref: rawRef, cursor, hasCursor } = splitEntityAuditBody(body);
    const gate = await deps.entityReader.gateEntity(actor, rawRef);
    if (!gate.ok) return { outcome: gate.outcome, message: gate.message };
    const { type, id } = gate.ref;
    // The cursor is read only after every gate has passed (ADR-0085).
    const after = hasCursor ? decodeEntityAuditCursor(gate.ref, cursor) : null;
    if (hasCursor && !after) return { outcome: 'error', message: 'Invalid cursor' };
    const rows = await platformEntityAuditPage(deps.db, {
      workspaceId: actor.workspace_id,
      subjectType: type,
      subjectId: id,
      actionByEventType: deps.auditActions,
      after,
      limit: ENTITY_AUDIT_PAGE_MAX + 1,
    });
    if (rows.length === 0 && !hasCursor) return { outcome: 'empty' };
    const page = rows.slice(0, ENTITY_AUDIT_PAGE_MAX);
    const last = page[page.length - 1];
    const nextCursor =
      rows.length > ENTITY_AUDIT_PAGE_MAX && last
        ? encodeEntityAuditCursor(gate.ref, { at: last.at, id: last.id })
        : null;
    return { outcome: 'ok', data: { events: page.map(row => toAuditEvent(row, deps.auditActions)), nextCursor } };
  }

  return { auditTrail, entityAudit };
}

export type PlatformAuditService = ReturnType<typeof createPlatformAuditService>;
